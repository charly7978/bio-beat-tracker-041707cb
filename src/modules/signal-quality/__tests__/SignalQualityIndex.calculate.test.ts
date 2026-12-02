import { describe, it, expect } from 'vitest';
import { SignalQualityIndex } from '../SignalQualityIndex';
import type { SignalQualityMetrics } from '../../../types/measurements';

function mobilePpg(partial: Partial<SignalQualityMetrics>): SignalQualityMetrics {
  return {
    sqi: 0,
    perfusionIndex: 0.002,
    snr: 0.75,
    periodicity: 0.26,
    motionScore: 0.18,
    saturationRatio: 0,
    underexposureRatio: 0.05,
    frameDropRatio: 0.04,
    fpsEffective: 28,
    timestampJitterMs: 30,
    ...partial,
  };
}

describe('SignalQualityIndex.calculate (móvil PPG)', () => {
  it('señal típica con dedo alcanza SQI usable (>28), no se anula por motion leve', () => {
    const sqi = SignalQualityIndex.calculate(mobilePpg({}));
    expect(sqi).toBeGreaterThanOrEqual(28);
    expect(sqi).toBeLessThanOrEqual(100);
  });

  it('PI muy bajo devuelve 0', () => {
    expect(SignalQualityIndex.calculate(mobilePpg({ perfusionIndex: 0.00005 }))).toBe(0);
  });

  it('smoothDisplayedSqi sube con EMA sin comprimir por UNSTABLE', () => {
    let ema = 0;
    for (let i = 0; i < 12; i++) {
      ema = SignalQualityIndex.smoothDisplayedSqi(ema, 42, 'UNSTABLE_CONTACT');
    }
    expect(ema).toBeGreaterThanOrEqual(20);
  });

  it('smoothDisplayedSqi es 0 en NO_CONTACT (sin arrastre)', () => {
    expect(SignalQualityIndex.smoothDisplayedSqi(55, 40, 'NO_CONTACT')).toBe(0);
  });

  describe('recorte graduado', () => {
    const strong = { perfusionIndex: 0.004, snr: 1.5, periodicity: 0.6, skewness: 0.5, relativePower: 0.7 };
    const at = (saturationRatio: number) => SignalQualityIndex.calculate(mobilePpg({ ...strong, saturationRatio }));

    it('un recorte pequeño no penaliza', () => {
      expect(at(0.05)).toBe(at(0));
    });

    it('la penalización crece de forma monótona con la fracción recortada', () => {
      expect(at(0.3)).toBeLessThan(at(0));
      expect(at(0.5)).toBeLessThan(at(0.3));
      expect(at(0.7)).toBeLessThan(at(0.5));
      expect(at(0.9)).toBeLessThanOrEqual(at(0.7));
    });

    it('con recorte fuerte ni la mejor señal alcanza calidad clínica', () => {
      expect(at(0)).toBeGreaterThanOrEqual(55);
      expect(at(0.5)).toBeLessThan(55);
    });

    it('la lente a medio cubrir (recorte bajo) también resta, más suave', () => {
      const half = SignalQualityIndex.calculate(mobilePpg({ ...strong, clipLowRatio: 0.8 }));
      expect(half).toBeLessThan(at(0));
      expect(half).toBeGreaterThan(at(0.5));
    });
  });

  describe('presión en el SQI', () => {
    const strong = { perfusionIndex: 0.004, snr: 1.5, periodicity: 0.6, skewness: 0.5, relativePower: 0.7 };
    const withPressure = (pressureState: SignalQualityMetrics['pressureState'], pressureDeviation: number) =>
      SignalQualityIndex.calculate(mobilePpg({ ...strong, pressureState, pressureDeviation }));

    it('presión óptima no penaliza', () => {
      expect(withPressure('IDEAL', 0.4)).toBe(SignalQualityIndex.calculate(mobilePpg(strong)));
    });

    it('presión excesiva penaliza más que insuficiente y nunca da calidad clínica', () => {
      const ideal = withPressure('IDEAL', 0);
      const light = withPressure('LIGHT', 1);
      const heavy = withPressure('HEAVY', 1);
      expect(light).toBeLessThan(ideal);
      expect(heavy).toBeLessThan(light);
      expect(withPressure('HEAVY', 0)).toBeLessThanOrEqual(45);
      expect(heavy).toBeLessThanOrEqual(45);
    });

    it('la penalización es graduada por la distancia al óptimo', () => {
      expect(withPressure('LIGHT', 1)).toBeLessThan(withPressure('LIGHT', 0.3));
    });
  });
});
