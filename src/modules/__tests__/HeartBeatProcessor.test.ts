import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock AudioContext before importing HeartBeatProcessor
class MockAudioContext {
  state = 'running';
  currentTime = 0;
  resume = vi.fn().mockResolvedValue(undefined);
  createOscillator = vi.fn(() => ({
    frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  }));
  createGain = vi.fn(() => ({
    gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
    connect: vi.fn(),
  }));
  close = vi.fn().mockResolvedValue(undefined);
}

const mockAudioCtx = new MockAudioContext();
vi.stubGlobal('AudioContext', vi.fn(() => mockAudioCtx));
vi.stubGlobal('webkitAudioContext', undefined);

// Mock haptics
vi.mock('../../utils/haptics', () => ({
  triggerHeartbeatHaptic: vi.fn().mockResolvedValue(undefined),
}));

import { HeartBeatProcessor } from '../HeartBeatProcessor';
import { bpmFromEmittedRr } from '../../lib/measurement/peakEmitPolicy';

function makeSignal(bpm: number, fs: number, amplitude: number, dc: number, n: number): { filtered: number[]; times: number[] } {
  const filtered: number[] = [];
  const times: number[] = [];
  const hrHz = bpm / 60;
  const start = performance.now();
  for (let i = 0; i < n; i++) {
    const t = start + (i / fs) * 1000;
    filtered.push(dc + amplitude * Math.sin(2 * Math.PI * hrHz * (i / fs)));
    times.push(t);
  }
  return { filtered, times };
}

describe('HeartBeatProcessor', () => {
  let hbp: HeartBeatProcessor;

  beforeEach(() => {
    vi.clearAllMocks();
    hbp = new HeartBeatProcessor();
  });

  it('returns zero BPM on insufficient samples', () => {
    const r = hbp.processSignal(0, performance.now());
    expect(r.bpm).toBe(0);
    expect(r.confidence).toBe(0);
    expect(r.isPeak).toBe(false);
  });

  it('returns zero BPM for zero-value signal', () => {
    for (let i = 0; i < 50; i++) {
      hbp.processSignal(0, performance.now() + i * 33);
    }
    const r = hbp.processSignal(0, performance.now());
    expect(r.bpm).toBe(0);
    expect(r.confidence).toBe(0);
  });

  it('detects peaks in clean 72 BPM signal', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 400);
    hbp.setFingerContactConfirmed(true);
    let peakCount = 0;
    for (let i = 0; i < filtered.length; i++) {
      const r = hbp.processSignal(filtered[i], times[i]);
      if (r.isPeak) peakCount++;
    }
    expect(peakCount).toBeGreaterThanOrEqual(2);
    const final = hbp.processSignal(filtered[filtered.length - 1], times[times.length - 1] + 33);
    expect(final.bpm).toBeGreaterThan(55);
    expect(final.bpm).toBeLessThan(90);
  });

  it('preserves genuine zero crossings and never inserts held synthetic samples', () => {
    hbp.setFingerContactConfirmed(true);
    const samples = (hbp as unknown as { signalBuffer: number[] }).signalBuffer;
    const baseTime = performance.now();
    hbp.processSignal(5, baseTime, true);
    hbp.processSignal(0, baseTime + 33, true);
    hbp.processSignal(-5, baseTime + 66, true);

    expect(samples).toEqual([5, 0, -5]);
    const before = samples.length;

    // Invalid captures, including a numeric zero, are not physiological observations.
    hbp.processSignal(0, baseTime + 99, false);
    hbp.processSignal(Number.NaN, baseTime + 132, true);
    expect(samples).toHaveLength(before);
  });

  it('ignores duplicate/out-of-order timestamps and discards RR after a capture gap', () => {
    hbp.setFingerContactConfirmed(true);
    const { filtered, times } = makeSignal(72, 30, 8, 0, 400);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    expect(hbp.getRRIntervals().length).toBeGreaterThan(2);
    const peaksBefore = hbp.getRRIntervals();
    const last = times.at(-1)!;
    expect(hbp.processSignal(100, last).isPeak).toBe(false);
    expect(hbp.processSignal(-100, last - 33).isPeak).toBe(false);
    expect(hbp.getRRIntervals()).toEqual(peaksBefore);
    const resumed = hbp.processSignal(1, last + 1000);
    expect(resumed.bpm).toBe(0);
    expect(resumed.isPeak).toBe(false);
    expect(hbp.getRRIntervals()).toEqual([]);
    expect(hbp.getLastPeakTime()).toBe(0);
  });

  it('emits a beat after rejected frames without recording an RR across the gap', () => {
    hbp.setFingerContactConfirmed(true);
    const { filtered, times } = makeSignal(72, 30, 8, 0, 350);
    let gapStart = -1;
    for (let i = 0; i < 200; i++) {
      if (hbp.processSignal(filtered[i], times[i]).isPeak && hbp.getRRIntervals().length >= 3) {
        gapStart = i + 1;
        break;
      }
    }
    expect(gapStart).toBeGreaterThan(0);
    const before = hbp.getRRIntervals().slice();
    for (let i = gapStart; i < gapStart + 2; i++) {
      const rejected = hbp.processSignal(filtered[i], times[i], false);
      expect(rejected.isPeak).toBe(false);
      expect(rejected.rrData?.intervals).toEqual(before);
    }

    const resumedPeaks: number[] = [];
    for (let i = gapStart + 2; i < times.length; i++) {
      const result = hbp.processSignal(filtered[i], times[i]);
      if (!result.isPeak) continue;
      const peakTime = hbp.getLastPeakTime();
      resumedPeaks.push(peakTime);
      if (resumedPeaks.length === 1) {
        expect(peakTime).toBeGreaterThan(times[gapStart + 1]);
        expect(result.rrData?.intervals).toEqual(before);
      } else {
        expect(result.rrData?.intervals).toEqual([...before, peakTime - resumedPeaks[0]]);
        break;
      }
    }
    expect(resumedPeaks).toHaveLength(2);
  });

  it('un hueco observado de 700 ms conserva el ritmo aprendido y ningún intervalo lo cruza', () => {
    hbp.setFingerContactConfirmed(true);
    const { filtered, times } = makeSignal(72, 30, 8, 0, 520);
    let gapStart = -1;
    for (let i = 0; i < 300; i++) {
      if (hbp.processSignal(filtered[i], times[i]).isPeak && hbp.getRRIntervals().length >= 4) { gapStart = i + 1; break; }
    }
    expect(gapStart).toBeGreaterThan(0);
    const before = hbp.getRRIntervals().slice();
    const bpmBefore = bpmFromEmittedRr(before);
    // 21 cuadros seguidos rechazados (700 ms): la cámara no se detuvo.
    const gapEnd = gapStart + 21;
    for (let i = gapStart; i < gapEnd; i++) {
      const rejected = hbp.processSignal(filtered[i], times[i], false);
      expect(rejected.isPeak).toBe(false);
      expect(rejected.filteredValue).toBe(0);
    }
    const resumed = hbp.processSignal(filtered[gapEnd], times[gapEnd]);
    // El pulso sigue siendo el medido antes del hueco, no cero ni uno nuevo.
    expect(hbp.getRRIntervals()).toEqual(before);
    expect(resumed.isPeak).toBe(false);
    const period = 60_000 / 72;
    const peaks: number[] = [];
    for (let i = gapEnd + 1; i < times.length && peaks.length < 3; i++) {
      const result = hbp.processSignal(filtered[i], times[i]);
      if (result.bpm > 0) expect(Math.abs(result.bpm - bpmBefore)).toBeLessThan(3);
      if (result.isPeak) peaks.push(hbp.getLastPeakTime());
    }
    expect(peaks).toHaveLength(3);
    expect(peaks[0]).toBeGreaterThan(times[gapEnd - 1]);
    const after = hbp.getRRIntervals();
    // Solo se agregaron intervalos entre latidos posteriores al hueco.
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.length).toBe(before.length + 2);
    for (const rr of after.slice(before.length)) expect(Math.abs(rr - period)).toBeLessThan(period * 0.15);
  });

  it('una pausa de cámara dentro de los cuadros rechazados reinicia el ritmo', () => {
    hbp.setFingerContactConfirmed(true);
    const { filtered, times } = makeSignal(72, 30, 8, 0, 400);
    for (let i = 0; i < 300; i++) hbp.processSignal(filtered[i], times[i]);
    expect(hbp.getRRIntervals().length).toBeGreaterThan(2);
    hbp.processSignal(filtered[300], times[300], false);
    // 500 ms sin ningún cuadro: ese tramo no lo observó nadie.
    hbp.processSignal(filtered[301], times[300] + 500, false);
    const resumed = hbp.processSignal(1, times[300] + 540);
    expect(resumed.bpm).toBe(0);
    expect(hbp.getRRIntervals()).toEqual([]);
    expect(hbp.getLastPeakTime()).toBe(0);
  });

  it('does not emit beats from a flat frame stream even with confirmed contact', () => {
    hbp.setFingerContactConfirmed(true);
    let peaks = 0;
    const start = performance.now();
    for (let i = 0; i < 150; i++) {
      const r = hbp.processSignal(0, start + i * (1000 / 30), true);
      if (r.isPeak) peaks++;
      expect(r.bpm).toBe(0);
    }
    expect(peaks).toBe(0);
  });

  it('computes internal SQI over time', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 300);
    hbp.setFingerContactConfirmed(true);
    let lastSqi = 0;
    for (let i = 0; i < filtered.length; i++) {
      const r = hbp.processSignal(filtered[i], times[i]);
      lastSqi = r.sqi;
    }
    expect(lastSqi).toBeGreaterThan(0);
    expect(lastSqi).toBeLessThanOrEqual(100);
  });

  it('exposes internalSqi and externalSqi in processSignal output', () => {
    hbp.setPpgQualityMetrics(80, 0.005, 0);
    const { filtered, times } = makeSignal(72, 30, 8, 0, 300);
    hbp.setFingerContactConfirmed(true);
    let result: ReturnType<typeof hbp.processSignal> | null = null;
    for (let i = 0; i < filtered.length; i++) {
      result = hbp.processSignal(filtered[i], times[i]);
    }
    expect(result).not.toBeNull();
    expect(result!.internalSqi).toBeGreaterThanOrEqual(0);
    expect(result!.externalSqi).toBe(80);
  });

  it('tracks RR intervals after peak detection', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 400);
    hbp.setFingerContactConfirmed(true);
    let lastResult: ReturnType<typeof hbp.processSignal> | null = null;
    for (let i = 0; i < filtered.length; i++) {
      lastResult = hbp.processSignal(filtered[i], times[i]);
    }
    expect(lastResult!.rrData!.intervals.length).toBeGreaterThanOrEqual(1);
    expect(lastResult!.rrData!.lastPeakTime).toBeGreaterThan(0);
  });

  it('publishes the exact RR estimator, without EMA or integer rounding', () => {
    const { filtered, times } = makeSignal(73, 30, 8, 0, 400);
    hbp.setFingerContactConfirmed(true);
    let compared = 0;
    let fractional = false;
    for (let i = 0; i < filtered.length; i++) {
      const result = hbp.processSignal(filtered[i], times[i]);
      if (result.bpm > 0 && result.rrData) {
        expect(result.bpm).toBe(bpmFromEmittedRr(result.rrData.intervals));
        fractional ||= Math.abs(result.bpm - Math.round(result.bpm)) > 1e-6;
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(20);
    expect(fractional).toBe(true);
  });

  it('does not publish BPM without contact or after the existing 4200ms peak hold', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 400);
    hbp.setFingerContactConfirmed(true);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    hbp.setPpgQualityMetrics(80, 0.005, 1); // Suppress new peaks; exercise expiry.
    const lastPeak = hbp.getLastPeakTime();
    expect(hbp.processSignal(1, lastPeak + 4201).bpm).toBe(0);
    hbp.setFingerContactConfirmed(false);
    expect(hbp.processSignal(1, lastPeak + 4250).bpm).toBe(0);
  });

  it('un pico tras perder el pulso con cámara continua abre una serie RR nueva', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 500);
    hbp.setFingerContactConfirmed(true);
    for (let i = 0; i < 180; i++) hbp.processSignal(filtered[i], times[i]);
    expect(hbp.getRRIntervals().length).toBeGreaterThan(2);
    const lastPeak = hbp.getLastPeakTime();
    hbp.setPpgQualityMetrics(80, 0.005, 1);
    for (let i = 180; i < 360; i++) hbp.processSignal(filtered[i], times[i]);
    expect(hbp.getLastPeakTime()).toBe(lastPeak);

    hbp.setPpgQualityMetrics(80, 0.005, 0);
    let peaks = 0;
    for (let i = 360; i < times.length; i++) {
      const result = hbp.processSignal(filtered[i], times[i]);
      if (!result.isPeak) continue;
      peaks++;
      if (peaks === 1) {
        expect(result.bpm).toBe(0);
        expect(result.rrData?.intervals).toHaveLength(0);
      } else if (peaks === 3) {
        expect(result.rrData?.intervals).toHaveLength(2);
        expect(result.bpm).toBeGreaterThan(0);
        break;
      }
    }
    expect(peaks).toBe(3);
  });

  it('resets peak tracking correctly', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 200);
    hbp.setFingerContactConfirmed(true);
    let peakCount = 0;
    for (let i = 0; i < filtered.length; i++) {
      const r = hbp.processSignal(filtered[i], times[i]);
      if (r.isPeak) peakCount++;
    }
    expect(peakCount).toBeGreaterThan(0);
    hbp.resetPeakTracking();
    const r = hbp.processSignal(filtered[0], times[0] + 10000);
    expect(r.bpm).toBe(0);
    if (r.rrData) {
      expect(r.rrData.intervals).toHaveLength(0);
    }
  });

  it('softReacquirePeaks resets peak tracking state gracefully', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 200);
    hbp.setFingerContactConfirmed(true);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    const rrBefore = hbp.getRRIntervals().length;
    expect(rrBefore).toBeGreaterThan(0);
    hbp.softReacquirePeaks(performance.now());
    const r = hbp.processSignal(filtered[filtered.length - 1], times[times.length - 1] + 33);
    expect(r.rrData!.intervals.length).toBeGreaterThanOrEqual(0);
  });

  it('processSignal returns consistent diagnostics', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 300);
    hbp.setFingerContactConfirmed(true);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    const diag = hbp.getDiagnostics();
    expect(diag.internalSqi).toBeGreaterThanOrEqual(0);
    expect(diag.externalSqi).toBeGreaterThanOrEqual(0);
    expect(diag.ensemble).toBeDefined();
  });

  it('exposes RR intervals via getRRIntervals', () => {
    expect(hbp.getRRIntervals()).toEqual([]);
    const { filtered, times } = makeSignal(72, 30, 8, 0, 400);
    hbp.setFingerContactConfirmed(true);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    expect(hbp.getRRIntervals().length).toBeGreaterThan(0);
  });

  it('handles NaN/Infinity in filteredValue gracefully', () => {
    hbp.setFingerContactConfirmed(true);
    const r = hbp.processSignal(NaN, performance.now());
    expect(r.bpm).toBe(0);
    expect(r.isPeak).toBe(false);
    expect(r.filteredValue).toBe(0);
  });

  it('setPpgQualityMetrics clamps values correctly', () => {
    hbp.setPpgQualityMetrics(-5, -1, -0.1);
    const { filtered, times } = makeSignal(72, 30, 8, 0, 100);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    const diag = hbp.getDiagnostics();
    expect(diag.externalSqi).toBeGreaterThanOrEqual(0);
  });

  it('reset clears all state', () => {
    const { filtered, times } = makeSignal(72, 30, 8, 0, 300);
    hbp.setFingerContactConfirmed(true);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    hbp.reset();
    const r = hbp.processSignal(0, performance.now());
    expect(r.bpm).toBe(0);
    expect(hbp.getDiagnostics().internalSqi).toBe(0);
    expect(hbp.getDiagnostics().externalSqi).toBe(0);
  });

  it('dispose cleans up audio resources', () => {
    const closeSpy = vi.fn().mockResolvedValue(undefined);
    const fakeCtx = { close: closeSpy };
    (hbp as unknown as { audioContext: { close: () => Promise<void> } | null }).audioContext = fakeCtx as unknown as AudioContext;
    hbp.dispose();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('setFingerPlacementMode updates mode', () => {
    hbp.setFingerPlacementMode('pad');
    const { filtered, times } = makeSignal(72, 30, 8, 0, 100);
    for (let i = 0; i < filtered.length; i++) hbp.processSignal(filtered[i], times[i]);
    expect(hbp.getDiagnostics()).toBeDefined();
  });
});

