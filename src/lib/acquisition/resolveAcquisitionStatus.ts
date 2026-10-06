import type { MeasurementStatus } from '@/types/measurements';
import type { ContactState } from '@/types/signal';
import type { ContactVerdict } from '@/lib/optics/contactModel';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

export interface AcquisitionStatusInput {
  contactState: ContactState;
  fingerDetected: boolean;
  coverageRatio: number;
  perfusionIndex: number;
  motionScore: number;
  saturationRatio: number;
  underexposureRatio: number;
  fpsEffective: number;
  frameDropRatio: number;
  timestampJitterMs: number;
  torchActive?: boolean;
  torchSupported?: boolean;
  mode?: 'finger' | 'gym';
  faceDetected?: boolean;
  /**
   * Veredicto del motor óptico de contacto. Opcional a propósito: el modo
   * GYM no lo usa, y los tests que ya existían no lo pasan. Sin él, el
   * comportamiento es exactamente el anterior.
   */
  contactVerdict?: ContactVerdict;
}

/**
 * Estado técnico de adquisición (una sola función — no duplicar en UI/processors).
 */
export function resolveAcquisitionStatus(input: AcquisitionStatusInput): MeasurementStatus {
  const F = VITAL_THRESHOLDS.FINGER;
  const Q = VITAL_THRESHOLDS.QUALITY;
  const isGym = input.mode === 'gym';

  // Antorcha solo requerida en modo finger (cámara trasera con flash)
  if (!isGym) {
    if (input.torchSupported === false) return 'TORCH_UNAVAILABLE';
    if (input.torchSupported && input.torchActive === false) return 'TORCH_UNAVAILABLE';
  }

  const hasPresence = isGym
    ? Boolean(input.faceDetected || input.fingerDetected)
    : Boolean(input.fingerDetected);

  // Sin presencia: estado honesto por modo (nunca "dedo" en frontal).
  if (!hasPresence || input.contactState === 'NO_CONTACT') {
    return isGym ? 'NO_FACE' : 'NO_FINGER';
  }

  // === MOTOR ÓPTICO: el contacto se diagnostica ANTES que la calidad ===
  //
  // EL ORDEN IMPORTA. Aquí la causa es SPECÍFICA y tiene un remedio
  // concreto. Si se comprobara más abajo, estos casos caerían en
  // LOW_SIGNAL_QUALITY y la app le diría "señal baja" a alguien cuyo
  // problema se resuelve soltando el dedo. La causa antes que el síntoma.
  //
  // Solo en modo finger: el veredicto de contacto no tiene sentido para una
  // cara a la cámara.
  if (!isGym) {
    if (input.contactVerdict === 'TOO_FIRM') return 'CONTACT_TOO_FIRM';
    if (input.contactVerdict === 'TOO_LIGHT') return 'CONTACT_TOO_LIGHT';
  }

  if (input.saturationRatio > 0.75) return 'SATURATED';
  if ((input.underexposureRatio ?? 0) > 0.82) return 'UNDEREXPOSED';
  if (input.motionScore > Q.MAX_MOTION) return 'MOTION_ARTIFACT';
  // Umbral coherente con el mínimo declarado de cámara (15 fps): por debajo
  // hay infrarrendimiento real; 15–20 fps ya degradan SQI/jitter por sí solos.
  if (input.fpsEffective > 0 && input.fpsEffective < 15) return 'LOW_FPS';
  if (input.timestampJitterMs > Q.MAX_JITTER_MS) return 'LOW_FPS';

  if (input.perfusionIndex > 0 && input.perfusionIndex < Q.MIN_PI * 0.35) {
    return 'LOW_SIGNAL_QUALITY';
  }

  // En gym mode el rostro ocupa un área menor de la pantalla (15-40%), no el 50-70% del dedo
  const minCoverage = isGym ? 0.12 : (F.MIN_COVERAGE * 0.7);
  if (input.coverageRatio < minCoverage) {
    return 'LOW_SIGNAL_QUALITY';
  }

  if (!isGym && input.coverageRatio > 0.55 && input.perfusionIndex < Q.MIN_PI * 0.5) {
    return 'LOW_SIGNAL_QUALITY';
  }

  if (input.frameDropRatio > 0.25) return 'LOW_FPS';

  return input.contactState === 'STABLE_CONTACT' ? 'VALID' : 'WARMUP';
}
