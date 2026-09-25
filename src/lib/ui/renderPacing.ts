/**
 * Pacing adaptativo del render canvas (60 ⇄ 30 fps con histéresis).
 *
 * Fundamento: en móviles medios, un redraw completo a 60 fps con picos de
 * costo >13 ms produce stutter visible (frame pacing irregular); 30 fps
 * estables se perciben más fluidos que 60 fps entrecortados, y la morfología
 * de la onda PPG (banda útil 0.5–4 Hz) queda intacta a 30 fps. En
 * dispositivos capaces el loop NUNCA baja de 60: cero degradación visual.
 * O(1) por frame, cero allocs (estado mutable reutilizado).
 */

export const RENDER_PACING = {
  /** Cadencia objetivo en dispositivo capaz. */
  HIGH_INTERVAL_MS: 1000 / 60,
  /** Cadencia de respaldo estable. */
  LOW_INTERVAL_MS: 1000 / 30,
  /** Costo medio que dispara la bajada (ms/frame). */
  DOWNGRADE_COST_MS: 13,
  /** Costo medio que permite la subida (ms/frame, con histéresis). */
  UPGRADE_COST_MS: 7,
  /** Frames sostenidos sobre el umbral antes de bajar. */
  SLOW_WINDOW: 45,
  /** Frames sostenidos bajo el umbral antes de subir. */
  FAST_WINDOW: 300,
  /** Alpha del EMA del costo de render. */
  COST_EMA_ALPHA: 0.08,
} as const;

export interface RenderPacingState {
  intervalMs: number;
  costEmaMs: number;
  slowFrames: number;
  fastFrames: number;
}

export function createRenderPacingState(): RenderPacingState {
  return {
    intervalMs: RENDER_PACING.HIGH_INTERVAL_MS,
    costEmaMs: RENDER_PACING.HIGH_INTERVAL_MS / 2,
    slowFrames: 0,
    fastFrames: 0,
  };
}

/**
 * Actualiza el pacing con el costo medido del último frame y devuelve el
 * intervalo objetivo vigente. Mutación in-place del estado (sin allocs).
 */
export function updateRenderPacing(
  s: RenderPacingState,
  costMs: number,
): number {
  const a = RENDER_PACING.COST_EMA_ALPHA;
  // Sanea la entrada: NaN/Infinity/negativos no deben envenenar el EMA
  // (un NaN haría todas las comparaciones falsas para siempre).
  const cost = Number.isFinite(costMs) ? Math.min(250, Math.max(0, costMs)) : 0;
  s.costEmaMs += (cost - s.costEmaMs) * a;

  if (s.intervalMs <= RENDER_PACING.HIGH_INTERVAL_MS) {
    if (s.costEmaMs > RENDER_PACING.DOWNGRADE_COST_MS) {
      s.slowFrames += 1;
      if (s.slowFrames >= RENDER_PACING.SLOW_WINDOW) {
        s.intervalMs = RENDER_PACING.LOW_INTERVAL_MS;
        s.slowFrames = 0;
        s.fastFrames = 0;
      }
    } else {
      s.slowFrames = 0;
    }
  } else if (s.costEmaMs < RENDER_PACING.UPGRADE_COST_MS) {
    s.fastFrames += 1;
    if (s.fastFrames >= RENDER_PACING.FAST_WINDOW) {
      s.intervalMs = RENDER_PACING.HIGH_INTERVAL_MS;
      s.slowFrames = 0;
      s.fastFrames = 0;
    }
  } else {
    s.fastFrames = 0;
  }
  return s.intervalMs;
}
