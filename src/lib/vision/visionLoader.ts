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
  if (status === 'READY' || status === 'DEGRADED' || status === 'LOADING') return status;

  status = 'LOADING';
  degradation = null;

  try {
    const requestedDelegate = opts?.delegate ?? 'GPU';
    const hasWebGL = typeof WebGL2RenderingContext !== 'undefined';
    const vision = await import('@mediapipe/tasks-vision');

    const wasmUrl = `${import.meta.env.BASE_URL}wasm`;
    const fileset = await vision.FilesetResolver.forVisionTasks(wasmUrl);

    const modelDelegate = requestedDelegate === 'GPU' && hasWebGL
      ? 'GPU'
      : 'CPU';

    activeDelegate = modelDelegate as VisionDelegate;
    // Degradación honesta: se pidió GPU pero no hay WebGL → CPU funcional.
    const fellBack = requestedDelegate === 'GPU' && !hasWebGL;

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

    status = fellBack ? 'DEGRADED' : 'READY';
    if (fellBack) {
      degradation = {
        reason: 'NO_WEBGL',
        detail: 'WebGL2 no disponible: inferencia en CPU con el mismo modelo local.',
      };
    }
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
