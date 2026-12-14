import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMeasurementSession } from '../useMeasurementSession';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import type { ProcessedSignal } from '@/types/signal';

vi.mock('@/utils/soundUtils', () => ({ playCompletionSound: vi.fn() }));
vi.mock('@/utils/haptics', () => ({ triggerSessionStartHaptic: vi.fn(), triggerSessionEndHaptic: vi.fn() }));
vi.mock('@/lib/capacitor/healthBridge', () => ({ healthBridge: { checkAvailability: vi.fn().mockResolvedValue(false) } }));

function mountSession() {
  let clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  const vitals = createDefaultVitalSignsResult();
  vitals.heartRate.value = 72;
  vitals.heartRate.status = 'VALID';
  const stopTrack = vi.fn();
  const stopFrameLoop = vi.fn();
  const stopProcessing = vi.fn();
  const saveMeasurement = vi.fn().mockResolvedValue(true);
  const ref = <T,>(value: T) => ({ current: value });
  const inputs: Parameters<typeof useMeasurementSession>[0] = {
    cameraRef: ref(null), startFrameLoop: vi.fn(), stopFrameLoop,
    startProcessing: vi.fn(), stopProcessing, startCalibration: vi.fn(), forceCalibrationCompletion: vi.fn(),
    resetVitalSigns: () => vitals, fullResetVitalSigns: vi.fn(), resetHeartBeat: vi.fn(), saveMeasurement,
    setCameraRuntimeHints: vi.fn(), syncCameraHints: vi.fn(), resetFingerContactSession: vi.fn(), resetSessionRefs: vi.fn(),
    setShowResults: vi.fn(), setMeasurementSummary: vi.fn(), setHeartbeatSignal: vi.fn(), setBeatMarker: vi.fn(),
    setRRIntervals: vi.fn(), setVitalSigns: vi.fn(), vitalSignsRef: ref(vitals), totalBeatsRef: ref(12), arrhythmiaBeatsRef: ref(0),
    motionArtifactFramesRef: ref(0), saturationFramesRef: ref(0), underexposedFramesRef: ref(0), artifactCheckFramesRef: ref(0),
    lastArrhythmiaData: ref(null), isMonitoringRef: ref(false), lastSignal: null, sanityProfileId: 'DEFAULT',
    getBackpressureConfig: vi.fn(), setHeartBeatRuntimeHints: vi.fn(),
  };
  let session!: ReturnType<typeof useMeasurementSession>;
  let renders = 0;
  function Harness() { session = useMeasurementSession(inputs); renders++; return null; }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Harness)));
  act(() => session.startMonitoring());
  inputs.totalBeatsRef.current = 12;
  act(() => session.setCameraStream({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream));
  function emit(end: number, overrides: Partial<ProcessedSignal> = {}) {
    for (; clock <= end; clock += 40) {
      const signal = {
        timestamp: clock, rawValue: .1, filteredValue: .1, quality: 80, fingerDetected: true,
        contactState: 'STABLE_CONTACT', roi: { x: 0, y: 0, width: 10, height: 10 },
        diagnostics: { cardiacMode: { proven: true }, continuity: { epoch: 1, valid: true }, sqm: { sqi: 80, periodicity: .85, motionScore: .01 },
          placementEvidence: { seal: .95, pulsatility: .4, pressureScore: .5, pressure: 'IDEAL' } },
        ...overrides,
      } as ProcessedSignal;
      session.observeCopilotSignal(signal, signal.contactState === 'STABLE_CONTACT');
    }
  }
  return { root, emit, get session() { return session; }, get renders() { return renders; },
    stopTrack, stopFrameLoop, stopProcessing, saveMeasurement };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('sesión conectada al copiloto', () => {
  it('cierra una vez, apaga la cámara y conserva guardado y resultados al reunir 60 s útiles', async () => {
    const h = mountSession();
    try {
      const renders = h.renders;
      act(() => h.emit(10_000));
      expect(h.renders).toBe(renders); // Sin setState por cuadro.
      await act(async () => h.emit(70_000));
      expect(h.session.copilotSnapshot?.usefulMs).toBe(60_000);
      expect(h.session.isMonitoring).toBe(false);
      expect(h.session.showResults).toBe(true);
      expect(h.stopTrack).toHaveBeenCalledTimes(1);
      expect(h.stopFrameLoop).toHaveBeenCalledTimes(1);
      expect(h.stopProcessing).toHaveBeenCalledTimes(1);
      expect(h.saveMeasurement).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { act(() => h.root.unmount()); }
  });
  it('90 segundos sin señal buena no completan y el reinicio borra el avance', () => {
    const h = mountSession();
    try {
      act(() => h.emit(95_000, { contactState: 'NO_CONTACT', fingerDetected: false }));
      act(() => vi.advanceTimersByTime(250));
      expect(h.session.copilotSnapshot?.usefulMs).toBe(0);
      expect(h.session.isMonitoring).toBe(true);
      expect(h.saveMeasurement).not.toHaveBeenCalled();
      act(() => h.session.handleReset());
      expect(h.session.copilotSnapshot).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally { act(() => h.root.unmount()); }
  });
});

it('detener sin señal útil no guarda un pulso anterior ni lo acredita al resumen', async () => {
  const h = mountSession();
  try {
    act(() => h.emit(5000, { contactState: 'NO_CONTACT', fingerDetected: false }));
    await act(async () => h.session.finalizeMeasurement());
    expect(h.session.showResults).toBe(true);
    expect(h.session.measurementSummary?.usefulMs).toBe(0);
    expect(h.saveMeasurement).not.toHaveBeenCalled();
    expect(h.stopTrack).toHaveBeenCalledTimes(1);
  } finally { act(() => h.root.unmount()); }
});
