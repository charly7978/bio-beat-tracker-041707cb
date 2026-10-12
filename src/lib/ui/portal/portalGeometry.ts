/**
 * PORTAL GEOMETRY — Dónde y cuánto grande vive la ventana de cámara.
 *
 * POR QUÉ ES UN MÓDULO PURO Y NO NÚMEROS DENTRO DEL DIBUJO. El tamaño de la
 * ventana es una decisión de producto con consecuencias medibles —cuánto
 * ocupa, si tapa el eje de amplitud, si roba jerarquía al pulso— y una
 * decisión así no puede vivir enterrada entre llamadas a `ctx.arc`. Aquí es
 * aritmética verificable; el dibujo solo la consume.
 *
 * LAS TRES REGLAS QUE GOBIERNAN EL TAMAÑO:
 *
 *   1. SE DERIVA DE LA DIMENSIÓN MENOR DEL PLOT. Si el ancho creciera libre,
 *      en un móvil de 360 px la ventana tocaría el eje de amplitud (que vive
 *      a 2 px del borde izquierdo) y lo taparía con geometría, no con datos.
 *   2. EL CENTRO ES EL DEL MONITOR, NO EL DEL PLOT. `cy` se sitúa al 46 % de
 *      la altura del trazado: por encima del centro geométrico, para que la
 *      fila-cero de la onda —donde se apoya todo el análisis— quede libre.
 *   3. SE REPLIEGA CUANDO LA LECTURA ES LA PROTAGONISTA. En M3 el héroe es el
 *      BPM (`design/phaseModel`), así que la ventana cede: 86 % de tamaño y
 *      algo más translúcida. No desaparece —sigue siendo donde el usuario
 *      mira su dedo— pero deja de competir.
 *
 * MODO DEDO vs MODO ROSTRO. No son el mismo encuadre y no pueden tener la
 * misma forma:
 *   - DEDO: cuadrado. El lente ve una yema, y el dedo cubre la óptica; lo que
 *     importa es ver el punto de contacto centrado.
 *   - ROSTRO: retrato 4:5 y más grande. La detección facial necesita que la
 *     cara ocupe píxeles reales (Google ML Kit pide ≥100×100 px de rostro, y
 *     ≥200×200 para detalle): una ventana cuadrada pequeña dejaría la cara
 *     fuera del mínimo. El retrato además es el encuadre natural de una cara.
 */

export interface PortalPlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
  centerY: number;
}

export type PortalAspect = 'square' | 'portrait';

export interface PortalFrame {
  /** Centro horizontal (el del trazado). */
  cx: number;
  /** Centro vertical (46 % de la altura, corregido para que la ventana quepa). */
  cy: number;
  /** Ancho en píxeles CSS. */
  w: number;
  /** Alto en píxeles CSS. */
  h: number;
  /** Radio de las esquinas. */
  radius: number;
  /** Radio del círculo inscrito (aros espectrales y anillo de contacto). */
  inscribedRadius: number;
  /** Factor de repliegue por fase. 1 = pleno. */
  scale: number;
  /** Opacidad del vídeo, 0..1. Sube con la presencia medida. */
  videoAlpha: number;
  aspect: PortalAspect;
  /** En modo rostro (cámara frontal) la imagen va espejada, como un espejo. */
  mirrored: boolean;
}

export const PORTAL = Object.freeze({
  /** Fracción del ancho del plot para modo dedo. */
  FINGER_W_FRAC: 0.5,
  /** Fracción de la altura del plot para modo dedo. */
  FINGER_H_FRAC: 0.62,
  /** Fracción del ancho del plot para modo rostro. */
  GYM_W_FRAC: 0.6,
  /** Fracción de la altura del plot para modo rostro. */
  GYM_H_FRAC: 0.76,
  /** Relación de aspecto del retrato (alto = ancho × esto). */
  PORTRAIT_RATIO: 1.25,
  MIN_FINGER_SIDE: 132,
  MAX_FINGER_SIDE: 240,
  MIN_GYM_WIDTH: 150,
  MAX_GYM_WIDTH: 260,
  /** Altura del centro como fracción del plot (por encima del centro). */
  CENTER_FRAC: 0.46,
  /** Separación mínima al borde del plot y al eje de amplitud. */
  SIDE_INSET: 14,
  VERTICAL_INSET: 10,
  /** Radio de esquina como fracción del ancho. */
  RADIUS_FRAC: 0.13,
  MIN_RADIUS: 12,
  MAX_RADIUS: 30,
  /** Repliegue cuando la lectura ya es estable (M3). */
  RECEDE_SCALE: 0.86,
  /** Opacidad del vídeo: base + aporte de la presencia. */
  VIDEO_ALPHA_BASE: 0.62,
  VIDEO_ALPHA_PRESENCE: 0.16,
  VIDEO_ALPHA_MAX: 0.82,
  /** Penalización de opacidad durante el repliegue. */
  RECEDE_ALPHA_FACTOR: 0.88,
} as const);

export interface PortalFrameInput {
  plot: PortalPlotRect;
  mode: 'finger' | 'gym';
  /** La señal ya está estable y el héroe pasó a ser el número. */
  revealed: boolean;
  /** Presencia suavizada de dedo/rostro, 0..1 (`vitalMotion.presence`). */
  presence: number;
}

function clampRange(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Resuelve la geometría del portal. Función pura: mismas entradas, misma
 * ventana. Sin canvas, sin reloj, sin estado.
 */
export function resolvePortalFrame(input: PortalFrameInput): PortalFrame {
  const { plot, mode, revealed, presence } = input;
  const isGym = mode === 'gym';

  // 1. Tamaño: se parte de la fracción de cada eje y se toma la MENOR, para no
  //    desbordar en ninguna dirección. Después se acota a los límites de uso.
  if (isGym) {
    const byWidth = plot.w * PORTAL.GYM_W_FRAC;
    const byHeight = (plot.h * PORTAL.GYM_H_FRAC) / PORTAL.PORTRAIT_RATIO;
    const w = clampRange(Math.min(byWidth, byHeight), PORTAL.MIN_GYM_WIDTH, PORTAL.MAX_GYM_WIDTH);
    return assemble(plot, w, w * PORTAL.PORTRAIT_RATIO, 'portrait', true, revealed, presence);
  }
  const byWidth = plot.w * PORTAL.FINGER_W_FRAC;
  const byHeight = plot.h * PORTAL.FINGER_H_FRAC;
  const side = clampRange(Math.min(byWidth, byHeight), PORTAL.MIN_FINGER_SIDE, PORTAL.MAX_FINGER_SIDE);
  return assemble(plot, side, side, 'square', false, revealed, presence);
}

/** Compone el marco aplicando repliegue, centrado y opacidad. */
function assemble(
  plot: PortalPlotRect,
  wBase: number,
  hBase: number,
  aspect: PortalAspect,
  mirrored: boolean,
  revealed: boolean,
  presence: number,
): PortalFrame {
  const scale = revealed ? PORTAL.RECEDE_SCALE : 1;
  const w = wBase * scale;
  const h = hBase * scale;

  // 2. Centrado: horizontal en el eje del trazado; vertical por encima del
  //    centro, y corregido para que la ventana quepa con aire en plots bajos.
  const cx = plot.x + plot.w / 2;
  const halfW = w / 2;
  const halfH = h / 2;
  const minCx = plot.x + PORTAL.SIDE_INSET + halfW;
  const maxCx = plot.x + plot.w - PORTAL.SIDE_INSET - halfW;
  const idealCy = plot.y + plot.h * PORTAL.CENTER_FRAC;
  const minCy = plot.y + PORTAL.VERTICAL_INSET + halfH;
  const maxCy = plot.y + plot.h - PORTAL.VERTICAL_INSET - halfH;

  return {
    cx: clampRange(cx, Math.min(minCx, maxCx), Math.max(minCx, maxCx)),
    cy: clampRange(idealCy, Math.min(minCy, maxCy), Math.max(minCy, maxCy)),
    w,
    h,
    radius: clampRange(w * PORTAL.RADIUS_FRAC, PORTAL.MIN_RADIUS, PORTAL.MAX_RADIUS),
    inscribedRadius: (Math.min(w, h) / 2) * 0.94,
    scale,
    videoAlpha: clampRange(
      (PORTAL.VIDEO_ALPHA_BASE + PORTAL.VIDEO_ALPHA_PRESENCE * clampRange(presence, 0, 1)) *
        (revealed ? PORTAL.RECEDE_ALPHA_FACTOR : 1),
      0,
      PORTAL.VIDEO_ALPHA_MAX,
    ),
    aspect,
    mirrored,
  };
}

/**
 * Punto de anclaje de la sombra proyectada en la grilla (sólo modo 3D).
 *
 * Devuelve la profundidad Z a la que la ventana "apoya" su sombra: justo
 * debajo, un poco por detrás del plano frontal, de modo que la sombra se lea
 * como la de un objeto que flota sobre el piso y no como un reflejo pegado.
 * La profundidad exacta del piso la resuelve el proyector con su `floorPoint`.
 */
export const PORTAL_SHADOW_Z = 1.55;

/** Factor de escala de la sombra respecto de la ventana. */
export const PORTAL_SHADOW_SCALE = 0.92;
