export type VisionDelegate = 'GPU' | 'CPU';
export type VisionStatus = 'UNLOADED' | 'LOADING' | 'READY' | 'DEGRADED' | 'DISABLED';

export interface VisionDegradation {
  reason: 'NO_WEBGL' | 'MODEL_LOAD_FAIL' | 'CONTEXT_LOST' | 'PERF_BUDGET' | 'OFFLINE_MISSING_ASSET';
  detail: string;
}

export interface NormalizedPoint {
  x: number;
  y: number;
  z: number;
}

export interface HandVisionFrame {
  present: boolean;
  handedness: 'Left' | 'Right' | 'Unknown';
  handednessScore: number;
  landmarks: readonly NormalizedPoint[];
  worldScale: number;
  detectionConfidence: number;
  trackingConfidence: number;
  timestampMs: number;
}

export interface FaceVisionFrame {
  present: boolean;
  score: number;
  box: { x: number; y: number; w: number; h: number };
  keypoints: readonly NormalizedPoint[];
  timestampMs: number;
}

export interface FingerGeometryScore {
  coverage: number;
  centering: number;
  spread: number;
  stability: number;
  pulpFacing: number;
  overall: number;
}

export interface FaceGeometryScore {
  boxFill: number;
  frontality: number;
  stability: number;
  eyeOpenness: number;
  overall: number;
}

export interface VisionRoiSeed {
  kind: 'finger' | 'face-forehead' | 'face-cheeks';
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  confidence: number;
  timestampMs: number;
}

export interface VisionContactHint {
  geometryOverall: number;
  status: VisionStatus;
  timestampMs: number;
}
