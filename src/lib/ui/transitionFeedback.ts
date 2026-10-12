/**
 * FEEDBACK POR TRANSICIÓN DE FASE — qué se siente cuando la pantalla cambia.
 *
 * Puro y testeable: dada la fase anterior y la nueva, devuelve la firma
 * háptica que debe emitirse (o null = silencio). El hook (`useHapticTick`)
 * ya sabe vibrar; esto decide CUÁNDO, en un solo sitio.
 *
 * Reglas:
 * - Hacia M2 (colocando→estabilizando): `phaseEnter` (progreso).
 * - Hacia M3 (midiendo): `phaseReady` (dato con valor) + hit-stop visual 80ms.
 * - Degradación (M3/M2 → M1, o pérdida de contacto): `degraded` + trauma-shake.
 * - Hacia M4 (resultado): `sessionEnd`.
 * - Mismo fase o M0_IDLE: silencio (no spamear al dedo).
 */
import type { MeasurementPhase } from '@/design/phaseModel';
import type { HapticSignature } from '@/feedback/hapticLanguage';

/** Hit-stop al verde real: congelar 60-100ms para que el logro "pese". */
export const HIT_STOP_MS = 80;

/** Trauma-shake al degradar: sacudida suave con decaimiento cuadrático. */
export const TRAUMA_SHAKE_MS = 450;
export const TRAUMA_SHAKE_PX = 3;

export function phaseTransitionSignature(
  prev: MeasurementPhase,
  next: MeasurementPhase,
): HapticSignature | null {
  if (prev === next) return null;
  if (next === 'M4_RESULT') return 'sessionEnd';
  if (next === 'M3_MEASURING' && prev !== 'M3_MEASURING') return 'phaseReady';
  if (next === 'M2_STABILIZING' && prev !== 'M2_STABILIZING') return 'phaseEnter';
  // Degradación: se cae de una fase rica a colocar/espera.
  if (
    (prev === 'M3_MEASURING' || prev === 'M2_STABILIZING') &&
    (next === 'M1_PLACING' || next === 'M0_IDLE')
  ) {
    return 'degraded';
  }
  return null;
}

/** ¿Esta transición merece hit-stop visual? Solo el paso a verde real. */
export function transitionHitStopMs(prev: MeasurementPhase, next: MeasurementPhase): number {
  if (prev !== 'M3_MEASURING' && next === 'M3_MEASURING') return HIT_STOP_MS;
  return 0;
}

/** ¿Esta transición merece trauma-shake? Solo degradaciones. */
export function transitionTrauma(prev: MeasurementPhase, next: MeasurementPhase): boolean {
  return phaseTransitionSignature(prev, next) === 'degraded';
}
