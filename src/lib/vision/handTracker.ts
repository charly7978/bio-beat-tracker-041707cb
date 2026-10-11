import type { HandVisionFrame, NormalizedPoint } from './visionTypes';
import { getHandLandmarker } from './visionLoader';

const LANDMARK_COUNT = 21;
const SMOOTHING_ALPHA = 0.35;

let lastInferenceMs = 0;
const lastLandmarks = new Float32Array(LANDMARK_COUNT * 3);
let hasLastFrame = false;

export function resetHandTracker(): void {
  lastInferenceMs = 0;
  hasLastFrame = false;
  lastLandmarks.fill(0);
}

export function pumpHandVideo(
  video: HTMLVideoElement,
  nowMs: number,
  throttleMs = 100
): HandVisionFrame | null {
  if (nowMs - lastInferenceMs < throttleMs) return null;
  lastInferenceMs = nowMs;

  const landmarker = getHandLandmarker() as {
    detectForVideo: (video: HTMLVideoElement, timestampMs: number) => {
      landmarks: NormalizedPoint[][];
      worldLandmarks: NormalizedPoint[][];
      handedness: Array<{ categoryName: string; score: number }>;
    };
  } | null;

  if (!landmarker) return null;

  try {
    const result = landmarker.detectForVideo(video, nowMs);
    const landmarks = result.landmarks[0];
    if (!landmarks || landmarks.length === 0) {
      hasLastFrame = false;
      return {
        present: false,
        handedness: 'Unknown',
        handednessScore: 0,
        landmarks: [],
        worldScale: 0,
        detectionConfidence: 0,
        trackingConfidence: 0,
        predicted: false,
        timestampMs: nowMs,
      };
    }

    const smoothed = smoothLandmarks(landmarks);
    const handedness = result.handedness[0];
    const worldLm = result.worldLandmarks[0];
    const worldScale = worldLm && worldLm.length >= 2
      ? Math.abs(worldLm[9].x - worldLm[0].x)
      : 0;

    return {
      present: true,
      handedness: (handedness?.categoryName as 'Left' | 'Right') ?? 'Unknown',
      handednessScore: handedness?.score ?? 0,
      landmarks: smoothed,
      worldScale,
      detectionConfidence: handedness?.score ?? 0,
      trackingConfidence: handedness?.score ?? 0,
      predicted: false,
      timestampMs: nowMs,
    };
  } catch {
    hasLastFrame = false;
    return null;
  }
}

function smoothLandmarks(lm: NormalizedPoint[]): NormalizedPoint[] {
  if (!hasLastFrame) {
    for (let i = 0; i < lm.length && i < LANDMARK_COUNT; i++) {
      lastLandmarks[i * 3] = lm[i].x;
      lastLandmarks[i * 3 + 1] = lm[i].y;
      lastLandmarks[i * 3 + 2] = lm[i].z;
    }
    hasLastFrame = true;
    return lm;
  }

  const result: NormalizedPoint[] = [];
  for (let i = 0; i < lm.length && i < LANDMARK_COUNT; i++) {
    const idx = i * 3;
    lastLandmarks[idx] = lastLandmarks[idx] + SMOOTHING_ALPHA * (lm[i].x - lastLandmarks[idx]);
    lastLandmarks[idx + 1] = lastLandmarks[idx + 1] + SMOOTHING_ALPHA * (lm[i].y - lastLandmarks[idx + 1]);
    lastLandmarks[idx + 2] = lastLandmarks[idx + 2] + SMOOTHING_ALPHA * (lm[i].z - lastLandmarks[idx + 2]);
    result.push({
      x: lastLandmarks[idx],
      y: lastLandmarks[idx + 1],
      z: lastLandmarks[idx + 2],
    });
  }
  return result;
}
