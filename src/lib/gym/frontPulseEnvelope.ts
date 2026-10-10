/**
 * Envolvente de la animación inteligente de retroalimentación frontal.
 *
 * Extraído de `frontPreview.ts` SIN cambios de comportamiento. El anillo/glow
 * de pulso SOLO responde a latidos reales del pipeline; sin latido real no hay
 * animación — esa es la frontera con la lectura falsa. Respeta
 * `prefers-reduced-motion`.
 *
 * Reglas (en orden, la primera que falla manda):
 *  1. `reducedMotion` → 0 (WCAG 2.3.3: lo rítmico se congela).
 *  2. Sin `lastBeatMs` válido → 0 (nunca animar sin latido real medido).
 *  3. SQI no creíble o < 30 → 0, salvo marcador de pico activo (anti-parpadeo).
 *  4. Kalman fuera de 30–220 → 0 (se rechaza, no se ajusta).
 *  5. Decaimiento exponencial desde el último latido: tau = mitad del intervalo
 *     cardíaco vigente, acotado a 120–600 ms.
 *  6. La coherencia tibia atenúa (×0.55/0.8) pero no veta.
 */
import { FRONT_PULSE_BPM_MAX, FRONT_PULSE_BPM_MIN } from './frontPulseTracker';

/** SQI mínimo para animar el pulso (mismo umbral que el pulso háptico rítmico). */
export const FRONT_PULSE_SQI_MIN = 30;

export interface SmartPulseInput {
  /**
   * Marcador de pico ACTIVO en este frame — nivel, no edge. Solo se levanta
   * cuando el pipeline confirmó el latido con contacto/SQI creíbles, así que
   * sostiene la puerta SQI del frame actual (anti-parpadeo).
   */
  hasRealBeat: boolean;
  /** SQI 0–100 publicado por el pipeline. */
  sqi: number;
  /** Coherencia CIFA [0..1], si existe. */
  coherence?: number;
  /** true cuando la coherencia tiene muestras suficientes. */
  coherenceWarm?: boolean;
  /** Pulso Kalman rastreado (bpm), si existe. */
  kalmanBpm?: number;
  /** `prefers-reduced-motion` del sistema. */
  reducedMotion: boolean;
  /** Instante actual (ms, mismo reloj que lastBeatMs). */
  nowMs: number;
  /** Instante del último latido real aceptado (ms). <= 0 si aún no hay. */
  lastBeatMs: number;
}

export interface SmartPulseOutput {
  /** Intensidad del pulso 0..1 (decaimiento desde el último latido real). */
  pulse: number;
  /** Escala del óvalo (1 = reposo). 0-gating ya aplicado. */
  scale: number;
  /** Alfa del resplandor 0..1. */
  glowAlpha: number;
  /** Radio extra del anillo de latido (px). */
  ringPx: number;
  /** ¿Debe animarse algo este frame? */
  shouldAnimate: boolean;
  /** Motivo auditable (los tests lo verifican). */
  reason: string;
}

function smartOff(reason: string): SmartPulseOutput {
  return { pulse: 0, scale: 1, glowAlpha: 0, ringPx: 0, shouldAnimate: false, reason };
}

/**
 * Animación inteligente de retroalimentación frontal.
 *
 * Reglas (en orden, la primera que falla manda): ver cabecera del archivo.
 */
export function resolveSmartPulseAnim(input: SmartPulseInput): SmartPulseOutput {
  const { sqi, reducedMotion, nowMs, lastBeatMs } = input;
  if (reducedMotion) return smartOff('reduced-motion congela lo rítmico');
  if (!Number.isFinite(lastBeatMs) || lastBeatMs <= 0) {
    return smartOff('sin latido real medido: sin animación');
  }
  // Puerta SQI: sostenida por el marcador de pico activo (ver regla 3).
  if (input.hasRealBeat !== true) {
    if (!Number.isFinite(sqi) || sqi < 0 || sqi > 100) {
      return smartOff(`SQI no creíble (${String(sqi)}): se trata como ausencia de señal`);
    }
    if (sqi < FRONT_PULSE_SQI_MIN) {
      return smartOff(`SQI ${Math.round(sqi)} por debajo de ${FRONT_PULSE_SQI_MIN}`);
    }
  }
  const bpm = input.kalmanBpm;
  if (typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0) {
    if (bpm < FRONT_PULSE_BPM_MIN || bpm > FRONT_PULSE_BPM_MAX) {
      return smartOff(`pulso ${Math.round(bpm)} fuera de rango fisiológico: se rechaza`);
    }
  }
  if (!Number.isFinite(nowMs) || nowMs < lastBeatMs) {
    return smartOff('reloj inválido: sin animación');
  }
  const intervalMs = typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0
    ? 60000 / bpm
    : 800;
  const tau = Math.max(120, Math.min(600, intervalMs / 2));
  const age = nowMs - lastBeatMs;
  const raw = Math.exp(-age / tau);
  if (!Number.isFinite(raw) || raw < 0.02) {
    return smartOff('pulso decaído: reposo hasta el próximo latido real');
  }
  const cohAtten = input.coherenceWarm === true
    ? 1
    : typeof input.coherence === 'number' && Number.isFinite(input.coherence) && input.coherence >= 0.35
      ? 0.8
      : 0.55;
  const pulse = Math.max(0, Math.min(1, raw * cohAtten));
  if (pulse < 0.02) return smartOff('pulso atenuado bajo el umbral visible');
  return {
    pulse,
    scale: 1 + pulse * 0.045,
    glowAlpha: 0.14 + pulse * 0.30,
    ringPx: (1 - pulse) * 14,
    shouldAnimate: true,
    reason: 'latido real confirmado',
  };
}
