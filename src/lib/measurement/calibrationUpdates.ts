import { CALIBRATION_CONFIG } from '@/config/vitalThresholds';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import type { OpticalEnvironment } from '@/lib/vitals/opticalCalibrationModel';

/** Solo una PA con evidencia óptica de apoyo óptimo puede anclar el modelo. */
export function bpCalibrationRejection(
  measurement: VitalSignsResult['bloodPressure'],
): string | null {
  if (!['VALID', 'REQUIRES_CALIBRATION', 'CALIBRATION_EXPIRED'].includes(measurement.status) ||
      !measurement.value || !Number.isFinite(measurement.value.systolic) ||
      !Number.isFinite(measurement.value.diastolic)) {
    return 'No hay una estimación de presión calibrable. Repite la medición.';
  }
  if (!Number.isFinite(measurement.signalQuality?.sqi) ||
      measurement.signalQuality.sqi < CALIBRATION_CONFIG.BP_REFERENCE_MIN_SQI) {
    return 'La calidad de señal es insuficiente para calibrar la presión.';
  }
  const environment = measurement.diagnostics?.opticalEnvironment as Partial<OpticalEnvironment> | undefined;
  if (measurement.signalQuality.pressureState !== 'IDEAL' ||
      typeof environment?.contactPressureScore !== 'number' ||
      !Number.isFinite(environment.contactPressureScore) ||
      environment.contactPressureScore < 0 || environment.contactPressureScore > 1) {
    return 'El apoyo del dedo no quedó validado como óptimo. No se guardó la calibración de presión.';
  }
  return null;
}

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

export interface PulseReferenceCheck {
  /** El pulso medido y el de referencia describen el mismo momento. */
  matches: boolean;
  /** Medido − referencia, con signo y sin redondear (lpm). */
  differenceBpm: number;
  toleranceBpm: number;
}

/**
 * El pulso se cuenta latido a latido: no se corrige con un desvío fijo. La
 * referencia sirve para comprobar que la medición usada para calibrar oxígeno
 * y presión coincide con el instrumento real; si no coincide, no se calibra.
 * Devuelve null cuando no hay un pulso medido válido o la referencia no sirve.
 */
export function checkPulseReference(
  heartRate: VitalSignsResult['heartRate'],
  referenceBpm: number,
): PulseReferenceCheck | null {
  const measured = heartRate.value;
  if (heartRate.status !== 'VALID' || measured === null || !Number.isFinite(measured) || measured <= 0) return null;
  if (!Number.isFinite(referenceBpm) ||
      referenceBpm < CALIBRATION_CONFIG.PULSE_REFERENCE_MIN_BPM ||
      referenceBpm > CALIBRATION_CONFIG.PULSE_REFERENCE_MAX_BPM) return null;
  const toleranceBpm = Math.max(
    CALIBRATION_CONFIG.PULSE_REFERENCE_TOLERANCE_BPM,
    referenceBpm * CALIBRATION_CONFIG.PULSE_REFERENCE_TOLERANCE_FRACTION,
  );
  const differenceBpm = measured - referenceBpm;
  return { matches: Math.abs(differenceBpm) <= toleranceBpm, differenceBpm, toleranceBpm };
}
