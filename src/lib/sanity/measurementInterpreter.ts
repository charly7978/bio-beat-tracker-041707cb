/**
 * MEASUREMENT INTERPRETER — inteligencia de dominio determinista.
 *
 * Traduce una medición completa (vitales + calidad de señal + incidentes de
 * integridad) a un veredicto estructurado y honesto: qué tan confiable es el
 * conjunto, qué falta, qué cautelas aplican. Es la semilla de la capa
 * interpretativa de BioMind: reglas de dominio explícitas y auditables,
 * nunca una afirmación clínica que la cámara no puede sostener.
 *
 * Principios del repo aplicados aquí:
 *  - "No reading" > false reading: si falta cobertura, el veredicto lo dice.
 *  - Sin claims clínicos: todo output es "estimación", nunca diagnóstico.
 *  - Determinista: mismas entradas → mismas salidas (testeable, auditable).
 */
import type { IntegritySnapshot } from './integritySentinel';

export type InterpretationLevel = 'NONE' | 'LOW' | 'MODERATE' | 'HIGH';

export interface VitalReading {
  status: string;
  value: unknown;
  confidence?: number;
  provenance?: unknown;
}

export interface InterpretationInput {
  vitals: Record<string, VitalReading | undefined>;
  signalQuality: number;
  integrity?: IntegritySnapshot;
}

export interface VitalInterpretation {
  name: string;
  status: string;
  /** true si el vital aporta un valor publicable (status VALID + valor). */
  usable: boolean;
  hasProvenance: boolean;
}

export interface MeasurementInterpretation {
  level: InterpretationLevel;
  /** 0-100: cobertura de vitales usables ponderada por calidad de señal. */
  score: number;
  /** Resumen de una línea para UI/registro. */
  summary: string;
  /** Cautelas honestas (qué NO se pudo medir, incidentes activos, límites). */
  cautions: string[];
  perVital: VitalInterpretation[];
}

const VALID_STATUSES = new Set(['VALID', 'REQUIRES_CALIBRATION', 'CALIBRATION_EXPIRED']);

/** Vitals que forman el núcleo de una medición completa. */
const CORE_VITALS = ['heartRate', 'spo2', 'bloodPressure'] as const;

function hasValue(v: VitalReading | undefined): boolean {
  if (!v) return false;
  const val = v.value;
  if (val == null) return false;
  if (typeof val === 'number') return Number.isFinite(val) && val !== 0;
  if (typeof val === 'object') {
    return Object.values(val as Record<string, unknown>).some(
      (x) => typeof x === 'number' && x !== 0,
    );
  }
  return false;
}

function vitalUsable(v: VitalReading | undefined, name?: string): boolean {
  if (!v || !VALID_STATUSES.has(v.status)) return false;
  // La arritmia es una clasificación (presente/ausente), no una magnitud:
  // un veredicto VALID con count 0 ES una lectura usable.
  if (name === 'arrhythmia') return true;
  return hasValue(v);
}

/**
 * Interpreta una medición. `signalQuality` es el SQI 0-100 de la sesión;
 * `integrity` es el snapshot del Sentinel (opcional: sin él no hay penalidad
 * de incidentes, pero la cobertura/estados sí se evalúan igual).
 */
export function interpretMeasurement(input: InterpretationInput): MeasurementInterpretation {
  const { vitals, signalQuality, integrity } = input;
  const cautions: string[] = [];
  const perVital: VitalInterpretation[] = [];

  let usableCount = 0;
  let provenanceCount = 0;
  for (const [name, v] of Object.entries(vitals)) {
    const usable = vitalUsable(v, name);
    const hasProvenance = usable && v?.provenance != null;
    if (usable) {
      usableCount += 1;
      if (hasProvenance) provenanceCount += 1;
    }
    perVital.push({
      name,
      status: v?.status ?? 'MISSING',
      usable,
      hasProvenance,
    });
    if (!usable && CORE_VITALS.includes(name as (typeof CORE_VITALS)[number])) {
      cautions.push(`No se pudo medir ${name} con confianza suficiente.`);
    }
  }

  // Cobertura: fracción de vitales núcleo usables (máx 3).
  const coreUsable = CORE_VITALS.filter((n) => vitalUsable(vitals[n], n)).length;
  const coverage = coreUsable / CORE_VITALS.length;

  // Score: cobertura (60%) + calidad de señal (40%), penalizado por incidentes.
  const sqiNorm = Math.max(0, Math.min(100, signalQuality)) / 100;
  let score = Math.round(coverage * 60 + sqiNorm * 40);

  const blockingIncidents = (integrity?.incidents ?? []).filter(
    (i) => i.severity === 'CRITICAL',
  ).length;
  if (blockingIncidents > 0) {
    score = Math.max(0, score - blockingIncidents * 15);
    cautions.push('Se detectaron inconsistencias de integridad durante la medición; los valores deben interpretarse con cautela.');
  }

  const warnIncidents = (integrity?.incidents ?? []).filter(
    (i) => i.severity === 'WARN',
  ).length;
  if (warnIncidents > 0 && blockingIncidents === 0) {
    cautions.push('La señal presentó irregularidades menores durante la medición.');
  }

  if (usableCount === 0) {
    cautions.push('Ningún vital alcanzó estado publicable: no hay lectura confiable.');
  }
  if (usableCount > 0 && provenanceCount < usableCount) {
    cautions.push('Algunos valores carecen de bloque de procedencia completo.');
  }
  cautions.push('Estimación por cámara; no sustituye una medición clínica profesional.');

  let level: InterpretationLevel;
  if (usableCount === 0 || score < 30) level = 'NONE';
  else if (score < 55) level = 'LOW';
  else if (score < 80) level = 'MODERATE';
  else level = 'HIGH';

  const coreNames = CORE_VITALS.map((n) => {
    const v = vitals[n];
    return v?.status === 'VALID' ? n : null;
  }).filter(Boolean);
  const summary =
    level === 'NONE'
      ? 'Sin lectura confiable en esta medición.'
      : `Medición ${level === 'HIGH' ? 'confiable' : level === 'MODERATE' ? 'moderada' : 'de baja confianza'}: ${coreUsable}/3 vitales núcleo válidos (${coreNames.join(', ') || 'ninguno'}).`;

  return { level, score, summary, cautions, perVital };
}
