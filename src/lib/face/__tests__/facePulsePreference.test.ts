import { describe, it, expect, beforeEach } from 'vitest';
import {
  isFacePulseEnabled,
  setFacePulseEnabled,
} from '../facePulsePreference';

describe('facePulsePreference', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('está apagada por defecto (opt-in: sin clave guardada)', () => {
    expect(isFacePulseEnabled()).toBe(false);
  });

  it('persiste la activación y la desactivación', () => {
    setFacePulseEnabled(true);
    expect(isFacePulseEnabled()).toBe(true);
    setFacePulseEnabled(false);
    expect(isFacePulseEnabled()).toBe(false);
  });
});
