import { describe, it, expect } from 'vitest';
import { MICRO_MOTION_CONTACT_HOLD_MS, shouldPreserveFingerContinuity, hasStrongCurrentOpticalContact } from '../fingerMotionContinuity';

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
  });

  it('no crea contacto nuevo a partir de una escena rojiza', () => {
    expect(shouldPreserveFingerContinuity({ ...tissue, previouslyConfirmed: false })).toBe(false);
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


describe('presencia actual fuerte, independiente de confirmación cardíaca', () => {
  it('mantiene presencia óptica sólo con soporte nuevo, incluso después de vencer memoria', () => {
    const current = {...tissue,msSinceLastOpticalContact: 1200};
    expect(shouldPreserveFingerContinuity(current)).toBe(false);
    expect(hasStrongCurrentOpticalContact(current)).toBe(true);
  });
  it.each([{previouslyConfirmed:false},{opticalSeal:0},{coverageRatio:0},{clippedRatio:0.4},{openFlash:true},{red:245,green:240,blue:240},{opticalSeal:NaN},{coverageRatio:NaN},{clippedRatio:NaN}])('rechaza evidencia contradictoria %j', patch => {
    expect(hasStrongCurrentOpticalContact({...tissue,...patch})).toBe(false);
  });
});
