import type { VitalSignsResult } from '../../modules/vital-signs/VitalSignsProcessor';

/**
 * Capa de evidencia observada. Una correlación entre señales no transforma una
 * observación en una medición de otra variable.
 *
 * Los estados VALID indican que el pipeline aceptó un valor; NO certifican
 * precisión clínica. Este módulo nunca completa signos faltantes con normales.
 */
export interface PhysiologicalEvidence {
  heartRate: number | null;
  spo2: number | null;
  bloodPressure: { systolic: number; diastolic: number } | null;
  respiration: number | null;
  pulseIrregularity: number | null;
  available: {
    heartRate: boolean;
    spo2: boolean;
    bloodPressure: boolean;
    respiration: boolean;
    pulseIrregularity: boolean;
  };
  coverage: number;
  observedCount: number;
  context: string[];
}

function positiveValid(value: number | null | undefined, status: string): number | null {
  return status === 'VALID' && typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

export function extractPhysiologicalEvidence(v: VitalSignsResult): PhysiologicalEvidence {
  const heartRate = positiveValid(v.heartRate?.value, v.heartRate?.status ?? '');
  const spo2 = positiveValid(v.spo2?.value, v.spo2?.status ?? '');
  const respiration = positiveValid(v.respiration?.value, v.respiration?.status ?? '');

  const rawPressure = v.bloodPressure?.value ?? null;
  const bloodPressure =
    v.bloodPressure?.status === 'VALID' &&
    rawPressure !== null &&
    Number.isFinite(rawPressure.systolic) &&
    Number.isFinite(rawPressure.diastolic) &&
    rawPressure.systolic > rawPressure.diastolic &&
    rawPressure.diastolic > 0
      ? { systolic: rawPressure.systolic, diastolic: rawPressure.diastolic }
      : null;

  const rhythm = v.arrhythmia?.value;
  const rawIrregularity = rhythm?.score;
  const isRhythmLearning = rhythm?.status?.startsWith('CALIBRANDO') ||
    rhythm?.status?.startsWith('APRENDIENDO');
  const pulseIrregularity =
    v.arrhythmia?.status === 'VALID' &&
    !isRhythmLearning &&
    typeof rawIrregularity === 'number' &&
    Number.isFinite(rawIrregularity) &&
    rawIrregularity >= 0 && rawIrregularity <= 1
      ? rawIrregularity
      : null;

  const available = {
    heartRate: heartRate !== null,
    spo2: spo2 !== null,
    bloodPressure: bloodPressure !== null,
    respiration: respiration !== null,
    pulseIrregularity: pulseIrregularity !== null,
  };

  const observedCount = Object.values(available).filter(Boolean).length;
  const context: string[] = [];

  // Corroboración entre dominios independientes; no corrige ni inventa SpO2.
  if (spo2 !== null && spo2 < 94 && respiration !== null && respiration > 22) {
    context.push('DESCENSO_OPTICO_Y_RESPIRACION_ELEVADA');
  }
  if (spo2 !== null && spo2 >= 95 && heartRate !== null && heartRate > 100) {
    context.push('PULSO_ELEVADO_CON_SATURACION_CONSERVADA');
  }
  if (heartRate !== null && heartRate > 100 && respiration !== null && respiration > 22) {
    context.push('ACTIVACION_CARDIORRESPIRATORIA');
  }
  if (bloodPressure !== null && heartRate !== null && heartRate > 100 &&
      bloodPressure.systolic >= 140) {
    context.push('PULSO_Y_PRESION_ELEVADOS');
  }

  return {
    heartRate, spo2, bloodPressure, respiration, pulseIrregularity,
    available, observedCount, coverage: observedCount / 5, context,
  };
}
