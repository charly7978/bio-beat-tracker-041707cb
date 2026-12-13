import { describe, it, expect } from 'vitest';
import { computeFingerEnsemble, hasFingerHemoglobinSignature, computeHistogramStats, computeRgbaHistogramStats } from '../fingerContactSignature';

describe('hasFingerHemoglobinSignature', () => {
  it('rechaza flash sin dedo (RGB altos equilibrados)', () => {
    expect(
      hasFingerHemoglobinSignature({
        red: 200,
        green: 170,
        blue: 155,
        coverage: 0.2,
        fingerScore: 0.3,
      }),
    ).toBe(false);
  });

  describe('computeFingerEnsemble', () => {
    it('does not reward temporal stability when there are not enough samples', () => {
      const result = computeFingerEnsemble(
        { red: 120, green: 70, blue: 50, coverage: 0.2, fingerScore: 0.3 },
        null,
        null,
      );

      expect(result.temporalScore).toBe(0.1);
    });
  });

  it('acepta firma hemoglobina con cobertura', () => {
    expect(
      hasFingerHemoglobinSignature({
        red: 200,
        green: 90,
        blue: 70,
        coverage: 0.12,
        fingerScore: 0.25,
      }),
    ).toBe(true);
  });
});


describe('histograma directo del cuadro RGBA', () => {
  it('conserva exactamente el resultado del recorrido anterior, incluso al reutilizar memoria', () => {
    const rgba = Uint8ClampedArray.from({ length: 4 * 512 }, (_, i) => (i * 31 + (i >> 3)) % 256);
    const gray = new Uint8ClampedArray(rgba.length / 4);
    for (let i = 0; i < rgba.length; i += 4) gray[i / 4] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    const hist = new Uint32Array(256);
    hist.fill(99);
    expect(computeRgbaHistogramStats(rgba, hist)).toEqual(computeHistogramStats(gray));
    expect(computeRgbaHistogramStats(rgba, hist)).toEqual(computeHistogramStats(gray));
  });
});
