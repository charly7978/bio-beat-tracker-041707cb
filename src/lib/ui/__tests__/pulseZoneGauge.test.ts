import { describe, expect, it } from 'vitest';
import { drawPulseZoneGauge, type PpgRenderState } from '../ppgCanvasRenderer';

const plot = { x: 12, y: 132, w: 366, h: 542, centerY: 403 };

function gaugeState(bpm: number, sweepPulse = 0.5) {
  return {
    layout: { plot },
    props: { rrIntervals: [], isMonitoring: true },
    now: 1000,
    windowMs: 2200,
    amplitudeStats: { min: -50, max: 50, range: 100 },
    traceRevealed: true,
    signalStrength: 1,
    displayBpm: bpm,
    sweepPulse,
    reducedMotion: false,
  } as unknown as PpgRenderState;
}

interface ArcCall { radius: number; start: number; end: number }
interface StrokeCall { lineWidth: number; color: string | undefined }

function renderGauge(state: PpgRenderState) {
  const arcs: ArcCall[] = [];
  const strokes: StrokeCall[] = [];
  const texts: string[] = [];
  let currentWidth = 1;
  let currentStroke: string | undefined;
  let arc: { cx: number; cy: number; radius: number } | null = null;
  const context = {
    save: () => { }, restore: () => { },
    beginPath: () => { }, closePath: () => { }, fill: () => { },
    moveTo: () => { }, lineTo: () => { },
    arc: (cx: number, _cy: number, radius: number, start: number, end: number) => {
      arc = { cx, cy: _cy, radius };
      if (Math.abs(end - start) < Math.PI * 2) {
        arcs.push({ radius, start, end });
      }
    },
    stroke: () => { strokes.push({ lineWidth: currentWidth, color: currentStroke }); if (arc) { arc = null; } },
    fillText: (text: string) => { texts.push(text); },
    set lineWidth(value: number) { currentWidth = value; },
    get lineWidth() { return currentWidth; },
    set strokeStyle(value: string) { currentStroke = value; },
    get strokeStyle() { return currentStroke as string; },
  };
  drawPulseZoneGauge(context as unknown as CanvasRenderingContext2D, state);
  return { arcs, strokes, texts };
}

describe('arco de zona de pulso', () => {
  it('pinta tres zonas fisiológicas con la lectura activa', () => {
    const { arcs, strokes, texts } = renderGauge(gaugeState(72));
    const zoneArcs = arcs.filter(a => Math.abs(a.end - a.start) > 0.1);
    expect(zoneArcs.length).toBe(3);
    expect(texts).toContain('72');
    expect(texts).toContain('LPM');
    expect(strokes.length).toBeGreaterThanOrEqual(3);
  });

  it('se omite sin lectura revelada o BPM en cero', () => {
    const hidden = { ...gaugeState(72), traceRevealed: false } as unknown as PpgRenderState;
    expect(renderGauge(hidden).arcs).toHaveLength(0);
    expect(renderGauge(gaugeState(0)).arcs).toHaveLength(0);
  });

  it('se omite en inspección congelada y en parcelas pequeñas', () => {
    const inspection = { ...gaugeState(72), inspection: { traceRevealed: true } } as unknown as PpgRenderState;
    expect(renderGauge(inspection).arcs).toHaveLength(0);
    const small = {
      ...gaugeState(72),
      layout: { plot: { ...plot, w: 180, h: 100, centerY: 182 } },
    } as unknown as PpgRenderState;
    expect(renderGauge(small).arcs).toHaveLength(0);
  });
});
