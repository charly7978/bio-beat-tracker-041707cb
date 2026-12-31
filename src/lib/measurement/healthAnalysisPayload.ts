import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';

const USABLE = new Set(['VALID', 'REQUIRES_CALIBRATION', 'CALIBRATION_EXPIRED']);

/** Solo propiedad medida y publicable; ningún dato ausente se reemplaza por un valor normal. */
export function createHealthAnalysisPayload(
  vitalSigns: VitalSignsResult,
  quality: number,
  mode: 'full' | 'alert',
): Record<string, unknown> | null {
  if (!Number.isFinite(quality) || quality < 40 || quality > 100) return null;
  const payload: Record<string, unknown> = { quality, mode };

  const hr = vitalSigns.heartRate;
  if (USABLE.has(hr.status) && typeof hr.value === 'number' && Number.isFinite(hr.value) && hr.value > 0) {
    payload.heartRate = hr.value;
  }
  const spo2 = vitalSigns.spo2;
  if (USABLE.has(spo2.status) && typeof spo2.value === 'number' && Number.isFinite(spo2.value) && spo2.value > 0) {
    payload.spo2 = spo2.value;
  }
  const bp = vitalSigns.bloodPressure;
  const bpValue = bp.value;
  if (USABLE.has(bp.status) && bpValue &&
      Number.isFinite(bpValue.systolic) && Number.isFinite(bpValue.diastolic) &&
      bpValue.systolic > 0 && bpValue.diastolic > 0) {
    payload.systolic = bpValue.systolic;
    payload.diastolic = bpValue.diastolic;
  }
  const count = vitalSigns.arrhythmia.value?.count;
  if (vitalSigns.arrhythmia.status === 'VALID' && Number.isSafeInteger(count) && (count ?? -1) >= 0) {
    payload.arrhythmiaCount = count;
  }

  return payload.heartRate !== undefined || payload.spo2 !== undefined || payload.systolic !== undefined
    ? payload
    : null;
}
