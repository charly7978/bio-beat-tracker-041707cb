/**
 * CANCELADOR ADAPTATIVO DE MICROMOVIMIENTO — modelo chico que aprende en vivo.
 *
 * Aprende, para ESTE dedo y ESTA colocación, cómo se cuela cada movimiento
 * medido (corrimiento del dedo sobre la lente, cambio de cobertura, aceleración
 * del teléfono) dentro del pulso óptico, y resta esa parte predicha.
 *
 *   pulso_limpio(n) = pulso(n) − g · wᵀ·x(n)
 *
 * `x` son las referencias de movimiento filtradas con EL MISMO pasabanda que el
 * pulso (así el acople físico, que es lineal, sigue siendo lineal en banda), y
 * `w` se ajusta por mínimos cuadrados recursivos (RLS) con olvido.
 *
 * Garantías (no puede fabricar un pulso ni borrarlo):
 *  - Solo RESTA una combinación lineal de movimiento medido; ninguna referencia
 *    es óptica de intensidad, así que no hay camino para cancelar la sangre.
 *  - Aprende y actúa SOLO cuando el movimiento supera el piso de reposo de la
 *    persona (el latido también mueve levemente el dedo y el teléfono: ese
 *    nivel de reposo se aprende y queda fuera).
 *  - La salida usa el error A PRIORI (pesos del cuadro anterior): un ajuste
 *    excesivo no puede anular la muestra actual.
 *  - La resta se aplica en proporción al beneficio MEDIDO; si no reduce
 *    potencia, la salida es la entrada, bit a bit.
 *
 * Sin asignaciones por cuadro: todo el estado vive en arreglos tipados.
 */
import { BandpassFilter } from './BandpassFilter';
import { DSP_CONSTANTS, MOTION_CANCELLER } from '../../config/signalProcessing';

export const MOTION_REFERENCE_IDS = [
  'CENTROID_X', 'CENTROID_Y', 'COVERAGE', 'ACCEL_X', 'ACCEL_Y', 'ACCEL_Z',
] as const;
export type MotionReferenceId = (typeof MOTION_REFERENCE_IDS)[number];
export type MotionCancellerState = 'WARMING' | 'IDLE' | 'LEARNING' | 'CANCELLING' | 'FROZEN';

export interface MotionCancellerSnapshot {
  state: MotionCancellerState;
  /** Movimiento sobre el piso de reposo aprendido [0..1]. */
  activity: number;
  /** Fracción de la predicción que se está restando [0..1]. */
  gain: number;
  /** Fracción de potencia que el modelo quita cuando hay movimiento [0..1]. */
  removedFraction: number;
  /** Cuadros con movimiento usados para aprender el acople. */
  learnedSamples: number;
  /** Referencia que domina el movimiento actual. */
  dominantReference: MotionReferenceId | null;
}

const REFS = MOTION_REFERENCE_IDS.length;

function alphaFor(dtMs: number, tauMs: number): number {
  return 1 - Math.exp(-dtMs / tauMs);
}

export class MotionArtifactCanceller {
  /** Referencias crudas del cuadro: las escribe el procesador antes de `process`. */
  readonly references = new Float64Array(REFS);

  private readonly taps = MOTION_CANCELLER.taps;
  private readonly size = REFS * MOTION_CANCELLER.taps;
  private readonly filters: BandpassFilter[] = [];
  private readonly offsets = new Float64Array(REFS);
  private readonly scales = new Float64Array(REFS);
  private readonly absFloors = new Float64Array(REFS);
  private readonly power = new Float64Array(REFS);
  private readonly floor = new Float64Array(REFS);
  private readonly x: Float64Array;
  private readonly w: Float64Array;
  private readonly p: Float64Array;
  private readonly px: Float64Array;

  private segmentStartMs = -1;
  private lastTimestampMs = -1;
  private floorLearnedMs = 0;
  private floorCount = 0;
  private powerPrimed = false;
  private gain = 0;
  private inPower = 0;
  private outPower = 0;
  private learned = 0;
  private readonly snap: MotionCancellerSnapshot = {
    state: 'WARMING', activity: 0, gain: 0, removedFraction: 0, learnedSamples: 0, dominantReference: null,
  };

  constructor(sampleRate: number = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE) {
    const C = MOTION_CANCELLER;
    this.x = new Float64Array(this.size);
    this.w = new Float64Array(this.size);
    this.p = new Float64Array(this.size * this.size);
    this.px = new Float64Array(this.size);
    for (let i = 0; i < REFS; i++) {
      this.filters.push(new BandpassFilter(sampleRate, C.bandHighHz));
      const rms = i < 2 ? C.centroidQuietRms : i === 2 ? C.coverageQuietRms : C.accelQuietRms;
      this.scales[i] = rms;
      this.absFloors[i] = rms * rms;
    }
    this.resetCovariance();
  }

  setSampleRate(rate: number): void {
    for (let i = 0; i < REFS; i++) this.filters[i].setSampleRate(rate);
  }

  /** Corte de señal: se limpia la memoria de los filtros, NO lo aprendido. */
  breakSegment(): void {
    for (let i = 0; i < REFS; i++) { this.filters[i].reset(); this.power[i] = 0; }
    this.x.fill(0);
    this.powerPrimed = false;
    this.segmentStartMs = -1;
    this.lastTimestampMs = -1;
    this.gain = 0;
    this.snap.activity = 0; this.snap.gain = 0; this.snap.dominantReference = null;
    this.snap.state = 'WARMING';
  }

  /** Dedo nuevo o colocación nueva: se olvida el acople aprendido. */
  reset(): void {
    this.breakSegment();
    this.w.fill(0);
    this.resetCovariance();
    this.floor.fill(0);
    this.floorLearnedMs = 0; this.floorCount = 0;
    this.inPower = 0; this.outPower = 0; this.learned = 0;
    this.snap.removedFraction = 0; this.snap.learnedSamples = 0;
  }

  snapshot(): MotionCancellerSnapshot {
    return this.snap;
  }

  /**
   * @param pulse   pulso ya pasado por el pasabanda principal
   * @param frozen  el cuadro no describe el acople (relevo regional): se
   *                devuelve la entrada y no se aprende
   */
  process(pulse: number, timestampMs: number, frozen = false): number {
    const C = MOTION_CANCELLER;
    const refs = this.references;
    if (!Number.isFinite(pulse) || !Number.isFinite(timestampMs)) return pulse;
    for (let i = 0; i < REFS; i++) if (!Number.isFinite(refs[i])) refs[i] = 0;

    if (this.segmentStartMs < 0 || timestampMs < this.lastTimestampMs) {
      // El primer valor del segmento es el origen: evita el escalón de DC en el pasa-altos.
      if (this.segmentStartMs >= 0) this.breakSegment();
      this.segmentStartMs = timestampMs;
      this.lastTimestampMs = timestampMs;
      for (let i = 0; i < REFS; i++) this.offsets[i] = refs[i];
    }
    const dt = Math.min(C.maxStepMs, Math.max(0, timestampMs - this.lastTimestampMs));
    this.lastTimestampMs = timestampMs;
    const settled = timestampMs - this.segmentStartMs >= C.settleMs;

    // Historia de referencias: [cuadro actual | cuadro anterior | ...].
    if (this.taps > 1) this.x.copyWithin(REFS, 0, REFS * (this.taps - 1));
    const aPow = alphaFor(dt, C.powerTauMs);
    const aRise = alphaFor(dt, C.floorRiseTauMs);
    const aFall = alphaFor(dt, C.floorFallTauMs);
    const learning = this.floorLearnedMs < C.floorLearnMs;
    let ratio = 0;
    let dominant = -1;
    for (let i = 0; i < REFS; i++) {
      const u = this.filters[i].filter(refs[i] - this.offsets[i]);
      this.x[i] = u / this.scales[i];
      if (!settled) continue;
      const sq = u * u;
      const pw = this.powerPrimed ? this.power[i] + aPow * (sq - this.power[i]) : sq;
      this.power[i] = pw;
      // Piso de reposo de la persona: primero la media del arranque; después
      // sigue al movimiento hacia abajo rápido y hacia arriba muy despacio.
      const fl = this.floor[i];
      this.floor[i] = learning
        ? fl + (sq - fl) / (this.floorCount + 1)
        : fl + (pw < fl ? aFall : aRise) * (pw - fl);
      const r = pw / Math.max(this.floor[i], this.absFloors[i]);
      if (r > ratio) { ratio = r; dominant = i; }
    }
    if (!settled) { this.snap.state = 'WARMING'; return pulse; }
    this.powerPrimed = true;
    if (learning) this.floorCount++;
    this.floorLearnedMs += dt;
    const ready = this.floorLearnedMs >= C.floorLearnMs;
    const activity = ready
      ? Math.min(1, Math.max(0, (ratio - C.activityStart) / (C.activityFull - C.activityStart)))
      : 0;
    this.snap.activity = activity;
    this.snap.dominantReference = activity > 0 && dominant >= 0 ? MOTION_REFERENCE_IDS[dominant] : null;

    // Predicción con los pesos del cuadro anterior (error a priori).
    const n = this.size;
    let predicted = 0;
    for (let i = 0; i < n; i++) predicted += this.w[i] * this.x[i];
    const error = pulse - predicted;

    if (frozen || !Number.isFinite(predicted)) {
      if (!Number.isFinite(predicted)) this.reset();
      this.gain = 0; this.snap.gain = 0; this.snap.state = frozen ? 'FROZEN' : 'WARMING';
      return pulse;
    }

    if (activity > 0) {
      // Beneficio medido solo con movimiento presente.
      const aBen = alphaFor(dt, C.benefitTauMs);
      this.inPower += aBen * (pulse * pulse - this.inPower);
      this.outPower += aBen * (error * error - this.outPower);
      this.adapt(error);
    }

    const removed = this.inPower > 0 ? 1 - this.outPower / this.inPower : 0;
    const trust = this.learned >= C.minLearnedSamples
      ? Math.min(1, Math.max(0, removed / C.fullTrustRemoved))
      : 0;
    this.snap.removedFraction = Math.min(1, Math.max(0, removed));
    this.snap.learnedSamples = this.learned;

    const target = activity * trust;
    this.gain += alphaFor(dt, target > this.gain ? C.gainAttackMs : C.gainReleaseMs) * (target - this.gain);
    if (this.gain < C.minGain) this.gain = target > 0 ? this.gain : 0;
    this.snap.gain = this.gain;
    this.snap.state = this.gain >= C.minGain ? 'CANCELLING' : activity > 0 ? 'LEARNING' : 'IDLE';
    if (this.gain <= 0) return pulse;
    return pulse - this.gain * predicted;
  }

  /** Paso RLS con olvido; la covarianza se reinicia si deja de estar acotada. */
  private adapt(error: number): void {
    const C = MOTION_CANCELLER;
    const n = this.size;
    const { x, w, p, px } = this;
    let denom = C.forgetting;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      const row = i * n;
      for (let j = 0; j < n; j++) acc += p[row + j] * x[j];
      px[i] = acc;
      denom += x[i] * acc;
    }
    if (!(denom > 0) || !Number.isFinite(denom)) { this.resetCovariance(); return; }
    const inv = 1 / denom;
    const invForget = 1 / C.forgetting;
    let trace = 0;
    for (let i = 0; i < n; i++) {
      const k = px[i] * inv;
      w[i] += k * error;
      const row = i * n;
      for (let j = 0; j < n; j++) p[row + j] = (p[row + j] - k * px[j]) * invForget;
      trace += p[row + i];
    }
    this.learned++;
    if (!Number.isFinite(trace) || trace > (n / C.priorPrecision) * C.covarianceCapFactor || trace <= 0) {
      this.resetCovariance();
    }
  }

  private resetCovariance(): void {
    const n = this.size;
    this.p.fill(0);
    const diag = 1 / MOTION_CANCELLER.priorPrecision;
    for (let i = 0; i < n; i++) this.p[i * n + i] = diag;
  }
}
