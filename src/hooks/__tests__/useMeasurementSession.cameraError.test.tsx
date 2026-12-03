import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { useMeasurementSession } from '../useMeasurementSession';

vi.mock('@/utils/haptics', () => ({ triggerSessionStartHaptic: vi.fn(), triggerSessionEndHaptic: vi.fn() }));
vi.mock('@/utils/soundUtils', () => ({ playCompletionSound: vi.fn() }));

describe('camera startup failure', () => {
  beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterAll(() => vi.unstubAllGlobals());

  it('cancels a failed session once, releases a pending wake lock, and permits retry', async () => {
    let resolveLock!: (lock: WakeLockSentinel) => void;
    const release = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockImplementation(() => new Promise<WakeLockSentinel>(resolve => { resolveLock = resolve; }));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    const noop = vi.fn();
    const saveMeasurement = vi.fn().mockResolvedValue(true);
    const isMonitoringRef = { current: false };
    const numberRef = () => ({ current: 0 });
    const input: Parameters<typeof useMeasurementSession>[0] = {
      cameraRef: { current: null }, startFrameLoop: noop, stopFrameLoop: vi.fn(),
      startProcessing: vi.fn(), stopProcessing: vi.fn(), startCalibration: noop,
      forceCalibrationCompletion: noop, resetVitalSigns: vi.fn(() => null), fullResetVitalSigns: noop,
      resetHeartBeat: noop, saveMeasurement, setCameraRuntimeHints: noop, syncCameraHints: noop,
      resetFingerContactSession: noop, resetSessionRefs: noop, setShowResults: noop,
      setMeasurementSummary: noop, setHeartbeatSignal: noop, setBeatMarker: noop,
      setRRIntervals: noop, setVitalSigns: noop, vitalSignsRef: { current: createDefaultVitalSignsResult() },
      totalBeatsRef: numberRef(), arrhythmiaBeatsRef: numberRef(), motionArtifactFramesRef: numberRef(),
      saturationFramesRef: numberRef(), underexposedFramesRef: numberRef(), artifactCheckFramesRef: numberRef(),
      lastArrhythmiaData: { current: null }, isMonitoringRef, lastSignal: null,
      getBackpressureConfig: vi.fn() as Parameters<typeof useMeasurementSession>[0]['getBackpressureConfig'],
      setHeartBeatRuntimeHints: noop,
    };
    let session!: ReturnType<typeof useMeasurementSession>;
    function Harness() { session = useMeasurementSession(input); return null; }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<Harness />));
    await act(async () => session.startMonitoring());
    expect(session.isMonitoring).toBe(true);
    expect(session.isCameraOn).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('camera-error', { detail: { type: 'not_found' } }));
      window.dispatchEvent(new CustomEvent('camera-error', { detail: { type: 'not_found' } }));
    });
    expect(session.isMonitoring).toBe(false);
    expect(session.isCameraOn).toBe(false);
    expect(session.elapsedTime).toBe(0);
    expect(session.showResults).toBe(false);
    expect(isMonitoringRef.current).toBe(false);
    expect(input.stopProcessing).toHaveBeenCalledOnce();
    expect(saveMeasurement).not.toHaveBeenCalled();
    await act(async () => { resolveLock({ release } as unknown as WakeLockSentinel); });
    expect(release).toHaveBeenCalledOnce();
    await act(async () => session.startMonitoring());
    expect(session.isMonitoring).toBe(true);
    expect(input.startProcessing).toHaveBeenCalledTimes(2);
    await act(async () => session.handleReset());
    await act(async () => root.unmount());
    container.remove();
    delete (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
  });
});
