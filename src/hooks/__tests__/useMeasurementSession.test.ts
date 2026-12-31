import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMeasurementSession } from '../useMeasurementSession';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import type { ProcessedSignal } from '@/types/signal';

vi.mock('@/utils/soundUtils', () => ({ playCompletionSound: vi.fn() }));
vi.mock('@/utils/haptics', () => ({ triggerSessionStartHaptic: vi.fn(), triggerSessionEndHaptic: vi.fn() }));
vi.mock('@/lib/capacitor/healthBridge', () => ({ healthBridge: { checkAvailability: vi.fn().mockResolvedValue(false) } }));

function mountSession(withStream = true) {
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
    startFrameLoop: vi.fn(), stopFrameLoop,
    startProcessing: vi.fn(), stopProcessing, startCalibration: vi.fn(), forceCalibrationCompletion: vi.fn(),
    resetVitalSigns: () => vitals, fullResetVitalSigns: vi.fn(), saveMeasurement,
    syncCameraHints: vi.fn(), resetSessionRefs: vi.fn(),
    setVitalSigns: vi.fn(), vitalSignsRef: ref(vitals), totalBeatsRef: ref(12), rhythmWindowsRef: ref({ assessed: 0, flagged: 0 }),
    motionArtifactFramesRef: ref(0), saturationFramesRef: ref(0), underexposedFramesRef: ref(0), artifactCheckFramesRef: ref(0),
    isMonitoringRef: ref(false), lastSignal: null, sanityProfileId: 'DEFAULT',
    setHeartBeatRuntimeHints: vi.fn(),
  };
  let session!: ReturnType<typeof useMeasurementSession>;
  let renders = 0;
  function Harness() { session = useMeasurementSession(inputs); renders++; return null; }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Harness)));
  act(() => session.startMonitoring());
  if (withStream) act(() => session.handleStreamReady({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream));
  function emit(end: number, overrides: Partial<ProcessedSignal> = {}, ready = true) {
    for (; clock <= end; clock += 40) {
      const signal = {
        timestamp: clock, rawValue: .1, filteredValue: .1, quality: 80, fingerDetected: true,
        contactState: 'STABLE_CONTACT', roi: { x: 0, y: 0, width: 10, height: 10 },
        diagnostics: { cardiacMode: { proven: true }, sqm: { periodicity: .85, motionScore: .01 },
          placementEvidence: { seal: .95, pulsatility: .4, pressureScore: .5, pressure: 'IDEAL' } },
        ...overrides,
      } as ProcessedSignal;
      session.observeCopilotSignal(signal, ready);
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
  it('libera recursos si falla la apertura y permite reintentar sin guardar ni perder una captura activa', async () => {
    let grant!: (lock: WakeLockSentinel) => void;
    const release = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { wakeLock: { request: () => new Promise(resolve => { grant = resolve; }) } });
    const h = mountSession(false);
    try {
      act(() => h.session.abortCameraStartup());
      await act(async () => grant({ release } as unknown as WakeLockSentinel));
      expect(release).toHaveBeenCalledTimes(1);
      expect(h.session.isMonitoring).toBe(false);
      expect(h.stopProcessing).toHaveBeenCalledTimes(1);
      expect(h.saveMeasurement).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      act(() => h.session.startMonitoring());
      act(() => h.session.handleStreamReady({ getTracks: () => [] } as unknown as MediaStream));
      act(() => h.session.abortCameraStartup());
      expect(h.session.isMonitoring).toBe(true);
    } finally { act(() => h.root.unmount()); }
  });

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
  it('con buena óptica pero sin convergencia no acumula tiempo ni califica el ritmo', async () => {
    const h = mountSession();
    try {
      act(() => h.emit(70_000, {}, false));
      expect(h.session.isMonitoring).toBe(true);
      expect(h.saveMeasurement).not.toHaveBeenCalled();
      await act(async () => h.session.finalizeMeasurement());
      expect(h.saveMeasurement.mock.calls[0][0].vitalSigns.heartRate.status).toBe('WARMUP');
      expect(h.session.measurementSummary).toMatchObject({ assessed: 0, flagged: 0, usefulMs: 0 });
    } finally { act(() => h.root.unmount()); }
  });

  it('un guardado pendiente no cierra la medición siguiente', async () => {
    const h = mountSession();
    try {
      let complete!: (saved: boolean) => void;
      h.saveMeasurement.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
      let pending!: Promise<void>;
      act(() => { pending = h.session.finalizeMeasurement(); });
      act(() => h.session.handleReset());
      act(() => h.session.startMonitoring());
      await act(async () => { complete(true); await pending; });
      expect(h.session.isMonitoring).toBe(true);
      expect(h.session.showResults).toBe(false);
      expect(h.session.measurementSummary).toBeNull();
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
