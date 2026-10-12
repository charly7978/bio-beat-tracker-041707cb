/**
 * Mapping unificado de estado de adquisición a texto legible.
 * Reemplaza la lógica duplicada en ppg3dProjection.ts y ppgCanvasRenderer.ts.
 * Una sola fuente de verdad para TORCH/SATURATED/LOW_FPS en 2D, 3D y DOM.
 *
 * Los colores del badge salen de `@/design/tokens`, igual que el resto de la
 * app (antes eran literales de la paleta Tailwind: dos ámbares distintos
 * —`#fbbf24` y `#f59e0b`— para la misma clase de aviso, un rojo de alarma
 * `#FF3333` y un verde de trazo `#00FF41` escritos a mano). El mapeo es
 * semántico, no estético: advertencia → `warning`, alarma → `alarmHigh`,
 * información → `info`, señal válida → `signalTrace`, precaución de calidad →
 * `alarmMedium`.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { COLOR } from '@/design/tokens';

/** Badge de advertencia (ámbar del token `warning`). */
const WARN = { color: COLOR.warning.hex, rgb: COLOR.warning.rgb.join(', ') };
/** Badge informativo (cian del token `info`). */
const INFO = { color: COLOR.info.hex, rgb: COLOR.info.rgb.join(', ') };
/** Badge de alarma alta (rojo IEC 60601-1-8 del token `alarmHigh`). */
const ALARM = { color: COLOR.alarmHigh.hex, rgb: COLOR.alarmHigh.rgb.join(', ') };
/** Badge de precaución de calidad (ámbar de alarma media). */
const CAUTION = { color: COLOR.alarmMedium.hex, rgb: COLOR.alarmMedium.rgb.join(', ') };
/** Badge de señal válida (verde fósforo del trazo ECG). */
const SIGNAL = { color: COLOR.signalTrace.hex, rgb: COLOR.signalTrace.rgb.join(', ') };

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
      ...WARN,
    };
  }

  if (acq === 'LOW_FPS') {
    return {
      text: 'FPS BAJO · MANTÉN EL MÓVIL QUIETO',
      ...WARN,
    };
  }

  if (!isDetected) {
    return {
      text: 'POSICIONAR YEMA',
      ...WARN,
    };
  }

  const isSaturated = saturationRatio !== undefined && saturationRatio > 0.15;
  if (isSaturated || acq === 'SATURATED') {
    return {
      text: 'SEÑAL SATURADA · AFLOJA LA PRESIÓN',
      ...ALARM,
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
        return { text: 'COLOCA EL DEDO', ...WARN };
      case 'COVER_MORE':
        return { text: 'CUBRE EL LENTE', ...WARN };
      case 'CENTER':
        return { text: 'CENTRA LA YEMA', ...WARN };
      case 'RELEASE':
        return { text: 'AJUSTA LA PRESIÓN', ...WARN };
      case 'STABILIZE':
        return { text: 'ESTABILIZANDO', ...INFO };
      case 'HOLD':
        if (live && q >= ADEQUATE_SQI) {
          return { text: 'PERFUSIÓN ÓPTIMA', ...SIGNAL };
        }
        return { text: 'ESTABILIZANDO', ...INFO };
      default:
        break;
    }
  }

  if (contactState === 'UNSTABLE_CONTACT' || (quality ?? 0) < 30) {
    return {
      text: 'CONTACTO LIGERO',
      ...CAUTION,
    };
  }

  return {
    text: 'PERFUSIÓN ÓPTIMA',
    ...SIGNAL,
  };
}
