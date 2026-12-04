/**
 * MEASUREMENT WORLD — estado estructurado y versionado de una medición.
 *
 * Es el "mundo" que cualquier cerebro cognitivo (BioMind futuro, depurador,
 * analista) recibe en lugar de datos crudos: un snapshot compacto, determinista
 * y con procedencia, desde el cual se puede razonar sin acceso al vídeo.
 *
 * Contrato (v1):
 *  - Determinista: mismas entradas → mismo hash. Una reproducción debe
 *    producir el mismo mundo.
 *  - Sin texto abierto ambiguo: todos los campos son tipados.
 *  - Las contradicciones se REPRESENTAN, no se ocultan (p.ej. vital usable
 *    sin provenance, incidentes críticos activos).
 *  - confidence NO es una opinión: se deriva de cobertura, SQI e integridad.
 */
import type { IntegritySnapshot } from './integritySentinel';
import type { MeasurementInterpretation, VitalReading } from './measurementInterpreter';
import type { EscalationDecision } from './escalationPolicy';

export const MEASUREMENT_WORLD_VERSION = 'world-v1' as const;

export interface WorldVital {
  status: string;
  /** Valor numérico simple o null; objetos anidados se aplanan a primitivos. */
  value: number | string | null;
  confidence: number | null;
  usable: boolean;
  hasProvenance: boolean;
}

export interface MeasurementWorld {
  version: typeof MEASUREMENT_WORLD_VERSION;
  /** Instante de la decisión (performance.now() del router, base monótona). */
  timestampMs: number;
  vitals: Record<string, WorldVital>;
  signalQuality: number;
  integrity: {
    totalIncidents: number;
    criticalIncidents: number;
    warnIncidents: number;
    /** Tipos de incidente activos (sin detalle: el mundo es compacto). */
    activeIncidentTypes: string[];
  };
  interpretation: {
    level: MeasurementInterpretation['level'];
    score: number;
  };
  escalation: {
    level: EscalationDecision['level'];
    policyVersion: string;
    triggers: string[];
  };
  /** Contradicciones explícitas detectadas en el estado (nunca se ocultan). */
  contradictions: string[];
}

/** Serialización canónica: claves de objeto ordenadas en todos los niveles. */
function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalize((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(',')}}`;
}

/** Hash FNV-1a determinista sobre JSON canónico (claves ordenadas). */
export function worldHash(world: MeasurementWorld): string {
  const canonical = canonicalize(world);
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function flattenValue(value: unknown): number | string | null {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    // PA: {systolic, diastolic} → "sys/dia"; arritmia: count → número.
    if (typeof o.systolic === 'number' && typeof o.diastolic === 'number') {
      return `${o.systolic}/${o.diastolic}`;
    }
    if (typeof o.count === 'number') return o.count;
    if (typeof o.status === 'string') return o.status;
    return null;
  }
  return null;
}

export interface BuildWorldInput {
  vitals: Record<string, VitalReading | undefined>;
  perVitalUsable: Record<string, boolean>;
  signalQuality: number;
  integrity?: IntegritySnapshot;
  interpretation: MeasurementInterpretation;
  escalation: EscalationDecision;
  timestampMs: number;
}

/**
 * Construye el MeasurementWorld de una medición. Función pura: no lee
 * estado global, no toca reloj — el timestamp entra por parámetro.
 */
export function buildMeasurementWorld(input: BuildWorldInput): MeasurementWorld {
  const { vitals, perVitalUsable, signalQuality, integrity, interpretation, escalation, timestampMs } = input;

  const worldVitals: Record<string, WorldVital> = {};
  const contradictions: string[] = [];

  for (const [name, v] of Object.entries(vitals)) {
    const usable = perVitalUsable[name] ?? false;
    const hasProvenance = usable && v?.provenance != null;
    worldVitals[name] = {
      status: v?.status ?? 'MISSING',
      value: flattenValue(v?.value),
      confidence: typeof v?.confidence === 'number' ? v.confidence : null,
      usable,
      hasProvenance,
    };
    if (usable && !hasProvenance) {
      contradictions.push(`VITAL_WITHOUT_PROVENANCE:${name}`);
    }
  }

  const incidents = integrity?.incidents ?? [];
  const criticalIncidents = incidents.filter((i) => i.severity === 'CRITICAL').length;
  const warnIncidents = incidents.filter((i) => i.severity === 'WARN').length;
  const activeIncidentTypes = [...new Set(incidents.map((i) => i.incident))];

  if (criticalIncidents > 0) {
    contradictions.push(`ACTIVE_CRITICAL_INCIDENTS:${criticalIncidents}`);
  }
  if (interpretation.level === 'NONE' && Object.values(perVitalUsable).some(Boolean)) {
    contradictions.push('USABLE_VITALS_BUT_NONE_LEVEL');
  }
  if (escalation.level !== 'NONE' && interpretation.level === 'NONE') {
    contradictions.push('ESCALATION_WITHOUT_RELIABLE_MEASUREMENT');
  }

  return {
    version: MEASUREMENT_WORLD_VERSION,
    timestampMs,
    vitals: worldVitals,
    signalQuality,
    integrity: {
      totalIncidents: incidents.length,
      criticalIncidents,
      warnIncidents,
      activeIncidentTypes,
    },
    interpretation: { level: interpretation.level, score: interpretation.score },
    escalation: {
      level: escalation.level,
      policyVersion: escalation.policyVersion,
      triggers: escalation.triggers,
    },
    contradictions,
  };
}
