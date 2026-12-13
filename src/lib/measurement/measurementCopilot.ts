/**
 * COPILOTO DE MEDICIÓN — modelo bayesiano pequeño que gobierna la experiencia.
 *
 * Problema que resuelve: el pipeline produce una docena de veredictos parciales
 * (contacto, presión, recorte, movimiento, SQI, prueba cardíaca…) y cada uno
 * hablaba por su cuenta. El usuario recibía mensajes que se pisaban y cambiaban
 * cada cuadro. El copiloto los funde en UNA creencia estable y decide:
 *
 *  1. Qué condición explica mejor la evidencia: 7 estados ocultos con un filtro
 *     hacia adelante (HMM) "pegajoso", templado por dt para que el resultado no
 *     dependa del fps del teléfono.
 *  2. Si hay que decirle algo al usuario: solo falta de dedo o una causa física
 *     que bloquea toda señal útil durante varios segundos. Lo demás lo absorbe.
 *  3. Cuántos segundos fueron útiles: la medición avanza con señal buena y se
 *     pausa —sin reiniciarse— con señal mala.
 * El control de exposición sigue siendo responsabilidad exclusiva de la cámara.
 *
 * Personalización en vivo: aprende la referencia de pulso, el movimiento en
 * reposo y el SQI alcanzable de ESTA persona con ESTE teléfono (trackers de
 * cuantil). Un pulso débil pero estable (personas mayores, mala perfusión) se
 * juzga contra su propio mejor valor, no contra un umbral de laboratorio.
 *
 * Límite deliberado: el copiloto NO crea ni modifica lecturas. Solo guía, cuenta
 * tiempo; no controla la cámara y los estimadores conservan sus propias
 * compuertas ("ninguna lectura antes que una falsa").
 */
import { MEASUREMENT_COPILOT as C } from '@/config/signalProcessing';
import type { ProcessedSignal } from '@/types/signal';

export const COPILOT_CONDITIONS = ['NO_FINGER', 'SETTLING', 'TOO_LIGHT', 'TOO_HEAVY', 'MOVING', 'GLARE', 'CLEAN'] as const;
export type CopilotCondition = typeof COPILOT_CONDITIONS[number];
const N = COPILOT_CONDITIONS.length;
const NO_FINGER = 0, SETTLING = 1, TOO_LIGHT = 2, TOO_HEAVY = 3, MOVING = 4, GLARE = 5, CLEAN = 6;

/**
 * Indicación al usuario. La app resuelve sola lo que puede (luz, recorte,
 * asentamiento, micromovimiento): eso nunca se le comunica como cartel. Solo
 * se habla cuando falta el dedo o cuando una causa física bloquea TODA señal
 * útil durante `userCueAfterMs`.
 */
export type CopilotInstruction = 'NONE' | 'PLACE' | 'FIRMER' | 'SOFTER' | 'STILL';
const CUE_BY_CONDITION: Partial<Record<CopilotCondition, CopilotInstruction>> = {
  TOO_LIGHT: 'FIRMER', TOO_HEAVY: 'SOFTER', MOVING: 'STILL',
};

export type CopilotPressure = 'NONE' | 'LIGHT' | 'IDEAL' | 'HEAVY';

/** Evidencia por cuadro, ya normalizada a escalas del pipeline. */
export interface CopilotFeatures {
  contact: boolean;
  /** Fracción de lente cubierta por tejido [0..1]. */
  seal: number;
  /** Pulso normalizado [0..1]. */
  pulsatility: number;
  /** 0 suave · 0.5 óptima · 1 fuerte. */
  pressureScore: number;
  pressure: CopilotPressure;
  clipHigh: number;
  clipLow: number;
  /** Movimiento (IMU + señal), ~0..2. */
  motion: number;
  /** SQI [0..1]. */
  sqi: number;
  periodicity: number;
  /** El lock-in cardíaco demostró pulso fisiológico. */
  proven: boolean;
}

export interface CopilotSnapshot {
  condition: CopilotCondition;
  instruction: CopilotInstruction;
  /** P(señal limpia) del cuadro actual [0..1]. */
  confidence: number;
  /** Creencia sobre las 7 condiciones, en el orden de COPILOT_CONDITIONS. */
  posterior: Float32Array;
  usefulMs: number;
  observedMs: number;
  personal: { pulseRef: number; motionFloor: number; sqiRef: number; learnedMs: number };
  features: CopilotFeatures;
  actions: {
    /** Fracción de potencia que el cancelador está restando por movimiento [0..1]. */
    motionRemoved: number;
    /** Hay dedo pero el tramo actual no cuenta como útil. */
    discarding: boolean;
    /** Peso del verde en la mezcla de fuentes de pulso [0..1], si se conoce. */
    greenWeight: number | null;
  };
}

const hi = (x: number, c: number, w: number) => 1 / (1 + Math.exp(-(x - c) / w));
const lo = (x: number, c: number, w: number) => 1 - hi(x, c, w);
const finite = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const alpha = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);

export function createCopilotFeatures(): CopilotFeatures {
  return { contact: false, seal: 0, pulsatility: 0, pressureScore: 0.5, pressure: 'NONE', clipHigh: 0, clipLow: 0, motion: 0, sqi: 0, periodicity: 0, proven: false };
}

/** Lee la evidencia del cuadro SIN asignar memoria nueva (rellena `out`). */
export function readCopilotFeatures(signal: ProcessedSignal, out: CopilotFeatures): CopilotFeatures {
  const d = signal.diagnostics;
  const ev = d?.placementEvidence;
  const sqm = d?.sqm;
  out.contact = !!signal.fingerDetected && signal.contactState !== 'NO_CONTACT';
  out.seal = finite(ev?.seal, finite(d?.sealRatio, finite(d?.coverageRatio)));
  out.pulsatility = finite(ev?.pulsatility);
  out.pressureScore = finite(ev?.pressureScore, 0.5);
  out.pressure = (ev?.pressure as CopilotPressure | undefined) ?? (sqm?.pressureState as CopilotPressure | undefined) ?? 'NONE';
  out.clipHigh = Math.max(finite(d?.photometry?.clippedRatio), finite(sqm?.saturationRatio));
  out.clipLow = finite(sqm?.clipLowRatio);
  out.motion = Math.max(finite(sqm?.motionScore), signal.motionArtifact ? 1 : 0);
  out.sqi = finite(sqm?.sqi) / 100;
  out.periodicity = finite(sqm?.periodicity);
  out.proven = d?.cardiacMode?.proven === true;
  return out;
}

export class MeasurementCopilot {
  private readonly post = new Float32Array(N);
  private readonly like = new Float32Array(N);
  private readonly feat = createCopilotFeatures();
  private lastT: number | null = null;
  private condition = NO_FINGER;
  private conditionMs = 0;
  private sinceUsefulMs = 0;
  private candidate = NO_FINGER;
  private candidateMs = 0;
  private usefulMs = 0;
  private observedMs = 0;
  private pulseRef: number = C.pulseRefSeed;
  private motionFloor: number = C.motionFloorSeed;
  private sqiRef: number = C.sqiRefSeed;
  private learnedMs = 0;
  private previousUseful = false;
  private epoch?: number;
  private motionRemoved = 0;
  private greenWeight: number | null = null;
  /** Línea de tiempo: fracción útil por segundo, en anillo. -1 = sin dedo. */
  private readonly timeline = new Float32Array(C.timelineSeconds).fill(-1);
  private timelineCount = 0;
  private binStart = 0;
  private binUseful = 0;
  private binTotal = 0;
  private binContact = false;
  readonly snapshot: CopilotSnapshot;

  constructor() {
    this.post.fill(0);
    this.post[NO_FINGER] = 1;
    this.snapshot = {
      condition: 'NO_FINGER', instruction: 'PLACE', confidence: 0, posterior: this.post,
      usefulMs: 0, observedMs: 0,
      personal: { pulseRef: this.pulseRef, motionFloor: this.motionFloor, sqiRef: this.sqiRef, learnedMs: 0 },
      features: this.feat,
      actions: { motionRemoved: 0, discarding: false, greenWeight: null },
    };
  }

  reset(): void {
    this.post.fill(0);
    this.post[NO_FINGER] = 1;
    this.lastT = null;
    this.condition = this.candidate = NO_FINGER;
    this.conditionMs = this.sinceUsefulMs = 0;
    this.candidateMs = this.usefulMs = this.observedMs = this.learnedMs = 0;
    this.pulseRef = C.pulseRefSeed;
    this.motionFloor = C.motionFloorSeed;
    this.sqiRef = C.sqiRefSeed;
    this.previousUseful = false;
    this.epoch = undefined;
    this.motionRemoved = 0;
    this.greenWeight = null;
    this.timeline.fill(-1);
    this.timelineCount = 0;
    this.binStart = this.binUseful = this.binTotal = 0;
    this.binContact = false;
    Object.assign(this.feat, createCopilotFeatures());
    this.publish();
  }

  /** Cuadro del pipeline → actualiza la creencia. */
  observe(signal: ProcessedSignal, verified: boolean): CopilotSnapshot {
    if (!Number.isFinite(signal.timestamp) || (this.lastT !== null && signal.timestamp <= this.lastT)) return this.snapshot;
    readCopilotFeatures(signal, this.feat);
    const continuity = signal.diagnostics?.continuity;
    if (this.epoch !== continuity?.epoch) this.previousUseful = false;
    this.epoch = continuity?.epoch;
    this.feat.proven = verified && this.feat.proven && signal.contactState === 'STABLE_CONTACT' &&
      !signal.motionArtifact && continuity?.valid === true && Number.isFinite(this.epoch) && !continuity.transferActive;
    const d = signal.diagnostics;
    const mc = d?.motionCanceller;
    this.motionRemoved = mc && mc.state === 'CANCELLING' ? finite(mc.removedFraction) * finite(mc.gain, 1) : 0;
    const gw = d?.sourceRanking?.greenWeight;
    this.greenWeight = typeof gw === 'number' && Number.isFinite(gw) ? gw : null;
    return this.step(signal.timestamp);
  }

  /** Igual que `observe` pero con evidencia ya leída (pruebas y reproducción). */
  observeFeatures(features: CopilotFeatures, timestampMs: number): CopilotSnapshot {
    if (!Number.isFinite(timestampMs) || (this.lastT !== null && timestampMs <= this.lastT)) return this.snapshot;
    Object.assign(this.feat, features);
    return this.step(timestampMs);
  }

  /** Copia la línea de tiempo en orden cronológico; devuelve cuántos segundos hay. */
  copyTimeline(out: Float32Array): number {
    const n = Math.min(this.timelineCount, out.length, this.timeline.length);
    const len = this.timeline.length;
    const start = this.timelineCount - n;
    for (let i = 0; i < n; i++) out[i] = this.timeline[(start + i) % len]!;
    return n;
  }

  private step(t: number): CopilotSnapshot {
    if (!Number.isFinite(t)) return this.snapshot;
    const gap = this.lastT === null ? 0 : t - this.lastT;
    const continuous = gap > 0 && gap <= C.maxStepMs;
    const countedDt = continuous ? gap : 0;
    const dt = Math.min(C.maxStepMs, gap);
    if (this.lastT !== null && t <= this.lastT) return this.snapshot;
    if (this.lastT === null) this.binStart = t;
    this.lastT = t;
    const f = this.feat;
    this.observedMs += gap;

    // --- Evidencia relativa a la persona -----------------------------------
    const pulseRel = f.pulsatility / Math.max(C.pulseRefFloor, this.pulseRef);
    const motionRel = f.motion / (this.motionFloor * 2.5 + C.motionAbs);
    const sqiRel = f.sqi / Math.max(0.2, this.sqiRef);
    const glare = Math.max(f.clipHigh, f.clipLow);
    const contact = f.contact ? 1 : 0.12;
    const pressLight = f.pressure === 'LIGHT' ? 0.92 : lo(f.pressureScore, 0.3, 0.06);
    const pressHeavy = f.pressure === 'HEAVY' ? 0.92 : hi(f.pressureScore, 0.72, 0.06);
    const pressIdeal = 1 - Math.max(pressLight, pressHeavy);
    const still = lo(motionRel, 1, 0.2);
    const clean = lo(glare, 0.15, 0.05);

    // --- Verosimilitud de cada condición ------------------------------------
    const L = this.like;
    L[NO_FINGER] = (f.contact ? 0.08 : 0.9) * lo(f.seal, 0.25, 0.08);
    L[SETTLING] = 0.6 * contact * hi(f.seal, 0.4, 0.1) * still * clean * (f.proven ? 0.35 : 0.9);
    L[TOO_LIGHT] = contact * hi(f.seal, 0.12, 0.06) * Math.max(lo(f.seal, 0.6, 0.08), pressLight) * clean * still;
    L[TOO_HEAVY] = contact * hi(f.seal, 0.5, 0.08) * pressHeavy * lo(pulseRel, 0.6, 0.12) * clean;
    L[MOVING] = hi(f.seal, 0.15, 0.06) * hi(motionRel, 1, 0.2);
    L[GLARE] = hi(f.seal, 0.2, 0.08) * hi(glare, 0.18, 0.05);
    L[CLEAN] = contact * hi(f.seal, 0.55, 0.08) * still * clean * (0.25 + 0.75 * pressIdeal)
      * hi(pulseRel, 0.45, 0.1) * hi(sqiRel, 0.6, 0.1) * hi(f.periodicity, 0.35, 0.1) * (f.proven ? 1 : 0.4);

    // --- Filtro hacia adelante pegajoso, templado por dt --------------------
    const stay = Math.exp(-dt / C.stickinessMs);
    const temper = Math.min(3, dt / C.frameRefMs);
    let sum = 0;
    for (let s = 0; s < N; s++) {
      const prior = stay * this.post[s]! + (1 - stay) / N;
      const v = prior * Math.pow(0.01 + L[s]!, temper);
      this.post[s] = v;
      sum += v;
    }
    if (!(sum > 0) || !Number.isFinite(sum)) { this.post.fill(1 / N); sum = 1; }
    let best = 0;
    for (let s = 0; s < N; s++) {
      this.post[s]! /= sum;
      if (this.post[s]! > this.post[best]!) best = s;
    }

    // --- Indicación con permanencia (no parpadea) ---------------------------
    if (best === this.candidate) this.candidateMs += dt;
    else { this.candidate = best; this.candidateMs = 0; }
    const dwell = best === NO_FINGER ? C.dwellMs.NO_FINGER : best === CLEAN ? C.dwellMs.CLEAN : C.dwellMs.OTHER;
    if (best !== this.condition && this.candidateMs >= dwell && this.post[best]! >= 0.5) {
      this.condition = best;
      this.conditionMs = 0;
    } else {
      this.conditionMs += dt;
    }

    // --- Aprendizaje personal: solo con dedo, quieto y sin recorte ----------
    const pClean = this.post[CLEAN]!;
    if (f.contact && glare < 0.1) {
      if (f.motion < this.motionFloor) this.motionFloor += (f.motion - this.motionFloor) * alpha(dt, C.motionFloorFallTauMs);
      else this.motionFloor += (f.motion - this.motionFloor) * alpha(dt, C.motionFloorRiseTauMs);
      if (motionRel < 1 && f.pressure !== 'HEAVY') {
        const pr = f.pulsatility > this.pulseRef ? C.pulseRefRiseTauMs : C.pulseRefFallTauMs;
        this.pulseRef += (f.pulsatility - this.pulseRef) * alpha(dt, pr);
        this.pulseRef = Math.max(C.pulseRefFloor, this.pulseRef);
        const sr = f.sqi > this.sqiRef ? C.sqiRefRiseTauMs : C.sqiRefFallTauMs;
        this.sqiRef += (f.sqi - this.sqiRef) * alpha(dt, sr);
        this.learnedMs += dt;
      }
    }

    // --- Tiempo útil y línea de tiempo --------------------------------------
    // Una creencia inercial nunca convierte un cuadro malo en tiempo útil.
    const useful = f.contact && f.proven && f.pressure !== 'HEAVY' &&
      f.sqi >= C.minUsefulSqi && Number.isFinite(f.sqi) &&
      glare < C.maxUsefulClip && f.periodicity >= C.minUsefulPeriodicity &&
      pClean >= C.usefulPosterior;
    const acceptedDt = useful && this.previousUseful ? countedDt : 0;
    this.usefulMs = Math.min(C.usefulTargetS * 1000, this.usefulMs + acceptedDt);
    this.previousUseful = useful;
    this.sinceUsefulMs = useful ? 0 : this.sinceUsefulMs + dt;
    this.binTotal += dt;
    this.binUseful += acceptedDt;
    if (f.contact) this.binContact = true;
    while (t - this.binStart >= 1000) {
      const len = this.timeline.length;
      this.timeline[this.timelineCount % len] = this.binContact && this.binTotal > 0 ? Math.min(1, this.binUseful / this.binTotal) : -1;
      this.timelineCount++;
      this.binStart += 1000;
      this.binUseful = this.binTotal = 0;
      this.binContact = false;
    }

    this.publish();
    return this.snapshot;
  }

  private publish(): void {
    const s = this.snapshot;
    const cond = COPILOT_CONDITIONS[this.condition]!;
    s.condition = cond;
    const cue = CUE_BY_CONDITION[cond];
    s.instruction = cond === 'NO_FINGER' ? 'PLACE'
      : cue && this.conditionMs >= C.userCueAfterMs && this.sinceUsefulMs >= C.userCueAfterMs ? cue
      : 'NONE';
    s.confidence = this.post[CLEAN]!;
    s.usefulMs = this.usefulMs;
    s.observedMs = this.observedMs;
    s.personal.pulseRef = this.pulseRef;
    s.personal.motionFloor = this.motionFloor;
    s.personal.sqiRef = this.sqiRef;
    s.personal.learnedMs = this.learnedMs;
    s.actions.motionRemoved = this.motionRemoved;
    s.actions.discarding = this.feat.contact && !this.previousUseful;
    s.actions.greenWeight = this.greenWeight;
  }
}

/** Solo la evidencia útil completa automáticamente una medición. */
export function copilotSessionComplete(usefulMs: number): boolean {
  return Number.isFinite(usefulMs) && usefulMs >= C.usefulTargetS * 1000;
}
