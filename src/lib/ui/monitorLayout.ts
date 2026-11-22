import type { PpgLayout } from './ppgCanvasRenderer';

/** La barra de acciones es `fixed bottom-0`: 64 px + safe-area. Fuente única. */
export const MONITOR_ACTIONS_H = 64;
export function monitorActionsTop(height: number, safeBottom: number): number {
  return height - (MONITOR_ACTIONS_H + safeBottom);
}

export function hasInlineMonitorControls(width: number, height: number): boolean {
  return width > height && height < 650;
}

/**
 * Disposición del instrumento en píxeles CSS; la densidad del canvas es independiente.
 *
 * REDISEÑO (petición del usuario): en vertical el MONITOR es el elemento principal
 * y ocupa ≥85 % de la pantalla. Los displays (lecturas, carril de captura y pie
 * de estadísticas) NO roban altura: quedan absorbidos como HUD dentro del plot,
 * de modo que la grilla, la onda y la ventana previsualizadora compartan casi
 * toda la superficie. En escritorio/horizontal se conserva la columna lateral
 * porque allí sí hay espacio para un panel periférico.
 */
export function computeMonitorLayout(width: number, height: number, safeBottom = 0, focus = false): PpgLayout {
  const wide = width >= 1024 && height >= 600;
  const short = height < 650;
  const landscape = hasInlineMonitorControls(width, height);
  const margin = wide ? 24 : landscape ? 12 : 8;
  const sidebarWidth = 244;
  const header = { x: 0, y: 0, w: width, h: wide ? 64 : 46 };
  const buttonsH = 60 + safeBottom;
  const footerH = short ? 0 : 38;
  // En vertical los botones se superponen como HUD translúcido al pie del
  // monitor: sólo se reserva un margen mínimo más el unsafe inset imprescindible.
  const bottomReserve = 12 + Math.min(safeBottom, 4);

  // --- Escritorio: columna lateral de instrumentos (sin cambios funcionales) ---
  if (wide) {
    const footerY = height - (64 + safeBottom) - footerH;
    const trendH = !focus && height >= 800 ? 64 : 0;
    const sideX = width - margin - sidebarWidth;
    const metrics = { x: sideX, y: 80, w: sidebarWidth, h: Math.min(396, Math.max(232, footerY - 260)) };
    const toolbarEnd = 114;
    const feedbackHeight = !focus ? 36 : 0;
    const plotY = toolbarEnd + feedbackHeight + 10;
    const plotW = sideX - margin - 18;
    const plotBottom = footerY - trendH - 48;
    const plot = { x: margin, y: plotY, w: plotW, h: Math.max(60, plotBottom - plotY), centerY: (plotY + plotBottom) / 2 };
    return {
      width, height, header, metrics, plot,
      contentBottom: footerY + footerH,
      capturePreview: { x: sideX, y: metrics.y + metrics.h + 12, w: sidebarWidth, h: 164 },
      captureLane: undefined,
      feedback: feedbackHeight ? { x: margin, y: toolbarEnd, w: plotW, h: feedbackHeight } : undefined,
      trend: { x: margin, y: footerY - trendH, w: plotW, h: trendH },
      footer: { x: 0, y: footerY, w: width, h: footerH },
    };
  }

  // --- Horizontal corto: el visor vive a la derecha de la onda (sin cambios) ---
  if (landscape) {
    const toolbarEnd = header.h + (width >= 640 ? 0 : 58) + 48;
    const captureW = width >= 640 ? 206 : 0;
    const footerY = height - buttonsH - footerH;
    const plotY = toolbarEnd + 10;
    const plotW = width - margin * 2 - captureW;
    const plot = { x: margin, y: plotY, w: plotW, h: Math.max(60, footerY - 12 - plotY), centerY: (plotY + footerY - 12) / 2 };
    return {
      width, height, header,
      metrics: { x: 0, y: header.h, w: width, h: width >= 640 ? 0 : 58 },
      plot,
      contentBottom: Math.min(plot.y + plot.h, monitorActionsTop(height, safeBottom) - 4),
      capturePreview: captureW ? { x: margin + plotW, y: plotY, w: captureW, h: plot.h } : undefined,
      captureLane: undefined,
      feedback: undefined,
      trend: { x: margin, y: footerY, w: plotW, h: 0 },
      footer: { x: 0, y: footerY, w: width, h: footerH },
    };
  }

  // --- Vertical: el monitor ABSORBE los displays como HUD superpuesto ----------
  const plotY = header.h + (focus ? 0 : 2);
  const plotBottom = height - bottomReserve - (focus ? 0 : 2);
  const plotH = Math.max(60, plotBottom - plotY);
  const plot = { x: margin, y: plotY, w: width - margin * 2, h: plotH, centerY: plotY + plotH / 2 };
  // Dos filas de lecturas en móviles: cuatro columnas obligaban a usar
  // tipografía microscópica en 320–390 px. El plot permanece como fondo HUD.
  const metricsH = height < 620 ? 116 : height < 720 ? 122 : 130;
  const metrics = { x: margin, y: plotY + 6, w: plot.w, h: metricsH };
  const captureLaneH = Math.max(44, Math.min(52, Math.round(height * .055)));
  // El toolbar DOM se monta justo bajo las métricas y mide 48 px (.monitor-toolbar).
  // El carril se coloca DESPUÉS: así la tarjeta "Sin imagen" nunca queda debajo
  // de los controles (era un solape real de ~42 px en el estado inicial).
  const toolbarH = 48;
  const captureLane = { x: margin, y: metrics.y + metricsH + toolbarH + 6, w: plot.w, h: captureLaneH };
  // La barra de acciones DOM tapa el último tramo: ningún dato crítico se dibuja
  // por debajo de `contentBottom`, aunque el plot siga siendo ≥85 % de altura.
  const contentBottom = Math.min(plotBottom, monitorActionsTop(height, safeBottom) - 4);
  // El pie se dibuja DENTRO del plot; `footer` conserva su rect para el render.
  const footer = { x: 0, y: Math.max(plot.y, Math.min(plotBottom - footerH, contentBottom - footerH)), w: width, h: footerH };
  return {
    width, height, header, metrics, plot, contentBottom,
    capturePreview: undefined,
    captureLane,
    feedback: undefined,
    trend: { x: margin, y: plotBottom, w: plot.w, h: 0 },
    footer,
  };
}

/**
 * Rect de los controles de vista (zoom / inspección / foco). En vertical se
 * absorben como HUD dentro del plot: colocarlos bajo el plot los sacaba del
 * viewport al ocupar el monitor ≥85 % de la altura.
 */
export function computeMonitorViewControls(layout: PpgLayout) {
  const wide = layout.width >= 1024 && layout.height >= 600;
  const inline = hasInlineMonitorControls(layout.width, layout.height);
  const toolbarTop = wide ? layout.header.h : layout.metrics.y + layout.metrics.h;
  const vertical = !wide && !inline;
  const controlWidth = inline ? layout.width - layout.plot.x * 2 : layout.plot.w;
  // La antigua reserva de 212 px era menor que los DOS grupos de botones
  // (134+132+gap): desbordaban más allá del borde derecho del teléfono.
  // En vertical, usar el ancho completo del plot sin afectar el dibujo.
  const width = vertical ? controlWidth : controlWidth * (inline ? .44 : 1);
  const top = vertical
    ? layout.plot.y + layout.plot.h - 140
    : (inline ? toolbarTop + 2 : layout.plot.y + layout.plot.h + 22);
  const left = vertical
    ? layout.plot.x
    : layout.plot.x + (inline ? controlWidth * .56 : 0);
  return { top, left, width };
}

/**
 * Geometría legible de signos vitales en el HUD vertical (2 × 2).
 * El cálculo es puro, sin lógica de medición: la cámara, el SQI y los picos
 * mantienen su frecuencia y sus timestamps originales.
 */
export function compactVitalCardRects(metrics: PpgLayout['metrics']) {
  const gutter = 6;
  const inset = 1;
  const cardW = (metrics.w - 2 * inset - gutter) / 2;
  const cardH = (metrics.h - 2 * inset - gutter) / 2;
  return Array.from({ length: 4 }, (_, index) => ({
    x: metrics.x + inset + (index % 2) * (cardW + gutter),
    y: metrics.y + inset + Math.floor(index / 2) * (cardH + gutter),
    w: cardW,
    h: cardH,
  }));
}

/** Ambos canales comparten el mismo tiempo y ancho; se reserva espacio entre ellos. */
export function splitMorphologyPlot(plot: PpgLayout['plot'], enabled: boolean, bottomLimit = plot.y + plot.h) {
  // Nada de contenido útil por debajo de la barra de acciones DOM.
  const usableBottom = Math.max(plot.y + 60, Math.min(bottomLimit, plot.y + plot.h));
  const usableH = usableBottom - plot.y;
  const band = enabled && usableH >= 175 ? Math.min(136, Math.max(84, Math.round(usableH * .26))) : 0;
  const mainH = usableH - (band > 0 ? band + 22 : 0);
  return {
    main: { ...plot, h: mainH, centerY: plot.y + mainH / 2 },
    morphology: { ...plot, y: plot.y + mainH + (band ? 22 : 0), h: band, centerY: plot.y + mainH + (band ? 22 : 0) + band / 2 },
  };
}
