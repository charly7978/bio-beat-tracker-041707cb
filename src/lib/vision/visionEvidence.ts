import type { VisionEvidenceResult } from './visionTypes';

/**
 * FUSIÓN CONJUNTIVA DE EVIDENCIA (log-odds acotada).
 *
 * REGLA DURA: la geometría es un prior DÉBIL que solo puede RETRASAR un
 * veredicto favorable, nunca adelantarlo. `signalLogOdds` manda; el prior
 * geométrico está acotado a GEOMETRY_PRIOR_MAX y solo resta cuando la
 * geometría es pobre. Geometría perfecta + señal nula ⇒ decided=false.
 *
 * Fuentes: fusión bayesiana estándar en log-odds; asimetría exigida por el
 * invariante de honestidad del producto (cero falsos positivos por ML solo).
 */
const GEOMETRY_PRIOR_MAX = 0.6;
const GEOMETRY_FLOOR = 0.5;

export function fuseVisionEvidence(
  signalLogOdds: number,
  geometryOverall: number
): VisionEvidenceResult {
  const geo = Math.min(1, Math.max(0, geometryOverall));
  // Prior ∈ [-MAX, 0]: geometría buena no suma, geometría mala resta.
  const prior = -GEOMETRY_PRIOR_MAX * Math.max(0, GEOMETRY_FLOOR - geo) / GEOMETRY_FLOOR;
  const posterior = signalLogOdds + prior;
  const decided = posterior > 0 && geo >= GEOMETRY_FLOOR && signalLogOdds > 0;
  const reason = !decided
    ? 'INSUFFICIENT'
    : signalLogOdds > 0 && geo >= GEOMETRY_FLOOR
      ? 'BOTH'
      : signalLogOdds > 0
        ? 'SIGNAL_ONLY'
        : 'GEOMETRY_ONLY';
  // GEOMETRY_ONLY es inalcanzable por construcción (decided exige señal>0);
  // se conserva el literal para auditoría del tipo.
  return { posterior, decided, reason };
}
