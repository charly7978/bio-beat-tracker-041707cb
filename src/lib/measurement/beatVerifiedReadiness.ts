/**
 * SEÑAL LISTA VERIFICADA POR LATIDO.
 *
 * Un latido confirmado es una observación independiente; un cuadro de cámara no
 * lo es (muchos cuadros repiten el mismo latido). Por eso la evidencia de que
 * hay pulso real sube con cada INTERVALO entre latidos confirmado y limpio, y
 * baja con cada latido ESPERADO que no llegó. Nada se cuenta en cuadros: el
 * resultado es el mismo a cualquier cadencia de cámara.
 *
 * Definiciones (reloj = timestamp de muestra, en ms):
 * - Cuadro inválido: sin contacto, con óptica inválida, con cambio de tramo
 *   (epoch) o precedido por una pausa mayor que `maxFrameGapMs`.
 * - Intervalo [p0, p1] limpio: ningún cuadro inválido con timestamp >= p0 visto
 *   hasta que se informa p1. Es conservador a propósito: un pico se informa con
 *   retardo, y un cuadro inválido posterior a p1 descarta también ese intervalo;
 *   a cambio, un intervalo con un cuadro inválido dentro NUNCA se acredita.
 * - Latido calificado: en el cuadro en que el detector lo confirma, la señal
 *   cumple los umbrales de calidad de pulso (SQI, perfusión, periodicidad y
 *   movimiento). Un intervalo solo se acredita entre dos latidos calificados:
 *   el detector puede emitir picos fisiológicamente espaciados sobre ruido, y
 *   en las grabaciones reales eso sumaba un 11 % de tiempo "verificado" sin
 *   calidad de pulso.
 * - Período esperado T: mediana de los últimos intervalos acreditados.
 * - Latido ausente n.º k: se carga cuando pasan (k + MISS_GRACE)·T desde el
 *   último latido confirmado.
 *
 * Propiedades que se cumplen por construcción (cada una tiene su prueba):
 * 1. Sin dos intervalos acreditados no hay "verificada".
 * 2. "Verificada" exige que el último latido esté calificado y que no haya
 *    ningún latido ausente pendiente: nunca dura más de (1 + MISS_GRACE)·T
 *    después del último latido calificado.
 * 3. El tiempo útil solo suma entre dos cuadros consecutivos verificados; no
 *    cruza cortes de tramo, pausas de cámara ni cuadros inválidos.
 * 4. Un ritmo irregular pero real no se bloquea: solo necesita más intervalos.
 *
 * Este módulo OBSERVA. No decide qué se muestra ni cuándo cierra la sesión.
 */
import { CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { isPhysiologicalRR } from '@/utils/physio';
import { contactSessionExpired } from './contactSessionPolicy';

const R = VITAL_THRESHOLDS.READINESS;

export const VERIFIED_STATES = ['SEARCHING', 'GATHERING', 'VERIFIED', 'HOLD'] as const;
export type VerifiedState = (typeof VERIFIED_STATES)[number];

export interface BeatEvidenceSample {
  /** Timestamp de muestra del cuadro (misma base que los picos). */
  timestampMs: number;
  /** Dedo apoyado y confirmado en este cuadro. */
  hasContact: boolean;
  /** La muestra de este cuadro es físicamente válida (continuidad, sin movimiento ni recorte). */
  opticsValid: boolean;
  /** Identificador de tramo de señal; un cambio es un corte. */
  epoch: number;
  /** Instante del último latido confirmado por el detector (0 = ninguno). */
  lastPeakMs: number;
  /** La señal de este cuadro cumple los umbrales de calidad de pulso. */
  pulseQuality: boolean;
}

export interface BeatEvidenceReading {
  state: VerifiedState;
  /** `state === 'VERIFIED'`: hay latido reciente y la evidencia está vigente en este cuadro. */
  verified: boolean;
  /** Intervalos limpios netos, entre 0 y EVIDENCE_MAX. */
  evidence: number;
  /** Tiempo acumulado con señal verificada desde el inicio de la sesión (ms). */
  usefulMs: number;
  /** Período esperado entre latidos (ms); 0 sin intervalos acreditados. */
  expectedPeriodMs: number;
  /** El último latido está calificado y no hay ningún latido ausente pendiente. */
  beatFresh: boolean;
}

export class BeatVerifiedReadiness {
  private lastTimestampMs = 0;
  private lastEpoch = 0;
  private hasEpoch = false;
  private lastInvalidMs = Number.NEGATIVE_INFINITY;
  private lastContactMs = 0;
  private prevPeakMs = 0;
  private prevPeakQualified = false;
  private missesCharged = 0;
  private evidence = 0;
  private entered = false;
  private wasVerified = false;
  private usefulMs = 0;
  private expectedPeriodMs = 0;

  private readonly intervals = new Float64Array(R.RHYTHM_WINDOW);
  private readonly sorted = new Float64Array(R.RHYTHM_WINDOW);
  private intervalCount = 0;
  private intervalHead = 0;
  private lastInterval = 0;
  private previousInterval = 0;

  private readonly reading: BeatEvidenceReading = {
    state: 'SEARCHING', verified: false, evidence: 0, usefulMs: 0, expectedPeriodMs: 0, beatFresh: false,
  };

  /** Inicio de una sesión nueva: borra también el tiempo útil. */
  reset(): void {
    this.lastTimestampMs = 0;
    this.lastEpoch = 0;
    this.hasEpoch = false;
    this.lastInvalidMs = Number.NEGATIVE_INFINITY;
    this.lastContactMs = 0;
    this.usefulMs = 0;
    this.wasVerified = false;
    this.clearRhythm();
    this.publish('SEARCHING', false, false);
  }

  /** Última lectura publicada (el mismo objeto que devuelve `observe`). */
  current(): BeatEvidenceReading { return this.reading; }

  /** Devuelve siempre el mismo objeto; copiarlo si hay que conservarlo. */
  observe(sample: BeatEvidenceSample): BeatEvidenceReading {
    const t = sample.timestampMs;
    // Un cuadro sin reloj válido o que no avanza no es una observación nueva.
    if (!Number.isFinite(t) || t <= this.lastTimestampMs) return this.reading;
    const dt = this.lastTimestampMs > 0 ? t - this.lastTimestampMs : 0;
    this.lastTimestampMs = t;

    const gap = dt > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs;
    const epochChanged = this.hasEpoch && sample.epoch !== this.lastEpoch;
    this.lastEpoch = sample.epoch;
    this.hasEpoch = true;
    const frameValid = sample.hasContact && sample.opticsValid && !gap && !epochChanged;
    // Una pausa no fue observada: marcarla con el cuadro que la cierra cubre todo el hueco.
    if (!frameValid) this.lastInvalidMs = t;

    if (sample.hasContact) {
      this.lastContactMs = t;
    } else if (contactSessionExpired(this.lastContactMs, t)) {
      // El dedo se retiró de verdad: el ritmo aprendido ya no describe nada.
      this.clearRhythm();
    }

    const peak = sample.lastPeakMs;
    // Un pico "futuro" respecto del cuadro que lo informa no puede ser una medición.
    if (Number.isFinite(peak) && peak > this.prevPeakMs && peak <= t) {
      if (this.prevPeakMs > 0) {
        const interval = peak - this.prevPeakMs;
        const clean = this.lastInvalidMs < this.prevPeakMs;
        const qualified = this.prevPeakQualified && sample.pulseQuality;
        if (clean && qualified && isPhysiologicalRR(interval)) {
          this.creditInterval(interval);
          if (this.evidence < R.EVIDENCE_MAX) this.evidence++;
        } else if (this.evidence > 0) {
          this.evidence--;
        }
      }
      this.prevPeakMs = peak;
      this.prevPeakQualified = sample.pulseQuality;
      this.missesCharged = 0;
    }

    const period = this.expectedPeriodMs;
    if (period > 0 && this.prevPeakMs > 0) {
      const due = Math.floor((t - this.prevPeakMs) / period - R.MISS_GRACE);
      if (due > this.missesCharged) {
        this.evidence = Math.max(0, this.evidence - (due - this.missesCharged));
        this.missesCharged = due;
      }
    }

    if (this.evidence === 0) {
      this.entered = false;
    } else if (!this.entered && this.intervalCount >= 2) {
      const needed = this.isIrregular() ? R.ENTER_INTERVALS_IRREGULAR : R.ENTER_INTERVALS;
      if (this.evidence >= needed) this.entered = true;
    }

    const beatFresh = period > 0 && this.prevPeakMs > 0 && this.prevPeakQualified && this.missesCharged === 0;
    const verified = this.entered && frameValid && beatFresh;
    // Dos cuadros verificados consecutivos: `frameValid` garantiza dt <= maxFrameGapMs
    // y el mismo tramo, así que el tiempo útil nunca cruza un corte.
    if (verified && this.wasVerified) this.usefulMs += dt;
    this.wasVerified = verified;

    const state: VerifiedState = verified ? 'VERIFIED'
      : this.entered ? 'HOLD'
        : sample.hasContact ? 'GATHERING' : 'SEARCHING';
    return this.publish(state, verified, beatFresh);
  }

  private publish(state: VerifiedState, verified: boolean, beatFresh: boolean): BeatEvidenceReading {
    const r = this.reading;
    r.state = state;
    r.verified = verified;
    r.evidence = this.evidence;
    r.usefulMs = this.usefulMs;
    r.expectedPeriodMs = this.expectedPeriodMs;
    r.beatFresh = beatFresh;
    return r;
  }

  private clearRhythm(): void {
    this.prevPeakMs = 0;
    this.prevPeakQualified = false;
    this.missesCharged = 0;
    this.evidence = 0;
    this.entered = false;
    this.expectedPeriodMs = 0;
    this.intervalCount = 0;
    this.intervalHead = 0;
    this.lastInterval = 0;
    this.previousInterval = 0;
  }

  private creditInterval(interval: number): void {
    const size = this.intervals.length;
    this.intervals[this.intervalHead] = interval;
    this.intervalHead = (this.intervalHead + 1) % size;
    if (this.intervalCount < size) this.intervalCount++;
    this.previousInterval = this.lastInterval;
    this.lastInterval = interval;

    // Mediana sin reservar memoria: los huecos van al final como +Infinity.
    const n = this.intervalCount;
    const sorted = this.sorted;
    for (let i = 0; i < size; i++) sorted[i] = i < n ? this.intervals[i] : Number.POSITIVE_INFINITY;
    sorted.sort();
    this.expectedPeriodMs = n % 2 === 1 ? sorted[n >> 1] : (sorted[(n >> 1) - 1] + sorted[n >> 1]) / 2;
  }

  private isIrregular(): boolean {
    const a = this.lastInterval;
    const b = this.previousInterval;
    if (!(a > 0) || !(b > 0)) return true;
    return Math.abs(a - b) > R.IRREGULAR_FRACTION * (a + b) * 0.5;
  }
}
