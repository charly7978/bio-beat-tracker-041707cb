import type { PpgLayout } from './ppgCanvasRenderer';

/** La barra de acciones es `fixed bottom-0`: 64 px + safe-area. Fuente única. */
export const MONITOR_ACTIONS_H = 64;
/** Altura real de una fila de controles DOM (botones de 44 px + borde). */
export const MONITOR_CONTROL_ROW_H = 46;
const MONITOR_FEEDBACK_H = 46;
export function monitorActionsTop(height: number, safeBottom: number): number {
  return height - (MONITOR_ACTIONS_H + safeBottom);
}

export function hasInlineMonitorControls(width: number, height: number): boolean {
  return width > height && height < 650;
}

/**
 * Disposición del instrumento en píxeles CSS; la densidad del canvas es independiente.
 *
 * REGLA: ninguna zona se superpone a otra. En vertical el instrumento se apila en
 * bandas propias —cabecera, lecturas, barra de canal, onda (+ canal de análisis),
 * controles de vista, variabilidad y acciones— y la onda recibe todo el alto que
 * sobra. Antes las lecturas y los controles flotaban sobre la grilla y tapaban la
 * escala, las crestas y el canal de derivadas.
 */
export function computeMonitorLayout(width: number, height: number, safeBottom = 0, focus = false, copilot = false, _vitalAlert = false): PpgLayout {
  const wide = width > height && width >= 1024 && height >= 600;
  const short = height < 650;
  const landscape = hasInlineMonitorControls(width, height);
  const margin = wide ? 24 : landscape ? 12 : 8;
  const sidebarWidth = 244;
  const header = { x: 0, y: 0, w: width, h: wide ? 64 : landscape ? 50 : 52 };
  const buttonsH = 60 + safeBottom;
  const footerH = short ? 0 : 38;

  // --- Escritorio: columna lateral de instrumentos ---------------------------
  if (wide) {
    const footerY = height - (64 + safeBottom) - footerH;
    const trendH = !focus && height >= 800 ? 64 : 0;
    const sideX = width - margin - sidebarWidth;
    const metrics = { x: sideX, y: 80, w: sidebarWidth, h: Math.min(396, Math.max(232, footerY - 260)) };
    const toolbarEnd = 114;
    const feedbackHeight = !focus || copilot ? MONITOR_FEEDBACK_H : 0;
    const plotY = toolbarEnd + feedbackHeight + 10;
    const plotW = sideX - margin - 18;
    // Fila propia para los controles de vista entre la onda y la tendencia.
    const controlsBand = MONITOR_CONTROL_ROW_H + 16;
    const plotBottom = footerY - trendH - controlsBand;
    const plot = { x: margin, y: plotY, w: plotW, h: Math.max(60, plotBottom - plotY), centerY: (plotY + plotBottom) / 2 };
    return {
      width, height, header, metrics, plot,
      contentBottom: plotBottom,
      capturePreview: { x: sideX, y: metrics.y + metrics.h + 12, w: sidebarWidth, h: 164 },
      captureLane: undefined,
      feedback: feedbackHeight ? { x: margin, y: toolbarEnd, w: plotW, h: feedbackHeight } : undefined,
      viewControls: { x: margin, y: plotBottom + 8, w: plotW, h: MONITOR_CONTROL_ROW_H },
      trend: { x: margin, y: footerY - trendH, w: plotW, h: trendH },
      footer: { x: 0, y: footerY, w: width, h: footerH },
    };
  }

  // --- Horizontal corto: el visor vive a la derecha de la onda ---------------
  if (landscape) {
    const toolbarEnd = header.h + (width >= 640 ? 0 : 58) + 48;
    const captureW = width >= 640 ? 206 : 0;
    const footerY = height - buttonsH - footerH;
    const feedbackHeight = copilot ? MONITOR_FEEDBACK_H : 0;
    const plotY = toolbarEnd + feedbackHeight + 10;
    const plotW = width - margin * 2 - captureW;
    const plot = { x: margin, y: plotY, w: plotW, h: Math.max(60, footerY - 12 - plotY), centerY: (plotY + footerY - 12) / 2 };
    return {
      width, height, header,
      metrics: { x: 0, y: header.h, w: width, h: width >= 640 ? 0 : 58 },
      plot,
      contentBottom: Math.min(plot.y + plot.h, monitorActionsTop(height, safeBottom) - 4),
      capturePreview: captureW ? { x: margin + plotW, y: plotY, w: captureW, h: plot.h } : undefined,
      captureLane: undefined,
      feedback: copilot ? { x: margin, y: toolbarEnd, w: plotW, h: feedbackHeight } : undefined,
      trend: { x: margin, y: footerY, w: plotW, h: 0 },
      footer: { x: 0, y: footerY, w: width, h: footerH },
    };
  }

  // --- Vertical: bandas apiladas, sin solapes --------------------------------
  const actionsTop = monitorActionsTop(height, safeBottom);
  const metricsH = focus ? 46 : short ? 50 : 62;
  const metrics = { x: margin, y: header.h + 4, w: width - margin * 2, h: metricsH };
  const toolbar = { x: margin + 4, y: metrics.y + metricsH + 2, w: width - (margin + 4) * 2, h: 44 };
  // El modo foco cede la franja de variabilidad a la onda.
  const stripH = focus ? 0 : footerH;
  const footer = { x: 0, y: actionsTop - stripH - (stripH ? 2 : 0), w: width, h: stripH };
  const viewControls = { x: margin, y: footer.y - 4 - MONITOR_CONTROL_ROW_H, w: width - margin * 2, h: MONITOR_CONTROL_ROW_H };
  const feedbackY = toolbar.y + toolbar.h + 6;
  const feedback = copilot || (!focus && !short)
    ? { x: margin, y: feedbackY, w: width - margin * 2, h: width < 380 && copilot ? 58 : MONITOR_FEEDBACK_H }
    : undefined;
  const plotY = feedback ? feedback.y + feedback.h + 8 : toolbar.y + toolbar.h + 4;
  const plotBottom = viewControls.y - 6;
  const plotH = Math.max(60, plotBottom - plotY);
  // El cristal aprovecha el ancho del teléfono. Los controles mantienen su margen táctil.
  const inset = width <= height ? 2 : margin;
  const plot = { x: inset, y: plotY, w: width - inset * 2, h: plotH, centerY: plotY + plotH / 2 };
  const captureLaneH = Math.max(44, Math.min(52, Math.round(height * .055)));
  return {
    width, height, header, metrics, plot,
    contentBottom: plotBottom,
    toolbar,
    viewControls,
    capturePreview: undefined,
    captureLane: { x: plot.x, y: plotY + 6, w: plot.w, h: captureLaneH },
    feedback,
    trend: { x: margin, y: plotBottom, w: plot.w, h: 0 },
    footer,
  };
}

/** Rect de los controles de vista (zoom / análisis / inspección / foco). */
export function computeMonitorViewControls(layout: PpgLayout) {
  if (layout.viewControls) {
    return { top: layout.viewControls.y, left: layout.viewControls.x, width: layout.viewControls.w };
  }
  // Horizontal corto: comparten la fila de la barra de canal, a su derecha.
  const controlWidth = layout.width - layout.plot.x * 2;
  return {
    top: layout.metrics.y + layout.metrics.h + 2,
    left: layout.plot.x + controlWidth * .56,
    width: controlWidth * .44,
  };
}

/** Ambos canales comparten el mismo tiempo y ancho; se reserva espacio entre ellos. */
export function splitMorphologyPlot(plot: PpgLayout['plot'], enabled: boolean, bottomLimit = plot.y + plot.h) {
  // Nada de contenido útil por debajo del límite de la zona.
  const usableBottom = Math.max(plot.y + 60, Math.min(bottomLimit, plot.y + plot.h));
  const usableH = usableBottom - plot.y;
  const band = enabled && usableH >= 175 ? Math.min(136, Math.max(84, Math.round(usableH * .26))) : 0;
  const gap = band ? 10 : 0;
  const mainH = usableH - band - gap;
  return {
    main: { ...plot, h: mainH, centerY: plot.y + mainH / 2 },
    morphology: { ...plot, y: plot.y + mainH + gap, h: band, centerY: plot.y + mainH + gap + band / 2 },
  };
}
