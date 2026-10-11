/**
 * Mapping unificado de estado de adquisición a texto legible.
 * Reemplaza la lógica duplicada en ppg3dProjection.ts y ppgCanvasRenderer.ts.
 * Una sola fuente de verdad para TORCH/SATURATED/LOW_FPS en 2D, 3D y DOM.
 */
export function persistentAcquisitionError(acquisitionStatus: string | undefined): string {
  const acq = (acquisitionStatus ?? '').toUpperCase();
  if (acq === 'TORCH_UNAVAILABLE') return 'FLASH NO DISPONIBLE · SE USA LUZ AMBIENTAL';
  if (acq === 'SATURATED') return 'SEÑAL SATURADA · AFLOJA LA PRESIÓN';
  if (acq === 'LOW_FPS') return 'FPS BAJO · MANTÉN EL MÓVIL QUIETO';
  return '';
}

export interface StatusBadgeInfo {
  text: string;
  color: string;
  rgb: string;
}

export function resolveStatusBadge(
  acquisitionStatus: string | undefined,
  isDetected: boolean,
  contactState: string | undefined,
  quality: number | undefined,
  saturationRatio: number | undefined
): StatusBadgeInfo {
  const acq = (acquisitionStatus ?? '').toUpperCase();

  if (acq === 'TORCH_UNAVAILABLE') {
    return {
      text: 'FLASH NO DISPONIBLE · SE USA LUZ AMBIENTAL',
      color: '#fbbf24',
      rgb: '251, 191, 36',
    };
  }

  if (acq === 'LOW_FPS') {
    return {
      text: 'FPS BAJO · MANTÉN EL MÓVIL QUIETO',
      color: '#fbbf24',
      rgb: '251, 191, 36',
    };
  }

  if (!isDetected) {
    return {
      text: 'POSICIONAR YEMA',
      color: '#f59e0b',
      rgb: '245, 158, 11',
    };
  }

  const isSaturated = saturationRatio !== undefined && saturationRatio > 0.15;
  if (isSaturated || acq === 'SATURATED') {
    return {
      text: 'SEÑAL SATURADA · AFLOJA LA PRESIÓN',
      color: '#FF3333',
      rgb: '255, 51, 51',
    };
  }

  if (contactState === 'UNSTABLE_CONTACT' || (quality ?? 0) < 30) {
    return {
      text: 'CONTACTO LIGERO',
      color: '#fde047',
      rgb: '253, 224, 71',
    };
  }

  return {
    text: 'PERFUSIÓN ÓPTIMA',
    color: '#00FF41',
    rgb: '0, 255, 65',
  };
}
