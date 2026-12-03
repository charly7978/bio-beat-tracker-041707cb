import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { HeartBeatProcessor } from '@/modules/HeartBeatProcessor';
import { useHeartBeatProcessor } from '../useHeartBeatProcessor';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('useHeartBeatProcessor: pérdida prolongada de contacto', () => {
  it('limpia una vez por umbral y vuelve a armarse al recuperar el contacto', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const reset = vi.spyOn(HeartBeatProcessor.prototype, 'reset');
    const peakReset = vi.spyOn(HeartBeatProcessor.prototype, 'resetPeakTracking');
    let hook!: ReturnType<typeof useHeartBeatProcessor>;
    function Harness() { hook = useHeartBeatProcessor(); return null; }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));

    try {
      const { SOFT_RESET_FRAMES, HARD_RESET_FRAMES } = VITAL_THRESHOLDS.CONTACT;
      for (let i = 0; i < HARD_RESET_FRAMES * 3; i++) {
        const reading = hook.processSignal(0, 'NO_CONTACT', i * 33, false);
        expect(reading.bpm).toBe(0);
      }
      // reset() incluye una segunda limpieza interna de picos.
      expect(reset).toHaveBeenCalledTimes(1);
      expect(peakReset).toHaveBeenCalledTimes(2);

      hook.processSignal(0, 'STABLE_CONTACT', 10_000, true);
      for (let i = 0; i < SOFT_RESET_FRAMES; i++) {
        hook.processSignal(0, 'NO_CONTACT', 10_033 + i * 33, false);
      }
      expect(peakReset).toHaveBeenCalledTimes(3);
      expect(reset).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
    }
  });
});
