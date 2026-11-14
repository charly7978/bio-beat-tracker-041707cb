import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';

/** Only update an actually measured modality; never manufacture a valid reading. */
export function buildCalibrationUpdates(
  results: VitalSignsResult,
  adjustments: { bp?: { systolic: number; diastolic: number }; spo2Offset?: number },
): Partial<VitalSignsResult> {
  const updates: Partial<VitalSignsResult> = {};
  const bp = results.bloodPressure;
  if (adjustments.bp && bp.status === 'VALID' && bp.value &&
      Number.isFinite(bp.value.systolic) && Number.isFinite(bp.value.diastolic) &&
      Number.isFinite(adjustments.bp.systolic) && Number.isFinite(adjustments.bp.diastolic)) {
    updates.bloodPressure = { ...bp, value: adjustments.bp };
  }
  const spo2 = results.spo2;
  if (adjustments.spo2Offset !== undefined && Number.isFinite(adjustments.spo2Offset) &&
      spo2.status === 'VALID' && spo2.value !== null && Number.isFinite(spo2.value)) {
    const value = spo2.value + adjustments.spo2Offset;
    if (Number.isFinite(value)) updates.spo2 = { ...spo2, value };
  }
  return updates;
}