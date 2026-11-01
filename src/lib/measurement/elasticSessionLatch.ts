/**
 * AU-2 (AURORA) — Latch elástico de sesión.
 *
 * Problema: un micro-corte de contacto (< ELASTIC_TTL_MS) destruía la sesión
 * acumulada (baseline, streak, calibración en curso) y forzaba empezar de cero.
 * Cada "empezar de cero" alimenta el bucle nervioso↔temblor↔reset del usuario.
 *
 * Solución: el latch guarda una CÓPIA ELÁSTICA del estado estable. Si el
 * contacto se pierde, mantiene esa copia durante ELASTIC_TTL_MS; al volver,
 * la restaura ( sesión reanudada, no reiniciada) y exige RESUME_RECONFIRM_PEAKS
 * picos buenos para validar que el sujeto/fisiología sigue siendo el mismo.
 * Pasado el TTL, el reset es real y honesto.
 *
 * Trazabilidad: se lleva un contador de cuántas reanudaciones usó la sesión
 * (resumeCount) — el resumen final puede declararlo.
 *
 * Honesta: si algo no cumple los requisitos de revalidación, NO restaura.
 */
import {
  createMeasurementSessionLatch,
  SESSION_LATCH,
  type MeasurementSessionLatch,
} from './measurementSessionLatch';

export const ELASTIC_LATCH = {
  /** Vida de la copia elástica tras perder contacto. */
  ELASTIC_TTL_MS: 120_000,
  /** Picos buenos exigidos al reanudar antes de re-establecer. */
  RESUME_RECONFIRM_PEAKS: 2,
  /** ΔHR máximo entre el último BPM válido y el de reanudación. */
  RESUME_BPM_TOLERANCE: 8,
  /** SQI mínimo en el frame de reanudación. */
  RESUME_MIN_SQI: SESSION_LATCH.MIN_SQI,
} as const;

export interface ElasticSessionState {
  /** Latch vivo actual (el mismo shape que ya consume el pipeline). */
  latch: MeasurementSessionLatch;
  /** Copia elástica del último estado estable (null si no hay). */
  elastic: MeasurementSessionLatch | null;
  /** Timestamp (ms, misma base que nowMs) en que se archivó la copia. */
  elasticAtMs: number;
  /** true mientras se está en la ventana de re-confirmación post-reanudación. */
  reconfirming: boolean;
  /** Picos buenos acumulados desde la reanudación. */
  reconfirmPeaks: number;
  /** Último BPM válido antes de perder contacto (para validar reanudación). */
  lastGoodBpm: number;
  /** Cuántas reanudaciones elásticas usó esta sesión. */
  resumeCount: number;
}

export function createElasticSessionState(): ElasticSessionState {
  return {
    latch: createMeasurementSessionLatch(),
    elastic: null,
    elasticAtMs: 0,
    reconfirming: false,
    reconfirmPeaks: 0,
    lastGoodBpm: 0,
    resumeCount: 0,
  };
}

export interface ElasticUpdateInput {
  state: ElasticSessionState;
  hasUsableContact: boolean;
  bpm: number;
  rawSqi: number;
  nowMs: number;
  isPeak: boolean;
  /** Actualiza el latch interno con la función canónica del pipeline. */
  updateLatch: typeof import('./measurementSessionLatch').updateMeasurementSessionLatch;
}

export interface ElasticUpdateResult {
  state: ElasticSessionState;
  /** true si este frame restauró una copia elástica (para UI: "REANUDANDO…"). */
  resumed: boolean;
  /** true si se descartó la copia por TTL/higiene (reset real). */
  discarded: boolean;
}

/**
 * Actualización por frame del latch elástico. Envuelve —no reemplaza— la
 * función canónica `updateMeasurementSessionLatch`, así todo el pipeline
 * sigue viendo un `MeasurementSessionLatch` normal.
 */
export function updateElasticSession(input: ElasticUpdateInput): ElasticUpdateResult {
  const { state, hasUsableContact, bpm, rawSqi, nowMs, isPeak, updateLatch } = input;
  let resumed = false;
  const discarded = false;

  // ── Caso 1: contacto perdido → archivar copia elástica si había sesión ──
  if (!hasUsableContact) {
    const nextLatch = updateLatch(state.latch, false, bpm, rawSqi, nowMs, isPeak);
    // Criterio de sesión vivible: estuvo establecida o venía reconfirmándose.
    if (
      (state.latch.established || state.reconfirming) &&
      !state.elastic &&
      nextLatch.lastBpm > 0
    ) {
      return {
        state: {
          ...state,
          latch: nextLatch,
          elastic: { ...(state.latch.established ? state.latch : nextLatch) },
          elasticAtMs: nowMs,
          reconfirming: false,
          reconfirmPeaks: 0,
          lastGoodBpm: state.latch.lastBpm || nextLatch.lastBpm,
        },
        resumed,
        discarded,
      };
    }
    // Sin sesión o copia ya archivada: TTL check.
    if (
      state.elastic &&
      nowMs - state.elasticAtMs > ELASTIC_LATCH.ELASTIC_TTL_MS
    ) {
      return {
        state: { ...state, latch: nextLatch, elastic: null, reconfirming: false },
        resumed,
        discarded: true,
      };
    }
    return { state: { ...state, latch: nextLatch }, resumed, discarded };
  }

  // ── Caso 2: contacto presente SIN copia elástica → flujo normal ──
  if (!state.elastic) {
    const nextLatch = updateLatch(state.latch, true, bpm, rawSqi, nowMs, isPeak);
    const lastGoodBpm = nextLatch.lastBpm > 0 ? nextLatch.lastBpm : state.lastGoodBpm;
    return {
      state: {
        ...state,
        latch: nextLatch,
        lastGoodBpm,
        reconfirming: false,
      },
      resumed,
      discarded,
    };
  }

  // TTL primero: si la copia ya venció, reset honesto sin mirar nada más.
  if (nowMs - state.elasticAtMs > ELASTIC_LATCH.ELASTIC_TTL_MS) {
    return {
      state: createElasticSessionState(),
      resumed,
      discarded: true,
    };
  }

  // ── Caso 3: contacto presente CON copia elástica → decidir restauración ──
  const bpmOk =
    state.lastGoodBpm <= 0 ||
    bpm <= 0 ||
    Math.abs(bpm - state.lastGoodBpm) <= ELASTIC_LATCH.RESUME_BPM_TOLERANCE;
  const sqiOk = rawSqi >= ELASTIC_LATCH.RESUME_MIN_SQI;

  if (!bpmOk || !sqiOk) {
    // No se puede reanudar con honestidad: reset real.
    return {
      state: {
        ...createElasticSessionState(),
        latch: createMeasurementSessionLatch(),
      },
      resumed,
      discarded: true,
    };
  }

  if (!state.reconfirming) {
    // Restaurar: la sesión vive otra vez. Un pico de restauración SOLO cuenta
    // si trae SQI suficiente (misma barra que los picos de re-confirmación).
    resumed = true;
    const restored: ElasticSessionState = {
      ...state,
      latch: { ...state.elastic, lastContactMs: nowMs },
      reconfirming: true,
      reconfirmPeaks:
        isPeak && bpm > 0 && rawSqi >= ELASTIC_LATCH.RESUME_MIN_SQI ? 1 : 0,
      resumeCount: state.resumeCount + 1,
    };
    return { state: restored, resumed, discarded };
  }

  // En re-confirmación: contar picos buenos hasta el umbral.
  const nextLatch = updateLatch(state.latch, true, bpm, rawSqi, nowMs, isPeak);
  const reconfirmPeaks = isPeak && bpm > 0 && rawSqi >= ELASTIC_LATCH.RESUME_MIN_SQI
    ? state.reconfirmPeaks + 1
    : state.reconfirmPeaks;
  if (reconfirmPeaks >= ELASTIC_LATCH.RESUME_RECONFIRM_PEAKS) {
    return {
      state: { ...state, latch: nextLatch, reconfirming: false, reconfirmPeaks: 0 },
      resumed,
      discarded,
    };
  }
  return { state: { ...state, latch: nextLatch, reconfirmPeaks }, resumed, discarded };
}
