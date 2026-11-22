import { describe, it, expect } from 'vitest';
import { MICRO_MOTION_CONTACT_HOLD_MS, shouldPreserveFingerContinuity } from '../fingerMotionContinuity';

const tissue = {
  previouslyConfirmed: true,
  msSinceLastOpticalContact: 110,
  opticalSeal: 0.75,
  coverageRatio: 0.72,
  clippedRatio: 0.04,
  red: 180,
  green: 95,
  blue: 68,
  openFlash: false,
};

describe('Continuidad óptica con micromovimiento', () => {
  it('conserva el estado para un dedo aún visible y recientemente confirmado', () => {
    expect(shouldPreserveFingerContinuity(tissue)).toBe(true);
    expect(shouldPreserveFingerContinuity({ ...tissue, msSinceLastOpticalContact: MICRO_MOTION_CONTACT_HOLD_MS })).toBe(true);
    expect(shouldPreserveFingerContinuity({ ...tissue, msSinceLastOpticalContact: 600 })).toBe(true);
  });

  it('no crea contacto nuevo a partir de una escena rojiza', () => {
    expect(shouldPreserveFingerContinuity({ ...tissue, previouslyConfirmed: false })).toBe(false);
  });

  it('no confunde tolerancia de colocación con una señal válida', () => {
    // Aun si hubo contacto confirmado, el brillo solo permite conservar
    // contexto durante 650 ms; nunca acredita pulso ni una nueva detección.
    expect(shouldPreserveFingerContinuity({ ...tissue, msSinceLastOpticalContact: 700 })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, previouslyConfirmed: false })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, opticalSeal: 0 })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, clippedRatio: 0.85 })).toBe(false);
  });

  it('no conserva contacto después de una interrupción real', () => {
    expect(shouldPreserveFingerContinuity({
      ...tissue, msSinceLastOpticalContact: MICRO_MOTION_CONTACT_HOLD_MS + 1,
    })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, opticalSeal: 0 })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, coverageRatio: 0 })).toBe(false);
  });

  it('rechaza flash abierto, saturación y campo cromático incompatible', () => {
    expect(shouldPreserveFingerContinuity({ ...tissue, openFlash: true })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, clippedRatio: 0.8 })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, red: 255 })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, red: 110, green: 125 })).toBe(false);
  });

  it('respeta el reloj de adquisición y rechaza tiempos corruptos', () => {
    expect(shouldPreserveFingerContinuity({ ...tissue, msSinceLastOpticalContact: -10 })).toBe(false);
    expect(shouldPreserveFingerContinuity({ ...tissue, msSinceLastOpticalContact: Number.NaN })).toBe(false);
  });
});
