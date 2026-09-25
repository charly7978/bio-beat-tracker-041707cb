import { useEffect, useCallback, useRef } from 'react';
import { HeartBeatProcessor } from '../modules/HeartBeatProcessor';
import type { ContactState } from '../types/signal';
import type { CameraRuntimeHints } from '../lib/device/cameraDeviceProfile';
import { VITAL_THRESHOLDS } from '../config/vitalThresholds';

interface HeartBeatResult {
  bpm: number;
  confidence: number;
  isPeak: boolean;
  filteredValue: number;
  signalQuality: number;
  internalSqi?: number;
  externalSqi?: number;
  ensembleDiagnostics?: Record<string, unknown>;
  rrData?: {
    intervals: number[];
    lastPeakTime: number | null;
    timestampNow?: number;
  };
}

const EMPTY_RR = { intervals: [] as number[], lastPeakTime: null as number | null, timestampNow: 0 };

/** ~1,1 s sin dedo antes de re-adquisición suave (más tolerante: un artefacto
 * breve no corta la detección ni obliga a "ponerse en ritmo" de nuevo) */
const NO_CONTACT_PEAK_RESET_FRAMES = VITAL_THRESHOLDS.CONTACT.SOFT_RESET_FRAMES;
/** ~1,6 s sin dedo: reset completo del procesador (tolerante a parpadeos breves) */
const NO_CONTACT_FULL_RESET_FRAMES = VITAL_THRESHOLDS.CONTACT.HARD_RESET_FRAMES;

/**
 * Hook de procesamiento cardíaco.
 * Reinicia seguimiento de picos al perder contacto y al volver a colocar el dedo.
 */
export const useHeartBeatProcessor = () => {
  const processorRef = useRef<HeartBeatProcessor | null>(null);
  const sessionIdRef = useRef<string>('');
  const processingStateRef = useRef<'IDLE' | 'ACTIVE' | 'RESETTING'>('IDLE');
  const processedSignalsRef = useRef<number>(0);
  const lastBpmRef = useRef<number>(0);
  const lastConfidenceRef = useRef<number>(0);
  const lastFilteredValueRef = useRef(0);
  const lastSqiRef = useRef<number>(0);
  const noContactFramesRef = useRef<number>(0);
  const wasNoContactRef = useRef(true);
  /**
   * Corrección aplicada (slew-rate limited hacia el objetivo): un salto
   * brusco 0→80 ms (toggle de notch, cambio de bpm) haría retroceder el
   * tiempo del detector y suprimiría picos reales (refractario/minGap y
   * buffers asumen cronología). Slew ≤15 ms/llamada converge en ~5 frames.
   */
  const appliedCorrRef = useRef(0);
  /** Slew máximo de la corrección por llamada (ms). */
  const CORR_SLEW_MS = 15;

  useEffect(() => {
    const t = Date.now().toString(36);
    const p = (performance.now() | 0).toString(36);
    sessionIdRef.current = `hb_${t}_${p}`;
    processorRef.current = new HeartBeatProcessor();
    processingStateRef.current = 'ACTIVE';

    return () => {
      if (processorRef.current) {
        processorRef.current.dispose();
        processorRef.current = null;
      }
      processingStateRef.current = 'IDLE';
    };
  }, []);

  const processSignal = useCallback((
    value: number,
    contactState: ContactState = 'STABLE_CONTACT',
    timestamp?: number,
    fingerConfirmed = true,
    ppgQuality?: {
      sqi: number;
      perfusionIndex?: number;
      motionScore?: number;
      /** Retardo de grupo del path gym (ms): se resta del timestamp de pico. */
      timingCorrectionMs?: number;
    },
  ): HeartBeatResult => {
    if (!processorRef.current || processingStateRef.current !== 'ACTIVE') {
      return {
        bpm: 0,
        confidence: 0,
        isPeak: false,
        filteredValue: lastFilteredValueRef.current,
        signalQuality: lastSqiRef.current,
        rrData: EMPTY_RR,
      };
    }

    const currentTime = timestamp ?? performance.now();
    // Corrección de retardo de grupo (solo gym la envía; finger 0/ausente =
    // sin cambios). Los RR son diferencias: invariantes ante offset constante;
    // la corrección endereza la alineación absoluta y el borde vivo.
    const rawCorr = ppgQuality?.timingCorrectionMs ?? 0;
    const targetCorr =
      Number.isFinite(rawCorr) ? Math.min(500, Math.max(0, rawCorr)) : 0;
    const prevCorr = appliedCorrRef.current;
    const appliedCorr =
      prevCorr + Math.min(CORR_SLEW_MS, Math.max(-CORR_SLEW_MS, targetCorr - prevCorr));
    appliedCorrRef.current = appliedCorr;
    const shiftedTime = currentTime - appliedCorr;

    processorRef.current.setFingerContactConfirmed(fingerConfirmed);
    if (ppgQuality) {
      processorRef.current.setPpgQualityMetrics(
        ppgQuality.sqi,
        ppgQuality.perfusionIndex,
        ppgQuality.motionScore,
      );
    }

    if (contactState === 'NO_CONTACT' || !fingerConfirmed) {
      noContactFramesRef.current += 1;
      wasNoContactRef.current = true;
      // Sin contacto no hay picos que alinear: la corrección vuelve a 0 para
      // no mezclar bases temporales al reenganchar (el slew la re-aplicaría
      // con retardo sobre la primera ventana válida).
      appliedCorrRef.current = 0;

      if (noContactFramesRef.current >= NO_CONTACT_PEAK_RESET_FRAMES) {
        processorRef.current.resetPeakTracking();
        lastBpmRef.current = 0;
      }
      if (noContactFramesRef.current >= NO_CONTACT_FULL_RESET_FRAMES) {
        processorRef.current.reset();
        lastBpmRef.current = 0;
        lastConfidenceRef.current = 0;
        lastSqiRef.current = 0;
        lastFilteredValueRef.current = 0;
      }

      return {
        bpm: 0,
        confidence: 0,
        isPeak: false,
        filteredValue: 0,
        signalQuality: 0,
        rrData: EMPTY_RR,
      };
    }

    if (wasNoContactRef.current) {
      wasNoContactRef.current = false;
      const framesLost = noContactFramesRef.current;
      if (framesLost >= NO_CONTACT_FULL_RESET_FRAMES) {
        lastBpmRef.current = 0;
        lastConfidenceRef.current = 0;
      } else if (framesLost >= NO_CONTACT_PEAK_RESET_FRAMES) {
        processorRef.current.softReacquirePeaks(shiftedTime);
        lastBpmRef.current = 0;
      }
    }
    noContactFramesRef.current = 0;
    processedSignalsRef.current++;

    const result = processorRef.current.processSignal(value, shiftedTime);
    const rrIntervals = processorRef.current.getRRIntervals();
    const lastPeakTime = processorRef.current.getLastPeakTime();
    const roundedSQI = Math.round(result.sqi);

    lastSqiRef.current = roundedSQI;
    lastFilteredValueRef.current = result.filteredValue;
    if (result.bpm > 0 && result.confidence >= 0.15) {
      lastBpmRef.current = Math.round(result.bpm);
      lastConfidenceRef.current = result.confidence;
    } else if (result.confidence > 0) {
      lastConfidenceRef.current = result.confidence;
    }

    return {
      bpm: Math.round(result.bpm),
      confidence: result.confidence,
      isPeak: result.isPeak,
      filteredValue: result.filteredValue,
      signalQuality: roundedSQI,
      internalSqi: result.internalSqi,
      externalSqi: result.externalSqi,
      ensembleDiagnostics: result.ensembleDiagnostics,
      rrData: { intervals: rrIntervals, lastPeakTime: lastPeakTime || null, timestampNow: currentTime },
    };
  }, []);

  const setRuntimeHints = useCallback((hints: CameraRuntimeHints) => {
    processorRef.current?.setRuntimeHints(hints);
  }, []);

  const setFingerPlacementMode = useCallback((mode: import('../types/signal').FingerPlacementMode) => {
    processorRef.current?.setFingerPlacementMode(mode);
  }, []);

  const reacquirePeaks = useCallback((timestamp?: number) => {
    processorRef.current?.softReacquirePeaks(timestamp);
  }, []);

  /**
   * Corrección aplicada vigente (ms): el router la resta de `timestampNow`
   * para que los gates de frescura (4000/2500 ms) comparen en la misma base
   * temporal fisiológica que `lastPeakTime` (shifted). Sin esto, la corrección
   * sesgaría esos bordes hasta 500 ms.
   */
  const getAppliedCorrection = useCallback((): number => {
    return appliedCorrRef.current;
  }, []);

  const reset = useCallback(() => {
    if (processingStateRef.current === 'RESETTING') return;
    processingStateRef.current = 'RESETTING';
    if (processorRef.current) processorRef.current.reset();

    lastBpmRef.current = 0;
    lastConfidenceRef.current = 0;
    lastSqiRef.current = 0;
    lastFilteredValueRef.current = 0;
    appliedCorrRef.current = 0;
    processedSignalsRef.current = 0;
    noContactFramesRef.current = 0;
    wasNoContactRef.current = true;

    processingStateRef.current = 'ACTIVE';
  }, []);

  return {
    processSignal,
    setFingerPlacementMode,
    setRuntimeHints,
    reacquirePeaks,
    reset,
    getAppliedCorrection,
    debugInfo: {
      sessionId: sessionIdRef.current,
      processingState: processingStateRef.current,
      processedSignals: processedSignalsRef.current,
    },
  };
};
