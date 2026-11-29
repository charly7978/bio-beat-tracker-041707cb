import type { PpgLayout } from './ppgCanvasRenderer';

export const MONITOR_ACTIONS_H = 54;

export function monitorActionsTop(height: number, safeBottom: number): number {
  return height - MONITOR_ACTIONS_H - safeBottom;
}

export function computeMonitorLayout(
  width: number,
  height: number,
  safe = { top: 0, right: 0, bottom: 0, left: 0 },
): PpgLayout {
  const left = safe.left;
  const usableWidth = Math.max(1, width - safe.left - safe.right);
  const compact = height < 500;
  const desktop = usableWidth >= 900 && !compact;
  const inlineReadings = compact && usableWidth >= 788;
  const header = { x: left, y: safe.top, w: usableWidth, h: desktop ? 56 : 46 };
  const top = header.y + header.h;
  const bottom = monitorActionsTop(height, safe.bottom);
  const footerHeight = height >= 500 ? 32 : 0;
  const plot = { x: left, y: top, w: usableWidth, h: Math.max(1, bottom - top), centerY: (top + bottom) / 2 };
  const metrics = inlineReadings
    ? { x: left, y: safe.top, w: usableWidth, h: 0 }
    : { x: left, y: top, w: usableWidth, h: compact ? 49 : 62 };
  const opticsHeight = compact ? 58 : Math.min(122, Math.max(78, height * .13));
  const opticsTop = top + metrics.h + 5;
  const opticsWidth = Math.min(desktop ? 248 : 172, Math.round(usableWidth * .40));
  const opticalUnit = Math.min(560, usableWidth - 24);
  const showTrend = usableWidth >= 1140 && height >= 760;
  const opticsX = showTrend ? left + 24 : left + (usableWidth - opticalUnit) / 2;
  const trendWidth = Math.min(490, usableWidth * .36);
  const trend = {
    x: left + usableWidth - trendWidth - 16, y: opticsTop,
    w: trendWidth, h: showTrend ? opticsHeight : 0,
  };
  const captureWell = { x: opticsX, y: opticsTop, w: opticsWidth, h: opticsHeight };
  const feedback = { x: opticsX + opticsWidth + 7, y: opticsTop, w: opticalUnit - opticsWidth - 7, h: opticsHeight };
  const contentBottom = bottom - footerHeight;

  return {
    width, height, header, plot, metrics, feedback, captureWell, contentBottom,
    footer: { x: left, y: contentBottom, w: usableWidth, h: footerHeight },
    trend,
  };
}

/** La banda opcional se abre sólo si quedan al menos 132 px libres para la PPG. */
export function splitMorphologyPlot(layout: PpgLayout, enabled: boolean) {
  const { plot } = layout;
  const usableBottom = layout.contentBottom ?? plot.y + plot.h;
  const freeStart = layout.captureWell ? layout.captureWell.y + layout.captureWell.h : plot.y;
  const freeHeight = usableBottom - freeStart;
  const band = enabled && freeHeight >= 222
    ? Math.min(132, Math.max(78, Math.round(freeHeight * .21)))
    : 0;
  const mainH = Math.max(1, usableBottom - plot.y - (band > 0 ? band + 12 : 0));
  const y = usableBottom - band;
  return {
    main: { ...plot, h: mainH, centerY: plot.y + mainH / 2 },
    morphology: { ...plot, y, h: band, centerY: y + band / 2 },
  };
}
