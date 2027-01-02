/**
 * ACUERDO DE COLOCACIÓN — la guía del dedo como contrato de una sola vez.
 *
 * La guía le pide al usuario UNA cosa: cubrir la cámara. En cuanto el dedo
 * cumple (lente sellada, señal ya verificada, o un plazo corto con el dedo
 * apoyado), la colocación queda ACEPTADA y la guía se calla: a partir de ahí
 * el trabajo es de la app (ROI adaptativa, exposición, cancelador), no del
 * usuario. Un dedo corrido que entrega señal no se corrige nunca.
 *
 * Después de aceptar sólo existen dos motivos para volver a hablar:
 *  - el dedo se retiró de verdad (ausencia sostenida, no un microcorte);
 *  - pasó un tiempo largo SIN señal verificada: se da UNA indicación, la
 *    causa física más probable, que se sostiene un mínimo para no parpadear
 *    y desaparece en el instante en que la señal vuelve.
 *
 * Es presentación pura: avanza por tiempo (no por cuadros) y no toca ninguna
 * medida ni compuerta del pipeline.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { PressureVerdict } from '@/lib/finger/fingerPlacementEvidence';

const G = VITAL_THRESHOLDS.PLACEMENT.GUIDE;
const { COVER_GOOD } = VITAL_THRESHOLDS.PRESSURE;
const { STILL_MIN } = VITAL_THRESHOLDS.PLACEMENT;

export type PlacementCue = 'COVER' | 'SOFTER' | 'FIRMER' | 'REST_HAND' | 'RESEAT';
export type PlacementGuideStage = 'ENTRY' | 'ACCEPTED';

export interface PlacementGuideDecision {
  stage: PlacementGuideStage;
  /** Única indicación vigente; `undefined` = la guía no pide nada. */
  cue?: PlacementCue;
}

export interface PlacementGuideSample {
  /** Hay tejido sobre la lente. */
  hasFinger: boolean;
  /** Sellado óptico [0..1]. */
  seal: number;
  /** Señal verificada con latido real reciente. */
  verified: boolean;
  pressure: PressureVerdict;
  /** Quietud [0..1], 1 = quieto. */
  stillness: number;
}

/** Decisión sin memoria: lo que vale en el primer cuadro de un contacto. */
export function entryPlacementDecision(sample: PlacementGuideSample): PlacementGuideDecision {
  return {
    stage: sample.hasFinger && (sample.verified || sample.seal >= COVER_GOOD) ? 'ACCEPTED' : 'ENTRY',
  };
}

/** Causa física más probable de que no haya señal, o `undefined` si no hay una clara. */
function probableCue(sample: PlacementGuideSample): PlacementCue | undefined {
  if (sample.seal < G.COVER_CUE_SEAL) return 'COVER';
  if (sample.pressure === 'HEAVY') return 'SOFTER';
  if (sample.stillness < STILL_MIN) return 'REST_HAND';
  if (sample.pressure === 'LIGHT') return 'FIRMER';
  return undefined;
}

export class PlacementGuide {
  private accepted = false;
  private fingerSince = -Infinity;
  private sealedSince = -Infinity;
  private absentSince = -Infinity;
  private usefulAt = -Infinity;
  private cue: PlacementCue | undefined;
  private cueAt = -Infinity;
  private readonly out: PlacementGuideDecision = { stage: 'ENTRY', cue: undefined };

  reset(): void {
    this.accepted = false;
    this.fingerSince = this.sealedSince = this.absentSince = this.usefulAt = this.cueAt = -Infinity;
    this.cue = undefined;
  }

  /** Avanza con el reloj del cuadro de pantalla; devuelve un objeto reutilizado. */
  update(sample: PlacementGuideSample, nowMs: number): PlacementGuideDecision {
    const out = this.out;
    if (!Number.isFinite(nowMs)) return out;

    if (!sample.hasFinger) {
      if (this.absentSince === -Infinity) this.absentSince = nowMs;
      // Un microcorte no deshace el acuerdo; una ausencia real sí.
      if (!this.accepted || nowMs - this.absentSince >= G.RELEASE_MS) this.reset();
      this.fingerSince = this.sealedSince = -Infinity;
      out.stage = this.accepted ? 'ACCEPTED' : 'ENTRY';
      out.cue = this.cue;
      return out;
    }
    this.absentSince = -Infinity;
    if (this.fingerSince === -Infinity) this.fingerSince = nowMs;

    if (!this.accepted) {
      if (sample.seal >= COVER_GOOD) {
        if (this.sealedSince === -Infinity) this.sealedSince = nowMs;
      } else {
        this.sealedSince = -Infinity;
      }
      this.accepted = sample.verified
        || (this.sealedSince !== -Infinity && nowMs - this.sealedSince >= G.ACCEPT_MS)
        || nowMs - this.fingerSince >= G.ENTRY_MAX_MS;
      if (this.accepted) this.usefulAt = nowMs;
    }
    if (!this.accepted) {
      out.stage = 'ENTRY';
      out.cue = undefined;
      return out;
    }

    if (sample.verified) {
      this.usefulAt = nowMs;
      this.cue = undefined;
      this.cueAt = -Infinity;
    } else {
      const silentMs = nowMs - this.usefulAt;
      const mayChange = this.cue === undefined || nowMs - this.cueAt >= G.CUE_HOLD_MS;
      if (silentMs >= G.CUE_AFTER_MS && mayChange) {
        const next = probableCue(sample) ?? (silentMs >= G.RESEAT_AFTER_MS ? 'RESEAT' : undefined);
        if (next !== this.cue) {
          this.cue = next;
          this.cueAt = next === undefined ? -Infinity : nowMs;
        }
      }
    }
    out.stage = 'ACCEPTED';
    out.cue = this.cue;
    return out;
  }
}
