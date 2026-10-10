/**
 * PREVISUALIZACIÓN FRONTAL AMPLIADA + ANIMACIÓN INTELIGENTE DE RETROALIMENTACIÓN.
 *
 * Fachada pública del dominio de la pantalla frontal (modo gym / rPPG). La
 * implementación vive en módulos cohesivos de una sola responsabilidad:
 *   - `frontClock.ts`           → reloj inyectable.
 *   - `frontPulseTracker.ts`    → seguimiento de pulso (mediana de RR).
 *   - `frontPulseEnvelope.ts`   → envolvente de la animación (solo latido real).
 *   - `frontLatency.ts`         → latencia + veredicto + chip.
 *   - `frontFeedbackMachine.ts` → ciclo de vida como máquina de estados finita.
 *
 * Este archivo conserva la geometría ampliada y la píldora de BPM (datos puros
 * de presentación) y RE-EXPORTA el resto, de modo que la superficie pública no
 * cambia: `ppgCanvasRenderer.ts`, `CameraView.tsx`, `Index.tsx` y los tests
 * existentes siguen compilando sin tocar sus imports.
 *
 * Evidencia: banda PPG 0.5–4 Hz; HR 30–220 bpm; ventana de simultaneidad
 * visuo-táctil ~100 ms; presupuesto 100 ms extremo a extremo, 33 ms/frame a
 * 30 fps.
 */
import { FRONT_PULSE_BPM_MAX, FRONT_PULSE_BPM_MIN } from './frontPulseTracker';

// ── Geometría ampliada del óvalo DOM y la lente canvas (datos puros) ──
/**
 * Óvalo DOM premium (px).
 * Historial: 220×280 → 264×336 → 280×356 (+6 % sutil: más píxeles de piel
 * por ROI CIFA sin invadir el cromo; la SNR del promedio espacial crece con
 * √N). En viewports <320 px encoge proporcional (ver resolver abajo).
 */
export const FRONT_PREVIEW_OVAL_W = 280;
export const FRONT_PREVIEW_OVAL_H = 356;
/**
 * Lente canvas frontal premium (px, antes 88 → 112 → 120, +7 % sutil):
 * la lente ES la previsualización frontal (el <video> sigue oculto a 2×2 por
 * rendimiento); más radio = encuadre más legible a distancia de brazo.
 */
export const FRONT_PREVIEW_LENS_RADIUS = 120;
/** Fracción del plot para la lente frontal (antes 0.30 → 0.38 → 0.41 sutil). */
export const FRONT_PREVIEW_LENS_FRAC = 0.41;
/** Ancho mínimo de viewport donde la geometría ampliada cabe sin recorte. */
export const FRONT_PREVIEW_MIN_VIEWPORT_W = 320;

export interface FrontPreviewGeometry {
  ovalW: number;
  ovalH: number;
  lensRadius: number;
}

/**
 * Geometría de previsualización frontal según el contenedor.
 * Pura: sin DOM, sin estado. En viewports estrechos (<320 px) encoge con
 * proporción fija para no recortar el óvalo; nunca devuelve <= 0.
 */
export function resolveFrontPreviewGeometry(
  viewportW?: number,
  plotW?: number,
  plotH?: number,
): FrontPreviewGeometry {
  const vw = typeof viewportW === 'number' && Number.isFinite(viewportW) && viewportW > 0
    ? viewportW
    : FRONT_PREVIEW_MIN_VIEWPORT_W;
  const k = vw < FRONT_PREVIEW_MIN_VIEWPORT_W ? vw / FRONT_PREVIEW_MIN_VIEWPORT_W : 1;
  const ovalW = Math.round(FRONT_PREVIEW_OVAL_W * k);
  const ovalH = Math.round(FRONT_PREVIEW_OVAL_H * k);
  let lensRadius = FRONT_PREVIEW_LENS_RADIUS;
  if (
    typeof plotW === 'number' && Number.isFinite(plotW) && plotW > 0 &&
    typeof plotH === 'number' && Number.isFinite(plotH) && plotH > 0
  ) {
    const byFrac = Math.floor(Math.min(plotW, plotH) * FRONT_PREVIEW_LENS_FRAC);
    lensRadius = Math.max(48, Math.min(FRONT_PREVIEW_LENS_RADIUS, byFrac));
  }
  return { ovalW, ovalH, lensRadius };
}

// ── Píldora de BPM mostrada (datos puros de presentación) ──
/**
 * Intervalos RR mínimos para que la mediana proteja contra un espurio:
 * con n=3 la mediana tolera 1 ectópico (punto de desglose 50 %); con 1–2
 * un solo RR determina el valor entero.
 */
export const FRONT_BPM_TRACK_MIN_INTERVALS = 3;
/** Latidos mínimos del tracker = intervalos + 1 (el primer latido no genera RR). */
export const FRONT_BPM_TRACK_MIN_BEATS = FRONT_BPM_TRACK_MIN_INTERVALS + 1;

export interface FrontBpmDisplay {
  /** PPM redondeadas para mostrar. */
  bpm: number;
  /** De dónde sale el número (auditable): mediana de RR real o Kalman. */
  source: 'RR_MEDIAN' | 'KALMAN';
}

function physiologicBpm(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < FRONT_PULSE_BPM_MIN || value > FRONT_PULSE_BPM_MAX) return null;
  return Math.round(value);
}

/**
 * Resuelve qué PPM muestra la píldora frontal y de qué fuente salen.
 *
 * Precedencia de la mediana de RR sobre Kalman SOLO con latidos suficientes
 * (≥4 aceptados ⇒ ≥3 intervalos): la mediana es la cadencia medida de flancos
 * reales confirmados, más robusta que la estimación cinemática ante un pico
 * espurio. Con menos datos, o con valores fuera de 30–220 (se rechazan, no se
 * ajustan), se usa Kalman; si nada es creíble, `null` — sin promesa.
 */
export function resolveFrontBpmDisplay(
  kalmanBpm: number | undefined,
  trackedBpm: number | undefined,
  acceptedBeats: number | undefined,
): FrontBpmDisplay | null {
  const beats = typeof acceptedBeats === 'number' && Number.isFinite(acceptedBeats)
    ? Math.max(0, Math.floor(acceptedBeats))
    : 0;
  const tracked = physiologicBpm(trackedBpm);
  if (tracked !== null && beats >= FRONT_BPM_TRACK_MIN_BEATS) {
    return { bpm: tracked, source: 'RR_MEDIAN' };
  }
  const kalman = physiologicBpm(kalmanBpm);
  if (kalman !== null) return { bpm: kalman, source: 'KALMAN' };
  return null;
}

// ── Re-exports (superficie pública intacta para consumidores y tests) ──
export { FRONT_PULSE_BPM_MIN, FRONT_PULSE_BPM_MAX, FRONT_RR_MIN_MS, FRONT_RR_MAX_MS } from './frontPulseTracker';
export type { PulseTrackResult } from './frontPulseTracker';
export { FrontPulseTracker } from './frontPulseTracker';
export { resolveSmartPulseAnim, FRONT_PULSE_SQI_MIN } from './frontPulseEnvelope';
export type { SmartPulseInput, SmartPulseOutput } from './frontPulseEnvelope';
export {
  measureFeedbackLatency,
  resolveLatencyVerdict,
  formatLatencyChip,
  resolveLatencyWindowChip,
  LatencyWindow,
  FEEDBACK_LATENCY_BUDGET_MS,
  FEEDBACK_FRAME_BUDGET_MS,
  FEEDBACK_LATENCY_FAIL_MS,
} from './frontLatency';
export type { LatencyVerdict, LatencyChip } from './frontLatency';
export {
  frontFeedbackReducer,
  createInitialFrontFeedback,
  NEXT_STATE_GRAPH,
  FRONT_WARMUP_TIMEOUT_MS,
  FRONT_LOST_TO_IDLE_MS,
  FRONT_MOTION_LOST_THRESHOLD,
} from './frontFeedbackMachine';
export type { FrontFeedbackState, FrontFeedbackEvent, FrontFeedbackStatus } from './frontFeedbackMachine';
export type { Clock } from './frontClock';
export { systemClock } from './frontClock';
