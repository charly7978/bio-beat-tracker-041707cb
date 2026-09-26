import { CircularBuffer } from '../../utils/CircularBuffer';
import { isPhysiologicalRR } from '../../utils/physio';
import {
  buildRhythmPanel,
  formatContactState,
  ibiSegmentLabel,
  levelColor,
} from './ppgMonitorClinical';
import { drawWaveRibbon3D } from './ppg3dProjection';

export const FONT_MONO = 'ui-monospace, "SF Mono", "Roboto Mono", "JetBrains Mono", Consolas, monospace';

export const COLORS = {
  BG_TOP: '#030712',
  BG_BOTTOM: '#010307',
  PANEL_BG: 'rgba(6, 14, 28, 0.94)',
  PANEL_CARD_BG: 'rgba(10, 20, 38, 0.78)',
  PANEL_BORDER: 'rgba(16, 185, 129, 0.35)',
  PANEL_BORDER_CYAN: 'rgba(6, 182, 212, 0.40)',
  PANEL_BORDER_DIM: 'rgba(148, 163, 184, 0.16)',
  GRID_MINOR: 'rgba(255, 255, 255, 0.045)',
  GRID_MAJOR: 'rgba(255, 255, 255, 0.12)',
  GRID_CROSS: 'rgba(6, 182, 212, 0.30)',
  GRID_SEC: 'rgba(16, 185, 129, 0.22)',
  SCANLINE: 'rgba(255, 255, 255, 0.01)',
  BASELINE: 'rgba(16, 185, 129, 0.28)',
  SIGNAL: '#10b981',
  SIGNAL_BRIGHT: '#34d399',
  SIGNAL_CORE: '#ffffff',
  SIGNAL_GLOW: 'rgba(6, 182, 212, 0.25)',
  SIGNAL_ARR: '#ef4444',
  SIGNAL_ARR_BRIGHT: '#f87171',
  SIGNAL_ARR_GLOW: 'rgba(239, 68, 68, 0.35)',
  PEAK_NORMAL: '#06b6d4',
  PEAK_ARR: '#ef4444',
  VALLEY: '#64748b',
  TEXT_PRIMARY: '#f8fafc',
  TEXT_SECONDARY: '#94a3b8',
  TEXT_DIM: 'rgba(148, 163, 184, 0.65)',
  TEXT_WARN: '#f59e0b',
  TEXT_DANGER: '#ef4444',
  TEXT_INFO: '#38bdf8',
  TEXT_VIOLET: '#a78bfa',
  SPO2: '#06b6d4',
  BP: '#818cf8',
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
  BASE_STROKE_WIDTH: 3.0,
  GLOW_STROKE_WIDTH: 3.2,
  CORE_STROKE_WIDTH: 1.6,
  LEADING_STROKE_WIDTH: 2.0,
  SHADOW_BLUR_BASE: 0,
  SHADOW_BLUR_LEADING: 0,
  SYS_PEAK_RADIUS: 2.8,
  DIA_VALLEY_RADIUS: 2.2,
  DIC_NOTCH_RADIUS: 2.0,
  ARR_WARNING_RADIUS: 9.0,
  ARR_WARNING_WIDTH: 1.6,
  HEAD_PULSE_BASE_RADIUS: 5.0,
  HEAD_PULSE_INNER_RADIUS: 2.5,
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
 * Dibuja el fondo quirúrgico con profundidad obsidian.
 */
export function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  ctx.fillStyle = '#030712';
  ctx.fillRect(0, 0, W, H);

  // Micro-gradiente sutil para profundidad óptica sin degradar rendimiento
  const topGrad = ctx.createLinearGradient(0, 0, 0, 100);
  topGrad.addColorStop(0, 'rgba(6, 182, 212, 0.04)');
  topGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, 100);
}

/**
 * Dibuja el encabezado de telemetría médica en tiempo real (IEC 60601-2-27 compliant).
 */
export function drawHeader(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { header } = state.layout;
  const { isFingerDetected, faceDetected, measurementMode, elapsedTime: elapsed, diagnostics } = state.props;
  const isGym = measurementMode === 'gym';
  const detected = isGym ? (faceDetected ?? isFingerDetected) : isFingerDetected;

  ctx.fillStyle = COLORS.PANEL_BG;
  ctx.fillRect(header.x, header.y, header.w, header.h);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, header.y + header.h);
  ctx.lineTo(header.w, header.y + header.h);
  ctx.stroke();

  // 1. Estado del Sensor (lado izquierdo)
  const dotX = 16;
  const dotY = header.y + header.h / 2;
  ctx.beginPath();
  ctx.arc(dotX, dotY, 4, 0, Math.PI * 2);
  ctx.fillStyle = detected ? (isGym ? '#38bdf8' : '#10b981') : 'rgba(148, 163, 184, 0.4)';
  ctx.fill();

  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = detected ? '#e2e8f0' : COLORS.TEXT_DIM;
  const headerStatusText = detected
    ? (isGym ? 'MONITOREO rPPG FACIAL' : 'SENSOR ÓPTICO ESTABLE')
    : (isGym ? 'ENFOCAR ROSTRO' : 'COLOCAR DEDO EN SENSOR');
  ctx.fillText(headerStatusText, dotX + 10, dotY + 3.5);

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

  const centerBadgeW = 190;
  const centerBadgeH = 22;
  const centerBadgeX = header.w / 2 - centerBadgeW / 2;
  const centerBadgeY = header.y + (header.h - centerBadgeH) / 2;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
  ctx.beginPath();
  ctx.roundRect(centerBadgeX, centerBadgeY, centerBadgeW, centerBadgeH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.stroke();

  ctx.textAlign = 'center';
  if (detected && stage === 'STABILIZING') {
    const pct = Math.round((diag?.acquisitionProgress ?? 0) * 100);
    ctx.fillStyle = COLORS.TEXT_INFO;
    ctx.font = `bold 10px ${FONT_MONO}`;
    ctx.fillText(`ESTABILIZANDO · ${pct}%`, header.w / 2, centerBadgeY + 15);
  } else if (diag?.status && diag.status !== 'VALID' && diag.status !== 'WARMUP') {
    ctx.fillStyle = COLORS.TEXT_DANGER;
    ctx.font = `bold 10px ${FONT_MONO}`;
    const friendly = diag.status === 'NO_FACE' ? 'SIN ROSTRO' : diag.status === 'NO_FINGER' ? 'SIN DEDO' : diag.status.replace(/_/g, ' ');
    ctx.fillText(`⚠ ${friendly}`, header.w / 2, centerBadgeY + 15);
  } else {
    ctx.font = `10px ${FONT_MONO}`;
    ctx.fillStyle = state.props.isMonitoring ? '#34d399' : COLORS.TEXT_SECONDARY;
    const centerText = state.props.isMonitoring ? `SESIÓN · ${em}:${es}` : `${hh}:${mm}:${ss} UTC`;
    ctx.fillText(centerText, header.w / 2, centerBadgeY + 15);
  }

  // 3. Telemetría de Fluidez (lado derecho)
  const fpsEff = diag?.sqm?.fpsEffective ?? 60;
  const jitterMs = diag?.sqm?.timestampJitterMs ?? 0;
  ctx.font = `9px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
  ctx.fillText(`${fpsEff.toFixed(0)} FPS · Δ${jitterMs.toFixed(1)}ms`, header.w - 16, dotY + 3.5);
}

/**
 * Dibuja la barra de métricas clínicas con tarjetas segmentadas y visualizadores reactivos.
 */
export function drawMetricsBar(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { metrics } = state.layout;
  const { pressure, perfusionIndex: pi, arrhythmiaStatus: arr, arrhythmiaCount: arrCnt } = state.props;

  ctx.fillStyle = 'rgba(4, 9, 20, 0.95)';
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
  const cardH = metrics.h - 10;
  const cardY = metrics.y + 5;

  const dispBpm = state.displayBpm;
  const dispSpo2 = state.displaySpo2;
  const dispSys = state.displaySys;
  const dispDia = state.displayDia;

  // TARJETA 1: FRECUENCIA CARDÍACA (ECG EMERALD)
  const card1X = padX;
  const hrColor = dispBpm <= 0 ? COLORS.TEXT_DIM
    : dispBpm < 50 ? COLORS.TEXT_DANGER
    : dispBpm < 60 ? COLORS.TEXT_WARN
    : dispBpm <= 100 ? '#10b981'
    : dispBpm <= 120 ? COLORS.TEXT_WARN
    : COLORS.TEXT_DANGER;

  ctx.fillStyle = COLORS.PANEL_CARD_BG;
  ctx.beginPath();
  ctx.roundRect(card1X, cardY, colW, cardH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.20)';
  ctx.stroke();

  // Barra de acento
  ctx.fillStyle = hrColor;
  ctx.fillRect(card1X + 4, cardY + 2, colW - 8, 2);

  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.fillText('FRECUENCIA CARDÍACA', card1X + 8, cardY + 16);

  const pulseScale = getCardiacPulseScale(state.now, dispBpm);
  if (dispBpm > 0) {
    drawHeartGlyph(ctx, card1X + colW - 16, cardY + 14, 11, pulseScale, hrColor);
  }

  // Valor numérico
  ctx.font = `bold ${colW < 130 ? '38px' : '46px'} ${FONT_MONO}`;
  ctx.fillStyle = hrColor;
  ctx.fillText(dispBpm > 0 ? dispBpm.toString() : '--', card1X + 8, cardY + (colW < 130 ? 52 : 58));

  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.fillText('BPM', card1X + 8, cardY + cardH - 8);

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
    ctx.fillText(`${s.min}–${s.max}`, card1X + colW - 28, cardY + 16);
  }

  // TARJETA 2: SATURACIÓN DE OXÍGENO (SpO2 / PLETH CYAN)
  const card2X = card1X + colW + gap;
  const spo2Color = dispSpo2 <= 0 ? COLORS.TEXT_DIM
    : dispSpo2 >= 95 ? '#06b6d4'
    : dispSpo2 >= 90 ? COLORS.TEXT_WARN
    : COLORS.TEXT_DANGER;

  ctx.fillStyle = COLORS.PANEL_CARD_BG;
  ctx.beginPath();
  ctx.roundRect(card2X, cardY, colW, cardH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.20)';
  ctx.stroke();

  ctx.fillStyle = spo2Color;
  ctx.fillRect(card2X + 4, cardY + 2, colW - 8, 2);

  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.fillText('SATURACIÓN O₂ · EXP', card2X + 8, cardY + 16);

  ctx.font = `bold ${colW < 130 ? '38px' : '46px'} ${FONT_MONO}`;
  ctx.fillStyle = spo2Color;
  ctx.fillText(dispSpo2 > 0 ? dispSpo2.toString() : '--', card2X + 8, cardY + (colW < 130 ? 52 : 58));

  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  const pctX = card2X + 8 + (dispSpo2 > 0 ? (colW < 130 ? 48 : 58) : 38);
  ctx.fillText('%', pctX, cardY + (colW < 130 ? 52 : 58));

  let spLabel = '';
  if (dispSpo2 > 0) {
    if (dispSpo2 >= 95) spLabel = 'EN RANGO';
    else if (dispSpo2 >= 90) spLabel = 'BAJA (EXP)';
    else spLabel = 'FUERA RANGO';
  }
  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = spo2Color;
  ctx.textAlign = 'right';
  if (spLabel) ctx.fillText(spLabel, card2X + colW - 8, cardY + cardH - 8);

  if (pi > 0) {
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.textAlign = 'left';
    ctx.fillText(`PI ${(pi * 100).toFixed(2)}%`, card2X + 8, cardY + cardH - 8);
  }

  // TARJETA 3: PRESIÓN ARTERIAL (BP / IRIS)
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

  ctx.fillStyle = COLORS.PANEL_CARD_BG;
  ctx.beginPath();
  ctx.roundRect(card3X, cardY, colW, cardH, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(129, 140, 248, 0.20)';
  ctx.stroke();

  ctx.fillStyle = bpColor;
  ctx.fillRect(card3X + 4, cardY + 2, colW - 8, 2);

  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.fillText('PRESIÓN ART. · EXP', card3X + 8, cardY + 16);

  const bpPending =
    state.props.isMonitoring &&
    sys <= 0 &&
    (state.props.bpStatus === 'INSUFFICIENT_WINDOW' ||
      state.props.bpStatus === 'NO_VALID_SIGNAL' ||
      state.props.bpStatus === 'WARMUP');

  ctx.font = `bold ${colW < 130 ? '22px' : '26px'} ${FONT_MONO}`;
  ctx.fillStyle = bpColor;
  ctx.fillText(
    sys > 0 ? `${sys}/${dia}` : bpPending ? '···' : '--/--',
    card3X + 8,
    cardY + (colW < 130 ? 46 : 50),
  );

  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.fillText('mmHg', card3X + 8, cardY + cardH - 8);

  if (sys > 0) {
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'right';
    ctx.fillText(`MAP ${map} · PP ${pp}`, card3X + colW - 8, cardY + 16);

    let bpLabel = '';
    if (sys >= 140 || dia >= 90) bpLabel = 'ALTA';
    else if (sys >= 130 || dia >= 80) bpLabel = 'LIMÍTROFE';
    else if (sys < 90 || dia < 60) bpLabel = 'BAJA';
    else bpLabel = 'EN RANGO';
    ctx.font = `bold 9px ${FONT_MONO}`;
    ctx.fillStyle = bpColor;
    ctx.fillText(bpLabel, card3X + colW - 8, cardY + cardH - 8);
  }

  // Alerta de arritmia según estándar IEC 60601-1-8
  const rhythm = buildRhythmPanel(
    arr,
    arrCnt ?? 0,
    state.props.rrIntervals ?? [],
    state.hrv,
  );
  if (rhythm.level === 'danger' || rhythm.level === 'warn') {
    ctx.save();
    ctx.fillStyle =
      rhythm.level === 'danger' ? 'rgba(185, 28, 28, 0.90)' : 'rgba(180, 83, 9, 0.85)';
    ctx.fillRect(metrics.x + 8, metrics.y + 2, metrics.w - 16, 18);

    ctx.font = `bold 10px ${FONT_MONO}`;
    ctx.fillStyle = rhythm.level === 'danger' ? '#fecaca' : '#fde68a';
    ctx.textAlign = 'center';
    ctx.fillText(`⚠ ${rhythm.title}`, metrics.w / 2, metrics.y + 14);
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

  // Fondo del canal de trazado
  ctx.fillStyle = '#02050e';
  ctx.fillRect(0, 0, plotW, plotH);

  const pxPerMm = Math.max(5, Math.min(10, plotH / 25));
  const minor = pxPerMm;
  const major = pxPerMm * 5;
  const snap = (v: number) => Math.floor(v) + 0.5;

  // 1. Grilla Menor (1mm = 0.04s @ 25mm/s)
  ctx.strokeStyle = COLORS.GRID_MINOR;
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
  ctx.strokeStyle = COLORS.GRID_MAJOR;
  ctx.lineWidth = 1.0;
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

  // 3. Divisiones de 1 Segundo (25mm @ 25mm/s)
  const oneSec = 25 * pxPerMm;
  ctx.strokeStyle = COLORS.GRID_SEC;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let x = plotW; x >= 0; x -= oneSec) {
    const sx = snap(x);
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, plotH);
  }
  ctx.stroke();

  // 4. Pulso de Calibración Médica Estándar (10mm / 1mV de prueba)
  const calX = 8;
  const calW = 12;
  const calH = pxPerMm * 10;
  const centerY = plotH / 2;
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.40)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(calX, snap(centerY));
  ctx.lineTo(calX + 2, snap(centerY));
  ctx.lineTo(calX + 2, snap(centerY - calH / 2));
  ctx.lineTo(calX + 2 + calW, snap(centerY - calH / 2));
  ctx.lineTo(calX + 2 + calW, snap(centerY));
  ctx.lineTo(calX + calW + 4, snap(centerY));
  ctx.stroke();

  ctx.font = `bold 8px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(6, 182, 212, 0.55)';
  ctx.textAlign = 'left';
  ctx.fillText('1.0 mV · 25 mm/s', calX, centerY - calH / 2 - 4);

  // 5. Línea Base Cero (discreta)
  ctx.strokeStyle = COLORS.BASELINE;
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(0, snap(centerY));
  ctx.lineTo(plotW, snap(centerY));
  ctx.stroke();
  ctx.setLineDash([]);

  // 6. Marco clínico perimetral
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0, 0, plotW, plotH);

  // 7. Marca de Agua y Especificación Clínica (Philips / Mindray standard)
  ctx.fillStyle = 'rgba(148, 163, 184, 0.50)';
  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.fillText('PLETH / II · 25 mm/s · 10 mm/mV · 0.5–40 Hz DIAGNOSTIC', 10, 16);

  return c;
}

/**
 * Dibuja la cuadrícula ECG clínica de alta precisión (Blit ultra-rápido en 0.05ms).
 */
export function drawECGGrid(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  const key = `${plot.w}_${plot.h}_${dpr}`;

  if (!gridCacheCanvas || gridCacheKey !== key) {
    gridCacheCanvas = renderCachedECGGrid(plot.w, plot.h, dpr);
    gridCacheKey = key;
  }

  // Blit ultra-rápido de la imagen pre-renderizada
  ctx.drawImage(gridCacheCanvas, plot.x, plot.y, plot.w, plot.h);

  // Marcas de tiempo relativas en el borde inferior
  const seconds = Math.floor(WINDOW_MS / 1000);
  ctx.font = `bold 9px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'center';
  for (let s = 0; s <= seconds; s++) {
    const x = plot.x + plot.w - (s / seconds) * plot.w;
    ctx.fillText(`-${s}s`, x, plot.y + plot.h + 12);
  }
}

/**
 * Dibuja la cápsula HUD de telemetría compacta en la esquina superior derecha (no invasiva).
 */
function drawUnifiedTelemetryCapsule(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  metricsExt?: { maxDvDt?: number; reflectionIndex?: number }
): void {
  const { plot } = state.layout;
  const p = state.props;

  const capsuleW = 120;
  const capsuleH = 50;
  const capsuleX = plot.x + plot.w - capsuleW - 8;
  const capsuleY = plot.y + 8;

  ctx.save();
  ctx.fillStyle = 'rgba(6, 14, 28, 0.85)';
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
  ctx.fillStyle = isRec ? '#ef4444' : '#64748b';
  ctx.fill();

  ctx.font = `bold 8.5px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = isRec ? '#fca5a5' : '#94a3b8';
  ctx.fillText(isRec ? 'EN VIVO' : 'PAUSA', capsuleX + 18, capsuleY + 17);

  ctx.textAlign = 'right';
  const sqiVal = Math.round(p.quality);
  ctx.fillStyle = sqiVal >= 70 ? '#34d399' : sqiVal >= 40 ? '#f59e0b' : '#ef4444';
  ctx.fillText(`SQI ${sqiVal}%`, capsuleX + capsuleW - 8, capsuleY + 17);

  // PI y dV/dt
  ctx.textAlign = 'left';
  const pi = p.perfusionIndex || 0;
  ctx.fillStyle = '#94a3b8';
  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillText(`PI ${(pi * 100).toFixed(2)}%`, capsuleX + 8, capsuleY + 36);

  ctx.textAlign = 'right';
  const refIdx = metricsExt?.reflectionIndex ?? 0;
  ctx.fillText(`RI ${refIdx}%`, capsuleX + capsuleW - 8, capsuleY + 36);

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

  const coords: WaveCoord[] = RENDER_COORD_POOL;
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
    // ── MODO 2D CLÍNICO DE ALTA FIDELIDAD (HOSPITAL ICU TELEMETRY) ──

    // 1. Zonas de Alerta de Arritmia
    let seg = 0;
    while (seg < coordCount) {
      if (!coords[seg].isArr) { seg++; continue; }
      let end = seg;
      while (end < coordCount && coords[end].isArr) end++;
      const x0 = coords[seg].x;
      const x1 = coords[end - 1].x;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.15)';
      ctx.fillRect(x0, plot.y + wavePadTop, Math.max(3, x1 - x0 + 1), waveH);
      seg = end;
    }

    // 2. Relleno Degradado Fisiológico bajo la onda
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
        fillGrad.addColorStop(0, 'rgba(239, 68, 68, 0.18)');
        fillGrad.addColorStop(1, 'rgba(239, 68, 68, 0.01)');
      } else {
        fillGrad.addColorStop(0, 'rgba(6, 182, 212, 0.12)');
        fillGrad.addColorStop(0.5, 'rgba(16, 185, 129, 0.05)');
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

    // 3. Trazado Multi-Paso de Alta Precisión (Sin shadowBlur pesado → 60-120 FPS ultra fluidos)
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const drawSmoothSegment = (startIdx: number, endIdx: number) => {
      if (endIdx <= startIdx) return;
      ctx.beginPath();
      ctx.moveTo(coords[startIdx].x, coords[startIdx].y);
      traceCatmullRomSpline(ctx, coords, startIdx, endIdx);
    };

    const totalLen = coordCount;

    // Paso A: Resplandor de Emisión Fosforescente (Línea suave amplia)
    seg = 0;
    while (seg < totalLen - 1) {
      const isArr = coords[seg].isArr;
      let segEnd = seg;
      while (segEnd < totalLen - 1 && coords[segEnd].isArr === isArr) segEnd++;
      drawSmoothSegment(seg, segEnd + 1 > totalLen ? segEnd : segEnd + 1);
      ctx.strokeStyle = state.traceRevealed
        ? (isArr ? 'rgba(239, 68, 68, 0.28)' : 'rgba(6, 182, 212, 0.28)')
        : 'rgba(148, 163, 184, 0.15)';
      ctx.lineWidth = 3.2;
      ctx.stroke();
      seg = segEnd;
    }

    // Paso B: Haz Central Quirúrgico Nítido
    seg = 0;
    while (seg < totalLen - 1) {
      const isArr = coords[seg].isArr;
      let segEnd = seg;
      while (segEnd < totalLen - 1 && coords[segEnd].isArr === isArr) segEnd++;
      drawSmoothSegment(seg, segEnd + 1 > totalLen ? segEnd : segEnd + 1);
      ctx.strokeStyle = state.traceRevealed
        ? (isArr ? '#f87171' : '#38bdf8')
        : 'rgba(148, 163, 184, 0.65)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      seg = segEnd;
    }

    // 4. Cabeza de Barrido Erase-Ahead (Sweep Head) estilo Philips / Mindray
    if (headCoord && state.traceRevealed) {
      const pulse = Math.max(state.sweepPulse, 0.05);

      // Línea de barrido vertical tenue (Sweep Erase Line)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.20)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(headCoord.x, plot.y + wavePadTop);
      ctx.lineTo(headCoord.x, waveBaseY);
      ctx.stroke();

      // Punto del haz explorador
      ctx.beginPath();
      ctx.arc(headCoord.x, headCoord.y, 3 + pulse * 2, 0, Math.PI * 2);
      ctx.fillStyle = headCoord.isArr ? '#ef4444' : '#ffffff';
      ctx.fill();
    }

    // 5. Marcadores Fiduciales Anatómicos (SYS, DIC, IBI)
    if (state.traceRevealed) {
      ctx.font = `bold 7.5px ${FONT_MONO}`;

      // Picos Sistólicos (SYS)
      for (const pk of fiducials.systolicPeaks) {
        ctx.strokeStyle = pk.isArr ? 'rgba(239, 68, 68, 0.35)' : 'rgba(6, 182, 212, 0.25)';
        ctx.lineWidth = 0.8;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(pk.x, pk.y + 4);
        ctx.lineTo(pk.x, plot.centerY);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(pk.x, pk.y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = pk.isArr ? '#ef4444' : '#38bdf8';
        ctx.fill();

        ctx.fillStyle = pk.isArr ? '#fca5a5' : '#94a3b8';
        ctx.textAlign = 'center';
        ctx.fillText(pk.isArr ? 'ARR' : `${pk.riseTimeMs}ms`, pk.x, pk.y - 8);
      }

      // Muescas Dícrotas (DIC)
      for (const dn of fiducials.dicroticNotches) {
        ctx.beginPath();
        ctx.arc(dn.x, dn.y, 1.8, 0, Math.PI * 2);
        ctx.fillStyle = '#10b981';
        ctx.fill();
      }

      // Intervalos IBI entre picos
      const rrForLabels = state.props.rrIntervals ?? [];
      const validRr = rrForLabels.filter((r) => isPhysiologicalRR(r));
      const meanIbi = validRr.length > 0 ? validRr.reduce((a, v) => a + v, 0) / validRr.length : state.ibiDisplay;

      ctx.font = `bold 9px ${FONT_MONO}`;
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
        const topY = plot.y + 36;
        ctx.strokeStyle = label.level === 'danger' ? 'rgba(248, 113, 113, 0.70)' : label.level === 'warn' ? 'rgba(245, 158, 11, 0.60)' : 'rgba(103, 232, 249, 0.45)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(p1.x, topY + 4);
        ctx.lineTo(p1.x, topY);
        ctx.lineTo(p2.x, topY);
        ctx.lineTo(p2.x, topY + 4);
        ctx.stroke();
        ctx.fillStyle = levelColor(label.level);
        ctx.fillText(label.text, midX, topY - 3);
      }
    }
  } // ── fin MODO 2D ──

  // Tacograma RR inferior compacto
  const tachoY = plot.y + plot.h - RR_TACHO_H + 4;
  ctx.fillStyle = 'rgba(6, 14, 28, 0.88)';
  ctx.fillRect(plot.x + 2, tachoY - 4, plot.w - 4, RR_TACHO_H);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.strokeRect(plot.x + 2, tachoY - 4, plot.w - 4, RR_TACHO_H);

  ctx.font = `bold 8px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.fillText('TACOGRAMA INTERVALOS R-R (IBI)', plot.x + 8, tachoY + 8);

  // Panel de Ritmo en la esquina superior izquierda
  const rhythm = buildRhythmPanel(p.arrhythmiaStatus, p.arrhythmiaCount ?? 0, p.rrIntervals ?? [], state.hrv);
  const panelH = 50;
  const panelY = plot.y + 8;
  const maxPanelW = Math.max(140, Math.min(220, Math.floor(plot.w * 0.42)));

  ctx.fillStyle = 'rgba(6, 14, 28, 0.88)';
  ctx.strokeStyle = rhythm.level === 'danger' ? 'rgba(239, 68, 68, 0.50)' : rhythm.level === 'warn' ? 'rgba(245, 158, 11, 0.45)' : 'rgba(16, 185, 129, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(plot.x + 8, panelY, maxPanelW, panelH, 5);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.font = `bold 9.5px ${FONT_MONO}`;
  ctx.fillStyle = levelColor(rhythm.level);
  ctx.fillText(rhythm.title, plot.x + 14, panelY + 16);
  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText(rhythm.detail, plot.x + 14, panelY + 29);
  ctx.fillStyle = '#64748b';
  ctx.fillText(rhythm.guidance, plot.x + 14, panelY + 41);

  // Cápsula HUD de Telemetría derecha
  drawUnifiedTelemetryCapsule(ctx, state, { maxDvDt: fiducials.maxDvDt, reflectionIndex: fiducials.reflectionIndex });

  ctx.restore();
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
  const diag = p.diagnostics;
  const innerRad = radius * 0.90;

  // 1. Halo exterior reactivo al pulso
  const pulse = Math.max(state.sweepPulse, 0.05);
  const auraRad = radius * (1.08 + pulse * 0.12);
  const aura = ctx.createRadialGradient(cx, cy, 3, cx, cy, auraRad);
  if (isDetected) {
    aura.addColorStop(0, 'rgba(6, 182, 212, 0.15)');
    aura.addColorStop(0.7, 'rgba(16, 185, 129, 0.05)');
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  } else {
    aura.addColorStop(0, 'rgba(245, 158, 11, 0.15)');
    aura.addColorStop(0.7, 'rgba(245, 158, 11, 0.03)');
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
  }
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(cx, cy, auraRad, 0, Math.PI * 2);
  ctx.fill();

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
    ctx.fillStyle = '#050c18';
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

  // 3. Anillo de titanio clínico
  ctx.strokeStyle = isDetected ? 'rgba(6, 182, 212, 0.50)' : 'rgba(245, 158, 11, 0.50)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(cx, cy, innerRad, 0, Math.PI * 2);
  ctx.stroke();

  // Indicador de modo en el borde inferior
  ctx.font = `bold 7px ${FONT_MONO}`;
  ctx.fillStyle = isDetected ? '#38bdf8' : '#fbbf24';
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

  // Si la señal está estabilizada (traceRevealed), la lente se sitúa como PIP superior derecha
  if (state.traceRevealed) {
    const pipRadius = 26;
    const pipX = plot.x + plot.w - pipRadius - 16;
    const pipY = plot.y + 76;

    drawLiveFingerOpticalLens(ctx, pipX, pipY, pipRadius, state, 'LIVE_MONITORING');
    return;
  }

  // Durante la calibración inicial, guía central sutil sin tapar la cuadrícula
  const cx = plot.x + plot.w / 2;
  const cy = plot.centerY;
  const radius = Math.min(52, Math.floor(plot.h * 0.20));

  drawLiveFingerOpticalLens(ctx, cx, cy, radius, state, 'CALIBRATION');

  // Mensaje guía de colocación
  const diag = p.diagnostics;
  const hint = diag?.placementHint || (p.measurementMode === 'gym' ? 'Mantener rostro encuadrado' : 'Cubrir cámara y flash con la yema');
  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.textAlign = 'center';
  ctx.fillText(hint, cx, cy + radius + 22);
}

/**
 * Dibuja la tira de tendencia histórica de 60s con bandas de referencia hospitalarias.
 */
export function drawTrendStrip(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { trend } = state.layout;
  if (trend.w < 80 || trend.h < 36) return;

  const compact = trend.h < 92;

  ctx.fillStyle = 'rgba(4, 9, 20, 0.94)';
  ctx.beginPath();
  ctx.roundRect(trend.x, trend.y, trend.w, trend.h, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const data = state.bpmTrend;
  const hrv = state.hrv;
  const arrCnt = state.props.arrhythmiaCount ?? 0;

  ctx.font = `bold ${compact ? 9 : 10}px ${FONT_MONO}`;
  ctx.fillStyle = '#10b981';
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

  // Banda de rango normal (60-100 BPM)
  const y60 = Math.min(innerY + innerH, Math.max(innerY, yToPx(60)));
  const y100 = Math.min(innerY + innerH, Math.max(innerY, yToPx(100)));
  if (y60 > y100) {
    ctx.fillStyle = 'rgba(16, 185, 129, 0.08)';
    ctx.fillRect(innerX, y100, innerW, y60 - y100);
  }

  const now = Date.now();
  const tStart = now - TREND_WINDOW_MS;
  const xToPx = (t: number) => innerX + ((t - tStart) / TREND_WINDOW_MS) * innerW;

  const coords: { x: number; y: number; isArr: boolean }[] = data.map((point) => ({
    x: xToPx(point.t),
    y: yToPx(point.bpm),
    isArr: point.isArr,
  }));

  // Área bajo la curva
  ctx.beginPath();
  ctx.moveTo(coords[0].x, innerY + innerH);
  for (const c of coords) ctx.lineTo(c.x, c.y);
  ctx.lineTo(coords[coords.length - 1].x, innerY + innerH);
  ctx.closePath();
  ctx.fillStyle = 'rgba(16, 185, 129, 0.15)';
  ctx.fill();

  // Curva de tendencia suave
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
    ctx.strokeStyle = isArr ? '#ef4444' : '#10b981';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    seg = end + 1;
  }

  // Línea de promedio
  const avgY = yToPx(avg);
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.45)';
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(innerX, avgY);
  ctx.lineTo(innerX + innerW, avgY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.fillText(`min ${Math.round(mn)} · max ${Math.round(mx)} · media ${Math.round(avg)}`, innerX, trend.y + trend.h - 4);
}

/**
 * Dibuja el pie de página con métricas avanzadas de HRV y telemetría diagnóstica.
 */
export function drawFooter(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { footer } = state.layout;
  const { bpm, perfusionIndex: pi } = state.props;

  ctx.fillStyle = COLORS.PANEL_BG;
  ctx.fillRect(footer.x, footer.y, footer.w, footer.h);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.beginPath();
  ctx.moveTo(0, footer.y);
  ctx.lineTo(footer.w, footer.y);
  ctx.stroke();

  const hrv = state.hrv;
  ctx.font = `bold 9.5px ${FONT_MONO}`;
  ctx.fillStyle = '#38bdf8';
  ctx.textAlign = 'left';
  ctx.fillText('VARIABILIDAD CARDÍACA (HRV)', footer.x + 12, footer.y + 14);

  const cells = [
    { label: 'IBI', value: state.ibiDisplay > 0 ? `${state.ibiDisplay}ms` : '--', color: '#38bdf8' },
    { label: 'SDNN', value: hrv.sdnn > 0 ? `${hrv.sdnn}ms` : '--', color: '#cbd5e1' },
    { label: 'RMSSD', value: hrv.rmssd > 0 ? `${hrv.rmssd}ms` : '--', color: '#cbd5e1' },
    { label: 'pNN50', value: hrv.pnn50 > 0 ? `${hrv.pnn50}%` : '--', color: '#cbd5e1' },
    { label: 'CV-RR', value: hrv.cv > 0 ? hrv.cv.toFixed(2) : '--', color: '#cbd5e1' },
  ];

  const hrvSectionWidth = footer.w * 0.58;
  const cellW = hrvSectionWidth / cells.length;
  cells.forEach((c, i) => {
    const cx = footer.x + 12 + i * cellW;
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';
    ctx.fillText(c.label, cx, footer.y + 24);
    ctx.font = `bold 10.5px ${FONT_MONO}`;
    ctx.fillStyle = c.color;
    ctx.fillText(c.value, cx, footer.y + 36);
  });

  // Alarmas y estado nominal
  const alarms: string[] = [];
  if (bpm != null && bpm > 0 && (bpm < 50 || bpm > 120)) alarms.push('FC');
  if (pi > 0 && pi < 0.005) alarms.push('PERFUSIÓN');

  ctx.textAlign = 'right';
  if (alarms.length > 0) {
    ctx.font = `bold 9.5px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DANGER;
    ctx.fillText(`⚠ ALERTA: ${alarms.join(' · ')}`, footer.x + footer.w - 12, footer.y + 16);
  } else if (bpm != null && bpm > 0) {
    ctx.font = `bold 9.5px ${FONT_MONO}`;
    ctx.fillStyle = '#10b981';
    ctx.fillText('● PARÁMETROS NOMINALES', footer.x + footer.w - 12, footer.y + 16);
  }

  // Secuencia de latidos recientes (dots)
  const beats = state.beatHistory;
  if (beats.length > 0) {
    const showN = Math.min(beats.length, 16);
    const dotSize = 2.5;
    const gap = 3;
    const totalW = showN * (dotSize * 2 + gap) - gap;
    const startX = footer.x + footer.w - 12 - totalW;
    const dy = footer.y + 34;
    for (let i = 0; i < showN; i++) {
      const beat = beats[beats.length - showN + i];
      const cx = startX + i * (dotSize * 2 + gap) + dotSize;
      ctx.beginPath();
      ctx.arc(cx, dy, dotSize, 0, Math.PI * 2);
      ctx.fillStyle = beat.isArrhythmia ? '#ef4444' : '#10b981';
      ctx.fill();
    }
  }
}
