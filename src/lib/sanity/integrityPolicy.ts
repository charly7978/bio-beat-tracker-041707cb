/**
 * INTEGRITY POLICY — traduce incidentes del Sentinel en decisiones.
 *
 * El Sentinel observa y registra; ESTA capa decide qué hacer con ello:
 *  - BLOCK_RESULT  → la medición no puede guardarse como final (el intento
 *                    se audita igual, con los incidentes adjuntos).
 *  - WARN_USER     → el usuario debe enterarse (toast throttled por incidente).
 *  - LOG           → solo queda en diagnósticos/DB.
 *
 * Función pura: sin estado, sin efectos. Los umbrales de acción ya viven en
 * cada IntegrityIncident (severity/action asignados por el Sentinel).
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { IntegrityIncident, IntegritySnapshot } from './integritySentinel';

export interface IntegrityVerdict {
  /** true si algún incidente activo prohíbe guardar la medición como final. */
  blockSave: boolean;
  /** Razones estables para `reasons[]` de la política de guardado. */
  blockReasons: string[];
  /** Incidentes que ameritan aviso al usuario, deduplicados por tipo+sujeto. */
  userWarnings: IntegrityIncident[];
  /** Incidentes solo registrados (LOG). */
  loggedOnly: number;
}

/** Incidentes que invalidan una medición final si ocurrieron en la sesión. */
const BLOCKING_TYPES = new Set<IntegrityIncident['incident']>([
  'TIMESTAMP_INCOHERENT',
  'DISPLAY_WITHOUT_SOURCE',
  'VALUE_WITHOUT_PROVENANCE',
]);

/**
 * Evalúa el snapshot del Sentinel. El registro es por sesión (el sentinel
 * hace reset al iniciar contacto). `nowMs` es el instante de la decisión:
 * solo incidentes vistos dentro de BLOCK_RECENCY_MS pueden bloquear el
 * guardado — un incidente recuperado no arrastra su veto a la medición final.
 */
export function evaluateIntegrity(
  snapshot: IntegritySnapshot | undefined | null,
  nowMs: number,
): IntegrityVerdict {
  const verdict: IntegrityVerdict = {
    blockSave: false,
    blockReasons: [],
    userWarnings: [],
    loggedOnly: 0,
  };
  if (!snapshot) return verdict;

  const blockingCutoff = nowMs - VITAL_THRESHOLDS.INTEGRITY.BLOCK_RECENCY_MS;
  const blockReasons = new Set<string>();
  // Warnings deduplicados por tipo+sujeto quedándose con el episodio más
  // reciente (el sentinel puede emitir un incidente nuevo tras expirar el
  // cooldown; el array puede contener ambos).
  const latestByKey = new Map<string, IntegrityIncident>();
  for (const inc of snapshot.incidents) {
    if (inc.lastSeenAt >= blockingCutoff && BLOCKING_TYPES.has(inc.incident)) {
      verdict.blockSave = true;
      blockReasons.add(`INTEGRITY_${inc.incident}_${inc.subject.toUpperCase()}`);
    }
    const key = `${inc.incident}:${inc.subject}`;
    const prev = latestByKey.get(key);
    if (!prev || inc.lastSeenAt > prev.lastSeenAt) latestByKey.set(key, inc);
  }
  verdict.blockReasons = [...blockReasons];
  for (const inc of latestByKey.values()) {
    if (inc.action === 'WARN_USER' || inc.severity === 'CRITICAL') {
      verdict.userWarnings.push(inc);
    } else {
      verdict.loggedOnly += 1;
    }
  }
  return verdict;
}
