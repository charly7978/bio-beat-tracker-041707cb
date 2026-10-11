import type { FaceVisionFrame, NormalizedPoint } from './visionTypes';
import { getFaceDetector } from './visionLoader';

const KEYPOINT_COUNT = 6;
const SMOOTHING_ALPHA = 0.30;

let lastInferenceMs = 0;
let lastBox = { x: 0, y: 0, w: 0, h: 0 };
let lastKeypoints: NormalizedPoint[] = [];
let hasLastFrame = false;

export function resetFaceTracker(): void {
  lastInferenceMs = 0;
  hasLastFrame = false;
  lastBox = { x: 0, y: 0, w: 0, h: 0 };
  lastKeypoints = [];
}

export function pumpFaceVideo(
  video: HTMLVideoElement,
  nowMs: number,
  throttleMs = 150
): FaceVisionFrame | null {
  if (nowMs - lastInferenceMs < throttleMs) return null;
  lastInferenceMs = nowMs;

  const detector = getFaceDetector() as {
    detectForVideo: (video: HTMLVideoElement, timestampMs: number) => {
      detections: Array<{
        boundingBox: { originX: number; originY: number; width: number; height: number };
        categories: Array<{ score: number }>;
        keypoints: NormalizedPoint[];
      }>;
    };
  } | null;

  if (!detector) return null;

  try {
    const result = detector.detectForVideo(video, nowMs);
    const detection = result.detections[0];
    if (!detection) {
      hasLastFrame = false;
      return {
        present: false,
        score: 0,
        box: { x: 0, y: 0, w: 0, h: 0 },
        keypoints: [],
        timestampMs: nowMs,
      };
    }

    const bb = detection.boundingBox;
    const rawBox = {
      x: bb.originX / video.videoWidth,
      y: bb.originY / video.videoHeight,
      w: bb.width / video.videoWidth,
      h: bb.height / video.videoHeight,
    };

    const smoothedBox = hasLastFrame ? {
      x: lastBox.x + SMOOTHING_ALPHA * (rawBox.x - lastBox.x),
      y: lastBox.y + SMOOTHING_ALPHA * (rawBox.y - lastBox.y),
      w: lastBox.w + SMOOTHING_ALPHA * (rawBox.w - lastBox.w),
      h: lastBox.h + SMOOTHING_ALPHA * (rawBox.h - lastBox.h),
    } : rawBox;

    lastBox = smoothedBox;
    const score = detection.categories[0]?.score ?? 0;

    const rawKp = detection.keypoints.slice(0, KEYPOINT_COUNT);
    const smoothedKp = hasLastFrame && lastKeypoints.length === rawKp.length
      ? rawKp.map((kp, i) => ({
          x: lastKeypoints[i].x + SMOOTHING_ALPHA * (kp.x - lastKeypoints[i].x),
          y: lastKeypoints[i].y + SMOOTHING_ALPHA * (kp.y - lastKeypoints[i].y),
          z: lastKeypoints[i].z + SMOOTHING_ALPHA * (kp.z - lastKeypoints[i].z),
        }))
      : rawKp;

    lastKeypoints = smoothedKp;
    hasLastFrame = true;

    return {
      present: true,
      score,
      box: smoothedBox,
      keypoints: smoothedKp,
      timestampMs: nowMs,
    };
  } catch {
    hasLastFrame = false;
    return null;
  }
}

export function faceRoisFromDetection(box: { x: number; y: number; w: number; h: number }): Array<{
  kind: 'face-forehead' | 'face-cheeks';
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}> {
  const foreheadH = box.h * 0.35;
  const foreheadY = box.y;
  const cheeksY = box.y + box.h * 0.45;
  const cheeksH = box.h * 0.35;

  return [
    { kind: 'face-forehead', nx: box.x, ny: foreheadY, nw: box.w, nh: foreheadH },
    { kind: 'face-cheeks', nx: box.x, ny: cheeksY, nw: box.w, nh: cheeksH },
  ];
}
