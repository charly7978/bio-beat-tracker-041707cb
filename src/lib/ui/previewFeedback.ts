import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

/**
 * Retroalimentación visual de la ventana de cámara.
 *
 * Dos piezas puras (sin DOM ni reloj propio), alimentadas sólo con picos que
 * el detector ya confirmó:
 *  - `PreviewStage`: amplía la ventana mientras se coloca el dedo y la repliega
 *    cuando la señal ya se está capturando.
 *  - `PulseFeedbackTracker`: destello por latido cuya duración se adapta al
 *    ritmo medido, y una onda de seguimiento que nace en el instante real del
 *    pico. Sin pico recibido no hay animación: no existe oscilador interno.
 */
export const PREVIEW_FEEDBACK = {
  /** Duración del destello cuando todavía no hay ritmo medido (ms). */
  flashDefaultMs: 230,
  flashMinMs: 180,
  flashMaxMs: 420,
  /** Fracción del período ocupada por el destello: nunca se pisa con el siguiente. */
  flashPeriodFraction: 0.36,
  /** Intervalos recientes usados para el período y la latencia. */
  window: 8,
  /** Intervalos consecutivos necesarios para declarar el ritmo seguido. */
  lockMinIntervals: 3,
  /** Dispersión relativa máxima (MAD / mediana) para seguir el ritmo. */
  lockMaxSpread: 0.15,
  /** La onda se apaga si el siguiente latido se demora más que esta fracción del período. */
  rippleOverdue: 1.25,
  /** Un pico entregado después del sello del cuadro en curso se pinta en ese mismo cuadro. */
  sameFrameToleranceMs: 34,
  /** Antigüedad máxima creíble de un pico respecto de su entrega. */
  maxPeakAgeMs: 1500,
  stage: {
    /** Tiempo sostenido de captura antes de replegar la ventana. */
    retractAfterMs: 220,
    /** Tiempo sostenido de colocación antes de volver a ampliarla. */
    expandAfterMs: 260,
    tauMs: 150,
  },
} as const;

const RR_MIN_MS = VITAL_THRESHOLDS.HR.PHYSIOLOGICAL_RR_MIN_MS;
const RR_MAX_MS = VITAL_THRESHOLDS.HR.PHYSIOLOGICAL_RR_MAX_MS;

/** Ampliación [0..1] de la ventana, con histéresis para que no bombee entre fases. */
export class PreviewStage {
  private value = 0;
  private target = 0;
  private pendingMs = 0;
  private fresh = true;

  /** `placing`: la persona todavía está apoyando o corrigiendo el dedo. */
  update(placing: boolean, dtMs: number, instant = false): number {
    const want = placing ? 1 : 0;
    if (this.fresh && placing) {
      // Primera colocación de la sesión: se amplía sin demora.
      this.target = 1;
      this.fresh = false;
    }
    if (want !== this.target) {
      this.pendingMs += dtMs;
      const hold = want ? PREVIEW_FEEDBACK.stage.expandAfterMs : PREVIEW_FEEDBACK.stage.retractAfterMs;
      if (this.pendingMs >= hold) {
        this.target = want;
        this.pendingMs = 0;
      }
    } else {
      this.pendingMs = 0;
    }
    this.value = instant
      ? this.target
      : this.value + (this.target - this.value) * (1 - Math.exp(-dtMs / PREVIEW_FEEDBACK.stage.tauMs));
    return this.value;
  }

  reset(): void {
    this.value = 0;
    this.target = 0;
    this.pendingMs = 0;
    this.fresh = true;
  }
}

export interface PulseFeedbackFrame {
  /** Destello del latido [0..1]. */
  envelope: number;
  /** Avance de la onda de seguimiento [0..1]: 1 = momento en que se espera el próximo latido. */
  ripple: number;
  /** Opacidad de la onda [0..1]; 0 si el ritmo no se sigue. */
  rippleAlpha: number;
  /** El ritmo reciente es regular y la onda lo acompaña. */
  locked: boolean;
  /** Mediana de los intervalos recientes (ms); 0 sin ritmo medido. */
  periodMs: number;
  /** Mediana de la demora entre el pico real y su entrega a la pantalla (ms). */
  latencyMs: number;
}

export function createPulseFeedbackFrame(): PulseFeedbackFrame {
  return { envelope: 0, ripple: 0, rippleAlpha: 0, locked: false, periodMs: 0, latencyMs: 0 };
}

function median(values: Float32Array, count: number, scratch: Float32Array): number {
  if (count <= 0) return 0;
  for (let i = 0; i < count; i++) scratch[i] = values[i];
  const sorted = scratch.subarray(0, count).sort();
  const mid = count >> 1;
  return count % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export class PulseFeedbackTracker {
  private readonly rr = new Float32Array(PREVIEW_FEEDBACK.window);
  private readonly latencies = new Float32Array(PREVIEW_FEEDBACK.window);
  private readonly scratch = new Float32Array(PREVIEW_FEEDBACK.window);
  private readonly deviations = new Float32Array(PREVIEW_FEEDBACK.window);
  private rrCount = 0;
  private rrHead = 0;
  private latencyCount = 0;
  private latencyHead = 0;
  private peakAt = -Infinity;
  private shownAt = -Infinity;
  private visible = false;
  private periodMs = 0;
  private spread = Infinity;
  private latencyMs = 0;

  /**
   * @param peakMs instante de muestra del pico (reloj del cuadro de cámara).
   * @param receivedMs instante en que el pico llegó a la pantalla (mismo reloj).
   */
  onBeat(peakMs: number, receivedMs: number): void {
    if (!Number.isFinite(receivedMs)) return;
    const age = receivedMs - peakMs;
    const peak = Number.isFinite(age) && age >= 0 && age <= PREVIEW_FEEDBACK.maxPeakAgeMs
      ? peakMs
      : receivedMs;
    const interval = peak - this.peakAt;
    // Doble detección del mismo latido o pico fuera de orden: no re-dispara.
    if (interval < RR_MIN_MS) return;

    if (interval <= RR_MAX_MS) {
      this.rr[this.rrHead] = interval;
      this.rrHead = (this.rrHead + 1) % this.rr.length;
      if (this.rrCount < this.rr.length) this.rrCount++;
    } else {
      // Pausa larga (o primer latido): el ritmo anterior ya no describe este tramo.
      this.rrCount = 0;
      this.rrHead = 0;
    }
    this.latencies[this.latencyHead] = receivedMs - peak;
    this.latencyHead = (this.latencyHead + 1) % this.latencies.length;
    if (this.latencyCount < this.latencies.length) this.latencyCount++;

    this.periodMs = median(this.rr, this.rrCount, this.scratch);
    if (this.rrCount > 0 && this.periodMs > 0) {
      for (let i = 0; i < this.rrCount; i++) this.deviations[i] = Math.abs(this.rr[i] - this.periodMs);
      this.spread = median(this.deviations, this.rrCount, this.scratch) / this.periodMs;
    } else {
      this.spread = Infinity;
    }
    this.latencyMs = median(this.latencies, this.latencyCount, this.scratch);
    this.peakAt = peak;
    this.shownAt = receivedMs;
    this.visible = true;
  }

  /** Apaga la animación (señal no verificada) sin olvidar el ritmo aprendido. */
  blank(): void {
    this.visible = false;
    this.shownAt = -Infinity;
  }

  reset(): void {
    this.blank();
    this.rrCount = this.rrHead = this.latencyCount = this.latencyHead = 0;
    this.peakAt = -Infinity;
    this.periodMs = 0;
    this.spread = Infinity;
    this.latencyMs = 0;
  }

  /** Duración del destello para el ritmo actual (ms). */
  flashMs(): number {
    if (this.periodMs <= 0) return PREVIEW_FEEDBACK.flashDefaultMs;
    const scaled = this.periodMs * PREVIEW_FEEDBACK.flashPeriodFraction;
    return Math.min(PREVIEW_FEEDBACK.flashMaxMs, Math.max(PREVIEW_FEEDBACK.flashMinMs, scaled));
  }

  /** Estado de la animación para un cuadro de pantalla; escribe en `out` sin asignar. */
  sample(frameMs: number, out: PulseFeedbackFrame): PulseFeedbackFrame {
    const locked = this.rrCount >= PREVIEW_FEEDBACK.lockMinIntervals
      && this.spread <= PREVIEW_FEEDBACK.lockMaxSpread;
    out.locked = locked;
    out.periodMs = this.periodMs;
    out.latencyMs = this.latencyMs;
    out.envelope = 0;
    out.ripple = 0;
    out.rippleAlpha = 0;
    if (!this.visible || !Number.isFinite(frameMs)) return out;

    let age = frameMs - this.shownAt;
    if (age < 0 && age >= -PREVIEW_FEEDBACK.sameFrameToleranceMs) age = 0;
    const flash = this.flashMs();
    if (age >= 0 && age < flash) {
      const remaining = 1 - age / flash;
      out.envelope = remaining * remaining;
    }

    if (locked) {
      // La onda cuenta el tiempo desde el pico REAL, no desde su entrega: la
      // demora de detección ya está descontada cuando aparece.
      const since = Math.max(0, frameMs - this.peakAt);
      const progress = since / this.periodMs;
      if (progress < PREVIEW_FEEDBACK.rippleOverdue) {
        out.ripple = Math.min(1, progress);
        out.rippleAlpha = progress <= 1
          ? 1 - 0.65 * progress
          : 0.35 * (1 - (progress - 1) / (PREVIEW_FEEDBACK.rippleOverdue - 1));
      }
    }
    return out;
  }
}
