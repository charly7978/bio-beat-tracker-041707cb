/* eslint-disable @typescript-eslint/no-unused-vars */
import { describe, it, expect } from 'vitest';
import { GymFaceTracker } from '../gymFaceTracker';

/** Parche de piel uniforme con verde modulado (pulso común determinista). */
function skinFrame(width: number, height: number, g: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 15; y < 65; y++) {
    for (let x = 15; x < 65; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 180;
      rgba[idx + 1] = g;
      rgba[idx + 2] = 100;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('CIFA integrado en GymFaceTracker', () => {
  it('frames con pulso común: coherencia tibia, alta y pesos que suman 1', () => {
    const tracker = new GymFaceTracker();
    const width = 80;
    const height = 80;
    let res = tracker.processFrame({ data: skinFrame(width, height, 130), width, height }, 1000);
    for (let k = 1; k < 40; k++) {
      const g = 130 + Math.round(3 * Math.sin((2 * Math.PI * k) / 24));
      res = tracker.processFrame({ data: skinFrame(width, height, g), width, height }, 1000 + k * 33);
    }
    expect(res.faceDetected).toBe(true);
    expect(res.cifaWarm).toBe(true);
    expect(res.globalCoherence ?? 0).toBeGreaterThan(0.5);
    expect(res.nccPeak).toBeGreaterThan(0.9);
    const wSum = (res.subRoi ?? []).reduce((a, s) => a + s.weight, 0);
    expect(wSum).toBeCloseTo(1, 6);
    expect(Number.isFinite(res.rawGreen)).toBe(true);
  });

  it('frames idénticos: NCC 1, desplazamiento 0, caja congelada', () => {
    const tracker = new GymFaceTracker();
    const width = 80;
    const height = 80;
    const f = skinFrame(width, height, 130);
    tracker.processFrame({ data: f, width, height }, 1000);
    tracker.processFrame({ data: f, width, height }, 1033);
    const third = tracker.processFrame({ data: f, width, height }, 1066);
    const fourth = tracker.processFrame({ data: f, width, height }, 1100);
    expect(fourth.frozen).toBe(true);
    expect(fourth.nccPeak).toBeCloseTo(1, 4);
    expect(fourth.shiftPx).toBe(0);
    expect(fourth.motionScore).toBe(0);
  });

  it('desplazamiento brusco: NCC y movimiento lo registran (sin NaN)', () => {
    const tracker = new GymFaceTracker();
    const width = 80;
    const height = 80;
    const paint = (dx: number): Uint8ClampedArray => {
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let y = 15; y < 65; y++) {
        for (let x = 15; x < 65; x++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const idx = (y * width + xx) * 4;
          rgba[idx] = 180;
          rgba[idx + 1] = 130;
          rgba[idx + 2] = 100;
          rgba[idx + 3] = 255;
        }
      }
      return rgba;
    };
    tracker.processFrame({ data: paint(0), width, height }, 1000);
    tracker.processFrame({ data: paint(0), width, height }, 1033);
    tracker.processFrame({ data: paint(0), width, height }, 1066);
    const moved = tracker.processFrame({ data: paint(8), width, height }, 1100);
    expect(Number.isFinite(moved.motionScore)).toBe(true);
    expect(Number.isFinite(moved.nccPeak ?? NaN)).toBe(true);
    expect((moved.nccPeak ?? 1) < 1).toBe(true);
    expect(Number.isFinite(moved.shiftPx ?? NaN)).toBe(true);
  });

  it('sin rostro: coherencia 0 tibia-falsa y movimiento solo por NCC', () => {
    const tracker = new GymFaceTracker();
    const width = 64;
    const height = 64;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const res = tracker.processFrame({ data: rgba, width, height }, 1000);
    expect(res.faceDetected).toBe(false);
    expect(res.globalCoherence).toBe(0);
    expect(res.cifaWarm).toBe(false);
    expect(Number.isFinite(res.motionScore)).toBe(true);
  });
});
