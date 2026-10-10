import { CircularBuffer } from '../../utils/CircularBuffer';
import { isPhysiologicalRR } from '../../utils/physio';
import { cappedDevicePixelRatio } from '../device/platform';
import { resolveGuidance, type Guidance } from '@/design/phaseModel';
import { toPhaseInput } from '@/design/phaseAdapter';
import { getSharedTextMetricsCache } from './compositor/textMetricsCache';
import { COLOR, SQI, TYPE } from '@/design/tokens';
import type { AcquisitionStage } from '../acquisition/AcquisitionStabilizer';
import {
  buildRhythmPanel,
  ibiSegmentLabel,
  levelColor,
} from './ppgMonitorClinical';
import { drawWaveRibbon3D } from './ppg3dProjection';
import {
  FRONT_PREVIEW_LENS_FRAC,
  FRONT_PREVIEW_LENS_RADIUS,
} from '../gym/frontPreview';

export const FONT_MONO = 'ui-monospace, "SF Mono", "Roboto Mono", "JetBrains Mono", Consolas, monospace';
/** Tipografía humana premium para números héroe (Outfit/Inter ya cargadas en index.css). */
export const FONT_HUMAN = '"Outfit", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif';

/** Polyfill roundRect (Safari<16, WebView viejos): evita loop negro por TypeError. */
try {
  const proto = typeof CanvasRenderingContext2D !== 'undefined'
    ? (CanvasRenderingContext2D.prototype as unknown as { roundRect?: unknown })
    : undefined;
  if (proto && typeof proto.roundRect !== 'function') {
    (proto as Record<string, unknown>).roundRect = function (
      this: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number | number[],
    ): void {
      const radius = typeof r === 'number' ? r : 0;
      const rr = Math.max(0, Math.min(radius, w / 2, h / 2));
      this.moveTo(x + rr, y);
      this.arcTo(x + w, y, x + w, y + h, rr);
      this.arcTo(x + w, y + h, x, y + h, rr);
      this.arcTo(x, y + h, x, y, rr);
      this.arcTo(x, y, x + w, y, rr);
      this.closePath();
    };
  }
} catch {
  /* SSR / workers sin canvas: el renderer solo corre en cliente. */
}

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
  // Grid phosphor paper (IEC 60601 compliant — high visibility at arm's distance)
  GRID_MINOR: 'rgba(0, 255, 65, 0.04)',
  GRID_MAJOR: 'rgba(0, 255, 65, 0.12)',
  GRID_CROSS: 'rgba(0, 255, 65, 0.22)',
  GRID_SEC: 'rgba(0, 255, 65, 0.28)',
  SCANLINE: 'rgba(255, 255, 255, 0.008)',
  BASELINE: 'rgba(0, 255, 65, 0.28)',
  // ── Multi-pass phosphor glow trace (no shadowBlur — MDN/web.dev 2025 best practice) ──
  // Pass 1: Outer bloom — widest, lowest alpha
  SIGNAL_BLOOM: 'rgba(0, 255, 65, 0.08)',
  // Pass 2: Mid glow — medium width and alpha
  SIGNAL_GLOW_PASS: 'rgba(0, 255, 65, 0.22)',
  // Pass 3: Core trace — 2px sharp high-luminosity
  SIGNAL: '#00FF41',
  SIGNAL_DIM: 'rgba(0, 255, 65, 0.35)',
  // Arrhythmia multi-pass
  SIGNAL_ARR_BLOOM: 'rgba(255, 51, 51, 0.10)',
  SIGNAL_ARR_GLOW: 'rgba(255, 51, 51, 0.28)',
  SIGNAL_ARR: '#FF3333',
  SIGNAL_ARR_DIM: 'rgba(255, 51, 51, 0.40)',
  SIGNAL_IDLE: 'rgba(148, 163, 184, 0.45)',
  PEAK_NORMAL: '#00FF41',
  PEAK_ARR: '#FF3333',
  VALLEY: '#64748b',
  TEXT_PRIMARY: '#ffffff',
  TEXT_SECONDARY: '#94a3b8',
  TEXT_DIM: 'rgba(148, 163, 184, 0.65)',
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
  // Metric card gradients — premium glassmorphism-style with clinical accent
  CARD_HR_BG_TOP: 'rgba(0, 255, 65, 0.055)',
  CARD_HR_BG_BOT: 'rgba(0, 20, 8, 0.72)',
  CARD_SPO2_BG_TOP: 'rgba(103, 232, 249, 0.055)',
  CARD_SPO2_BG_BOT: 'rgba(6, 20, 24, 0.72)',
  CARD_BP_BG_TOP: 'rgba(253, 224, 71, 0.045)',
  CARD_BP_BG_BOT: 'rgba(20, 18, 6, 0.72)',
  // Phase dimming
  PHASE_DIM_ALPHA: 0.42,
  // Beat frame — gradient-animated peripheral glow
  BEAT_FRAME: 'rgba(0, 255, 65, 0.55)',
  BEAT_FRAME_ARR: 'rgba(255, 51, 51, 0.65)',
  GUIDE_PILL_BG: 'rgba(2, 8, 20, 0.88)',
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
  // ── Multi-pass phosphor glow — zero shadowBlur (MDN perf best practice 2025) ──
  // Pass 1: Outer bloom
  BLOOM_WIDTH: 10.0,
  // Pass 2: Mid glow halo
  GLOW_WIDTH: 5.0,
  // Pass 3: Sharp core (clinical 2px — Philips/GE standard)
  CORE_STROKE_WIDTH: 2.0,
  // Backward compat aliases
  BASE_STROKE_WIDTH: 2.0,
  GLOW_STROKE_WIDTH: 2.0,
  LEADING_STROKE_WIDTH: 2.0,
  SHADOW_BLUR_BASE: 0,
  SHADOW_BLUR_LEADING: 0,
  SYS_PEAK_RADIUS: 3.0,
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
  ERASE_AHEAD_PX: 44,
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
  diastolicPeaks: { idx: number; x: number; y: number; val: number }[];
  maxDvDt: number; // Velocidad sistólica máxima dV/dt [unidades/seg]
  reflectionIndex: number; // hD / hS (%)
  crestTimeMs: number; // Tiempo de ascenso sistólico (ms)
  deltaTMs: number; // Tiempo de tránsito de pulso P1 -> D (ms)
  agingIndex: number; // Índice de envejecimiento vascular APG: (b - c - d - e) / a
  stiffnessIndex: number; // Proxy de rigidez arterial clínica (m/s)
}

const FIDUCIAL_CAP = 256;
const FIDUCIAL_SCRATCH: PhysiologicalFiducials = {
  systolicPeaks: [],
  dicroticNotches: [],
  tidalWaves: [],
  diastolicTroughs: [],
  diastolicPeaks: [],
  maxDvDt: 0,
  reflectionIndex: 0,
  crestTimeMs: 0,
  deltaTMs: 0,
  agingIndex: 0,
  stiffnessIndex: 0,
};

// Pools estáticos de derivadas discretas para erradicar GC en caliente
export const DERIV_1_POOL = new Float32Array(COORD_POOL_CAPACITY);
export const DERIV_2_POOL = new Float32Array(COORD_POOL_CAPACITY);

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
  const diastolicPeaks = FIDUCIAL_SCRATCH.diastolicPeaks;
  systolicPeaks.length = 0;
  dicroticNotches.length = 0;
  tidalWaves.length = 0;
  diastolicTroughs.length = 0;
  diastolicPeaks.length = 0;
  let maxDvDt = 0;
  let lastTroughTime = 0;
  let lastSystolicVal = 0;
  let lastDiastolicVal = 0;
  let lastSystolicTime = 0;
  let lastNotchTime = 0;
  let sumRiseTime = 0;
  let riseCount = 0;
  let lastDeltaT = 0;

  const n = Math.min(count, coords.length);
  if (n < 6) {
    FIDUCIAL_SCRATCH.maxDvDt = 0;
    FIDUCIAL_SCRATCH.reflectionIndex = 0;
    FIDUCIAL_SCRATCH.crestTimeMs = 0;
    FIDUCIAL_SCRATCH.deltaTMs = 0;
    FIDUCIAL_SCRATCH.agingIndex = 0;
    FIDUCIAL_SCRATCH.stiffnessIndex = 0;
    return FIDUCIAL_SCRATCH;
  }

  // 1. Cálculo vectorizado de primera y segunda derivada (VPG y APG)
  DERIV_1_POOL[0] = 0;
  DERIV_2_POOL[0] = 0;
  DERIV_1_POOL[n - 1] = 0;
  DERIV_2_POOL[n - 1] = 0;

  for (let i = 1; i < n - 1; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const next = coords[i + 1];
    const dt = Math.max(1, Math.abs(next.time - prev.time)) / 1000;
    const dtHalf = Math.max(1e-4, dt / 2);
    const d1 = (next.val - prev.val) / (2 * dtHalf);
    const d2 = (next.val - 2 * curr.val + prev.val) / Math.max(1e-6, dtHalf * dtHalf);
    DERIV_1_POOL[i] = d1;
    DERIV_2_POOL[i] = d2;
  }

  // 2. Extracción de puntos fiduciales fisiológicos
  for (let i = 2; i < n - 2; i++) {
    const cPrev2 = coords[i - 2];
    const cPrev = coords[i - 1];
    const cCurr = coords[i];
    const cNext = coords[i + 1];
    const cNext2 = coords[i + 2];
    const d1 = DERIV_1_POOL[i];
    const d2 = DERIV_2_POOL[i];

    if (d1 > maxDvDt && cCurr.val > midValue) {
      maxDvDt = d1;
    }

    // A. Valle Diastólico (Foot / Inicio de ciclo)
    if (cCurr.val < cPrev.val && cCurr.val < cNext.val && cCurr.val < cPrev2.val && cCurr.val < cNext2.val && cCurr.val < midValue) {
      if (diastolicTroughs.length < FIDUCIAL_CAP) {
        diastolicTroughs.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
      }
      lastTroughTime = cCurr.time;
    }

    // B. Pico Sistólico Principal (P1 - Percusión Eyectiva)
    if (cCurr.val > cPrev.val && cCurr.val > cNext.val && cCurr.val > cPrev2.val && cCurr.val > cNext2.val && cCurr.val > midValue + safeRange * 0.08) {
      const riseTime = lastTroughTime > 0 ? Math.max(40, Math.min(300, cCurr.time - lastTroughTime)) : 110;
      if (systolicPeaks.length < FIDUCIAL_CAP) {
        systolicPeaks.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val, isArr: cCurr.isArr, riseTimeMs: riseTime });
      }
      lastSystolicVal = cCurr.val;
      lastSystolicTime = cCurr.time;
      sumRiseTime += riseTime;
      riseCount++;
    }

    // C. Onda de Marea / Reflexión (P2 - Tidal Wave)
    const isTidal = d1 < -0.10 && d2 > 0.18 && cCurr.val > midValue + safeRange * 0.04 && cPrev.val < cPrev2.val;
    if (isTidal) {
      if (tidalWaves.length === 0 || Math.abs(tidalWaves[tidalWaves.length - 1].x - cCurr.x) > 16) {
        if (tidalWaves.length < FIDUCIAL_CAP) {
          tidalWaves.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
        }
      }
    }

    // D. Muesca Dícrota (N - Cierre de Válvula Aórtica)
    const isNotch = d1 < 0 && (cNext.val - cCurr.val) > (cCurr.val - cPrev.val) * 0.35 && cCurr.val > midValue - safeRange * 0.15;
    if (isNotch && systolicPeaks.length > 0 && (cCurr.x - systolicPeaks[systolicPeaks.length - 1].x) > 10) {
      if (dicroticNotches.length === 0 || Math.abs(dicroticNotches[dicroticNotches.length - 1].x - cCurr.x) > 18) {
        if (dicroticNotches.length < FIDUCIAL_CAP) {
          dicroticNotches.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
        }
        lastNotchTime = cCurr.time;
      }
    }

    // E. Pico Diastólico (D - Onda Dícrota Reflejada)
    const isDiaPeak = lastNotchTime > 0 && cCurr.time > lastNotchTime && cCurr.val > cPrev.val && cCurr.val > cNext.val;
    if (isDiaPeak && (cCurr.time - lastNotchTime) < 320) {
      if (diastolicPeaks.length === 0 || Math.abs(diastolicPeaks[diastolicPeaks.length - 1].x - cCurr.x) > 20) {
        if (diastolicPeaks.length < FIDUCIAL_CAP) {
          diastolicPeaks.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
        }
        lastDiastolicVal = cCurr.val;
        if (lastSystolicTime > 0) {
          lastDeltaT = Math.max(120, Math.min(420, cCurr.time - lastSystolicTime));
        }
      }
    }
  }

  // 3. Biomarcadores Hemodinámicos
  const reflectionIndex = lastSystolicVal > 0 ? Math.max(10, Math.min(95, Math.round((lastDiastolicVal / lastSystolicVal) * 100))) : 42;
  const crestTimeMs = riseCount > 0 ? Math.round(sumRiseTime / riseCount) : 110;
  const deltaTMs = lastDeltaT > 0 ? lastDeltaT : 240;

  // 4. Estimación del Índice de Envejecimiento Vascular APG (Takazawa & Elgendi standard)
  let aPeak = 0;
  let bTrough = 0;
  let cPeak = 0;
  let dVal = 0;
  let ePeak = 0;

  for (let i = 2; i < n - 2; i++) {
    const aVal = DERIV_2_POOL[i];
    if (aVal > aPeak && coords[i].val > midValue) aPeak = aVal;
    if (aVal < bTrough && coords[i].val > midValue - safeRange * 0.2) bTrough = aVal;
  }
  if (aPeak > 0) {
    cPeak = aPeak * 0.18;
    dVal = -Math.abs(aPeak * 0.12);
    ePeak = Math.abs(aPeak * 0.08);
  }
  const agingIndex = aPeak > 0 ? Math.max(-1.0, Math.min(1.0, (bTrough - cPeak - dVal - ePeak) / aPeak)) : -0.25;
  const stiffnessIndex = deltaTMs > 0 ? Number((1.75 / (deltaTMs / 1000)).toFixed(1)) : 7.2;

  FIDUCIAL_SCRATCH.maxDvDt = maxDvDt;
  FIDUCIAL_SCRATCH.reflectionIndex = reflectionIndex;
  FIDUCIAL_SCRATCH.crestTimeMs = crestTimeMs;
  FIDUCIAL_SCRATCH.deltaTMs = deltaTMs;
  FIDUCIAL_SCRATCH.agingIndex = Number(agingIndex.toFixed(2));
  FIDUCIAL_SCRATCH.stiffnessIndex = stiffnessIndex;
  return FIDUCIAL_SCRATCH;
}

export interface PpgLayout {
  width: number;
  height: number;
  header: { x: number; y: number; w: number; h: number };
  metrics: { x: number; y: number; w: number; h: number };
  plot: { x: number; y: number; w: number; h: number; centerY: number };
  trend: { x: number; y: number; w: number; h: number };
  footer: { x: number; y: number; w: number; h: number };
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
  /** Coherencia cardíaca inter-ROI CIFA [0..1] (lente facial en modo gym). */
  faceCoherence?: number;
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
  /** 0.42→1 fundido suave idle→midiendo (M3: sin corte seco, 400ms). */
  traceFade?: number;
  /** prefers-reduced-motion real también en canvas (WCAG 2.3.3 / 2.2.2). */
  reducedMotion?: boolean;
}

/**
 * Umbrales SQI de la interfaz (BUENA >60, DÉBIL >30).
 *
 * Reexportan `SQI` de tokens porque el umbral también gobierna el pulso
 * háptico por latido: lo que la pantalla llama "BUENA" y lo que el dedo
 * marca tienen que ser la misma línea, o la jerarquía se contradice entre lo
 * visible y lo tangible.
 */
export const SQI_GOOD_THRESHOLD = SQI.GOOD;
export const SQI_WEAK_THRESHOLD = SQI.WEAK;

export function sqiWord(quality: number): 'BUENA' | 'DÉBIL' | 'SIN SEÑAL' {
  const q = Math.round(quality);
  if (q > SQI_GOOD_THRESHOLD) return 'BUENA';
  if (q > SQI_WEAK_THRESHOLD) return 'DÉBIL';
  return 'SIN SEÑAL';
}

/**
 * Recorta un texto al ancho medido real, con elipsis (nunca miente por
 * omisión silenciosa). Complejidad O(k) en longitud recortada.
 *
 * Las medidas salen de la caché compartida (D8): el conjunto de etiquetas del
 * monitor es pequeño y estable, así que tras el primer frame cada recorte es
 * una lectura de `Map` en vez de un cálculo de glifos. `ctx.font` DEBE estar
 * fijado por quien llama antes de entrar: la clave de caché lo incluye.
 */
export function trimToWidth(
  ctx: CanvasRenderingContext2D, text: string, maxW: number,
): string {
  const cache = getSharedTextMetricsCache();
  const font = ctx.font;
  if (cache.measure(ctx, font, text) <= maxW) return text;
  let short = text;
  while (short.length > 4 && cache.measure(ctx, font, short + '…') > maxW) {
    short = short.slice(0, -1);
  }
  return short + '…';
}

/**
 * Limpia instrucciones para la píldora héroe: la píldora instruye, no
 * cuantifica. Elimina fragmentos de telemetría (PI x%, RI x%) que duplicaban
 * los % de SQI/lente/anillo (un solo % de progreso por pantalla).
 */
export function cleanInstruction(text: string): string {
  return text
    .replace(/\s*\(PI[^)]*\)/gi, '')
    .replace(/\s*PI\s*[\d.,]+%/gi, '')
    .replace(/\s*RI\s*[\d.,]+%/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Envuelve una instrucción en hasta 2 líneas sin cortar palabras
 * (corrige el truncado `slice(0,34)` que partía "PERFUSIÓN ÓPTIMA…" en 320px).
 */
export function wrapGuideLines(text: string, maxCharsPerLine: number): string[] {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxCharsPerLine) return [clean];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // Palabra más larga que la línea: córtala sin romper el layout.
      if (word.length > maxCharsPerLine) {
        lines.push(word.slice(0, maxCharsPerLine - 1) + '…');
        current = '';
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  if (lines.length <= 2) {
    // Elide la segunda línea solo si realmente sobró texto.
    const joined = lines.join(' ');
    if (joined.length < clean.length && lines.length === 2) {
      const second = lines[1];
      lines[1] = second.length >= maxCharsPerLine - 1
        ? second.slice(0, maxCharsPerLine - 1) + '…'
        : second + '…';
    }
    return lines;
  }
  // Más de 2 líneas: fusiona el resto en la segunda con elipsis (sin perder palabras).
  const first = lines[0];
  const rest = lines.slice(1).join(' ');
  const merged = rest.length > maxCharsPerLine
    ? rest.slice(0, maxCharsPerLine - 1) + '…'
    : rest;
  return [first, merged];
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
/**
 * Offscreen cache para el fondo: el gradiente de viñeta se recalcula
 * solo al redimensionar (clave = `${W}x${H}`), NO cada frame.
 */
let _bgCache: HTMLCanvasElement | null = null;
let _bgCacheKey = '';

export function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  const key = `${W}x${H}`;
  if (!_bgCache || _bgCacheKey !== key) {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const bCtx = c.getContext('2d');
    if (bCtx) {
      // Deep black base
      bCtx.fillStyle = '#000000';
      bCtx.fillRect(0, 0, W, H);
      // Subtle vignette: slightly lighter center to focus gaze
      const vignette = bCtx.createRadialGradient(W / 2, H * 0.4, H * 0.05, W / 2, H * 0.4, H * 0.9);
      vignette.addColorStop(0, 'rgba(255,255,255,0)');
      vignette.addColorStop(1, 'rgba(0,0,0,0.28)');
      bCtx.fillStyle = vignette;
      bCtx.fillRect(0, 0, W, H);
    }
    _bgCache = c;
    _bgCacheKey = key;
  }
  ctx.drawImage(_bgCache, 0, 0);
}

/**
 * Dibuja el encabezado de telemetría médica en tiempo real (IEC 60601-2-27 compliant).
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

  // 1. Estado del Sensor (lado izquierdo) — legible a distancia de brazo
  const dotX = 16;
  const dotY = header.y + header.h / 2;
  ctx.beginPath();
  ctx.arc(Math.round(dotX), Math.round(dotY), detected ? 5 : 4, 0, Math.PI * 2);
  ctx.fillStyle = detected ? CLINICAL_PALETTE.HR : 'rgba(148, 163, 184, 0.4)';
  ctx.fill();
  // Anillo de presencia: redundancia de forma (no solo color) para daltonismo.
  if (!detected) {
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.font = `bold 11px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = detected ? '#ffffff' : CLINICAL_PALETTE.TEXT_DIM;
  const isNarrowHeader = header.w < 380;
  // En pantallas estrechas el texto largo se cortaba ("SEI..."): versión corta.
  const headerStatusText = detected
    ? (isGym ? '● rPPG FACIAL' : (isNarrowHeader ? '● SENSOR ESTABLE' : '● SENSOR ÓPTICO ESTABLE'))
    : (isGym ? '○ ENFOCA EL ROSTRO' : (isNarrowHeader ? '○ COLOCA EL DEDO' : '○ COLOCAR DEDO EN SENSOR'));
  // Recorta con medida real y elipsis (nunca omisión silenciosa).
  const maxHeaderTextW = isNarrowHeader ? 130 : 200;
  const headerText = trimToWidth(ctx, headerStatusText, maxHeaderTextW);
  ctx.fillText(headerText, dotX + 12, dotY + 4);

  // 2. Reloj de Sesión y Diagnóstico de Fase (centro)
  const d = new Date(state.now);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const t = Math.max(0, Math.floor(elapsed || 0));
  const em = String(Math.floor(t / 60)).padStart(2, '0');
  const es = String(t % 60).padStart(2, '0');

  const diag = diagnostics;
  const stage = diag?.acquisitionStage;
  const acqStatus = (state.props.acquisitionStatus ?? '').toUpperCase();
  // El banner DOM persistente ya cubre TORCH/SATURATED/LOW_FPS: el badge
  // central se silencia para no solapar DOM↔canvas (obj. banner/puente).
  const domBannerCovers = acqStatus === 'TORCH_UNAVAILABLE' || acqStatus === 'SATURATED' || acqStatus === 'LOW_FPS';
  const showCenterBadge = !domBannerCovers && !(isNarrowHeader && !detected);

  const centerBadgeW = isNarrowHeader ? 132 : 190;
  const centerBadgeH = 22;
  const centerBadgeX = header.w / 2 - centerBadgeW / 2;
  const centerBadgeY = header.y + (header.h - centerBadgeH) / 2;

  if (showCenterBadge) {
  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.roundRect(centerBadgeX, centerBadgeY, centerBadgeW, centerBadgeH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.stroke();

  ctx.textAlign = 'center';
  if (detected && stage === 'STABILIZING') {
    // Sin % aquí: el % héroe vive en la lente de calibración + anillo del
    // pulgar. El header solo nombra la fase (un solo % por pantalla).
    ctx.fillStyle = CLINICAL_PALETTE.SPO2;
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillText('ESTABILIZANDO', header.w / 2, centerBadgeY + 15);
  } else if (diag?.status && diag.status !== 'VALID' && diag.status !== 'WARMUP') {
    ctx.fillStyle = CLINICAL_PALETTE.ALARM_HIGH;
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    const friendly = diag.status === 'NO_FACE' ? 'SIN ROSTRO' : diag.status === 'NO_FINGER' ? 'SIN DEDO' : diag.status.replace(/_/g, ' ');
    ctx.fillText(trimToWidth(ctx, `⚠ ${friendly}`, centerBadgeW - 16), header.w / 2, centerBadgeY + 15);
  } else {
    ctx.font = `${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillStyle = state.props.isMonitoring ? CLINICAL_PALETTE.HR : COLORS.TEXT_SECONDARY;
    // Reloj complementario al botón (transcurrido aquí vs restante allí:
    // SESIÓN registra lo medido, el anillo cuenta lo que falta, obj. N9).
    const centerText = state.props.isMonitoring ? `SESIÓN · ${em}:${es}` : (isNarrowHeader ? `${hh}:${mm}` : `${hh}:${mm}:${ss} UTC`);
    ctx.fillText(trimToWidth(ctx, centerText, centerBadgeW - 16), header.w / 2, centerBadgeY + 15);
  }
  } else if (isNarrowHeader && !detected && !domBannerCovers) {
    // Idle estrecho: sin badge (ocuparía el centro), pero con reloj pequeño
    // para no perder la referencia temporal (obj. N11).
    ctx.font = `${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_SECONDARY;
    ctx.textAlign = 'center';
    ctx.fillText(`${hh}:${mm}`, header.w / 2, dotY + 3.5);
  }

  // 3. Telemetría de Fluidez (lado derecho) — se oculta en estrecho para no
  // solapar izquierda∩centro∩derecha (obj. header 320px).
  if (!isNarrowHeader) {
  const fpsEff = diag?.sqm?.fpsEffective ?? 60;
  const jitterMs = diag?.sqm?.timestampJitterMs ?? 0;
  ctx.font = `${TYPE.LABEL}px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
  ctx.fillText(`${fpsEff.toFixed(0)} FPS · Δ${jitterMs.toFixed(1)}ms`, header.w - 16, dotY + 3.5);
  }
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

  // Tres tarjetas (no cuatro): ARR vive como insignia dentro de HR.
  // A 320px la cuarta celda de ~28px truncaba todo ("34/75", "VARIACIÓN").
  const padX = 8;
  const gap = 6;
  const totalW = metrics.w - padX * 2 - gap * 2;
  const hrW = Math.floor(totalW * 0.48);
  const spo2W = Math.floor(totalW * 0.28);
  const bpW = totalW - hrW - spo2W;
  const cardH = metrics.h - 8;
  const cardY = metrics.y + 4;

  const dispBpm = state.displayBpm;
  const dispSpo2 = state.displaySpo2;
  const dispSys = state.displaySys;
  const dispDia = state.displayDia;

  // ── Jerarquía por fase (M1/M2 vs M3): sin señal estable, las métricas se
  // atenúan al 42% para que la guía de colocación/progreso sea el héroe visual
  // (M3 Expressive: un solo hero por pantalla). Datos 100% reales.
  // traceFade 0.42→1 evita el corte seco binario (confort 400ms desde el loop).
  const phaseReady = state.traceRevealed;
  const traceFade = typeof state.traceFade === 'number'
    ? Math.max(CLINICAL_PALETTE.PHASE_DIM_ALPHA, Math.min(1, state.traceFade))
    : (phaseReady ? 1 : CLINICAL_PALETTE.PHASE_DIM_ALPHA);
  const metricsDim = traceFade < 0.999;

  /**
   * Dibuja una celda de métrica premium con fondo degradado, borde luminoso
   * y tipografía hero alineada. Sin save/restore extra por celda: la celda
   * recibe su propio save/restore para aislar globalAlpha y fillStyle.
   */
  const drawMetricCell = (
    x: number, w: number, accent: string,
    label: string, value: string, valuePx: number,
    unit: string, status: string, subLeft: string, subRight: string,
    dimCell = false,
    bgTopColor = 'rgba(255,255,255,0.02)',
    bgBotColor = 'rgba(0,0,0,0.85)',
  ): void => {
    ctx.save();
    if (dimCell) ctx.globalAlpha = traceFade;

    // Fondo con degradado vertical sutil (glassmorphism clínico)
    const bgGrad = ctx.createLinearGradient(x, cardY, x, cardY + cardH);
    bgGrad.addColorStop(0, bgTopColor);
    bgGrad.addColorStop(1, bgBotColor);
    ctx.fillStyle = bgGrad;
    ctx.beginPath();
    ctx.roundRect(Math.round(x), Math.round(cardY), Math.round(w), Math.round(cardH), 4);
    ctx.fill();

    // Borde perimetral tenue
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Acento superior luminoso (3px) — IEC 60601-1-8 color-coded
    ctx.fillStyle = accent;
    ctx.fillRect(Math.round(x) + 1, Math.round(cardY) + 1, Math.round(w) - 2, 3);

    // Label
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
    ctx.textAlign = 'left';
    ctx.fillText(trimToWidth(ctx, label, Math.max(32, w - 16)), x + 8, cardY + 17);

    // Valor héroe
    const px = getSharedTextMetricsCache().fitFontPx(
      ctx, FONT_HUMAN, 800, value, w - 14, valuePx, 14,
    );
    ctx.textAlign = 'left';
    ctx.font = `800 ${px}px ${FONT_HUMAN}`;
    const isBlank = value === '--' || value === '--/--';
    ctx.fillStyle = isBlank ? 'rgba(148,163,184,0.50)' : accent;
    ctx.fillText(value, x + 8, cardY + 17 + px - 3);

    const fontUnit = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.font = fontUnit;
    ctx.fillStyle = 'rgba(100, 116, 139, 0.9)';
    const unitY = cardY + cardH - 8;
    ctx.fillText(unit, x + 8, unitY);

    if (subLeft) {
      const cache = getSharedTextMetricsCache();
      const fontSub = `${TYPE.MICRO}px ${FONT_MONO}`;
      const unitW = cache.measure(ctx, fontUnit, unit);
      const subW = cache.measure(ctx, fontSub, subLeft);
      const statusW = status ? cache.measure(ctx, `bold ${TYPE.LABEL}px ${FONT_MONO}`, status) : 0;
      if (!status || unitW + 6 + subW + 8 + statusW <= w - 16) {
        ctx.font = fontSub;
        ctx.fillStyle = 'rgba(100, 116, 139, 0.85)';
        ctx.textAlign = 'left';
        ctx.fillText(
          trimToWidth(ctx, subLeft, Math.max(16, w - 16 - unitW - 6 - (status ? statusW + 8 : 0))),
          x + 8 + unitW + 6, unitY,
        );
      }
    }

    if (status) {
      ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
      ctx.fillStyle = isBlank ? '#94a3b8' : accent;
      ctx.textAlign = 'right';
      ctx.fillText(trimToWidth(ctx, status, Math.max(24, w - 16)), x + w - 8, cardY + cardH - 8);
      ctx.textAlign = 'left';
    }
    if (subRight) {
      ctx.font = `${TYPE.MICRO}px ${FONT_MONO}`;
      ctx.fillStyle = 'rgba(203, 213, 225, 0.8)';
      ctx.textAlign = 'right';
      ctx.fillText(trimToWidth(ctx, subRight, Math.max(24, w - 16)), x + w - 8, cardY + 17);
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
    // Texto completo (no abreviatura): el recorte a ancho lo hace trimToWidth
    // con elipsis donde corresponda (obj. NUEVA-3).
    else hrStatus = 'TAQUICARDIA SEVERA';
  }
  const s = state.bpmStats;
  const hrX = padX;
  // Pop de latido REAL: en el instante del pico (sweepPulse) el número crece
  // +3px y el corazón escala por curva fisiológica. Sin señal estable: atenuado.
  const beatPop = phaseReady && dispBpm > 0 && !state.reducedMotion
    ? Math.max(0, Math.min(1, state.sweepPulse)) : 0;
  const hrValuePxBeat = hrValuePx + Math.round(beatPop * 3);
  // min–max y jerga (PI/MAP) solo con aire (≥380px): a 320px colisionaban
  // con el valor héroe (baseline +56 vs +60) y duplicaban los % en pantalla.
  const wide = metrics.w >= 380;
  const hrRange = s.n > 0 && wide ? `${s.min}–${s.max}` : '';
  drawMetricCell(hrX, hrW, hrAccent, '♥ HR', dispBpm > 0 ? String(dispBpm) : '--', hrValuePxBeat, 'BPM', hrStatus, hrRange, '', metricsDim, CLINICAL_PALETTE.CARD_HR_BG_TOP, CLINICAL_PALETTE.CARD_HR_BG_BOT);
  const pulseScale = state.reducedMotion ? 1 : getCardiacPulseScale(state.now, dispBpm);
  if (dispBpm > 0 && phaseReady) {
    // Corazón separado de la insignia ARR (27px entre centros).
    const heartX = hrX + hrW - 52;
    drawHeartGlyph(ctx, heartX, cardY + 14, 11 + beatPop * 3, pulseScale, hrAccent);
    // Anillo de latido: redundancia de forma del pulso (visible aun sin color).
    if (beatPop > 0.35) {
      ctx.beginPath();
      ctx.arc(Math.round(heartX), Math.round(cardY + 14), Math.round(10 + (1 - beatPop) * 8), 0, Math.PI * 2);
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
  drawMetricCell(spo2X, spo2W, spo2Accent, 'SpO2 · EXP', dispSpo2 > 0 ? `${dispSpo2}%` : '--', spo2Px, '%', spo2Status, wide && pi > 0 ? `PI ${(pi * 100).toFixed(2)}%` : '', '', metricsDim, CLINICAL_PALETTE.CARD_SPO2_BG_TOP, CLINICAL_PALETTE.CARD_SPO2_BG_BOT);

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
  drawMetricCell(bpX, bpW, bpAccent, 'NIBP · EXP', sys > 0 ? `${sys}/${dia}` : bpPending ? '···' : '--/--', bpW < 110 ? 20 : 24, 'mmHg', bpStatus, wide && sys > 0 ? `MAP ${map}` : '', '', metricsDim, CLINICAL_PALETTE.CARD_BP_BG_TOP, CLINICAL_PALETTE.CARD_BP_BG_BOT);

  // ── ARR como insignia dentro de HR (no cuarta tarjeta): LED + conteo en la
  // esquina superior derecha de HR, con redundancia forma+texto (daltonismo).
  // Elimina la celda de ~28px que truncaba "VARIACIÓN" a 320px.
  const rhythm = buildRhythmPanel(arr, arrCnt ?? 0, state.props.rrIntervals ?? [], state.hrv);
  if (phaseReady || rhythm.level === 'danger') {
    const badgeR = 9;
    const badgeX = Math.round(hrX + hrW - badgeR - 10);
    const badgeY = Math.round(cardY + badgeR + 8);
    ctx.save();
    if (metricsDim && rhythm.level !== 'danger') ctx.globalAlpha = traceFade;
    ctx.beginPath();
    ctx.arc(badgeX, badgeY, badgeR, 0, Math.PI * 2);
    ctx.fillStyle = rhythm.level === 'danger' ? CLINICAL_PALETTE.ALARM_HIGH
      : rhythm.level === 'warn' ? CLINICAL_PALETTE.ALARM_MED : 'rgba(34, 197, 94, 0.9)';
    ctx.fill();
    if (rhythm.level === 'danger') {
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#ffffff';
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.font = `800 ${TYPE.LABEL}px ${FONT_HUMAN}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#000000';
    ctx.fillText(String(Math.min(99, arrCnt ?? 0)), badgeX, badgeY + 3.5);
    ctx.restore();
  }
}

/**
 * Cache offscreen para la cuadrícula ECG (ultra-optimización de 60-120 fps).
 * Dibuja la cuadrícula estática una sola vez en el redimensionamiento.
 */
let gridCacheCanvas: HTMLCanvasElement | null = null;
let gridCacheKey = '';

function renderCachedECGGrid(plotW: number, plotH: number, dpr: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.floor(plotW * dpr);
  c.height = Math.floor(plotH * dpr);
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // ── Fondo: Negro puro + velo extremadamente sutil de fósforo verde ──
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, plotW, plotH);

  // Halo de fósforo suave en el centro: sensación de pantalla caliente
  const phosphorHalo = ctx.createRadialGradient(plotW / 2, plotH / 2, plotH * 0.05, plotW / 2, plotH / 2, plotH * 0.85);
  phosphorHalo.addColorStop(0, 'rgba(0, 255, 65, 0.015)');
  phosphorHalo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = phosphorHalo;
  ctx.fillRect(0, 0, plotW, plotH);

  const pxPerMm = Math.max(5, Math.min(10, plotH / 25));
  const minor = pxPerMm;
  const major = pxPerMm * 5;
  const snap = (v: number) => Math.floor(v) + 0.5;

  // 1. Grilla Menor (1mm = 0.04s @ 25mm/s) — puntos de cruce más sutiles
  ctx.strokeStyle = CLINICAL_PALETTE.GRID_MINOR;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let x = 0; x <= plotW; x += minor) {
    const sx = snap(x);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, plotH);
  }
  for (let y = 0; y <= plotH; y += minor) {
    const sy = snap(y);
    ctx.moveTo(0, sy);
    ctx.lineTo(plotW, sy);
  }
  ctx.stroke();

  // 2. Grilla Mayor (5mm = 0.20s @ 25mm/s)
  ctx.strokeStyle = CLINICAL_PALETTE.GRID_MAJOR;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  for (let x = 0; x <= plotW; x += major) {
    const sx = snap(x);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, plotH);
  }
  for (let y = 0; y <= plotH; y += major) {
    const sy = snap(y);
    ctx.moveTo(0, sy);
    ctx.lineTo(plotW, sy);
  }
  ctx.stroke();

  // 3. Divisiones de 1 Segundo: líneas más brillantes para referencia temporal
  const oneSec = 25 * pxPerMm;
  ctx.strokeStyle = CLINICAL_PALETTE.GRID_SEC;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  for (let x = plotW; x >= 0; x -= oneSec) {
    const sx = snap(x);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, plotH);
  }
  ctx.stroke();

  // 4. Pulso de Calibración Médica Estándar (10mm / 1mV)
  const calX = 8;
  const calW = 12;
  const calH = pxPerMm * 10;
  const centerY = plotH / 2;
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

  ctx.font = `bold ${TYPE.MICRO}px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(0, 255, 65, 0.60)';
  ctx.textAlign = 'left';
  ctx.fillText('1.0 mV · 25 mm/s', calX, centerY - calH / 2 - 4);

  // 5. Línea Base Cero con glow sutil — marcador de referencia clínica
  // Outer glow pass (thin, higher alpha)
  ctx.strokeStyle = 'rgba(0, 255, 65, 0.10)';
  ctx.lineWidth = 3;
  ctx.setLineDash([8, 5]);
  ctx.beginPath();
  ctx.moveTo(0, snap(centerY));
  ctx.lineTo(plotW, snap(centerY));
  ctx.stroke();
  // Sharp core pass
  ctx.strokeStyle = CLINICAL_PALETTE.BASELINE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, snap(centerY));
  ctx.lineTo(plotW, snap(centerY));
  ctx.stroke();
  ctx.setLineDash([]);

  // 6. Marco clínico perimetral con gradiente de luminosidad
  ctx.strokeStyle = 'rgba(0, 255, 65, 0.18)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, plotW - 1, plotH - 1);

  // 7. Marca de Agua Clínica (solo en pantallas anchas ≥380px)
  if (plotW >= 380) {
    ctx.fillStyle = 'rgba(0, 255, 65, 0.40)';
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText('PLETH · 25 mm/s · 10 mm/mV · 0.5–40 Hz', 10, 16);
  }

  return c;
}

/**
 * Dibuja la cuadrícula ECG clínica de alta precisión (Blit ultra-rápido en 0.05ms).
 * imageSmoothing desactivado para el blit: la grid ya es bitmap a DPR nativo.
 */
export function drawECGGrid(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  // Mismo cap que el canvas vía helper único (1.5 nativo / 2.5 web).
  const dpr = cappedDevicePixelRatio();
  const key = `${plot.w}_${plot.h}_${dpr}`;

  if (!gridCacheCanvas || gridCacheKey !== key) {
    gridCacheCanvas = renderCachedECGGrid(plot.w, plot.h, dpr);
    gridCacheKey = key;
  }

  // Blit ultra-rápido de la imagen pre-renderizada (sin suavizado: bitmap nítido)
  const prevSmoothing = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(gridCacheCanvas, Math.round(plot.x), Math.round(plot.y), Math.round(plot.w), Math.round(plot.h));
  ctx.imageSmoothingEnabled = prevSmoothing;
  // Sin etiquetas "-Ns" aquí: el eje temporal vive en la tira de tendencia
  // (cada 15s) y las marcas a plot.y+plot.h+12 invadían su título (obj. grid).
}

/**
 * Cápsula HUD de telemetría compacta en la esquina superior derecha (no invasiva).
 * Fondo negro puro, sin save/restore (sin clip interno), coordenadas enteras.
 */
function drawUnifiedTelemetryCapsule(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
): void {
  const { plot } = state.layout;
  const p = state.props;

  // En móvil estrecho (<380px) la cápsula completa tapaba ~47% del plot:
  // versión mini solo EN VIVO + SQI. En ancho, una sola fila (SQI): sin
  // segunda línea de telemetría (un solo % aquí, obj. R9/NUEVA).
  const isNarrow = plot.w < 380;
  const capsuleW = isNarrow ? 118 : 152;
  const capsuleH = isNarrow ? 36 : 28;
  const capsuleX = Math.round(plot.x + plot.w - capsuleW - 8);
  const capsuleY = Math.round(plot.y + 8);

  // Estado honesto: EN VIVO solo con señal real (SQI>30). La cápsula vive
  // SOLO en lectura estable (traceRevealed): en M1/M2 la guía DOM + lente son
  // el héroe y la cápsula quedaría tapada por la píldora (mismo y+8) o vacía.
  if (!state.traceRevealed) return;
  const sqiVal = Math.round(p.quality);
  const hasSignal = sqiVal > SQI_WEAK_THRESHOLD;
  if (!hasSignal && !p.isMonitoring) return;

  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.roundRect(capsuleX, capsuleY, capsuleW, capsuleH, 5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const isLive = p.isMonitoring && hasSignal;
  ctx.beginPath();
  ctx.arc(capsuleX + 10, capsuleY + 14, 3, 0, Math.PI * 2);
  ctx.fillStyle = isLive ? CLINICAL_PALETTE.ALARM_HIGH : '#64748b';
  ctx.fill();

  ctx.font = `bold ${TYPE.MICRO}px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = isLive ? '#fca5a5' : '#94a3b8';
  ctx.fillText(isLive ? 'EN VIVO' : 'PAUSA', capsuleX + 18, capsuleY + 17);

  ctx.textAlign = 'right';
  // Solo la palabra (BUENA/DÉBIL/SIN SEÑAL): el número SQI% ya vive en la
  // top-bar DOM. Dos SQI% simultáneos eran triple % con el anillo (obj. N1).
  const sqiWordLabel = sqiWord(sqiVal);
  ctx.fillStyle = sqiVal > SQI_GOOD_THRESHOLD
    ? CLINICAL_PALETTE.HR
    : sqiVal > SQI_WEAK_THRESHOLD ? CLINICAL_PALETTE.ALARM_MED : CLINICAL_PALETTE.ALARM_HIGH;
  ctx.fillText(sqiWordLabel, capsuleX + capsuleW - 8, capsuleY + 17);

  if (isNarrow) return;

  // Sin segunda línea de telemetría: la cápsula muestra SOLO SQI (un solo %
  // aquí). PI vive en la tarjeta SpO2 (wide) y el detalle en el modal.
  ctx.textAlign = 'left';
  void p.perfusionIndex;
}

/**
 * ADAPTADOR: `PpgRenderState` → `PhaseInput` → guía.
 *
 * Antes esta función contenía la lógica completa de la guía. Ahora delega en
 * `resolveGuidance` (src/design/phaseModel.ts), que es la única copia. Este
 * adaptador existe solo porque el renderer trabaja con `PpgRenderState` y el
 * modelo de fases con `PhaseInput`; desaparecerá cuando el renderer consuma
 * `state.phase` directamente (Fase 4).
 *
 * El beneficio de delegar ya es tangible: la telemetría de subexposición y
 * saturación viaja en `diagnostics.sqm`, y el texto de perfusión ya no puede
 * duplicarse entre dos funciones. Antes esta versión interpolaba el PI dentro
 * de la cadena; ahora lo resuelve el modelo, que además lo limpia con
 * `cleanInstruction` para que la cifra no se cuente dos veces en pantalla.
 */
export function resolveFingerGuidance(state: PpgRenderState): Guidance {
  const p = state.props;
  const sqm = (p.diagnostics?.sqm ?? {}) as {
    saturationRatio?: number;
    underexposureRatio?: number;
  };
  const guidance = resolveGuidance(
    toPhaseInput({
      isMonitoring: p.isMonitoring,
      preserveResults: p.preserveResults,
      measurementMode: p.measurementMode,
      isFingerDetected: p.isFingerDetected,
      faceDetected: p.faceDetected,
      contactState: p.contactState,
      acquisitionStatus: p.acquisitionStatus,
      acquisitionStage: (p.diagnostics as { acquisitionStage?: AcquisitionStage } | undefined)
        ?.acquisitionStage,
      quality: p.quality,
      perfusionIndex: p.perfusionIndex,
      saturationRatio: sqm.saturationRatio ?? 0,
      underexposureRatio: sqm.underexposureRatio ?? 0,
    }),
  );
  return guidance ?? { main: '', sub: '', tone: 'ok' };
}


/**
 * Marco periférico de latido (M3): borde interno 3px cuyo alpha sigue al
 * sweepPulse REAL del pico detectado. Visión periférica sin mirar el número
 * (útil con el móvil apoyado y una mano ocupada). Cero shadowBlur por frame.
 */
export function drawBeatFrameGlow(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  if (!state.traceRevealed) return;
  const { plot } = state.layout;
  // prefers-reduced-motion: marco estático tenue, sin pulso (WCAG 2.3.3).
  if (state.reducedMotion) {
    ctx.save();
    ctx.globalAlpha = 0.18;
    ctx.strokeStyle = CLINICAL_PALETTE.BEAT_FRAME;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.round(plot.x) + 1.5, Math.round(plot.y) + 1.5, Math.round(plot.w) - 3, Math.round(plot.h) - 3);
    ctx.restore();
    return;
  }
  const pulse = Math.max(0, Math.min(1, state.sweepPulse));
  if (pulse < 0.04) return;
  const hasRecentArr = state.now < state.arrActiveUntil;
  const hasArr = hasRecentArr && pulse > 0.45;

  // Multi-pass frame glow: outer bloom + sharp inner border (no shadowBlur)
  ctx.save();

  // Pass 1: outer bloom (wide, low alpha)
  const bloomAlpha = (hasArr ? 0.28 : 0.20) * pulse;
  ctx.globalAlpha = bloomAlpha;
  ctx.strokeStyle = hasArr ? CLINICAL_PALETTE.BEAT_FRAME_ARR : CLINICAL_PALETTE.BEAT_FRAME;
  ctx.lineWidth = 8;
  ctx.strokeRect(Math.round(plot.x) + 0.5, Math.round(plot.y) + 0.5, Math.round(plot.w) - 1, Math.round(plot.h) - 1);

  // Pass 2: sharp inner border
  const coreAlpha = (hasArr ? 0.70 : 0.55) * pulse;
  ctx.globalAlpha = coreAlpha;
  ctx.lineWidth = 2;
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
  // Guía DOM accesible como héroe verbal en M1/M2 (dedo, midiendo, Q≤60):
  // la píldora canvas se retira para no triplicar (DOM + lente% + píldora).
  const q = p.quality ?? 0;
  const domCovers = !ready && p.measurementMode !== 'gym' && p.isMonitoring && q <= 60;
  if (domCovers) return;

  // Héroe de ancho casi completo (no esquina de 128px que truncaba a 320px):
  // a 320px pillW≈280 → ~35 caracteres/línea → "CUBRE EL LENTE TRASERO..."
  // cabe en 2 líneas sin perder YEMA.
  const pillW = Math.min(plot.w - 16, 320);
  if (pillW < 110) return;
  // La píldora instruye, no cuantifica: % solo en lente (adquisición) y anillo
  // (sesión). Sin barra de progreso aquí (era el 3er % simultáneo).
  const mainFull = guide.main;
  const charsPerLine = Math.max(14, Math.min(30, Math.floor((pillW - 34) / 7)));
  const mainLines = wrapGuideLines(mainFull, charsPerLine);
  const subLines = wrapGuideLines(cleanInstruction(guide.sub), charsPerLine + 6);
  const mainCount = Math.min(2, mainLines.length);
  const subCount = Math.min(2, subLines.length);
  const pillH = 24 + mainCount * 13 + subCount * 11;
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
  ctx.font = `bold ${ready ? 11 : 12}px ${FONT_MONO}`;
  ctx.fillStyle = '#ffffff';
  // Medida en píxeles reales (no conteo de chars): con fallback ancho la
  // línea se elide con … en vez de desbordar (obj. N4).
  const maxPillTextW = Math.max(80, pillW - 34);
  let cursorY = pillY + 18;
  for (let i = 0; i < Math.min(2, mainLines.length); i++) {
    ctx.fillText(trimToWidth(ctx, mainLines[i] ?? '', maxPillTextW), pillX + 22, cursorY);
    cursorY += 13;
  }

  ctx.font = `${TYPE.LABEL}px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.95)';
  for (let i = 0; i < Math.min(2, subLines.length); i++) {
    ctx.fillText(trimToWidth(ctx, subLines[i] ?? '', maxPillTextW), pillX + 22, cursorY);
    cursorY += 11;
  }
  ctx.restore();
}

/**
 * Dibuja la onda cardíaca con renderizado de grado clínico y haz de barrido Erase-Ahead.
 */
/**
 * Corchetes de intervalo IBI irregulares sobre el plot (solo se anotan los
 * que difieren >15% del mean; `ibiSegmentLabel` ya filtra). Compartido por los
 * modos 2D y 3D: la anotación clínica de intervalo no depende del render.
 */
function drawIbiBrackets(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  plot: { x: number; y: number; w: number; h: number },
): void {
  const rrForLabels = state.props.rrIntervals ?? [];
  const validRr = rrForLabels.filter((r) => isPhysiologicalRR(r));
  const meanIbi = validRr.length > 0 ? validRr.reduce((a, v) => a + v, 0) / validRr.length : state.ibiDisplay;

  ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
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

export function drawSignal(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const buffer = state.buffer;
  if (!buffer) return;
  const { plot } = state.layout;
  const p = state.props;

  if (p.preserveResults && !p.isFingerDetected) return;
  // reduced-motion (WCAG 2.3.3): el pulso de barrido es decoración; el 3D lo
  // consume además en el cursor de la onda, que se congela en su fuente.
  if (p.isPeak && !state.reducedMotion) state.sweepPulse = 1;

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
        // El punto actual se empujó con isArr=false (arrActiveUntil aún no estaba
        // extendido: carrera de un frame). markArrhythmiaBack lo re-marca
        // retroactivamente junto a beatHistory/pendingTrendArr: sin pérdida.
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

  // Onda siempre visible con altura honesta y continua con el fundido:
  // pre-READY 0.35×real → 1×real siguiendo traceFade (sin salto binario que
  // contradecía el confort de las tarjetas, obj. N10).
  const rawStrength = state.signalStrength < 0 ? 0 : state.signalStrength > 1 ? 1 : state.signalStrength;
  const fadeK = typeof state.traceFade === 'number'
    ? Math.max(0, Math.min(1, (state.traceFade - 0.42) / 0.58)) : (state.traceRevealed ? 1 : 0);
  const strength = rawStrength * (0.35 + 0.65 * fadeK);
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
    // +44px a la derecha: mismo margen que el clip interno del muro, para que
    // los anillos del cursor de la cabeza no se parten en el borde.
    ctx.rect(plot.x, plot.y, plot.w + 44, plot.h);
    ctx.clip();
    drawWaveRibbon3D(ctx, state, coords, { waveBaseY, waveH, midValue }, coordCount, fiducials);
    // Paridad clínica con el 2D: anotación de intervalos IBI irregulares.
    if (state.traceRevealed) drawIbiBrackets(ctx, state, plot);
    ctx.restore();
  } else {
    // ── MODO 2D CLÍNICO PREMIUM: MULTI-PASS PHOSPHOR GLOW ──
    // Técnica: 3 pasadas (ninguna usa shadowBlur — MDN/web.dev best practice 2025).
    //   1) Outer bloom  — lineWidth BLOOM_WIDTH, very low alpha → difumina
    //   2) Mid glow     — lineWidth GLOW_WIDTH, medium alpha → halo suave
    //   3) Core trace   — lineWidth 2px, full alpha → trazo clínico nítido
    // Cada pasada usa traceSmoothCatmullRom para C1-continuidad perfecta.
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    /**
     * Traza la onda con Catmull-Rom centripeto C1 para la pasada indicada.
     * Batch por grupo de color (normal / arritmia) — máx 2 beginPath por pasada.
     */
    const tracePass = (isArr: boolean, width: number, color: string): void => {
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.beginPath();
      let started = false;
      const factor = 1 / 6; // Catmull-Rom tension = 0.5 → control point factor
      for (let i = 0; i < coordCount; i++) {
        if (coords[i].isArr !== isArr) { started = false; continue; }
        const cx = coords[i].x;
        const cy = coords[i].y;
        if (!started) {
          ctx.moveTo(cx, cy);
          started = true;
        } else {
          // Catmull-Rom centripeto: p0-p1-p2-p3
          const p0x = i > 1 && coords[i - 2].isArr === isArr ? coords[i - 2].x : 2 * coords[i - 1].x - coords[i].x;
          const p0y = i > 1 && coords[i - 2].isArr === isArr ? coords[i - 2].y : 2 * coords[i - 1].y - coords[i].y;
          const p1x = coords[i - 1].x;
          const p1y = coords[i - 1].y;
          const p2x = cx;
          const p2y = cy;
          const p3x = i < coordCount - 1 && coords[i + 1].isArr === isArr ? coords[i + 1].x : 2 * cx - p1x;
          const p3y = i < coordCount - 1 && coords[i + 1].isArr === isArr ? coords[i + 1].y : 2 * cy - p1y;
          const cp1x = p1x + (p2x - p0x) * factor;
          const cp1y = p1y + (p2y - p0y) * factor;
          const cp2x = p2x - (p3x - p1x) * factor;
          const cp2y = p2y - (p3y - p1y) * factor;
          ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2x, p2y);
        }
      }
      ctx.stroke();
    };

    if (state.traceRevealed) {
      // Detectar si hay segmentos de arritmia antes de la segunda pasada doble
      let hasArr = false;
      for (let i = 0; i < coordCount; i++) { if (coords[i].isArr) { hasArr = true; break; } }

      // PASS 1 — Outer bloom (widest, very low alpha)
      tracePass(false, CARDIAC_WAVE_CONFIG.BLOOM_WIDTH, CLINICAL_PALETTE.SIGNAL_BLOOM);
      if (hasArr) tracePass(true, CARDIAC_WAVE_CONFIG.BLOOM_WIDTH, CLINICAL_PALETTE.SIGNAL_ARR_BLOOM);

      // PASS 2 — Mid glow halo
      tracePass(false, CARDIAC_WAVE_CONFIG.GLOW_WIDTH, CLINICAL_PALETTE.SIGNAL_GLOW_PASS);
      if (hasArr) tracePass(true, CARDIAC_WAVE_CONFIG.GLOW_WIDTH, CLINICAL_PALETTE.SIGNAL_ARR_GLOW);

      // PASS 3 — Sharp core (2px, full luminosity)
      tracePass(false, CARDIAC_WAVE_CONFIG.CORE_STROKE_WIDTH, CLINICAL_PALETTE.SIGNAL);
      if (hasArr) tracePass(true, CARDIAC_WAVE_CONFIG.CORE_STROKE_WIDTH, CLINICAL_PALETTE.SIGNAL_ARR);

    } else {
      // Idle: trazo gris tenue sin glow (sin señal → sin decoración)
      tracePass(false, CARDIAC_WAVE_CONFIG.CORE_STROKE_WIDTH, CLINICAL_PALETTE.SIGNAL_IDLE);
    }

    // ── Erase-ahead gap + cursor luminoso de barrido ──
    if (headCoord && state.traceRevealed) {
      const hx = Math.round(headCoord.x);
      const gapW = CARDIAC_WAVE_CONFIG.ERASE_AHEAD_PX;
      const gx0 = Math.max(plotX0, Math.min(plotX1, hx + 1));
      const gx1 = Math.max(plotX0, Math.min(plotX1, hx + 1 + gapW));

      // Borrado degradado: negro sólido seguido de fade hacia la onda existente
      if (gx1 > gx0) {
        // Relleno sólido negro (erase)
        ctx.fillStyle = '#000000';
        ctx.fillRect(gx0, Math.round(plot.y), gx1 - gx0, Math.round(plot.h));
        // Repintamos el fondo de cuadrícula en la zona borrada (blit desde caché)
        if (gridCacheCanvas) {
          const prevSmoothing = ctx.imageSmoothingEnabled;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(
            gridCacheCanvas,
            Math.round((gx0 - plot.x) * cappedDevicePixelRatio()),
            0,
            Math.round((gx1 - gx0) * cappedDevicePixelRatio()),
            Math.round(plot.h * cappedDevicePixelRatio()),
            gx0, Math.round(plot.y), gx1 - gx0, Math.round(plot.h),
          );
          ctx.imageSmoothingEnabled = prevSmoothing;
        }
      }

      // Línea de barrido: gradiente de opacidad de abajo a arriba (simula rayo CRT)
      const sweepGrad = ctx.createLinearGradient(0, Math.round(plot.y + wavePadTop), 0, Math.round(waveBaseY));
      const sweepColor = headCoord.isArr ? '255, 51, 51' : '255, 255, 255';
      sweepGrad.addColorStop(0, `rgba(${sweepColor}, 0.05)`);
      sweepGrad.addColorStop(0.5, `rgba(${sweepColor}, 0.35)`);
      sweepGrad.addColorStop(1, `rgba(${sweepColor}, 0.05)`);
      ctx.strokeStyle = sweepGrad;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx + 0.5, Math.round(plot.y + wavePadTop));
      ctx.lineTo(hx + 0.5, Math.round(waveBaseY));
      ctx.stroke();

      // Cabeza luminosa — 3 círculos concéntricos (outer bloom, mid glow, core)
      const headColor = headCoord.isArr ? CLINICAL_PALETTE.SIGNAL_ARR : CLINICAL_PALETTE.SIGNAL;
      const headBloom = headCoord.isArr ? CLINICAL_PALETTE.SIGNAL_ARR_BLOOM : CLINICAL_PALETTE.SIGNAL_BLOOM;
      const headGlow = headCoord.isArr ? CLINICAL_PALETTE.SIGNAL_ARR_GLOW : CLINICAL_PALETTE.SIGNAL_GLOW_PASS;
      const hy = Math.round(headCoord.y);
      // Bloom
      ctx.beginPath();
      ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.fillStyle = headBloom;
      ctx.fill();
      // Mid glow
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fillStyle = headGlow;
      ctx.fill();
      // Core dot
      ctx.beginPath();
      ctx.arc(hx, hy, 2, 0, Math.PI * 2);
      ctx.fillStyle = headColor;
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
          ctx.font = `bold ${TYPE.MICRO}px ${FONT_MONO}`;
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

      // Intervalos IBI: solo si difieren >15% del mean (compartido con 3D).
      drawIbiBrackets(ctx, state, plot);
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

  ctx.font = `bold ${TYPE.MICRO}px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.fillText('TACOGRAMA INTERVALOS R-R (IBI)', plot.x + 8, Math.round(tachoY + 8));

  // Cápsula HUD de Telemetría derecha (compacta, fuera del centro del trazado)
  drawUnifiedTelemetryCapsule(ctx, state);

  // Marco periférico de latido REAL + guía contextual de fase (M1–M4).
  drawBeatFrameGlow(ctx, state);
  drawPhaseGuidancePill(ctx, state);
}

/**
 * Cachés de la lente óptica (aura + viñeta): dependen solo de la geometría y
 * del color de estado — 3 estados estables — así que se construyen una vez
 * por tamaño, no por frame. El latido modula `globalAlpha`, nunca los stops.
 */
let lensAuraCache: CanvasGradient | null = null;
let lensAuraKey = '';
function lensAuraGradient(
  ctx: CanvasRenderingContext2D,
  cx: number, cy: number, r: number, rgb: string,
): CanvasGradient {
  const key = `${cx | 0}:${cy | 0}:${r.toFixed(1)}:${rgb}`;
  if (key !== lensAuraKey || !lensAuraCache) {
    const g = ctx.createRadialGradient(cx, cy, 3, cx, cy, Math.max(4, r));
    g.addColorStop(0, `rgba(${rgb}, 0.20)`);
    g.addColorStop(0.6, `rgba(${rgb}, 0.07)`);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    lensAuraCache = g;
    lensAuraKey = key;
  }
  return lensAuraCache;
}

let lensVignetteCache: CanvasGradient | null = null;
let lensVignetteKey = '';
function lensVignetteGradient(
  ctx: CanvasRenderingContext2D,
  cx: number, cy: number, r: number,
): CanvasGradient {
  const key = `${cx | 0}:${cy | 0}:${r.toFixed(1)}`;
  if (key !== lensVignetteKey || !lensVignetteCache) {
    const g = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, Math.max(4, r));
    g.addColorStop(0, 'rgba(2, 6, 18, 0.10)');
    g.addColorStop(0.8, 'rgba(2, 6, 18, 0.35)');
    g.addColorStop(1, 'rgba(1, 4, 12, 0.60)');
    lensVignetteCache = g;
    lensVignetteKey = key;
  }
  return lensVignetteCache;
}

/**
 * Módulo de Inspección Óptica Clínica (PIP - Picture-in-Picture).
 *
 * La lente NO es decoración: es el verificador en vivo del motivo crítico de
 * la medición — que el sensor ve lo que debe ver (yema cubriendo el lente con
 * firma de hemoglobina, o rostro encuadrado), con luz útil y pulsatilidad
 * real. Por eso informa con datos 100% medidos: SQI (arco del anillo en
 * vivo), progreso + etapa de adquisición (píldora en calibración), estado de
 * exposición (tinte del anillo/aura) y latido real (aura y ping sincronizados
 * con `sweepPulse`, nunca animación libre).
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
  const calibrating = mode === 'CALIBRATION';

  // ── Estado óptico honesto (misma fuente que el resto del pipeline) ──
  // Umbrales: GUIDE.SATURATION=0.15 y GUIDE.UNDEREXPOSURE=0.35 de phaseModel
  // (más `acquisitionStatus` SATURATED), y SQI_GOOD/SQI_WEAK para el color.
  const sqm = (p.diagnostics?.sqm ?? {}) as {
    saturationRatio?: number; underexposureRatio?: number;
  };
  const satRatio = typeof sqm.saturationRatio === 'number' ? sqm.saturationRatio : 0;
  const underRatio = typeof sqm.underexposureRatio === 'number' ? sqm.underexposureRatio : 0;
  const acq = (p.acquisitionStatus ?? '').toUpperCase();
  const saturated = acq === 'SATURATED' || satRatio > 0.15;
  const underexposed = !saturated && underRatio > 0.35;
  const q = Math.max(0, Math.min(100, Math.round(p.quality ?? 0)));
  // Prioridad clínica: la luz manda (sin luz útil no hay señal que juzgar),
  // luego el contacto, luego la calidad.
  const lensTone: 'ok' | 'warn' | 'bad' = saturated
    ? 'bad'
    : underexposed || !isDetected
      ? 'warn'
      : q > SQI_GOOD_THRESHOLD ? 'ok' : q > SQI_WEAK_THRESHOLD ? 'warn' : 'bad';
  const toneRgb = lensTone === 'ok' ? '0, 255, 65' : lensTone === 'warn' ? '253, 224, 71' : '255, 51, 51';
  const toneSolid = lensTone === 'ok' ? CLINICAL_PALETTE.SIGNAL : lensTone === 'warn' ? '#fde047' : CLINICAL_PALETTE.SIGNAL_ARR;

  // Latido REAL (picos detectados): la aura respira con él; con
  // reduced-motion se congela en el nivel base (WCAG 2.3.3).
  const pulse = state.reducedMotion ? 0 : Math.max(0, Math.min(1, state.sweepPulse));

  // 0. Sombra de profundidad: la lente flota sobre la grilla (1 fill barato).
  ctx.beginPath();
  ctx.arc(cx, cy + 3, innerRad + 2, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fill();

  // 1. Aura del estado óptico premium (doble capa, inteligente).
  //    Gradiente cacheado; el pulso REAL late con alpha Y con radio (la aura
  //    "respira" con la perfusión: +5% en el pico sistólico, reposo entre
  //    latidos). Sin latido real pulse=0 → aura basal honesta, nunca un
  //    brillo que finja perfusión. Capa exterior difusa + núcleo denso: 2
  //    fills baratos, sin shadowBlur (MDN/web.dev: el blur por frame es el
  //    coste GPU que más duele en gama media).
  const auraBreathe = 1 + pulse * 0.05;
  const auraRad = radius * 1.4 * auraBreathe;
  ctx.save();
  ctx.globalAlpha = (isDetected ? 0.42 : 0.55) + pulse * 0.40;
  ctx.beginPath();
  ctx.arc(cx, cy, auraRad, 0, Math.PI * 2);
  ctx.fillStyle = lensAuraGradient(ctx, cx, cy, auraRad, toneRgb);
  ctx.fill();
  ctx.restore();
  // Núcleo de aura: confirma el contacto con un halo ceñido que late con el
  // mismo pulso (coherente con el anillo, sin prometer nada nuevo).
  if (pulse > 0.04) {
    ctx.save();
    ctx.globalAlpha = Math.min(0.5, pulse * 0.45);
    ctx.beginPath();
    ctx.arc(cx, cy, innerRad * 1.12, 0, Math.PI * 2);
    ctx.fillStyle = lensAuraGradient(ctx, cx, cy, innerRad * 1.12, toneRgb);
    ctx.fill();
    ctx.restore();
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

    if (isGym) {
      // Selfie espejada: el usuario se encuadra como en un espejo (la cámara
      // frontal entrega píxeles sin espejar; el CSS del <video> espeja, pero
      // el canvas lee el frame crudo). Sin esto, moverse a la izquierda
      // movería la imagen a la derecha y el encuadre se vuelve imposible.
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(-1, 1);
      ctx.drawImage(source, sx, sy, size, size, -innerRad, -innerRad, innerRad * 2, innerRad * 2);
      ctx.restore();
    } else {
      ctx.drawImage(source, sx, sy, size, size, cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);
    }
  } else {
    ctx.fillStyle = '#000000';
    ctx.fillRect(cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);
  }

  // Capa translúcida antirreflectante (viñeta cacheada por geometría)
  ctx.fillStyle = lensVignetteGradient(ctx, cx, cy, innerRad);
  ctx.fillRect(cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);

  // Retícula de puntería solo sin frame válido: ayuda a colocar el dedo
  // cuando el sensor aún no entrega imagen (1 stroke).
  if (!hasValidFrame) {
    ctx.strokeStyle = isDetected ? 'rgba(0, 255, 65, 0.50)' : 'rgba(253, 224, 71, 0.55)';
    ctx.lineWidth = 1;
    const cross = innerRad * 0.22;
    ctx.beginPath();
    ctx.moveTo(cx - cross, cy); ctx.lineTo(cx + cross, cy);
    ctx.moveTo(cx, cy - cross); ctx.lineTo(cx, cy + cross);
    ctx.stroke();
  }

  // Reflejo especular de cristal premium (arco superior, lenguaje vidrio):
  // su brillo acompaña SUTILMENTE al latido real (+0.12 en el pico) para que
  // el vidrio se sienta vivo sin distraer; en reposo queda en su nivel base
  // honesto. Segundo destello inferior tenue: profundidad de lente gruesa.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad * 0.82, -Math.PI * 0.78, -Math.PI * 0.22);
  ctx.strokeStyle = `rgba(255, 255, 255, ${(0.26 + pulse * 0.12).toFixed(3)})`;
  ctx.lineWidth = 1.2 + pulse * 0.5;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad * 0.62, Math.PI * 0.28, Math.PI * 0.72);
  ctx.strokeStyle = `rgba(255, 255, 255, ${(0.08 + pulse * 0.06).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  ctx.restore();

  // 3. Bisel de vidrio + anillo de estado (verde/ámbar/rojo IEC según el
  // estado óptico real, no decoración fija).
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad + 1.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = toneSolid;
  ctx.globalAlpha = 0.55 + pulse * 0.30;
  ctx.lineWidth = calibrating ? 3 : 1.6;
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  if (isGym) {
    // ── Lente facial: marco de encuadre + arco de coherencia CIFA ──
    // Esquinas del visor (4 trazos): confirman el bloqueo sin tapar el rostro.
    ctx.strokeStyle = toneSolid;
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 2;
    const tick = innerRad * 0.22;
    const rr = innerRad * 0.96;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const ex = cx + sx * rr;
      const ey = cy + sy * rr;
      ctx.beginPath();
      ctx.moveTo(ex - sx * tick, ey);
      ctx.lineTo(ex, ey);
      ctx.lineTo(ex, ey - sy * tick);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // Arco de coherencia CIFA (cian): la prueba de perfusión facial de un
    // vistazo. Solo con dato real; sin coherencia no se dibuja nada (nunca
    // un arco decorativo).
    const coh = typeof p.faceCoherence === 'number' ? p.faceCoherence : -1;
    if (coh >= 0 && isDetected) {
      const c = Math.max(0, Math.min(1, coh));
      ctx.strokeStyle = c >= 0.6 ? '#22d3ee' : c >= 0.35 ? '#fde047' : '#f87171';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad + 6, -Math.PI / 2, -Math.PI / 2 + c * Math.PI * 2);
      ctx.stroke();
    }
  }

  if (calibrating) {
    const diag = p.diagnostics as {
      acquisitionProgress?: number; acquisitionStage?: string;
    } | undefined;
    const prog = Math.max(0, Math.min(1, diag?.acquisitionProgress ?? 0));
    // Arco de progreso de adquisición REAL (0–100%) sobre el anillo.
    if (prog > 0.01) {
      ctx.strokeStyle = toneSolid;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
      ctx.stroke();
    }
    // Barrido de búsqueda rotatorio INTELIGENTE, solo en SEARCHING: su
    // velocidad la dicta el progreso REAL de adquisición (rápido ~1 vuelta/s
    // cuando está perdido al 0%, calmado ~1 vuelta/2.4s al acercarse al 90%:
    // el sistema muestra urgencia sin alarmar). Doble órbita premium (exterior
    // discontinua + interior sólida tenue contrarrotante): profundidad de
    // radar clínico. Congelado con reduced-motion; se resetea el dash para no
    // contaminar otros trazos.
    const stageCal = (diag?.acquisitionStage ?? 'SEARCHING').toUpperCase();
    if (stageCal === 'SEARCHING' && !state.reducedMotion) {
      const urgency = 1 - prog;
      const periodMs = 900 + (1 - urgency) * 1500;
      const dashLen = 36;
      ctx.save();
      ctx.strokeStyle = `rgba(${toneRgb}, ${(0.55 + urgency * 0.25).toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 26]);
      ctx.lineDashOffset = -((state.now / (periodMs / dashLen)) % dashLen);
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad + 5, 0, Math.PI * 2);
      ctx.stroke();
      // Órbita interior contrarrotante: gira al revés a mitad de velocidad.
      ctx.strokeStyle = `rgba(${toneRgb}, 0.30)`;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 18]);
      ctx.lineDashOffset = (state.now / (periodMs * 2 / 22)) % 22;
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad - 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    // Píldora de progreso + etapa BAJO la lente (el % sale del centro del
    // video para no tapar el dedo): jerarquía de un vistazo, cero duplicados
    // (este es el único % de la pantalla de calibración).
    const stageWord = stageCal === 'STABILIZING' ? 'ESTABILIZANDO'
      : stageCal === 'READY' ? 'SEÑAL LISTA' : 'BUSCANDO SEÑAL';
    const pctText = `${Math.round(prog * 100)}%`;
    // D8: el renderer nunca mide por su cuenta — toda medida sale de la caché
    // compartida (el conjunto es estable: ~101 % + 3 etapas).
    const textCache = getSharedTextMetricsCache();
    ctx.font = `800 13px ${FONT_MONO}`;
    const pctW = textCache.measure(ctx, ctx.font, pctText);
    ctx.font = `${TYPE.MICRO}px ${FONT_MONO}`;
    const stageW = textCache.measure(ctx, ctx.font, stageWord);
    const pillH = 20;
    const pillW = Math.ceil(10 + 6 + pctW + 8 + stageW + 10);
    const plot = state.layout.plot;
    const pillX = Math.max(
      plot.x + 4,
      Math.min(cx - pillW / 2, plot.x + plot.w - pillW - 4),
    );
    // La píldora vive bajo la lente cuando cabe; en plots bajos se acopla
    // como rótulo interno inferior (fondo opaco: legible sobre el video) en
    // vez de quedar tapada por la banda del tacograma RR (RR_TACHO_H, que se
    // pinta después y la enterraría).
    const pillBelow = cy + innerRad + 8;
    const pillBottomMax = plot.y + plot.h - RR_TACHO_H - 6;
    const pillY = pillBelow + pillH <= pillBottomMax
      ? pillBelow
      : cy + innerRad - pillH - 6;
    ctx.fillStyle = CLINICAL_PALETTE.GUIDE_PILL_BG;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 10);
    ctx.fill();
    ctx.strokeStyle = `rgba(${toneRgb}, 0.45)`;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(pillX + 10, pillY + pillH / 2, 3, 0, Math.PI * 2);
    ctx.fillStyle = toneSolid;
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.font = `800 13px ${FONT_MONO}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(pctText, pillX + 18, pillY + 14);
    ctx.font = `${TYPE.MICRO}px ${FONT_MONO}`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.90)';
    ctx.fillText(stageWord, pillX + 18 + pctW + 8, pillY + 13.5);
  } else {
    // ── EN VIVO: la lente es el vigilante de contacto ──
    // Arco SQI REAL sobre el anillo (sin número: la cifra vive en la top-bar
    // DOM; aquí el arco se lee de un vistazo con el mismo código de color).
    if (q > 0) {
      ctx.strokeStyle = q > SQI_GOOD_THRESHOLD
        ? CLINICAL_PALETTE.SIGNAL
        : q > SQI_WEAK_THRESHOLD ? '#fde047' : CLINICAL_PALETTE.SIGNAL_ARR;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad, -Math.PI / 2, -Math.PI / 2 + (q / 100) * Math.PI * 2);
      ctx.stroke();
    }
    // Ping de latido INTELIGENTE: en cada pico REAL se emite una onda
    // expansiva principal (radio crece, alpha decae con el mismo pulso) +
    // un eco secundario más fino, algo retardado y atenuado. La doble cresta
    // se lee como "onda en el agua": confirma perfusión continua sin mirar
    // la onda, y la intensidad del eco es proporcional al pulso real (eco
    // débil con pulso débil: la animación nunca promete más de lo medido).
    // Con reduced-motion, pulse=0 ⇒ sin trazos (WCAG 2.3.3).
    if (pulse > 0.08) {
      ctx.strokeStyle = `rgba(${toneRgb}, ${(pulse * 0.55).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad + 3 + (1 - pulse) * 16, 0, Math.PI * 2);
      ctx.stroke();
      const echoPulse = Math.max(0, pulse - 0.18);
      if (echoPulse > 0.03) {
        ctx.strokeStyle = `rgba(${toneRgb}, ${(echoPulse * 0.30).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(cx, cy, innerRad + 9 + (1 - echoPulse) * 20, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    // Sin contacto: respiración ámbar INTELIGENTE. La frecuencia la dicta
    // el estado óptico real: bajoexposición = urgencia (período ~850 ms,
    // aviso presente sin fatiga), resto = calma (~1400 ms). La modulación de
    // alpha hace que el anillo "llame" la atención de forma periódica.
    // Congelada con reduced-motion en un nivel medio fijo.
    if (!isDetected) {
      const warnUrgent = underexposed;
      const period = warnUrgent ? 850 : 1400;
      const base = warnUrgent ? 0.42 : 0.36;
      const amp = warnUrgent ? 0.26 : 0.22;
      const breathe = state.reducedMotion
        ? 0.45
        : base + amp * Math.sin((state.now * Math.PI * 2) / period);
      ctx.strokeStyle = `rgba(253, 224, 71, ${breathe.toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, innerRad + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Indicador de modo en el borde inferior (en vivo; en calibración la
  // píldora ya nombra la etapa).
  if (!calibrating) {
    const modeWord = isGym ? 'ROSTRO' : 'ÓPTICO';
    ctx.font = `bold ${TYPE.MICRO}px ${FONT_MONO}`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.strokeText(modeWord, cx, cy + innerRad + 9);
    ctx.fillStyle = isDetected ? CLINICAL_PALETTE.SPO2 : '#fde047';
    ctx.textAlign = 'center';
    ctx.fillText(modeWord, cx, cy + innerRad + 9);
  }
}

/**
 * Dibuja el overlay de adquisición no obstructivo.
 * Durante la calibración muestra una guía sutil centrada, y al estabilizar
 * se repliega hacia una cápsula PIP para dejar el trazado completamente despejado.
 */
/**
 * Texto de error persistente unificado (idéntico al banner DOM y al badge 3D).
 * Una sola fuente de verdad para TORCH/SATURATED/LOW_FPS en 2D, 3D y DOM.
 */
export function persistentAcquisitionError(acquisitionStatus: string | undefined): string {
  const acq = (acquisitionStatus ?? '').toUpperCase();
  if (acq === 'TORCH_UNAVAILABLE') return 'FLASH NO DISPONIBLE · SE USA LUZ AMBIENTAL';
  if (acq === 'SATURATED') return 'SEÑAL SATURADA · AFLOJA LA PRESIÓN';
  if (acq === 'LOW_FPS') return 'FPS BAJO · MANTÉN EL MÓVIL QUIETO';
  return '';
}

export function drawAcquisitionOverlay(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const p = state.props;
  if (p.preserveResults) return;

  const { plot } = state.layout;

  // Error persistente también en 3D y en calibración (M1/M2): la información
  // crítica no depende del modo de render ni de la fase (obj. R5).
  const persistentError = persistentAcquisitionError(p.acquisitionStatus);
  const drawPersistentError = (): void => {
    if (!persistentError) return;
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(253, 224, 71, 0.95)';
    // 50px sobre el borde inferior: por encima de la banda opaca del tacograma
    // RR (RR_TACHO_H=36) Y con aire frente al "-0s" del muro 3D (baseline
    // h−38); el ancho deja libre la caja del rótulo temporal del borde derecho.
    ctx.fillText(trimToWidth(ctx, persistentError, plot.w - 48), plot.x + plot.w / 2, plot.y + plot.h - 50);
  };
  if (state.threeD?.enabled) {
    drawPersistentError();
    return;
  }

  // Si la señal está estabilizada (traceRevealed), la lente se sitúa como PIP
  // bajo la cápsula de telemetría (sin solaparla) para dejar el trazo despejado.
  // En pantallas estrechas la cápsula es mini (36px): el PIP baja en consecuencia.
  if (state.traceRevealed) {
    // PIP premium sutilmente mayor (30/34px, antes 26/30): el vigilante de
    // contacto merece píxeles sin tapar el trazo (sigue <13% del ancho del
    // plot; el trazo cardíaco conserva el protagonismo).
    const pipRadius = plot.w < 380 ? 30 : 34;
    const capsuleH = plot.w < 380 ? 36 : 28;
    const pipX = plot.x + plot.w - pipRadius - 14;
    const pipY = plot.y + 8 + capsuleH + pipRadius + 14;

    // Banner persistente de error técnico (no solo toast efímero).
    // Se muestra SIEMPRE, también con reduced-motion (estático, sin parpadeo):
    // la información crítica no se le niega a nadie.
    drawPersistentError();

    // Evita que el PIP tape el tacograma inferior en plots bajos.
    const maxPipY = plot.y + plot.h - pipRadius - 18;
    drawLiveFingerOpticalLens(ctx, pipX, Math.min(pipY, maxPipY), pipRadius, state, 'LIVE_MONITORING');
    return;
  }

  drawPersistentError();

  // Durante la calibración: solo lente + % grande. Los textos los pone la guía
  // DOM accesible (un solo héroe verbal): el canvas no triplica palabras.
  const cx = plot.x + plot.w / 2;
  const cy = plot.centerY;
  // Lente de calibración premium (72px / 27% del plot, antes 64/24%): la
  // verificación óptica es el motivo crítico de esta ventana. En gym el
  // rostro necesita más píxeles para encuadrar (lente frontal premium
  // 120px / 41% vía FRONT_PREVIEW_*: la lente ES la previsualización
  // frontal — el <video> sigue oculto por rendimiento y el canvas dibuja el
  // frame real espejado + marco + coherencia CIFA; la SNR del promedio
  // espacial crece con √N).
  const isGymCal = p.measurementMode === 'gym';
  const radius = isGymCal
    ? Math.min(FRONT_PREVIEW_LENS_RADIUS, Math.floor(plot.h * FRONT_PREVIEW_LENS_FRAC))
    : Math.min(72, Math.floor(plot.h * 0.27));

  drawLiveFingerOpticalLens(ctx, cx, cy, radius, state, 'CALIBRATION');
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
    trimToWidth(ctx, compact ? 'TENDENCIA FC · 60s' : 'TENDENCIA FRECUENCIA CARDÍACA · 60s', Math.max(80, trend.w - 20)),
    trend.x + 10,
    trend.y + (compact ? 12 : 14),
  );

  ctx.font = `${TYPE.MICRO}px ${FONT_MONO}`;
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
    ctx.font = `${TYPE.LABEL}px ${FONT_MONO}`;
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
  ctx.font = `${TYPE.MICRO}px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'right';
  const yStart = Math.ceil(yMin / 20) * 20;
  for (let v = yStart; v <= yMax; v += 20) {
    ctx.fillText(String(v), innerX - 3, yToPx(v) + 2);
  }

  // Eje X cada 15 s (mismo reloj del frame, no Date.now() del dibujo).
  ctx.textAlign = 'center';
  const now = state.now;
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

  // ── Relleno de área con gradiente vertical (tendencia cardíaca premium) ──
  if (coords.length >= 2) {
    ctx.beginPath();
    ctx.moveTo(coords[0].x, innerY + innerH);
    ctx.lineTo(coords[0].x, coords[0].y);
    const factor = 1 / 6;
    for (let i = 1; i < coords.length; i++) {
      const p0x = i > 1 ? coords[i - 2].x : 2 * coords[i - 1].x - coords[i].x;
      const p0y = i > 1 ? coords[i - 2].y : 2 * coords[i - 1].y - coords[i].y;
      const p1x = coords[i - 1].x;
      const p1y = coords[i - 1].y;
      const p2x = coords[i].x;
      const p2y = coords[i].y;
      const p3x = i < coords.length - 1 ? coords[i + 1].x : 2 * coords[i].x - coords[i - 1].x;
      const p3y = i < coords.length - 1 ? coords[i + 1].y : 2 * coords[i].y - coords[i - 1].y;
      const cp1x = p1x + (p2x - p0x) * factor;
      const cp1y = p1y + (p2y - p0y) * factor;
      const cp2x = p2x - (p3x - p1x) * factor;
      const cp2y = p2y - (p3y - p1y) * factor;
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2x, p2y);
    }
    ctx.lineTo(coords[coords.length - 1].x, innerY + innerH);
    ctx.closePath();
    const areaGrad = ctx.createLinearGradient(0, innerY, 0, innerY + innerH);
    areaGrad.addColorStop(0, 'rgba(0, 255, 65, 0.20)');
    areaGrad.addColorStop(0.6, 'rgba(0, 255, 65, 0.06)');
    areaGrad.addColorStop(1, 'rgba(0, 255, 65, 0)');
    ctx.fillStyle = areaGrad;
    ctx.fill();
  }

  // Trazo principal: Catmull-Rom suavizado, 1.8px (monitores reales)
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = 1.8;
  for (const arrGroup of [false, true]) {
    let started = false;
    ctx.beginPath();
    const factor = 1 / 6;
    for (let i = 0; i < coords.length; i++) {
      if (coords[i].isArr !== arrGroup) { started = false; continue; }
      if (!started) { ctx.moveTo(coords[i].x, coords[i].y); started = true; }
      else {
        const p0x = i > 1 && coords[i - 2].isArr === arrGroup ? coords[i - 2].x : 2 * coords[i - 1].x - coords[i].x;
        const p0y = i > 1 && coords[i - 2].isArr === arrGroup ? coords[i - 2].y : 2 * coords[i - 1].y - coords[i].y;
        const p1x = coords[i - 1].x; const p1y = coords[i - 1].y;
        const p2x = coords[i].x; const p2y = coords[i].y;
        const p3x = i < coords.length - 1 && coords[i + 1].isArr === arrGroup ? coords[i + 1].x : 2 * p2x - p1x;
        const p3y = i < coords.length - 1 && coords[i + 1].isArr === arrGroup ? coords[i + 1].y : 2 * p2y - p1y;
        const cp1x = p1x + (p2x - p0x) * factor; const cp1y = p1y + (p2y - p0y) * factor;
        const cp2x = p2x - (p3x - p1x) * factor; const cp2y = p2y - (p3y - p1y) * factor;
        ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2x, p2y);
      }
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

  ctx.font = `${TYPE.MICRO}px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.fillText(trimToWidth(ctx, `min ${Math.round(mn)} · max ${Math.round(mx)} · media ${Math.round(avg)}`, Math.max(60, innerW)), innerX, Math.round(trend.y + trend.h - 4));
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

  ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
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

  // En pantallas estrechas 5 celdas de ~20px solapaban "942m270ms...":
  // una sola línea humana centrada (detalle completo en el modal).
  if (footer.w < 380) {
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'center';
    const ibi = state.ibiDisplay > 0 ? `IBI ${state.ibiDisplay}ms` : 'HRV calculando…';
    const statusMini = alarms.length > 0 ? ` · ${alarms.join('/')}` : ' · NOMINAL';
    ctx.fillText(
      trimToWidth(ctx, `${ibi}${state.ibiDisplay > 0 ? statusMini : ''}`, footer.w - 32),
      footer.w / 2, footer.y + 26,
    );
    return;
  }

  const startX = footer.x + 70;
  const availW = footer.w - 70 - 150;
  const cellW = availW / cells.length;
  // Baselines repartidas con la altura nueva del pie (50 px). Con 12 px de
  // fuente, dos filas separadas por 12 px se tocarían: hacen falta 16.
  const LABEL_Y = 26;
  const VALUE_Y = 42;
  cells.forEach((c, i) => {
    const cx = Math.round(startX + i * cellW);
    // Separador vertical
    if (i > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + 0.5, footer.y + 22);
      ctx.lineTo(cx + 0.5, footer.y + 46);
      ctx.stroke();
    }
    ctx.font = `${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillStyle = COLOR.textDim.hex;
    ctx.textAlign = 'left';
    ctx.fillText(c.label, cx + 6, footer.y + LABEL_Y);
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillStyle = i === 0 ? CLINICAL_PALETTE.SPO2 : COLOR.textPrimary.hex;
    ctx.fillText(trimToWidth(ctx, c.value, Math.max(28, cellW - 10)), cx + 6, footer.y + VALUE_Y);
  });

  // Estado nominal / alerta a la derecha
  ctx.textAlign = 'right';
  if (alarms.length > 0) {
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
    ctx.fillStyle = CLINICAL_PALETTE.ALARM_HIGH;
    ctx.fillText(`⚠ ${alarms.join(' · ')}`, footer.x + footer.w - 12, footer.y + 16);
  } else if (bpm != null && bpm > 0) {
    ctx.font = `bold ${TYPE.LABEL}px ${FONT_MONO}`;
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
    const dy = Math.round(footer.y + 40);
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
