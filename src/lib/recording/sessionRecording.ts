/**
 * GRABADOR DE SESIONES — una fila por cuadro de cámara con la señal medida y
 * el contexto que la explica (canal activo, recorte, presión, movimiento), para
 * entrenar modelos con mediciones reales.
 *
 * Solo copia lo que el pipeline ya midió; no deriva ni rellena valores: un dato
 * ausente queda en 0 con su bandera de estado al lado.
 *
 * Versión 2: el cuadro se graba DESPUÉS de enrutarlo, así que `bpm` y las
 * columnas de contexto (etapa publicada, verificación por latido, tiempo útil,
 * estado de exposición) corresponden al mismo cuadro. En la versión 1 `bpm` era
 * el valor publicado tras el cuadro anterior y esas columnas no existían.
 *
 * Versión 4: agrega el brillo por zona de la imagen (`zone_r0..8`, `zone_g0..8`)
 * y un segundo bloque con los sensores de movimiento a su ritmo propio (más
 * rápido que la cámara). Son los datos que permiten comprobar si el latido es
 * común a todas las zonas y el deslizamiento no, y si el latido se ve en el
 * movimiento de la mano.
 *
 * Versión 5: agrega `bridged_steps` (saltos de luz absorbidos sin cortar la
 * señal, acumulado) y, en la cabecera, `session`: el resumen de estabilidad,
 * cortes y calidad de la medición (`sessionSummary.ts`).
 *
 * Versión 6: agrega lo que la cámara midió sobre la colocación del dedo en el
 * cuadro completo: `seal` (tejido en el área explorada) y el campo de cobertura
 * de la lente (`lens_tissue`, `lens_open`, centro `lens_open_x/y` y color medio
 * `lens_open_r/g/b` de la luz que no pasó por el dedo). Con esto se comprueba
 * en mediciones reales cuándo la guía vio la lente descubierta y si esa luz
 * era de verdad ajena.
 *
 * Archivo (little-endian):
 *   "BBR1" | uint32 largoCabecera | cabecera JSON (UTF-8, alineada a 4 bytes)
 *   | Float32 por columnas (columna 0 completa, columna 1 completa, ...)
 *   | (versión 4) bloque de movimiento: Float32 por columnas, `header.imu.rows`
 *     filas × `header.imu.columns`
 */
import type { ProcessedSignal } from '@/types/signal';
import { summarizeSession, type SessionSummary } from './sessionSummary';

export const RECORDING_FORMAT_VERSION = 6;
export const RECORDING_MAGIC = 'BBR1';

export const RECORDING_ENUMS = {
  contactState: ['NO_CONTACT', 'UNSTABLE_CONTACT', 'STABLE_CONTACT'],
  activeSource: ['RED', 'GREEN', 'RG'],
  pressureState: ['NONE', 'LIGHT', 'IDEAL', 'HEAVY'],
  cancellerState: ['WARMING', 'IDLE', 'LEARNING', 'CANCELLING', 'FROZEN'],
  /** Etapa que hoy decide la pantalla. El índice 0 es "sin dato". */
  publishedStage: ['UNKNOWN', 'SEARCHING', 'STABILIZING', 'READY'],
  /** Verificación por latido, en sombra. El índice 0 es "sin dato". */
  verifiedState: ['UNKNOWN', 'SEARCHING', 'GATHERING', 'VERIFIED', 'HOLD'],
  /** Banderas de exposición (exposure_settling, exposure_locked). */
  flag: ['UNKNOWN', 'NO', 'YES'],
  /**
   * Causa del último corte de señal (versión 3). El cuadro donde `segment_breaks`
   * aumenta lleva la causa de ese corte. El índice 0 es "sin corte o sin dato".
   */
  cutCause: ['NONE', 'FRAME_GAP', 'ROI_SHIFT', 'CAMERA_CHANGE', 'CAMERA_SETTLING', 'EXPOSURE_STEP', 'OPTICAL_GAP'],
} as const;

/**
 * Lo que el enrutador y la cámara publicaron para el mismo cuadro. El grabador
 * lo copia tal cual; un campo ausente queda como "sin dato".
 */
export interface RecordingContext {
  publishedStage?: string;
  verifiedState?: string;
  verifiedEvidence?: number;
  usefulMs?: number;
  /** Cambia con cada ajuste de la cámara (fijado, recuperación, restauración). */
  exposureRevision?: number;
  exposureSettling?: boolean;
  exposureLocked?: boolean;
}

export const RECORDING_COLUMNS = [
  't_ms',
  'raw_pulse', 'pulse_before_motion_model', 'pulse', 'morphology_pulse',
  'raw_red', 'raw_green', 'raw_blue',
  'quality', 'sqi', 'perfusion_index', 'periodicity',
  'contact_state', 'finger_detected', 'motion_artifact', 'motion_score',
  'clip_high', 'clip_low',
  'active_source', 'green_weight',
  'pressure_state', 'pressure_score',
  'coverage', 'centroid_x', 'centroid_y', 'accel_x', 'accel_y', 'accel_z',
  'motion_model_state', 'motion_model_gain', 'motion_model_activity',
  'fps', 'segment_breaks', 'epoch',
  'bpm',
  'published_stage', 'verified_state', 'verified_evidence', 'useful_ms',
  'exposure_revision', 'exposure_settling', 'exposure_locked',
  'cut_cause',
  'bridged_steps',
  'zone_r0', 'zone_r1', 'zone_r2', 'zone_r3', 'zone_r4', 'zone_r5', 'zone_r6', 'zone_r7', 'zone_r8',
  'zone_g0', 'zone_g1', 'zone_g2', 'zone_g3', 'zone_g4', 'zone_g5', 'zone_g6', 'zone_g7', 'zone_g8',
  'seal', 'lens_tissue', 'lens_open', 'lens_open_x', 'lens_open_y',
  'lens_open_r', 'lens_open_g', 'lens_open_b',
] as const;

/** Zonas de la rejilla grabadas por color (3 × 3). */
export const RECORDING_ZONES = 9;

/**
 * Bloque de movimiento: tiempo relativo al primer cuadro (misma base que
 * `t_ms`), aceleración con gravedad en m/s² y velocidad de giro en grados/s.
 */
export const RECORDING_IMU_COLUMNS = ['t_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz'] as const;
const IMU_COLS = RECORDING_IMU_COLUMNS.length;
export type RecordingColumn = (typeof RECORDING_COLUMNS)[number];

const COLS = RECORDING_COLUMNS.length;
const C = Object.fromEntries(RECORDING_COLUMNS.map((name, i) => [name, i])) as Record<RecordingColumn, number>;

export const RECORDING_LIMITS = {
  /** ≈ 2 min a 60 cuadros/s; la sesión termina antes. */
  maxRows: 8192,
  /** ≈ 2 min de sensores de movimiento a 100 muestras/s. */
  maxImuRows: 12288,
  /** Mínimo para que la sesión sirva de ejemplo: cuadros totales y con dedo. */
  minRows: 150,
  minContactRows: 90,
} as const;

export interface RecordingSummary {
  rows: number;
  durationMs: number;
  sampleRateHz: number;
  truncated: boolean;
  contactFraction: Record<string, number>;
  sourceFraction: Record<string, number>;
  pressureFraction: Record<string, number>;
  clipHighMean: number; clipHighMax: number;
  clipLowMean: number; clipLowMax: number;
  motionArtifactFraction: number;
  motionModelCancellingFraction: number;
  segmentBreaks: number;
}

export interface RecordingHeader {
  format: 'bio-beat-recording';
  version: number;
  rows: number;
  columns: readonly string[];
  enums: typeof RECORDING_ENUMS;
  startedAt: string;
  summary: RecordingSummary;
  /** Resultado final de la medición (valor y estado), tal como se publicó. */
  labels: Record<string, unknown>;
  device: Record<string, unknown>;
  camera: Record<string, unknown>;
  appVersion: string;
  /** Bloque de sensores de movimiento a ritmo propio (versión 4). */
  imu?: { rows: number; columns: readonly string[]; truncated: boolean };
  /** Resumen de estabilidad, cortes y calidad de la sesión (versión 5). */
  session?: SessionSummary;
}

function indexOf(list: readonly string[], value: unknown): number {
  const i = list.indexOf(value as string);
  return i < 0 ? 0 : i;
}

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function flag(value: boolean | undefined): number {
  return value === undefined ? 0 : value ? 2 : 1;
}

export class SessionRecorder {
  private data: Float32Array | null = null;
  private rows = 0;
  private firstTimestamp = 0;
  private startedAt = '';
  private truncated = false;
  private active = false;
  private imu: Float32Array | null = null;
  private imuTime: Float64Array | null = null;
  private imuRows = 0;
  private imuTruncated = false;

  get rowCount(): number { return this.rows; }
  get isActive(): boolean { return this.active; }

  start(startedAt: Date = new Date()): void {
    if (!this.data) this.data = new Float32Array(RECORDING_LIMITS.maxRows * COLS);
    if (!this.imu) {
      this.imu = new Float32Array(RECORDING_LIMITS.maxImuRows * (IMU_COLS - 1));
      this.imuTime = new Float64Array(RECORDING_LIMITS.maxImuRows);
    }
    this.imuRows = 0;
    this.imuTruncated = false;
    this.rows = 0;
    this.firstTimestamp = 0;
    this.truncated = false;
    this.startedAt = startedAt.toISOString();
    this.active = true;
  }

  stop(): void { this.active = false; }

  /**
   * Copia una lectura de los sensores de movimiento tal como la entrega el
   * teléfono. `timestampMs` es el reloj del evento (misma base que el de los
   * cuadros). Un eje que el teléfono no informa queda en 0.
   */
  recordMotion(timestampMs: number, ax: unknown, ay: unknown, az: unknown, gx: unknown, gy: unknown, gz: unknown): void {
    const d = this.imu, t = this.imuTime;
    if (!this.active || !d || !t || !Number.isFinite(timestampMs)) return;
    if (this.imuRows >= RECORDING_LIMITS.maxImuRows) { this.imuTruncated = true; return; }
    const o = this.imuRows * (IMU_COLS - 1);
    t[this.imuRows] = timestampMs;
    d[o] = finite(ax); d[o + 1] = finite(ay); d[o + 2] = finite(az);
    d[o + 3] = finite(gx); d[o + 4] = finite(gy); d[o + 5] = finite(gz);
    this.imuRows++;
  }

  get motionRowCount(): number { return this.imuRows; }

  /** Copia un cuadro. `bpm` es la frecuencia publicada en ese momento (0 = sin valor). */
  record(signal: ProcessedSignal, bpm: number | null | undefined, context?: RecordingContext): void {
    const d = this.data;
    if (!this.active || !d || !Number.isFinite(signal.timestamp)) return;
    if (this.rows >= RECORDING_LIMITS.maxRows) { this.truncated = true; return; }
    if (this.rows === 0) this.firstTimestamp = signal.timestamp;
    const diag = signal.diagnostics;
    const sqm = diag?.sqm;
    const ranking = diag?.sourceRanking;
    const pressure = diag?.placementEvidence;
    const model = diag?.motionCanceller;
    const refs = signal.motionReferences;
    const E = RECORDING_ENUMS;
    const o = this.rows * COLS;
    d[o + C.t_ms] = signal.timestamp - this.firstTimestamp;
    d[o + C.raw_pulse] = finite(signal.rawValue);
    d[o + C.pulse_before_motion_model] = finite(signal.cancellerInput);
    d[o + C.pulse] = finite(signal.filteredValue);
    d[o + C.morphology_pulse] = finite(signal.morphologyValue);
    d[o + C.raw_red] = finite(signal.rawRed);
    d[o + C.raw_green] = finite(signal.rawGreen);
    d[o + C.raw_blue] = finite(signal.rawBlue);
    d[o + C.quality] = finite(signal.quality);
    d[o + C.sqi] = finite(sqm?.sqi);
    d[o + C.perfusion_index] = finite(signal.perfusionIndex);
    d[o + C.periodicity] = finite(sqm?.periodicity);
    d[o + C.contact_state] = indexOf(E.contactState, signal.contactState);
    d[o + C.finger_detected] = signal.fingerDetected ? 1 : 0;
    d[o + C.motion_artifact] = signal.motionArtifact ? 1 : 0;
    d[o + C.motion_score] = finite(sqm?.motionScore);
    d[o + C.clip_high] = finite(sqm?.saturationRatio);
    d[o + C.clip_low] = finite(sqm?.clipLowRatio);
    d[o + C.active_source] = indexOf(E.activeSource, ranking?.active);
    d[o + C.green_weight] = finite(ranking?.greenWeight);
    d[o + C.pressure_state] = indexOf(E.pressureState, pressure?.pressure);
    d[o + C.pressure_score] = finite(pressure?.pressureScore);
    d[o + C.coverage] = finite(diag?.coverageRatio);
    d[o + C.centroid_x] = finite(refs?.[0]);
    d[o + C.centroid_y] = finite(refs?.[1]);
    d[o + C.accel_x] = finite(refs?.[3]);
    d[o + C.accel_y] = finite(refs?.[4]);
    d[o + C.accel_z] = finite(refs?.[5]);
    d[o + C.motion_model_state] = indexOf(E.cancellerState, model?.state);
    d[o + C.motion_model_gain] = finite(model?.gain);
    d[o + C.motion_model_activity] = finite(model?.activity);
    d[o + C.fps] = finite(sqm?.fpsEffective);
    d[o + C.segment_breaks] = finite(diag?.continuity?.cuts?.segmentBreaks);
    d[o + C.epoch] = finite(diag?.continuity?.epoch);
    d[o + C.bpm] = finite(bpm);
    d[o + C.published_stage] = indexOf(E.publishedStage, context?.publishedStage);
    d[o + C.verified_state] = indexOf(E.verifiedState, context?.verifiedState);
    d[o + C.verified_evidence] = finite(context?.verifiedEvidence);
    d[o + C.useful_ms] = finite(context?.usefulMs);
    d[o + C.exposure_revision] = finite(context?.exposureRevision);
    // Índices de `flag`: 0 = sin dato, 1 = no, 2 = sí (un ausente queda en 0, como el resto).
    d[o + C.exposure_settling] = flag(context?.exposureSettling);
    d[o + C.exposure_locked] = flag(context?.exposureLocked);
    d[o + C.cut_cause] = indexOf(E.cutCause, diag?.continuity?.cuts?.lastCause);
    d[o + C.bridged_steps] = finite(diag?.continuity?.cuts?.bridgedSteps);
    const zones = signal.zoneLevels;
    for (let z = 0; z < RECORDING_ZONES; z++) {
      d[o + C.zone_r0 + z] = finite(zones?.[z]);
      d[o + C.zone_g0 + z] = finite(zones?.[RECORDING_ZONES + z]);
    }
    const lens = diag?.previewOptics;
    d[o + C.seal] = finite(diag?.sealRatio);
    d[o + C.lens_tissue] = finite(lens?.lensTissue);
    d[o + C.lens_open] = finite(lens?.lensOpen);
    d[o + C.lens_open_x] = finite(lens?.openX);
    d[o + C.lens_open_y] = finite(lens?.openY);
    d[o + C.lens_open_r] = finite(lens?.openRed);
    d[o + C.lens_open_g] = finite(lens?.openGreen);
    d[o + C.lens_open_b] = finite(lens?.openBlue);
    this.rows++;
  }

  private column(col: number, row: number): number {
    return this.data![row * COLS + col];
  }

  summarize(): RecordingSummary {
    const n = this.rows;
    const E = RECORDING_ENUMS;
    const count = (col: number, names: readonly string[]) => {
      const tally = new Array<number>(names.length).fill(0);
      for (let r = 0; r < n; r++) tally[this.column(col, r)]++;
      return Object.fromEntries(names.map((name, i) => [name, n > 0 ? tally[i] / n : 0]));
    };
    let hiSum = 0, hiMax = 0, loSum = 0, loMax = 0, motion = 0, cancelling = 0;
    const cancellingIdx = E.cancellerState.indexOf('CANCELLING');
    for (let r = 0; r < n; r++) {
      const hi = this.column(C.clip_high, r), lo = this.column(C.clip_low, r);
      hiSum += hi; loSum += lo;
      if (hi > hiMax) hiMax = hi;
      if (lo > loMax) loMax = lo;
      motion += this.column(C.motion_artifact, r);
      if (this.column(C.motion_model_state, r) === cancellingIdx) cancelling++;
    }
    const durationMs = n > 1 ? this.column(C.t_ms, n - 1) : 0;
    return {
      rows: n,
      durationMs,
      sampleRateHz: durationMs > 0 ? ((n - 1) * 1000) / durationMs : 0,
      truncated: this.truncated,
      contactFraction: count(C.contact_state, E.contactState),
      sourceFraction: count(C.active_source, E.activeSource),
      pressureFraction: count(C.pressure_state, E.pressureState),
      clipHighMean: n > 0 ? hiSum / n : 0, clipHighMax: hiMax,
      clipLowMean: n > 0 ? loSum / n : 0, clipLowMax: loMax,
      motionArtifactFraction: n > 0 ? motion / n : 0,
      motionModelCancellingFraction: n > 0 ? cancelling / n : 0,
      segmentBreaks: n > 0 ? this.column(C.segment_breaks, n - 1) : 0,
    };
  }

  /** Una sesión sin dedo no enseña nada: no se guarda. */
  isWorthKeeping(): boolean {
    if (this.rows < RECORDING_LIMITS.minRows) return false;
    let contact = 0;
    for (let r = 0; r < this.rows; r++) if (this.column(C.finger_detected, r) === 1) contact++;
    return contact >= RECORDING_LIMITS.minContactRows;
  }

  /** Cierra la grabación y devuelve cabecera + archivo. */
  finish(context: Pick<RecordingHeader, 'labels' | 'device' | 'camera' | 'appVersion'>): { header: RecordingHeader; bytes: Uint8Array } {
    this.active = false;
    const n = this.rows;
    const header: RecordingHeader = {
      format: 'bio-beat-recording',
      version: RECORDING_FORMAT_VERSION,
      rows: n,
      columns: RECORDING_COLUMNS,
      enums: RECORDING_ENUMS,
      startedAt: this.startedAt,
      summary: this.summarize(),
      ...context,
      imu: { rows: this.imuRows, columns: RECORDING_IMU_COLUMNS, truncated: this.imuTruncated },
    };
    // Bloque de movimiento por filas, con el tiempo referido al primer cuadro.
    const imu = new Float32Array(this.imuRows * IMU_COLS);
    for (let r = 0; r < this.imuRows; r++) {
      imu[r * IMU_COLS] = this.imuTime![r] - this.firstTimestamp;
      for (let c = 1; c < IMU_COLS; c++) imu[r * IMU_COLS + c] = this.imu![r * (IMU_COLS - 1) + c - 1];
    }
    const columns: Record<string, Float32Array> = {};
    RECORDING_COLUMNS.forEach((name, c) => {
      const column = new Float32Array(n);
      for (let r = 0; r < n; r++) column[r] = this.data![r * COLS + c];
      columns[name] = column;
    });
    const imuTime = new Float32Array(this.imuRows);
    for (let r = 0; r < this.imuRows; r++) imuTime[r] = imu[r * IMU_COLS];
    header.session = summarizeSession(header, columns, imuTime);
    return { header, bytes: encodeRecording(header, this.data ?? new Float32Array(0), COLS, imu) };
  }
}

/** `rowMajor` viene por filas; el archivo se escribe por columnas. */
export function encodeRecording(header: RecordingHeader, rowMajor: Float32Array, cols: number, imuRowMajor?: Float32Array): Uint8Array {
  let json = new TextEncoder().encode(JSON.stringify(header));
  const padded = Math.ceil(json.length / 4) * 4;
  if (padded !== json.length) {
    const grown = new Uint8Array(padded).fill(0x20);
    grown.set(json);
    json = grown;
  }
  const rows = header.rows;
  const imuRows = header.imu?.rows ?? 0;
  const imuCols = header.imu?.columns.length ?? 0;
  const out = new Uint8Array(8 + json.length + rows * cols * 4 + imuRows * imuCols * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = RECORDING_MAGIC.charCodeAt(i);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  let at = 8 + json.length;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) { view.setFloat32(at, rowMajor[r * cols + c], true); at += 4; }
  }
  for (let c = 0; c < imuCols; c++) {
    for (let r = 0; r < imuRows; r++) { view.setFloat32(at, imuRowMajor ? imuRowMajor[r * imuCols + c] : 0, true); at += 4; }
  }
  return out;
}

export function decodeRecording(bytes: Uint8Array): {
  header: RecordingHeader; columns: Record<string, Float32Array>; imu: Record<string, Float32Array>;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== RECORDING_MAGIC) throw new Error('Not a session recording');
  const headerLength = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLength))) as RecordingHeader;
  const columns: Record<string, Float32Array> = {};
  let at = 8 + headerLength;
  for (const name of header.columns) {
    const col = new Float32Array(header.rows);
    for (let r = 0; r < header.rows; r++) { col[r] = view.getFloat32(at, true); at += 4; }
    columns[name] = col;
  }
  const imu: Record<string, Float32Array> = {};
  const imuRows = header.imu?.rows ?? 0;
  for (const name of header.imu?.columns ?? []) {
    const col = new Float32Array(imuRows);
    for (let r = 0; r < imuRows; r++) { col[r] = view.getFloat32(at, true); at += 4; }
    imu[name] = col;
  }
  return { header, columns, imu };
}
