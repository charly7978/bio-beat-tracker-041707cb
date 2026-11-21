import type { VitalSignsResult } from '../../modules/vital-signs/VitalSignsProcessor';
import { extractPhysiologicalEvidence, type PhysiologicalEvidence } from './physiologicalEvidence';

type RiskDomain = 'cardiovascular' | 'respiratory' | 'arrhythmia' | 'hypertension' | 'hypoxia';
type RiskCategories = Record<RiskDomain, number | null>;

export interface HealthRiskScore {
  /** Índice heurístico orientativo, no una probabilidad clínica. */
  overall: number | null;
  categories: RiskCategories;
  flags: string[];
  recommendations: string[];
  timeline: 'IMMEDIATE' | 'SOON' | 'MONITOR' | 'NORMAL' | 'INSUFFICIENT';
  evidence: PhysiologicalEvidence;
}

interface RiskWeights {
  base: number;
  age: number;
  bmi: number;
  smoking: number;
  diabetes: number;
  familyHistory: number;
}

const WEIGHTS: Record<RiskDomain, number> = {
  cardiovascular: 0.30,
  respiratory: 0.15,
  arrhythmia: 0.20,
  hypertension: 0.20,
  hypoxia: 0.15,
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Fusionar solamente categorías disponibles; nunca equiparar desconocido a cero. */
function weightedAvailable(parts: Array<{ value: number | null; weight: number }>): number | null {
  let total = 0;
  let weight = 0;
  for (const part of parts) {
    if (part.value === null || !Number.isFinite(part.value)) continue;
    total += clamp01(part.value) * part.weight;
    weight += part.weight;
  }
  return weight > 0 ? clamp01(total / weight) : null;
}

export class HealthRiskAnalyzer {
  analyze(
    vitals: VitalSignsResult,
    profile?: Partial<RiskWeights>,
    age?: number,
  ): HealthRiskScore {
    const evidence = extractPhysiologicalEvidence(vitals);
    const hr = evidence.heartRate;
    const spo2 = evidence.spo2;
    const bp = evidence.bloodPressure;
    const respiration = evidence.respiration;

    const cardio = weightedAvailable([
      { value: hr === null ? null : clamp01(Math.abs(hr - 72) / 120), weight: 0.45 },
      { value: bp === null ? null : clamp01(Math.abs(bp.systolic - 120) / 160), weight: 0.35 },
      { value: bp === null ? null : clamp01(Math.abs(bp.diastolic - 80) / 80), weight: 0.20 },
    ]);

    const profileAge = typeof age === 'number' && Number.isFinite(age) ? age : profile?.age;
    const profileWeight =
      (typeof profileAge === 'number' && Number.isFinite(profileAge) && profileAge > 40
        ? clamp01((profileAge - 40) / 60) * 0.1 : 0) +
      (profile?.smoking ? 0.1 : 0) +
      (profile?.diabetes ? 0.1 : 0) +
      (profile?.familyHistory ? 0.05 : 0);
    const cardiovascular = cardio === null ? null : clamp01(cardio + profileWeight);

    const respiratory = weightedAvailable([
      { value: spo2 === null ? null : spo2 >= 97 ? 0 : spo2 >= 95 ? 0.2 : spo2 >= 92 ? 0.5 : spo2 >= 88 ? 0.75 : 1, weight: 0.6 },
      { value: respiration === null ? null : clamp01((respiration - 20) / 20), weight: 0.4 },
    ]);

    const hypertension = bp === null ? null : clamp01(
      clamp01((bp.systolic - 120) / 160) * 0.6 +
      clamp01((bp.diastolic - 80) / 80) * 0.4
    );

    // La frecuencia cardíaca por sí sola NO modifica la estimación de hipoxemia.
    const hypoxia = spo2 === null ? null : clamp01((98 - spo2) / 15);
    const arrhythmia = evidence.pulseIrregularity;

    const categories: RiskCategories = {
      cardiovascular, respiratory, arrhythmia, hypertension, hypoxia,
    };

    const overall = weightedAvailable(
      (Object.keys(WEIGHTS) as RiskDomain[]).map(key => ({
        value: categories[key], weight: WEIGHTS[key],
      }))
    );
    const flags = this.generateFlags(categories, evidence);
    const timeline = this.determineTimeline(overall, flags, evidence);

    return {
      overall: overall === null ? null : Math.round(overall * 100) / 100,
      categories, flags, timeline, evidence,
      recommendations: this.generateRecommendations(categories, flags, evidence),
    };
  }

  private generateFlags(categories: RiskCategories, evidence: PhysiologicalEvidence): string[] {
    const flags: string[] = [];
    if (categories.hypertension !== null && categories.hypertension > 0.7) flags.push('HIPERTENSION_SEVERA');
    else if (categories.hypertension !== null && categories.hypertension > 0.4) flags.push('HIPERTENSION_MODERADA');
    if (categories.hypoxia !== null && categories.hypoxia > 0.7) flags.push('HIPOXIA_SEVERA');
    else if (categories.hypoxia !== null && categories.hypoxia > 0.4) flags.push('HIPOXIA_MODERADA');
    if (categories.arrhythmia !== null && categories.arrhythmia > 0.7) flags.push('ARRITMIA_SEVERA');
    else if (categories.arrhythmia !== null && categories.arrhythmia > 0.4) flags.push('ARRITMIA_MODERADA');
    if (categories.cardiovascular !== null && categories.cardiovascular > 0.6) flags.push('RIESGO_CARDIOVASCULAR_ELEVADO');
    if (evidence.heartRate !== null && evidence.heartRate > 100) flags.push('TAQUICARDIA');
    if (evidence.heartRate !== null && evidence.heartRate < 50) flags.push('BRADICARDIA');
    if (evidence.bloodPressure !== null &&
        (evidence.bloodPressure.systolic >= 180 || evidence.bloodPressure.diastolic >= 120)) {
      flags.push('CRISIS_HIPERTENSIVA');
    }
    if (evidence.spo2 !== null && evidence.spo2 < 90) flags.push('DESATURACION_CRITICA');
    return flags;
  }

  private determineTimeline(
    overall: number | null,
    flags: string[],
    evidence: PhysiologicalEvidence,
  ): HealthRiskScore['timeline'] {
    if (flags.some(f => ['CRISIS_HIPERTENSIVA', 'DESATURACION_CRITICA',
      'HIPOXIA_SEVERA', 'HIPERTENSION_SEVERA', 'ARRITMIA_SEVERA'].includes(f))) return 'IMMEDIATE';
    if (flags.some(f => ['HIPERTENSION_MODERADA', 'HIPOXIA_MODERADA',
      'ARRITMIA_MODERADA', 'RIESGO_CARDIOVASCULAR_ELEVADO'].includes(f))) return 'SOON';
    if (overall !== null && overall > 0.2) return 'MONITOR';
    // No etiquetar NORMAL a un solo pulso o a datos parcialmente ausentes.
    if (evidence.observedCount < 3 || overall === null) return 'INSUFFICIENT';
    return 'NORMAL';
  }

  private generateRecommendations(
    categories: RiskCategories,
    flags: string[],
    evidence: PhysiologicalEvidence,
  ): string[] {
    const recs: string[] = [];
    if (evidence.observedCount < 3) {
      recs.push('Evaluación parcial: faltan señales verificables. La ausencia de datos no indica normalidad.');
    }
    if (flags.includes('DESATURACION_CRITICA') || flags.includes('HIPOXIA_SEVERA')) {
      recs.push('La estimación óptica sugiere saturación baja: compruebe con un oxímetro de referencia y busque atención urgente si hay síntomas.');
    }
    if (flags.includes('CRISIS_HIPERTENSIVA')) {
      recs.push('La estimación de presión es elevada: confirme con un tensiómetro validado; solicite atención urgente si hay síntomas de alarma.');
    }
    if (flags.includes('HIPERTENSION_SEVERA') || flags.includes('HIPERTENSION_MODERADA')) {
      recs.push('Compruebe la presión con un tensiómetro validado antes de tomar decisiones.');
    }
    if (flags.includes('ARRITMIA_SEVERA') || flags.includes('ARRITMIA_MODERADA')) {
      recs.push('Se observó irregularidad de pulso; un ECG es necesario para identificar el ritmo eléctrico.');
    }
    if (flags.includes('TAQUICARDIA')) {
      recs.push('Pulso elevado: interprete junto con actividad, síntomas y respiración, no como sustituto de SpO2.');
    }
    if (flags.includes('BRADICARDIA')) {
      recs.push('Pulso bajo: confirme la lectura si persiste o aparecen síntomas.');
    }
    if (evidence.context.includes('DESCENSO_OPTICO_Y_RESPIRACION_ELEVADA')) {
      recs.push('Saturación óptica y respiración cambiaron juntas: esta concordancia merece verificación independiente.');
    }
    if (evidence.context.includes('PULSO_ELEVADO_CON_SATURACION_CONSERVADA')) {
      recs.push('Pulso elevado con saturación conservada: no inferir oxígeno bajo solamente a partir del pulso.');
    }
    if (recs.length === 0 && evidence.observedCount >= 3 && flags.length === 0) {
      recs.push('No aparecen alertas en los indicadores disponibles; estos índices no equivalen a una evaluación clínica.');
    }
    if (recs.length === 0) {
      recs.push('Resultados orientativos; complete las señales de mejor calidad y verifique lecturas inesperadas.');
    }
    return recs;
  }
}

export const healthRiskAnalyzer = new HealthRiskAnalyzer();
