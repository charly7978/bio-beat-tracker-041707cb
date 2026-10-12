import { describe, expect, it } from 'vitest';
import {
  PLACEMENT_FIELD_SIZE,
  computePlacementGeometry,
  fieldAtFramePoint,
  lensBoxPx,
  updateFieldEMA,
  type RoiRectPx,
} from '../fingerPlacementGeometry';

const OPTS = {
  lensFraction: 0.82,
  samplesPerSide: 16,
  fieldCoverThreshold: 0.33,
  ringFraction: 0.12,
  stabilityDeltaRef: 0.25,
};

function fullField(v: number): Float32Array {
  return new Float32Array(PLACEMENT_FIELD_SIZE).fill(v);
}

describe('fingerPlacementGeometry (caja fija, honesta)', () => {
  it('pad centrada completa → coverage≈1, offset≈0, leak≈0', () => {
    const W = 200;
    const H = 200;
    const box = lensBoxPx(W, H, 0.82);
    // ROI = caja del lente (dedo perfectamente asentado).
    const roi: RoiRectPx = { startX: box.startX, startY: box.startY, endX: box.endX, endY: box.endY };
    const g = computePlacementGeometry(fullField(0.9), roi, W, H, null, OPTS);
    expect(g.lensCoverage).toBeGreaterThan(0.95);
    expect(Math.abs(g.tipOffset.x)).toBeLessThan(0.08);
    expect(Math.abs(g.tipOffset.y)).toBeLessThan(0.08);
    expect(g.borderLeak).toBeLessThan(0.05);
  });

  it('dedo descentrado 50% → offset direccional y coverage parcial', () => {
    const W = 200;
    const H = 200;
    const box = lensBoxPx(W, H, 0.82);
    const side = box.endX - box.startX;
    // ROI desplazada media caja a la derecha (dedo en el borde derecho).
    const roi: RoiRectPx = {
      startX: box.startX + side * 0.5,
      startY: box.startY,
      endX: box.endX + side * 0.5,
      endY: box.endY,
    };
    const g = computePlacementGeometry(fullField(0.9), roi, W, H, null, OPTS);
    expect(g.lensCoverage).toBeLessThan(0.75);
    expect(g.tipOffset.x).toBeGreaterThan(0.15);
  });

  it('dedo en el borde → leak alto y coverage bajo', () => {
    const W = 200;
    const H = 200;
    const box = lensBoxPx(W, H, 0.82);
    const side = box.endX - box.startX;
    const roi: RoiRectPx = {
      startX: box.endX - side * 0.25,
      startY: box.startY,
      endX: box.endX + side * 0.75,
      endY: box.endY,
    };
    const g = computePlacementGeometry(fullField(0.9), roi, W, H, null, OPTS);
    expect(g.lensCoverage).toBeLessThan(0.5);
    expect(g.borderLeak).toBeGreaterThan(0.3);
  });

  it('vacío → ceros honestos', () => {
    const W = 200;
    const H = 200;
    const box = lensBoxPx(W, H, 0.82);
    const roi: RoiRectPx = { startX: box.startX, startY: box.startY, endX: box.endX, endY: box.endY };
    const g = computePlacementGeometry(fullField(0), roi, W, H, null, OPTS);
    expect(g.lensCoverage).toBe(0);
    expect(g.borderLeak).toBe(1);
  });

  it('ROI clampado en borde de frame no rompe (fuera del ROI = 0)', () => {
    const f = fullField(0.9);
    const roi: RoiRectPx = { startX: 0, startY: 0, endX: 40, endY: 40 };
    // Punto lejano fuera del ROI → 0, dentro → >0.
    expect(fieldAtFramePoint(f, 5000, 5000, roi)).toBe(0);
    expect(fieldAtFramePoint(f, 20, 20, roi)).toBeGreaterThan(0.5);
  });

  it('stability: campo quieto ≈1, campo recolocado baja', () => {
    const W = 200;
    const H = 200;
    const box = lensBoxPx(W, H, 0.82);
    const roi: RoiRectPx = { startX: box.startX, startY: box.startY, endX: box.endX, endY: box.endY };
    const a = fullField(0.8);
    const b = fullField(0.81);
    const c = fullField(0.1);
    const gStable = computePlacementGeometry(b, roi, W, H, a, OPTS);
    const gMoved = computePlacementGeometry(c, roi, W, H, a, OPTS);
    expect(gStable.stability).toBeGreaterThan(0.9);
    expect(gMoved.stability).toBeLessThan(0.5);
  });

  it('updateFieldEMA suaviza sin allocs extra', () => {
    const prev = fullField(0.2);
    const curr = fullField(1.0);
    const out = new Float32Array(PLACEMENT_FIELD_SIZE);
    updateFieldEMA(prev, curr, 0.25, out);
    expect(out[0]).toBeCloseTo(0.4, 5);
    const out2 = new Float32Array(PLACEMENT_FIELD_SIZE);
    updateFieldEMA(null, curr, 0.25, out2);
    expect(out2[0]).toBe(1);
  });
});
