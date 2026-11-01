/**
 * AU-4 (AURORA) — Respiro-gate: la respiración NO rompe el latch de contacto.
 *
 * Problema: la variación de presión al respirar (0.15–0.5 Hz) modula el DC/PI
 * y hoy se cuela como "inestabilidad de contacto" → el latch se rompe una vez
 * por ciclo respiratorio (~4/min → hasta 4 micro-cortes por minuto de medición).
 *
 * Solución: si la inestabilidad está SINCRONIZADA con la fase respiratoria
 * (conocida por `respiratorySmartFusion` vía RIAV/RIIV/ACC), el gate la
 * etiqueta como fisiológica y NO cuenta como fallo de contacto. El contacto
 * "respira" con el usuario en vez de romperse cada ciclo.
 *
 * Matemática: correlación cruzada normalizada entre la envolvente de inestabilidad
 * y la fase respiratoria; r > BREATH_SYNC_R en la banda respiratoria ⇒ gate.
 */
import { clamp01 } from '@/utils/math';

export const BREATH_GATE = {
  /** Correlación mínima inestabilidad↔fase respiratoria para activar el gate. */
  BREATH_SYNC_R: 0.55,
  /** N mínimo de muestras para calcular correlación (≈3 ciclos respiratorios a 1 Hz). */
  MIN_SAMPLES: 12,
  /** Tolerancia de desfase (fracción de ciclo) para considerar sincronía. */
  PHASE_TOLERANCE: 0.25,
  /** Máx. de frames consecutivos que el gate puede cubrir (freno anti-abuso). */
  MAX_CONSECUTIVE_GATED: 30,
} as const;

export interface BreathGateState {
  instabilityRing: number[];
  breathPhaseRing: number[];
  consecutiveGated: number;
}

export function createBreathGateState(): BreathGateState {
  return { instabilityRing: [], breathPhaseRing: [], consecutiveGated: 0 };
}

/** Correlación de Pearson sin dependencias (muestras pareadas limpias). */
export function pearson(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    num += dx * dy; dx2 += dx * dx; dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  if (den <= 1e-12) return null;
  return clamp01(num / den);
}

export interface BreathGateInput {
  /** Inestabilidad instantánea (0–1): motionScore, tremorScore, etc. */
  instability: number;
  /** Fase respiratoria normalizada 0–1 (del módulo respiratorio existente); null = sin dato. */
  breathPhase: number | null;
}

export interface BreathGateResult {
  /** true si esta inestabilidad está explicada por respiración (no rompe latch). */
  gated: boolean;
  state: BreathGateState;
  /** Correlación actual (diagnóstico honesto para UI/log). */
  syncR: number | null;
}

export function updateBreathGate(
  state: BreathGateState,
  input: BreathGateInput,
): BreathGateResult {
  const { instability, breathPhase } = input;

  if (breathPhase !== null) {
    state.instabilityRing.push(instability);
    state.breathPhaseRing.push(breathPhase);
    const maxLen = 64;
    if (state.instabilityRing.length > maxLen) state.instabilityRing.shift();
    if (state.breathPhaseRing.length > maxLen) state.breathPhaseRing.shift();
  }

  const n = Math.min(state.instabilityRing.length, state.breathPhaseRing.length);
  let syncR: number | null = null;
  if (n >= BREATH_GATE.MIN_SAMPLES) {
    syncR = pearson(
      state.instabilityRing.slice(-n),
      state.breathPhaseRing.slice(-n),
    );
  }

  const breathExplains =
    syncR !== null &&
    syncR >= BREATH_GATE.BREATH_SYNC_R &&
    instability > 0;

  // Freno: sin respiración o saturado el freno anti-abuso, no gate.
  const allowGate =
    breathExplains &&
    breathPhase !== null &&
    (breathPhase <= BREATH_GATE.PHASE_TOLERANCE ||
      breathPhase >= 1 - BREATH_GATE.PHASE_TOLERANCE);

  let gated = false;
  if (allowGate && state.consecutiveGated < BREATH_GATE.MAX_CONSECUTIVE_GATED) {
    gated = true;
    state.consecutiveGated += 1;
  } else {
    state.consecutiveGated = 0;
  }

  return { gated, state, syncR };
}
