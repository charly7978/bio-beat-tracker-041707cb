import { describe, expect, it } from 'vitest';
import { bpCalibrationRejection, buildCalibrationUpdates, checkPulseReference } from '../calibrationUpdates';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import type { MeasurementStatus, VitalMeasurement } from '@/types/measurements';

function results(spo2: number | null, bp: { systolic: number; diastolic: number } | null, status: MeasurementStatus = 'VALID'): VitalSignsResult {
  const measurement = <T>(value: T | null): VitalMeasurement<T> => ({
    name: '', value, unit: '', timestamp: 0, confidence: 0.9, status, reason: '', diagnostics: {},
    signalQuality: { sqi: 80, perfusionIndex: 0.01, snr: null, periodicity: null, motionScore: null, saturationRatio: 0, frameDropRatio: 0, fpsEffective: 30, timestampJitterMs: 0 },
  });
  return {
    heartRate: measurement(72), spo2: measurement(spo2), bloodPressure: measurement(bp),
    respiration: measurement<number>(null), arrhythmia: measurement({ count: 0, status: '' }),
    signalQuality: 80, isCalibrating: false, calibrationProgress: 0,
  };
}

describe('calibration reading integrity', () => {
  it('never fills a missing measurement with 98 or 120/80', () => {
    expect(buildCalibrationUpdates(results(null, null), { bp: { systolic: 120, diastolic: 80 }, spo2Value: 98 })).toEqual({});
  });
  it('does not clamp a real oxygen result into a normal range', () => {
    expect(buildCalibrationUpdates(results(85, null), { spo2Value: 83 }).spo2?.value).toBe(83);
  });
  it('preserves floating point precision and does not modify the original reading', () => {
    const raw = results(95.25, { systolic: 131.25, diastolic: 84.5 });
    const update = buildCalibrationUpdates(raw, { spo2Value: 95.75 });
    expect(update.spo2?.value).toBe(95.75);
    expect(raw.spo2.value).toBe(95.25);
    expect(update.bloodPressure).toBeUndefined();
  });
  it('does not promote low quality measurements to VALID', () => {
    expect(buildCalibrationUpdates(results(95, { systolic: 120, diastolic: 80 }, 'LOW_SIGNAL_QUALITY'), { bp: { systolic: 125, diastolic: 85 }, spo2Value: 97 })).toEqual({});
  });
});

describe('pulse reference check', () => {
  const hr = (value: number | null, status: MeasurementStatus = 'VALID') => ({ ...results(null, null).heartRate, value, status });
  it('accepts a measured pulse within 5 bpm or 10 % of the real reading', () => {
    expect(checkPulseReference(hr(76.4), 72)).toEqual({ matches: true, differenceBpm: 76.4 - 72, toleranceBpm: 7.2 });
    expect(checkPulseReference(hr(45), 50)?.matches).toBe(true);
    expect(checkPulseReference(hr(110), 120)?.toleranceBpm).toBe(12);
  });
  it('rejects a measurement that disagrees with the real reading', () => {
    expect(checkPulseReference(hr(80), 72)?.matches).toBe(false);
    expect(checkPulseReference(hr(44), 50)?.matches).toBe(false);
  });
  it('never checks against a missing or non valid pulse', () => {
    expect(checkPulseReference(hr(null), 72)).toBeNull();
    expect(checkPulseReference(hr(0), 72)).toBeNull();
    expect(checkPulseReference(hr(72, 'LOW_SIGNAL_QUALITY'), 72)).toBeNull();
  });
  it('rejects references outside 30-220 bpm', () => {
    expect(checkPulseReference(hr(72), 25)).toBeNull();
    expect(checkPulseReference(hr(72), 230)).toBeNull();
    expect(checkPulseReference(hr(72), NaN)).toBeNull();
  });
});

describe('specific blood pressure calibration', () => {
  function bp() {
    const measurement = results(null, { systolic: 131.25, diastolic: 84.5 }).bloodPressure;
    measurement.signalQuality.pressureState = 'IDEAL';
    measurement.diagnostics.opticalEnvironment = { contactPressureScore: 0.5 };
    return measurement;
  }
  it('accepts measured pressure with optimal contact without a pulse reference', () => {
    expect(bpCalibrationRejection(bp())).toBeNull();
    expect(bpCalibrationRejection({ ...bp(), status: 'REQUIRES_CALIBRATION' })).toBeNull();
  });
  it.each(['HEAVY', 'LIGHT', 'NONE', undefined] as const)('rejects non optimal contact %s', (state) => {
    const measurement = bp();
    measurement.signalQuality.pressureState = state;
    expect(bpCalibrationRejection(measurement)).not.toBeNull();
  });
  it('rejects absent pressure evidence rather than substituting optimal pressure', () => {
    const measurement = bp();
    measurement.diagnostics = {};
    expect(bpCalibrationRejection(measurement)).not.toBeNull();
  });
  it('rejects poor or absent signal quality and artifact statuses', () => {
    for (const sqi of [49, NaN]) {
      const measurement = bp();
      measurement.signalQuality.sqi = sqi;
      expect(bpCalibrationRejection(measurement)).not.toBeNull();
    }
    expect(bpCalibrationRejection({ ...bp(), status: 'MOTION_ARTIFACT' })).not.toBeNull();
    expect(bpCalibrationRejection({ ...bp(), value: null })).not.toBeNull();
  });
});
