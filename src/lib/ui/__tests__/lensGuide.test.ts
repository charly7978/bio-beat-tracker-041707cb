import { describe, expect, it } from 'vitest';
import {
  calibrationLensRadius,
  COVERAGE_MIN_FOR_GUIDE,
  createLensIntroClock,
  advanceLensIntro,
  fingerOffsetFromCenter,
  mapFrameToLens,
  resolveGuideTone,
} from '../lensGuide';

describe('lens guide geometry', () => {
  it('maps the center of landscape and portrait frames to the lens center', () => {
    expect(mapFrameToLens(0.5, 0.5, 1920, 1080)).toEqual({ u: 0.5, v: 0.5 });
    expect(mapFrameToLens(0.5, 0.5, 1080, 1920)).toEqual({ u: 0.5, v: 0.5 });
  });

  it('maps the square-crop edge and rejects centroids outside the visible crop', () => {
    const cropEdge = mapFrameToLens(420 / 1920, 0.5, 1920, 1080);
    expect(cropEdge?.u).toBeCloseTo(0);
    expect(fingerOffsetFromCenter({ detected: true, fingerCenter: { x: 0.1, y: 0.5 } }, 1920, 1080)).toBeNull();
    expect(fingerOffsetFromCenter({ detected: true, fingerCenter: { x: 0.5, y: 0.1 } }, 1080, 1920)).toBeNull();
  });

  it('does not map invalid frame sizes or non-finite/out-of-frame coordinates', () => {
    expect(mapFrameToLens(0.5, 0.5, 0, 480)).toBeNull();
    expect(mapFrameToLens(Number.NaN, 0.5, 640, 480)).toBeNull();
    expect(mapFrameToLens(1.1, 0.5, 640, 480)).toBeNull();
    expect(fingerOffsetFromCenter({ detected: true, fingerCenter: { x: 0.5, y: 0.5 } }, 0, 480)).toBeNull();
  });

  it('only draws a mapped marker for a detected finger', () => {
    const readout = { detected: true, fingerCenter: { x: 0.5, y: 0.5 } };
    expect(fingerOffsetFromCenter(readout, 640, 480)).toEqual({ u: 0.5, v: 0.5, distance: 0 });
    expect(fingerOffsetFromCenter({ ...readout, detected: false }, 640, 480)).toBeNull();
    expect(fingerOffsetFromCenter({ detected: true }, 640, 480)).toBeNull();
  });

  it('keeps the calibration guide within the available plot bounds', () => {
    // Llena el plot menos un margen de aire proporcional al alto.
    expect(calibrationLensRadius(296, 150)).toBe(72);
    // Plot grande: el tope de cordura manda (antes 168).
    expect(calibrationLensRadius(700, 500)).toBe(216);
    // Plot diminuto: nunca baja del suelo útil.
    expect(calibrationLensRadius(100, 100)).toBe(72);
    expect(calibrationLensRadius(100, 100)).toBeLessThanOrEqual(100);
  });

  it('fills the plot instead of leaving wasted air on tall/wide screens', () => {
    // Antes (fracciones 0.50/0.42) un plot 360x400 daba 151; ahora llena.
    const tall = calibrationLensRadius(360, 400);
    expect(tall).toBeGreaterThan(151);
    expect(tall).toBeLessThanOrEqual(200 - 6); // semialto menos margen
    // El ancho manda cuando el plot es más estrecho que alto.
    expect(calibrationLensRadius(200, 400)).toBeLessThanOrEqual(100 - 6);
  });

  it('falls back to the minimum radius on invalid plot sizes', () => {
    expect(calibrationLensRadius(0, 480)).toBe(72);
    expect(calibrationLensRadius(Number.NaN, 480)).toBe(72);
    expect(calibrationLensRadius(-10, -10)).toBe(72);
  });
});

describe('lens guide states and intro clock', () => {
  it('does not claim good placement when coverage is absent or invalid', () => {
    expect(resolveGuideTone({ detected: true }).locked).toBe(false);
    expect(resolveGuideTone({ detected: true, coverage: Number.NaN }).locked).toBe(false);
    expect(resolveGuideTone({ detected: true, coverage: 1.1 }).locked).toBe(false);
    expect(resolveGuideTone({ detected: true, coverage: COVERAGE_MIN_FOR_GUIDE / 2 }).micro).toBe('CUBRE');
    expect(resolveGuideTone({ detected: true, coverage: COVERAGE_MIN_FOR_GUIDE }).micro).toBe('CONTACTO');
  });

  it('prioritizes excessive pressure and missing detection', () => {
    expect(resolveGuideTone({ detected: false, pressure: 'HEAVY' }).micro).toBe('SUELTA');
    expect(resolveGuideTone({ detected: false }).micro).toBe('COLOCA');
  });

  it('animates first contact even when the clock starts at zero and resets on phase change', () => {
    const clock = createLensIntroClock();
    const first = advanceLensIntro(clock, 'CALIBRATION', true, 0, false);
    expect(first.appear).toBe(0);
    expect(first.lock).toBe(0);
    expect(advanceLensIntro(clock, 'CALIBRATION', true, 260, false).lock).toBe(0.5);

    const nextPhase = advanceLensIntro(clock, 'LIVE_MONITORING', true, 1000, false);
    expect(nextPhase.appear).toBe(0);
    expect(nextPhase.lock).toBe(0);
  });

  it('resolves immediately without decorative motion when reduced motion is enabled', () => {
    const intro = advanceLensIntro(createLensIntroClock(), 'CALIBRATION', false, 10, true);
    expect(intro.appear).toBe(1);
    expect(intro.lock).toBe(1);
  });
});
