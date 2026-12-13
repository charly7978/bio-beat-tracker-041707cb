import { describe, expect, it } from 'vitest';
import { computeMonitorLayout, computeMonitorViewControls, hasInlineMonitorControls, monitorActionsTop, splitMorphologyPlot } from '../monitorLayout';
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
      else expect(layout.metrics.y + layout.metrics.h).toBeLessThanOrEqual(main.y);
    });
  }

  it('apila en vertical cada zona en su propia banda, sin solapes y sobre la barra de acciones', () => {
    for (const [w, h, sb] of [[320, 568, 0], [320, 568, 24], [375, 667, 20], [360, 640, 0], [390, 844, 0], [390, 844, 34], [768, 1024, 0]]) {
      for (const focus of [false, true]) {
        const layout = computeMonitorLayout(w, h, sb, focus);
        const { main, morphology } = splitMorphologyPlot(layout.plot, true, layout.contentBottom);
        const zones = [
          layout.header, layout.metrics, layout.toolbar!,
          ...(layout.feedback ? [layout.feedback] : []), main,
          ...(morphology.h > 0 ? [morphology] : []),
          layout.viewControls!,
          ...(layout.footer.h > 0 ? [layout.footer] : []),
        ];
        const label = `${w}×${h} safeBottom=${sb} focus=${focus}`;
        for (let i = 1; i < zones.length; i++) {
          expect(zones[i].y, `${label} zona ${i}`).toBeGreaterThanOrEqual(zones[i - 1].y + zones[i - 1].h);
        }
        const last = zones[zones.length - 1];
        expect(last.y + last.h, label).toBeLessThanOrEqual(monitorActionsTop(h, sb));
        for (const zone of zones) {
          expect(zone.x, label).toBeGreaterThanOrEqual(0);
          expect(zone.x + zone.w, label).toBeLessThanOrEqual(w);
        }
        // Los botones superiores (44 px desde y=4) caben dentro de la cabecera.
        expect(layout.header.h, label).toBeGreaterThanOrEqual(48);
      }
    }
  });

  it('la onda principal conserva la mayor parte de la altura libre en móvil', () => {
    const tall = splitMorphologyPlot(computeMonitorLayout(390, 844, 34).plot, true).main;
    expect(tall.h).toBeGreaterThanOrEqual(300);
    const small = splitMorphologyPlot(computeMonitorLayout(320, 568, 24).plot, true).main;
    expect(small.h).toBeGreaterThanOrEqual(170);
  });

  it('da a la guía una banda propia en pantallas normales y conserva el visor compacto', () => {
    for (const [w, h, rect] of [[390, 844, 'toolbar'], [1280, 800, 'header']] as const) {
      const layout = computeMonitorLayout(w, h);
      expect(layout.feedback).toBeDefined();
      expect(layout.feedback!.y).toBeGreaterThanOrEqual(layout[rect]!.y + layout[rect]!.h);
      expect(layout.feedback!.y + layout.feedback!.h).toBeLessThanOrEqual(layout.plot.y);
      expect(computeMonitorLayout(w, h, 0, true).feedback).toBeUndefined();
    }
    expect(computeMonitorLayout(320, 568).feedback).toBeUndefined();
    expect(computeMonitorLayout(844, 390).feedback).toBeUndefined();
  });

  it('en escritorio los controles de vista no pisan la onda ni la tendencia', () => {
    for (const [w, h] of [[1280, 800], [1440, 900], [1280, 1800], [2560, 1440]]) {
      const layout = computeMonitorLayout(w, h);
      const controls = layout.viewControls!;
      expect(controls.y).toBeGreaterThanOrEqual(layout.plot.y + layout.plot.h);
      const below = layout.trend.h > 0 ? layout.trend.y : layout.footer.y;
      expect(controls.y + controls.h).toBeLessThanOrEqual(below);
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

  it('mantiene los controles de vista dentro del viewport en vertical, bajo la onda', () => {
    for (const [w, h, sb] of [[320, 568, 0], [320, 568, 24], [375, 667, 20], [390, 844, 34], [768, 1024, 0]]) {
      const layout = computeMonitorLayout(w, h, sb);
      const c = computeMonitorViewControls(layout);
      expect(c.top, `${w}×${h}`).toBeGreaterThanOrEqual(layout.plot.y + layout.plot.h);
      expect(c.left, `${w}×${h}`).toBeGreaterThanOrEqual(layout.plot.x);
      expect(c.left + c.width, `${w}×${h}`).toBeLessThanOrEqual(layout.plot.x + layout.plot.w);
      // La barra de acciones es fixed bottom-0: los controles no deben caer bajo ella.
      expect(c.top + 46, `${w}×${h}`).toBeLessThanOrEqual(monitorActionsTop(h, sb));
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
      // El carril nace DESPUÉS de la barra de canal para no quedar solapado.
      expect(lane.y).toBeGreaterThanOrEqual(layout.toolbar!.y + layout.toolbar!.h);
      // El carril queda dentro de la zona de la onda.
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


describe('copiloto en su banda reservada', () => {
  it.each([[320, 568], [390, 844], [844, 390], [1280, 800]])('no pisa controles ni onda en %s×%s', (w, h) => {
    for (const focus of [false, true]) {
      const layout = computeMonitorLayout(w, h, 24, focus, true);
      const feedback = layout.feedback!;
      expect(feedback).toBeDefined();
      expect(feedback.y + feedback.h).toBeLessThanOrEqual(layout.plot.y);
      expect(feedback.x + feedback.w).toBeLessThanOrEqual(w);
      // En escritorio las métricas viven en otra columna. El contrato es
      // no intersección en 2D, no necesariamente apilamiento vertical.
      const metrics = layout.metrics;
      const overlapX = feedback.x < metrics.x + metrics.w && metrics.x < feedback.x + feedback.w;
      const overlapY = feedback.y < metrics.y + metrics.h && metrics.y < feedback.y + feedback.h;
      expect(overlapX && overlapY).toBe(false);
      expect(layout.plot.y + layout.plot.h).toBeLessThanOrEqual(monitorActionsTop(h, 24));
    }
  });
});
