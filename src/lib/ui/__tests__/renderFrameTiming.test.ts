import { describe, expect, it } from 'vitest';
import { advanceRenderDeadline } from '../renderFrameTiming';

describe('cadencia del monitor visual', () => {
  it('mantiene 30 fps pese a pequeñas variaciones del vsync', () => {
    const period = 1000 / 30;
    const refresh = [16.4, 16.4, 17.2];
    let now = 0;
    let deadline = 0;
    let oldLast = 0;
    const frames: number[] = [];
    let oldFrames = 0;
    for (let i = 0; now < 10_000; i++) {
      now += refresh[i % refresh.length];
      if (now - oldLast >= period - 0.25) {
        oldLast = now;
        oldFrames++;
      }
      const next = advanceRenderDeadline(now, deadline, period);
      if (next !== deadline) frames.push(now);
      deadline = next;
    }
    expect(oldFrames).toBe(200);
    expect(frames.length).toBeGreaterThanOrEqual(299);
    const gaps = frames.slice(1).map((time, i) => time - frames[i]);
    expect(Math.max(...gaps)).toBeLessThan(35);
  });

  it('no genera una ráfaga de frames después de una pausa', () => {
    const period = 1000 / 30;
    const resumed = advanceRenderDeadline(5000, 100, period);
    expect(resumed).toBeGreaterThan(5000);
    expect(advanceRenderDeadline(5001, resumed, period)).toBe(resumed);
  });
});
