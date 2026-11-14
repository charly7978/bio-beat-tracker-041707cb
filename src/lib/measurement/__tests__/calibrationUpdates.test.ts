import { describe, expect, it } from 'vitest';
import { buildCalibrationUpdates } from '../calibrationUpdates';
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
    expect(buildCalibrationUpdates(results(null, null), { bp: { systolic: 120, diastolic: 80 }, spo2Offset: 2 })).toEqual({});
  });
  it('does not clamp a real oxygen result into a normal range', () => {
    expect(buildCalibrationUpdates(results(85, null), { spo2Offset: -2 }).spo2?.value).toBe(83);
  });
  it('preserves floating point precision and does not modify the original reading', () => {
    const raw = results(95.25, { systolic: 131.25, diastolic: 84.5 });
    const update = buildCalibrationUpdates(raw, { spo2Offset: 0.5 });
    expect(update.spo2?.value).toBe(95.75);
    expect(raw.spo2.value).toBe(95.25);
    expect(update.bloodPressure).toBeUndefined();
  });
  it('does not promote low quality measurements to VALID', () => {
    expect(buildCalibrationUpdates(results(95, { systolic: 120, diastolic: 80 }, 'LOW_SIGNAL_QUALITY'), { bp: { systolic: 125, diastolic: 85 }, spo2Offset: 2 })).toEqual({});
  });
});