import { CircularBuffer } from '../../utils/CircularBuffer';
import { isPhysiologicalRR } from '../../utils/physio';
import {
  buildRhythmPanel,
  formatContactState,
  ibiSegmentLabel,
  levelColor,
} from './ppgMonitorClinical';
import { drawWaveRibbon3D } from './ppg3dProjection';

export const FONT_MONO = '"SF Mono", Consolas, "Roboto Mono", "JetBrains Mono", monospace';

export const COLORS = {
  BG_TOP: '#050811',
  BG_BOTTOM: '#010307',
  PANEL_BG: 'rgba(8, 16, 30, 0.92)',
  PANEL_CARD_BG: 'rgba(12, 22, 40, 0.75)',
  PANEL_BORDER: 'rgba(34, 197, 94, 0.40)',
  PANEL_BORDER_CYAN: 'rgba(6, 182, 212, 0.45)',
  PANEL_BORDER_DIM: 'rgba(148, 163, 184, 0.18)',
  GRID_MINOR: 'rgba(255, 255, 255, 0.14)',
  GRID_MAJOR: 'rgba(255, 255, 255, 0.32)',
  GRID_CROSS: 'rgba(103, 232, 249, 0.45)',
  GRID_SEC: 'rgba(103, 232, 249, 0.50)',
  SCANLINE: 'rgba(255, 255, 255, 0.015)',
  BASELINE: 'rgba(34, 197, 94, 0.35)',
  SIGNAL: '#22c55e',
  SIGNAL_BRIGHT: '#4ade80',
  SIGNAL_CORE: '#ffffff',
  SIGNAL_GLOW: 'rgba(34, 197, 94, 0.65)',
  SIGNAL_ARR: '#ef4444',
  SIGNAL_ARR_BRIGHT: '#f87171',
  SIGNAL_ARR_GLOW: 'rgba(239, 68, 68, 0.65)',
  PEAK_NORMAL: '#00f2ff',
  PEAK_ARR: '#ef4444',
  VALLEY: '#64748b',
  TEXT_PRIMARY: '#22c55e',
  TEXT_SECONDARY: '#94a3b8',
  TEXT_DIM: 'rgba(255, 255, 255, 0.65)',
  TEXT_WARN: '#f59e0b',
  TEXT_DANGER: '#ef4444',
  TEXT_INFO: '#67e8f9',
  TEXT_VIOLET: '#a78bfa',
  SPO2: '#06b6d4',
  BP: '#818cf8',
};

/**
 * TABLA DE CONSTANTES CONFIGURABLES PARA LAS ONDAS CARDÍACAS (PPG MONITOR)
 */
export const CARDIAC_WAVE_CONFIG = {
  WINDOW_MS: 3600,
  BUFFER_SIZE: 2500,
  VISUAL_DELAY_MS: 0,
  AMP_ATTACK: 0.15,
  AMP_RELEASE: 0.08,
  BASE_STROKE_WIDTH: 2.2,
  GLOW_STROKE_WIDTH: 3.2,
  CORE_STROKE_WIDTH: 1.2,
  LEADING_STROKE_WIDTH: 2.0,
  SHADOW_BLUR_BASE: 12,
  SHADOW_BLUR_LEADING: 20,
  SYS_PEAK_RADIUS: 3.8,
  DIA_VALLEY_RADIUS: 2.6,
  DIC_NOTCH_RADIUS: 2.4,
  ARR_WARNING_RADIUS: 11.0,
  ARR_WARNING_WIDTH: 1.8,
  HEAD_PULSE_BASE_RADIUS: 6.5,
  HEAD_PULSE_INNER_RADIUS: 3.0,
  WAVE_PAD_TOP: 22,
  WAVE_PAD_BOTTOM: 44,
  SWEEP_PULSE_DECAY: 0.91,
  PEAK_DEBOUNCE_MS: 250,
  DEFAULT_RR_INTERVAL_MS: 800,
  MIN_ARR_DURATION_MS: 400,
  MAX_ARR_DURATION_MS: 1500,
  ARR_RETRO_ALIGN_FACTOR: 0.35,
  ARR_ANTERO_ALIGN_FACTOR: 1.65,
  WAVE_SHARPNESS_EXPONENT: 1.05,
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
 * A diferencia de las curvas cuadráticas de punto medio, esta spline pasa EXACTAMENTE
 * por cada muestra fisiológica medida sin sobreoscilaciones ni recorte de picos.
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

/**
 * Análisis morfológico riguroso de la señal PPG basado en la 1ª derivada (VPG)
 * y 2ª derivada (APG) (Elgendi 2012, Charlton 2022).
 *
 * Cero allocs en régimen: escribe sobre el scratch reutilizable del módulo
 * (`count` evita el `slice` del pool) y devuelve siempre el mismo objeto —
 * consumir sincrónicamente dentro del frame (el único llamador lo hace).
 */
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

  // Derivadas discretas centrales filtradas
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

    // 3. Onda de Marea / Reflexión (Tidal Wave)
    const isTidal = d1 < -0.10 && d2 > 0.18 && cCurr.val > midValue + safeRange * 0.04 && cPrev.val < cPrev2.val;
    if (isTidal) {
      if (tidalWaves.length === 0 || Math.abs(tidalWaves[tidalWaves.length - 1].x - cCurr.x) > 16) {
        if (tidalWaves.length < FIDUCIAL_CAP) {
          tidalWaves.push({ idx: i, x: cCurr.x, y: cCurr.y, val: cCurr.val });
        }
      }
    }

    // 4. Muesca Dícrota (Dicrotic Notch)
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
 * Dibuja un icono de corazón vectorial holográfico reactivo.
 */
function drawHeartGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  pulseScale: number,
  color: string,
  glowColor: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pulseScale, pulseScale);

  if (pulseScale > 1.05) {
    const auraRad = size * 1.4 * (pulseScale - 1);
    ctx.beginPath();
    ctx.arc(0, 0, auraRad, 0, Math.PI * 2);
    ctx.fillStyle = glowColor.replace(')', ', 0.20)').replace('rgb', 'rgba');
    ctx.fill();
  }

  ctx.beginPath();
  const s = size * 0.5;
  ctx.moveTo(0, s * 0.4);
  ctx.bezierCurveTo(0, -s * 0.2, -s, -s * 0.9, -s, -s * 0.2);
  ctx.bezierCurveTo(-s, s * 0.4, 0, s * 0.9, 0, s * 1.3);
  ctx.bezierCurveTo(0, s * 0.9, s, s * 0.4, s, -s * 0.2);
  ctx.bezierCurveTo(s, -s * 0.9, 0, -s * 0.2, 0, s * 0.4);
  ctx.closePath();

  ctx.fillStyle = color;
  ctx.shadowColor = glowColor;
  ctx.shadowBlur = 8 * pulseScale;
  ctx.fill();

  if (pulseScale > 1.15) {
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.35, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 6;
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Dibuja el fondo con viñeta de profundidad CRT/OLED y micro-scanlines sutiles.
 */
export function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  const cx = W / 2;
  const cy = H / 2;
  const rad = Math.max(W, H) * 0.8;
  const bgGrad = ctx.createRadialGradient(cx, cy * 0.7, 40, cx, cy, rad);
  bgGrad.addColorStop(0, '#0a1426');
  bgGrad.addColorStop(0.5, '#040813');
  bgGrad.addColorStop(1, '#010307');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = COLORS.SCANLINE;
  for (let y = 0; y < H; y += 3) {
    ctx.fillRect(0, y, W, 1);
  }

  const topGlow = ctx.createLinearGradient(0, 0, 0, 120);
  topGlow.addColorStop(0, 'rgba(6, 182, 212, 0.04)');
  topGlow.addColorStop(1, 'rgba(6, 182, 212, 0)');
  ctx.fillStyle = topGlow;
  ctx.fillRect(0, 0, W, 120);
}

/**
 * Dibuja el encabezado de telemetría médica en tiempo real.
 */
export function drawHeader(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { header } = state.layout;
  const { isFingerDetected, faceDetected, measurementMode, elapsedTime: elapsed, diagnostics } = state.props;
  const isGym = measurementMode === 'gym';
  const detected = isGym ? (faceDetected ?? isFingerDetected) : isFingerDetected;

  ctx.fillStyle = 'rgba(6, 14, 28, 0.92)';
  ctx.fillRect(header.x, header.y, header.w, header.h);
  
  const borderGrad = ctx.createLinearGradient(0, 0, header.w, 0);
  borderGrad.addColorStop(0, 'rgba(34, 197, 94, 0.2)');
  borderGrad.addColorStop(0.5, 'rgba(6, 182, 212, 0.6)');
  borderGrad.addColorStop(1, 'rgba(34, 197, 94, 0.2)');
  ctx.strokeStyle = borderGrad;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, header.y + header.h);
  ctx.lineTo(header.w, header.y + header.h);
  ctx.stroke();

  // Baliza de sensor óptico
  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  
  const dotX = 20;
  const dotY = header.y + 20;
  ctx.save();
  ctx.beginPath();
  ctx.arc(dotX, dotY, 4, 0, Math.PI * 2);
  ctx.fillStyle = detected ? (isGym ? '#00f2ff' : '#22c55e') : 'rgba(148, 163, 184, 0.4)';
  if (detected) {
    ctx.shadowColor = isGym ? '#00f2ff' : '#22c55e';
    ctx.shadowBlur = 8;
  }
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = detected ? (isGym ? '#38bdf8' : '#4ade80') : COLORS.TEXT_DIM;
  const headerStatusText = detected
    ? (isGym ? 'MODO GYM - POS rPPG ACTIVO' : 'SENSOR ÓPTICO ACTIVO')
    : (isGym ? 'ENFOCAR ROSTRO EN CÁMARA' : 'COLOCAR DEDO EN SENSOR');
  ctx.fillText(headerStatusText, dotX + 12, header.y + 24);

  // Cápsula central
  const d = new Date(state.now);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const t = Math.max(0, Math.floor(elapsed || 0));
  const em = String(Math.floor(t / 60)).padStart(2, '0');
  const es = String(t % 60).padStart(2, '0');

  const diag = diagnostics;
  const hideLowFlicker = diag?.status === 'LOW_SIGNAL_QUALITY' && diag.hasPulsatility === true;
  const placementHint = typeof diag?.placementHint === 'string' ? diag.placementHint : '';
  const stage = diag?.acquisitionStage;
  // Sin flash hay modo tolerante declarado: si ya hay pulsatilidad real, el
  // progreso de estabilización (que incluye sus propios gates de SQI/PI) no
  // se oculta tras el badge de antorcha.
  const torchBlocked = diag?.status === 'TORCH_UNAVAILABLE';
  const torchTolerated = torchBlocked === true && diag?.hasPulsatility === true;
  const hardBlocker =
    diag?.status === 'MOTION_ARTIFACT' ||
    diag?.status === 'SATURATED' ||
    diag?.status === 'UNDEREXPOSED' ||
    diag?.status === 'LOW_FPS' ||
    (torchBlocked === true && !torchTolerated);

  const centerBadgeW = 200;
  const centerBadgeH = 22;
  const centerBadgeX = header.w / 2 - centerBadgeW / 2;
  const centerBadgeY = header.y + 9;

  ctx.fillStyle = 'rgba(15, 28, 50, 0.7)';
  ctx.beginPath();
  ctx.roundRect(centerBadgeX, centerBadgeY, centerBadgeW, centerBadgeH, 11);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.stroke();

  if (detected && stage === 'STABILIZING' && !hardBlocker) {
    const pct = Math.round((diag?.acquisitionProgress ?? 0) * 100);
    ctx.fillStyle = COLORS.TEXT_INFO;
    ctx.textAlign = 'center';
    ctx.font = `bold 10px ${FONT_MONO}`;
    ctx.fillText(`ESTABILIZANDO · ${pct}%`, header.w / 2, header.y + 24);
  } else if (placementHint && detected && stage === 'READY') {
    ctx.fillStyle = COLORS.TEXT_INFO;
    ctx.font = `10px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.fillText(placementHint, header.w / 2, header.y + 24);
  } else if (diag?.status && diag.status !== 'VALID' && diag.status !== 'WARMUP' && !hideLowFlicker) {
    ctx.fillStyle = COLORS.TEXT_DANGER;
    ctx.font = `bold 10px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    // Estados de presencia en lenguaje humano (nunca el enum crudo y nunca
    // "dedo" en frontal: el status ya distingue NO_FACE/NO_FINGER por modo).
    const friendlyStatus =
      diag.status === 'NO_FACE' ? 'SIN ROSTRO' : diag.status === 'NO_FINGER' ? 'SIN DEDO' : diag.status;
    ctx.fillText(`⚠ ${friendlyStatus}`, header.w / 2, header.y + 24);
  } else {
    ctx.font = `10px ${FONT_MONO}`;
    ctx.fillStyle = state.props.isMonitoring ? '#4ade80' : COLORS.TEXT_SECONDARY;
    ctx.textAlign = 'center';
    const centerText = state.props.isMonitoring ? `⏱ SESIÓN ${em}:${es}` : `${hh}:${mm}:${ss} UTC`;
    ctx.fillText(centerText, header.w / 2, header.y + 24);
  }

  // Telemetría derecha
  const fpsEff = diag?.sqm?.fpsEffective ?? 30;
  const jitterMs = diag?.sqm?.timestampJitterMs ?? 0;
  ctx.font = `9px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
  ctx.fillText(`${fpsEff.toFixed(1)} FPS · Δ${jitterMs.toFixed(1)}ms`, header.w - 18, header.y + 24);
}

/**
 * Dibuja la barra de métricas principales con tarjetas segmentadas y visualizadores reactivos.
 */
export function drawMetricsBar(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { metrics } = state.layout;
  const { pressure, perfusionIndex: pi, arrhythmiaStatus: arr, arrhythmiaCount: arrCnt } = state.props;

  ctx.fillStyle = 'rgba(6, 13, 25, 0.88)';
  ctx.fillRect(metrics.x, metrics.y, metrics.w, metrics.h);
  
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, metrics.y + metrics.h);
  ctx.lineTo(metrics.w, metrics.y + metrics.h);
  ctx.stroke();

  const padX = 8;
  const gap = 6;
  const totalCardsW = metrics.w - padX * 2;
  const colW = (totalCardsW - gap * 2) / 3;
  const cardH = metrics.h - 12;
  const cardY = metrics.y + 6;

  const dispBpm = state.displayBpm;
  const dispSpo2 = state.displaySpo2;
  const dispSys = state.displaySys;
  const dispDia = state.displayDia;

  // TARJETA 1: FRECUENCIA CARDÍACA (BPM)
  const card1X = padX;
  const hrColor = dispBpm <= 0 ? COLORS.TEXT_DIM
    : dispBpm < 50 ? COLORS.TEXT_DANGER
    : dispBpm < 60 ? COLORS.TEXT_WARN
    : dispBpm <= 100 ? '#22c55e'
    : dispBpm <= 120 ? COLORS.TEXT_WARN
    : COLORS.TEXT_DANGER;

  ctx.fillStyle = 'rgba(10, 20, 36, 0.75)';
  ctx.beginPath();
  ctx.roundRect(card1X, cardY, colW, cardH, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(34, 197, 94, 0.25)';
  ctx.stroke();

  const hrAccentGrad = ctx.createLinearGradient(card1X, 0, card1X + colW, 0);
  hrAccentGrad.addColorStop(0, hrColor);
  hrAccentGrad.addColorStop(1, 'rgba(34, 197, 94, 0.1)');
  ctx.fillStyle = hrAccentGrad;
  ctx.fillRect(card1X + 4, cardY + 2, colW - 8, 2);

  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
  ctx.textAlign = 'left';
  ctx.fillText('FRECUENCIA CARDÍACA', card1X + 10, cardY + 18);

  const pulseScale = getCardiacPulseScale(state.now, dispBpm);

  if (dispBpm > 0) {
    drawHeartGlyph(
      ctx,
      card1X + colW - 20,
      cardY + 36,
      14,
      pulseScale,
      hrColor,
      hrColor
    );
  }

  ctx.save();
  ctx.font = `bold ${colW < 130 ? '42px' : '52px'} ${FONT_MONO}`;
  ctx.fillStyle = hrColor;
  if (dispBpm > 0) {
    ctx.shadowColor = hrColor;
    ctx.shadowBlur = 8 + (pulseScale - 1.0) * 18;
  }
  ctx.fillText(dispBpm > 0 ? dispBpm.toString() : '--', card1X + 10, cardY + (colW < 130 ? 56 : 64));
  ctx.restore();

  ctx.font = `bold 11px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
  ctx.fillText('BPM', card1X + 10, cardY + cardH - 8);

  let hrLabel = '';
  if (dispBpm > 0) {
    if (dispBpm < 50) hrLabel = 'BRADICARDIA';
    else if (dispBpm < 60) hrLabel = 'BRADICARDIA';
    else if (dispBpm <= 100) hrLabel = 'SINUSAL';
    else if (dispBpm <= 120) hrLabel = 'TAQUICARDIA';
    else hrLabel = 'TAQUI. SEVERA';
  }
  if (hrLabel) {
    ctx.font = `bold 9px ${FONT_MONO}`;
    ctx.fillStyle = hrColor;
    ctx.textAlign = 'right';
    ctx.fillText(hrLabel, card1X + colW - 8, cardY + cardH - 8);
  }

  const s = state.bpmStats;
  if (s.n > 0) {
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.textAlign = 'right';
    ctx.fillText(`${s.min}-${s.max}`, card1X + colW - 32, cardY + 18);
  }

  // TARJETA 2: SATURACIÓN DE OXÍGENO (SpO2)
  const card2X = card1X + colW + gap;
  const spo2Color = dispSpo2 <= 0 ? COLORS.TEXT_DIM
    : dispSpo2 >= 95 ? '#06b6d4'
    : dispSpo2 >= 90 ? COLORS.TEXT_WARN
    : COLORS.TEXT_DANGER;

  ctx.fillStyle = 'rgba(10, 20, 36, 0.75)';
  ctx.beginPath();
  ctx.roundRect(card2X, cardY, colW, cardH, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.25)';
  ctx.stroke();

  const spo2AccentGrad = ctx.createLinearGradient(card2X, 0, card2X + colW, 0);
  spo2AccentGrad.addColorStop(0, spo2Color);
  spo2AccentGrad.addColorStop(1, 'rgba(6, 182, 212, 0.1)');
  ctx.fillStyle = spo2AccentGrad;
  ctx.fillRect(card2X + 4, cardY + 2, colW - 8, 2);

  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
  ctx.textAlign = 'left';
  ctx.fillText('SATURACIÓN O₂ · EXP', card2X + 10, cardY + 18);

  ctx.save();
  ctx.font = `bold ${colW < 130 ? '42px' : '52px'} ${FONT_MONO}`;
  ctx.fillStyle = spo2Color;
  if (dispSpo2 > 0) {
    ctx.shadowColor = '#06b6d4';
    ctx.shadowBlur = 10;
  }
  ctx.fillText(dispSpo2 > 0 ? dispSpo2.toString() : '--', card2X + 10, cardY + (colW < 130 ? 56 : 64));
  ctx.restore();

  ctx.font = `bold 11px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
  const pctX = card2X + 10 + (dispSpo2 > 0 ? (colW < 130 ? 54 : 64) : 40);
  ctx.fillText('%', pctX, cardY + (colW < 130 ? 56 : 64));

  // Etiquetas de RANGO (no diagnósticas): SpO₂ es estimación experimental.
  let spLabel = '';
  if (dispSpo2 > 0) {
    if (dispSpo2 >= 95) spLabel = 'EN RANGO (EXP)';
    else if (dispSpo2 >= 90) spLabel = 'BAJA (EXP)';
    else if (dispSpo2 >= 85) spLabel = 'MUY BAJA (EXP)';
    else spLabel = 'FUERA DE RANGO (EXP)';
  }
  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = spo2Color;
  ctx.textAlign = 'right';
  if (spLabel) ctx.fillText(spLabel, card2X + colW - 8, cardY + cardH - 8);

  if (pi > 0) {
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.textAlign = 'left';
    ctx.fillText(`PI ${(pi * 100).toFixed(2)}%`, card2X + 10, cardY + cardH - 8);
  }

  // TARJETA 3: PRESIÓN ARTERIAL (BP)
  const card3X = card2X + colW + gap;
  const sys = dispSys > 0 ? dispSys : pressure?.systolic || 0;
  const dia = dispDia > 0 ? dispDia : pressure?.diastolic || 0;
  const map = sys > 0 && dia > 0 ? Math.round(dia + (sys - dia) / 3) : 0;
  const pp = sys > 0 && dia > 0 ? sys - dia : 0;

  const bpColor = sys <= 0 ? COLORS.TEXT_DIM
    : sys >= 140 || dia >= 90 ? COLORS.TEXT_DANGER
    : sys >= 130 || dia >= 80 ? COLORS.TEXT_WARN
    : sys < 90 || dia < 60 ? COLORS.TEXT_WARN
    : '#818cf8';

  ctx.fillStyle = 'rgba(10, 20, 36, 0.75)';
  ctx.beginPath();
  ctx.roundRect(card3X, cardY, colW, cardH, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(129, 140, 248, 0.25)';
  ctx.stroke();

  const bpAccentGrad = ctx.createLinearGradient(card3X, 0, card3X + colW, 0);
  bpAccentGrad.addColorStop(0, bpColor);
  bpAccentGrad.addColorStop(1, 'rgba(129, 140, 248, 0.1)');
  ctx.fillStyle = bpAccentGrad;
  ctx.fillRect(card3X + 4, cardY + 2, colW - 8, 2);

  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
  ctx.textAlign = 'left';
  ctx.fillText('PRESIÓN ART. · EXP', card3X + 10, cardY + 18);

  const bpPending =
    state.props.isMonitoring &&
    sys <= 0 &&
    (state.props.bpStatus === 'INSUFFICIENT_WINDOW' ||
      state.props.bpStatus === 'NO_VALID_SIGNAL' ||
      state.props.bpStatus === 'WARMUP');

  ctx.save();
  ctx.font = `bold ${colW < 130 ? '22px' : '26px'} ${FONT_MONO}`;
  ctx.fillStyle = bpColor;
  if (sys > 0) {
    ctx.shadowColor = '#818cf8';
    ctx.shadowBlur = 8;
  }
  ctx.fillText(
    sys > 0 ? `${sys}/${dia}` : bpPending ? '···' : '--/--',
    card3X + 10,
    cardY + (colW < 130 ? 46 : 52),
  );
  ctx.restore();

  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
  ctx.fillText('mmHg', card3X + 10, cardY + cardH - 8);

  if (sys > 0) {
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
    ctx.textAlign = 'right';
    ctx.fillText(`MAP ${map} · PP ${pp}`, card3X + colW - 8, cardY + 18);

    // Etiqueta de RANGO (no diagnóstica): PA es estimación experimental.
    let bpLabel = '';
    if (sys >= 140 || dia >= 90) bpLabel = 'ALTA (EXP)';
    else if (sys >= 130 || dia >= 80) bpLabel = 'LIMÍTROFE (EXP)';
    else if (sys < 90 || dia < 60) bpLabel = 'BAJA (EXP)';
    else bpLabel = 'EN RANGO (EXP)';
    ctx.font = `bold 9px ${FONT_MONO}`;
    ctx.fillStyle = bpColor;
    ctx.fillText(bpLabel, card3X + colW - 8, cardY + cardH - 8);
  }

  // Alerta de ritmo
  const rhythm = buildRhythmPanel(
    arr,
    arrCnt ?? 0,
    state.props.rrIntervals ?? [],
    state.hrv,
  );
  if (rhythm.level === 'danger' || rhythm.level === 'warn') {
    ctx.save();
    ctx.fillStyle =
      rhythm.level === 'danger' ? 'rgba(185, 28, 28, 0.88)' : 'rgba(180, 83, 9, 0.82)';
    ctx.fillRect(metrics.x + 8, metrics.y + 2, metrics.w - 16, 18);

    const stripeW = 16;
    const stripeOffset = (state.now / 40) % stripeW;
    ctx.strokeStyle = rhythm.level === 'danger' ? 'rgba(254, 202, 202, 0.15)' : 'rgba(253, 230, 138, 0.15)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let sx = metrics.x + 8 - stripeW + stripeOffset; sx < metrics.x + metrics.w - 8; sx += stripeW) {
      ctx.moveTo(sx, metrics.y + 20);
      ctx.lineTo(sx + stripeW * 0.8, metrics.y + 2);
    }
    ctx.stroke();

    ctx.font = `bold 10px ${FONT_MONO}`;
    ctx.fillStyle = rhythm.level === 'danger' ? '#fecaca' : '#fde68a';
    ctx.textAlign = 'center';
    ctx.fillText(`⚠ ${rhythm.title}`, metrics.w / 2, metrics.y + 14);
    ctx.restore();
  }
}

/**
 * Dibuja la cuadrícula ECG cyber-clínica de alta precisión en 2D con escáner táctico.
 */
export function drawECGGrid(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  const snap = (v: number) => Math.floor(v) + 0.5;

  const pulseScale = getCardiacPulseScale(state.now, state.displayBpm);
  const breathAlpha = state.traceRevealed ? 0.05 + (pulseScale - 1.0) * 0.25 : 0.04;
  
  const auraGrad = ctx.createRadialGradient(
    plot.x + plot.w / 2,
    plot.centerY,
    20,
    plot.x + plot.w / 2,
    plot.centerY,
    plot.w * 0.55
  );
  auraGrad.addColorStop(0, `rgba(6, 182, 212, ${breathAlpha})`);
  auraGrad.addColorStop(0.6, `rgba(34, 197, 94, ${breathAlpha * 0.5})`);
  auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = auraGrad;
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);

  const pxPerMm = Math.max(5, Math.min(10, plot.h / 25));
  const minor = pxPerMm;
  const major = pxPerMm * 5;

  // Grilla Menor (1mm estándar) con alineación sub-píxel 0.5px
  ctx.strokeStyle = COLORS.GRID_MINOR;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let x = plot.x; x <= plot.x + plot.w; x += minor) {
    const sx = snap(x);
    ctx.moveTo(sx, plot.y);
    ctx.lineTo(sx, plot.y + plot.h);
  }
  for (let y = plot.y; y <= plot.y + plot.h; y += minor) {
    const sy = snap(y);
    ctx.moveTo(plot.x, sy);
    ctx.lineTo(plot.x + plot.w, sy);
  }
  ctx.stroke();

  // Grilla Mayor (5mm estándar)
  ctx.strokeStyle = COLORS.GRID_MAJOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = plot.x; x <= plot.x + plot.w; x += major) {
    const sx = snap(x);
    ctx.moveTo(sx, plot.y);
    ctx.lineTo(sx, plot.y + plot.h);
  }
  for (let y = plot.y; y <= plot.y + plot.h; y += major) {
    const sy = snap(y);
    ctx.moveTo(plot.x, sy);
    ctx.lineTo(plot.x + plot.w, sy);
  }
  ctx.stroke();

  // Cruces en intersecciones mayores (+)
  ctx.strokeStyle = COLORS.GRID_CROSS;
  ctx.lineWidth = 0.8;
  const crossSize = 2.5;
  ctx.beginPath();
  for (let x = plot.x + major; x < plot.x + plot.w; x += major * 2) {
    for (let y = plot.y + major; y < plot.y + plot.h; y += major * 2) {
      const sx = snap(x);
      const sy = snap(y);
      ctx.moveTo(sx - crossSize, sy);
      ctx.lineTo(sx + crossSize, sy);
      ctx.moveTo(sx, sy - crossSize);
      ctx.lineTo(sx, sy + crossSize);
    }
  }
  ctx.stroke();

  // Divisiones de segundo calibradas (25 mm/s estándar)
  const oneSec = 25 * pxPerMm;
  ctx.strokeStyle = COLORS.GRID_SEC;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let x = plot.x + plot.w; x >= plot.x; x -= oneSec) {
    const sx = snap(x);
    ctx.moveTo(sx, plot.y);
    ctx.lineTo(sx, plot.y + plot.h);
  }
  ctx.stroke();

  // Escáner láser táctico con atenuación cosenoidal
  const scanX = plot.x + ((state.now / 32) % plot.w);
  const scanGrad = ctx.createLinearGradient(scanX - 35, 0, scanX + 35, 0);
  scanGrad.addColorStop(0, 'rgba(6, 182, 212, 0)');
  scanGrad.addColorStop(0.5, 'rgba(6, 182, 212, 0.14)');
  scanGrad.addColorStop(1, 'rgba(6, 182, 212, 0)');
  ctx.fillStyle = scanGrad;
  ctx.fillRect(scanX - 35, plot.y, 70, plot.h);

  ctx.save();
  ctx.strokeStyle = 'rgba(0, 242, 255, 0.7)';
  ctx.shadowColor = '#00f2ff';
  ctx.shadowBlur = 6;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(snap(scanX), plot.y);
  ctx.lineTo(snap(scanX), plot.y + plot.h);
  ctx.stroke();

  ctx.fillStyle = '#00f2ff';
  ctx.beginPath();
  ctx.moveTo(scanX, plot.y + 6);
  ctx.lineTo(scanX - 3.5, plot.y + 1);
  ctx.lineTo(scanX + 3.5, plot.y + 1);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(scanX, plot.y + plot.h - 6);
  ctx.lineTo(scanX - 3.5, plot.y + plot.h - 1);
  ctx.lineTo(scanX + 3.5, plot.y + plot.h - 1);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Pulso de calibración médica estándar (10 mm / 1 mV de prueba)
  const calX = plot.x + 4;
  const calW = 10;
  const calH = pxPerMm * 10;
  ctx.save();
  ctx.strokeStyle = 'rgba(0, 242, 255, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(calX, snap(plot.centerY));
  ctx.lineTo(calX + 2, snap(plot.centerY));
  ctx.lineTo(calX + 2, snap(plot.centerY - calH / 2));
  ctx.lineTo(calX + 2 + calW, snap(plot.centerY - calH / 2));
  ctx.lineTo(calX + 2 + calW, snap(plot.centerY));
  ctx.lineTo(calX + calW + 4, snap(plot.centerY));
  ctx.stroke();
  ctx.font = `bold 7px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(0, 242, 255, 0.60)';
  ctx.textAlign = 'left';
  ctx.fillText('10mm/mV', calX, plot.centerY - calH / 2 - 3);
  ctx.restore();

  // Línea Base Cero con aura de estabilización
  ctx.save();
  ctx.strokeStyle = COLORS.BASELINE;
  ctx.shadowColor = '#22c55e';
  ctx.shadowBlur = 6;
  ctx.lineWidth = 1;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(plot.x, snap(plot.centerY));
  ctx.lineTo(plot.x + plot.w, snap(plot.centerY));
  ctx.stroke();
  ctx.restore();

  // Borde y esquinas L-bracket
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1;
  ctx.strokeRect(plot.x, plot.y, plot.w, plot.h);

  const bLen = 14;
  ctx.strokeStyle = '#00f2ff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(plot.x, plot.y + bLen); ctx.lineTo(plot.x, plot.y); ctx.lineTo(plot.x + bLen, plot.y);
  ctx.moveTo(plot.x + plot.w - bLen, plot.y); ctx.lineTo(plot.x + plot.w, plot.y); ctx.lineTo(plot.x + plot.w, plot.y + bLen);
  ctx.moveTo(plot.x, plot.y + plot.h - bLen); ctx.lineTo(plot.x, plot.y + plot.h); ctx.lineTo(plot.x + bLen, plot.y + plot.h);
  ctx.moveTo(plot.x + plot.w - bLen, plot.y + plot.h); ctx.lineTo(plot.x + plot.w, plot.y + plot.h); ctx.lineTo(plot.x + plot.w, plot.y + plot.h - bLen);
  ctx.stroke();

  // Ejes
  const seconds = Math.floor(WINDOW_MS / 1000);
  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  for (let s = 0; s <= seconds; s++) {
    const x = plot.x + plot.w - (s / seconds) * plot.w;
    ctx.fillText(`-${s}s`, x, plot.y + plot.h + 14);
  }

  const stats = state.amplitudeStats;
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const y = plot.y + (i / 4) * plot.h;
    const val = stats.max - (i / 4) * stats.range;
    ctx.fillText(val.toFixed(0), plot.x - 6, y + 4);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(103, 232, 249, 0.85)';
  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillText('25 mm/s · 0.5–12 Hz · HIGH-FIDELITY PPG · BIO-RADAR', plot.x + 8, plot.y - 8);
}

/**
 * Dibuja la cápsula HUD unificada de telemetría en la esquina superior derecha (Zero Overlap).
 */
function drawUnifiedTelemetryCapsule(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  metricsExt?: { maxDvDt?: number; reflectionIndex?: number }
): void {
  const { plot } = state.layout;
  const p = state.props;

  const capsuleW = 144;
  const capsuleH = 80;
  const capsuleX = plot.x + plot.w - capsuleW - 8;
  const capsuleY = plot.y + 8;

  ctx.save();
  // Fondo de tarjeta de cristal
  ctx.fillStyle = 'rgba(6, 14, 28, 0.92)';
  ctx.beginPath();
  ctx.roundRect(capsuleX, capsuleY, capsuleW, capsuleH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 242, 255, 0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Fila 1: Indicador de Grabación / Estado + SQI
  const isRec = p.isMonitoring;
  ctx.beginPath();
  ctx.arc(capsuleX + 12, capsuleY + 14, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = isRec ? '#ef4444' : 'rgba(148, 163, 184, 0.4)';
  if (isRec) {
    ctx.shadowColor = '#ef4444';
    ctx.shadowBlur = 6;
  }
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = isRec ? '#fca5a5' : 'rgba(148, 163, 184, 0.7)';
  ctx.fillText(isRec ? 'REC' : 'STANDBY', capsuleX + 20, capsuleY + 17);

  ctx.textAlign = 'right';
  const sqiVal = Math.round(p.quality);
  ctx.fillStyle = sqiVal >= 70 ? '#4ade80' : sqiVal >= 40 ? '#f59e0b' : '#ef4444';
  ctx.fillText(`SQI ${sqiVal}%`, capsuleX + capsuleW - 10, capsuleY + 17);

  // Fila 2: Índice de Perfusión (PI) + Variabilidad Beat-to-Beat (ΔRR)
  ctx.textAlign = 'left';
  ctx.fillStyle = '#67e8f9';
  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillText(`PI ${(p.perfusionIndex ?? 0).toFixed(3)}`, capsuleX + 10, capsuleY + 31);

  const rrList = p.rrIntervals ?? [];
  let deltaRrStr = '--';
  if (rrList.length >= 2) {
    const d = Math.abs(rrList[rrList.length - 1] - rrList[rrList.length - 2]);
    deltaRrStr = `±${Math.round(d)}ms`;
  }
  ctx.textAlign = 'right';
  ctx.fillStyle = '#93c5fd';
  ctx.fillText(`ΔRR ${deltaRrStr}`, capsuleX + capsuleW - 10, capsuleY + 31);

  // Fila 3: Hemodinámica Avanzada: Velocidad de ascenso sistólico (VPG) + Índice de Reflexión (RI)
  const maxDv = metricsExt?.maxDvDt && metricsExt.maxDvDt > 0 ? metricsExt.maxDvDt.toFixed(1) : '--';
  const riVal = metricsExt?.reflectionIndex && metricsExt.reflectionIndex > 0 ? `${metricsExt.reflectionIndex}%` : '--';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#a78bfa';
  ctx.fillText(`VPG ${maxDv}`, capsuleX + 10, capsuleY + 44);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText(`RI ${riVal}`, capsuleX + capsuleW - 10, capsuleY + 44);

  // Fila 4: Medidor de Apoyo Dactilar (Contacto sobre la lente)
  const diag = p.diagnostics;
  const pressure = diag?.fingerPressure || 'IDEAL';
  let targetPct = 0.5;
  let pColor = COLORS.SIGNAL;
  let pLabel = 'APOYO: IDEAL';
  if (pressure === 'LIGHT') {
    targetPct = 0.2;
    pColor = COLORS.TEXT_WARN;
    pLabel = 'APOYO: SUAVE';
  } else if (pressure === 'HEAVY') {
    targetPct = 0.8;
    pColor = COLORS.TEXT_DANGER;
    pLabel = 'APOYO: FUERTE';
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = pColor;
  ctx.font = `7px ${FONT_MONO}`;
  ctx.fillText(pLabel, capsuleX + 10, capsuleY + 57);

  ctx.textAlign = 'right';
  const contactText = formatContactState(p.contactState);
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(contactText, capsuleX + capsuleW - 10, capsuleY + 57);

  const barW = capsuleW - 20;
  const barH = 4;
  const barX = capsuleX + 10;
  const barY = capsuleY + 63;

  const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
  grad.addColorStop(0, '#f59e0b');
  grad.addColorStop(0.35, '#f59e0b');
  grad.addColorStop(0.48, '#22c55e');
  grad.addColorStop(0.52, '#22c55e');
  grad.addColorStop(0.65, '#ef4444');
  grad.addColorStop(1, '#ef4444');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.roundRect(barX, barY, barW, barH, 2);
  ctx.fill();

  // Cursor diamante indicador
  const curX = barX + barW * targetPct;
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = pColor;
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.moveTo(curX, barY + barH + 1);
  ctx.lineTo(curX - 3, barY + barH + 4.5);
  ctx.lineTo(curX + 3, barY + barH + 4.5);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}


/**
 * Dibuja la señal cardíaca con haz de fósforo multicapa (bloom + láser core),
 * anillos de sonar en cada latido y marcadores fiduciales de instrumentación.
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

  // Antes del revelado (sin convergencia de la señal) la onda es PLANA:
  // dibujar una forma gris "que parece señal" sería un placeholder ficticio.
  const strength = state.traceRevealed
    ? (state.signalStrength < 0 ? 0 : state.signalStrength > 1 ? 1 : state.signalStrength)
    : 0;
  const midValue = (stats.max + stats.min) / 2;

  let coordCount = 0;
  buffer.forEachChronologicalInWindow(state.now, WINDOW_MS + VISUAL_DELAY_MS, (pt) => {
    if (coordCount >= COORD_POOL_CAPACITY) return;
    const age = state.now - pt.time - VISUAL_DELAY_MS;
    if (age < 0 || age > WINDOW_MS) return;
    const x = plot.x + plot.w - (age * plot.w / WINDOW_MS);
    if (x < plot.x || x > plot.x + plot.w) return;
    const honestValue = midValue + (pt.value - midValue) * strength;

    const pct = Math.max(0, Math.min(1, (honestValue - stats.min) / safeRange));
    const transformedPct = Math.pow(pct, CARDIAC_WAVE_CONFIG.WAVE_SHARPNESS_EXPONENT);
    const y = plot.y + wavePadTop + (1 - transformedPct) * waveH;

    const c = RENDER_COORD_POOL[coordCount++];
    c.x = x;
    c.y = y;
    c.isArr = pt.isArrhythmia;
    c.val = pt.value;
    c.time = pt.time;
  });

  if (coordCount < 2) return;

  // Vista sin allocs sobre el pool (longitud útil = coordCount; el resto son
  // restos del frame anterior y nunca se leen: todos los bucles usan
  // coordCount como cota, jamás coords.length).
  const coords: WaveCoord[] = RENDER_COORD_POOL;

  // Análisis morfológico riguroso de la señal visible (scratch reutilizado).
  const fiducials = detectPhysiologicalFiducials(RENDER_COORD_POOL, coordCount, midValue, safeRange);

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  state.sweepPulse *= CARDIAC_WAVE_CONFIG.SWEEP_PULSE_DECAY;

  const headCoord = coords[coordCount - 1];

  if (state.threeD?.enabled) {
    drawWaveRibbon3D(ctx, state, coords, { waveBaseY, waveH, midValue }, coordCount);
  } else {
    // ── MODO 2D: RENDERIZADO DE HAZ DE FÓSFORO P31 Y BLOOM MULTICAPA ──

    // 1. Fondo de Alerta Roja para Segmentos con Arritmia
    let seg = 0;
    while (seg < coordCount) {
      if (!coords[seg].isArr) { seg++; continue; }
      let end = seg;
      while (end < coordCount && coords[end].isArr) end++;
      const x0 = coords[seg].x;
      const x1 = coords[end - 1].x;
      const arrGrad = ctx.createLinearGradient(0, plot.y + wavePadTop, 0, waveBaseY);
      arrGrad.addColorStop(0, 'rgba(239, 68, 68, 0.28)');
      arrGrad.addColorStop(1, 'rgba(127, 29, 29, 0.04)');
      ctx.fillStyle = arrGrad;
      ctx.fillRect(x0, plot.y + wavePadTop, Math.max(3, x1 - x0 + 1), waveH);
      seg = end;
    }

    // 2. Relleno Degradado Bioluminiscente bajo la onda con Catmull-Rom
    const fillSegment = (startIdx: number, endIdx: number, arrhythmia: boolean) => {
      if (!state.traceRevealed) return;
      if (endIdx <= startIdx) return;
      ctx.beginPath();
      ctx.moveTo(coords[startIdx].x, waveBaseY);
      ctx.lineTo(coords[startIdx].x, coords[startIdx].y);
      traceCatmullRomSpline(ctx, coords, startIdx, endIdx);
      ctx.lineTo(coords[endIdx - 1].x, waveBaseY);
      ctx.closePath();
      const fillGrad = ctx.createLinearGradient(0, plot.y + wavePadTop, 0, waveBaseY);
      if (arrhythmia) {
        fillGrad.addColorStop(0, 'rgba(248, 113, 113, 0.26)');
        fillGrad.addColorStop(0.5, 'rgba(239, 68, 68, 0.08)');
        fillGrad.addColorStop(1, 'rgba(127, 29, 29, 0.01)');
      } else {
        fillGrad.addColorStop(0, 'rgba(34, 197, 94, 0.22)');
        fillGrad.addColorStop(0.45, 'rgba(6, 182, 212, 0.10)');
        fillGrad.addColorStop(0.85, 'rgba(34, 197, 94, 0.03)');
        fillGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      }
      ctx.fillStyle = fillGrad;
      ctx.fill();
    };

    let fi = 0;
    while (fi < coordCount - 1) {
      const arrSeg = coords[fi].isArr;
      let fj = fi;
      while (fj < coordCount - 1 && coords[fj].isArr === arrSeg) fj++;
      fillSegment(fi, fj + 1, arrSeg);
      fi = fj;
    }

    // 3. Trazado Multicapa del Haz de Fósforo con Spline Catmull-Rom Centrípeto
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const drawSmoothSegment = (startIdx: number, endIdx: number) => {
      if (endIdx <= startIdx) return;
      ctx.beginPath();
      ctx.moveTo(coords[startIdx].x, coords[startIdx].y);
      traceCatmullRomSpline(ctx, coords, startIdx, endIdx);
    };

    const totalLen = coordCount;
    const recentCut = Math.max(0, totalLen - Math.floor(totalLen * 0.45));
    const leadingCut = Math.max(0, totalLen - Math.floor(totalLen * 0.16));

    // Capa 1: Trazo Base de Fósforo P31 (Estela Persistente Profunda)
    seg = 0;
    while (seg < totalLen - 1) {
      const isArr = coords[seg].isArr;
      let segEnd = seg;
      while (segEnd < totalLen - 1 && coords[segEnd].isArr === isArr) segEnd++;
      drawSmoothSegment(seg, segEnd + 1 > totalLen ? segEnd : segEnd + 1);
      ctx.strokeStyle = state.traceRevealed
        ? (isArr ? 'rgba(239, 68, 68, 0.42)' : 'rgba(34, 197, 94, 0.45)')
        : 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = CARDIAC_WAVE_CONFIG.BASE_STROKE_WIDTH;
      ctx.stroke();
      seg = segEnd;
    }

    if (state.traceRevealed) {
      // Capa 2: Halo de Emisión Difusa P31 (Gaussian Bloom)
      ctx.shadowColor = COLORS.SIGNAL_GLOW;
      ctx.shadowBlur = CARDIAC_WAVE_CONFIG.SHADOW_BLUR_BASE;
      seg = Math.max(recentCut, 0);
      while (seg < totalLen - 1) {
        const isArr = coords[seg].isArr;
        let segEnd = seg;
        while (segEnd < totalLen - 1 && coords[segEnd].isArr === isArr) segEnd++;
        drawSmoothSegment(seg, segEnd + 1 > totalLen ? segEnd : segEnd + 1);
        ctx.strokeStyle = isArr ? 'rgba(239, 68, 68, 0.82)' : 'rgba(74, 222, 128, 0.85)';
        ctx.lineWidth = CARDIAC_WAVE_CONFIG.GLOW_STROKE_WIDTH;
        ctx.stroke();
        seg = segEnd;
      }

      // Capa 3: Cabeza de Haz Láser Ultra-Brillante (Leading Beam Core)
      ctx.shadowBlur = CARDIAC_WAVE_CONFIG.SHADOW_BLUR_LEADING;
      seg = Math.max(leadingCut, 0);
      while (seg < totalLen - 1) {
        const isArr = coords[seg].isArr;
        let segEnd = seg;
        while (segEnd < totalLen - 1 && coords[segEnd].isArr === isArr) segEnd++;
        
        drawSmoothSegment(seg, segEnd + 1 > totalLen ? segEnd : segEnd + 1);
        ctx.strokeStyle = isArr ? '#f87171' : '#86efac';
        ctx.lineWidth = CARDIAC_WAVE_CONFIG.LEADING_STROKE_WIDTH;
        ctx.shadowColor = isArr ? COLORS.SIGNAL_ARR_GLOW : COLORS.SIGNAL_GLOW;
        ctx.stroke();

        // Núcleo Blanco Puro de Rayo Catódico (Luminescence Peak)
        drawSmoothSegment(seg, segEnd + 1 > totalLen ? segEnd : segEnd + 1);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = CARDIAC_WAVE_CONFIG.CORE_STROKE_WIDTH;
        ctx.shadowBlur = 5;
        ctx.shadowColor = '#ffffff';
        ctx.stroke();

        seg = segEnd;
      }
      ctx.shadowBlur = 0;
    } else {
      seg = Math.max(leadingCut, 0);
      if (seg < totalLen - 1) {
        drawSmoothSegment(seg, totalLen);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
        ctx.lineWidth = CARDIAC_WAVE_CONFIG.BASE_STROKE_WIDTH;
        ctx.stroke();
      }
    }

    // 4. Anillos de Sonar Concéntricos en Latido y Cursor Conductor
    if (headCoord) {
      const pulse = Math.max(state.sweepPulse, 0.04);
      
      if (state.traceRevealed && pulse > 0.10) {
        for (let rIdx = 1; rIdx <= 3; rIdx++) {
          const ringRad = 6 + pulse * (16 * rIdx);
          const ringAlpha = Math.max(0, (1 - pulse) * (0.6 / rIdx));
          ctx.beginPath();
          ctx.arc(headCoord.x, headCoord.y, ringRad, 0, Math.PI * 2);
          ctx.strokeStyle = headCoord.isArr ? `rgba(239, 68, 68, ${ringAlpha})` : `rgba(0, 242, 255, ${ringAlpha})`;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
      }

      ctx.beginPath();
      ctx.arc(headCoord.x, headCoord.y, CARDIAC_WAVE_CONFIG.HEAD_PULSE_BASE_RADIUS + pulse * 10, 0, Math.PI * 2);
      ctx.fillStyle = state.traceRevealed
        ? (headCoord.isArr ? 'rgba(248, 113, 113, 0.35)' : 'rgba(0, 242, 255, 0.35)')
        : 'rgba(148, 163, 184, 0.20)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(headCoord.x, headCoord.y, CARDIAC_WAVE_CONFIG.HEAD_PULSE_INNER_RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = headCoord.isArr ? '#ef4444' : '#00f2ff';
      ctx.shadowBlur = 8;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    // 5. Marcadores Fiduciales Analíticos de Grado Instrumentación (VPG/APG)
    if (state.traceRevealed) {
      ctx.font = `bold 8px ${FONT_MONO}`;

      // A) Picos Sistólicos (SYS)
      for (const pk of fiducials.systolicPeaks) {
        ctx.strokeStyle = pk.isArr ? 'rgba(239, 68, 68, 0.40)' : 'rgba(0, 242, 255, 0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(pk.x, pk.y + 6);
        ctx.lineTo(pk.x, plot.centerY);
        ctx.stroke();
        ctx.setLineDash([]);

        const dSize = CARDIAC_WAVE_CONFIG.SYS_PEAK_RADIUS;
        ctx.beginPath();
        ctx.moveTo(pk.x, pk.y - dSize);
        ctx.lineTo(pk.x + dSize, pk.y);
        ctx.lineTo(pk.x, pk.y + dSize);
        ctx.lineTo(pk.x - dSize, pk.y);
        ctx.closePath();
        ctx.fillStyle = pk.isArr ? COLORS.PEAK_ARR : '#ffffff';
        ctx.shadowBlur = 10;
        ctx.shadowColor = pk.isArr ? COLORS.PEAK_ARR : '#00f2ff';
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.fillStyle = pk.isArr ? COLORS.PEAK_ARR : '#00f2ff';
        ctx.textAlign = 'center';
        ctx.fillText(pk.val.toFixed(1), pk.x, pk.y - 12);

        ctx.font = `bold 7px ${FONT_MONO}`;
        ctx.fillStyle = pk.isArr ? '#fecaca' : 'rgba(255, 255, 255, 0.88)';
        ctx.fillText(pk.isArr ? 'ARR' : `SYS · ${pk.riseTimeMs}ms`, pk.x, pk.y - 22);
        ctx.font = `bold 8px ${FONT_MONO}`;

        if (pk.isArr) {
          ctx.beginPath();
          ctx.arc(pk.x, pk.y, CARDIAC_WAVE_CONFIG.ARR_WARNING_RADIUS, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.75)';
          ctx.lineWidth = CARDIAC_WAVE_CONFIG.ARR_WARNING_WIDTH;
          ctx.stroke();
        }
      }

      // B) Valles Diastólicos (DIA)
      for (const tr of fiducials.diastolicTroughs) {
        ctx.beginPath();
        ctx.arc(tr.x, tr.y, CARDIAC_WAVE_CONFIG.DIA_VALLEY_RADIUS, 0, Math.PI * 2);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'center';
        ctx.fillText(tr.val.toFixed(1), tr.x, tr.y + 16);
        ctx.font = `7px ${FONT_MONO}`;
        ctx.fillText('DIA', tr.x, tr.y + 24);
        ctx.font = `bold 8px ${FONT_MONO}`;
      }

      // C) Ondas de Marea / Reflexión (T)
      if (state.props.quality > 60) {
        for (const tw of fiducials.tidalWaves) {
          ctx.beginPath();
          ctx.arc(tw.x, tw.y, CARDIAC_WAVE_CONFIG.DIC_NOTCH_RADIUS, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(52, 211, 153, 0.90)';
          ctx.shadowColor = '#10b981';
          ctx.shadowBlur = 5;
          ctx.fill();
          ctx.shadowBlur = 0;

          ctx.font = `bold 7px ${FONT_MONO}`;
          ctx.fillStyle = '#6ee7b7';
          ctx.textAlign = 'center';
          ctx.fillText('T', tw.x, tw.y - 8);
          ctx.font = `bold 8px ${FONT_MONO}`;
        }
      }

      // D) Muescas Dícrotas (DIC) - Incisura de cierre aórtico
      for (const dn of fiducials.dicroticNotches) {
        ctx.beginPath();
        ctx.arc(dn.x, dn.y, CARDIAC_WAVE_CONFIG.DIC_NOTCH_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(103, 232, 249, 0.85)';
        ctx.shadowColor = '#00f2ff';
        ctx.shadowBlur = 6;
        ctx.fill();
        ctx.shadowBlur = 0;

        if (state.props.quality > 55) {
          ctx.font = `bold 7px ${FONT_MONO}`;
          ctx.fillStyle = 'rgba(103, 232, 249, 0.95)';
          ctx.textAlign = 'center';
          ctx.fillText('DIC', dn.x, dn.y - 8);
          ctx.font = `bold 8px ${FONT_MONO}`;
        }
      }

      // Intervalos IBI entre picos
      const rrForLabels = state.props.rrIntervals ?? [];
      const validRr = rrForLabels.filter((r) => isPhysiologicalRR(r));
      const meanIbi = validRr.length > 0 ? validRr.reduce((a, v) => a + v, 0) / validRr.length : state.ibiDisplay;

      ctx.font = `bold 10px ${FONT_MONO}`;
      ctx.textAlign = 'center';
      const visiblePeaks: { x: number; y: number; time: number }[] = [];
      for (const beat of state.beatHistory) {
        const age = state.now - beat.time - VISUAL_DELAY_MS;
        if (age > WINDOW_MS || age < 0) continue;
        const x = plot.x + plot.w - (age * plot.w / WINDOW_MS);
        if (x < plot.x || x > plot.x + plot.w) continue;
        visiblePeaks.push({ x, y: 0, time: beat.time });
      }

      for (let i = 0; i < visiblePeaks.length - 1; i++) {
        const p1 = visiblePeaks[i];
        const p2 = visiblePeaks[i + 1];
        const ibiMs = Math.abs(p2.time - p1.time);
        if (!isPhysiologicalRR(ibiMs)) continue;
        const label = ibiSegmentLabel(ibiMs, meanIbi);
        const midX = (p1.x + p2.x) / 2;
        const topY = plot.y + 40;
        ctx.strokeStyle = label.level === 'danger' ? 'rgba(248, 113, 113, 0.75)' : label.level === 'warn' ? 'rgba(245, 158, 11, 0.70)' : 'rgba(103, 232, 249, 0.60)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(p1.x, topY + 6);
        ctx.lineTo(p1.x, topY);
        ctx.lineTo(p2.x, topY);
        ctx.lineTo(p2.x, topY + 6);
        ctx.stroke();
        ctx.fillStyle = levelColor(label.level);
        ctx.fillText(label.text, midX, topY - 4);
      }
    }
  } // ── fin MODO 2D ──

  // Tacograma RR
  const tachoY = plot.y + plot.h - RR_TACHO_H + 4;
  ctx.fillStyle = 'rgba(6, 14, 28, 0.90)';
  ctx.fillRect(plot.x + 2, tachoY - 4, plot.w - 4, RR_TACHO_H);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.strokeRect(plot.x + 2, tachoY - 4, plot.w - 4, RR_TACHO_H);

  ctx.font = `bold 8px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.9)';
  ctx.textAlign = 'left';
  ctx.fillText('TACHOGRAMA RR (IBI)', plot.x + 8, tachoY + 8);

  // Panel de Ritmo en la esquina superior izquierda (Ancho controlado para dejar canal central al círculo)
  const rhythm = buildRhythmPanel(p.arrhythmiaStatus, p.arrhythmiaCount ?? 0, p.rrIntervals ?? [], state.hrv);
  const panelH = 56;
  const panelY = plot.y + 8;
  const maxPanelW = Math.max(120, Math.min(180, Math.floor((plot.w / 2) - 52)));

  ctx.fillStyle = 'rgba(6, 14, 28, 0.90)';
  ctx.strokeStyle = rhythm.level === 'danger' ? 'rgba(239, 68, 68, 0.65)' : rhythm.level === 'warn' ? 'rgba(245, 158, 11, 0.55)' : 'rgba(34, 197, 94, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(plot.x + 8, panelY, maxPanelW, panelH, 6);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = levelColor(rhythm.level);
  ctx.fillText(rhythm.title, plot.x + 14, panelY + 16);
  ctx.font = `8.5px ${FONT_MONO}`;
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText(rhythm.detail, plot.x + 14, panelY + 30);
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(rhythm.guidance, plot.x + 14, panelY + 44);

  // Cápsula HUD de Telemetría unificada en la esquina superior derecha (Zero Overlap)
  drawUnifiedTelemetryCapsule(ctx, state, { maxDvDt: fiducials.maxDvDt, reflectionIndex: fiducials.reflectionIndex });

  ctx.restore();
}

/**
 * Dibuja la lente óptica biométrica de cristal zafiro transparente con el video en vivo del dedo.
 * Ubicada en el CENTRO DEL MONITOR CARDÍACO (cy = plot.centerY) POR DETRÁS DE LAS ONDAS.
 * Tratamiento de transparencia sofisticada para una visualización cristalina de la onda y el dedo.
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
  const diag = p.diagnostics;
  const progress = Math.max(0, Math.min(1, diag?.acquisitionProgress ?? 0));
  const innerRad = radius * 0.86;

  // 1. Halo vascular acústico exterior reactivo al pulso cardíaco fisiológico y PI
  const pi = p.perfusionIndex ?? 0;
  const piFactor = Math.min(1.0, pi * 50);
  const pulse = Math.max(state.sweepPulse, 0.04);
  const auraRad = radius * (1.18 + pulse * (0.22 + piFactor * 0.16));
  const aura = ctx.createRadialGradient(cx, cy, 3, cx, cy, auraRad);
  if (isDetected) {
    aura.addColorStop(0, `rgba(6, 182, 212, ${0.16 + pulse * 0.22})`);
    aura.addColorStop(0.55, `rgba(34, 197, 94, ${0.08 + pulse * 0.12})`);
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  } else {
    aura.addColorStop(0, 'rgba(245, 158, 11, 0.15)');
    aura.addColorStop(0.55, 'rgba(245, 158, 11, 0.04)');
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  }
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(cx, cy, auraRad, 0, Math.PI * 2);
  ctx.fill();

  // 2. Transmisión de la cámara en vivo dentro de la lente de zafiro (Clip circular)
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

    // Transparencia sofisticada en el feed para que la onda cardíaca se aprecie con máxima nitidez al pasar por encima
    ctx.globalAlpha = isDetected ? 0.65 : 0.40;
    ctx.drawImage(
      source,
      sx,
      sy,
      size,
      size,
      cx - innerRad,
      cy - innerRad,
      innerRad * 2,
      innerRad * 2
    );
    ctx.globalAlpha = 1.0;
  } else {
    // Fondo de textura óptica espacial oscura mientras se inicializa el hardware
    ctx.fillStyle = '#040c18';
    ctx.fillRect(cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);
  }

  // Capa de cristal zafiro antirreflectante translúcida
  const lensGrad = ctx.createRadialGradient(cx, cy, innerRad * 0.08, cx, cy, innerRad);
  lensGrad.addColorStop(0, 'rgba(4, 12, 24, 0.10)');
  lensGrad.addColorStop(0.60, 'rgba(2, 8, 18, 0.25)');
  lensGrad.addColorStop(0.85, 'rgba(2, 6, 14, 0.45)');
  lensGrad.addColorStop(1, 'rgba(1, 4, 10, 0.68)');
  ctx.fillStyle = lensGrad;
  ctx.fillRect(cx - innerRad, cy - innerRad, innerRad * 2, innerRad * 2);

  // Micro-scanlines de instrumentación de alta resolución
  ctx.fillStyle = 'rgba(255, 255, 255, 0.015)';
  for (let ly = cy - innerRad; ly <= cy + innerRad; ly += 2.5) {
    ctx.fillRect(cx - innerRad, ly, innerRad * 2, 1);
  }

  // Menisco de cristal físico: reflejos especulares curvados superior e inferior
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad * 0.90, -Math.PI * 0.75, -Math.PI * 0.25);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, innerRad * 0.90, Math.PI * 0.35, Math.PI * 0.65);
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.15)';
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // 3 Arcos espectrales periféricos de absorción óptica tisular (660nm Rojo, 525nm Verde, 470nm Azul)
  const specR = innerRad * 0.94;
  ctx.lineWidth = 1.6;
  // Arco Rojo 660nm (Arterial pulsátil) - Sector superior izquierdo
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
  ctx.beginPath();
  ctx.arc(cx, cy, specR, -Math.PI * 0.85, -Math.PI * 0.55);
  ctx.stroke();

  // Arco Verde 525nm (Microvascular capilar superficial) - Sector superior derecho
  ctx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
  ctx.beginPath();
  ctx.arc(cx, cy, specR, -Math.PI * 0.45, -Math.PI * 0.15);
  ctx.stroke();

  // Arco Azul 470nm (Absorción de referencia) - Sector inferior
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.40)';
  ctx.beginPath();
  ctx.arc(cx, cy, specR, Math.PI * 0.25, Math.PI * 0.75);
  ctx.stroke();

  // Retícula micrométrica de precisión médica (+)
  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.40)' : 'rgba(245, 158, 11, 0.45)';
  ctx.lineWidth = 0.8;
  const crossLen = 6;
  const crossGap = 3;
  ctx.beginPath();
  ctx.moveTo(cx - crossLen - crossGap, cy); ctx.lineTo(cx - crossGap, cy);
  ctx.moveTo(cx + crossGap, cy); ctx.lineTo(cx + crossLen + crossGap, cy);
  ctx.moveTo(cx, cy - crossLen - crossGap); ctx.lineTo(cx, cy - crossGap);
  ctx.moveTo(cx, cy + crossGap); ctx.lineTo(cx, cy + crossLen + crossGap);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, 2, 0, Math.PI * 2);
  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.60)' : 'rgba(245, 158, 11, 0.60)';
  ctx.stroke();

  // Escáner láser vertical continuo de barrido quirúrgico
  const scanOffset = Math.sin(state.now * 0.0028) * (innerRad * 0.72);
  const scanY = cy + scanOffset;
  const trailHalfH = 7;

  // Estela Gaussiana luminiscente del láser de barrido óptico
  const laserTrail = ctx.createLinearGradient(0, scanY - trailHalfH, 0, scanY + trailHalfH);
  laserTrail.addColorStop(0, 'rgba(0, 242, 255, 0)');
  laserTrail.addColorStop(0.5, isDetected ? 'rgba(0, 242, 255, 0.22)' : 'rgba(245, 158, 11, 0.16)');
  laserTrail.addColorStop(1, 'rgba(0, 242, 255, 0)');
  ctx.fillStyle = laserTrail;
  ctx.fillRect(cx - innerRad * 0.78, scanY - trailHalfH, innerRad * 1.56, trailHalfH * 2);

  // Haz láser quirúrgico principal con bloom
  ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.85)' : 'rgba(245, 158, 11, 0.75)';
  ctx.shadowColor = isDetected ? '#00f2ff' : '#f59e0b';
  ctx.shadowBlur = 5;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.moveTo(cx - innerRad * 0.78, scanY);
  ctx.lineTo(cx + innerRad * 0.78, scanY);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Marcas axiales de calibración micrométrica sobre el haz láser móvil
  ctx.strokeStyle = isDetected ? 'rgba(255, 255, 255, 0.75)' : 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 0.8;
  const laserTicks = [-0.6, -0.3, 0, 0.3, 0.6];
  for (let k = 0; k < laserTicks.length; k++) {
    const tx = cx + innerRad * laserTicks[k];
    const th = k === 2 ? 3.5 : 2.0;
    ctx.beginPath();
    ctx.moveTo(tx, scanY - th);
    ctx.lineTo(tx, scanY + th);
    ctx.stroke();
  }

  ctx.restore(); // Fin del clip circular

  // 3. Bisel quirúrgico y elementos HUD exteriores
  // Doble anillo concéntrico de titanio / acero quirúrgico
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad + 1, 0, Math.PI * 2);
  ctx.stroke();

  if (mode === 'CALIBRATION') {
    // Anillo exterior de progreso
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    if (isDetected) {
      const progAngle = progress * Math.PI * 2;
      ctx.strokeStyle = '#00f2ff';
      ctx.shadowColor = '#00f2ff';
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + progAngle);
      ctx.stroke();
      ctx.shadowBlur = 0;
    } else {
      const waitPulse = 0.5 + Math.sin(state.now * 0.005) * 0.5;
      ctx.strokeStyle = `rgba(245, 158, 11, ${0.35 + waitPulse * 0.45})`;
      ctx.shadowColor = '#f59e0b';
      ctx.shadowBlur = 5 * waitPulse;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // Micro-marcas giratorias discretas
    ctx.save();
    ctx.translate(cx, cy);
    const rot = (state.now * 0.0010) % (Math.PI * 2);
    ctx.rotate(rot);
    ctx.strokeStyle = isDetected ? 'rgba(103, 232, 249, 0.40)' : 'rgba(245, 158, 11, 0.40)';
    ctx.lineWidth = 0.8;
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 6) {
      const isQuarter = a % (Math.PI / 2) === 0;
      const tickLen = isQuarter ? 5 : 3;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(cos * (innerRad + 2), sin * (innerRad + 2));
      ctx.lineTo(cos * (innerRad + 2 + tickLen), sin * (innerRad + 2 + tickLen));
      ctx.stroke();
    }
    ctx.restore();

    // Badge de porcentaje / estado debajo del círculo
    const pctBadgeW = 50;
    const pctBadgeH = 15;
    const pctBadgeY = cy + radius + 4;
    ctx.fillStyle = 'rgba(6, 14, 28, 0.85)';
    ctx.beginPath();
    ctx.roundRect(cx - pctBadgeW / 2, pctBadgeY, pctBadgeW, pctBadgeH, 6);
    ctx.fill();
    ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.35)' : 'rgba(245, 158, 11, 0.35)';
    ctx.stroke();

    ctx.font = `bold 8.5px ${FONT_MONO}`;
    ctx.fillStyle = isDetected ? '#00f2ff' : '#f59e0b';
    ctx.textAlign = 'center';
    ctx.fillText(isDetected ? `${Math.round(progress * 100)}%` : 'EN ESPERA', cx, pctBadgeY + 11);

    // Mensaje clínico / deportivo inferior
    let msgText = isGym ? 'ENFOCAR ROSTRO EN CÁMARA' : 'COLOCAR DEDO EN CÁMARA';
    let msgColor = '#f59e0b';
    let icon = isGym ? '🏃' : '👆';

    if (isDetected) {
      msgColor = '#67e8f9';
      icon = '⚡';
      if (progress < 0.35) {
        msgText = isGym ? 'RASTREANDO ROSTRO' : 'ACOPLANDO SENSOR';
      } else if (progress < 0.75) {
        msgText = isGym ? 'CALIBRANDO rPPG (POS)' : 'CALIBRANDO BIOMARCADORES';
      } else {
        msgText = isGym ? 'SINCRONIZANDO PULSO' : 'SINCRONIZANDO ONDA';
      }
    }

    const { plot } = state.layout;
    const badgeW = Math.min(200, plot.w - 20);
    const badgeH = 18;
    const badgeY = pctBadgeY + pctBadgeH + 4;
    ctx.fillStyle = 'rgba(10, 20, 36, 0.90)';
    ctx.beginPath();
    ctx.roundRect(cx - badgeW / 2, badgeY, badgeW, badgeH, 8);
    ctx.fill();
    ctx.strokeStyle = isDetected ? 'rgba(0, 242, 255, 0.30)' : 'rgba(245, 158, 11, 0.40)';
    ctx.stroke();

    ctx.font = `bold 8px ${FONT_MONO}`;
    ctx.fillStyle = msgColor;
    ctx.textAlign = 'center';
    ctx.fillText(`${icon} ${msgText}`, cx, badgeY + 12);
  } else {
    // ── MODO LIVE MONITORING (Durante toda la medición continua en el fondo) ──
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, innerRad + 2, 0, Math.PI * 2);
    ctx.strokeStyle = isDetected ? `rgba(0, 242, 255, ${0.35 + pulse * 0.35})` : 'rgba(245, 158, 11, 0.40)';
    ctx.lineWidth = 1.0;
    if (isDetected && pulse > 0.08) {
      ctx.shadowColor = '#00f2ff';
      ctx.shadowBlur = 5 * pulse;
    }
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Dial colimador de 24 divisiones con marcas de azimut cardinal
    ctx.translate(cx, cy);
    const rot = (state.now * 0.0008) % (Math.PI * 2);
    ctx.rotate(rot);
    ctx.strokeStyle = isDetected ? 'rgba(103, 232, 249, 0.35)' : 'rgba(245, 158, 11, 0.35)';
    ctx.lineWidth = 0.8;
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
      const isCardinal = a % (Math.PI / 2) === 0;
      const tickLen = isCardinal ? 5.5 : 3.0;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(cos * (innerRad + 2), sin * (innerRad + 2));
      ctx.lineTo(cos * (innerRad + 2 + tickLen), sin * (innerRad + 2 + tickLen));
      ctx.stroke();
    }
    ctx.restore();

    // Badge inferior dinámico de alta fidelidad clínica
    let statusText = 'POSICIONAR YEMA';
    let statusColor = '#f59e0b';
    let statusRgb = '245, 158, 11';
    if (isDetected) {
      const isSaturated = (diag?.sqm as Record<string, number> | undefined)?.saturationRatio && (diag?.sqm as Record<string, number>).saturationRatio > 0.15;
      if (isSaturated) {
        statusText = 'ISQUEMIA / SOBREPRESIÓN';
        statusColor = '#ef4444';
        statusRgb = '239, 68, 68';
      } else if (p.contactState === 'UNSTABLE_CONTACT' || (p.quality ?? 0) < 30) {
        statusText = 'CONTACTO LIGERO';
        statusColor = '#f59e0b';
        statusRgb = '245, 158, 11';
      } else {
        statusText = `PERFUSIÓN ÓPTIMA · PI ${(pi * 100).toFixed(1)}%`;
        statusColor = '#22c55e';
        statusRgb = '34, 197, 94';
      }
    }

    const liveBadgeW = isDetected ? 124 : 96;
    const liveBadgeH = 14;
    const liveBadgeY = cy + innerRad + 4;
    ctx.fillStyle = 'rgba(6, 14, 28, 0.88)';
    ctx.beginPath();
    ctx.roundRect(cx - liveBadgeW / 2, liveBadgeY, liveBadgeW, liveBadgeH, 6);
    ctx.fill();
    ctx.strokeStyle = `rgba(${statusRgb}, 0.40)`;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx - liveBadgeW / 2 + 7, liveBadgeY + 7, 2.0, 0, Math.PI * 2);
    ctx.fillStyle = statusColor;
    if (isDetected) {
      ctx.shadowColor = statusColor;
      ctx.shadowBlur = 4;
    }
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.font = `bold 7.5px ${FONT_MONO}`;
    ctx.fillStyle = isDetected ? '#ffffff' : '#fde68a';
    ctx.textAlign = 'center';
    ctx.fillText(statusText, cx + 4, liveBadgeY + 10.2);
  }
}

/**
 * Dibuja la animación holográfica de la lente óptica en el FONDO DEL MONITOR CARDÍACO:
 *   - En el centro del monitor (cy = plot.centerY).
 *   - Las ondas cardíacas se dibujan POR ENCIMA en primer plano.
 *   - El círculo del dedo se aprecia translúcido y nítido POR DETRÁS.
 */
export function drawAcquisitionOverlay(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const p = state.props;
  if (p.preserveResults) return;
  if (state.threeD?.enabled) return; // En modo 3D se renderiza directamente acostada en el piso dentro de drawGrid3D

  const { plot } = state.layout;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  // UBICACIÓN CENTRAL FIJA EN EL MONITOR: cy = plot.centerY
  const cx = plot.x + plot.w / 2;
  const cy = plot.centerY;
  // Ventana previsualizadora: radio sutilmente mayor (+20%) para apreciar el
  // feed sin tapar la onda (la onda se dibuja después, por encima de la lente).
  const radius = Math.min(72, Math.max(48, Math.floor(plot.h * 0.24)));

  drawLiveFingerOpticalLens(
    ctx,
    cx,
    cy,
    radius,
    state,
    !state.traceRevealed ? 'CALIBRATION' : 'LIVE_MONITORING'
  );

  ctx.restore();
}

/**
 * Dibuja la tira de tendencia histórica de 60s.
 */
export function drawTrendStrip(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { trend } = state.layout;
  if (trend.w < 80 || trend.h < 36) return;

  const compact = trend.h < 92;

  ctx.fillStyle = 'rgba(6, 14, 28, 0.90)';
  ctx.beginPath();
  ctx.roundRect(trend.x, trend.y, trend.w, trend.h, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(34, 197, 94, 0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const data = state.bpmTrend;
  const hrv = state.hrv;
  const arrCnt = state.props.arrhythmiaCount ?? 0;

  ctx.font = `bold ${compact ? 9 : 10}px ${FONT_MONO}`;
  ctx.fillStyle = '#4ade80';
  ctx.textAlign = 'left';
  ctx.fillText(
    compact ? 'TENDENCIA BPM · 60s' : 'TENDENCIA FRECUENCIA CARDÍACA · 60 s',
    trend.x + 10,
    trend.y + (compact ? 12 : 14),
  );

  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_DIM;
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
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.textAlign = 'center';
    ctx.fillText('Acumulando datos biométricos…', trend.x + trend.w / 2, trend.y + trend.h / 2 + 4);
    return;
  }

  const padTop = compact ? 24 : 32;
  const padBot = compact ? 10 : 16;
  const padL = compact ? 32 : 36;
  const padR = 8;
  const innerX = trend.x + padL;
  const innerY = trend.y + padTop;
  const innerW = trend.w - padL - padR;
  const innerH = trend.h - padTop - padBot;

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

  const yToPx = (v: number) => innerY + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

  const drawBand = (lo: number, hi: number, color: string) => {
    const y1 = Math.max(innerY, yToPx(hi));
    const y2 = Math.min(innerY + innerH, yToPx(lo));
    if (y2 > y1) {
      ctx.fillStyle = color;
      ctx.fillRect(innerX, y1, innerW, y2 - y1);
    }
  };
  drawBand(60, 100, 'rgba(34, 197, 94, 0.10)');
  drawBand(yMin, 60, 'rgba(245, 158, 11, 0.06)');
  drawBand(100, yMax, 'rgba(239, 68, 68, 0.06)');

  const refLines = [
    { v: 60, label: '60', color: 'rgba(245, 158, 11, 0.65)' },
    { v: 100, label: '100', color: 'rgba(239, 68, 68, 0.55)' },
  ];
  for (const ref of refLines) {
    if (ref.v < yMin || ref.v > yMax) continue;
    const y = yToPx(ref.v);
    ctx.strokeStyle = ref.color;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(innerX, y);
    ctx.lineTo(innerX + innerW, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = ref.color;
    ctx.textAlign = 'left';
    ctx.fillText(ref.label, innerX + 4, y - 3);
  }

  const tickStep = span > 50 ? 10 : 5;
  ctx.font = `9px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_DIM;
  ctx.textAlign = 'right';
  for (let v = yMin; v <= yMax; v += tickStep) {
    const y = yToPx(v);
    ctx.fillText(`${v}`, innerX - 5, y + 3);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(innerX, y);
    ctx.lineTo(innerX + innerW, y);
    ctx.stroke();
  }

  const now = Date.now();
  const tStart = now - TREND_WINDOW_MS;
  const xToPx = (t: number) => innerX + ((t - tStart) / TREND_WINDOW_MS) * innerW;

  for (let s = 0; s <= 60; s += 15) {
    const t = now - s * 1000;
    const x = xToPx(t);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.beginPath();
    ctx.moveTo(x, innerY);
    ctx.lineTo(x, innerY + innerH);
    ctx.stroke();
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.textAlign = 'center';
    ctx.fillText(s === 0 ? 'ahora' : `−${s}s`, x, innerY + innerH + (compact ? 9 : 12));
  }

  const coords: { x: number; y: number; isArr: boolean }[] = data.map((point) => ({
    x: xToPx(point.t),
    y: yToPx(point.bpm),
    isArr: point.isArr,
  }));

  ctx.beginPath();
  ctx.moveTo(coords[0].x, innerY + innerH);
  for (const c of coords) ctx.lineTo(c.x, c.y);
  ctx.lineTo(coords[coords.length - 1].x, innerY + innerH);
  ctx.closePath();
  const areaGrad = ctx.createLinearGradient(0, innerY, 0, innerY + innerH);
  areaGrad.addColorStop(0, 'rgba(34, 197, 94, 0.28)');
  areaGrad.addColorStop(1, 'rgba(34, 197, 94, 0.02)');
  ctx.fillStyle = areaGrad;
  ctx.fill();

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  let seg = 0;
  while (seg < coords.length - 1) {
    const isArr = coords[seg].isArr;
    let end = seg;
    while (end < coords.length - 1 && coords[end + 1].isArr === isArr) end++;
    ctx.beginPath();
    ctx.moveTo(coords[seg].x, coords[seg].y);
    traceCatmullRomSpline(ctx, coords, seg, end + 1);
    ctx.strokeStyle = isArr ? COLORS.SIGNAL_ARR : '#22c55e';
    ctx.lineWidth = isArr ? 2.4 : 2;
    ctx.shadowColor = isArr ? COLORS.SIGNAL_ARR_GLOW : '#22c55e';
    ctx.shadowBlur = isArr ? 8 : 6;
    ctx.stroke();
    seg = end + 1;
  }
  ctx.shadowBlur = 0;

  const lastPoint = coords[coords.length - 1];
  if (lastPoint) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(lastPoint.x, lastPoint.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = lastPoint.isArr ? COLORS.SIGNAL_ARR : '#00f2ff';
    ctx.shadowColor = lastPoint.isArr ? COLORS.SIGNAL_ARR : '#00f2ff';
    ctx.shadowBlur = 8;
    ctx.fill();
    ctx.restore();
  }

  const avgY = yToPx(avg);
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.6)';
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(innerX, avgY);
  ctx.lineTo(innerX + innerW, avgY);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_INFO;
  ctx.textAlign = 'right';
  ctx.fillText(`media ${Math.round(avg)}`, innerX + innerW - 4, avgY - 4);

  ctx.font = `9px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_DIM;
  ctx.textAlign = 'left';
  ctx.fillText(
    `min ${Math.round(mn)} · max ${Math.round(mx)}`,
    innerX,
    trend.y + trend.h - 4,
  );
  if (!compact) {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(251, 113, 133, 0.85)';
    ctx.fillText('● arrítmico', innerX + innerW, trend.y + trend.h - 4);
  }
}

/**
 * Dibuja el pie de página con métricas avanzadas de HRV y alarmas.
 */
export function drawFooter(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { footer } = state.layout;
  const { bpm, perfusionIndex: pi } = state.props;

  ctx.fillStyle = 'rgba(6, 14, 28, 0.95)';
  ctx.fillRect(footer.x, footer.y, footer.w, footer.h);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.beginPath();
  ctx.moveTo(0, footer.y);
  ctx.lineTo(footer.w, footer.y);
  ctx.stroke();

  const hrv = state.hrv;
  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(103, 232, 249, 0.9)';
  ctx.textAlign = 'left';
  ctx.fillText('HRV', footer.x + 12, footer.y + 14);

  const cells = [
    { label: 'IBI', value: state.ibiDisplay > 0 ? `${state.ibiDisplay}ms` : '--', color: COLORS.TEXT_INFO },
    { label: 'SDNN', value: hrv.sdnn > 0 ? `${hrv.sdnn}ms` : '--', color: '#cbd5e1' },
    { label: 'RMSSD', value: hrv.rmssd > 0 ? `${hrv.rmssd}ms` : '--', color: '#cbd5e1' },
    { label: 'pNN50', value: hrv.pnn50 > 0 ? `${hrv.pnn50}%` : '--', color: '#cbd5e1' },
    { label: 'CV', value: hrv.cv > 0 ? hrv.cv.toFixed(2) : '--', color: '#cbd5e1' },
  ];

  const hrvSectionWidth = footer.w * 0.55;
  const cellW = hrvSectionWidth / cells.length;
  cells.forEach((c, i) => {
    const cx = footer.x + 12 + i * cellW;
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
    ctx.textAlign = 'left';
    ctx.fillText(c.label, cx, footer.y + 24);
    ctx.font = `bold 11px ${FONT_MONO}`;
    ctx.fillStyle = c.color;
    ctx.fillText(c.value, cx, footer.y + 38);
  });

  const alarms: string[] = [];
  if (bpm != null && bpm > 0 && (bpm < 50 || bpm > 120)) alarms.push('HR');
  // Sin avisos desde estimaciones experimentales: SpO₂/PA (MAP) nunca generan
  // alarma; solo el pulso medido y la calidad de señal (PI) avisan de rango.
  if (pi > 0 && pi < 0.005) alarms.push('PI');

  ctx.textAlign = 'right';
  if (alarms.length > 0) {
    ctx.font = `bold 10px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DANGER;
    ctx.fillText(`⚠ AVISO: ${alarms.join(' · ')}`, footer.x + footer.w - 12, footer.y + 16);
  } else if (bpm != null && bpm > 0) {
    ctx.font = `bold 10px ${FONT_MONO}`;
    ctx.fillStyle = '#4ade80';
    ctx.fillText('● NOMINAL', footer.x + footer.w - 12, footer.y + 16);
  }

  const beats = state.beatHistory;
  if (beats.length > 0) {
    const showN = Math.min(beats.length, 18);
    const dotSize = 3;
    const gap = 3;
    const totalW = showN * (dotSize * 2 + gap) - gap;
    const startX = footer.x + footer.w - 12 - totalW;
    const dy = footer.y + 36;
    for (let i = 0; i < showN; i++) {
      const beat = beats[beats.length - showN + i];
      const cx = startX + i * (dotSize * 2 + gap) + dotSize;
      ctx.beginPath();
      ctx.arc(cx, dy, dotSize, 0, Math.PI * 2);
      ctx.fillStyle = beat.isArrhythmia ? COLORS.SIGNAL_ARR : '#22c55e';
      ctx.fill();
    }
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
    ctx.textAlign = 'right';
    const arrCount = beats.filter(b => b.isArrhythmia).length;
    ctx.fillText(`Últimos ${showN} · N:${beats.length - arrCount} A:${arrCount}`, footer.x + footer.w - 12, dy + 14);
  }
}
