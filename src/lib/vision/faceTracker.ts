import type { FaceVisionFrame, NormalizedPoint } from './visionTypes';
import { getFaceDetector } from './visionLoader';
import { createOneEuro } from './oneEuroFilter';
import { estimateHeadPose } from './faceGeometry';

const KEYPOINT_COUNT = 6;

const boxFilter = createOneEuro(4, { minCutoff: 1.0, beta: 0.007, dCutoff: 1.0 });
const kpFilter = createOneEuro(KEYPOINT_COUNT * 3, { minCutoff: 1.0, beta: 0.007, dCutoff: 1.0 });

let lastInferenceMs = 0;
let lastPumpMs = 0;

export function resetFaceTracker(): void {
  lastInferenceMs = 0;
  lastPumpMs = 0;
  boxFilter.reset();
  kpFilter.reset();
}

export function pumpFaceVideo(
  video: HTMLVideoElement,
  nowMs: number,
  throttleMs = 150
): FaceVisionFrame | null {
  if (nowMs - lastInferenceMs < throttleMs) return null;
  const dtMs = lastPumpMs > 0 ? nowMs - lastPumpMs : 33.3;
  lastInferenceMs = nowMs;
  lastPumpMs = nowMs;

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
      boxFilter.reset();
      kpFilter.reset();
      return {
        present: false,
        score: 0,
        box: { x: 0, y: 0, w: 0, h: 0 },
        keypoints: [],
        pose: { yaw: 0, pitch: 0, roll: 0, confidence: 0 },
        predicted: false,
        timestampMs: nowMs,
      };
    }

    const bb = detection.boundingBox;
    const rawBox = [
      bb.originX / video.videoWidth,
      bb.originY / video.videoHeight,
      bb.width / video.videoWidth,
      bb.height / video.videoHeight,
    ];

    boxFilter.filter(rawBox, dtMs);
    const bOut = boxFilter.output;
    const smoothedBox = {
      x: bOut[0] ?? 0,
      y: bOut[1] ?? 0,
      w: bOut[2] ?? 0,
      h: bOut[3] ?? 0,
    };

    const score = detection.categories[0]?.score ?? 0;
    const rawKp = detection.keypoints.slice(0, KEYPOINT_COUNT);
    const flatKp = new Float64Array(rawKp.length * 3);
    for (let i = 0; i < rawKp.length; i++) {
      const kp = rawKp[i]!;
      flatKp[i * 3] = kp.x;
      flatKp[i * 3 + 1] = kp.y;
      flatKp[i * 3 + 2] = kp.z ?? 0;
    }

    kpFilter.filter(flatKp, dtMs);
    const kOut = kpFilter.output;
    const smoothedKp: NormalizedPoint[] = [];
    for (let i = 0; i < rawKp.length; i++) {
      smoothedKp.push({
        x: kOut[i * 3] ?? 0,
        y: kOut[i * 3 + 1] ?? 0,
        z: kOut[i * 3 + 2] ?? 0,
      });
    }

    const pose = estimateHeadPose(smoothedKp);

    return {
      present: true,
      score,
      box: smoothedBox,
      keypoints: smoothedKp,
      pose,
      predicted: false,
      timestampMs: nowMs,
    };
  } catch {
    boxFilter.reset();
    kpFilter.reset();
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
