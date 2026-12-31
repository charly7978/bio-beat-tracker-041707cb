import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSignalRouter } from '../useSignalRouter';
import { inferCameraRuntimeHints } from '@/lib/device/cameraDeviceProfile';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { ProcessedSignal } from '@/types/signal';

function mountRouter() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  const beat = {
    bpm: 0, confidence: 0.9, isPeak: false, filteredValue: 1, signalQuality: 90,
    rrData: { intervals: [] as number[], lastPeakTime: null as number | null },
  };
  const inputs: Parameters<typeof useSignalRouter>[0] = {
    cameraHintsRef: { current: inferCameraRuntimeHints() },
    processHeartBeat: {
      processSignal: () => beat, reset: vi.fn(), breakSegment: vi.fn(),
      reacquirePeaks: vi.fn(), setFingerPlacementMode: vi.fn(), setRuntimeHints: vi.fn(),
    },
    processVitalSigns: {
      processSignal: createDefaultVitalSignsResult, setPlacementMode: vi.fn(),
      resetMorphologyWindow: vi.fn(), resetRespirationWindow: vi.fn(),
      setRGBData: vi.fn(), setOpticalEnvironment: vi.fn(),
      getRGBStats: () => ({ redAC: 0, redDC: 0, greenAC: 0, greenDC: 0, rgRatio: 0, ratioOfRatios: 0 }),
    },
    isLocalLabCapture: () => true,
  };
  let router!: ReturnType<typeof useSignalRouter>;
  let renders = 0;
  function Harness() { router = useSignalRouter(inputs); renders++; return null; }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Harness)));
  router.isMonitoringRef.current = true;
  function frame(contact: boolean, dt = 1000 / 30, age = 0) {
    clock += dt;
    const signal = {
      timestamp: clock - age, fingerDetected: contact, contactState: contact ? 'STABLE_CONTACT' : 'NO_CONTACT',
      filteredValue: 1, rawValue: 1, quality: contact ? 90 : 0, perfusionIndex: .008,
      roi: { x: 0, y: 0, width: 48, height: 48 },
      diagnostics: {
        acquisitionStage: contact ? 'READY' : 'SEARCHING', continuity: { valid: contact, epoch: 1 },
        placementEvidence: { pressure: 'IDEAL', seal: 1 }, sqm: { motionScore: 0, periodicity: .9 },
      },
    } as ProcessedSignal;
    let stage: ReturnType<typeof router.handleSignalRealtime>;
    act(() => { stage = router.handleSignalRealtime(signal); });
    return stage;
  }
  return { beat, frame, reset: inputs.processHeartBeat.reset, get renders() { return renders; },
    get router() { return router; }, close: () => act(() => root.unmount()) };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('adquisición hasta la estabilización', () => {
  it('en espera sin dedo sólo publica diagnósticos a su cadencia, sin reiniciar por cuadro', () => {
    const h = mountRouter();
    try {
      const initial = h.renders;
      const reads = vi.spyOn(Storage.prototype, 'getItem');
      for (let n = 0; n < 120; n++) h.frame(false);
      const renders = h.renders - initial;
      console.info('Espera de 120 cuadros', { renders, storageReads: reads.mock.calls.length });
      expect(renders).toBeLessThanOrEqual(Math.ceil(4000 / VITAL_THRESHOLDS.ROUTER.DIAG_PUSH_THROTTLE_MS));
      expect(reads).not.toHaveBeenCalled();
      expect(h.router.artifactCheckFramesRef.current).toBe(120);
      expect(h.reset).not.toHaveBeenCalled();
      h.frame(true);
      h.frame(false, VITAL_THRESHOLDS.CONTACT.SESSION_RESET_MS - 1);
      expect(h.reset).not.toHaveBeenCalled();
      h.frame(false, 1);
      h.frame(false, VITAL_THRESHOLDS.CONTACT.SESSION_RESET_MS);
      expect(h.reset).toHaveBeenCalledTimes(1);
    } finally { h.close(); }
  });

  it('no recupera BPM caducado de los RR conservados ni confunde el READY óptico con convergencia', () => {
    const h = mountRouter();
    try {
      h.beat.rrData = { intervals: [800, 800], lastPeakTime: 100 };
      for (let n = 0; n < 65; n++) h.frame(true);
      expect(h.router.currentDiagnostics?.acquisitionStage).toBe('STABILIZING');
      expect(h.router.vitalSigns.heartRate.value).toBe(0);
      expect(h.frame(true)).toBe('STABILIZING');
      h.beat.bpm = 75;
      for (let n = 0; n < 60; n++) {
        h.beat.isPeak = n % 24 === 0;
        if (h.beat.isPeak) h.beat.rrData.lastPeakTime = performance.now();
        h.frame(true);
      }
      expect(h.frame(true)).toBe('READY');
      expect(h.router.vitalSigns.heartRate.value).toBe(75);
      expect(h.frame(true, 400, 300)).toBe('STABILIZING');
      expect(h.router.currentDiagnostics?.stabilizationReason).toBe('WAIT_OPTICS');
      expect(h.router.currentDiagnostics?.acquisitionProgress).toBeUndefined();
      expect(h.router.vitalSigns.heartRate.status).toBe('WARMUP');
      expect(h.frame(false)).toBe('SEARCHING');
      expect(h.router.vitalSigns.heartRate.value).toBe(0);
      act(() => h.router.resetSessionRefs());
      expect(h.router.currentDiagnostics).toBeNull();
      expect(h.router.artifactCheckFramesRef.current).toBe(0);
      expect(h.router.totalBeatsRef.current).toBe(0);
    } finally { h.close(); }
  });
});
