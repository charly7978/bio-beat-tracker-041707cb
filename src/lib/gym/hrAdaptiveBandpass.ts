/**
 * PASA-BANDA ADAPTATIVO A HR REAL (modo frontal / rPPG).
 *
 * Biquad RBJ pasa-banda con centro f0 = HR_medido/60 (ganancia pico 0 dB
 * constante) y Q ≈ 0.9: sigue al pulso real en vez de imponer una banda fija
 * 0.5–4.5 Hz. Con HR = 72 lpm la banda efectiva (~0.6–2.4 Hz) rechaza mejor
 * la respiración (<0.5 Hz) y el ruido HF que la banda fija, sin estrechar el
 * filtro morfológico (ese se conserva ancho: estrecharlo amortiguaría la
 * muesca dicrota y dispararía el retardo de grupo — Sci. Rep. 2024).
 *
 * Solo path gym (el trasero conserva su bandpass fijo: sin cambios traseros).
 * Sin HR válido: centro nominal 1.2 Hz (72 lpm). Re-sintonía con histéresis
 * (Δf0 > 0.08 Hz ≈ 5 lpm) + reset de estados para evitar transitorios.
 * Coeficientes expuestos para la compensación numérica de retardo de grupo.
 *
 * Referencia de coeficientes: Bristow-Johnson, "Cookbook formulae for audio
 * EQ biquad filter coefficients" (pasa-banda, ganancia pico constante).
 */

import { clamp } from '../../utils/math';

export interface HrAdaptiveBandpassConfig {
  readonly q?: number;
  /** Histéresis de re-sintonía en Hz (≈5 lpm por defecto). */
  readonly retuneHz?: number;
  /** Centro nominal sin HR (Hz). */
  readonly nominalHz?: number;
}

/** Biquad con a0 = 1 (forma normalizada). */
export interface NormalizedBiquad {
  readonly b: readonly [number, number, number];
  readonly a: readonly [number, number, number];
}

const MIN_BPM = 30;
const MAX_BPM = 220;
const MIN_F0_HZ = 0.5;
const MAX_F0_HZ = 3.5;

export class HrAdaptiveBandpass {
  private readonly q: number;
  private readonly retuneHz: number;
  private readonly nominalHz: number;

  private sampleRate: number;
  private centerHz: number;
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private tuned = false;

  constructor(sampleRate = 30, config: HrAdaptiveBandpassConfig = {}) {
    this.q = config.q ?? 0.9;
    this.retuneHz = config.retuneHz ?? 0.08;
    this.nominalHz = config.nominalHz ?? 1.2;
    this.sampleRate = sampleRate > 0 ? sampleRate : 30;
    this.centerHz = this.nominalHz;
    this.computeCoefficients();
  }

  /** Frecuencia central actual (Hz, diagnóstico). */
  getCenterHz(): number {
    return this.centerHz;
  }

  /** Coeficientes vigentes (a0 = 1) para cómputo de retardo de grupo. */
  getBiquad(): NormalizedBiquad {
    return {
      b: [this.b0, this.b1, this.b2],
      a: [1, this.a1, this.a2],
    };
  }

  setSampleRate(fs: number): void {
    const rate = Number.isFinite(fs) && fs > 0 ? fs : this.sampleRate;
    if (Math.abs(rate - this.sampleRate) < 1e-9) return;
    this.sampleRate = rate;
    this.computeCoefficients();
    // Estados de la sintonía vieja con coeficientes nuevos = transitorio que
    // contaminaría picos: se limpian (igual que en re-sintonía por HR).
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  /**
   * Sintoniza al HR real medido (bpm). bpm inválido ⇒ conserva el centro
   * vigente (nominal al arrancar). Devuelve true si re-sintonizó.
   */
  setReferenceBpm(bpm: number): boolean {
    const target =
      Number.isFinite(bpm) && bpm >= MIN_BPM && bpm <= MAX_BPM
        ? clamp(bpm / 60, MIN_F0_HZ, MAX_F0_HZ)
        : this.centerHz;
    if (!this.tuned || Math.abs(target - this.centerHz) > this.retuneHz) {
      this.centerHz = target;
      this.computeCoefficients();
      // Reset de estados: re-sintonizar sin limpiar deja un transitorio de
      // la respuesta anterior que contaminaría los picos en vivo.
      this.x1 = 0;
      this.x2 = 0;
      this.y1 = 0;
      this.y2 = 0;
      this.tuned = true;
      return true;
    }
    return false;
  }

  filter(x: number): number {
    if (!Number.isFinite(x)) return 0;
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
      - this.a1 * this.y1 - this.a2 * this.y2;
    if (!Number.isFinite(y) || Math.abs(y) > 1e10) {
      // Blowup: contención total (los estados grandes retenidos regenerarían
      // la inestabilidad en el siguiente filter si solo se limpiara y1).
      this.x1 = 0;
      this.x2 = 0;
      this.y1 = 0;
      this.y2 = 0;
      return 0;
    }
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return this.y1;
  }

  reset(): void {
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
    this.tuned = false;
    this.centerHz = this.nominalHz;
    this.computeCoefficients();
  }

  private computeCoefficients(): void {
    const w0 = (2 * Math.PI * this.centerHz) / this.sampleRate;
    if (!(w0 > 0) || w0 >= Math.PI) {
      // Fuera de rango (inalcanzable con los clamps 0.5–3.5 Hz / fs ≥ 15):
      // pass-through en vez de silencio permanente (salida ≡ 0 sin error).
      this.b0 = 1;
      this.b1 = 0;
      this.b2 = 0;
      this.a1 = 0;
      this.a2 = 0;
      return;
    }
    const alpha = Math.sin(w0) / (2 * this.q);
    const cosW0 = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cosW0) / a0;
    this.a2 = (1 - alpha) / a0;
  }
}
