import type { AcquisitionStage } from '@/lib/acquisition/AcquisitionStabilizer';
import type { ContactState } from '@/types/signal';
import type { PhaseInput } from './phaseModel';

/**
 * ADAPTADOR DE PROPS → `PhaseInput`.
 *
 * Existe para que el modelo de fases tenga UNA sola entrada en la app. Canvas y
 * háptica necesitan la fase, y ambas parten de los mismos props del pipeline.
 * Sin este adaptador, cada consumidor reescribiría el mapeo a su manera y
 * acabarían discrepando: la pantalla diría "midiendo" mientras el dedo no marca,
 * que es exactamente la contradicción que este modelo existe para eliminar.
 *
 * Deliberadamente NO importa nada: solo describe el mapeo. Un adaptador con
 * dependencias sería un segundo sitio donde la lógica puede decidirse.
 */

/** Forma mínima que el pipeline necesita para derivar la fase. */
export interface PhaseSource {
  isMonitoring: boolean;
  /** Se está mostrando el resultado de una sesión cerrada. */
  preserveResults?: boolean;
  isFingerDetected?: boolean;
  faceDetected?: boolean;
  measurementMode?: 'finger' | 'gym';
  contactState?: string;
  acquisitionStatus?: string;
  acquisitionStage?: AcquisitionStage;
  /** SQI 0–100. */
  quality?: number;
  perfusionIndex?: number;
  saturationRatio?: number;
  underexposureRatio?: number;
}

/**
 * Número finito o 0.
 *
 * `??` NO sirve aquí, y es una trampa fácil: `NaN ?? 0` devuelve `NaN`, porque
 * `??` solo sustituye `null` y `undefined`. Un SQI `NaN` llegaría al modelo de
 * fases y, como toda comparación con `NaN` es `false`, la guía se callaría
 * (`sqi < LOW_SQI` no dispara) y la fase caería en M3 "midiendo" sobre una
 * señal que no existe. Es la misma clase de fallo que la política háptica ya
 * trata con `isPlausibleSqi`: un número imposible no es un número pequeño, es
 * ausencia de dato.
 */
function finite(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function toPhaseInput(src: PhaseSource): PhaseInput {
  const isGym = src.measurementMode === 'gym';
  return {
    isMonitoring: src.isMonitoring,
    isResults: src.preserveResults ?? false,
    mode: isGym ? 'gym' : 'finger',
    // En modo gimnasio manda el rostro; en modo dedo, el dedo. Es el mismo
    // criterio que usa el resto de la app para decidir si hay contacto.
    hasContact: isGym
      ? Boolean(src.faceDetected ?? src.isFingerDetected)
      : Boolean(src.isFingerDetected),
    contactState: (src.contactState ?? 'NO_CONTACT') as ContactState,
    acquisitionStage: src.acquisitionStage,
    acquisitionStatus: src.acquisitionStatus,
    sqi: finite(src.quality),
    pi: finite(src.perfusionIndex),
    saturationRatio: finite(src.saturationRatio),
    underexposureRatio: finite(src.underexposureRatio),
  };
}
