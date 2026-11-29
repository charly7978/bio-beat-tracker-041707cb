import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';

/** Only update an actually measured modality; never manufacture a valid reading. */
export function buildCalibrationUpdates(
  results: VitalSignsResult,
  adjustments: { bp?: { systolic: number; diastolic: number }; spo2Value?: number },
): Partial<VitalSignsResult> {
  const updates: Partial<VitalSignsResult> = {};
  const bp = results.bloodPressure;
  if (adjustments.bp && bp.status === 'VALID' && bp.value &&
      Number.isFinite(bp.value.systolic) && Number.isFinite(bp.value.diastolic) &&
      Number.isFinite(adjustments.bp.systolic) && Number.isFinite(adjustments.bp.diastolic)) {
    updates.bloodPressure = { ...bp, value: adjustments.bp };
  }
  const spo2 = results.spo2;
  if (adjustments.spo2Value !== undefined && Number.isFinite(adjustments.spo2Value) &&
      spo2.status === 'VALID' && spo2.value !== null && Number.isFinite(spo2.value)) {
    updates.spo2 = { ...spo2, value: adjustments.spo2Value };
  }
  return updates;
}
