import { CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { clamp01 } from '@/utils/math';

/**
 * La convergencia inicial exige una ventana de frecuencia estable, calidad
 * sostenida y al menos dos RR confirmados. El enganche de presentación y
 * la validez instantánea son distintos. Ninguno acredita exactitud clínica.
 */

export type StabilizationStage = 'SEARCHING' | 'STABILIZING' | 'READY';

export interface StabilizationSample {
  hasContact: boolean;
  /** BPM del detector (0 si aún no hay estimación). */
  bpm: number;
  /** SQI 0..100. */
  sqi: number;
  /** PI AC/DC. */
  perfusionIndex: number;
  /** Periodicidad de la señal (autocorrelación) 0..1. */
  periodicity: number;
  /** Movimiento (IMU + señal) 0..~2. */
  motionScore: number;
  /** Intervalos RR emitidos a partir de latidos detectados (sin repetición por frame). */
  confirmedRrCount: number;
  nowMs: number;
}

export interface StabilizationState {
  bpmTimes: number[];
  bpmVals: number[];
  qualityStreak: number;
  qualityMs: number;
  lastSampleMs: number | null;
  lastQualityOk: boolean;
  stabilized: boolean;
  progress: number;
}

export interface StabilizationResult {
  stage: StabilizationStage;
  /** Calidad y BPM vigentes en este cuadro, incluso después del primer READY. */
  qualified: boolean;
  /** 0..1 — refleja el PEOR criterio (eslabón débil): honesto, se estanca si algo no avanza. */
  progress: number;
  /** Latch: una vez estable, no se des-revela por un blip transitorio. */
  stabilized: boolean;
  /** Qué criterio está frenando (diagnóstico). */
  reason: string;
}

export function createStabilizationState(): StabilizationState {
  return { bpmTimes: [], bpmVals: [], qualityStreak: 0, qualityMs: 0, lastSampleMs: null, lastQualityOk: false, stabilized: false, progress: 0 };
}

export function updateStabilization(
  state: StabilizationState,
  s: StabilizationSample,
): StabilizationResult {
  const C = VITAL_THRESHOLDS.STABILIZATION;
  const HR = VITAL_THRESHOLDS.HR;

  // La presencia física y la validez de una muestra son decisiones distintas.
  // El tiempo de captura, no la cantidad de callbacks, acredita la estabilidad.
  if (!Number.isFinite(s.nowMs) || s.nowMs < 0 ||
      (state.lastSampleMs !== null && s.nowMs <= state.lastSampleMs)) {
    return { stage: state.stabilized ? 'READY' : state.lastSampleMs === null ? 'SEARCHING' : 'STABILIZING',
      qualified: false, progress: state.progress, stabilized: state.stabilized, reason: 'WAIT_FRESH_FRAME' };
  }
  const gap = state.lastSampleMs === null ? 0 : s.nowMs - state.lastSampleMs;
  state.lastSampleMs = s.nowMs;
  const discontinuity = gap > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs;
  const dt = discontinuity ? 0 : Math.min(gap, 125);
  const frameUnits = dt * 30 / 1000;
  if (!s.hasContact || discontinuity) {
    state.bpmTimes.length = 0;
    state.bpmVals.length = 0;
    state.qualityStreak = 0;
    state.qualityMs = 0;
    state.lastQualityOk = false;
  }
  if (!s.hasContact) {
    state.stabilized = false;
    state.progress = 0;
    return { stage: 'SEARCHING', qualified: false, progress: 0, stabilized: false, reason: 'NO_CONTACT' };
  }

  const qualityOk = Number.isFinite(s.sqi) && Number.isFinite(s.perfusionIndex) &&
    Number.isFinite(s.periodicity) && Number.isFinite(s.motionScore) &&
    s.sqi >= C.MIN_SQI && s.perfusionIndex >= C.MIN_PI &&
    s.periodicity >= C.MIN_PERIODICITY && s.motionScore >= 0 && s.motionScore <= C.MAX_MOTION;
  const bpmOk = Number.isFinite(s.bpm) && s.bpm >= HR.MIN && s.bpm <= HR.MAX;
  const dwellMs = C.QUALITY_DWELL_FRAMES * 1000 / 30;
  state.qualityMs = qualityOk
    ? Math.min(dwellMs, state.qualityMs + (state.lastQualityOk ? dt : 0))
    : Math.max(0, state.qualityMs - 2 * dt);
  state.lastQualityOk = qualityOk;
  state.qualityStreak = state.qualityMs >= dwellMs ? C.QUALITY_DWELL_FRAMES : state.qualityMs * 30 / 1000;

  const enoughRealBeats = Number.isInteger(s.confirmedRrCount) && s.confirmedRrCount >= 2;
  const qualified = qualityOk && bpmOk && enoughRealBeats && state.qualityStreak >= C.QUALITY_DWELL_FRAMES;

  // Tras la convergencia se sigue evaluando la calidad y la vigencia de los
  // RR. La ventana de dispersión ya no interviene hasta la próxima adquisición.
  if (state.stabilized && state.progress === 1) {
    return { stage: 'READY', qualified, progress: 1, stabilized: true, reason: 'READY' };
  }

  const lastAccepted = state.bpmTimes[state.bpmTimes.length - 1];
  // Un microcorte no borra la sesión. Una interrupción sostenida, en cambio,
  // no puede unir evidencia cardíaca anterior y posterior.
  if (lastAccepted !== undefined && s.nowMs - lastAccepted > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) {
    state.bpmTimes.length = 0;
    state.bpmVals.length = 0;
  }
  if (qualityOk && bpmOk) {
    state.bpmTimes.push(s.nowMs);
    state.bpmVals.push(s.bpm);
  }
  const cutoff = s.nowMs - C.WINDOW_MS;
  let drop = 0;
  while (drop < state.bpmTimes.length && state.bpmTimes[drop]! < cutoff) drop++;
  if (drop > 0) {
    state.bpmTimes.splice(0, drop);
    state.bpmVals.splice(0, drop);
  }

  // Cálculo del Índice de Estabilidad de Contacto (0..1)
  const sMotion = qualityOk ? clamp01(1 - s.motionScore / Math.max(0.01, C.MAX_MOTION)) : 0;
  const sSqi = qualityOk ? clamp01(s.sqi / 80) : 0;
  const sPi = qualityOk ? clamp01(s.perfusionIndex / 0.005) : 0;
  const sPeriodicity = qualityOk ? clamp01(s.periodicity / 0.75) : 0;
  const fStability = sMotion * (sSqi * 0.4 + sPi * 0.3 + sPeriodicity * 0.3);

  // Umbrales dinámicos adaptativos basados en fStability
  let minWindowMs = C.MIN_WINDOW_MS;
  let minSamples = C.MIN_SAMPLES;
  let bpmSpreadMax = C.BPM_SPREAD_MAX;
  let progressRise = C.PROGRESS_RISE;
  let progressFall = C.PROGRESS_FALL;

  if (fStability > 0.65) {
    const scale = (fStability - 0.65) / 0.35; // 0..1
    minWindowMs = Math.round(C.MIN_WINDOW_MS - 600 * scale); // hasta 1200ms, con dos RR confirmados
    minSamples = Math.round(C.MIN_SAMPLES - 8 * scale); // hasta 12 muestras
    bpmSpreadMax = Math.round(C.BPM_SPREAD_MAX + 4 * scale); // hasta 10 bpm para tolerar HRV saludable
    progressRise = C.PROGRESS_RISE + 0.03 * scale; // sube más rápido (hasta 0.08)
    progressFall = C.PROGRESS_FALL - 0.01 * scale; // más resistente a caídas (hasta 0.02)
  } else if (fStability < 0.25) {
    progressFall = C.PROGRESS_FALL * 2.0; // cae rápido si se pierde estabilidad
  }

  // Convergencia del BPM en la ventana (la lectura "dejó de moverse").
  const n = state.bpmVals.length;
  const span = n > 0 ? state.bpmTimes[n - 1]! - state.bpmTimes[0]! : 0;
  let bmin = Infinity;
  let bmax = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = state.bpmVals[i]!;
    if (v < bmin) bmin = v;
    if (v > bmax) bmax = v;
  }
  const spread = n > 0 ? bmax - bmin : Infinity;
  const converged =
    n >= minSamples && span >= minWindowMs && spread <= bpmSpreadMax;

  if (converged && qualified) state.stabilized = true; // latch

  // Progreso = el PEOR de los criterios (eslabón débil) → honesto.
  let target: number;
  let reason: string;
  if (state.stabilized) {
    target = 1;
    reason = 'READY';
  } else {
    const pSpan = clamp01(span / minWindowMs);
    const pSamples = clamp01(n / minSamples);
    const pConv = n >= 4 ? clamp01(1 - (spread - bpmSpreadMax) / (bpmSpreadMax * 2)) : 0;
    const pQual = clamp01(state.qualityStreak / C.QUALITY_DWELL_FRAMES);
    target = Math.min(0.96, pSpan, pSamples, pConv, pQual, enoughRealBeats ? 1 : 0.75);
    reason = !enoughRealBeats && target === 0.75 ? 'WAIT_BEATS' :
      pQual <= pConv && pQual <= pSpan && pQual <= pSamples
        ? 'WAIT_QUALITY'
        : pConv <= pSpan && pConv <= pSamples
          ? 'WAIT_CONVERGENCE'
          : 'WAIT_BEATS';
  }

  // Suavizado del progreso (sube algo más rápido de lo que baja).
  state.progress =
    target > state.progress
      ? Math.min(target, state.progress + progressRise * frameUnits)
      : Math.max(target, state.progress - progressFall * frameUnits);

  if (state.stabilized && state.progress === 1) {
    state.bpmTimes.length = 0;
    state.bpmVals.length = 0;
  }
  return {
    stage: state.stabilized ? 'READY' : 'STABILIZING',
    qualified,
    progress: state.progress,
    stabilized: state.stabilized,
    reason,
  };
}
