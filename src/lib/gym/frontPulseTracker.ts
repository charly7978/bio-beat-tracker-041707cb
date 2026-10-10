/**
 * Seguimiento de pulso frontal (modo gym / rPPG).
 *
 * Extraído de `frontPreview.ts` SIN cambios de comportamiento. Acepta latidos
 * reales y estima la cadencia por mediana de intervalos RR (robusta a un latido
 * espurio aislado). Todo lo que entra se valida contra el rango fisiológico
 * 30–220 bpm (RR 273–2000 ms): lo inválido se rechaza con motivo, nunca se
 * corrige en silencio.
 *
 * Evidencia: HR humana 30–220 bpm; RR derivado 60000/bpm.
 */

/** Rango fisiológico de validez (bpm). Fuera de aquí se rechaza. */
export const FRONT_PULSE_BPM_MIN = 30;
export const FRONT_PULSE_BPM_MAX = 220;

/** Intervalo RR fisiológico derivado (ms): 220 bpm → 273 ms, 30 bpm → 2000 ms. */
export const FRONT_RR_MIN_MS = Math.round(60000 / FRONT_PULSE_BPM_MAX);
export const FRONT_RR_MAX_MS = Math.round(60000 / FRONT_PULSE_BPM_MIN);

export interface PulseTrackResult {
  accepted: boolean;
  reason: string;
}

/**
 * Seguimiento de pulso frontal: acepta latidos reales y estima la cadencia
 * por mediana de intervalos RR. Todo lo que entra se valida:
 *  - bpm 30–220, finito;
 *  - marcas temporales monótonas y positivas;
 *  - intervalos RR 273–2000 ms (derivados del rango fisiológico).
 * Lo inválido se rechaza con motivo, nunca se corrige en silencio.
 */
export class FrontPulseTracker {
  private beats: number[] = [];
  private intervals: number[] = [];
  private lastBpm = 0;
  private readonly maxBeats: number;

  constructor(maxBeats = 12) {
    this.maxBeats = Math.max(4, Math.min(32, Math.floor(maxBeats)));
  }

  pushBeat(beatMs: number, bpm: number): PulseTrackResult {
    if (!Number.isFinite(beatMs) || beatMs <= 0) {
      return { accepted: false, reason: 'marca temporal no creíble: se descarta' };
    }
    if (!Number.isFinite(bpm) || bpm < FRONT_PULSE_BPM_MIN || bpm > FRONT_PULSE_BPM_MAX) {
      return { accepted: false, reason: `pulso ${String(bpm)} fuera de 30–220: se rechaza` };
    }
    const n = this.beats.length;
    if (n > 0) {
      const prev = this.beats[n - 1];
      if (beatMs <= prev) {
        return { accepted: false, reason: 'marca no monótona: se descarta' };
      }
      const rr = beatMs - prev;
      if (rr < FRONT_RR_MIN_MS || rr > FRONT_RR_MAX_MS) {
        return { accepted: false, reason: `RR ${Math.round(rr)} ms fuera de rango: se descarta` };
      }
      this.intervals.push(rr);
      if (this.intervals.length > this.maxBeats) this.intervals.shift();
    }
    this.beats.push(beatMs);
    if (this.beats.length > this.maxBeats) this.beats.shift();
    this.lastBpm = bpm;
    return { accepted: true, reason: 'latido real rastreado' };
  }

  /** Cadencia por mediana de RR (robusta a un latido espurio aislado). */
  getTrackedBpm(): number {
    if (this.intervals.length === 0) return this.lastBpm;
    const sorted = [...this.intervals].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 1
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
    if (median <= 0) return 0;
    const bpm = 60000 / median;
    if (!Number.isFinite(bpm) || bpm < FRONT_PULSE_BPM_MIN || bpm > FRONT_PULSE_BPM_MAX) return 0;
    return bpm;
  }

  getCount(): number {
    return this.beats.length;
  }

  getLastBeatMs(): number {
    return this.beats.length > 0 ? this.beats[this.beats.length - 1] : 0;
  }

  reset(): void {
    this.beats = [];
    this.intervals = [];
    this.lastBpm = 0;
  }
}
