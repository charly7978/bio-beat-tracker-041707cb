import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inferCameraRuntimeHints } from '@/lib/device/cameraDeviceProfile';
import type { ProcessedSignal } from '@/types/signal';
import { useSignalRouter } from '../useSignalRouter';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('useSignalRouter: cuadros sin contacto', () => {
  it('procesa todos los cuadros sin publicar un estado vacío en cada uno', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const heartbeat = {
      processSignal: vi.fn(() => ({ bpm: 0, confidence: 0, isPeak: false, filteredValue: 0, signalQuality: 0 })),
      setFingerPlacementMode: vi.fn(), setRuntimeHints: vi.fn(), reacquirePeaks: vi.fn(),
      breakSegment: vi.fn(), reset: vi.fn(),
    };
    const vitals = {
      processSignal: vi.fn(), resetMorphologyWindow: vi.fn(), resetRespirationWindow: vi.fn(),
      setPlacementMode: vi.fn(), setRGBData: vi.fn(), setOpticalEnvironment: vi.fn(),
      getRGBStats: vi.fn(),
    } as unknown as Parameters<typeof useSignalRouter>[0]['processVitalSigns'];
    const cameraHintsRef = { current: inferCameraRuntimeHints() };
    let router!: ReturnType<typeof useSignalRouter>;
    let renders = 0;
    function Harness() {
      router = useSignalRouter({ processHeartBeat: heartbeat, processVitalSigns: vitals, cameraHintsRef });
      renders++;
      return null;
    }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));
    router.setIsMonitoringRef(true);
    const frame: ProcessedSignal = {
      timestamp: 0, rawValue: 0, filteredValue: 0, quality: 0,
      fingerDetected: false, contactState: 'NO_CONTACT',
      roi: { x: 0, y: 0, width: 0, height: 0 },
    };
    const sendFrame = () => {
      now += 33;
      frame.timestamp = now;
      act(() => router.handleSignalRealtime(frame));
    };
    try {
      for (let i = 0; i < 70; i++) sendFrame();
      const rendersAfterClear = renders;
      for (let i = 0; i < 60; i++) sendFrame();
      expect(heartbeat.processSignal).toHaveBeenCalledTimes(130);
      // El diagnóstico se publica cada 200 ms; no hay un render extra por frame.
      expect(renders - rendersAfterClear).toBeLessThan(15);
      expect(router.vitalSigns.heartRate.value).toBe(0);
      expect(router.vitalSigns.heartRate.status).toBe('NO_VALID_SIGNAL');

      // El siguiente contacto rearma la limpieza: una nueva pérdida no puede
      // conservar resultados previos solo porque ya hubo un episodio anterior.
      frame.fingerDetected = true;
      frame.contactState = 'STABLE_CONTACT';
      sendFrame();
      const previous = router.vitalSignsRef.current;
      const measured = { ...previous, spo2: { ...previous.spo2, value: 98, status: 'VALID' as const } };
      router.vitalSignsRef.current = measured;
      act(() => router.setVitalSigns(measured));
      frame.fingerDetected = false;
      frame.contactState = 'NO_CONTACT';
      sendFrame();
      expect(router.vitalSigns.spo2.value).toBe(0);
      expect(router.vitalSigns.spo2.status).toBe('NO_VALID_SIGNAL');
    } finally {
      act(() => root.unmount());
    }
  });
});
