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
export const RR_TACHO_H = 36;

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

  // Carril central: es lo único con ancho fijo reservado.
  const centerBadgeW = 168;
  const centerBadgeH = 22;
  const centerBadgeX = Math.round(header.w / 2 - centerBadgeW / 2);
  const centerBadgeY = header.y + (header.h - centerBadgeH) / 2;

  // 1. Estado del sensor (carril izquierdo). El anillo hueco añade redundancia de forma
  //    (no sólo color) para daltonismo, según APSF 2013.
  const leftAvailW = centerBadgeX - pad - 8 - (dotX + 11);
  const headerStatusText = detected
    ? (isGym ? 'rPPG FACIAL ESTABLE' : 'SENSOR ÓPTICO ESTABLE')
    : (isGym ? 'ENFOCAR ROSTRO' : 'COLOCAR DEDO EN SENSOR');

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
  const { pressure, perfusionIndex: pi, arrhythmiaStatus: arr, arrhythmiaCount: arrCnt } = state.props;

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
  const hrW = Math.floor(totalW * 0.45);
  const spo2W = Math.floor(totalW * 0.25);
  const bpW = Math.floor(totalW * 0.20);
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
    ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
    fitFontPx(ctx, unit, innerW * 0.5, 11, 11, FONT_MONO, 'normal');
    ctx.fillText(ellipsizeToWidth(ctx, unit, innerW * 0.5), innerX, bottomBaseline);
    if (status) {
      ctx.fillStyle = accent === 'rgba(148, 163, 184, 0.25)' ? CLINICAL_PALETTE.TEXT_DIM : accent;
      fitFontPx(ctx, status, innerW * 0.46, 11, 11, FONT_MONO);
      ctx.textAlign = 'right';
      ctx.fillText(ellipsizeToWidth(ctx, status, innerW * 0.46), x + w - 8, bottomBaseline);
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
  const s = state.bpmStats;
  const hrX = padX;
  // Pop de latido REAL: en el instante del pico (sweepPulse) el número crece
  // +3px y el corazón escala por curva fisiológica. Sin señal estable: atenuado.
  const beatPop = phaseReady && dispBpm > 0 ? Math.max(0, Math.min(1, state.sweepPulse)) : 0;
  const hrValuePxBeat = hrValuePx + Math.round(beatPop * 3);
  drawMetricCell(hrX, hrW, hrAccent, '♥ HR', dispBpm > 0 ? String(dispBpm) : '--', hrValuePxBeat, 'BPM', hrStatus, '', s.n > 0 ? `${s.min}–${s.max}` : '', metricsDim);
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

  // ── SpO2 (25%) ──
  const spo2Accent = dispSpo2 <= 0 ? 'rgba(148, 163, 184, 0.25)'
    : dispSpo2 >= 95 ? CLINICAL_PALETTE.SPO2
    : dispSpo2 >= 90 ? CLINICAL_PALETTE.ALARM_MED
    : CLINICAL_PALETTE.ALARM_HIGH;
  const spo2X = hrX + hrW + gap;
  const spo2Px = spo2W < 110 ? 40 : 48;
  let spo2Status = '';
  if (dispSpo2 > 0) {
    if (dispSpo2 >= 95) spo2Status = 'EN RANGO';
    else if (dispSpo2 >= 90) spo2Status = 'BAJA (EXP)';
    else spo2Status = 'FUERA RANGO';
  }
  drawMetricCell(spo2X, spo2W, spo2Accent, 'SpO2 · EXP', dispSpo2 > 0 ? `${dispSpo2}%` : '--', spo2Px, pi > 0 ? `PI ${(pi * 100).toFixed(2)}%` : '%', spo2Status, '', '', metricsDim);

  // ── NIBP (20%) ──
  const sys = dispSys > 0 ? dispSys : pressure?.systolic || 0;
  const dia = dispDia > 0 ? dispDia : pressure?.diastolic || 0;
  const map = sys > 0 && dia > 0 ? Math.round(dia + (sys - dia) / 3) : 0;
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
    else if (sys >= 130 || dia >= 80) bpStatus = 'LIMÍTROFE';
    else if (sys < 90 || dia < 60) bpStatus = 'BAJA';
    else bpStatus = 'EN RANGO';
  }
  // La unidad es siempre la física (mmHg); el MAP derivado va arriba a la derecha.
  // Antes `unit` y `subRight` recibían los dos 'MAP n', duplicando el dato en la celda.
  drawMetricCell(bpX, bpW, bpAccent, 'NIBP · EXP', sys > 0 ? `${sys}/${dia}` : bpPending ? '···' : '--/--', bpW < 110 ? 22 : 26, 'mmHg', bpStatus, '', sys > 0 ? `MAP ${map}` : '', metricsDim);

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

  // Veredicto: palabra corta medida, siempre sobre fondo sólido (la propia celda).
  const verdict = rhythm.level === 'danger' ? '▲ ARRITMIA' : rhythm.level === 'warn' ? '▲ VARIACIÓN' : 'SINUSAL';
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
  drawFittedText(ctx, '10 mm', calX, centerY - calH / 2 - 5, traceW - 16, 11, 11, FONT_MONO);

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

  // 7. Marca de agua: sólo magnitudes verificables del propio trazado. La antigua
  //    "0.5–40 Hz" no es una magnitud de un trazado temporal, así que se elimina.
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
  drawFittedText(
    ctx,
    `PLETH · ${(WINDOW_MS / 1000).toFixed(1)}s ventana · 25 mm/s`,
    10,
    17,
    traceW - 20,
    11,
    11,
    FONT_MONO,
    { weight: 'normal' }
  );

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

  // Blit ultra-rápido de la imagen pre-renderizada (sin suavizado: bitmap nítido)
  const prevSmoothing = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(gridCacheCanvas, Math.round(trace.x), Math.round(trace.y), Math.round(trace.w), Math.round(trace.h));
  ctx.imageSmoothingEnabled = prevSmoothing;

  // Rótulos de tiempo en un carril propio: fondo sólido + 11 px (M3 label-small).
  const laneH = 18;
  const laneY = Math.round(trace.y + trace.h - laneH);
  const seconds = Math.floor(WINDOW_MS / 1000);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.74)';
  ctx.fillRect(Math.round(trace.x), laneY, Math.round(trace.w), laneH);
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_DIM;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cellW = trace.w / seconds;
  for (let s = 0; s <= seconds; s++) {
    if (cellW < 26) break;
    const x = Math.round(trace.x + trace.w - s * cellW);
    ctx.fillText(`-${s}s`, x, laneY + laneH / 2 + 0.5);
  }
  ctx.textBaseline = 'alphabetic';
}

/**
 * Cápsula HUD de telemetría compacta en la esquina superior derecha (no invasiva).
 * Fondo negro puro, sin save/restore (sin clip interno), coordenadas enteras.
 */
function drawUnifiedTelemetryCapsule(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  metricsExt?: { maxDvDt?: number; reflectionIndex?: number }
): void {
  const { plot } = state.layout;
  const p = state.props;

  const capsuleW = 152;
  const capsuleH = 50;
  const capsuleX = Math.round(plot.x + plot.w - capsuleW - 8);
  const capsuleY = Math.round(plot.y + 8);

  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.roundRect(capsuleX, capsuleY, capsuleW, capsuleH, 5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Estado Monitor / SQI
  const isRec = p.isMonitoring;
  ctx.beginPath();
  ctx.arc(capsuleX + 10, capsuleY + 14, 3, 0, Math.PI * 2);
  ctx.fillStyle = isRec ? CLINICAL_PALETTE.ALARM_HIGH : '#64748b';
  ctx.fill();

  ctx.font = `bold 8.5px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = isRec ? '#fca5a5' : '#94a3b8';
  ctx.fillText(isRec ? 'EN VIVO' : 'PAUSA', capsuleX + 18, capsuleY + 17);

  ctx.textAlign = 'right';
  const sqiVal = Math.round(p.quality);
  const sqiWord = sqiVal >= 70 ? 'BUENA' : sqiVal >= 40 ? 'DÉBIL' : 'SIN SEÑAL';
  ctx.fillStyle = sqiVal >= 70 ? CLINICAL_PALETTE.HR : sqiVal >= 40 ? CLINICAL_PALETTE.ALARM_MED : CLINICAL_PALETTE.ALARM_HIGH;
  ctx.fillText(`SQI ${sqiVal}% · ${sqiWord}`, capsuleX + capsuleW - 8, capsuleY + 17);

  // PI y RI
  ctx.textAlign = 'left';
  const pi = p.perfusionIndex || 0;
  ctx.fillStyle = '#94a3b8';
  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillText(`PI ${(pi * 100).toFixed(2)}%`, capsuleX + 8, capsuleY + 36);

  ctx.textAlign = 'right';
  const refIdx = metricsExt?.reflectionIndex ?? 0;
  ctx.fillText(`RI ${refIdx}%`, capsuleX + capsuleW - 8, capsuleY + 36);
}

/**
 * Guía contextual REAL de dedo/presión/luz (M1–M2). Deriva SOLO de telemetría
 * medida: saturationRatio (sobrepresión/saturación), underexposureRatio
 * (poca luz o dedo flojo), perfusionIndex, contactState y quality. Nunca inventa.
 * Devuelve línea principal + secundaria para píldora de alta legibilidad.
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
    if (!face) return { main: 'COLOCA TU ROSTRO EN EL ÓVALO', sub: 'A 30–60 cm · luz frontal suave · sin moverte', tone: 'warn' };
    if (q < 30) return { main: 'QUIETO · MIRA AL FRENTE', sub: 'Mejora la luz frontal para subir SQI', tone: 'warn' };
    return { main: 'ROSTRO BLOQUEADO · RESPIRA NORMAL', sub: 'Mantén la posición hasta completar', tone: 'ok' };
  }
  if (sat > 0.15) return { main: 'AFLOJA LA PRESIÓN', sub: 'Dedo cubriendo sin apretar · señal saturada', tone: 'danger' };
  if (under > 0.35) return { main: 'PRESIONA UN POCO MÁS', sub: 'Cubre todo el lente + flash · sin huecos de luz', tone: 'warn' };
  if (cs === 'NO_CONTACT') return { main: 'CUBRE EL LENTE TRASERO CON LA YEMA', sub: 'Sin presionar · tapa también el flash', tone: 'warn' };
  if (cs === 'UNSTABLE_CONTACT' || q < 30) {
    if (pi > 0 && pi < 0.005) return { main: 'AJUSTA SIN MOVERTE', sub: `Perfusión baja (PI ${(pi * 100).toFixed(2)}%) · calienta la yema`, tone: 'warn' };
    return { main: 'QUIETO · NO MIRES EL FLASH', sub: 'Apoya el brazo · respira suave', tone: 'warn' };
  }
  return { main: 'PERFUSIÓN ÓPTIMA · NO TE MUEVAS', sub: 'Lectura en curso · mantén la posición', tone: 'ok' };
}

/**
 * Marco periférico de latido (M3): borde interno 3px cuyo alpha sigue al
 * sweepPulse REAL del pico detectado. Visión periférica sin mirar el número
 * (útil con el móvil apoyado y una mano ocupada). Cero shadowBlur por frame.
 */
export function drawBeatFrameGlow(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  if (!state.traceRevealed) return;
  const pulse = Math.max(0, Math.min(1, state.sweepPulse));
  if (pulse < 0.06) return;
  const { plot } = state.layout;
  const hasArr = (state.props.arrhythmiaCount ?? 0) > 0 && pulse > 0.5;
  const alpha = (hasArr ? 0.65 : 0.5) * pulse;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = hasArr ? CLINICAL_PALETTE.BEAT_FRAME_ARR : CLINICAL_PALETTE.BEAT_FRAME;
  ctx.lineWidth = 3;
  ctx.strokeRect(Math.round(plot.x) + 1.5, Math.round(plot.y) + 1.5, Math.round(plot.w) - 3, Math.round(plot.h) - 3);
  ctx.restore();
}

/**
 * Píldora de guía por fase (M1–M4) en el borde superior del plot.
 * - M1/M2 (sin trazo revelado): héroe visual — instrucción grande + % real.
 * - M3 (lectura): solo aparece si hay corrección real (presión/luz/movimiento).
 * Todo deriva de `resolveFingerGuidance` (telemetría medida, cero simulación).
 */
export function drawPhaseGuidancePill(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const p = state.props;
  if (p.preserveResults) return;
  const { plot } = state.layout;
  const guide = resolveFingerGuidance(state);
  const ready = state.traceRevealed;
  // En lectura estable y sin corrección: silencio visual (no robar jerarquía al HR).
  if (ready && guide.tone === 'ok') return;

  const diag = p.diagnostics as { acquisitionStage?: string; acquisitionProgress?: number } | undefined;
  const stage = diag?.acquisitionStage;
  const progress = Math.max(0, Math.min(1, diag?.acquisitionProgress ?? 0));
  const showProgress = !ready && (stage === 'STABILIZING' || (progress > 0 && progress < 1));

  const pillW = Math.min(plot.w - 168, ready ? 250 : 280);
  if (pillW < 110) return;
  const pillH = showProgress ? 46 : 36;
  const pillX = Math.round(plot.x + 8);
  const pillY = Math.round(plot.y + 8);

  const border = guide.tone === 'ok'
    ? 'rgba(0, 255, 65, 0.55)'
    : guide.tone === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH : CLINICAL_PALETTE.ALARM_MED;
  const dot = guide.tone === 'ok' ? CLINICAL_PALETTE.HR : guide.tone === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH : CLINICAL_PALETTE.ALARM_MED;

  ctx.save();
  ctx.fillStyle = CLINICAL_PALETTE.GUIDE_PILL_BG;
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 9);
  ctx.fill();
  ctx.strokeStyle = border;
  ctx.lineWidth = guide.tone === 'ok' ? 1 : 1.6;
  ctx.stroke();

  // Punto de estado (forma + color).
  ctx.beginPath();
  ctx.arc(pillX + 13, pillY + 14, 4, 0, Math.PI * 2);
  ctx.fillStyle = dot;
  ctx.fill();

  ctx.textAlign = 'left';
  ctx.font = `bold ${ready ? 10 : 11}px ${FONT_MONO}`;
  ctx.fillStyle = '#ffffff';
  const main = showProgress ? `${guide.main} · ${Math.round(progress * 100)}%` : guide.main;
  ctx.fillText(main.slice(0, 34), pillX + 22, pillY + 17);

  ctx.font = `9px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(203, 213, 225, 0.92)';
  ctx.fillText(guide.sub.slice(0, 42), pillX + 22, pillY + 30);

  if (showProgress) {
    const barX = pillX + 12;
    const barW = pillW - 24;
    const barY = pillY + pillH - 10;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(barX, barY, barW, 3);
    ctx.fillStyle = dot;
    ctx.fillRect(barX, barY, Math.round(barW * progress), 3);
  }
  ctx.restore();
}

/**
 * Dibuja la onda cardíaca con renderizado de grado clínico y haz de barrido Erase-Ahead.
 */
export function drawSignal(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const buffer = state.buffer;
  if (!buffer) return;
  const { plot } = state.layout;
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
  const waveH = Math.max(40, plot.h - wavePadTop - wavePadBot);
  const waveBaseY = plot.y + wavePadTop + waveH;

  const strength = state.traceRevealed
    ? (state.signalStrength < 0 ? 0 : state.signalStrength > 1 ? 1 : state.signalStrength)
    : 0;
  const midValue = (stats.max + stats.min) / 2;

  let coordCount = 0;
  const plotXMin = plot.x;
  const plotXMax = plot.x + plot.w;
  const yTop = plot.y + wavePadTop;
  const yBot = plot.y + wavePadTop + waveH;
  buffer.forEachChronologicalInWindow(state.now, WINDOW_MS + VISUAL_DELAY_MS, (pt) => {
    if (coordCount >= COORD_POOL_CAPACITY) return;
    const age = state.now - pt.time - VISUAL_DELAY_MS;
    if (age < 0 || age > WINDOW_MS) return;
    const x = plot.x + plot.w - (age * plot.w / WINDOW_MS);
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
  const plotX0 = Math.round(plot.x);
  const plotX1 = Math.round(plot.x + plot.w);

  if (state.threeD?.enabled) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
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
        ctx.fillRect(gx0, Math.round(plot.y), gx1 - gx0, Math.round(plot.h));
      }
      // Línea de barrido tenue 1px + punto blanco 2px (sin pulso exagerado)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx + 0.5, Math.round(plot.y + wavePadTop));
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
        const x = plot.x + plot.w - (age * plot.w / WINDOW_MS);
        if (x < plot.x || x > plot.x + plot.w) continue;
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
        const topY = Math.round(plot.y + 30);
        ctx.strokeStyle = label.level === 'danger' ? 'rgba(255, 51, 51, 0.70)' : 'rgba(253, 224, 71, 0.60)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(p1.x + 0.5, topY + 4);
        ctx.lineTo(p1.x + 0.5, topY);
        ctx.lineTo(p2.x + 0.5, topY);
        ctx.lineTo(p2.x + 0.5, topY + 4);
        ctx.stroke();
        ctx.fillStyle = levelColor(label.level);
        ctx.fillText(label.text, midX, topY - 3);
      }
    }
  } // ── fin MODO 2D ──

  // Strip de arritmia: barra roja sutil en borde superior del plot (2px, fuera del trazado)
  {
    const rhythmStrip = buildRhythmPanel(p.arrhythmiaStatus, p.arrhythmiaCount ?? 0, p.rrIntervals ?? [], state.hrv);
    if (rhythmStrip.level === 'danger' || rhythmStrip.level === 'warn') {
      ctx.fillStyle = rhythmStrip.level === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH : CLINICAL_PALETTE.ALARM_MED;
      ctx.fillRect(plotX0, Math.round(plot.y), plotX1 - plotX0, 2);
    }
  }

  // Tacograma RR inferior compacto (fondo negro puro)
  const tachoY = plot.y + plot.h - RR_TACHO_H + 4;
  ctx.fillStyle = '#000000';
  ctx.fillRect(plot.x + 2, tachoY - 4, plot.w - 4, RR_TACHO_H);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(plot.x + 2) + 0.5, Math.round(tachoY - 4) + 0.5, Math.round(plot.w - 4) - 1, RR_TACHO_H - 1);

  ctx.font = `bold 8px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.fillText('TACOGRAMA INTERVALOS R-R (IBI)', plot.x + 8, Math.round(tachoY + 8));

  // Cápsula HUD de Telemetría derecha (compacta, fuera del centro del trazado)
  drawUnifiedTelemetryCapsule(ctx, state, { maxDvDt: fiducials.maxDvDt, reflectionIndex: fiducials.reflectionIndex });

  // Marco periférico de latido REAL + guía contextual de fase (M1–M4).
  drawBeatFrameGlow(ctx, state);
  drawPhaseGuidancePill(ctx, state);
}

/**
 * Módulo de Inspección Óptica Clínica (PIP - Picture-in-Picture).
 * En lugar de obstruir el centro del trazado, se aloja en un cuadrante
 * de telemetría de alta resolución para dejar la onda 100% visible.
 */
export function drawLiveFingerOpticalLens(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  state: PpgRenderState,
  mode: 'CALIBRATION' | 'LIVE_MONITORING'
): void {
  const p = state.props;
  const isGym = p.measurementMode === 'gym';
  const isDetected = isGym ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
  const innerRad = radius * 0.90;

  // 1. Halo exterior: solo en calibración (en PIP se omite → -1 gradiente/frame)
  if (mode === 'CALIBRATION') {
    const pulse = Math.max(state.sweepPulse, 0.05);
    const auraRad = radius * (1.08 + pulse * 0.12);
    const aura = ctx.createRadialGradient(cx, cy, 3, cx, cy, auraRad);
    if (isDetected) {
      aura.addColorStop(0, 'rgba(0, 255, 65, 0.15)');
      aura.addColorStop(0.7, 'rgba(0, 255, 65, 0.05)');
      aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    } else {
      aura.addColorStop(0, 'rgba(253, 224, 71, 0.15)');
      aura.addColorStop(0.7, 'rgba(253, 224, 71, 0.03)');
      aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    }
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, auraRad, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2. Video en vivo con recorte circular
  const source = typeof p.getVideoElement === 'function' ? p.getVideoElement() : null;
  let hasValidFrame = false;
  let sw = 0;
  let sh = 0;

  if (source instanceof HTMLVideoElement) {
    if (source.videoWidth > 0 && source.videoHeight > 0) {
      hasValidFrame = true;
      sw = source.videoWidth;
      sh = source.videoHeight;
    }
  } else if (source instanceof HTMLCanvasElement) {
    if (source.width > 0 && source.height > 0) {
      hasValidFrame = true;
      sw = source.width;
      sh = source.height;
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad, 0, Math.PI * 2);
  ctx.clip();

  if (hasValidFrame && source) {
    const size = Math.min(sw, sw > 0 ? sh : sw);
    const sx = (sw - size) / 2;
    const sy = (sh - size) / 2;

    ctx.drawImage(source, sx, sy, size, size, cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);
  } else {
    ctx.fillStyle = '#000000';
    ctx.fillRect(cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);
  }

  // Capa translúcida antirreflectante
  const lensGrad = ctx.createRadialGradient(cx, cy, innerRad * 0.2, cx, cy, innerRad);
  lensGrad.addColorStop(0, 'rgba(2, 6, 18, 0.10)');
  lensGrad.addColorStop(0.8, 'rgba(2, 6, 18, 0.35)');
  lensGrad.addColorStop(1, 'rgba(1, 4, 12, 0.60)');
  ctx.fillStyle = lensGrad;
  ctx.fillRect(cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);

  ctx.restore();

  // 3. Anillo clínico (verde ECG / amarillo aviso IEC) — en calibración,
  // grosor 3px + arco de progreso grueso para lectura a distancia de brazo.
  const calibrating = mode === 'CALIBRATION';
  ctx.strokeStyle = isDetected ? 'rgba(0, 255, 65, 0.50)' : 'rgba(253, 224, 71, 0.50)';
  ctx.lineWidth = calibrating ? 3 : 1.4;
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad, 0, Math.PI * 2);
  ctx.stroke();

  // Arco de progreso de adquisición REAL (0–100%) sobre el anillo.
  if (calibrating) {
    const diagProg = p.diagnostics as { acquisitionProgress?: number } | undefined;
    const prog = Math.max(0, Math.min(1, diagProg?.acquisitionProgress ?? 0));
    if (prog > 0.01) {
      ctx.strokeStyle = isDetected ? '#00FF41' : '#fde047';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
      ctx.stroke();
    }
    // % grande bajo la lente: jerarquía de progreso a una mirada.
    if (isDetected && prog > 0.01) {
      ctx.font = `bold 20px ${FONT_MONO}`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(`${Math.round(prog * 100)}%`, cx, cy + 7);
    }
  }

  // Indicador de modo en el borde inferior
  ctx.font = `bold 7px ${FONT_MONO}`;
  ctx.fillStyle = isDetected ? CLINICAL_PALETTE.SPO2 : '#fde047';
  ctx.textAlign = 'center';
  ctx.fillText(mode === 'CALIBRATION' ? 'CALIBRANDO' : 'ÓPTICO', cx, cy + innerRad + 9);
}

/**
 * Dibuja el overlay de adquisición no obstructivo.
 * Durante la calibración muestra una guía sutil centrada, y al estabilizar
 * se repliega hacia una cápsula PIP para dejar el trazado completamente despejado.
 */
export function drawAcquisitionOverlay(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const p = state.props;
  if (p.preserveResults) return;
  if (state.threeD?.enabled) return;

  const { plot } = state.layout;

  // Si la señal está estabilizada (traceRevealed), la lente se sitúa como PIP
  // bajo la cápsula de telemetría (sin solaparla) para dejar el trazo despejado.
  if (state.traceRevealed) {
    const pipRadius = 24;
    const pipX = plot.x + plot.w - pipRadius - 14;
    const pipY = plot.y + 116;

    drawLiveFingerOpticalLens(ctx, pipX, pipY, pipRadius, state, 'LIVE_MONITORING');
    return;
  }

  // Durante la calibración inicial, guía central de alta legibilidad.
  // La píldora de fase (superior) ya da la instrucción; aquí la lente + % grande.
  const cx = plot.x + plot.w / 2;
  const cy = plot.centerY;
  const radius = Math.min(56, Math.floor(plot.h * 0.20));

  drawLiveFingerOpticalLens(ctx, cx, cy, radius, state, 'CALIBRATION');

  // Mensaje guía de colocación — héroe tipográfico (12px bold + sub 10px real).
  const guide = resolveFingerGuidance(state);
  ctx.textAlign = 'center';
  ctx.font = `bold 12px ${FONT_MONO}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(guide.main.slice(0, 36), cx, cy + radius + 24);
  ctx.font = `10px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(203, 213, 225, 0.9)';
  ctx.fillText(guide.sub.slice(0, 46), cx, cy + radius + 38);
}

/**
 * Dibuja la tira de tendencia histórica de 60s — estilo monitor de cabecera real.
 * Fondo negro puro, línea 1.5px verde sin relleno, refs punteadas 60/100,
 * eje Y cada 20 BPM, eje X cada 15 s.
 */
export function drawTrendStrip(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { trend } = state.layout;
  if (trend.w < 80 || trend.h < 36) return;

  const compact = trend.h < 92;

  ctx.fillStyle = '#000000';
  ctx.fillRect(trend.x, trend.y, trend.w, trend.h);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(trend.x) + 0.5, Math.round(trend.y) + 0.5, Math.round(trend.w) - 1, Math.round(trend.h) - 1);

  const data = state.bpmTrend;
  const hrv = state.hrv;
  const arrCnt = state.props.arrhythmiaCount ?? 0;

  ctx.font = `bold ${compact ? 9 : 10}px ${FONT_MONO}`;
  ctx.fillStyle = CLINICAL_PALETTE.HR;
  ctx.textAlign = 'left';
  ctx.fillText(
    compact ? 'TENDENCIA FC · 60s' : 'TENDENCIA FRECUENCIA CARDÍACA · 60s',
    trend.x + 10,
    trend.y + (compact ? 12 : 14),
  );

  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  const hrvBits: string[] = [];
  if (hrv.sdnn > 0) hrvBits.push(`SDNN ${hrv.sdnn}`);
  if (hrv.rmssd > 0) hrvBits.push(`RMSSD ${hrv.rmssd}`);
  if (arrCnt > 0) hrvBits.push(`${arrCnt} arr`);
  if (hrvBits.length > 0 && !compact) {
    ctx.fillText(hrvBits.join(' · '), trend.x + 10, trend.y + 26);
  } else if (hrvBits.length > 0) {
    ctx.textAlign = 'right';
    ctx.fillText(hrvBits.join(' · '), trend.x + trend.w - 10, trend.y + 12);
    ctx.textAlign = 'left';
  }

  if (data.length < 2) {
    ctx.font = `9px ${FONT_MONO}`;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'center';
    ctx.fillText('Registrando tendencia fisiológica…', trend.x + trend.w / 2, trend.y + trend.h / 2 + 4);
    return;
  }

  const padTop = compact ? 22 : 30;
  const padBot = compact ? 10 : 16;
  const padL = compact ? 30 : 36;
  const padR = 8;
  const innerX = Math.round(trend.x + padL);
  const innerY = Math.round(trend.y + padTop);
  const innerW = Math.round(trend.w - padL - padR);
  const innerH = Math.round(trend.h - padTop - padBot);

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

  // Referencias punteadas sutiles 60 y 100 BPM (estilo cabecera)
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

  // Eje Y cada 20 BPM
  ctx.font = `7px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'right';
  const yStart = Math.ceil(yMin / 20) * 20;
  for (let v = yStart; v <= yMax; v += 20) {
    ctx.fillText(String(v), innerX - 3, yToPx(v) + 2);
  }

  // Eje X cada 15 s
  ctx.textAlign = 'center';
  const now = Date.now();
  const tStart = now - TREND_WINDOW_MS;
  const xToPx = (t: number): number => Math.round(innerX + ((t - tStart) / TREND_WINDOW_MS) * innerW);
  for (let sAgo = 0; sAgo <= 60; sAgo += 15) {
    const tx = Math.round(innerX + innerW - (sAgo / 60) * innerW);
    ctx.fillText(`-${sAgo}s`, tx, innerY + innerH + 9);
  }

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

  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.fillText(`min ${Math.round(mn)} · max ${Math.round(mx)} · media ${Math.round(avg)}`, innerX, Math.round(trend.y + trend.h - 4));
}

/**
 * Pie compacto HRV — layout horizontal con separadores verticales y LED de estado.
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
  // LED de estado + título compacto
  const alarms: string[] = [];
  if (bpm != null && bpm > 0 && (bpm < 50 || bpm > 120)) alarms.push('FC');
  if (pi > 0 && pi < 0.005) alarms.push('PERFUSIÓN');
  const ledColor = alarms.length > 0 ? CLINICAL_PALETTE.ALARM_HIGH : bpm != null && bpm > 0 ? CLINICAL_PALETTE.HR : '#64748b';
  const ledX = Math.round(footer.x + 18);
  const ledY = Math.round(footer.y + 11);
  ctx.beginPath();
  ctx.arc(ledX, ledY, 4, 0, Math.PI * 2);
  ctx.fillStyle = ledColor;
  ctx.fill();

  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.fillText('HRV', footer.x + 28, footer.y + 14);

  const cells = [
    { label: 'IBI', value: state.ibiDisplay > 0 ? `${state.ibiDisplay}ms` : '--' },
    { label: 'SDNN', value: hrv.sdnn > 0 ? `${hrv.sdnn}ms` : '--' },
    { label: 'RMSSD', value: hrv.rmssd > 0 ? `${hrv.rmssd}ms` : '--' },
    { label: 'pNN50', value: hrv.pnn50 > 0 ? `${hrv.pnn50}%` : '--' },
    { label: 'CV-RR', value: hrv.cv > 0 ? hrv.cv.toFixed(2) : '--' },
  ];

  const startX = footer.x + 70;
  const availW = footer.w - 70 - 150;
  const cellW = availW / cells.length;
  cells.forEach((c, i) => {
    const cx = Math.round(startX + i * cellW);
    // Separador vertical
    if (i > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + 0.5, footer.y + 20);
      ctx.lineTo(cx + 0.5, footer.y + 38);
      ctx.stroke();
    }
    ctx.font = `9px ${FONT_MONO}`;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';
    ctx.fillText(c.label, cx + 6, footer.y + 24);
    ctx.font = `bold 11px ${FONT_MONO}`;
    ctx.fillStyle = i === 0 ? CLINICAL_PALETTE.SPO2 : '#e2e8f0';
    ctx.fillText(c.value, cx + 6, footer.y + 36);
  });

  // Estado nominal / alerta a la derecha
  ctx.textAlign = 'right';
  if (alarms.length > 0) {
    ctx.font = `bold 9px ${FONT_MONO}`;
    ctx.fillStyle = CLINICAL_PALETTE.ALARM_HIGH;
    ctx.fillText(`⚠ ${alarms.join(' · ')}`, footer.x + footer.w - 12, footer.y + 16);
  } else if (bpm != null && bpm > 0) {
    ctx.font = `bold 9px ${FONT_MONO}`;
    ctx.fillStyle = CLINICAL_PALETTE.HR;
    ctx.fillText('● NOMINAL', footer.x + footer.w - 12, footer.y + 16);
  }

  // Secuencia de latidos recientes (dots beat-to-beat refinados)
  const beats = state.beatHistory;
  if (beats.length > 0) {
    const showN = Math.min(beats.length, 16);
    const dotSize = 2.5;
    const gap = 3;
    const totalW = showN * (dotSize * 2 + gap) - gap;
    const startDotX = footer.x + footer.w - 12 - totalW;
    const dy = Math.round(footer.y + 34);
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
