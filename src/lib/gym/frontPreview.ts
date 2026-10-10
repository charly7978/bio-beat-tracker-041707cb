/**
 * PREVISUALIZACIÓN FRONTAL AMPLIADA + ANIMACIÓN INTELIGENTE DE RETROALIMENTACIÓN.
 *
 * Módulo puro y testeable para la pantalla frontal (modo gym / rPPG).
 * Tres responsabilidades, una sola fuente de verdad:
 *
 *   1. Geometría ampliada: el óvalo DOM y la lente canvas crecen para
 *      encuadrar el rostro a 30–80 cm. La SNR del promedio espacial crece con
 *      √N (más píxeles de piel por ROI CIFA), así que encuadrar grande con
 *      buena luz acelera el bloqueo. El coste NO sube: el worker sigue
 *      procesando el canvas fijo de 320×240 (el downsample lo hace drawImage
 *      en GPU, no la CPU).
 *   2. Animación inteligente: el anillo/glow de pulso SOLO responde a latidos
 *      reales del pipeline (`hasRealBeat` = flanco de `isPeak` de
 *      HeartBeatProcessor, o pulso Kalman con SQI válido). Sin latido real no
 *      hay animación — esa es la frontera con la lectura falsa, igual que en
 *      `hapticPolicy.decideBeatHaptic`. Respeta `prefers-reduced-motion`.
 *   3. Latencia + seguimiento de pulso: mide el retardo detección→presentación
 *      y rastrea la cadencia real (Kalman) dentro del rango fisiológico
 *      30–220 bpm. Lecturas fuera de rango se rechazan, nunca se ajustan.
 *
 * Evidencia:
 * - Banda útil PPG 0.5–4 Hz; HR 30–220 bpm (ver `references/rppg-knowledge-base.md`).
 * - POS por ventanas + Kalman adaptativo (`gymMotionCancellation.ts`).
 * - Ventana de simultaneidad visuo-táctil ~100 ms: por encima el cerebro
 *   percibe desfase entre latido visto y sentido. Presupuesto: 100 ms
 *   extremo a extremo, 33 ms por frame a 30 fps.
 */

/** Rango fisiológico de validez (bpm). Fuera de aquí se rechaza. */
export const FRONT_PULSE_BPM_MIN = 30;
export const FRONT_PULSE_BPM_MAX = 220;

/** Intervalo RR fisiológico derivado (ms): 220 bpm → 273 ms, 30 bpm → 2000 ms. */
export const FRONT_RR_MIN_MS = Math.round(60000 / FRONT_PULSE_BPM_MAX);
export const FRONT_RR_MAX_MS = Math.round(60000 / FRONT_PULSE_BPM_MIN);

/** Presupuesto extremo a extremo pico→fotón/háptica (ms). */
export const FEEDBACK_LATENCY_BUDGET_MS = 100;
/** Presupuesto por frame a 30 fps (ms). */
export const FEEDBACK_FRAME_BUDGET_MS = 33;
/** Sobre este retardo la retroalimentación ya es engañosa (ms). */
export const FEEDBACK_LATENCY_FAIL_MS = 200;

/** SQI mínimo para animar el pulso (mismo umbral que el pulso háptico rítmico). */
export const FRONT_PULSE_SQI_MIN = 30;

/** Geometría ampliada del óvalo DOM (px, antes 220×280). */
export const FRONT_PREVIEW_OVAL_W = 264;
export const FRONT_PREVIEW_OVAL_H = 336;
/** Lente canvas frontal ampliada (px, antes 88). */
export const FRONT_PREVIEW_LENS_RADIUS = 112;
/** Fracción del plot para la lente frontal (antes 0.30). */
export const FRONT_PREVIEW_LENS_FRAC = 0.38;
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

export interface SmartPulseInput {
  /** Flanco de latido real del pipeline (NO nivel: solo el frame del pico). */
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
 * Reglas (en orden, la primera que falla manda):
 *  1. `reducedMotion` → todo a 0 (WCAG 2.3.3: lo rítmico se congela).
 *  2. Sin `lastBeatMs` válido → 0 (nunca animar sin latido real medido).
 *  3. SQI no creíble o < 30 → 0 (misma puerta que el pulso háptico).
 *  4. Kalman fuera de 30–220 → 0 (se rechaza, no se ajusta).
 *  5. Decaimiento exponencial desde el último latido: tau = mitad del
 *     intervalo cardíaco vigente (más rápido a FC alta, más lento en reposo),
 *     acotado a 120–600 ms. A los ~3·tau el pulso es ~0.
 *  6. La coherencia tibia atenúa (×0.55) pero no veta: con rostro enmarcado y
 *     SQI válido el pulso ya es informativo; sin coherencia cálida aún no hay
 *     prueba de perfusión inter-ROI.
 */
export function resolveSmartPulseAnim(input: SmartPulseInput): SmartPulseOutput {
  const { sqi, reducedMotion, nowMs, lastBeatMs } = input;
  if (reducedMotion) return smartOff('reduced-motion congela lo rítmico');
  if (!Number.isFinite(lastBeatMs) || lastBeatMs <= 0) {
    return smartOff('sin latido real medido: sin animación');
  }
  if (!Number.isFinite(sqi) || sqi < 0 || sqi > 100) {
    return smartOff(`SQI no creíble (${String(sqi)}): se trata como ausencia de señal`);
  }
  if (sqi < FRONT_PULSE_SQI_MIN) {
    return smartOff(`SQI ${Math.round(sqi)} por debajo de ${FRONT_PULSE_SQI_MIN}`);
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
  void input.hasRealBeat;
  return {
    pulse,
    scale: 1 + pulse * 0.045,
    glowAlpha: 0.14 + pulse * 0.30,
    ringPx: (1 - pulse) * 14,
    shouldAnimate: true,
    reason: 'latido real confirmado',
  };
}

/**
 * Latencia detección→presentación (ms). Ambos instantes deben venir del mismo
 * reloj (p. ej. performance.now() del frame donde el worker publicó el pico y
 * del rAF donde se pintó). Devuelve -1 si los datos no son creíbles.
 */
export function measureFeedbackLatency(detectMs: number, renderMs: number): number {
  if (!Number.isFinite(detectMs) || !Number.isFinite(renderMs)) return -1;
  if (detectMs <= 0 || renderMs <= 0 || renderMs < detectMs) return -1;
  const dt = renderMs - detectMs;
  if (dt > 10000) return -1;
  return dt;
}

export interface LatencyVerdict {
  ok: boolean;
  budgetMs: number;
  marginMs: number;
  label: string;
}

/** Veredicto de latencia contra el presupuesto de 100 ms. */
export function resolveLatencyVerdict(latencyMs: number): LatencyVerdict {
  if (!Number.isFinite(latencyMs) || latencyMs < 0) {
    return {
      ok: false,
      budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
      marginMs: -FEEDBACK_LATENCY_BUDGET_MS,
      label: 'LATENCIA INVÁLIDA · REVISAR RELOJ',
    };
  }
  if (latencyMs <= FEEDBACK_LATENCY_BUDGET_MS) {
    return {
      ok: true,
      budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
      marginMs: FEEDBACK_LATENCY_BUDGET_MS - latencyMs,
      label: 'LATENCIA OK',
    };
  }
  if (latencyMs <= FEEDBACK_LATENCY_FAIL_MS) {
    return {
      ok: false,
      budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
      marginMs: FEEDBACK_LATENCY_BUDGET_MS - latencyMs,
      label: 'LATENCIA ALTA · MANTÉN EL MÓVIL QUIETO',
    };
  }
  return {
    ok: false,
    budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
    marginMs: FEEDBACK_LATENCY_BUDGET_MS - latencyMs,
    label: 'LATENCIA CRÍTICA · REINICIA LA MEDICIÓN',
  };
}

export interface PulseTrackResult {
  accepted: boolean;
  reason: string;
}

/**
 * Seguimiento de pulso frontal: acepta latidos reales y estima la cadencia
 * por mediana de intervalos RR. Todo lo que entra se valida:
 *  - bpm 30–220, finito;
 *  - marcas temporales monótonas y positivas;
 *  - intervalos RR 273–2000 ms (derivados del rango fisiológico).
 * Lo inválido se rechaza con motivo, nunca se corrige en silencio.
 */
export class FrontPulseTracker {
  private beats: number[] = [];
  private intervals: number[] = [];
  private lastBpm = 0;
  private readonly maxBeats: number;

  constructor(maxBeats = 12) {
    this.maxBeats = Math.max(4, Math.min(32, Math.floor(maxBeats)));
  }

  pushBeat(beatMs: number, bpm: number): PulseTrackResult {
    if (!Number.isFinite(beatMs) || beatMs <= 0) {
      return { accepted: false, reason: 'marca temporal no creíble: se descarta' };
    }
    if (!Number.isFinite(bpm) || bpm < FRONT_PULSE_BPM_MIN || bpm > FRONT_PULSE_BPM_MAX) {
      return { accepted: false, reason: `pulso ${String(bpm)} fuera de 30–220: se rechaza` };
    }
    const n = this.beats.length;
    if (n > 0) {
      const prev = this.beats[n - 1];
      if (beatMs <= prev) {
        return { accepted: false, reason: 'marca no monótona: se descarta' };
      }
      const rr = beatMs - prev;
      if (rr < FRONT_RR_MIN_MS || rr > FRONT_RR_MAX_MS) {
        return { accepted: false, reason: `RR ${Math.round(rr)} ms fuera de rango: se descarta` };
      }
      this.intervals.push(rr);
      if (this.intervals.length > this.maxBeats) this.intervals.shift();
    }
    this.beats.push(beatMs);
    if (this.beats.length > this.maxBeats) this.beats.shift();
    this.lastBpm = bpm;
    return { accepted: true, reason: 'latido real rastreado' };
  }

  /** Cadencia por mediana de RR (robusta a un latido espurio aislado). */
  getTrackedBpm(): number {
    if (this.intervals.length === 0) return this.lastBpm;
    const sorted = [...this.intervals].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 1
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
    if (median <= 0) return 0;
    const bpm = 60000 / median;
    if (!Number.isFinite(bpm) || bpm < FRONT_PULSE_BPM_MIN || bpm > FRONT_PULSE_BPM_MAX) return 0;
    return bpm;
  }

  getCount(): number {
    return this.beats.length;
  }

  getLastBeatMs(): number {
    return this.beats.length > 0 ? this.beats[this.beats.length - 1] : 0;
  }

  reset(): void {
    this.beats = [];
    this.intervals = [];
    this.lastBpm = 0;
  }
}
