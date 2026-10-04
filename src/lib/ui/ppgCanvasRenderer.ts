import { CircularBuffer } from '../../utils/CircularBuffer';
import { isPhysiologicalRR } from '../../utils/physio';
import {
  buildRhythmPanel,
  ibiSegmentLabel,
  levelColor,
} from './ppgMonitorClinical';
import { drawWaveRibbon3D } from './ppg3dProjection';
import {
  drawBayColumnShaft,
  drawBayContactShadow,
  drawBayExtrusion,
  drawBayFaceGuide,
  drawBayFingerGuide,
  drawBayFrame,
  drawBayMark,
  drawBayPlate,
  drawBayScene,
  type BayTrace,
  type OpticalBayLayout,
} from './opticalBay';
import { drawFittedText, ellipsizeToWidth, fitFontPx } from './textFit';

export const FONT_MONO = 'ui-monospace, "SF Mono", "Roboto Mono", "JetBrains Mono", Consolas, monospace';

/**
 * PALETA CLÍNICA ICU — IEC 60601-1-8 + convenciones Philips IntelliVue / GE CARESCAPE.
 *
 * Fundamento (Fase 1):
 * - IEC 60601-1-8 Tab.2: rojo = alarma alta, amarillo = media, cyan = baja/informativa.
 * - Philips IFU (IFU MX100/X3): ECG/HR verde, SpO2/PLETH cyan, NBP blanco; GE usa
 *   amarillo para NIBP. Se adopta amarillo clínico para PA (distingue de texto blanco
 *   y coincide con GE) y verde ECG clásico #00FF41 para la onda PLETH/HR.
 * - APSF (2013): sin estándar único de color; posición jerárquica + morfología
 *   complementan al color (relevante para ~10% daltónicos rojo-verde).
 * - MDN "Optimizing canvas" (2026) + web.dev: sin shadowBlur, batch por estilo,
 *   offscreen para estáticos, alpha:false, coordenadas enteras.
 */
export const CLINICAL_PALETTE = {
  BG: '#000000',
  PANEL_BG: '#000000',
  PANEL_CARD_BG: '#050505',
  PANEL_BORDER: 'rgba(0, 255, 65, 0.22)',
  PANEL_BORDER_CYAN: 'rgba(103, 232, 249, 0.22)',
  PANEL_BORDER_YELLOW: 'rgba(253, 224, 71, 0.25)',
  PANEL_BORDER_DIM: 'rgba(148, 163, 184, 0.14)',
  GRID_MINOR: 'rgba(0, 255, 65, 0.10)',
  // WCAG 2.2 §1.4.11: la rejilla porta información (divisiones de tiempo y de amplitud),
  // luego es "gráfico objeto" y necesita ≥3:1 contra el negro. Los alfas anteriores
  // (0.13 / 0.22) quedaban en 1,9:1 y 2,4:1 — fallaban. Ver docs/optical-bay-design.md §6.
  GRID_MAJOR: 'rgba(0, 255, 65, 0.20)',
  GRID_CROSS: 'rgba(0, 255, 65, 0.30)',
  GRID_SEC: 'rgba(0, 255, 65, 0.28)',
  SCANLINE: 'rgba(255, 255, 255, 0.01)',
  BASELINE: 'rgba(0, 255, 65, 0.30)',
  // Trazo quirúrgico único: 2.0px, sin glow
  SIGNAL: '#00FF41',
  SIGNAL_DIM: 'rgba(0, 255, 65, 0.62)',
  SIGNAL_ARR: '#FF3333',
  SIGNAL_ARR_DIM: 'rgba(255, 51, 51, 0.62)',
  SIGNAL_IDLE: 'rgba(148, 163, 184, 0.72)',
  PEAK_NORMAL: '#00FF41',
  PEAK_ARR: '#FF3333',
  VALLEY: '#8494a8',
  TEXT_PRIMARY: '#ffffff',
  TEXT_SECONDARY: '#a9b7c9',
  // WCAG 2.2 §1.4.3 exige 4,5:1 en texto. rgba(148,163,184,0.65) daba 3,1:1 y #64748b
  // daba 4,4:1 (justo en el borde del fallo). Ver docs/optical-bay-design.md §6.
  TEXT_DIM: '#7a8ba0',
  TEXT_WARN: '#fde047',
  TEXT_DANGER: '#FF3333',
  TEXT_INFO: '#67e8f9',
  TEXT_VIOLET: '#a78bfa',
  SPO2: '#67e8f9',
  BP: '#fde047',
  HR: '#00FF41',
  ALARM_HIGH: '#FF3333',
  ALARM_MED: '#fde047',
  ALARM_LOW: '#67e8f9',
  // ── Jerarquía por fase (M0–M4): atenuación y énfasis guiados por señal real ──
  // Fase inactiva: celdas al 40% para que la guía de colocación sea el héroe.
  PHASE_DIM_ALPHA: 0.42,
  // Halo de latido periférico: verde clínico translúcido (sin shadowBlur por frame).
  BEAT_FRAME: 'rgba(0, 255, 65, 0.55)',
  BEAT_FRAME_ARR: 'rgba(255, 51, 51, 0.65)',
  // Guía de fase: píldora de alta legibilidad a distancia de brazo.
  GUIDE_PILL_BG: 'rgba(2, 8, 20, 0.82)',
  GUIDE_PILL_BORDER: 'rgba(255, 255, 255, 0.22)',
} as const;

/** Alias de compatibilidad: no romper imports existentes. */
export const COLORS = {
  BG_TOP: CLINICAL_PALETTE.BG,
  BG_BOTTOM: CLINICAL_PALETTE.BG,
  PANEL_BG: CLINICAL_PALETTE.PANEL_BG,
  PANEL_CARD_BG: CLINICAL_PALETTE.PANEL_CARD_BG,
  PANEL_BORDER: CLINICAL_PALETTE.PANEL_BORDER,
  PANEL_BORDER_CYAN: CLINICAL_PALETTE.PANEL_BORDER_CYAN,
  PANEL_BORDER_DIM: CLINICAL_PALETTE.PANEL_BORDER_DIM,
  GRID_MINOR: CLINICAL_PALETTE.GRID_MINOR,
  GRID_MAJOR: CLINICAL_PALETTE.GRID_MAJOR,
  GRID_CROSS: CLINICAL_PALETTE.GRID_CROSS,
  GRID_SEC: CLINICAL_PALETTE.GRID_SEC,
  SCANLINE: CLINICAL_PALETTE.SCANLINE,
  BASELINE: CLINICAL_PALETTE.BASELINE,
  SIGNAL: CLINICAL_PALETTE.SIGNAL,
  SIGNAL_BRIGHT: CLINICAL_PALETTE.SIGNAL,
  SIGNAL_CORE: '#ffffff',
  SIGNAL_GLOW: 'rgba(0, 0, 0, 0)',
  SIGNAL_ARR: CLINICAL_PALETTE.SIGNAL_ARR,
  SIGNAL_ARR_BRIGHT: CLINICAL_PALETTE.SIGNAL_ARR,
  SIGNAL_ARR_GLOW: 'rgba(0, 0, 0, 0)',
  PEAK_NORMAL: CLINICAL_PALETTE.PEAK_NORMAL,
  PEAK_ARR: CLINICAL_PALETTE.PEAK_ARR,
  VALLEY: CLINICAL_PALETTE.VALLEY,
  TEXT_PRIMARY: CLINICAL_PALETTE.TEXT_PRIMARY,
  TEXT_SECONDARY: CLINICAL_PALETTE.TEXT_SECONDARY,
  TEXT_DIM: CLINICAL_PALETTE.TEXT_DIM,
  TEXT_WARN: CLINICAL_PALETTE.TEXT_WARN,
  TEXT_DANGER: CLINICAL_PALETTE.TEXT_DANGER,
  TEXT_INFO: CLINICAL_PALETTE.TEXT_INFO,
  TEXT_VIOLET: CLINICAL_PALETTE.TEXT_VIOLET,
  SPO2: CLINICAL_PALETTE.SPO2,
  BP: CLINICAL_PALETTE.BP,
};

/**
 * TABLA DE CONSTANTES CONFIGURABLES PARA LAS ONDAS CARDÍACAS (CLINICAL PATIENT MONITOR)
 */
export const CARDIAC_WAVE_CONFIG = {
  WINDOW_MS: 3600,
  BUFFER_SIZE: 2500,
  VISUAL_DELAY_MS: 0,
  AMP_ATTACK: 0.15,
  AMP_RELEASE: 0.08,
  // Trazo clínico único: 2.0px exactos (Philips / GE). Sin glow.
  BASE_STROKE_WIDTH: 2.0,
  GLOW_STROKE_WIDTH: 2.0,
  CORE_STROKE_WIDTH: 2.0,
  LEADING_STROKE_WIDTH: 2.0,
  SHADOW_BLUR_BASE: 0,
  SHADOW_BLUR_LEADING: 0,
  SYS_PEAK_RADIUS: 2.8,
  DIA_VALLEY_RADIUS: 2.2,
  DIC_NOTCH_RADIUS: 2.0,
  ARR_WARNING_RADIUS: 9.0,
  ARR_WARNING_WIDTH: 1.6,
  HEAD_PULSE_BASE_RADIUS: 2.0,
  HEAD_PULSE_INNER_RADIUS: 2.0,
  WAVE_PAD_TOP: 24,
  WAVE_PAD_BOTTOM: 42,
  SWEEP_PULSE_DECAY: 0.91,
  PEAK_DEBOUNCE_MS: 250,
  DEFAULT_RR_INTERVAL_MS: 800,
  MIN_ARR_DURATION_MS: 400,
  MAX_ARR_DURATION_MS: 1500,
  ARR_RETRO_ALIGN_FACTOR: 0.35,
  ARR_ANTERO_ALIGN_FACTOR: 1.65,
  WAVE_SHARPNESS_EXPONENT: 1.05,
  ERASE_AHEAD_PX: 40,
};

export const TARGET_FPS = 60;
export const WINDOW_MS = CARDIAC_WAVE_CONFIG.WINDOW_MS;
export const BUFFER_SIZE = CARDIAC_WAVE_CONFIG.BUFFER_SIZE;
export const TREND_WINDOW_MS = 60_000;
export const TREND_MAX_POINTS = 240;
export const BEAT_HISTORY_MAX = 30;
export const VISUAL_DELAY_MS = CARDIAC_WAVE_CONFIG.VISUAL_DELAY_MS;
export const AMP_ATTACK = CARDIAC_WAVE_CONFIG.AMP_ATTACK;
export const AMP_RELEASE = CARDIAC_WAVE_CONFIG.AMP_RELEASE;

export interface WaveCoord {
  x: number;
  y: number;
  isArr: boolean;
  val: number;
  time: number;
}
const COORD_POOL_CAPACITY = 1024;
const RENDER_COORD_POOL: WaveCoord[] = Array.from({ length: COORD_POOL_CAPACITY }, () => ({
  x: 0,
  y: 0,
  isArr: false,
  val: 0,
  time: 0,
}));

/**
 * Traza una curva spline Catmull-Rom centrípeta (C1 continua) a través de los puntos.
 * Pasa exactamente por cada muestra fisiológica medida sin oscilaciones falsas ni recorte de picos.
 */
export function traceCatmullRomSpline(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number }[],
  startIdx = 0,
  endIdx = pts.length,
  tension = 0.5
): void {
  const count = endIdx - startIdx;
  if (count < 2) return;
  if (count === 2) {
    ctx.lineTo(pts[startIdx + 1].x, pts[startIdx + 1].y);
    return;
  }

  const factor = (1 - tension) / 3;

  for (let i = startIdx; i < endIdx - 1; i++) {
    const p0 = i > startIdx ? pts[i - 1] : { x: 2 * pts[i].x - pts[i + 1].x, y: 2 * pts[i].y - pts[i + 1].y };
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = i + 2 < endIdx ? pts[i + 2] : { x: 2 * pts[i + 1].x - pts[i].x, y: 2 * pts[i + 1].y - pts[i].y };

    const cp1x = p1.x + (p2.x - p0.x) * factor;
    const cp1y = p1.y + (p2.y - p0.y) * factor;
    const cp2x = p2.x - (p3.x - p1.x) * factor;
    const cp2y = p2.y - (p3.y - p1.y) * factor;

    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
  }
}

export interface PhysiologicalFiducials {
  systolicPeaks: { idx: number; x: number; y: number; val: number; isArr: boolean; riseTimeMs: number }[];
  dicroticNotches: { idx: number; x: number; y: number; val: number }[];
  tidalWaves: { idx: number; x: number; y: number; val: number }[];
  diastolicTroughs: { idx: number; x: number; y: number; val: number }[];
  maxDvDt: number; // Velocidad sistólica máxima dV/dt [unidades/seg]
  reflectionIndex: number; // hD / hS (%)
}

const FIDUCIAL_CAP = 256;
const FIDUCIAL_SCRATCH: PhysiologicalFiducials = {
  systolicPeaks: [],
  dicroticNotches: [],
  tidalWaves: [],
  diastolicTroughs: [],
  maxDvDt: 0,
  reflectionIndex: 0,
};

export function detectPhysiologicalFiducials(
  coords: WaveCoord[],
  count: number,
  midValue: number,
  safeRange: number,
): PhysiologicalFiducials {
  const systolicPeaks = FIDUCIAL_SCRATCH.systolicPeaks;
  const dicroticNotches = FIDUCIAL_SCRATCH.dicroticNotches;
  const tidalWaves = FIDUCIAL_SCRATCH.tidalWaves;
  const diastolicTroughs = FIDUCIAL_SCRATCH.diastolicTroughs;
  systolicPeaks.length = 0;
  dicroticNotches.length = 0;
  tidalWaves.length = 0;
  diastolicTroughs.length = 0;
  let maxDvDt = 0;
  let lastTroughTime = 0;
  let lastSystolicVal = 0;
  let lastDiastolicVal = 0;

  const n = Math.min(count, coords.length);
  if (n < 6) {
    FIDUCIAL_SCRATCH.maxDvDt = 0;
    FIDUCIAL_SCRATCH.reflectionIndex = 0;
    return FIDUCIAL_SCRATCH;
  }

  for (let i = 2; i < n - 2; i++) {
    const cPrev2 = coords[i - 2];
    const cPrev = coords[i - 1];
    const cCurr = coords[i];
    const cNext = coords[i + 1];
    const cNext2 = coords[i + 2];

    const dt = Math.max(1, Math.abs(cNext.time - cPrev.time)) / 1000;
    const d1 = (cNext.val - cPrev.val) / (2 * Math.max(1e-4, dt));
    const d2 = (cNext.val - 2 * cCurr.val + cPrev.val) / Math.max(1e-6, dt * dt);

    if (d1 > maxDvDt && cCurr.val > midValue) {
      maxDvDt = d1;
    }

    // 1. Valle Diastólico (mínimo local)
    if (cCurr.val < cPrev.val && cCurr.val < cNext.val && cCurr.val < cPrev2.val && cCurr.val < cNext2.val && cCurr.val < midValue) {
      if (diastolicTroughs.length < FIDUCIAL_CAP) {
        diastolicTroughs.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
      }
      lastTroughTime = cCurr.time;
    }

    // 2. Pico Sistólico (máximo local principal)
    if (cCurr.val > cPrev.val && cCurr.val > cNext.val && cCurr.val > cPrev2.val && cCurr.val > cNext2.val && cCurr.val > midValue + safeRange * 0.08) {
      const riseTime = lastTroughTime > 0 ? Math.max(40, Math.min(300, cCurr.time - lastTroughTime)) : 110;
      if (systolicPeaks.length < FIDUCIAL_CAP) {
        systolicPeaks.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val, isArr: cCurr.isArr, riseTimeMs: riseTime });
      }
      lastSystolicVal = cCurr.val;
    }

    // 3. Onda de Marea / Reflexión
    const isTidal = d1 < -0.10 && d2 > 0.18 && cCurr.val > midValue + safeRange * 0.04 && cPrev.val < cPrev2.val;
    if (isTidal) {
      if (tidalWaves.length === 0 || Math.abs(tidalWaves[tidalWaves.length - 1].x - cCurr.x) > 16) {
        if (tidalWaves.length < FIDUCIAL_CAP) {
          tidalWaves.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
        }
      }
    }

    // 4. Muesca Dícrota (cierre válvula aórtica)
    const isNotch = d1 < 0 && (cNext.val - cCurr.val) > (cCurr.val - cPrev.val) * 0.35 && cCurr.val > midValue - safeRange * 0.15;
    if (isNotch && systolicPeaks.length > 0 && (cCurr.x - systolicPeaks[systolicPeaks.length - 1].x) > 10) {
      if (dicroticNotches.length === 0 || Math.abs(dicroticNotches[dicroticNotches.length - 1].x - cCurr.x) > 18) {
        if (dicroticNotches.length < FIDUCIAL_CAP) {
          dicroticNotches.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
        }
        lastDiastolicVal = cCurr.val;
      }
    }
  }

  const reflectionIndex = lastSystolicVal > 0 ? Math.max(10, Math.min(95, Math.round((lastDiastolicVal / lastSystolicVal) * 100))) : 42;

  FIDUCIAL_SCRATCH.maxDvDt = maxDvDt;
  FIDUCIAL_SCRATCH.reflectionIndex = reflectionIndex;
  return FIDUCIAL_SCRATCH;
}

export interface PpgRectLike {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PpgPlotRect extends PpgRectLike {
  centerY: number;
}

export interface PpgLayout {
  width: number;
  height: number;
  header: PpgRectLike;
  metrics: PpgRectLike;
  plot: PpgPlotRect;
  /**
   * Plano del trazo: la región de `plot` a la derecha de la columna óptica. Comparte
   * altura y ventana temporal con `plot` y sólo cede ancho, de modo que la bahía
   * óptica nunca oculta un pico. Ver `docs/optical-bay-design.md` §3.3.
   */
  trace: PpgPlotRect;
  /** Columna óptica elevada: escena real + placa de estado + huella de contacto. */
  bay: OpticalBayLayout;
  trend: PpgRectLike;
  footer: PpgRectLike;
}

export interface HrvDisplay {
  sdnn: number;
  rmssd: number;
  pnn50: number;
  cv: number;
}

export interface BpmStats {
  min: number;
  max: number;
  sum: number;
  n: number;
}

export interface TrendPoint {
  t: number;
  bpm: number;
  isArr: boolean;
}

export interface BeatEntry {
  isArrhythmia: boolean;
  time: number;
  rr: number;
}

export interface AmplitudeStats {
  min: number;
  max: number;
  range: number;
}

export interface PpgRenderProps {
  quality: number;
  isFingerDetected: boolean;
  faceDetected?: boolean;
  measurementMode?: 'finger' | 'gym';
  isMonitoring: boolean;
  isPeak: boolean;
  preserveResults: boolean;
  bpm: number | null;
  spo2: number;
  rrIntervals: number[];
  elapsedTime: number;
  perfusionIndex: number;
  pressure?: { systolic: number; diastolic: number; confidence?: string; featureQuality?: number };
  bpStatus?: string;
  arrhythmiaStatus?: string;
  arrhythmiaCount: number;
  contactState?: string;
  acquisitionStatus?: string;
  getVideoElement?: () => HTMLVideoElement | HTMLCanvasElement | null;
  diagnostics?: {
    status?: string;
    message?: string;
    placementHint?: string;
    fingerPressure?: 'LIGHT' | 'IDEAL' | 'HEAVY';
    hasPulsatility?: boolean;
    acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY';
    acquisitionProgress?: number;
    sqm?: { fpsEffective?: number; timestampJitterMs?: number; underexposureRatio?: number };
    peakDetection?: {
      confidence?: number;
      agreement?: { elgendi?: number };
      fusedPeakTimes?: number[];
      elgendiPeakTimes?: number[];
      fusedPeakCount?: number;
      rejectedPeaks?: Array<{ index: number; reason: string; detector: string }>;
    };
  };
}

export interface PpgRenderState {
  layout: PpgLayout;
  props: PpgRenderProps;
  now: number;
  displayBpm: number;
  displaySpo2: number;
  displaySys: number;
  displayDia: number;
  hrv: HrvDisplay;
  bpmStats: BpmStats;
  bpmTrend: TrendPoint[];
  beatHistory: BeatEntry[];
  amplitudeStats: AmplitudeStats;
  waveGain: number;
  sweepPulse: number;
  ibiDisplay: number;
  buffer: CircularBuffer | null;
  lastArrhythmiaCount: number;
  pendingTrendArr: boolean;
  lastPeakProcessedTime: number;
  arrActiveUntil: number;
  traceRevealed: boolean;
  signalStrength: number;
  threeD?: { enabled: boolean; intensity?: number };
  /**
   * Fídulos calculados por `drawSignal` a partir de las muestras reales del buffer.
   * Los escribe `drawSignal` y los lee `drawTraceStatusBand` en el mismo frame, para no
   * recalcularlos y para no inventar el índice de reflexión cuando el trazo aún no tiene
   * muestras suficientes (en ese caso queda `undefined` y la banda omite el RI).
   */
  fiducials?: { maxDvDt?: number; reflectionIndex?: number };
}

/**
 * Curva fisiológica de contracción cardíaca (Sístole / Diástole en dos fases: lub-dub).
 */
export function getCardiacPulseScale(timeMs: number, bpm: number): number {
  if (bpm < 30) return 1.0;
  const cycleMs = 60000 / Math.max(30, Math.min(220, bpm));
  const phase = (timeMs % cycleMs) / cycleMs;
  if (phase < 0.12) {
    return 1.0 + Math.sin((phase / 0.12) * Math.PI) * 0.20;
  } else if (phase >= 0.14 && phase < 0.32) {
    const p2 = (phase - 0.14) / 0.18;
    return 1.0 + Math.sin(p2 * Math.PI) * 0.32;
  }
  return 1.0;
}

/**
 * Dibuja un icono de corazón clínico que late en sincronía con el gasto cardíaco.
 */
function drawHeartGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  pulseScale: number,
  color: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pulseScale, pulseScale);

  ctx.beginPath();
  const s = size * 0.5;
  ctx.moveTo(0, s * 0.4);
  ctx.bezierCurveTo(0, -s * 0.2, -s, -s * 0.9, -s, -s * 0.2);
  ctx.bezierCurveTo(-s, s * 0.4, 0, s * 0.9, 0, s * 1.3);
  ctx.bezierCurveTo(0, s * 0.9, s, s * 0.4, s, -s * 0.2);
  ctx.bezierCurveTo(s, -s * 0.9, 0, -s * 0.2, 0, s * 0.4);
  ctx.closePath();

  ctx.fillStyle = color;
  ctx.fill();

  ctx.restore();
}

/**
 * Dibuja el fondo de instrumentación: negro puro, sin gradientes por frame.
 * (El gradiente anterior costaba un createLinearGradient + fillRect por frame).
 */
export function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, W, H);
}

/**
 * Encabezado de telemetría médica en tiempo real (IEC 60601-2-27 compliant).
 *
 * Tres carriles —estado / sesión / fluidez— con anchos **medidos**: cada carril reserva su
 * ancho y su texto se auto-ajusta dentro. Antes el estado arrancaba en x=28 sin medir y
 * chocaba con el badge central fijo de 190 px ("SENSOR ÓPTI"), ver
 * `docs/optical-bay-design.md` §1 D11.
 */
export function drawHeader(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { header } = state.layout;
  const { isFingerDetected, faceDetected, measurementMode, elapsedTime: elapsed, diagnostics } = state.props;
  const isGym = measurementMode === 'gym';
  const detected = isGym ? (faceDetected ?? isFingerDetected) : isFingerDetected;

  ctx.fillStyle = '#000000';
  ctx.fillRect(header.x, header.y, header.w, header.h);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(header.y + header.h) + 0.5);
  ctx.lineTo(header.w, Math.round(header.y + header.h) + 0.5);
  ctx.stroke();

  const pad = 12;
  const dotX = pad + 6;
  const dotY = header.y + header.h / 2;

  // Carril central: es lo único con ancho fijo reservado. 140 px (antes 168) deja al
  // carril izquierdo ~87 px, suficientes para "SENSOR LISTO" a 11 px (~73 px) sin
  // recortar, y al derecho ~116 px para "30 FPS Δ0.0ms".
  const centerBadgeW = 140;
  const centerBadgeH = 22;
  const centerBadgeX = Math.round(header.w / 2 - centerBadgeW / 2);
  const centerBadgeY = header.y + (header.h - centerBadgeH) / 2;

  // 1. Estado del sensor (carril izquierdo). El anillo hueco añade redundancia de forma
  //    (no sólo color) para daltonismo, según APSF 2013.
  const leftAvailW = centerBadgeX - pad - 8 - (dotX + 11);
  // Rótulo corto: el carril izquierdo medía ~73 px, así que
  // "SENSOR ÓPTICO ESTABLE" se recortaba a "SENSOR ÓPT…". El detalle largo
  // (escena, encuadre, ritmo) ya viven en la bahía y en la placa de estado.
  const headerStatusText = detected
    ? (isGym ? 'rPPG LISTO' : 'SENSOR LISTO')
    : (isGym ? 'ENFOCAR ROSTRO' : 'COLOCAR DEDO');

  ctx.beginPath();
  ctx.arc(Math.round(dotX), Math.round(dotY), detected ? 5 : 4, 0, Math.PI * 2);
  ctx.fillStyle = detected ? CLINICAL_PALETTE.HR : CLINICAL_PALETTE.TEXT_DIM;
  ctx.fill();
  if (!detected) {
    ctx.strokeStyle = CLINICAL_PALETTE.TEXT_DIM;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = detected ? '#ffffff' : CLINICAL_PALETTE.TEXT_DIM;
  const leftPx = fitFontPx(ctx, headerStatusText, leftAvailW, 11, 11, FONT_MONO);
  ctx.fillText(ellipsizeToWidth(ctx, headerStatusText, leftAvailW), dotX + 11, dotY + leftPx * 0.36);

  // 2. Reloj de sesión y diagnóstico de fase (carril central)
  const d = new Date(state.now);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const t = Math.max(0, Math.floor(elapsed || 0));
  const em = String(Math.floor(t / 60)).padStart(2, '0');
  const es = String(t % 60).padStart(2, '0');

  const diag = diagnostics;
  const stage = diag?.acquisitionStage;

  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.roundRect(centerBadgeX, centerBadgeY, centerBadgeW, centerBadgeH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.stroke();

  const centerInset = 9;
  if (detected && stage === 'STABILIZING') {
    const pct = Math.round((diag?.acquisitionProgress ?? 0) * 100);
    ctx.fillStyle = CLINICAL_PALETTE.SPO2;
    drawFittedText(
      ctx, `ESTABILIZANDO ${pct}%`, header.w / 2, centerBadgeY + 15,
      centerBadgeW - centerInset * 2, 11, 11, FONT_MONO
    );
  } else if (diag?.status && diag.status !== 'VALID' && diag.status !== 'WARMUP') {
    const friendly = diag.status === 'NO_FACE' ? 'SIN ROSTRO'
      : diag.status === 'NO_FINGER' ? 'SIN DEDO'
      : diag.status.replace(/_/g, ' ');
    ctx.fillStyle = CLINICAL_PALETTE.ALARM_HIGH;
    drawFittedText(
      ctx, `⚠ ${friendly}`, header.w / 2, centerBadgeY + 15,
      centerBadgeW - centerInset * 2, 11, 11, FONT_MONO
    );
  } else {
    const centerText = state.props.isMonitoring ? `SESIÓN ${em}:${es}` : `${hh}:${mm}:${ss} UTC`;
    ctx.fillStyle = state.props.isMonitoring ? CLINICAL_PALETTE.HR : COLORS.TEXT_SECONDARY;
    drawFittedText(
      ctx, centerText, header.w / 2, centerBadgeY + 15,
      centerBadgeW - centerInset * 2, 11, 11, FONT_MONO, { weight: 'normal' }
    );
  }

  // 3. Telemetría de fluidez (carril derecho, medido)
  const fpsEff = diag?.sqm?.fpsEffective ?? 60;
  const jitterMs = diag?.sqm?.timestampJitterMs ?? 0;
  const rightText = `${fpsEff.toFixed(0)} FPS Δ${jitterMs.toFixed(1)}ms`;
  const rightAvailW = header.w - pad - (centerBadgeX + centerBadgeW + 8);
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
  const rightPx = fitFontPx(ctx, rightText, rightAvailW, 11, 11, FONT_MONO, 'normal');
  ctx.textAlign = 'right';
  ctx.fillText(ellipsizeToWidth(ctx, rightText, rightAvailW), header.w - pad, dotY + rightPx * 0.36);
}

/**
 * Barra de métricas tipo ICU Bedside — jerarquía por criticidad (IEC 60601-1-8).
 * HR 45% (primaria) · SpO2 25% · NIBP 20% · ARR 10% (compacto).
 * Fondo negro puro, números grandes de máximo contraste, sin tarjetas gaming.
 */
export function drawMetricsBar(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { metrics } = state.layout;
  const { pressure, arrhythmiaStatus: arr, arrhythmiaCount: arrCnt } = state.props;

  ctx.fillStyle = '#000000';
  ctx.fillRect(metrics.x, metrics.y, metrics.w, metrics.h);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(metrics.y + metrics.h) + 0.5);
  ctx.lineTo(metrics.w, Math.round(metrics.y + metrics.h) + 0.5);
  ctx.stroke();

  const padX = 8;
  const gap = 6;
  const totalW = metrics.w - padX * 2 - gap * 3;
  // Reparto con espacio para los valores más largos: `139/77` a 11 px monoespaciada
  // ocupa ~40 px, así que NIBP necesita más que el 20% clásico.
  const hrW = Math.floor(totalW * 0.44);
  const spo2W = Math.floor(totalW * 0.22);
  const bpW = Math.floor(totalW * 0.21);
  const arrW = totalW - hrW - spo2W - bpW;
  const cardH = metrics.h - 8;
  const cardY = metrics.y + 4;

  const dispBpm = state.displayBpm;
  const dispSpo2 = state.displaySpo2;
  const dispSys = state.displaySys;
  const dispDia = state.displayDia;

  // ── Jerarquía por fase (M1/M2 vs M3): sin señal estable, las métricas se
  // atenúan al 42% para que la guía de colocación/progreso sea el héroe visual
  // (M3 Expressive: un solo hero por pantalla). Datos 100% reales.
  const phaseReady = state.traceRevealed;
  const metricsDim = !phaseReady;

  /**
   * Celda de métrica con tipografía **medida**: etiqueta, valor, unidad y estado se
   * auto-ajustan al ancho real de la celda y se recortan con elipsis si el suelo
   * tipográfico (11 px, Material 3 `typescale-label-small`) impide que quepan.
   *
   * Antes el tamaño era fijo: `NIBP "139/77"` a 22 px monoespaciada (~79 px) dentro de
   * una celda de 75 px, y `● VARIACIÓN` a 8 px dentro de 37 px, se dibujaban encima de
   * la celda vecina (`docs/optical-bay-design.md` §1 D6).
   */
  const drawMetricCell = (
    x: number, w: number, accent: string,
    label: string, value: string, valuePx: number,
    unit: string, status: string, subLeft: string, subRight: string,
    dimCell = false,
  ): void => {
    const innerX = x + 8;
    const innerW = w - 16;
    const labelBaseline = cardY + 16;
    const bottomBaseline = cardY + cardH - 7;

    ctx.save();
    if (dimCell) ctx.globalAlpha = CLINICAL_PALETTE.PHASE_DIM_ALPHA;
    ctx.fillStyle = '#000000';
    ctx.fillRect(x, cardY, w, cardH);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(x) + 0.5, Math.round(cardY) + 0.5, Math.round(w) - 1, Math.round(cardH) - 1);
    // Acento superior clínico 2px
    ctx.fillStyle = accent;
    ctx.fillRect(x + 1, cardY + 1, w - 2, 2);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const labelReserved = subRight ? innerW * 0.56 : innerW;
    ctx.fillStyle = CLINICAL_PALETTE.TEXT_SECONDARY;
    const labelPx = fitFontPx(ctx, label, labelReserved, 11, 11, FONT_MONO);
    ctx.fillText(ellipsizeToWidth(ctx, label, labelReserved), innerX, labelBaseline + (labelPx - 11));

    if (subRight) {
      ctx.fillStyle = CLINICAL_PALETTE.TEXT_PRIMARY;
      const subPx = fitFontPx(ctx, subRight, innerW * 0.42, 11, 11, FONT_MONO, 'normal');
      ctx.textAlign = 'right';
      ctx.fillText(ellipsizeToWidth(ctx, subRight, innerW * 0.42), x + w - 8, labelBaseline + (subPx - 11));
      ctx.textAlign = 'left';
    }

    // El valor se dimensiona contra el ancho disponible y contra el hueco hasta la
    // línea de base inferior, de modo que jamás invade la unidad.
    const valueTop = labelBaseline + 3;
    const valueRoom = Math.max(10, bottomBaseline - 2 - valueTop);
    ctx.fillStyle =
      value === '--' || value === '--/--'
        ? CLINICAL_PALETTE.TEXT_DIM
        : accent === 'rgba(148, 163, 184, 0.25)'
          ? '#ffffff'
          : accent;
    const px = Math.min(
      fitFontPx(ctx, value, innerW, valuePx, 11, FONT_MONO),
      Math.round(valueRoom * 1.32)
    );
    ctx.fillText(ellipsizeToWidth(ctx, value, innerW), innerX, valueTop + px * 0.78);

    // Unidad a la izquierda y estado a la derecha: ambos medidos, nunca solapados.
    // El reparto 0,34/0,62 deja sitio a los descriptores clínicos largos
    // ("BRADICARDIA" son 11 caracteres, ~73 px a 11 px monoespaciada).
    ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
    fitFontPx(ctx, unit, innerW * 0.34, 11, 11, FONT_MONO, 'normal');
    ctx.fillText(ellipsizeToWidth(ctx, unit, innerW * 0.34), innerX, bottomBaseline);
    if (status) {
      ctx.fillStyle = accent === 'rgba(148, 163, 184, 0.25)' ? CLINICAL_PALETTE.TEXT_DIM : accent;
      fitFontPx(ctx, status, innerW * 0.62, 11, 11, FONT_MONO);
      ctx.textAlign = 'right';
      ctx.fillText(ellipsizeToWidth(ctx, status, innerW * 0.62), x + w - 8, bottomBaseline);
      ctx.textAlign = 'left';
    }
    if (subLeft) {
      ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
      fitFontPx(ctx, subLeft, innerW * 0.5, 11, 11, FONT_MONO, 'normal');
      ctx.textAlign = 'right';
      ctx.fillText(ellipsizeToWidth(ctx, subLeft, innerW * 0.5), x + w - 8, labelBaseline);
      ctx.textAlign = 'left';
    }
    ctx.restore();
  };

  // ── HR (45%) ──
  const hrAccent = dispBpm <= 0 ? 'rgba(148, 163, 184, 0.25)'
    : dispBpm < 50 ? CLINICAL_PALETTE.ALARM_HIGH
    : dispBpm < 60 ? CLINICAL_PALETTE.ALARM_MED
    : dispBpm <= 100 ? CLINICAL_PALETTE.HR
    : dispBpm <= 120 ? CLINICAL_PALETTE.ALARM_MED
    : CLINICAL_PALETTE.ALARM_HIGH;
  const hrValuePx = hrW < 150 ? 44 : 52;
  let hrStatus = '';
  if (dispBpm > 0) {
    if (dispBpm < 50) hrStatus = 'BRADICARDIA';
    else if (dispBpm < 60) hrStatus = 'BRADICARDIA';
    else if (dispBpm <= 100) hrStatus = 'SINUSAL';
    else if (dispBpm <= 120) hrStatus = 'TAQUICARDIA';
    else hrStatus = 'TAQUI. SEVERA';
  }
  const hrX = padX;
  // Pop de latido REAL: en el instante del pico (sweepPulse) el número crece
  // +3px y el corazón escala por curva fisiológica. Sin señal estable: atenuado.
  const beatPop = phaseReady && dispBpm > 0 ? Math.max(0, Math.min(1, state.sweepPulse)) : 0;
  const hrValuePxBeat = hrValuePx + Math.round(beatPop * 3);
  // El rango min–max de la sesión ya lo publica el carril de estadísticas de la tira de
  // tendencia ("min · max · media"); aquí sólo iba a duplicarlo y a pisar el valor
  // grande, así que la celda HR queda limpia (regla de un-hecho-un-lugar).
  drawMetricCell(hrX, hrW, hrAccent, '♥ HR', dispBpm > 0 ? String(dispBpm) : '--', hrValuePxBeat, 'BPM', hrStatus, '', '', metricsDim);
  const pulseScale = getCardiacPulseScale(state.now, dispBpm);
  if (dispBpm > 0 && phaseReady) {
    drawHeartGlyph(ctx, hrX + hrW - 16, cardY + 14, 11 + beatPop * 3, pulseScale, hrAccent);
    // Anillo de latido: redundancia de forma del pulso (visible aun sin color).
    if (beatPop > 0.35) {
      ctx.beginPath();
      ctx.arc(Math.round(hrX + hrW - 16), Math.round(cardY + 14), Math.round(10 + (1 - beatPop) * 8), 0, Math.PI * 2);
      ctx.strokeStyle = beatPop > 0.7 ? hrAccent : 'rgba(255,255,255,0.25)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  // ── SpO2 ──
  const spo2Accent = dispSpo2 <= 0 ? 'rgba(148, 163, 184, 0.25)'
    : dispSpo2 >= 95 ? CLINICAL_PALETTE.SPO2
    : dispSpo2 >= 90 ? CLINICAL_PALETTE.ALARM_MED
    : CLINICAL_PALETTE.ALARM_HIGH;
  const spo2X = hrX + hrW + gap;
  const spo2Px = spo2W < 110 ? 40 : 48;
  // Vocabulario de zona corto: la celda da ~41 px para el descriptor, y
  // "FUERA RANGO" (11 caracteres) se recortaba a "FUERA…".
  let spo2Status = '';
  if (dispSpo2 > 0) {
    if (dispSpo2 >= 95) spo2Status = 'RANGO';
    else if (dispSpo2 >= 90) spo2Status = 'BAJA';
    else spo2Status = 'FUERA';
  }
  // El PI ya vive en la banda de estado del plano del trazo; aquí sólo se duplicaba.
  drawMetricCell(spo2X, spo2W, spo2Accent, 'SpO2·EXP', dispSpo2 > 0 ? `${dispSpo2}%` : '--', spo2Px, '%', spo2Status, '', '', metricsDim);

  // ── NIBP (20%) ──
  const sys = dispSys > 0 ? dispSys : pressure?.systolic || 0;
  const dia = dispDia > 0 ? dispDia : pressure?.diastolic || 0;
  const bpAccent = sys <= 0 ? 'rgba(148, 163, 184, 0.25)'
    : sys >= 140 || dia >= 90 ? CLINICAL_PALETTE.ALARM_HIGH
    : sys >= 130 || dia >= 80 ? CLINICAL_PALETTE.ALARM_MED
    : sys < 90 || dia < 60 ? CLINICAL_PALETTE.ALARM_MED
    : CLINICAL_PALETTE.BP;
  const bpX = spo2X + spo2W + gap;
  const bpPending =
    state.props.isMonitoring &&
    sys <= 0 &&
    (state.props.bpStatus === 'INSUFFICIENT_WINDOW' ||
      state.props.bpStatus === 'NO_VALID_SIGNAL' ||
      state.props.bpStatus === 'WARMUP');
  let bpStatus = '';
  if (sys > 0) {
    if (sys >= 140 || dia >= 90) bpStatus = 'ALTA';
    else if (sys >= 130 || dia >= 80) bpStatus = 'LÍMITE';
    else if (sys < 90 || dia < 60) bpStatus = 'BAJA';
    else bpStatus = 'RANGO';
  }
  // La unidad es siempre la física (mmHg). El MAP derivado no se muestra: es
  // `dia + (sys−dia)/3`, es decir una función de los dos números que ya están en la celda
  // (`sys/dia`), y caberlo hacía que la etiqueta se solapara con el valor ("NIBP·MAP").
  drawMetricCell(bpX, bpW, bpAccent, 'NIBP·EXP', sys > 0 ? `${sys}/${dia}` : bpPending ? '···' : '--/--', bpW < 110 ? 22 : 26, 'mmHg', bpStatus, '', '', metricsDim);

  // ── ARR compacto (10%): LED + conteo, veredicto único de ArrhythmiaProcessor ──
  // Redundancia IEC/daltonismo: peligro = doble borde + franja ▲ + texto, no solo rojo.
  const arrX = bpX + bpW + gap;
  const rhythm = buildRhythmPanel(arr, arrCnt ?? 0, state.props.rrIntervals ?? [], state.hrv);
  const arrAccent = rhythm.level === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH
    : rhythm.level === 'warn' ? CLINICAL_PALETTE.ALARM_MED
    : 'rgba(148, 163, 184, 0.25)';
  ctx.save();
  if (metricsDim && rhythm.level !== 'danger') ctx.globalAlpha = CLINICAL_PALETTE.PHASE_DIM_ALPHA;
  ctx.fillStyle = '#000000';
  ctx.fillRect(arrX, cardY, arrW, cardH);
  ctx.strokeStyle = arrAccent;
  ctx.lineWidth = rhythm.level === 'danger' ? 2 : 1;
  ctx.strokeRect(Math.round(arrX) + 0.5, Math.round(cardY) + 0.5, Math.round(arrW) - 1, Math.round(cardH) - 1);
  if (rhythm.level === 'danger') {
    // Segundo borde discontinuo: patrón táctil además del color.
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(Math.round(arrX + 3) + 0.5, Math.round(cardY + 3) + 0.5, Math.round(arrW) - 7, Math.round(cardH) - 7);
    ctx.setLineDash([]);
  }
  ctx.fillStyle = arrAccent;
  ctx.fillRect(arrX + 1, cardY + 1, arrW - 2, 2);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const arrInnerX = arrX + 8;
  const arrInnerW = arrW - 16;
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_SECONDARY;
  ctx.fillText('ARR', arrInnerX, cardY + 16);
  // LED IEC (sólido: sin flashing en canvas estático por frame)
  const ledX = Math.round(arrInnerX + 5);
  const ledY = Math.round(cardY + 34);
  ctx.beginPath();
  ctx.arc(ledX, ledY, 5, 0, Math.PI * 2);
  ctx.fillStyle = rhythm.level === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH : rhythm.level === 'warn' ? CLINICAL_PALETTE.ALARM_MED : '#22c55e';
  ctx.fill();

  const arrCount = String(arrCnt ?? 0);
  ctx.fillStyle = '#ffffff';
  fitFontPx(ctx, arrCount, arrInnerW * 0.72, arrW < 70 ? 18 : 22, 11, FONT_MONO);
  ctx.fillText(ellipsizeToWidth(ctx, arrCount, arrInnerW * 0.72), arrInnerX, cardY + cardH - 20);

  // Veredicto corto: la celda de arritmia mide ~33 px útiles, así que "▲ ARRITMIA" y
  // "▲ VARIACIÓN" se recortaban. Se usa el vocabulario de zona del resto de celdas.
  const verdict = rhythm.level === 'danger' ? '▲ ALTA' : rhythm.level === 'warn' ? '▲ VAR' : 'OK';
  ctx.fillStyle = rhythm.level === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH : rhythm.level === 'warn' ? CLINICAL_PALETTE.ALARM_MED : CLINICAL_PALETTE.TEXT_DIM;
  drawFittedText(
    ctx, verdict, arrInnerX + arrInnerW / 2, cardY + cardH - 6, arrInnerW, 11, 11, FONT_MONO
  );
  ctx.restore();
}

/**
 * Cache offscreen para la rejilla del plano de trazado (ultra-optimización 60-120 fps).
 *
 * CALIBRACIÓN HONESTA: la rejilla se deriva de la **velocidad de barrido real** del trazo,
 * `pxPerSecond = traceW / (WINDOW_MS/1000)`. Antes se anunciaban divisiones de 1 s a
 * `25·pxPerMm = 250 px` mientras los datos barrían 376 px en 3,6 s (= 104 px/s): la
 * rejilla, sus divisiones y los rótulos `-Ns` se contradecían por un factor 2,4
 * (`docs/optical-bay-design.md` §1 D13 y §3.5).
 *
 * De `pxPerSecond` sale además `pxPerMm = pxPerSecond/25`, con lo que el "25 mm/s" del
 * pulso de calibración pasa a ser literalmente cierto.
 */
let gridCacheCanvas: HTMLCanvasElement | null = null;
let gridCacheKey = '';

/** Divisiones temporales del plano de trazado. */
export const TRACE_MINOR_DIV_S = 0.2;
export const TRACE_MAJOR_DIV_S = 1;

/** Velocidad de barrido efectiva del trazo, en px de CSS por segundo. */
export function sweepPxPerSecond(traceW: number): number {
  return traceW / (WINDOW_MS / 1000);
}

function renderCachedECGGrid(traceW: number, traceH: number, dpr: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.floor(traceW * dpr);
  c.height = Math.floor(traceH * dpr);
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Fondo del canal de trazado: negro puro instrumentación
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, traceW, traceH);

  const pxPerSecond = sweepPxPerSecond(traceW);
  const pxPerMm = pxPerSecond / 25;
  // Minor 0,2 s · Major 1 s: derivados del barrido, no de constantes inventadas.
  const minor = Math.max(6, pxPerSecond * TRACE_MINOR_DIV_S);
  const major = Math.max(18, pxPerSecond * TRACE_MAJOR_DIV_S);
  const snap = (v: number) => Math.floor(v) + 0.5;

  // 1. Rejilla menor (0,2 s)
  ctx.strokeStyle = COLORS.GRID_MINOR;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let x = 0; x <= traceW; x += minor) {
    const sx = snap(x);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, traceH);
  }
  for (let y = 0; y <= traceH; y += minor) {
    const sy = snap(y);
    ctx.moveTo(0, sy);
    ctx.lineTo(traceW, sy);
  }
  ctx.stroke();

  // 2. Rejilla mayor (1 s)
  ctx.strokeStyle = COLORS.GRID_MAJOR;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  for (let x = 0; x <= traceW; x += major) {
    const sx = snap(x);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, traceH);
  }
  for (let y = 0; y <= traceH; y += major) {
    const sy = snap(y);
    ctx.moveTo(0, sy);
    ctx.lineTo(traceW, sy);
  }
  ctx.stroke();

  // 3. Marcas de 1 s más gruesas, ancladas al origen del barrido (derecha).
  ctx.strokeStyle = COLORS.GRID_SEC;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let x = traceW; x >= -major; x -= major) {
    const sx = snap(x);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, traceH);
  }
  ctx.stroke();

  // 4. Pulso de calibración: 10 mm reales a la velocidad de barrido declarada.
  const calX = 8;
  const calW = Math.max(8, pxPerMm * 10);
  const calH = pxPerMm * 10;
  const centerY = traceH / 2;
  ctx.strokeStyle = 'rgba(0, 255, 65, 0.55)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(calX, snap(centerY));
  ctx.lineTo(calX + 2, snap(centerY));
  ctx.lineTo(calX + 2, snap(centerY - calH / 2));
  ctx.lineTo(calX + 2 + calW, snap(centerY - calH / 2));
  ctx.lineTo(calX + 2 + calW, snap(centerY));
  ctx.lineTo(calX + calW + 4, snap(centerY));
  ctx.stroke();

  ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  drawFittedText(ctx, '10 mm', calX, centerY - calH / 2 - 5, traceW - 16, 11, 11, FONT_MONO, {
    align: 'left',
  });

  // 5. Línea base cero (discreta)
  ctx.strokeStyle = CLINICAL_PALETTE.BASELINE;
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(0, snap(centerY));
  ctx.lineTo(traceW, snap(centerY));
  ctx.stroke();
  ctx.setLineDash([]);

  // 6. Marco clínico perimetral
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0, 0, traceW, traceH);

  // 7. Marco clínico perimetral. La marca de agua NO se hornea aquí: se dibuja en el
  //    carril inferior de `drawECGGrid`, porque arriba comparte fila con la banda de
  //    estado y la cubría.

  return c;
}

/**
 * Dibuja la rejilla clínica del plano del trazo (blit de la caché offscreen) y sus rótulos
 * de tiempo **dentro** de un carril reservado en el borde inferior del propio plano.
 * Antes se escribían en `plot.y + plot.h + 12`, dentro de la banda de tendencia, y en 2D
 * quedaban tapados por el tacograma mientras en 3D sobrevivían (D9).
 */
export function drawECGGrid(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { trace } = state.layout;
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  const key = `${trace.w}_${trace.h}_${dpr}`;

  if (!gridCacheCanvas || gridCacheKey !== key) {
    gridCacheCanvas = renderCachedECGGrid(trace.w, trace.h, dpr);
    gridCacheKey = key;
  }

  // Blit ultra-rápido de la imagen pre-renderizada (sin suavizado: bitmap nítido).
  // Sin señal revelada la rejilla baja al 45%: una retícula de 25 líneas verdes a plena
  // intensidad sobre un plano vacío era el ruido dominante de la pantalla, y la jerarquía
  // visual exige que el héroe sea la bahía óptica mientras no hay datos
  // (`docs/optical-bay-design.md` §4).
  const prevSmoothing = ctx.imageSmoothingEnabled;
  const prevAlpha = ctx.globalAlpha;
  if (!state.traceRevealed) ctx.globalAlpha = 0.45;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(gridCacheCanvas, Math.round(trace.x), Math.round(trace.y), Math.round(trace.w), Math.round(trace.h));
  ctx.imageSmoothingEnabled = prevSmoothing;
  ctx.globalAlpha = prevAlpha;

  // Rótulos de tiempo en un carril propio: fondo sólido + 11 px (M3 label-small).
  // El carril lleva dos mitades: tiempo a la izquierda, marca de agua a la derecha. La
  // antigua "0.5–40 Hz" no era una magnitud de un trazado temporal, así que se sustituyó
  // por magnitudes verificables del propio trazado.
  const laneH = 18;
  const laneY = Math.round(trace.y + trace.h - laneH);
  const seconds = Math.floor(WINDOW_MS / 1000);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
  ctx.fillRect(Math.round(trace.x), laneY, Math.round(trace.w), laneH);

  const markText = `PLETH ${(WINDOW_MS / 1000).toFixed(1)}s · 25 mm/s`;
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
  ctx.font = `11px ${FONT_MONO}`;
  // La marca reserva su ancho MEDIDO y los rótulos de tiempo ocupan sólo lo que queda a su
  // izquierda: al repartir la fila al 50/50 el "-0s" caía encima de "PLETH" (visibles
  // superpuestos en `gym`, donde el plano del trazo mide ~198 px).
  const markMaxW = Math.min(trace.w * 0.46, 132);
  const markW = Math.min(ctx.measureText(markText).width, markMaxW);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(ellipsizeToWidth(ctx, markText, markMaxW), Math.round(trace.x + trace.w - 6), laneY + laneH / 2 + 0.5);

  ctx.textAlign = 'center';
  const cellW = trace.w / seconds;
  const timeRight = trace.x + trace.w - markW - 12;
  for (let s = 0; s <= seconds; s++) {
    if (cellW < 26) break;
    const x = Math.round(timeRight - s * cellW);
    if (x < trace.x + 12) break;
    ctx.fillText(`-${s}s`, x, laneY + laneH / 2 + 0.5);
  }
  ctx.textBaseline = 'alphabetic';
}

/**
 * Banda de estado del trazo, pegada al borde superior derecho del **plano del trazo**
 * (no del plot): queda fuera de la columna óptica y no compite con la placa de la bahía.
 *
 * Antes esta cápsula repetía el SQI, que ya vive en el badge superior del DOM. Aplicando
 * la regla de un-hecho-un-lugar (`docs/optical-bay-design.md` §4) queda sólo lo que no
 * existe en ninguna otra superficie: estado de sesión, perfusión (PI) y reflexión (RI).
 */
export function drawTraceStatusBand(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState
): void {
  const { trace } = state.layout;
  const p = state.props;
  const laneH = 20;
  const laneW = Math.min(trace.w - 8, 178);
  if (laneW < 110) return;
  const laneX = Math.round(trace.x + trace.w - laneW - 4);
  const laneY = Math.round(trace.y + 4);

  const isRec = p.isMonitoring;
  const pi = p.perfusionIndex || 0;
  // El RI sólo aparece si `drawSignal` publicó fídulos reales en este frame; si no,
  // se omite en lugar de mostrar un 0 inventado (política de honestidad clínica).
  const ri = state.fiducials?.reflectionIndex;
  const text =
    isRec
      ? ri == null
        ? `EN VIVO · PI ${(pi * 100).toFixed(2)}%`
        : `EN VIVO · PI ${(pi * 100).toFixed(2)}% · RI ${ri.toFixed(0)}%`
      : ri == null
        ? `PAUSA · PI ${(pi * 100).toFixed(2)}%`
        : `PAUSA · PI ${(pi * 100).toFixed(2)}% · RI ${ri.toFixed(0)}%`;
  const textW = laneW - 30;

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
  ctx.beginPath();
  ctx.roundRect(laneX, laneY, laneW, laneH, 5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(laneX + 10, laneY + laneH / 2, 3, 0, Math.PI * 2);
  ctx.fillStyle = isRec ? CLINICAL_PALETTE.ALARM_HIGH : CLINICAL_PALETTE.TEXT_DIM;
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isRec ? '#fca5a5' : CLINICAL_PALETTE.TEXT_SECONDARY;
  fitFontPx(ctx, text, textW, 11, 11, FONT_MONO, 'normal');
  ctx.textAlign = 'left';
  ctx.fillText(ellipsizeToWidth(ctx, text, textW), laneX + 18, laneY + laneH / 2 + 0.5);
  ctx.textBaseline = 'alphabetic';
  ctx.restore();
}

/**
 * Guía contextual REAL de dedo/presión/luz. Deriva SOLO de telemetría medida:
 * saturationRatio (sobrepresión/saturación), underexposureRatio (poca luz o dedo flojo),
 * perfusionIndex, contactState y quality. Nunca inventa.
 *
 * Devuelve titular + detalle para la placa sólida de la bahía. Los rótulos son cortos a
 * propósito: la placa mide ~135 px de ancho y todo texto pasa por `fitFontPx`; antes se
 * imprimían sin medir a 12/10 px y además chocaban con el rótulo de modo (D12).
 */
export function resolveFingerGuidance(state: PpgRenderState): { main: string; sub: string; tone: 'ok' | 'warn' | 'danger' } {
  const p = state.props;
  const sqm = (p.diagnostics?.sqm ?? {}) as { saturationRatio?: number; underexposureRatio?: number; fpsEffective?: number };
  const sat = sqm.saturationRatio ?? 0;
  const under = sqm.underexposureRatio ?? 0;
  const pi = p.perfusionIndex ?? 0;
  const cs = p.contactState ?? '';
  const q = p.quality ?? 0;
  const isGym = p.measurementMode === 'gym';
  if (isGym) {
    const face = p.faceDetected ?? p.isFingerDetected;
    if (!face) return { main: 'COLOCA TU ROSTRO', sub: '30–60 cm · luz frontal', tone: 'warn' };
    if (q < 30) return { main: 'QUIETO · MIRA AL FRENTE', sub: 'Mejora la luz frontal', tone: 'warn' };
    return { main: 'LECTURA EN CURSO', sub: 'Mantén la posición', tone: 'ok' };
  }
  if (sat > 0.15) return { main: 'AFLOJA LA PRESIÓN', sub: 'Sin apretar más el dedo', tone: 'danger' };
  if (under > 0.35) return { main: 'PRESIONA UN POCO MÁS', sub: 'Cubre lente y flash', tone: 'warn' };
  if (cs === 'NO_CONTACT') return { main: 'CUBRE EL LENTE', sub: 'Yema + flash, sin apretar', tone: 'warn' };
  if (cs === 'UNSTABLE_CONTACT' || q < 30) {
    if (pi > 0 && pi < 0.005) return { main: 'AJUSTA SIN MOVERTE', sub: 'Perfusión baja · calienta la yema', tone: 'warn' };
    return { main: 'QUIETO · NO MIRES EL FLASH', sub: 'Apoya el brazo y respira', tone: 'warn' };
  }
  return { main: 'PERFUSIÓN ÓPTIMA', sub: 'Lectura en curso', tone: 'ok' };
}

/**
 * Marco periférico de latido (M3): borde interno 3px cuyo alpha sigue al sweepPulse REAL
 * del pico detectado. Visión periférica sin mirar el número (útil con el móvil apoyado y
 * una mano ocupada). Cero shadowBlur por frame.
 *
 * Se dibuja sobre el **plano del trazo**: antes enmarcaba el plot entero, que ahora
 * incluye la columna óptica, de modo que el latido "encendía" también la cámara.
 */
export function drawBeatFrameGlow(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  if (!state.traceRevealed) return;
  const pulse = Math.max(0, Math.min(1, state.sweepPulse));
  if (pulse < 0.06) return;
  const { trace } = state.layout;
  const hasArr = (state.props.arrhythmiaCount ?? 0) > 0 && pulse > 0.5;
  const alpha = (hasArr ? 0.65 : 0.5) * pulse;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = hasArr ? CLINICAL_PALETTE.BEAT_FRAME_ARR : CLINICAL_PALETTE.BEAT_FRAME;
  ctx.lineWidth = 3;
  ctx.strokeRect(Math.round(trace.x) + 1.5, Math.round(trace.y) + 1.5, Math.round(trace.w) - 3, Math.round(trace.h) - 3);
  ctx.restore();
}

/**
 * Barra de progreso de adquisición en el borde superior del plano del trazo.
 *
 * Sustituye a la antigua píldora de fase: la instrucción vive ahora en la placa de la
 * bahía, anclada a la acción física, y aquí queda sólo la magnitud real de
 * `diagnostics.acquisitionProgress`. Un hecho, un lugar.
 *
 * Se invoca desde el pase principal del render, NO desde `drawSignal`: antes se dibujaba
 * al final de esa función, tras `if (pointsCount < 2) return`, de modo que sin señal no
 * había ni telemetría ni guía (`docs/optical-bay-design.md` §1 D5).
 */
export function drawAcquisitionProgressBar(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  if (state.props.preserveResults || state.traceRevealed) return;
  const diag = state.props.diagnostics as
    | { acquisitionStage?: string; acquisitionProgress?: number }
    | undefined;
  const stage = diag?.acquisitionStage;
  const progress = Math.max(0, Math.min(1, diag?.acquisitionProgress ?? 0));
  if (stage !== 'STABILIZING' && !(progress > 0 && progress < 1)) return;

  const { trace } = state.layout;
  const h = 4;
  const y = Math.round(trace.y + 2);
  const x = Math.round(trace.x + 4);
  const w = Math.round(trace.w - 8);
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 2);
  ctx.fill();
  ctx.fillStyle = CLINICAL_PALETTE.SPO2;
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(2, Math.round(w * progress)), h, 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Dibuja la onda cardíaca con renderizado de grado clínico y haz de barrido Erase-Ahead.
 */
export function drawSignal(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const buffer = state.buffer;
  if (!buffer) return;
  /**
   * El trazo vive en el **plano del trazo** (`trace`), no en `plot`: es la región del
   * plot a la derecha de la columna óptica. Comparte altura y ventana temporal con `plot`
   * y sólo cede ancho, de modo que la bahía óptica nunca oculta un pico.
   */
  const trace = state.layout.trace;
  const p = state.props;

  if (p.preserveResults && !p.isFingerDetected) return;
  if (p.isPeak) state.sweepPulse = 1;

  if (p.isPeak) {
    const peakAge = state.now - state.lastPeakProcessedTime;
    if (peakAge > CARDIAC_WAVE_CONFIG.PEAK_DEBOUNCE_MS) {
      state.lastPeakProcessedTime = state.now;
      const currentCount = p.arrhythmiaCount || 0;
      const rrArr = p.rrIntervals;
      const lastRR = rrArr && rrArr.length > 0 ? rrArr[rrArr.length - 1] : 0;
      const isNewArr = currentCount > state.lastArrhythmiaCount;

      if (isNewArr) {
        state.lastArrhythmiaCount = currentCount;
        state.pendingTrendArr = true;
        const retroRR = lastRR > 0 ? lastRR : CARDIAC_WAVE_CONFIG.DEFAULT_RR_INTERVAL_MS;
        const retroDuration = Math.min(Math.max(retroRR, CARDIAC_WAVE_CONFIG.MIN_ARR_DURATION_MS), CARDIAC_WAVE_CONFIG.MAX_ARR_DURATION_MS);
        buffer.markArrhythmiaBack(retroDuration * CARDIAC_WAVE_CONFIG.ARR_RETRO_ALIGN_FACTOR);
        state.arrActiveUntil = state.now + retroDuration * CARDIAC_WAVE_CONFIG.ARR_ANTERO_ALIGN_FACTOR;
      }
      const storedRR = isPhysiologicalRR(lastRR) ? Math.round(lastRR) : 0;
      state.beatHistory.push({ isArrhythmia: isNewArr, time: state.now - VISUAL_DELAY_MS, rr: storedRR });
      if (state.beatHistory.length > BEAT_HISTORY_MAX) {
        state.beatHistory = state.beatHistory.slice(-BEAT_HISTORY_MAX);
      }
    }
  }

  const pointsCount = buffer.getPointsCount();
  if (pointsCount > 30) {
    const { min: mn, max: mx } = buffer.getRecentExtrema(150);
    const range = Math.max(24, mx - mn);
    const stats = state.amplitudeStats;
    const targetMin = mn - range * 0.1;
    const targetMax = mx + range * 0.1;
    const expanding = targetMax - targetMin > stats.range;
    const blend = expanding ? AMP_ATTACK : AMP_RELEASE;
    stats.min = stats.min * (1 - blend) + targetMin * blend;
    stats.max = stats.max * (1 - blend) + targetMax * blend;
    stats.range = stats.max - stats.min;
  }

  const stats = state.amplitudeStats;
  if (pointsCount < 2) return;
  const safeRange = stats.range > 1 ? stats.range : 1;
  const wavePadTop = CARDIAC_WAVE_CONFIG.WAVE_PAD_TOP;
  const wavePadBot = CARDIAC_WAVE_CONFIG.WAVE_PAD_BOTTOM;
  const waveH = Math.max(40, trace.h - wavePadTop - wavePadBot);
  const waveBaseY = trace.y + wavePadTop + waveH;

  const strength = state.traceRevealed
    ? (state.signalStrength < 0 ? 0 : state.signalStrength > 1 ? 1 : state.signalStrength)
    : 0;
  const midValue = (stats.max + stats.min) / 2;

  let coordCount = 0;
  const plotXMin = trace.x;
  const plotXMax = trace.x + trace.w;
  const yTop = trace.y + wavePadTop;
  const yBot = trace.y + wavePadTop + waveH;
  buffer.forEachChronologicalInWindow(state.now, WINDOW_MS + VISUAL_DELAY_MS, (pt) => {
    if (coordCount >= COORD_POOL_CAPACITY) return;
    const age = state.now - pt.time - VISUAL_DELAY_MS;
    if (age < 0 || age > WINDOW_MS) return;
    const x = trace.x + trace.w - (age * trace.w / WINDOW_MS);
    // Clamping manual (reemplaza clip()): evita state change costoso por frame
    if (x < plotXMin || x > plotXMax) return;
    const honestValue = midValue + (pt.value - midValue) * strength;

    const pct = Math.max(0, Math.min(1, (honestValue - stats.min) / safeRange));
    const transformedPct = Math.pow(pct, CARDIAC_WAVE_CONFIG.WAVE_SHARPNESS_EXPONENT);
    let y = yTop + (1 - transformedPct) * waveH;
    if (y < yTop) y = yTop;
    else if (y > yBot) y = yBot;

    const c = RENDER_COORD_POOL[coordCount++];
    // Coordenadas enteras: elimina anti-aliasing sub-pixel (ahorro 15-25% en strokes)
    c.x = Math.round(x);
    c.y = Math.round(y);
    c.isArr = pt.isArrhythmia;
    c.val = pt.value;
    c.time = pt.time;
  });

  if (coordCount < 2) return;

  const coords: WaveCoord[] = RENDER_COORD_POOL;
  const fiducials = detectPhysiologicalFiducials(RENDER_COORD_POOL, coordCount, midValue, safeRange);

  // Sin clip() por frame (operación costosa): clamping manual + coords enteras.
  // Sin save/restore externo en modo 2D: cero state changes innecesarios.
  state.sweepPulse *= CARDIAC_WAVE_CONFIG.SWEEP_PULSE_DECAY;
  const headCoord = coords[coordCount - 1];
  const plotX0 = Math.round(trace.x);
  const plotX1 = Math.round(trace.x + trace.w);

  if (state.threeD?.enabled) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(trace.x, trace.y, trace.w, trace.h);
    ctx.clip();
    drawWaveRibbon3D(ctx, state, coords, { waveBaseY, waveH, midValue }, coordCount);
    ctx.restore();
  } else {
    // ── MODO 2D CLÍNICO QUIRÚRGICO (1 pasada, 2px, sin glow, sin fill) ──
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.0;

    // Batch por color: 1 stroke para normal + 1 para arritmia (máx. 2 state changes)
    const strokeColorGroup = (isArr: boolean): void => {
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < coordCount; i++) {
        if (coords[i].isArr !== isArr) { started = false; continue; }
        const cx = coords[i].x;
        const cy = coords[i].y;
        if (!started) { ctx.moveTo(cx, cy); started = true; }
        else {
          // Segmento suavizado: Catmull-Rom por pares para mantener C1 sin N paths
          const prev = coords[i - 1];
          if (prev.isArr === isArr) {
            const midX = (prev.x + cx) / 2;
            const midY = (prev.y + cy) / 2;
            ctx.quadraticCurveTo(prev.x, prev.y, midX, midY);
            if (i === coordCount - 1 || coords[i + 1].isArr !== isArr) ctx.lineTo(cx, cy);
          } else {
            ctx.lineTo(cx, cy);
          }
        }
      }
      ctx.stroke();
    };

    if (state.traceRevealed) {
      ctx.strokeStyle = CLINICAL_PALETTE.SIGNAL;
      strokeColorGroup(false);
      // Solo si hay arritmia visible: segunda pasada mínima
      let hasArr = false;
      for (let i = 0; i < coordCount; i++) { if (coords[i].isArr) { hasArr = true; break; } }
      if (hasArr) {
        ctx.strokeStyle = CLINICAL_PALETTE.SIGNAL_ARR;
        strokeColorGroup(true);
      }
    } else {
      ctx.strokeStyle = CLINICAL_PALETTE.SIGNAL_IDLE;
      strokeColorGroup(false);
    }

    // Erase-ahead gap: 40px negros delante del sweep (borra sin clip)
    if (headCoord && state.traceRevealed) {
      const hx = Math.round(headCoord.x);
      const gapW = CARDIAC_WAVE_CONFIG.ERASE_AHEAD_PX;
      const gx0 = Math.max(plotX0, Math.min(plotX1, hx + 1));
      const gx1 = Math.max(plotX0, Math.min(plotX1, hx + 1 + gapW));
      if (gx1 > gx0) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(gx0, Math.round(trace.y), gx1 - gx0, Math.round(trace.h));
      }
      // Línea de barrido tenue 1px + punto blanco 2px (sin pulso exagerado)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx + 0.5, Math.round(trace.y + wavePadTop));
      ctx.lineTo(hx + 0.5, Math.round(waveBaseY));
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx, Math.round(headCoord.y), 2, 0, Math.PI * 2);
      ctx.fillStyle = headCoord.isArr ? CLINICAL_PALETTE.SIGNAL_ARR : '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.0;
    }

    // 5. Marcadores Fiduciales estilo Philips (verdes tenues 40%, sin ruido)
    if (state.traceRevealed) {
      // Picos sistólicos: triángulo invertido ▽ 4px
      for (const pk of fiducials.systolicPeaks) {
        const px = Math.round(pk.x);
        const py = Math.round(pk.y);
        ctx.fillStyle = pk.isArr ? CLINICAL_PALETTE.SIGNAL_ARR_DIM : CLINICAL_PALETTE.SIGNAL_DIM;
        ctx.beginPath();
        ctx.moveTo(px - 4, py - 10);
        ctx.lineTo(px + 4, py - 10);
        ctx.lineTo(px, py - 5);
        ctx.closePath();
        ctx.fill();
        if (pk.isArr) {
          ctx.font = `bold 7.5px ${FONT_MONO}`;
          ctx.fillStyle = CLINICAL_PALETTE.SIGNAL_ARR;
          ctx.textAlign = 'center';
          ctx.fillText('ARR', px, py - 13);
        }
      }
      // Muescas dícrotas: marca vertical │ 3px
      ctx.strokeStyle = CLINICAL_PALETTE.SIGNAL_DIM;
      ctx.lineWidth = 1;
      for (const dn of fiducials.dicroticNotches) {
        const dx = Math.round(dn.x);
        const dy = Math.round(dn.y);
        ctx.beginPath();
        ctx.moveTo(dx + 0.5, dy - 2);
        ctx.lineTo(dx + 0.5, dy + 2);
        ctx.stroke();
      }

      // Intervalos IBI: solo si difieren >15% del mean (ibiSegmentLabel ya filtra)
      const rrForLabels = state.props.rrIntervals ?? [];
      const validRr = rrForLabels.filter((r) => isPhysiologicalRR(r));
      const meanIbi = validRr.length > 0 ? validRr.reduce((a, v) => a + v, 0) / validRr.length : state.ibiDisplay;

      ctx.font = `bold 9px ${FONT_MONO}`;
      ctx.textAlign = 'center';
      const visiblePeaks: { x: number; time: number }[] = [];
      for (const beat of state.beatHistory) {
        const age = state.now - beat.time - VISUAL_DELAY_MS;
        if (age > WINDOW_MS || age < 0) continue;
        const x = trace.x + trace.w - (age * trace.w / WINDOW_MS);
        if (x < trace.x || x > trace.x + trace.w) continue;
        visiblePeaks.push({ x: Math.round(x), time: beat.time });
      }

      for (let i = 0; i < visiblePeaks.length - 1; i++) {
        const p1 = visiblePeaks[i];
        const p2 = visiblePeaks[i + 1];
        const ibiMs = Math.abs(p2.time - p1.time);
        if (!isPhysiologicalRR(ibiMs)) continue;
        const label = ibiSegmentLabel(ibiMs, meanIbi);
        if (label.level === 'normal' || label.level === 'dim') continue;
        const midX = Math.round((p1.x + p2.x) / 2);
        // El corchete se ancla a la línea de base del trazo, no a un offset fijo sobre el
        // borde superior: así no compite con la banda de estado ni con el carril de
        // variabilidad, que ocupan los primeros ~45 px (`docs/optical-bay-design.md` §1 D10).
        const topY = Math.round(trace.y + trace.h - 22);
        ctx.strokeStyle = label.level === 'danger' ? 'rgba(255, 51, 51, 0.70)' : 'rgba(253, 224, 71, 0.60)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(p1.x + 0.5, topY + 4);
        ctx.lineTo(p1.x + 0.5, topY);
        ctx.lineTo(p2.x + 0.5, topY);
        ctx.lineTo(p2.x + 0.5, topY + 4);
        ctx.stroke();
        ctx.fillStyle = levelColor(label.level);
        fitFontPx(ctx, label.text, Math.abs(p2.x - p1.x) - 4, 11, 11, FONT_MONO);
        ctx.fillText(ellipsizeToWidth(ctx, label.text, Math.abs(p2.x - p1.x) - 4), midX, topY - 3);
      }
    }
  } // ── fin MODO 2D ──

  // Strip de arritmia: barra roja sutil en borde superior del plot (2px, fuera del trazado)
  {
    const rhythmStrip = buildRhythmPanel(p.arrhythmiaStatus, p.arrhythmiaCount ?? 0, p.rrIntervals ?? [], state.hrv);
    if (rhythmStrip.level === 'danger' || rhythmStrip.level === 'warn') {
      ctx.fillStyle = rhythmStrip.level === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH : CLINICAL_PALETTE.ALARM_MED;
      ctx.fillRect(plotX0, Math.round(trace.y), plotX1 - plotX0, 2);
    }
  }

  state.fiducials = { maxDvDt: fiducials.maxDvDt, reflectionIndex: fiducials.reflectionIndex };
  void fiducials;

  // El HUD (banda de estado del trazo, marco de latido y barra de progreso de
  // adquisición) se dibuja en el pase principal del render, NO aquí: antes vivía al
  // final de esta función, tras `if (pointsCount < 2) return`, así que sin señal
  // desaparecía justamente la guía. Ver docs/optical-bay-design.md §1 D5.
  //
  // Tacograma RR eliminado: 36 px que quedaban vacíos en uso normal y duplicaban el IBI,
  // RMSSD y pNN50 que ya viven en el pie. Ver docs/optical-bay-design.md §1 D14.
  void fiducials;
}

/**
 * Bahía óptica — pase completo. Sustituye al antiguo PIP de 48 px.
 *
 * Por qué este cambio (verificado en `docs/optical-bay-design.md` §1):
 * - El PIP era un círculo de radio 24 px sobre la rejilla ECG (D3).
 * - El overlay de adquisición hacía `if (state.threeD?.enabled) return`, así que en 3D
 *   no había imagen de cámara en absoluto (D4).
 * - Su rótulo de modo (`cy + innerRad + 9`) caía sobre el titular de la guía (D12).
 * - Aplicaba el espejo de selfie en DOM pero no en el `drawImage`, de modo que en `gym`
 *   el canvas mostraba lo contrario de lo que el usuario veía (D15).
 *
 * Ahora la bahía se dibuja SIEMPRE, en 2D y en 3D, como pane de vidrio elevado en una
 * columna propia: la imagen es el frame real del vídeo recortado a la región que el DSP
 * analiza, y la huella de contacto se llena con evidencia medida.
 */
export function drawOpticalBay(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { bay, plot } = state.layout;
  const p = state.props;
  const isGym = p.measurementMode === 'gym';
  const video = p.getVideoElement?.() ?? null;
  const videoEl = video instanceof HTMLVideoElement ? video : null;
  const hasFrame = videoEl !== null && videoEl.videoWidth > 0 && videoEl.videoHeight > 0;

  const diag = (p.diagnostics ?? {}) as {
    acquisitionProgress?: number;
    acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY';
    contactState?: string;
  };
  const detected = isGym ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
  const contactRaw = diag.contactState ?? p.contactState ?? '';
  const contact: BayTrace['contact'] =
    contactRaw === 'STABLE_CONTACT'
      ? 'STABLE_CONTACT'
      : contactRaw === 'UNSTABLE_CONTACT'
        ? 'UNSTABLE_CONTACT'
        : contactRaw === 'NO_CONTACT'
          ? 'NO_CONTACT'
          : detected
            ? 'UNSTABLE_CONTACT'
            : 'UNKNOWN';
  const stage: BayTrace['stage'] = !hasFrame
    ? 'OFF'
    : detected
      ? (diag.acquisitionStage ?? 'SEARCHING')
      : 'SEARCHING';

  const bayTrace: BayTrace = {
    progress: diag.acquisitionProgress ?? 0,
    // Perfusion Index normalizado a 0–1 contra su techo clínico configurado.
    perfusion: clamp01(p.perfusionIndex / 0.05),
    contact,
    stage,
    hasFrame,
  };
  const tone = bayTone(bayTrace);
  const guide = resolveFingerGuidance(state);

  // Sombra de contacto en el suelo: el objeto se apoya en el instrumento.
  drawBayContactShadow(ctx, bay, bayTrace.hasFrame ? 0.35 + 0.65 * bayTrace.progress : 0);
  // Columna óptica: convierte el hueco inferior de la columna en recorrido de la pila.
  drawBayColumnShaft(ctx, bay, Math.round(plot.y + plot.h), tone);

  // Cristal: sombra proyectada + paredes laterales + marco frontal.
  drawBayExtrusion(ctx, bay, tone);
  drawBayScene(ctx, bay.scene, bay.radius, videoEl, isGym ? 'gym' : 'finger', hasFrame);

  // Guía de encuadre dentro de la escena, coherente con las ROIs que analiza POS.
  if (isGym) {
    drawBayFaceGuide(ctx, bay.scene, detected);
  } else {
    drawBayFingerGuide(ctx, bay.scene, tone, contact === 'STABLE_CONTACT');
  }

  drawBayMark(ctx, bayTrace, bay.mark.cx, bay.mark.cy, bay.mark.r);
  drawBayPlate(ctx, bay, guide, tone);
  drawBayFrame(ctx, bay, tone);
}

/** Percepción del tono de la bahía; espejo de `toneFor` en `opticalBay.ts`. */
function bayTone(t: BayTrace): string {
  if (!t.hasFrame) return '#8b9aaf';
  if (t.contact === 'NO_CONTACT') return '#8b9aaf';
  if (t.contact === 'UNKNOWN') return t.stage === 'READY' ? '#00ff41' : '#8b9aaf';
  return t.stage === 'READY' ? '#00ff41' : '#fde047';
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0;
}

/**
 * Etiquetas de variabilidad sobre el plano del trazo, en un carril propio bajo la banda
 * de onda. Antes se dibujaban en `plot.y + 30`, dentro de la banda de la píldora de guía
 * que ya no existe (`docs/optical-bay-design.md` §1 D10).
 */
export function drawVariabilityLane(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  if (state.props.preserveResults) return;
  const ibi = state.ibiDisplay;
  if (!(ibi > 0)) return;
  const { trace } = state.layout;
  const laneW = Math.min(trace.w - 8, 196);
  if (laneW < 104) return;
  const laneX = Math.round(trace.x) + 4;
  const laneY = Math.round(trace.y) + 30;
  const span = state.bpmStats.max - state.bpmStats.min;
  const txt = span > 0 ? `${Math.round(ibi)} ms ±${Math.round(span / 2)}` : `${Math.round(ibi)} ms`;
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.74)';
  ctx.beginPath();
  ctx.roundRect(laneX, laneY - 13, laneW, 18, 5);
  ctx.fill();
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
  drawFittedText(ctx, txt, laneX + laneW / 2, laneY, laneW - 12, 11, 11, FONT_MONO, {
    weight: 'normal',
  });
  ctx.restore();
}

/**
 * Dibuja la tira de tendencia histórica de 60s — estilo monitor de cabecera real.
 * Fondo negro puro, línea 1.5px verde sin relleno, refs punteadas 60/100,
 * eje Y cada 20 BPM, eje X cada 15 s.
 */
/**
 * Tira de tendencia de 60 s — cabecera + sparkline + carril de estadísticas.
 *
 * Reestructurada: antes el eje Y (7 px) y el eje X se dibujaban dentro de la banda útil y
 * chocaban con el resumen min/max/media, que además se recortaba contra el borde inferior
 * (`docs/optical-bay-design.md` §1 D8). Ahora el área de trazado reserva sus 30 px
 * inferiores para el carril de estadísticas y las magnitudes se leen en él; la ventana
 * temporal ya está en el título ("60 s"), de modo que el eje X era redundante.
 */
export function drawTrendStrip(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { trend } = state.layout;
  if (trend.w < 80 || trend.h < 36) return;

  ctx.fillStyle = '#000000';
  ctx.fillRect(trend.x, trend.y, trend.w, trend.h);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(trend.x) + 0.5, Math.round(trend.y) + 0.5, Math.round(trend.w) - 1, Math.round(trend.h) - 1);

  const data = state.bpmTrend;
  const hrv = state.hrv;
  const arrCnt = state.props.arrhythmiaCount ?? 0;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = CLINICAL_PALETTE.HR;
  drawFittedText(ctx, 'TENDENCIA FC · 60s', trend.x + 10, trend.y + 14, trend.w * 0.44, 11, 11, FONT_MONO, {
    align: 'left',
  });

  const hrvBits: string[] = [];
  if (hrv.sdnn > 0) hrvBits.push(`SDNN ${hrv.sdnn}`);
  if (hrv.rmssd > 0) hrvBits.push(`RMSSD ${hrv.rmssd}`);
  if (arrCnt > 0) hrvBits.push(`${arrCnt} arr`);
  if (hrvBits.length > 0) {
    ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
    drawFittedText(
      ctx,
      hrvBits.join(' · '),
      trend.x + trend.w - 10,
      trend.y + 14,
      trend.w * 0.52,
      11,
      11,
      FONT_MONO,
      { align: 'right', weight: 'normal' }
    );
  }

  // Carril de estadísticas: reserva la franja inferior para las magnitudes reales.
  const statsLaneH = 16;
  const statsLaneY = Math.round(trend.y + trend.h - statsLaneH);

  if (data.length < 2) {
    ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
    drawFittedText(
      ctx,
      'Registrando tendencia fisiológica…',
      trend.x + trend.w / 2,
      Math.round(trend.y + 20 + (statsLaneY - trend.y - 20) / 2),
      trend.w - 20,
      11,
      11,
      FONT_MONO,
      { weight: 'normal' }
    );
    drawTrendStatsLane(ctx, trend, statsLaneY, statsLaneH, null);
    return;
  }

  const padTop = 20;
  const padBot = statsLaneH + 4;
  const padL = 10;
  const padR = 10;
  const innerX = Math.round(trend.x + padL);
  const innerY = Math.round(trend.y + padTop);
  const innerW = Math.round(trend.w - padL - padR);
  const innerH = Math.round(trend.h - padTop - padBot);
  if (innerH < 12) return;

  let mn = Infinity;
  let mx = -Infinity;
  let sum = 0;
  for (const point of data) {
    if (point.bpm < mn) mn = point.bpm;
    if (point.bpm > mx) mx = point.bpm;
    sum += point.bpm;
  }
  const avg = sum / data.length;
  const span = Math.max(24, mx - mn + 12);
  const yMin = Math.max(30, Math.floor((mn - 8) / 5) * 5);
  const yMax = yMin + span;

  const yToPx = (v: number): number => Math.round(innerY + innerH - ((v - yMin) / (yMax - yMin)) * innerH);

  // Referencias de 60 y 100 BPM sin rótulo numérico: el resumen del carril de abajo ya
  // da las magnitudes reales, y un eje Y con 3 cifras dentro de 36 px de alto sólo
  // producía colisiones.
  ctx.strokeStyle = 'rgba(0, 255, 65, 0.25)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  for (const ref of [60, 100]) {
    if (ref < yMin || ref > yMax) continue;
    const ry = yToPx(ref) + 0.5;
    ctx.beginPath();
    ctx.moveTo(innerX, ry);
    ctx.lineTo(innerX + innerW, ry);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Ventana temporal fija de 60 s anclada al ahora: el eje X ya no se rotula porque la
  // ventana está en el título, pero el mapeo temporal de las muestras sí se conserva.
  const now = Date.now();
  const tStart = now - TREND_WINDOW_MS;
  const xToPx = (t: number): number =>
    Math.round(innerX + ((t - tStart) / TREND_WINDOW_MS) * innerW);

  const coords: { x: number; y: number; isArr: boolean }[] = data.map((point) => ({
    x: xToPx(point.t),
    y: yToPx(point.bpm),
    isArr: point.isArr,
  }));

  // Sin relleno de área (monitores reales no tienen fill): línea 1.5px nítida
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.5;
  // Batch por color: normal primero, arritmia después
  for (const arrGroup of [false, true]) {
    let started = false;
    ctx.beginPath();
    for (let i = 0; i < coords.length; i++) {
      if (coords[i].isArr !== arrGroup) { started = false; continue; }
      if (!started) { ctx.moveTo(coords[i].x, coords[i].y); started = true; }
      else ctx.lineTo(coords[i].x, coords[i].y);
    }
    if (!started) continue;
    ctx.strokeStyle = arrGroup ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.HR;
    ctx.stroke();
  }

  // Línea de promedio (punteada tenue)
  const avgY = yToPx(avg);
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.45)';
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(innerX, avgY);
  ctx.lineTo(innerX + innerW, avgY);
  ctx.stroke();
  ctx.setLineDash([]);

  drawTrendStatsLane(ctx, trend, statsLaneY, statsLaneH, { mn, mx, avg });
}

/**
 * Carril de estadísticas de la tira de tendencia: fondo sólido + magnitudes medidas.
 * `null` cuando aún no hay muestras, para no pintar ceros como si fueran datos.
 */
function drawTrendStatsLane(
  ctx: CanvasRenderingContext2D,
  trend: { x: number; y: number; w: number },
  laneY: number,
  laneH: number,
  stats: { mn: number; mx: number; avg: number } | null
): void {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
  ctx.fillRect(Math.round(trend.x), laneY, Math.round(trend.w), laneH);
  if (!stats) return;
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
  drawFittedText(
    ctx,
    `min ${Math.round(stats.mn)} · max ${Math.round(stats.mx)} · media ${Math.round(stats.avg)}`,
    Math.round(trend.x + trend.w / 2),
    laneY + laneH - 3,
    trend.w - 16,
    11,
    11,
    FONT_MONO,
    { weight: 'normal' }
  );
}

/**
 * Pie compacto HRV — celdas medidas en carriles que no se pisan entre sí.
 *
 * Antes `availW = w − 70 − 150` y `cellW = availW/5` daba 38,4 px a 412 px de ancho, con
 * `"1482ms"` a 11 px monoespaciada (~40 px) desbordando la celda, y los puntos de latido
 * (arrancando en `x + 273`) encima de la celda CV-RR (`docs/optical-bay-design.md` §1 D7).
 */
export function drawFooter(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { footer } = state.layout;
  const { bpm, perfusionIndex: pi } = state.props;

  ctx.fillStyle = '#000000';
  ctx.fillRect(footer.x, footer.y, footer.w, footer.h);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(footer.y) + 0.5);
  ctx.lineTo(footer.w, Math.round(footer.y) + 0.5);
  ctx.stroke();

  const hrv = state.hrv;
  const alarms: string[] = [];
  if (bpm != null && bpm > 0 && (bpm < 50 || bpm > 120)) alarms.push('FC');
  if (pi > 0 && pi < 0.005) alarms.push('PERFUSIÓN');
  const ledColor = alarms.length > 0 ? CLINICAL_PALETTE.ALARM_HIGH : bpm != null && bpm > 0 ? CLINICAL_PALETTE.HR : CLINICAL_PALETTE.TEXT_DIM;

  // Carril izquierdo: LED + "HRV". Se mide para no invadir las celdas.
  const leadX = Math.round(footer.x + 14);
  ctx.beginPath();
  ctx.arc(leadX, Math.round(footer.y + 12), 4, 0, Math.PI * 2);
  ctx.fillStyle = ledColor;
  ctx.fill();

  // Los descriptores HRV sólo se publican con señal revelada. Sin ella quedan en `--`:
  // antes se veían cifras de la sesión anterior mientras el SQI marcaba "SIN SEÑAL",
  // lo que contradice la política de honestidad clínica del proyecto
  // (`docs/medical-validation.md`: sin calidad suficiente, nunca un número).
  const hrvLive = state.traceRevealed;
  const cells = [
    { label: 'IBI', value: hrvLive && state.ibiDisplay > 0 ? `${Math.round(state.ibiDisplay)}ms` : '--' },
    { label: 'SDNN', value: hrvLive && hrv.sdnn > 0 ? `${hrv.sdnn}ms` : '--' },
    { label: 'RMSSD', value: hrvLive && hrv.rmssd > 0 ? `${hrv.rmssd}ms` : '--' },
    { label: 'pNN50', value: hrvLive && hrv.pnn50 > 0 ? `${hrv.pnn50}%` : '--' },
    { label: 'CV-RR', value: hrvLive && hrv.cv > 0 ? hrv.cv.toFixed(2) : '--' },
  ];

  // Carril derecho reservado para el veredicto; su ancho se mide con el texto real.
  const verdictText =
    alarms.length > 0 ? `⚠ ${alarms.join(' · ')}` : bpm != null && bpm > 0 ? '● NOMINAL' : '';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  let verdictW = 0;
  if (verdictText) {
    ctx.font = `bold 11px ${FONT_MONO}`;
    verdictW = ctx.measureText(verdictText).width + 14;
    ctx.fillStyle = alarms.length > 0 ? CLINICAL_PALETTE.ALARM_HIGH : CLINICAL_PALETTE.HR;
    ctx.fillText(verdictText, footer.x + footer.w - 12, footer.y + 15);
  }

  // Carril derecho para los puntos de latido: se mide y se aparta de las celdas.
  // 10 puntos bastan para leer la secuencia y liberan ~30 px para las celdas.
  const beats = state.beatHistory;
  let beatLaneW = 0;
  if (beats.length > 0 && hrvLive) {
    const showN = Math.min(beats.length, 10);
    const dotSize = 2.5;
    const gap = 3;
    beatLaneW = showN * (dotSize * 2 + gap) - gap + 8;
  }

  const headX = Math.round(footer.x + 24);
  const cellsX = Math.round(footer.x + 54);
  const cellsRight = footer.x + footer.w - 10 - Math.max(verdictW, beatLaneW);
  const availW = Math.max(120, cellsRight - cellsX);
  const cellW = availW / cells.length;

  ctx.textAlign = 'left';
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_SECONDARY;
  ctx.font = `bold 11px ${FONT_MONO}`;
  ctx.fillText('HRV', headX, footer.y + 16);

  cells.forEach((c, i) => {
    const cx = Math.round(cellsX + i * cellW);
    if (i > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + 0.5, footer.y + 5);
      ctx.lineTo(cx + 0.5, footer.y + footer.h - 6);
      ctx.stroke();
    }
    const inner = Math.max(24, cellW - 8);
    ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
    ctx.font = `11px ${FONT_MONO}`;
    ctx.fillText(ellipsizeToWidth(ctx, c.label, inner), cx + 4, footer.y + 14);
    ctx.fillStyle = i === 0 ? CLINICAL_PALETTE.SPO2 : '#e2e8f0';
    ctx.font = `bold 11px ${FONT_MONO}`;
    ctx.fillText(ellipsizeToWidth(ctx, c.value, inner), cx + 4, footer.y + footer.h - 9);
  });

  // Puntos de latido, en su propio carril a la derecha de las celdas.
  if (beats.length > 0 && hrvLive) {
    const showN = Math.min(beats.length, 10);
    const dotSize = 2.5;
    const gap = 3;
    const totalW = showN * (dotSize * 2 + gap) - gap;
    const startDotX = footer.x + footer.w - 10 - totalW;
    const dy = Math.round(footer.y + footer.h - 12);
    for (let i = 0; i < showN; i++) {
      const beat = beats[beats.length - showN + i];
      const cx = Math.round(startDotX + i * (dotSize * 2 + gap) + dotSize);
      ctx.beginPath();
      ctx.arc(cx, dy, dotSize, 0, Math.PI * 2);
      ctx.fillStyle = beat.isArrhythmia ? CLINICAL_PALETTE.ALARM_HIGH : CLINICAL_PALETTE.HR;
      ctx.fill();
    }
  }
}
