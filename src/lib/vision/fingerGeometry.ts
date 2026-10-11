import type { FingerGeometryScore, NormalizedPoint, VisionRoiSeed } from './visionTypes';

export function scoreFingerGeometry(lm: readonly NormalizedPoint[]): FingerGeometryScore {
  if (lm.length < 21) {
    return { coverage: 0, centering: 0, spread: 0, stability: 0, pulpFacing: 0, overall: 0 };
  }

  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (let i = 0; i < 21; i++) {
    const p = lm[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const bboxW = maxX - minX;
  const bboxH = maxY - minY;
  const coverage = Math.min(1, (bboxW * bboxH) / 0.25);

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const dx = centerX - 0.5;
  const dy = centerY - 0.5;
  const centering = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) * 2);

  const wrist = lm[0];
  const middleTip = lm[12];
  const spread = Math.min(1, Math.sqrt(
    (middleTip.x - wrist.x) ** 2 + (middleTip.y - wrist.y) ** 2
  ) * 2.5);

  const indexTip = lm[8];
  const pinkyTip = lm[20];
  const pulpFacing = (indexTip.z + pinkyTip.z) / 2 < 0 ? 0.7 : 0.4;

  // Sin historia temporal en esta función pura no se puede medir estabilidad
  // real: se devuelve prior neutro 0.5 (no 0.8 optimista). La estabilidad viva
  // la aporta el filtro 1€ + IoU del tracker, no este score.
  const stability = 0.5;

  const overall = (
    coverage * 0.25 +
    centering * 0.30 +
    spread * 0.15 +
    stability * 0.15 +
    pulpFacing * 0.15
  );

  return { coverage, centering, spread, stability, pulpFacing, overall };
}

export function fingerRoiFromLandmarks(
  lm: readonly NormalizedPoint[],
  timestampMs = 0
): VisionRoiSeed | null {
  if (lm.length < 21) return null;

  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (let i = 0; i < 21; i++) {
    const p = lm[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const padX = (maxX - minX) * 0.15;
  const padY = (maxY - minY) * 0.15;

  return {
    kind: 'finger',
    nx: Math.max(0, minX - padX),
    ny: Math.max(0, minY - padY),
    nw: Math.min(1, maxX - minX + padX * 2),
    nh: Math.min(1, maxY - minY + padY * 2),
    confidence: 0.8,
    timestampMs,
  };
}
