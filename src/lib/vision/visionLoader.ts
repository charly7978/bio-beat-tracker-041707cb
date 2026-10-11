import type { VisionDelegate, VisionDegradation, VisionStatus } from './visionTypes';

let status: VisionStatus = 'UNLOADED';
let degradation: VisionDegradation | null = null;
let activeDelegate: VisionDelegate = 'GPU';
let handLandmarker: unknown = null;
let faceDetector: unknown = null;

export function getVisionStatus(): VisionStatus {
  return status;
}

export function getVisionDegradation(): VisionDegradation | null {
  return degradation;
}

export function getActiveDelegate(): VisionDelegate {
  return activeDelegate;
}

export function getHandLandmarker(): unknown {
  return handLandmarker;
}

export function getFaceDetector(): unknown {
  return faceDetector;
}

export async function loadVisionAssets(opts?: { delegate?: VisionDelegate }): Promise<VisionStatus> {
  if (status === 'READY' || status === 'LOADING') return status;

  status = 'LOADING';
  degradation = null;

  try {
    const requestedDelegate = opts?.delegate ?? 'GPU';
    const vision = await import('@mediapipe/tasks-vision');

    const wasmUrl = `${import.meta.env.BASE_URL}wasm`;
    const fileset = await vision.FilesetResolver.forVisionTasks(wasmUrl);

    const modelDelegate = requestedDelegate === 'GPU' && typeof WebGL2RenderingContext !== 'undefined'
      ? 'GPU'
      : 'CPU';

    activeDelegate = modelDelegate as VisionDelegate;

    handLandmarker = await vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: `${import.meta.env.BASE_URL}models/hand_landmarker.task`,
        delegate: modelDelegate,
      },
      runningMode: 'VIDEO',
      numHands: 1,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

    faceDetector = await vision.FaceDetector.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: `${import.meta.env.BASE_URL}models/blaze_face_short_range.tflite`,
        delegate: modelDelegate,
      },
      runningMode: 'VIDEO',
      minDetectionConfidence: 0.5,
      minSuppressionThreshold: 0.3,
    });

    status = 'READY';
  } catch (err) {
    status = 'DEGRADED';
    degradation = {
      reason: 'MODEL_LOAD_FAIL',
      detail: err instanceof Error ? err.message : 'Unknown error',
    };
  }

  return status;
}

export function disposeVision(): void {
  if (handLandmarker && typeof (handLandmarker as { close?: () => void }).close === 'function') {
    (handLandmarker as { close: () => void }).close();
  }
  if (faceDetector && typeof (faceDetector as { close?: () => void }).close === 'function') {
    (faceDetector as { close: () => void }).close();
  }
  handLandmarker = null;
  faceDetector = null;
  status = 'UNLOADED';
  degradation = null;
}
