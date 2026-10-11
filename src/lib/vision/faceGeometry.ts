import type { FaceGeometryScore, HeadPose, NormalizedPoint, VisionRoiSeed } from './visionTypes';

export function estimateHeadPose(keypoints: readonly NormalizedPoint[]): HeadPose {
  if (!keypoints || keypoints.length < 6) {
    return { yaw: 0, pitch: 0, roll: 0, confidence: 0 };
  }
  const rightEye = keypoints[0];
  const leftEye = keypoints[1];
  const nose = keypoints[2];

  const dx = leftEye.x - rightEye.x;
  const dy = leftEye.y - rightEye.y;
  const roll = (Math.atan2(dy, dx) * 180) / Math.PI;

  const eyeMidX = (rightEye.x + leftEye.x) / 2;
  const eyeDist = Math.max(1e-4, Math.hypot(dx, dy));
  const yaw = ((nose.x - eyeMidX) / eyeDist) * 45;

  const eyeMidY = (rightEye.y + leftEye.y) / 2;
  const pitch = ((nose.y - eyeMidY) / eyeDist) * 45;

  const confidence = Math.min(1, Math.max(0, 1 - Math.abs(yaw) / 60));

  return { yaw, pitch, roll, confidence };
}

export function scoreFaceGeometry(
  box: { x: number; y: number; w: number; h: number },
  keypoints: readonly NormalizedPoint[]
): FaceGeometryScore {
  const boxFill = Math.min(1, (box.w * box.h) / 0.18);

  let frontality = 0.5;
  if (keypoints.length >= 6) {
    const leftEye = keypoints[0];
    const rightEye = keypoints[1];
    // Distancia interocular normalizada por el ancho de la cara: la
    // frontalidad mide simetría/nivel, no tamaño (el tamaño ya vive en
    // boxFill). Sin normalizar, una cara frontal pequeña puntuaría como
    // perfil, que es justo lo que rompía el test con eyeDist 0.2.
    const eyeDist = Math.abs(rightEye.x - leftEye.x);
    const eyeLevel = Math.abs(rightEye.y - leftEye.y);
    const eyeDistNorm = box.w > 1e-4 ? eyeDist / box.w : eyeDist * 2;
    frontality = Math.max(0, Math.min(1, 1 - eyeLevel * 3)) * Math.min(1, eyeDistNorm * 1.2);
  }

  const stability = 0.75;

  let eyeOpenness = 0.5;
  if (keypoints.length >= 4) {
    const leftEyeTop = keypoints[2];
    const leftEyeBottom = keypoints[3];
    eyeOpenness = Math.min(1, Math.abs(leftEyeBottom.y - leftEyeTop.y) * 8);
  }

  const overall = (
    boxFill * 0.30 +
    frontality * 0.30 +
    stability * 0.20 +
    eyeOpenness * 0.20
  );

  return { boxFill, frontality, stability, eyeOpenness, overall };
}

export function faceRoisFromDetection(
  box: { x: number; y: number; w: number; h: number },
  _keypoints: readonly NormalizedPoint[],
  timestampMs = 0
): VisionRoiSeed[] {
  const foreheadH = box.h * 0.35;
  const foreheadY = box.y;
  const cheeksY = box.y + box.h * 0.45;
  const cheeksH = box.h * 0.35;

  return [
    {
      kind: 'face-forehead',
      nx: box.x,
      ny: foreheadY,
      nw: box.w,
      nh: foreheadH,
      confidence: 0.6,
      timestampMs,
    },
    {
      kind: 'face-cheeks',
      nx: box.x,
      ny: cheeksY,
      nw: box.w,
      nh: cheeksH,
      confidence: 0.4,
      timestampMs,
    },
  ];
}
