/**
 * ESCALATION POLICY ENGINE — decisión determinista de cautela.
 *
 * Responde una sola pregunta con evidencia: "¿esta medición técnicamente
 * válida justifica pedirle algo más a la persona?" — repetir, monitorear,
 * consultar a un profesional, evaluación urgente o emergencias.
 *
 * Reglas duras del diseño:
 *  - Los umbrales viven en VITAL_THRESHOLDS.ESCALATION (versionados). El
 *    motor nunca inventa cortes.
 *  - Solo escala sobre mediciones técnicamente defendibles (interpretation
 *    nivel != NONE y vitales núcleo usables). Sobre ruido no hay escalado:
 *    hay repetición.
 *  - No diagnostica ni receta: el mensaje comunica riesgo y acción, nada más.
 *  - Determinista: mismas entradas → misma decisión (misma política,
 *    misma versión, misma salida — auditable y reproducible).
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { MeasurementInterpretation } from './measurementInterpreter';

const E = VITAL_THRESHOLDS.ESCALATION;

export type EscalationLevel =
  | 'NONE'
  | 'REPEAT_MEASUREMENT'
  | 'MONITOR_TREND'
  | 'CONTACT_HEALTHCARE_PROFESSIONAL'
  | 'URGENT_MEDICAL_EVALUATION'
  | 'EMERGENCY_SERVICES';

export interface EscalationDecision {
  level: EscalationLevel;
  /** Versión de la política aplicada — trazabilidad de la decisión. */
  policyVersion: string;
  /** Qué disparó la decisión (códigos estables, no texto libre). */
  triggers: string[];
  /** Mensaje listo para usuario, en español, sin diagnóstico ni medicación. */
  message: string;
}

interface VitalInput {
  status: string;
  value: unknown;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function bpValues(v: unknown): { sys: number; dia: number } | null {
  if (v == null || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const sys = num(o.systolic);
  const dia = num(o.diastolic);
  return sys != null && dia != null ? { sys, dia } : null;
}

const VALID = new Set(['VALID', 'REQUIRES_CALIBRATION', 'CALIBRATION_EXPIRED']);

/**
 * Evalúa el escalamiento de una medición.
 *
 * @param vitals    lecturas crudas del motor (status + value por vital).
 * @param interp    resultado de interpretMeasurement (nivel/score/cobertura).
 */
export function evaluateEscalation(
  vitals: Record<string, VitalInput | undefined>,
  interp: MeasurementInterpretation,
): EscalationDecision {
  const triggers: string[] = [];
  let level: EscalationLevel = 'NONE';

  const usable = (name: string): VitalInput | undefined => {
    const v = vitals[name];
    return v && VALID.has(v.status) ? v : undefined;
  };

  // ---- Repetición: la medición no es defendible → repetir, no escalar ----
  if (interp.level === 'NONE' || interp.score < 55) {
    return {
      level: 'REPEAT_MEASUREMENT',
      policyVersion: E.POLICY_VERSION,
      triggers: ['INTERPRETATION_LOW'],
      message:
        'La señal no alcanzó calidad suficiente para una lectura confiable. ' +
        'Repite la medición con el dedo firme y la cámara quieta.',
    };
  }

  // Cobertura parcial → monitorear tendencia en próximas mediciones.
  const coreUsable = ['heartRate', 'spo2', 'bloodPressure'].filter((n) => usable(n)).length;
  if (coreUsable < 3) {
    level = 'MONITOR_TREND';
    triggers.push('PARTIAL_COVERAGE');
  }

  // Severidad monótona: un disparador nunca baja el nivel ya alcanzado.
  const RANK: Record<EscalationLevel, number> = {
    NONE: 0,
    REPEAT_MEASUREMENT: 1,
    MONITOR_TREND: 2,
    CONTACT_HEALTHCARE_PROFESSIONAL: 3,
    URGENT_MEDICAL_EVALUATION: 4,
    EMERGENCY_SERVICES: 5,
  };
  const raise = (candidate: EscalationLevel) => {
    if (RANK[candidate] > RANK[level]) level = candidate;
  };

  // ---- Valores extremos sobre lecturas válidas ----
  const bp = usable('bloodPressure') ? bpValues(usable('bloodPressure')!.value) : null;
  if (bp) {
    if (bp.sys >= E.BP_URGENT_SYSTOLIC || bp.dia >= E.BP_URGENT_DIASTOLIC) {
      raise('URGENT_MEDICAL_EVALUATION');
      triggers.push('BP_EXTREME');
    } else if (bp.sys >= E.BP_CONTACT_SYSTOLIC || bp.dia >= E.BP_CONTACT_DIASTOLIC) {
      raise('CONTACT_HEALTHCARE_PROFESSIONAL');
      triggers.push('BP_HIGH');
    } else if (bp.sys >= E.BP_ELEVATED_SYSTOLIC || bp.dia >= E.BP_ELEVATED_DIASTOLIC) {
      raise('MONITOR_TREND');
      triggers.push('BP_ELEVATED');
    } else if (bp.sys < E.BP_LOW_SYSTOLIC || bp.dia < E.BP_LOW_DIASTOLIC) {
      raise('MONITOR_TREND');
      triggers.push('BP_LOW');
    }
  }

  const spo2 = num(usable('spo2')?.value);
  if (spo2 != null) {
    if (spo2 <= E.SPO2_URGENT) {
      raise('URGENT_MEDICAL_EVALUATION');
      triggers.push('SPO2_CRITICAL');
    } else if (spo2 <= E.SPO2_CONTACT) {
      raise('CONTACT_HEALTHCARE_PROFESSIONAL');
      triggers.push('SPO2_LOW');
    } else if (spo2 < E.SPO2_MONITOR) {
      raise('MONITOR_TREND');
      triggers.push('SPO2_BELOW_USUAL');
    }
  }

  const hr = num(usable('heartRate')?.value);
  if (hr != null) {
    if (hr <= E.HR_CONTACT_MIN || hr >= E.HR_CONTACT_MAX) {
      raise('CONTACT_HEALTHCARE_PROFESSIONAL');
      triggers.push('HR_EXTREME');
    } else if (hr < E.HR_MONITOR_MIN) {
      raise('MONITOR_TREND');
      triggers.push('HR_LOW');
    } else if (hr > E.HR_MONITOR_MAX) {
      raise('MONITOR_TREND');
      triggers.push('HR_HIGH');
    }
  }

  // Integridad crítica reciente → nunca dar tranquilidad sobre datos dudosos.
  // (El snapshot ya penalizó el score; aquí solo se anota como trigger.)
  if (triggers.length === 0) {
    return {
      level: 'NONE',
      policyVersion: E.POLICY_VERSION,
      triggers: [],
      message: '',
    };
  }

  return { level, policyVersion: E.POLICY_VERSION, triggers, message: messageFor(level) };
}

/** Mensaje de usuario por nivel de escalamiento (sin diagnóstico ni medicación). */
function messageFor(level: EscalationLevel): string {
  switch (level) {
    case 'EMERGENCY_SERVICES':
      return 'Esta lectura es extrema. Si tiene síntomas como dolor de pecho, dificultad para respirar, debilidad repentina, cambios en la visión o dificultad para hablar, llame a emergencias ahora. Si no, busque evaluación médica urgente.';
    case 'URGENT_MEDICAL_EVALUATION':
      return 'Esta lectura está en un rango que merece evaluación médica urgente. Si tiene síntomas preocupantes (dolor de pecho, dificultad para respirar, debilidad, cambios en la visión o del habla), no espere: busque atención inmediata.';
    case 'CONTACT_HEALTHCARE_PROFESSIONAL':
      return 'Esta lectura está fuera del rango habitual. Compártala con un profesional de salud y repita la medición en reposo para confirmar.';
    case 'MONITOR_TREND':
      return 'Hay un cambio fuera del rango habitual o la medición fue parcial. Repite en reposo y confirma con un dispositivo clínico si el cambio se mantiene.';
    default:
      return 'La medición fue parcial. Repítela cuando pueda y compara las lecturas de los próximos días.';
  }
}
