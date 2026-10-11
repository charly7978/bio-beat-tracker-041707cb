import type { HandVisionFrame, NormalizedPoint } from './visionTypes';
import { getHandLandmarker } from './visionLoader';
import { createOneEuro } from './oneEuroFilter';

const LANDMARK_COUNT = 21;
const DIM = LANDMARK_COUNT * 3;

/**
 * Filtro 1€ compartido (Casiez CHI 2012: minCutoff 1.0, beta 0.007, dCutoff 1.0).
 * Misma configuración que faceTracker: en reposo suaviza, en movimiento no
 * introduce la latencia del EMA plano que había antes (alpha 0.35 fijo).
 */
const lmFilter = createOneEuro(DIM, { minCutoff: 1.0, beta: 0.007, dCutoff: 1.0 });

let lastInferenceMs = 0;
let lastPumpMs = 0;

export function resetHandTracker(): void {
  lastInferenceMs = 0;
  lastPumpMs = 0;
  lmFilter.reset();
}

export function pumpHandVideo(
  video: HTMLVideoElement,
  nowMs: number,
  throttleMs = 100
): HandVisionFrame | null {
  if (nowMs - lastInferenceMs < throttleMs) return null;
  const dtMs = lastPumpMs > 0 ? nowMs - lastPumpMs : 33.3;
  lastInferenceMs = nowMs;
  lastPumpMs = nowMs;

  const landmarker = getHandLandmarker() as {
    detectForVideo: (video: HTMLVideoElement, timestampMs: number) => {
      landmarks: NormalizedPoint[][];
      worldLandmarks: Array<Array<{ x: number; y: number; z: number }>>;
      handedness: Array<Array<{ categoryName: string; score: number }>>;
      handednesses?: Array<Array<{ categoryName: string; score: number }>>;
    };
  } | null;

  if (!landmarker) return null;

  try {
    const result = landmarker.detectForVideo(video, nowMs);
    const landmarks = result.landmarks[0];
    if (!landmarks || landmarks.length === 0) {
      lmFilter.reset();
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

    const smoothed = smoothLandmarks(landmarks, dtMs);
    // `handedness` es el campo vigente; `handednesses` queda como fallback
    // por compatibilidad con el alias deprecado del paquete.
    const handedness = result.handedness?.[0] ?? result.handednesses?.[0];
    const hand = handedness?.[0];
    const worldLm = result.worldLandmarks[0];
    const worldScale = worldLm && worldLm.length >= 10
      ? Math.abs(worldLm[9]!.x - worldLm[0]!.x)
      : 0;

    return {
      present: true,
      handedness: (hand?.categoryName as 'Left' | 'Right') ?? 'Unknown',
      handednessScore: hand?.score ?? 0,
      landmarks: smoothed,
      worldScale,
      detectionConfidence: hand?.score ?? 0,
      trackingConfidence: hand?.score ?? 0,
      predicted: false,
      timestampMs: nowMs,
    };
  } catch {
    lmFilter.reset();
    return null;
  }
}

/** Suavizado 1€ sobre los 63 componentes; dt saneado dentro del filtro. */
function smoothLandmarks(lm: NormalizedPoint[], dtMs: number): NormalizedPoint[] {
  const n = Math.min(lm.length, LANDMARK_COUNT);
  const flat = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = lm[i]!;
    flat[i * 3] = p.x;
    flat[i * 3 + 1] = p.y;
    flat[i * 3 + 2] = p.z;
  }
  lmFilter.filter(flat, dtMs);
  const out = lmFilter.output;
  const result: NormalizedPoint[] = [];
  for (let i = 0; i < n; i++) {
    result.push({
      x: out[i * 3] ?? 0,
      y: out[i * 3 + 1] ?? 0,
      z: out[i * 3 + 2] ?? 0,
    });
  }
  return result;
}
