import { describe, expect, it } from 'vitest';
import {
  applyBpPhysicalCalibration,
  buildBpPhysicalCalibration,
  buildSpo2OpticalProfile,
  calibrationConditionWeight,
  pressureMorphologyQuality,
  resolveSpo2OpticalState,
  type OpticalEnvironment,
} from '../opticalCalibrationModel';

const NEUTRAL: OpticalEnvironment = {
  illuminantCctK: 5500,
  contactPressureScore: 0.5,
  blanching: 0,
  seal: 0.8,
};

describe('physical optical calibration', () => {
  it('builds an SpO2 profile that reproduces the reference in the same conditions', () => {
    const profile = buildSpo2OpticalProfile({
      referenceSpo2: 97,
      ratio: 0.703,
      environment: NEUTRAL,
      createdAt: 1,
    });
    expect(profile).not.toBeNull();
    expect(profile!.pathRatio).toBeGreaterThan(0);

    const state = resolveSpo2OpticalState({
      ratio: 0.703,
      environment: NEUTRAL,
      profile,
    });
    expect(state).not.toBeNull();
    expect(state!.saturationPct).toBeCloseTo(97, 4);
    expect(state!.calibrated).toBe(true);
    expect(state!.pressureAdjusted).toBe(false);
  });

  it('removes the published contact-pressure bias through the path ratio, not an offset', () => {
    const profile = buildSpo2OpticalProfile({
      referenceSpo2: 97,
      ratio: 0.703,
      environment: NEUTRAL,
    })!;
    const light = resolveSpo2OpticalState({
      ratio: 0.703,
      environment: { ...NEUTRAL, contactPressureScore: 0.0 },
      profile,
    })!;
    const heavy = resolveSpo2OpticalState({
      ratio: 0.703,
      environment: { ...NEUTRAL, contactPressureScore: 1.0 },
      profile,
    })!;

    expect(heavy.pressureBiasPct).toBeGreaterThan(0);
    expect(light.pressureBiasPct).toBeLessThan(0);
    expect(heavy.saturationPct).toBeLessThan(97);
    expect(light.saturationPct).toBeGreaterThan(97);
    expect(97 - heavy.saturationPct).toBeLessThanOrEqual(2.5);
    expect(light.saturationPct - 97).toBeLessThanOrEqual(2.5);
    expect(heavy.pathRatio).not.toBeCloseTo(profile.pathRatio, 9);
  });

  it('uses measured illuminant temperature to shift the inversion', () => {
    const profile = buildSpo2OpticalProfile({
      referenceSpo2: 97,
      ratio: 0.703,
      environment: NEUTRAL,
    })!;
    const warm = resolveSpo2OpticalState({
      ratio: 0.703,
      environment: { ...NEUTRAL, illuminantCctK: 3000 },
      profile,
    })!;
    const cool = resolveSpo2OpticalState({
      ratio: 0.703,
      environment: { ...NEUTRAL, illuminantCctK: 9000 },
      profile,
    })!;
    expect(warm.saturationPct).not.toBeCloseTo(cool.saturationPct, 3);
    expect(Math.abs(warm.saturationPct - cool.saturationPct)).toBeLessThan(10);
  });

  it('rejects references that cannot define a physical path ratio', () => {
    expect(buildSpo2OpticalProfile({ referenceSpo2: 97, ratio: 0 })).toBeNull();
    expect(buildSpo2OpticalProfile({ referenceSpo2: 60, ratio: 0.7 })).toBeNull();
    expect(buildSpo2OpticalProfile({ referenceSpo2: 97, ratio: 40 })).toBeNull();
  });

  it('keeps the uncalibrated nominal geometry within a plausible saturation range', () => {
    const state = resolveSpo2OpticalState({
      ratio: 0.703,
      environment: NEUTRAL,
      profile: null,
    });
    expect(state).not.toBeNull();
    expect(state!.saturationPct).toBeGreaterThan(90);
    expect(state!.saturationPct).toBeLessThanOrEqual(100);
    expect(state!.calibrated).toBe(false);
  });

  it('fits Windkessel parameters that reproduce the cuff reference', () => {
    const calibration = buildBpPhysicalCalibration({
      referenceSystolic: 120,
      referenceDiastolic: 80,
      indices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
      environment: NEUTRAL,
    });
    expect(calibration).not.toBeNull();
    expect(calibration!.mapRef).toBeCloseTo(80 + 40 / 3, 6);

    const applied = applyBpPhysicalCalibration({
      indices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
      environment: NEUTRAL,
      calibration,
    });
    expect(applied.calibrationWeight).toBeCloseTo(1, 6);
    expect(applied.resistanceIndex).toBeCloseTo(calibration!.resistanceRef, 6);
    expect(applied.complianceIndex).toBeCloseTo(calibration!.complianceRef, 6);
  });

  it('preserves subsequent measured changes instead of fixing pressure to the reference', () => {
    const indices = { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 };
    const calibration = buildBpPhysicalCalibration({ referenceSystolic: 120,
      referenceDiastolic: 80, indices, environment: NEUTRAL })!;
    const baseline = applyBpPhysicalCalibration({ indices, environment: NEUTRAL, calibration });
    const changed = applyBpPhysicalCalibration({
      indices: { ...indices, resistanceIndex: 0.4, complianceIndex: 0.5 },
      environment: NEUTRAL, calibration,
    });
    expect(changed.resistanceIndex - baseline.resistanceIndex).toBeCloseTo(0.1, 6);
    expect(changed.complianceIndex - baseline.complianceIndex).toBeCloseTo(-0.1, 6);
    indices.resistanceIndex = 0.9;
    expect(calibration.referenceIndices?.resistanceIndex).toBe(0.3);
  });

  it('does not apply old profiles without measured baseline indices', () => {
    const indices = { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 };
    const calibration = buildBpPhysicalCalibration({ referenceSystolic: 120,
      referenceDiastolic: 80, indices, environment: NEUTRAL })!;
    delete calibration.referenceIndices;
    const applied = applyBpPhysicalCalibration({ indices, environment: NEUTRAL, calibration });
    expect(applied.calibrationWeight).toBe(0);
    expect(applied.resistanceIndex).toBe(0.3);
  });

  it('rejects a missing morphological index instead of filling it', () => {
    expect(buildBpPhysicalCalibration({ referenceSystolic: 120, referenceDiastolic: 80,
      indices: { resistanceIndex: NaN, complianceIndex: 0.6, reflectionIndex: 0.2 },
      environment: NEUTRAL })).toBeNull();
  });

  it('decays the physical calibration weight as pressure moves away from reference', () => {
    const calibration = buildBpPhysicalCalibration({
      referenceSystolic: 120,
      referenceDiastolic: 80,
      indices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
      environment: NEUTRAL,
    });
    const same = applyBpPhysicalCalibration({
      indices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
      environment: NEUTRAL,
      calibration,
    });
    const far = applyBpPhysicalCalibration({
      indices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
      environment: { ...NEUTRAL, contactPressureScore: 1 },
      calibration,
    });
    expect(far.calibrationWeight).toBeLessThan(same.calibrationWeight);
    expect(far.calibrationWeight).toBeLessThan(0.5);
  });

  it('treats two missing illuminant temperatures as the same nominal condition', () => {
    const weight = calibrationConditionWeight(
      { ...NEUTRAL, illuminantCctK: null },
      { ...NEUTRAL, illuminantCctK: null },
    );
    expect(weight).toBeCloseTo(1, 6);
  });

  it('reports pressure morphology quality peaked at the transmural optimum', () => {
    expect(pressureMorphologyQuality(0.5)).toBeCloseTo(1, 6);
    expect(pressureMorphologyQuality(0)).toBeCloseTo(0, 6);
    expect(pressureMorphologyQuality(1)).toBeCloseTo(0, 6);
  });

  it('rejects incoherent cuff references', () => {
    expect(buildBpPhysicalCalibration({
      referenceSystolic: 80,
      referenceDiastolic: 120,
      indices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
    })).toBeNull();
    expect(buildBpPhysicalCalibration({
      referenceSystolic: 400,
      referenceDiastolic: 80,
      indices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
    })).toBeNull();
  });
});
