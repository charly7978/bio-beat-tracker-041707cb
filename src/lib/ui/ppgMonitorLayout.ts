/**
 * PRESUPUESTO VERTICAL DEL MONITOR PPG.
 *
 * Se extrae del componente para poder testear la geometría sin DOM. El solver decide
 * cuánto le toca a cada banda vertical; la columna óptica se abre **en horizontal**
 * dentro de `plot` (ver `resolveOpticalBay`), de modo que la altura del plano del trazo y
 * su ventana temporal de 3,6 s quedan intactas: no se sacrifica amplitud de la onda.
 *
 * Reajuste justificado banda por banda en `docs/optical-bay-design.md` §3.4:
 * el tacograma (36 px, vacío en uso normal y duplicado por el pie) se elimina, y el
 * presupuesto recuperado más el ajuste de cabecera/métricas/tendencia/pie/deck hace que
 * `plot` **crezca** en lugar de encogerse.
 */

import { resolveOpticalBay, type BayRect, type BaySurface, type OpticalBayLayout } from './opticalBay';

/** Altura de la barra unificada superior de `Index.tsx`. */
export const TOP_BAR_H = 44;
export const HEADER_H = 30;
export const FOOTER_H = 38;
/** Badges compactos + botón pulgar 60px + safe-area. */
export const DECK_H = 108;
export const PLOT_X = 12;

export interface MonitorRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MonitorPlot extends MonitorRect {
  centerY: number;
}

export interface MonitorLayout {
  width: number;
  height: number;
  header: MonitorRect;
  metrics: MonitorRect;
  plot: MonitorPlot;
  /** Plano del trazo: `plot` menos la columna óptica. Misma altura, menor ancho. */
  trace: MonitorPlot;
  bay: OpticalBayLayout;
  trend: MonitorRect;
  footer: MonitorRect;
}

export interface MonitorLayoutInput {
  cssW: number;
  cssH: number;
  safeAreaBottom: number;
  surface: BaySurface;
  videoWidth: number;
  videoHeight: number;
}

export function resolveMonitorLayout(input: MonitorLayoutInput): MonitorLayout {
  const { cssW, cssH, safeAreaBottom } = input;

  const header: MonitorRect = { x: 0, y: TOP_BAR_H, w: cssW, h: HEADER_H };
  const metricsH = Math.max(92, Math.min(108, Math.round(cssH * 0.125)));
  const metrics: MonitorRect = { x: 0, y: TOP_BAR_H + header.h, w: cssW, h: metricsH };

  const trendH = Math.max(52, Math.min(68, Math.round(cssH * 0.07)));
  const buttonsH = DECK_H + safeAreaBottom;
  const plotY = TOP_BAR_H + header.h + metrics.h;
  const plotH = cssH - plotY - trendH - 4 - FOOTER_H - buttonsH;

  const plotW = cssW - PLOT_X * 2;
  const plot: MonitorPlot = {
    x: PLOT_X,
    y: plotY + 4,
    w: plotW,
    h: Math.max(160, plotH - 4),
    centerY: 0,
  };
  plot.centerY = plot.y + plot.h / 2;

  const bay = resolveOpticalBay(
    { x: plot.x, y: plot.y, w: plot.w, h: plot.h },
    input.surface,
    input.videoWidth,
    input.videoHeight
  );

  // El trazo arranca en el plano frontal del pane (la misma profundidad que el cristal)
  // y conserva la altura completa del plot: ni pierde altura, ni ventana temporal, ni datos.
  const gap = input.surface === 'gym' ? 8 : 10;
  const trace: MonitorPlot = {
    x: bay.x + bay.w + gap,
    y: plot.y + bay.lift.dy,
    w: Math.max(80, plot.x + plot.w - (bay.x + bay.w + gap)),
    h: Math.max(120, plot.h - bay.lift.dy),
    centerY: 0,
  };
  trace.centerY = trace.y + trace.h / 2;

  const lowerY = plot.y + plot.h + 4;
  const trend: MonitorRect = { x: PLOT_X, y: lowerY, w: plotW, h: trendH };
  const footer: MonitorRect = { x: 0, y: cssH - buttonsH - FOOTER_H, w: cssW, h: FOOTER_H };

  return { width: cssW, height: cssH, header, metrics, plot, trace, bay, trend, footer };
}

/** Rectángulo del trazo, útil para recortar la rejilla 3D al plano del trazo. */
export function traceRect(layout: MonitorLayout): BayRect {
  return { x: layout.trace.x, y: layout.trace.y, w: layout.trace.w, h: layout.trace.h };
}