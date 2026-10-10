/**
 * Ciclo de vida de la retroalimentación frontal como MÁQUINA DE ESTADOS FINITA.
 *
 * Por qué una FSM (patrón Kyle Shevlin, `useReducer` as FSM): modelar el ciclo
 * como `NEXT_STATE_GRAPH[estado][evento]` hace inalcanzables los estados
 * imposibles y auditable cada transición. Sustituye los refs booleanos
 * dispersos que antes decidían "hay pulso / no hay pulso" sin un modelo común.
 *
 * Estados: idle → warming → tracking ⇄ lost → idle.
 *  - idle:    sin sesión o sin rostro.
 *  - warming: sesión/rostro presentes, aún sin latido confirmado.
 *  - tracking: latido real fluyendo (la envolvente puede animar).
 *  - lost:    había tracking y se perdió (rostro/SQI/movimiento) o no arrancó.
 *
 * Pura y sin React: el reducer es (state, event) => state. Las validaciones
 * fisiológicas (bpm 30–220, SQI) se aplican como guards.
 */
import { FRONT_PULSE_BPM_MAX, FRONT_PULSE_BPM_MIN } from './frontPulseTracker';
import { FRONT_PULSE_SQI_MIN } from './frontPulseEnvelope';

export type FrontFeedbackStatus = 'idle' | 'warming' | 'tracking' | 'lost';

export interface FrontFeedbackState {
  status: FrontFeedbackStatus;
  /** Instante de entrada al estado actual (ms, para timeouts). */
  sinceMs: number;
  /** Instante del último latido real aceptado (ms). 0 si aún no hay. */
  lastBeatMs: number;
  /** Pulso del último latido aceptado (bpm). 0 si desconocido. */
  bpm: number;
  /** Motivo auditable al entrar en 'lost'. */
  lostReason?: string;
}

export type FrontFeedbackEvent =
  | { type: 'SESSION_START'; nowMs: number }
  | { type: 'SESSION_STOP'; nowMs: number }
  | { type: 'FACE_PRESENT'; nowMs: number }
  | { type: 'FACE_ABSENT'; nowMs: number }
  | { type: 'BEAT'; nowMs: number; bpm: number }
  | { type: 'SQI'; nowMs: number; value: number }
  | { type: 'MOTION'; nowMs: number; score: number }
  | { type: 'TICK'; nowMs: number };

/** Tiempo en 'warming' sin latido tras el cual se declara 'lost' (ms). */
export const FRONT_WARMUP_TIMEOUT_MS = 6000;
/** Tiempo en 'lost' sin recuperación tras el cual se vuelve a 'idle' (ms). */
export const FRONT_LOST_TO_IDLE_MS = 2500;
/** Movimiento efectivo sobre el que 'tracking' se pierde (alineado con gymGuide). */
export const FRONT_MOTION_LOST_THRESHOLD = 0.55;

/**
 * Grafo de transiciones permitidas. Un evento ausente en el estado actual es
 * un no-op (el reducer devuelve el mismo estado): los estados imposibles son
 * inalcanzables por construcción.
 */
export const NEXT_STATE_GRAPH: Record<
  FrontFeedbackStatus,
  Partial<Record<FrontFeedbackEvent['type'], FrontFeedbackStatus>>
> = {
  idle: { SESSION_START: 'warming', FACE_PRESENT: 'warming' },
  warming: { BEAT: 'tracking', FACE_ABSENT: 'idle', SESSION_STOP: 'idle', TICK: 'lost' },
  tracking: { BEAT: 'tracking', FACE_ABSENT: 'lost', SQI: 'lost', MOTION: 'lost', SESSION_STOP: 'idle' },
  lost: { BEAT: 'tracking', FACE_PRESENT: 'warming', TICK: 'idle', SESSION_STOP: 'idle' },
};

/** Estado inicial puro. */
export function createInitialFrontFeedback(nowMs = 0): FrontFeedbackState {
  return { status: 'idle', sinceMs: nowMs, lastBeatMs: 0, bpm: 0 };
}

/**
 * Reductor de la FSM. Aplica el grafo con guards fisiológicos; si el evento no
 * es responsive en el estado actual o el guard falla, devuelve el MISMO objeto
 * (identidad) para que el consumidor pueda bail out sin trabajo.
 */
export function frontFeedbackReducer(
  state: FrontFeedbackState,
  event: FrontFeedbackEvent,
): FrontFeedbackState {
  const next = NEXT_STATE_GRAPH[state.status][event.type];
  if (next === undefined) return state;

  switch (event.type) {
    case 'BEAT': {
      if (!Number.isFinite(event.bpm) || event.bpm < FRONT_PULSE_BPM_MIN || event.bpm > FRONT_PULSE_BPM_MAX) {
        return state; // latido no fisiológico: no hay transición
      }
      return { status: next, sinceMs: event.nowMs, lastBeatMs: event.nowMs, bpm: Math.round(event.bpm) };
    }
    case 'SQI': {
      if (event.value >= FRONT_PULSE_SQI_MIN) return state; // SQI sano: sigue tracking
      return { ...state, status: next, sinceMs: event.nowMs, lostReason: `SQI ${Math.round(event.value)} por debajo de ${FRONT_PULSE_SQI_MIN}` };
    }
    case 'MOTION': {
      if (event.score <= FRONT_MOTION_LOST_THRESHOLD) return state; // movimiento tolerable
      return { ...state, status: next, sinceMs: event.nowMs, lostReason: 'movimiento excesivo' };
    }
    case 'TICK': {
      if (state.status === 'warming' && event.nowMs - state.sinceMs >= FRONT_WARMUP_TIMEOUT_MS) {
        return { ...state, status: next, sinceMs: event.nowMs, lostReason: 'sin latido durante el calentamiento' };
      }
      if (state.status === 'lost' && event.nowMs - state.sinceMs >= FRONT_LOST_TO_IDLE_MS) {
        return { status: next, sinceMs: event.nowMs, lastBeatMs: 0, bpm: 0 };
      }
      return state;
    }
    case 'FACE_ABSENT': {
      if (next === 'lost') {
        return { ...state, status: next, sinceMs: event.nowMs, lostReason: 'rostro fuera de encuadre' };
      }
      return { status: next, sinceMs: event.nowMs, lastBeatMs: 0, bpm: 0 };
    }
    case 'FACE_PRESENT':
      return { status: next, sinceMs: event.nowMs, lastBeatMs: 0, bpm: 0 };
    case 'SESSION_START':
      return { status: next, sinceMs: event.nowMs, lastBeatMs: 0, bpm: 0 };
    case 'SESSION_STOP':
      return { status: next, sinceMs: event.nowMs, lastBeatMs: 0, bpm: 0 };
    default:
      return state;
  }
}
