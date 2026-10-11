import { describe, it, expect } from 'vitest';
import { scoreFaceGeometry, estimateHeadPose, faceRoisFromDetection } from '../faceGeometry';
import type { NormalizedPoint } from '../visionTypes';

function createDummyKeypoints(yawOffset = 0): NormalizedPoint[] {
  return [
    { x: 0.40 - yawOffset, y: 0.40, z: 0 }, // Right eye
    { x: 0.60 - yawOffset, y: 0.40, z: 0 }, // Left eye
    { x: 0.50 + yawOffset, y: 0.50, z: 0 }, // Nose
    { x: 0.50, y: 0.60, z: 0 },             // Mouth
    { x: 0.30, y: 0.45, z: 0 },             // Right ear
    { x: 0.70, y: 0.45, z: 0 },             // Left ear
  ];
}

describe('faceGeometry — evaluador anatómico y pose facial', () => {
  it('estima la pose con un rostro centrado y simétrico', () => {
    const kp = createDummyKeypoints(0);
    const pose = estimateHeadPose(kp);

    expect(pose.confidence).toBeGreaterThan(0.5);
    expect(Math.abs(pose.yaw)).toBeLessThan(10);
    expect(Math.abs(pose.roll)).toBeLessThan(10);
  });

  it('detecta giros de yaw en la pose de cabeza', () => {
    const kpFrontal = createDummyKeypoints(0);
    const kpTurned = createDummyKeypoints(0.08);

    const poseFrontal = estimateHeadPose(kpFrontal);
    const poseTurned = estimateHeadPose(kpTurned);

    expect(Math.abs(poseTurned.yaw)).toBeGreaterThan(Math.abs(poseFrontal.yaw));
  });

  it('retorna ROIs anatómicas separadas para frente y pómulos', () => {
    const box = { x: 0.3, y: 0.2, w: 0.4, h: 0.5 };
    const kp = createDummyKeypoints(0);
    const rois = faceRoisFromDetection(box, kp);

    expect(rois.length).toBe(2);
    expect(rois[0].kind).toBe('face-forehead');
    expect(rois[1].kind).toBe('face-cheeks');
  });

  it('calcula puntaje de geometría de rostro respetando frontallidad y llenado', () => {
    const box = { x: 0.3, y: 0.2, w: 0.4, h: 0.5 };
    const kp = createDummyKeypoints(0);
    const score = scoreFaceGeometry(box, kp);

    expect(score.overall).toBeGreaterThan(0.3);
    expect(score.frontality).toBeGreaterThan(0.5);
  });
});
