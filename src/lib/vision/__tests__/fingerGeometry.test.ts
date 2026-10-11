import { describe, it, expect } from 'vitest';
import { scoreFingerGeometry, fingerRoiFromLandmarks } from '../fingerGeometry';
import type { NormalizedPoint } from '../visionTypes';

function createDummyLandmarks(centerX = 0.5, centerY = 0.5): NormalizedPoint[] {
  const pts: NormalizedPoint[] = [];
  for (let i = 0; i < 21; i++) {
    pts.push({
      x: centerX + (i % 5) * 0.02 - 0.05,
      y: centerY + Math.floor(i / 5) * 0.02 - 0.05,
      z: -0.05,
    });
  }
  return pts;
}

describe('fingerGeometry — evaluador de colocación de dedo', () => {
  it('retorna puntuaciones en cero para landmarks vacíos o insuficientes', () => {
    const res = scoreFingerGeometry([]);
    expect(res.overall).toBe(0);
    expect(res.centering).toBe(0);
  });

  it('calcula centrado óptimo para una mano bien posicionada', () => {
    const lm = createDummyLandmarks(0.5, 0.5);
    const score = scoreFingerGeometry(lm);
    expect(score.centering).toBeGreaterThan(0.5);
    expect(score.overall).toBeGreaterThan(0.3);
  });

  it('penaliza el centrado cuando la mano está desplazada a un borde', () => {
    const lmCenter = createDummyLandmarks(0.5, 0.5);
    const lmOff = createDummyLandmarks(0.9, 0.9);

    const scoreCenter = scoreFingerGeometry(lmCenter);
    const scoreOff = scoreFingerGeometry(lmOff);

    expect(scoreCenter.centering).toBeGreaterThan(scoreOff.centering);
  });

  it('genera una ROI válida alrededor de la yema', () => {
    const lm = createDummyLandmarks(0.5, 0.5);
    const roi = fingerRoiFromLandmarks(lm);

    expect(roi.kind).toBe('finger');
    expect(roi.nx).toBeGreaterThanOrEqual(0);
    expect(roi.ny).toBeGreaterThanOrEqual(0);
    expect(roi.nw).toBeGreaterThan(0);
    expect(roi.nh).toBeGreaterThan(0);
  });
});
