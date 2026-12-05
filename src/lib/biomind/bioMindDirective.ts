/**
 * Directiva del BioMind Director: el LLM propone, este módulo valida.
 *
 * El modelo devuelve texto libre; aquí se extrae el objeto JSON, se verifican
 * tipos y rangos, y se recortan longitudes. Cualquier salida que no cumpla el
 * contrato se descarta (`null`) — el sistema determinista nunca ejecuta una
 * acción que el validador no haya aprobado.
 */

import { clamp } from '@/utils/math';

export type BioMindAction = 'guidance' | 'pressure' | 'wait';

export const BIOMIND_DIRECTIVE_TTL_MS = 15_000;
/** Confianza mínima para ejecutar una directiva del modelo. */
export const BIOMIND_MIN_CONFIDENCE = 0.35;

export interface BioMindDirective {
  action: BioMindAction;
  /** Qué decirle al usuario (español, corto). */
  instruction: string;
  /** Cuadrante sugerido 0-3, o null si no aplica. */
  region: number | null;
  /** Causa breve del diagnóstico del modelo. */
  rationale: string;
  /** Confianza declarada por el modelo [0..1]. */
  confidence: number;
  /** Reloj monotónico del momento de la observación. */
  observedAtMs: number;
}

const ACTIONS: readonly BioMindAction[] = ['guidance', 'pressure', 'wait'];
const MAX_INSTRUCTION = 160;
const MAX_RATIONALE = 200;

function clampText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max).trimEnd() : clean;
}

/**
 * Extrae y valida la directiva de la respuesta del modelo.
 * Tolera fences markdown y texto alrededor del JSON; devuelve `null` si el
 * resultado no cumple el contrato (acción desconocida, instrucción vacía).
 */
export function parseBioMindDirective(text: string, observedAtMs: number): BioMindDirective | null {
  if (typeof text !== 'string' || !text || !Number.isFinite(observedAtMs)) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;

  const action = ACTIONS.includes(obj.action as BioMindAction)
    ? (obj.action as BioMindAction)
    : null;
  if (!action) return null;

  const instruction = clampText(obj.instruction, MAX_INSTRUCTION);
  if (!instruction) return null;

  const region = typeof obj.region === 'number' && Number.isInteger(obj.region) &&
    obj.region >= 0 && obj.region <= 3
    ? obj.region
    : null;

  const confidence = typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
    ? clamp(obj.confidence, 0, 1)
    : 0.5;

  return {
    action,
    instruction,
    region,
    rationale: clampText(obj.rationale, MAX_RATIONALE),
    confidence,
    observedAtMs,
  };
}

/** Una directiva expira: el estado de la cámara cambia más rápido que el modelo. */
export function bioMindDirectiveExpired(
  directive: BioMindDirective,
  nowMs: number,
  ttlMs: number,
): boolean {
  return !Number.isFinite(nowMs) || nowMs < directive.observedAtMs ||
    nowMs - directive.observedAtMs > ttlMs;
}
