import type { FaceGeometryScore, FingerGeometryScore, VisionContactHint, VisionStatus } from './visionTypes';

export function visionHintForProcessor(
  geoOverall: number,
  status: VisionStatus,
  nowMs: number
): VisionContactHint {
  return {
    geometryOverall: geoOverall,
    status,
    timestampMs: nowMs,
  };
}

export function mapFingerGuidance(
  geo: FingerGeometryScore,
  isDetected: boolean
): { text: string; priority: 'high' | 'medium' | 'low' } {
  if (!isDetected) {
    return { text: 'Coloca tu dedo sobre la lente', priority: 'high' };
  }
  if (geo.centering < 0.5) {
    return { text: 'Centra el dedo en la lente', priority: 'medium' };
  }
  if (geo.coverage < 0.3) {
    return { text: 'Cubre más la lente con la yema', priority: 'medium' };
  }
  if (geo.pulpFacing < 0.4) {
    return { text: 'Apoya la yema, no la punta', priority: 'low' };
  }
  return { text: 'Mantén la posición', priority: 'low' };
}

export function mapFaceGuidance(
  geo: FaceGeometryScore,
  faceDetected: boolean
): { text: string; priority: 'high' | 'medium' | 'low' } {
  if (!faceDetected) {
    return { text: 'Coloca tu rostro en el encuadre', priority: 'high' };
  }
  if (geo.frontality < 0.5) {
    return { text: 'Mira de frente a la cámara', priority: 'medium' };
  }
  if (geo.boxFill < 0.3) {
    return { text: 'Acércate un poco más', priority: 'medium' };
  }
  return { text: 'Mantén la posición', priority: 'low' };
}
