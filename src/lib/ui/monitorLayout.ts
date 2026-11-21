import type { PpgLayout } from './ppgCanvasRenderer';

export function hasInlineMonitorControls(width: number, height: number): boolean {
  return width > height && height < 650;
}

/** Disposición del instrumento en píxeles CSS; la densidad del canvas es independiente. */
export function computeMonitorLayout(width: number, height: number, safeBottom = 0, focus = false): PpgLayout {
  const wide = width >= 1024 && height >= 600;
  const short = height < 650;
  const landscape = hasInlineMonitorControls(width, height);
  const margin = wide ? 24 : 12;
  const sidebarWidth = 244;
  const header = { x: 0, y: 0, w: width, h: wide ? 64 : 52 };
  const buttonsH = 64 + safeBottom;
  const footerH = short ? 0 : 38;
  const footerY = height - buttonsH - footerH;
  const trendH = wide && !focus && height >= 800 ? 64 : 0;
  const sideX = width - margin - sidebarWidth;
  const metrics = wide
    ? { x: sideX, y: 80, w: sidebarWidth, h: Math.min(396, Math.max(232, footerY - 260)) }
    : { x: 0, y: header.h, w: width, h: landscape && width >= 640 ? 0 : focus ? 58 : short ? 64 : 78 };

  const toolbarEnd = wide ? 114 : header.h + metrics.h + 48;
  const captureLaneH = wide || landscape ? 0 : Math.max(52, Math.min(64, Math.round(height * .065)));
  const captureLane = captureLaneH
    ? { x: margin, y: toolbarEnd, w: width - margin * 2, h: captureLaneH }
    : undefined;
  const feedbackHeight = wide && !focus ? 36 : 0;
  const plotY = captureLane ? captureLane.y + captureLane.h + 10 : toolbarEnd + feedbackHeight + 10;
  const captureW = landscape && width >= 640 ? 206 : 0;
  const plotW = wide ? sideX - margin - 18 : width - margin * 2 - captureW;
  const controlsGap = landscape ? 12 : 68;
  const plotBottom = footerY - trendH - controlsGap;
  const plotH = Math.max(60, plotBottom - plotY);
  const plot = { x: margin, y: plotY, w: plotW, h: plotH, centerY: plotY + plotH / 2 };
  const capturePreview = wide
    ? { x: sideX, y: metrics.y + metrics.h + 12, w: sidebarWidth, h: 164 }
    : captureW ? { x: margin + plotW, y: plotY, w: captureW, h: plotH } : undefined;

  return {
    width, height, header, metrics, plot, capturePreview, captureLane,
    feedback: feedbackHeight ? { x: margin, y: toolbarEnd, w: plotW, h: feedbackHeight } : undefined,
    trend: { x: margin, y: footerY - trendH, w: plotW, h: trendH },
    footer: { x: 0, y: footerY, w: width, h: footerH },
  };
}

/** Ambos canales comparten el mismo tiempo y ancho; se reserva espacio entre ellos. */
export function splitMorphologyPlot(plot: PpgLayout['plot'], enabled: boolean) {
  const band = enabled && plot.h >= 175 ? Math.min(136, Math.max(84, Math.round(plot.h * .26))) : 0;
  const mainH = plot.h - (band > 0 ? band + 22 : 0);
  return {
    main: { ...plot, h: mainH, centerY: plot.y + mainH / 2 },
    morphology: { ...plot, y: plot.y + mainH + (band ? 22 : 0), h: band, centerY: plot.y + mainH + (band ? 22 : 0) + band / 2 },
  };
}
