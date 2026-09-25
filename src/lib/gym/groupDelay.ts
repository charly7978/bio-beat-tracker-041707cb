/**
 * COMPENSACIÓN DE RETARDO DE GRUPO PARA TEMPORIZACIÓN DE PICOS (modo frontal).
 *
 * Fundamento: los IIR causales del path de detección desplazan los picos en
 * el tiempo (retardos de decenas de ms a la frecuencia del pulso; el retardo
 * depende no-linealmente de la frecuencia — Liu et al. 2021; Sci. Rep. 2024).
 * Como el retardo a la frecuencia del pulso crece al bajar el HR, se evalúa
 * a f = HR_real/60 y se resta de los timestamps de pico (los intervalos RR,
 * al ser diferencias, son invariantes ante offset constante; la corrección
 * endereza la alineación absoluta y el borde vivo de emisión).
 *
 * Alcance exacto (verificado, sin sobredimensionar):
 *  - COMPENSADOS: notch de cadencia + pasa-banda adaptativo del path de
 *    picos gym (biquads vivos, τg numérico por respuesta en frecuencia).
 *  - CERO retardo por construcción: el Hampel (`hampel1D`) y las medias
 *    móviles (`slidingMA`) del detector Elgendi son CENTRADOS (ventanas
 *    simétricas i±half) y los picos se localizan sobre timestamps
 *    preservados: no aportan desplazamiento sistemático.
 *  - NO compensado (documentado, fuera del camino de picos): `HampelOnline`
 *    y `RunningMean` del splitter son CAUSALES (pasado+presente) pero viven
 *    en las ramas de morfología/SpO2/arritmia del splitter, que NO alimentan
 *    la detección de picos de HBP (usa la rama directa `enhanced`).
 *  - RESIDUOS documentados (no compensados): estabilizador edge-preserving
 *    (<1 muestra típico) y AGC (ganancia sin memoria: retardo cero).
 * `medianDelayMs`/`setExtraMs` son utilidades exactas y probadas para etapas
 * de mediana CAUSALES si el path las incorpora en el futuro; hoy ninguna
 * etapa causal de mediana alimenta la temporización de picos.
 *
 * Cómputo O(etapas), throttled por el llamador; evaluación O(1). La fase de
 * diferenciación no aloca en el camino caliente (el llamador memoiza).
 */

export interface BiquadStage {
  /** Numerador [b0, b1, b2]. */
  readonly b: readonly [number, number, number];
  /** Denominador [a0, a1, a2] con a0 = 1. */
  readonly a: readonly [number, number, number];
}

/** Fase (rad, desenvolvida localmente) de un biquad en w rad/muestra. */
function biquadPhase(b: BiquadStage['b'], a: BiquadStage['a'], w: number): number {
  const cw = Math.cos(w);
  const cw2 = Math.cos(2 * w);
  const sw = Math.sin(w);
  const sw2 = Math.sin(2 * w);
  const numR = b[0] + b[1] * cw + b[2] * cw2;
  const numI = -(b[1] * sw + b[2] * sw2);
  const denR = a[0] + a[1] * cw + a[2] * cw2;
  const denI = -(a[1] * sw + a[2] * sw2);
  return Math.atan2(numI, numR) - Math.atan2(denI, denR);
}

/**
 * Retardo de grupo (ms) de una cascada de biquads a fHz, por diferencias
 * centradas de la fase total: τg = −dφ/dω. Paso relativo 0.1% (compromiso
 * entre ruido numérico y linealidad local).
 *
 * Limitación documentada: exactamente sobre un cero de transmisión (p. ej.
 * el centro de un notch) la fase es singular y el valor carece de sentido;
 * en producción no ocurre (el notch de cadencia nunca se sintoniza a <0.18 Hz
 * del HR, y la evaluación es siempre a f = HR_real).
 */
export function estimateGroupDelayMs(
  stages: readonly BiquadStage[],
  sampleRateHz: number,
  fHz: number,
): number {
  if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) return 0;
  if (!Number.isFinite(fHz) || fHz <= 0 || fHz >= sampleRateHz / 2) return 0;
  if (stages.length === 0) return 0;
  const w = (2 * Math.PI * fHz) / sampleRateHz;
  const dw = Math.max(w * 1e-3, 1e-6);
  const w0 = Math.min(Math.max(w - dw, 1e-9), Math.PI - 1e-9);
  const w1 = Math.min(Math.max(w + dw, 1e-9), Math.PI - 1e-9);
  if (!(w1 > w0)) return 0;
  let p0 = 0;
  let p1 = 0;
  for (const s of stages) {
    p0 += biquadPhase(s.b, s.a, w0);
    p1 += biquadPhase(s.b, s.a, w1);
  }
  let dphi = p1 - p0;
  // Desenvuelve el salto ±π de atan2 en la ventana de diferenciación.
  if (dphi > Math.PI) dphi -= 2 * Math.PI;
  else if (dphi < -Math.PI) dphi += 2 * Math.PI;
  const tauSamples = -dphi / (w1 - w0);
  if (!Number.isFinite(tauSamples)) return 0;
  return Math.max(0, (tauSamples / sampleRateHz) * 1000);
}

/** Retardo exacto de un filtro de mediana/Hampel de W muestras (ms). */
export function medianDelayMs(windowLength: number, sampleRateHz: number): number {
  if (!Number.isFinite(windowLength) || windowLength < 1) return 0;
  if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) return 0;
  return ((windowLength - 1) / 2 / sampleRateHz) * 1000;
}

/** Techo de seguridad de la corrección total (ms). */
export const MAX_TIMING_CORRECTION_MS = 500;
/** Frecuencia nominal (Hz) cuando aún no hay HR real (≈72 lpm). */
export const NOMINAL_HR_HZ = 1.2;

/**
 * Corrector de temporización del path gym: combina notch (biquad vivo) +
 * pasa-banda adaptativo (biquad vivo) + extras exactos (medianas). Evaluado
 * SIEMPRE a la frecuencia del HR real medido.
 */
export class GymTimingCorrector {
  private notch: BiquadStage | null = null;
  private bandpass: BiquadStage | null = null;
  private extraMs = 0;

  /** Biquad notch vigente (null = bypass ⇒ retardo cero). */
  setNotch(stage: BiquadStage | null): void {
    this.notch = stage;
  }

  /** Biquad pasa-banda adaptativo vigente. */
  setBandpass(stage: BiquadStage): void {
    this.bandpass = stage;
  }

  /** Términos exactos adicionales (medianas/Hampel del path de picos). */
  setExtraMs(ms: number): void {
    this.extraMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  }

  reset(): void {
    this.notch = null;
    this.bandpass = null;
    this.extraMs = 0;
  }

  /**
   * Corrección total (ms) evaluada a fHrHz. Clamp [0, 500]: una corrección
   * mayor indicaría configuración degenerada, no fisiología.
   */
  correctionMs(fHrHz: number, sampleRateHz: number): number {
    const f = Number.isFinite(fHrHz) && fHrHz > 0 ? fHrHz : NOMINAL_HR_HZ;
    const stages: BiquadStage[] = [];
    if (this.notch) stages.push(this.notch);
    if (this.bandpass) stages.push(this.bandpass);
    const iir = estimateGroupDelayMs(stages, sampleRateHz, f);
    const total = iir + this.extraMs;
    if (!Number.isFinite(total) || total <= 0) return 0;
    return Math.min(total, MAX_TIMING_CORRECTION_MS);
  }
}
