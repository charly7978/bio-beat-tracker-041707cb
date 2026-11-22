import { describe, expect, it } from 'vitest';
import { compactVitalCardRects, computeMonitorLayout, computeMonitorViewControls, hasInlineMonitorControls, monitorActionsTop, splitMorphologyPlot } from '../monitorLayout';
import { computeCapturePreviewLayout } from '../ppg3dProjection';
import type { PpgRenderState } from '../ppgCanvasRenderer';

describe('monitor layout', () => {
  for (const [w, h] of [[320, 568], [390, 844], [844, 390], [1440, 900], [2560, 1440]]) {
    it(`keeps the plot, controls and metrics within ${w}×${h}`, () => {
      const layout = computeMonitorLayout(w, h, 24);
      const { main, morphology } = splitMorphologyPlot(layout.plot, true);
      expect(main.h).toBeGreaterThan(60);
      expect(main.x + main.w).toBeLessThanOrEqual(w);
      expect(layout.plot.y + layout.plot.h).toBeLessThanOrEqual(h);
      expect(layout.footer.y + layout.footer.h).toBeLessThanOrEqual(h);
      expect(morphology.y + morphology.h).toBeLessThanOrEqual(layout.plot.y + layout.plot.h);
      if (w >= 1024) expect(main.x + main.w).toBeLessThan(layout.metrics.x);
      else if (hasInlineMonitorControls(w, h)) {
        expect(layout.metrics.y + layout.metrics.h).toBeLessThanOrEqual(main.y);
      } else {
        // En vertical los displays quedan ABSORBIDOS dentro del monitor.
        expect(layout.metrics.y).toBeGreaterThanOrEqual(layout.plot.y);
        expect(layout.metrics.y + layout.metrics.h).toBeLessThan(layout.plot.y + layout.plot.h);
      }
    });
  }
  it('da al monitor móvil al menos el 85 % de la altura CON safe-area real', () => {
    for (const [w, h, sb] of [[320, 568, 0], [320, 568, 24], [375, 667, 20], [360, 640, 0], [390, 844, 0], [390, 844, 34]]) {
      const plot = computeMonitorLayout(w, h, sb).plot;
      expect(plot.h, `${w}×${h} safeBottom=${sb}`).toBeGreaterThanOrEqual(h * .85);
    }
  });
  it('dispone cuatro lecturas en dos filas claras sin solaparlas en móvil', () => {
    for (const [width, height, safeBottom] of [
      [320, 568, 24], [360, 640, 0], [375, 667, 20], [390, 844, 34], [768, 1024, 0],
    ]) {
      const layout = computeMonitorLayout(width, height, safeBottom);
      const cards = compactVitalCardRects(layout.metrics);
      const toolbarTop = layout.metrics.y + layout.metrics.h;
      expect(cards).toHaveLength(4);
      expect(cards[0].y).toBe(cards[1].y);
      expect(cards[2].y).toBe(cards[3].y);
      expect(cards[2].y).toBeGreaterThan(cards[0].y + cards[0].h);
      expect(cards[1].x).toBeGreaterThan(cards[0].x + cards[0].w);
      for (const card of cards) {
        expect(card.w, `${width}×${height}`).toBeGreaterThanOrEqual(100);
        expect(card.h, `${width}×${height}`).toBeGreaterThanOrEqual(40);
        expect(card.x).toBeGreaterThanOrEqual(layout.metrics.x);
        expect(card.x + card.w).toBeLessThanOrEqual(layout.metrics.x + layout.metrics.w);
        expect(card.y + card.h).toBeLessThanOrEqual(toolbarTop);
      }
      expect(layout.captureLane!.y).toBeGreaterThanOrEqual(toolbarTop + 48);
      expect(layout.captureLane!.y + layout.captureLane!.h).toBeLessThan(monitorActionsTop(height, safeBottom));
    }
  });

  it('reserva espacio para cámara y displays en escritorio', () => {
    const { plot, metrics, capturePreview, footer } = computeMonitorLayout(1366, 768);
    expect(capturePreview!.x).toBeGreaterThan(plot.x + plot.w);
    expect(capturePreview!.y).toBeGreaterThanOrEqual(metrics.y + metrics.h);
    expect(capturePreview!.y + capturePreview!.h).toBeLessThanOrEqual(footer.y);
  });
  it('preserves the complete plot when the hybrid view is disabled', () => {
    const plot = computeMonitorLayout(1440, 900).plot;
    expect(splitMorphologyPlot(plot, false).main).toEqual(plot);
    expect(splitMorphologyPlot(plot, false).morphology.h).toBe(0);
  });
  it('expands the signal on a phone and keeps hybrid channels in landscape', () => {
    expect(computeMonitorLayout(390, 844, 0, true).plot.h).toBeGreaterThan(computeMonitorLayout(390, 844).plot.h);
    expect(splitMorphologyPlot(computeMonitorLayout(844, 390, 24).plot, true).morphology.h).toBeGreaterThan(0);
  });
  it('retains a legible capture guide beside the channels in short landscape', () => {
    const layout = computeMonitorLayout(844, 390, 24);
    const capture = layout.capturePreview!;
    expect(capture.x).toBeGreaterThanOrEqual(layout.plot.x + layout.plot.w);
    const { card } = computeCapturePreviewLayout({ layout: { ...layout, plot: { ...capture, centerY: capture.y + capture.h / 2 } } } as PpgRenderState);
    expect(card.h).toBeGreaterThanOrEqual(120);
    expect(card.x + card.w).toBeLessThanOrEqual(layout.width);
  });

  it('mantiene los controles de vista dentro del viewport en vertical (HUD, no bajo el plot)', () => {
    for (const [w, h, sb] of [[320, 568, 0], [320, 568, 24], [375, 667, 20], [390, 844, 34], [768, 1024, 0]]) {
      const layout = computeMonitorLayout(w, h, sb);
      const c = computeMonitorViewControls(layout);
      expect(c.top, `${w}×${h}`).toBeGreaterThanOrEqual(layout.plot.y);
      // 46 px de altura real del grupo de controles.
      expect(c.top + 46, `${w}×${h}`).toBeLessThanOrEqual(h);
      expect(c.left, `${w}×${h}`).toBeGreaterThanOrEqual(layout.plot.x);
      expect(c.left + c.width, `${w}×${h}`).toBeLessThanOrEqual(layout.plot.x + layout.plot.w);
      // La barra de acciones es fixed bottom-0: los controles no deben caer bajo ella.
      expect(c.top + 46, `${w}×${h}`).toBeLessThanOrEqual(monitorActionsTop(h, sb));
    }
  });

  it('evita que ambos grupos de controles se superpongan en pantallas estrechas', () => {
    for (const [w, h] of [[320, 568], [360, 640], [375, 667], [390, 844]]) {
      const layout = computeMonitorLayout(w, h, 24);
      const controls = computeMonitorViewControls(layout);
      // En 320px caben 128px de escala + 124px de acciones + separación.
      // El antiguo límite de 212px provocaba desbordamiento real.
      expect(controls.width, `${w}×${h}`).toBeGreaterThanOrEqual(280);
      expect(controls.left).toBe(layout.plot.x);
      expect(controls.left + controls.width).toBeLessThanOrEqual(w - layout.plot.x);
    }
  });

  it('no oculta bajo la barra de acciones el footer, el gauge ni la banda morfológica', () => {
    for (const [w, h, sb] of [[320, 568, 0], [320, 568, 24], [375, 667, 20], [390, 844, 0], [390, 844, 34]]) {
      const layout = computeMonitorLayout(w, h, sb);
      const actionsTop = monitorActionsTop(h, sb);
      expect(layout.contentBottom!, `${w}×${h}`).toBeLessThanOrEqual(actionsTop);
      expect(layout.footer.y + layout.footer.h, `${w}×${h}`).toBeLessThanOrEqual(actionsTop);
      const { main, morphology } = splitMorphologyPlot(layout.plot, true, layout.contentBottom);
      expect(main.y + main.h, `${w}×${h}`).toBeLessThanOrEqual(actionsTop);
      if (morphology.h > 0) expect(morphology.y + morphology.h, `${w}×${h}`).toBeLessThanOrEqual(actionsTop);
    }
  });

  it('reserva un carril de captura por encima de la onda en vertical', () => {
    for (const [w, h] of [[320, 568], [390, 844], [768, 1024]]) {
      const layout = computeMonitorLayout(w, h);
      expect(layout.captureLane).toBeDefined();
      expect(layout.capturePreview).toBeUndefined();
      const lane = layout.captureLane!;
      expect(lane.w).toBeGreaterThan(200);
      expect(lane.h).toBeGreaterThanOrEqual(44);
      // El carril nace DESPUÉS del toolbar DOM (48 px) para no quedar solapado.
      expect(lane.y).toBeGreaterThanOrEqual(layout.metrics.y + layout.metrics.h + 48);
      // El carril queda absorbido dentro del monitor, no roba altura a la onda.
      expect(lane.y + lane.h).toBeLessThanOrEqual(layout.plot.y + layout.plot.h);
      expect(lane.x).toBeGreaterThanOrEqual(0);
      expect(lane.x + lane.w).toBeLessThanOrEqual(w);
    }
  });

  it('conserva la columna lateral en horizontal y no crea carril', () => {
    const layout = computeMonitorLayout(844, 390, 24);
    expect(layout.captureLane).toBeUndefined();
    expect(layout.capturePreview).toBeDefined();
  });

  it('desliza y encoge la guía dentro del carril al mejorar la colocación', () => {
    const layout = computeMonitorLayout(390, 844);
    const lane = layout.captureLane!;
    const state = { layout: { ...layout, plot: { ...lane, centerY: lane.y + lane.h / 2 } } } as PpgRenderState;
    const left = computeCapturePreviewLayout(state, { dock: 0 });
    const right = computeCapturePreviewLayout(state, { dock: 1 });
    expect(left.horizontal).toBe(true);
    expect(right.horizontal).toBe(true);
    expect(right.card.x).toBeGreaterThan(left.card.x);
    expect(right.card.w).toBeLessThan(left.card.w);
    expect(left.card.x).toBeGreaterThanOrEqual(lane.x);
    expect(right.card.x + right.card.w).toBeLessThanOrEqual(lane.x + lane.w);
  });
});
