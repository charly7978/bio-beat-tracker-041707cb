/**
 * Mapping unificado de estado de adquisición a texto legible.
 * Reemplaza la lógica duplicada en ppg3dProjection.ts y ppgCanvasRenderer.ts.
 * Una sola fuente de verdad para TORCH/SATURATED/LOW_FPS en 2D, 3D y DOM.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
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
  saturationRatio: number | undefined,
  cue?: { kind: string; signalLive?: boolean },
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

  // Fuente única: cuando se conoce el cue, el badge lo traduce (verde ⟺ HOLD).
  // El cue manda sobre CONTACTO LIGERO: un HOLD con geometría válida + señal
  // viva no puede degradarse a "ligero" por un contactState ruidoso de un
  // frame (el cue ya juzgó posición+presión+señal). Sin cue (legacy) se
  // conserva el comportamiento anterior.
  // NOTA (deuda FASE 3, escala única de confianza): el badge verde exige
  // ADEQUATE_SQI (12, pulso estimable) mientras la guía de fase avisa con
  // LOW_SQI (30, precaución de calidad). En SQI∈[12,30) coexisten verde de
  // POSICIÓN + aviso de CALIDAD: son semánticas complementarias (dónde vs
  // cuánto), no contradictorias, pero la unificación en una sola escala va
  // en FASE 3.
  if (cue) {
    const q = quality ?? 0;
    // Fail-closed: sin dato de señal viva no hay verde. Todos los llamadores
    // de producción lo pasan explícito; el descuidado obtiene ESTABILIZANDO.
    const live = cue.signalLive ?? false;
    const ADEQUATE_SQI = VITAL_THRESHOLDS.QUALITY.ADEQUATE_SQI;
    switch (cue.kind) {
      case 'PLACE':
        return { text: 'COLOCA EL DEDO', color: '#f59e0b', rgb: '245, 158, 11' };
      case 'COVER_MORE':
        return { text: 'CUBRE EL LENTE', color: '#f59e0b', rgb: '245, 158, 11' };
      case 'CENTER':
        return { text: 'CENTRA LA YEMA', color: '#f59e0b', rgb: '245, 158, 11' };
      case 'RELEASE':
        return { text: 'AJUSTA LA PRESIÓN', color: '#fbbf24', rgb: '251, 191, 36' };
      case 'STABILIZE':
        return { text: 'ESTABILIZANDO', color: '#38bdf8', rgb: '56, 189, 248' };
      case 'HOLD':
        if (live && q >= ADEQUATE_SQI) {
          return { text: 'PERFUSIÓN ÓPTIMA', color: '#00FF41', rgb: '0, 255, 65' };
        }
        return { text: 'ESTABILIZANDO', color: '#38bdf8', rgb: '56, 189, 248' };
      default:
        break;
    }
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
