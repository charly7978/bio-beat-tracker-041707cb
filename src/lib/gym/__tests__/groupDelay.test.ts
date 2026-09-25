import { describe, expect, it } from 'vitest';
import {
  GymTimingCorrector,
  MAX_TIMING_CORRECTION_MS,
  estimateGroupDelayMs,
  medianDelayMs,
  type BiquadStage,
} from '../groupDelay';

const PASS_THROUGH: BiquadStage = { b: [1, 0, 0], a: [1, 0, 0] };
/** Retardo puro de 1 muestra: H(z) = z^-1 ⇒ τg = 1 muestra exacta. */
const UNIT_DELAY: BiquadStage = { b: [0, 1, 0], a: [1, 0, 0] };
/** Notch 2 Hz @30fps, Q=18 (RBJ). */
function notch2Hz(): BiquadStage {
  const fs = 30;
  const w0 = (2 * Math.PI * 2) / fs;
  const alpha = Math.sin(w0) / (2 * 18);
  const a0 = 1 + alpha;
  return {
    b: [1 / a0, (-2 * Math.cos(w0)) / a0, 1 / a0],
    a: [1, (-2 * Math.cos(w0)) / a0, (1 - alpha) / a0],
  };
}

describe('groupDelay (retardo computable, exacto donde es exacto)', () => {
  it('mediana: retardo exacto (W−1)/2 muestras', () => {
    expect(medianDelayMs(11, 30)).toBeCloseTo((10 / 2 / 30) * 1000, 9);
    expect(medianDelayMs(1, 30)).toBe(0);
    expect(medianDelayMs(0, 30)).toBe(0);
  });

  it('pass-through ⇒ τg ≈ 0', () => {
    expect(Math.abs(estimateGroupDelayMs([PASS_THROUGH], 30, 1.2))).toBeLessThan(1e-6);
  });

  it('retardo unitario z^-1 ⇒ exactamente 1 muestra (1000/fs ms)', () => {
    // Valida la maquinaria numérica contra un caso con solución cerrada.
    expect(estimateGroupDelayMs([UNIT_DELAY], 30, 1.2)).toBeCloseTo(1000 / 30, 6);
    expect(estimateGroupDelayMs([UNIT_DELAY], 30, 2.5)).toBeCloseTo(1000 / 30, 6);
  });

  it('notch: τg finito ≥0 y mayor cerca de su frecuencia', () => {
    // 1.9 Hz: cerca del notch (2 Hz) pero fuera del cero de transmisión, donde
    // la fase es singular (en producción el notch nunca coincide con el HR:
    // updateNotchCoefficients lo prohíbe a <0.18 Hz).
    const tauNear = estimateGroupDelayMs([notch2Hz()], 30, 1.9);
    const tauFar = estimateGroupDelayMs([notch2Hz()], 30, 0.6);
    expect(Number.isFinite(tauNear)).toBe(true);
    expect(tauNear).toBeGreaterThanOrEqual(0);
    expect(tauNear).toBeGreaterThan(tauFar);
  });

  it('corrector: suma notch+bp+extra, clamp [0, 500], nulos OK', () => {
    const c = new GymTimingCorrector();
    expect(c.correctionMs(1.2, 30)).toBe(0);
    c.setBandpass(PASS_THROUGH);
    c.setNotch(null);
    c.setExtraMs(medianDelayMs(11, 30));
    expect(c.correctionMs(1.2, 30)).toBeCloseTo(medianDelayMs(11, 30), 9);
    c.setNotch(notch2Hz());
    const withNotch = c.correctionMs(1.9, 30);
    expect(withNotch).toBeGreaterThan(medianDelayMs(11, 30));
    expect(withNotch).toBeLessThanOrEqual(MAX_TIMING_CORRECTION_MS);
    c.setExtraMs(10_000);
    expect(c.correctionMs(1.2, 30)).toBe(MAX_TIMING_CORRECTION_MS);
  });

  it('entradas inválidas ⇒ 0 (nunca NaN)', () => {
    expect(estimateGroupDelayMs([], 30, 1.2)).toBe(0);
    expect(estimateGroupDelayMs([PASS_THROUGH], 0, 1.2)).toBe(0);
    expect(estimateGroupDelayMs([PASS_THROUGH], 30, 0)).toBe(0);
    expect(estimateGroupDelayMs([PASS_THROUGH], 30, 20)).toBe(0);
    const c = new GymTimingCorrector();
    c.setExtraMs(NaN);
    expect(c.correctionMs(NaN, 30)).toBe(0);
  });
});
