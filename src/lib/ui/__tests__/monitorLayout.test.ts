import { describe, expect, it } from 'vitest';
import { computeMonitorLayout, monitorActionsTop, splitMorphologyPlot } from '../monitorLayout';
import { computeFloorPreviewGeometry, makeProjector } from '../ppg3dProjection';
import type { PpgRenderState } from '../ppgCanvasRenderer';

describe('monitor inmersivo', () => {
  it.each([
    [320, 568, 0, 0], [360, 640, 24, 24], [390, 844, 47, 34],
    [768, 360, 0, 0], [844, 390, 0, 0], [1440, 900, 0, 0], [2560, 1440, 0, 0],
  ])('conserva la óptica, las lecturas y los mandos a %d × %d', (w, h, top, bottom) => {
    const layout = computeMonitorLayout(w, h, { top, right: 0, bottom, left: 0 });
    const { captureWell: well, feedback, metrics, footer, plot } = layout;
    const actionsTop = monitorActionsTop(h, bottom);
    expect(well!.y).toBeGreaterThan(metrics.y + metrics.h);
    expect(well!.x + well!.w).toBeLessThan(feedback!.x);
    expect(feedback!.x + feedback!.w).toBeLessThanOrEqual(w);
    expect(footer.y + footer.h).toBe(actionsTop);
    expect(plot.h / (h - top - bottom)).toBeGreaterThanOrEqual(.72);
    const projectedCrestTop = makeProjector({ layout } as PpgRenderState).project(.5, .014, 1);
    expect(projectedCrestTop.y).toBeGreaterThan(well!.y + well!.h);
  });

  it('usa al menos tres cuartos del área en retrato y escritorio sin recortes del sistema', () => {
    for (const [w, h] of [[320, 568], [390, 844], [844, 390], [1440, 900]]) {
      const { plot } = computeMonitorLayout(w, h);
      expect(plot.w * plot.h / (w * h)).toBeGreaterThanOrEqual(.74);
    }
  });

  it('mantiene el visor completo y centrado al cambiar la apertura', () => {
    const layout = computeMonitorLayout(320, 568);
    const well = layout.captureWell!;
    const frame = { layout } as PpgRenderState;
    const closed = computeFloorPreviewGeometry(frame, .55);
    const open = computeFloorPreviewGeometry(frame, 1);
    expect(closed.farY).toBeCloseTo(open.farY);
    expect(open.nearY).toBeLessThan(well.y + well.h);
    expect(open.quad.nearLeft.x).toBeGreaterThan(well.x);
    expect(open.quad.nearRight.x).toBeLessThan(well.x + well.w);
    expect((open.quad.nearLeft.x + open.quad.nearRight.x) / 2).toBeCloseTo(well.x + well.w / 2);
  });

  it('conserva todo el espacio para PPG hasta que se abre el canal de análisis', () => {
    const layout = computeMonitorLayout(390, 844);
    const normal = splitMorphologyPlot(layout, false);
    const analysis = splitMorphologyPlot(layout, true);
    expect(normal.morphology.h).toBe(0);
    expect(normal.main.y + normal.main.h).toBe(layout.contentBottom);
    expect(analysis.morphology.h).toBeGreaterThan(0);
    expect(analysis.main.y + analysis.main.h).toBeLessThan(analysis.morphology.y);
    expect(analysis.morphology.y + analysis.morphology.h).toBe(layout.contentBottom);
    expect(splitMorphologyPlot(computeMonitorLayout(640, 300), true).morphology.h).toBe(0);
  });
});
