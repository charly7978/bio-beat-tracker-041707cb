/**
 * Perfil de cámara en runtime.
 * Una política común, ajustada por cadencia observada; la marca no prueba calidad.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const OPTICAL = VITAL_THRESHOLDS.OPTICAL;
export interface CameraRuntimeHints {
  /** Captura web sin garantía fotométrica: mantiene la tolerancia de contacto. */
  constrained: boolean;
  torchReliable: boolean;
  minPiScale: number;
  ensembleConfScale: number;
  liveFingerMissGrace: number;
  fingerConfirmFrames: number;
  instantLostToUnstable: number;
  instantLostToNoContact: number;
  bufferResetAfterNoContact: number;
  gateRangeScale: number;
  /**
   * Temperatura de color del iluminante (K) expuesta por el ISP. Es una
   * magnitud óptica medida; null cuando la plataforma no la publica.
   */
  illuminantCctK: number | null;
}

const TOLERANT_DEFAULT: Omit<
  CameraRuntimeHints,
  'torchReliable' | 'constrained' | 'illuminantCctK'
> = {
  minPiScale: 0.1,
  ensembleConfScale: 0.5,
  liveFingerMissGrace: 32,
  fingerConfirmFrames: 3,
  instantLostToUnstable: 22,
  instantLostToNoContact: 48,
  bufferResetAfterNoContact: 80,
  gateRangeScale: 0.65,
};

export function inferCameraRuntimeHints(
  cameraDiag?: Record<string, unknown> | null,
): CameraRuntimeHints {
  const fps = typeof cameraDiag?.fpsEffective === 'number' ? cameraDiag.fpsEffective : 0;
  const jitter =
    typeof cameraDiag?.timestampJitterMs === 'number' ? cameraDiag.timestampJitterMs : 0;
  const torchSupported = cameraDiag?.torchSupported !== false;
  const torchActive = cameraDiag?.torchActive === true;
  const torchReliable = torchSupported && torchActive;

  const settings = cameraDiag?.settings && typeof cameraDiag.settings === 'object'
    ? cameraDiag.settings as Record<string, unknown>
    : undefined;
  const rawCct = settings?.colorTemperature ?? cameraDiag?.colorTemperature;
  const illuminantCctK =
    typeof rawCct === 'number' &&
    Number.isFinite(rawCct) &&
    rawCct >= OPTICAL.MIN_ILLUMINANT_CCT_K &&
    rawCct <= OPTICAL.MAX_ILLUMINANT_CCT_K
      ? rawCct
      : null;

  const constrained = true;

  let profile = { ...TOLERANT_DEFAULT };
  if ((Number.isFinite(fps) && fps > 0 && fps < 18) || (Number.isFinite(jitter) && jitter > 55)) {
    profile = {
      ...profile,
      liveFingerMissGrace: 40,
      instantLostToNoContact: 60,
      bufferResetAfterNoContact: 70,
    };
  }

  return {
    constrained,
    torchReliable,
    illuminantCctK,
    ...profile,
  };
}

