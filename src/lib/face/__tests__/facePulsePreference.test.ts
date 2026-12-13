import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createBrowserStorageHarness } from '@/lib/__tests__/browserStorageHarness';
import {
  isFacePulseEnabled,
  setFacePulseEnabled,
} from '../facePulsePreference';

describe('facePulsePreference', () => {
  let dispose: () => void;
  beforeEach(() => {
    dispose = createBrowserStorageHarness();
    localStorage.clear();
  });
  afterEach(() => dispose());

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
