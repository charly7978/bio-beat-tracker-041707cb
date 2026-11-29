import { describe, expect, it } from 'vitest';
import {
  channelWavelengths,
  extinctionRatioForSaturation,
  hemoglobinExtinction,
  pathRatioForReference,
  ratioForSaturation,
  saturationFromRatio,
  saturationSensitivityToLogPathRatio,
} from '../beerLambertOptics';

describe('modified Beer–Lambert optics', () => {
  it('uses the published HbO2/Hb extinction coefficients at the pulse-oximetry wavelengths', () => {
    expect(hemoglobinExtinction(660).hbo2).toBeCloseTo(319.6, 3);
    expect(hemoglobinExtinction(660).hb).toBeCloseTo(3226.56, 2);
    expect(hemoglobinExtinction(542).hbo2).toBeCloseTo(53292, 0);
    expect(hemoglobinExtinction(542).hb).toBeCloseTo(48148, 0);
  });

  it('moves effective channel wavelengths toward blue as illuminant temperature rises', () => {
    const warm = channelWavelengths(2700);
    const cool = channelWavelengths(9000);
    expect(cool.redNm).toBeLessThan(warm.redNm);
    expect(cool.greenNm).toBeLessThan(warm.greenNm);
    expect(cool.redNm).toBeGreaterThan(600);
    expect(cool.greenNm).toBeGreaterThan(500);
  });

  it('does not hardcode a fallback that changes the channel model when CCT is absent', () => {
    expect(channelWavelengths(null)).toEqual(channelWavelengths(5500));
  });

  it.each([0.75, 0.85, 0.9, 0.95, 0.98, 1])(
    'inverts the exact ratio equation for saturation %f',
    (saturation) => {
      const wavelengths = channelWavelengths(5500);
      const k = 0.0128;
      const ratio = ratioForSaturation(saturation, k, wavelengths);
      expect(ratio).toBeGreaterThan(0);
      expect(saturationFromRatio(ratio, k, wavelengths)).toBeCloseTo(saturation, 6);
    },
  );

  it('recovers the pulsatile path ratio from a real reference pair', () => {
    const wavelengths = channelWavelengths(5500);
    const ratio = 0.703;
    const k = pathRatioForReference(0.97, ratio, wavelengths);
    expect(k).toBeGreaterThan(0);
    expect(saturationFromRatio(ratio, k, wavelengths)).toBeCloseTo(0.97, 6);
    expect(extinctionRatioForSaturation(0.97, wavelengths)).toBeCloseTo(k * ratio, 9);
  });

  it('reports a non-zero sensitivity used to translate a known saturation bias into path ratio', () => {
    const wavelengths = channelWavelengths(5500);
    const sensitivity = saturationSensitivityToLogPathRatio(0.97, 0.0128, wavelengths);
    expect(Number.isFinite(sensitivity)).toBe(true);
    expect(Math.abs(sensitivity)).toBeGreaterThan(0.01);
  });

  it('is monotonic: a larger measured ratio yields lower saturation at fixed path ratio', () => {
    const wavelengths = channelWavelengths(5500);
    const low = saturationFromRatio(0.5, 0.0128, wavelengths);
    const high = saturationFromRatio(1.5, 0.0128, wavelengths);
    expect(low).toBeGreaterThan(high);
  });
});
