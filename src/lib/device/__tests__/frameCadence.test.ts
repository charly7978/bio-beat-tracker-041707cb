import { describe, expect, it } from 'vitest';
import { FrameCadence } from '../frameCadence';

const make = () => new FrameCadence({ minIntervalMs: 1000 / 120, maxIntervalMs: 200, segmentGapMs: 250 });
function feed(cadence: FrameCadence, start: number, intervals: number[]): number {
  let t = start;
  cadence.observe(t);
  for (const dt of intervals) { t += dt; cadence.observe(t); }
  return t;
}

describe('FrameCadence: cadencia real desde timestamps de muestra', () => {
  it('estima la fs desde la mediana de los intervalos reales', () => {
    const cadence = make();
    feed(cadence, 1000, Array(60).fill(1000 / 24));
    expect(cadence.sampleRateHz).toBeCloseTo(24, 1);
    expect(cadence.fps).toBeCloseTo(24, 1);
    expect(cadence.jitterMs).toBeLessThan(0.01);
    expect(cadence.dropRatio).toBe(0);
  });

  it('cuenta los cuadros perdidos sin contaminar la fs de la señal', () => {
    const cadence = make();
    const step = 1000 / 30;
    // 1 de cada 10 cuadros no llega: el hueco dura dos intervalos.
    const intervals = Array.from({ length: 200 }, (_, i) => (i % 10 === 9 ? 2 * step : step));
    feed(cadence, 500, intervals);
    expect(cadence.sampleRateHz).toBeCloseTo(30, 0);
    expect(cadence.fps).toBeLessThan(28.5);
    expect(cadence.missedFrames).toBeGreaterThanOrEqual(18);
    expect(cadence.dropRatio).toBeGreaterThan(0.07);
    expect(cadence.dropRatio).toBeLessThan(0.12);
  });

  it('mide el jitter como p95 − p50 de los intervalos', () => {
    const cadence = make();
    const intervals = Array.from({ length: 64 }, (_, i) => (i % 8 === 0 ? 45 : 33));
    feed(cadence, 100, intervals);
    expect(cadence.jitterMs).toBeCloseTo(12, 0);
  });

  it('una pausa mayor que el corte de segmento no cuenta como cuadros perdidos', () => {
    const cadence = make();
    const t = feed(cadence, 1000, Array(40).fill(33.3));
    cadence.observe(t + 900);
    feed(cadence, t + 933.3, Array(20).fill(33.3));
    expect(cadence.missedFrames).toBe(0);
    expect(cadence.segments).toBeGreaterThanOrEqual(1);
    expect(cadence.sampleRateHz).toBeCloseTo(30, 0);
  });

  it('ignora timestamps repetidos, invertidos o no finitos', () => {
    const cadence = make();
    cadence.observe(1000); cadence.observe(1000); cadence.observe(990);
    cadence.observe(Number.NaN); cadence.observe(-5);
    expect(cadence.observedFrames).toBe(1);
    expect(cadence.intervalCount).toBe(0);
  });

  it('reset borra la cadencia y breakSegment la conserva', () => {
    const cadence = make();
    const t = feed(cadence, 1000, Array(30).fill(40));
    cadence.breakSegment();
    cadence.observe(t + 5000);
    expect(cadence.sampleRateHz).toBeCloseTo(25, 1);
    cadence.reset();
    expect(cadence.sampleRateHz).toBe(0);
    expect(cadence.dropRatio).toBe(0);
  });
});
