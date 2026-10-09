/**
 * Cadencia del HR real → worker (path gym).
 *
 * El worker sintoniza el pasabanda adaptativo y evalúa el retardo de grupo con
 * el HR que mide el hilo principal. Si solo se re-envía cuando cambia el latido
 * redondeado, un pulso estable deja la banda congelada: la regla aquí es
 * re-enviar también por tiempo, al menos una vez por intervalo.
 *
 * Estado mutable en el sitio (cero allocs en el hot path del router).
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

/** Re-envío mínimo del HR real al worker (ms). */
export const GYM_BPM_HINT_INTERVAL_MS =
  VITAL_THRESHOLDS.ROUTER.GYM_BPM_HINT_INTERVAL_MS;

export interface GymBpmHintState {
  /** Último HR publicado al worker (0 = sin lectura). */
  bpm: number;
  /** Timestamp (performance.now) de la última publicación. */
  atMs: number;
}

export function createGymBpmHintState(): GymBpmHintState {
  return { bpm: 0, atMs: Number.NEGATIVE_INFINITY };
}

/**
 * Decide si el HR `bpm` debe publicarse ahora y, si procede, consume el estado.
 * Publica cuando cambia el valor o cuando ya pasó el intervalo sin publicación
 * (re-arma la banda tras un reset del worker o con un pulso que no cambia).
 */
export function updateGymBpmHintState(
  state: GymBpmHintState,
  bpm: number,
  nowMs: number,
  intervalMs: number = GYM_BPM_HINT_INTERVAL_MS,
): boolean {
  const due = bpm !== state.bpm || nowMs - state.atMs >= intervalMs;
  if (due) {
    state.bpm = bpm;
    state.atMs = nowMs;
  }
  return due;
}
