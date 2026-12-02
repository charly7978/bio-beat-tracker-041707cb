import { expect, it } from 'vitest';
import { CircularBuffer } from '../../../utils/CircularBuffer';
import { drawSignal, type PpgRenderState } from '../ppgCanvasRenderer';

const plot = { x: 12, y: 132, w: 366, h: 542, centerY: 403 };
const midpoint = plot.x + plot.w / 2;

function drawWaveform(threeD: boolean, breakBefore: boolean) {
  const buffer = new CircularBuffer(4);
  buffer.push({ time: 740, value: 30, isArrhythmia: false });
  buffer.push({ time: 780, value: 70, isArrhythmia: false });
  buffer.push({ time: 820, value: 40, isArrhythmia: false, breakBefore });
  buffer.push({ time: 860, value: 65, isArrhythmia: false });

  return renderWaveform(buffer, threeD).segments;
}

function renderWaveform(buffer: CircularBuffer, threeD: boolean, showAnnotations = false) {
  const state = {
    buffer,
    layout: { plot },
    props: { isPeak: false, isFingerDetected: true },
    now: 1000,
    windowMs: 400,
    amplitudeStats: { min: 0, max: 100, range: 100 },
    traceRevealed: true,
    signalStrength: 1,
    showAnnotations,
    sweepPulse: 0,
    wellPresence: 0.4,
    threeD: { enabled: threeD },
  } as PpgRenderState;

  const segments: [number, number][] = [];
  const labels: string[] = [];
  let position: number | undefined;
  const connect = (x: number) => {
    if (position !== undefined) segments.push([position, x]);
    position = x;
  };
  const context = {
    beginPath: () => { position = undefined; },
    moveTo: (x: number) => { position = x; },
    lineTo: connect,
    bezierCurveTo: (_x1: number, _y1: number, _x2: number, _y2: number, x: number) => connect(x),
    rect: () => {},
    translate: () => {},
    clip: () => {},
    save: () => {},
    restore: () => {},
    closePath: () => {},
    fill: () => {},
    fillRect: () => {},
    stroke: () => {},
    arc: () => {},
    fillText: (label: string) => { labels.push(label); },
    createLinearGradient: () => ({ addColorStop: () => {} }),
  };
  drawSignal(context as unknown as CanvasRenderingContext2D, state);
  return { segments, labels };
}

it.each([
  { mode: '2D', threeD: false },
  { mode: '3D', threeD: true },
])('preserva el hueco de captura en la onda $mode', ({ threeD }) => {
  const crossesGap = ([from, to]: [number, number]) =>
    Math.min(from, to) < midpoint && Math.max(from, to) > midpoint;

  expect(drawWaveform(threeD, false).some(crossesGap)).toBe(true);

  const segments = drawWaveform(threeD, true);
  expect(segments.some(crossesGap)).toBe(false);
  expect(segments.some(([from, to]) => from < to && to < midpoint)).toBe(true);
  expect(segments.some(([from, to]) => midpoint < from && from < to)).toBe(true);
});

it('conserva el enlace medido cuando cambia el color de arritmia en 2D', () => {
  const buffer = new CircularBuffer(4);
  buffer.push({ time: 740, value: 30, isArrhythmia: false });
  buffer.push({ time: 780, value: 70, isArrhythmia: false });
  buffer.push({ time: 820, value: 40, isArrhythmia: true });
  buffer.push({ time: 860, value: 65, isArrhythmia: true });
  const crossesBoundary = ([from, to]: [number, number]) =>
    Math.min(from, to) < midpoint && Math.max(from, to) > midpoint;
  expect(renderWaveform(buffer, false).segments.some(crossesBoundary)).toBe(true);
});

it('sólo marca un pico 2D si las cinco observaciones pertenecen al mismo tramo', () => {
  const labelsAt = (breakIndex: number) => {
    const buffer = new CircularBuffer(5);
    for (const [index, value] of [20, 35, 90, 40, 25].entries()) {
      buffer.push({ time: 700 + index * 40, value, isArrhythmia: false, breakBefore: index === breakIndex });
    }
    return renderWaveform(buffer, false, true).labels;
  };

  expect(labelsAt(-1)).toContain('SYS');
  expect(labelsAt(0)).toContain('SYS');
  for (const breakIndex of [1, 2, 3, 4]) {
    expect(labelsAt(breakIndex)).not.toContain('SYS');
  }
});
