/**
 * RESUMEN POR SESIÓN — estabilidad, cortes y calidad de una medición grabada,
 * calculados de las columnas por cuadro. Sirve para comparar una medición con
 * otra (¿el cambio de ayer mejoró o empeoró?) sin abrir el archivo completo.
 *
 * Solo cuenta lo grabado: una columna que la versión del archivo no trae deja
 * su cifra en `null`, nunca en un valor supuesto. Los tiempos suman el intervalo
 * real entre cuadros, con tope `MAX_FRAME_DT_MS` para no contar una pausa.
 */
import type { RecordingHeader } from './sessionRecording';

const MAX_FRAME_DT_MS = 250;
/** Un hueco de pulso más corto que esto no parte un tramo (dura menos que un latido). */
const PULSE_RUN_GAP_MS = 300;

export interface SessionSummary {
  started_at: string;
  format_version: number;
  duration_s: number;
  fps: number;
  /** Dedo detectado. */
  contact_s: number;
  time_to_finger_s: number | null;
  time_to_stable_s: number | null;
  stable_s: number;
  /** Contacto estable como porcentaje del tiempo con dedo. */
  stable_pct: number;
  longest_stable_s: number;
  /** Cuadros con pulso publicado. */
  pulse_s: number;
  pulse_pct: number;
  longest_pulse_s: number;
  cuts: number;
  /** Cortes por minuto de dedo apoyado. */
  cuts_per_min: number;
  /** Saltos de luz absorbidos sin cortar (desde la versión 5). */
  bridged_steps: number | null;
  cut_causes: Record<string, number> | null;
  /** Medianas con contacto estable. */
  sqi_median: number | null;
  perfusion_median: number | null;
  periodicity_median: number | null;
  bpm_median: number | null;
  bpm_s: number;
  ready_s: number | null;
  verified_s: number | null;
  useful_s: number | null;
  motion_pct: number;
  clip_high_mean: number;
  red_median: number | null;
  green_median: number | null;
  exposure_locked_at_s: number | null;
  /** Ritmo de los sensores de movimiento grabados aparte. */
  imu_hz: number | null;
}

type Columns = Record<string, ArrayLike<number> | undefined>;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

const round = (value: number, digits = 2) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};
const roundOrNull = (value: number | null, digits = 2) => (value === null ? null : round(value, digits));

export function summarizeSession(
  header: Pick<RecordingHeader, 'startedAt' | 'version' | 'enums' | 'imu'>,
  columns: Columns,
  imuTimeMs?: ArrayLike<number>,
): SessionSummary {
  const t = columns.t_ms ?? [];
  const n = t.length;
  const col = (name: string) => columns[name];
  const enumIndex = (list: readonly string[] | undefined, name: string) => (list ? list.indexOf(name) : -1);
  const E = header.enums as unknown as Record<string, readonly string[] | undefined>;
  const STABLE = enumIndex(E.contactState, 'STABLE_CONTACT');
  const READY = enumIndex(E.publishedStage, 'READY');
  const VERIFIED = enumIndex(E.verifiedState, 'VERIFIED');
  const LOCKED = enumIndex(E.flag, 'YES');

  const finger = col('finger_detected'), contact = col('contact_state'), pulse = col('pulse');
  const breaks = col('segment_breaks'), cause = col('cut_cause'), bpm = col('bpm');
  const stage = col('published_stage'), verified = col('verified_state'), useful = col('useful_ms');
  const motion = col('motion_artifact'), clip = col('clip_high'), locked = col('exposure_locked');
  const bridged = col('bridged_steps');

  let contactMs = 0, stableMs = 0, pulseMs = 0, bpmMs = 0, readyMs = 0, verifiedMs = 0, motionMs = 0;
  let stableRun = 0, longestStable = 0, pulseRun = 0, longestPulse = 0, pulseGap = Infinity;
  let firstFinger: number | null = null, firstStable: number | null = null, lockedAt: number | null = null;
  let clipSum = 0, cuts = 0, usefulMax = 0;
  const causes: Record<string, number> = {};
  const sqi: number[] = [], pi: number[] = [], periodicity: number[] = [], bpms: number[] = [];
  const reds: number[] = [], greens: number[] = [], intervals: number[] = [];

  for (let i = 0; i < n; i++) {
    const rawDt = i > 0 ? t[i] - t[i - 1] : 0;
    const dt = Math.min(MAX_FRAME_DT_MS, Math.max(0, rawDt));
    if (i > 0 && rawDt > 0) intervals.push(rawDt);
    const hasFinger = finger?.[i] === 1;
    const isStable = STABLE >= 0 && contact?.[i] === STABLE;
    const hasPulse = !!pulse && pulse[i] !== 0;
    if (hasFinger) {
      contactMs += dt;
      firstFinger ??= t[i];
      if (motion?.[i] === 1) motionMs += dt;
      clipSum += (clip?.[i] ?? 0) * dt;
    }
    if (isStable) {
      stableMs += dt; stableRun += dt;
      if (firstStable === null && firstFinger !== null) firstStable = t[i] - firstFinger;
      if (stableRun > longestStable) longestStable = stableRun;
      const q = col('sqi')?.[i], p = col('perfusion_index')?.[i], per = col('periodicity')?.[i];
      if (q !== undefined) sqi.push(q);
      if (p !== undefined) pi.push(p);
      if (per !== undefined) periodicity.push(per);
      const r = col('raw_red')?.[i], g = col('raw_green')?.[i];
      if (r !== undefined) reds.push(r);
      if (g !== undefined) greens.push(g);
    } else stableRun = 0;
    if (hasPulse) {
      pulseMs += dt;
      pulseRun = pulseGap <= PULSE_RUN_GAP_MS ? pulseRun + pulseGap + dt : 0;
      pulseGap = 0;
      if (pulseRun > longestPulse) longestPulse = pulseRun;
    } else pulseGap += rawDt;
    if (bpm && bpm[i] > 0) { bpmMs += dt; bpms.push(bpm[i]); }
    if (READY >= 0 && stage?.[i] === READY) readyMs += dt;
    if (VERIFIED >= 0 && verified?.[i] === VERIFIED) verifiedMs += dt;
    if (useful && useful[i] > usefulMax) usefulMax = useful[i];
    if (lockedAt === null && LOCKED >= 0 && locked?.[i] === LOCKED) lockedAt = t[i];
    if (breaks && i > 0 && breaks[i] > breaks[i - 1]) {
      const added = breaks[i] - breaks[i - 1];
      cuts += added;
      if (cause) {
        const name = E.cutCause?.[cause[i]] ?? 'NONE';
        causes[name] = (causes[name] ?? 0) + added;
      }
    }
  }

  const durationMs = n > 1 ? t[n - 1] - t[0] : 0;
  const frameMs = median(intervals);
  let imuHz: number | null = null;
  if (imuTimeMs && imuTimeMs.length > 2) {
    const span = imuTimeMs[imuTimeMs.length - 1] - imuTimeMs[0];
    if (span > 0) imuHz = round(((imuTimeMs.length - 1) * 1000) / span, 1);
  }
  const pct = (part: number) => (contactMs > 0 ? round((100 * part) / contactMs, 1) : 0);
  return {
    started_at: header.startedAt,
    format_version: header.version,
    duration_s: round(durationMs / 1000, 1),
    fps: frameMs ? round(1000 / frameMs, 1) : 0,
    contact_s: round(contactMs / 1000, 1),
    time_to_finger_s: roundOrNull(firstFinger === null ? null : firstFinger / 1000, 1),
    time_to_stable_s: roundOrNull(firstStable === null ? null : firstStable / 1000, 1),
    stable_s: round(stableMs / 1000, 1),
    stable_pct: pct(stableMs),
    longest_stable_s: round(longestStable / 1000, 1),
    pulse_s: round(pulseMs / 1000, 1),
    pulse_pct: pct(pulseMs),
    longest_pulse_s: round(longestPulse / 1000, 1),
    cuts,
    cuts_per_min: contactMs > 0 ? round(cuts / (contactMs / 60_000), 1) : 0,
    bridged_steps: bridged && n > 0 ? bridged[n - 1] : null,
    cut_causes: cause ? causes : null,
    sqi_median: roundOrNull(median(sqi), 1),
    perfusion_median: roundOrNull(median(pi), 4),
    periodicity_median: roundOrNull(median(periodicity), 2),
    bpm_median: roundOrNull(median(bpms), 1),
    bpm_s: round(bpmMs / 1000, 1),
    ready_s: stage ? round(readyMs / 1000, 1) : null,
    verified_s: verified ? round(verifiedMs / 1000, 1) : null,
    useful_s: useful ? round(usefulMax / 1000, 1) : null,
    motion_pct: pct(motionMs),
    clip_high_mean: contactMs > 0 ? round(clipSum / contactMs, 3) : 0,
    red_median: roundOrNull(median(reds), 1),
    green_median: roundOrNull(median(greens), 1),
    exposure_locked_at_s: roundOrNull(lockedAt === null ? null : lockedAt / 1000, 1),
    imu_hz: imuHz,
  };
}

const CSV_FIELDS: (keyof SessionSummary)[] = [
  'started_at', 'format_version', 'duration_s', 'fps', 'contact_s', 'time_to_finger_s', 'time_to_stable_s',
  'stable_s', 'stable_pct', 'longest_stable_s', 'pulse_s', 'pulse_pct', 'longest_pulse_s',
  'cuts', 'cuts_per_min', 'bridged_steps', 'cut_causes',
  'sqi_median', 'perfusion_median', 'periodicity_median', 'bpm_median', 'bpm_s',
  'ready_s', 'verified_s', 'useful_s', 'motion_pct', 'clip_high_mean', 'red_median', 'green_median',
  'exposure_locked_at_s', 'imu_hz',
];

/** Una fila por sesión, la más vieja primero. Un dato que no existe queda vacío. */
export function sessionSummariesToCsv(sessions: SessionSummary[]): string {
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') {
      return Object.entries(value as Record<string, number>).map(([k, v]) => `${k}:${v}`).join(' ');
    }
    return String(value);
  };
  const rows = sessions.map((s) => CSV_FIELDS.map((field) => cell(s[field])).join(','));
  return [CSV_FIELDS.join(','), ...rows].join('\n') + '\n';
}

export type SessionTrend = 'better' | 'worse' | 'same';

/**
 * Compara una sesión con la anterior en lo que define la fase cero: más tiempo
 * estable, menos cortes, más pulso y mejor calidad. Cambios menores que el
 * margen se informan como iguales.
 */
export function compareSessions(current: SessionSummary, previous: SessionSummary): Record<'stable' | 'cuts' | 'pulse' | 'quality', SessionTrend> {
  const trend = (now: number | null, before: number | null, margin: number, higherIsBetter: boolean): SessionTrend => {
    if (now === null || before === null || Math.abs(now - before) < margin) return 'same';
    return now > before === higherIsBetter ? 'better' : 'worse';
  };
  return {
    stable: trend(current.stable_pct, previous.stable_pct, 3, true),
    cuts: trend(current.cuts_per_min, previous.cuts_per_min, 2, false),
    pulse: trend(current.pulse_pct, previous.pulse_pct, 3, true),
    quality: trend(current.sqi_median, previous.sqi_median, 3, true),
  };
}
