import { contactSessionExpired, heldHeartRate } from '@/lib/measurement/contactSessionPolicy';
import { useState, useRef, useCallback, useEffect } from 'react';
import type { ProcessedSignal, ContactState, FingerPlacementMode } from '@/types/signal';
import type { VitalSignsResult, RGBData } from '@/modules/vital-signs/VitalSignsProcessor';
import type { SignalQualityMetrics } from '@/types/measurements';
import type { CameraRuntimeHints } from '@/lib/device/cameraDeviceProfile';
import type { TimedSignalSample } from '@/lib/signal/timedSamples';

import { SignalQualityIndex } from '@/modules/signal-quality/SignalQualityIndex';
import {
  createMeasurementSessionLatch,
  SESSION_LATCH,
  updateMeasurementSessionLatch,
} from '@/lib/measurement/measurementSessionLatch';
import { canCollectMorphologyFrame, evaluateMeasurementReadiness } from '@/lib/measurement/measurementReadiness';
import { isFreshCapture } from '@/lib/device/frameClock';
import { useLazyRef } from './useLazyRef';
import { placementAllowsVerifiedSignal } from '@/lib/finger/fingerPlacementEvidence';
import {
  createStabilizationState,
  updateStabilization,
  type StabilizationStage,
} from '@/lib/measurement/signalStabilization';
import { VitalDisplayFilter } from '@/lib/measurement/displaySmoothing';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { VitalsSanityChecker } from '@/lib/sanity/vitalsSanity';
import { IntegritySentinel } from '@/lib/sanity/integritySentinel';
import type { IntegrityIncidentType, IntegritySnapshot } from '@/lib/sanity/integritySentinel';
import {
  getActiveProfileId,
  resolveProfile,
} from '@/lib/sanity/sanityProfiles';
import { recordVerdict as recordAuditVerdict } from '@/lib/sanity/sanityAuditLog';
import { toast } from '@/hooks/use-toast';
import { triggerArrhythmiaHaptic, triggerPressureHaptic } from '@/utils/haptics';
import type { PressureVerdict } from '@/lib/finger/fingerPlacementEvidence';

interface HeartBeatProcessorAPI {
  processSignal: (
    value: number,
    contactState: ContactState,
    timestamp?: number,
    fingerConfirmed?: boolean,
    ppgQuality?: { sqi: number; perfusionIndex?: number; motionScore?: number },
    sampleValid?: boolean,
  ) => {
    bpm: number;
    confidence: number;
    isPeak: boolean;
    filteredValue: number;
    signalQuality: number;
    internalSqi?: number;
    externalSqi?: number;
    ensembleDiagnostics?: Record<string, unknown>;
    rrData?: { intervals: number[]; lastPeakTime: number | null; timestampNow?: number };
  };
  setFingerPlacementMode: (mode: FingerPlacementMode) => void;
  setRuntimeHints: (hints: CameraRuntimeHints) => void;
  reacquirePeaks: (timestamp?: number) => void;
  breakSegment: () => void;
  reset: () => void;
}

interface VitalSignsProcessorAPI {
  processSignal: (
    value: number,
    quality: number,
    bpm: number,
    rrData?: { intervals: number[]; lastPeakTime: number | null; timestampNow?: number },
    perfusionIndexFromPpg?: number,
    sqmBundle?: Partial<SignalQualityMetrics>,
    morphologyValue?: number,
    splitterChannels?: {
      morphologyFiltered?: number;
      respirationFiltered?: number;
      arrhythmiaFiltered?: number;
      spo2Channels?: {
        acRed: number;
        dcRed: number;
        acGreen: number;
        dcGreen: number;
        acBlue?: number;
        dcBlue?: number;
      };
    },
    accelRespiration?: { rpm: number; quality: number },
    morphologyBatch?: TimedSignalSample[],
    sampleTimestampMs?: number,
  ) => VitalSignsResult;
  resetMorphologyWindow: () => void;
  resetRespirationWindow: () => void;
  resetOpticalWindow?: () => void;
  setPlacementMode: (mode: FingerPlacementMode) => void;
  setRGBData: (data: RGBData) => void;
  setOpticalEnvironment: (environment: {
    illuminantCctK?: number | null;
    contactPressureScore?: number;
    blanching?: number;
    seal?: number;
  }) => void;
  getRGBStats: () => { redAC: number; redDC: number; greenAC: number; greenDC: number; blueAC?: number; blueDC?: number; rgRatio: number; ratioOfRatios: number };
}

interface UseSignalRouterInput {
  processHeartBeat: HeartBeatProcessorAPI;
  processVitalSigns: VitalSignsProcessorAPI;
  cameraHintsRef: React.MutableRefObject<CameraRuntimeHints>;
  onOpticalSignalVerified?: (epoch?: number) => void;
  isLocalLabCapture?: () => boolean;
  ppgMeterRef?: React.RefObject<import('@/components/PPGSignalMeter').PPGSignalMeterHandle | null>;
}

// Frame-gates de contacto y throttles/cadencia DSP — fuente única en VITAL_THRESHOLDS.
// A scope de módulo: react-hooks los reconoce como constantes estables (no deps).
const {
  STALE_NO_BPM_FRAMES,
  STALE_PEAK_REACQUIRE_FRAMES,
} = VITAL_THRESHOLDS.CONTACT;
const {
  HR_PUSH_THROTTLE_MS,
  VITALS_PUSH_THROTTLE_MS,
  RR_PUSH_THROTTLE_MS,
  DIAG_PUSH_THROTTLE_MS,
  VITALS_PROCESS_EVERY_N_FRAMES,
} = VITAL_THRESHOLDS.ROUTER;
const {
  FEEDBACK_SETTLE_MS: PRESSURE_FEEDBACK_SETTLE_MS,
  HEAVY_REPEAT_MS: PRESSURE_HEAVY_REPEAT_MS,
  LIGHT_REPEAT_MS: PRESSURE_LIGHT_REPEAT_MS,
  HAPTIC_MIN_INTERVAL_MS: PRESSURE_HAPTIC_MIN_INTERVAL_MS,
  CONTACT_LOST_FRAMES: PRESSURE_CONTACT_LOST_FRAMES,
} = VITAL_THRESHOLDS.PRESSURE;

// Títulos de usuario para incidentes del Integrity Sentinel (español, sin jerga).
const INTEGRITY_INCIDENT_TITLES: Record<IntegrityIncidentType, string> = {
  TIMESTAMP_INCOHERENT: 'Reloj de medición inconsistente',
  ESTIMATOR_FROZEN: 'Estimador sin cambios',
  DISPLAY_WITHOUT_SOURCE: 'Valor sin origen de señal',
  DISPLAY_ENGINE_DIVERGENCE: 'Lectura inconsistente',
  FALLBACK_PROLONGED: 'Señal débil sostenida',
  VALUE_WITHOUT_PROVENANCE: 'Medición sin procedencia',
};

export function useSignalRouter({ processHeartBeat, processVitalSigns, cameraHintsRef, ppgMeterRef, onOpticalSignalVerified, isLocalLabCapture }: UseSignalRouterInput) {
  // Estados de salida
  const [vitalSigns, setVitalSigns] = useState<VitalSignsResult>(createDefaultVitalSignsResult);
  const [beatMarker, setBeatMarker] = useState(0);
  const [rrIntervals, setRRIntervals] = useState<number[]>([]);
  const [currentDiagnostics, setCurrentDiagnostics] = useState<Record<string, unknown> | null>(null);

  // Refs de sesión compartidos
  const vitalSignsRef = useRef<VitalSignsResult>(vitalSigns);
  const totalBeatsRef = useRef(0);
  const rhythmWindowsRef = useRef({ assessed: 0, flagged: 0, lastPeak: 0 });
  const arrhythmiaDetectedRef = useRef(false);
  const lastArrhythmiaData = useRef<{ timestamp: number; rmssd: number; rrVariation: number } | null>(null);

  const motionArtifactFramesRef = useRef(0);
  const saturationFramesRef = useRef(0);
  const underexposedFramesRef = useRef(0);
  const artifactCheckFramesRef = useRef(0);

  // Signal routing internals
  const vitalSignsFrameCounter = useRef<number>(0);
  // La morfología PPG se acumula en CADA frame; los signos se orquestan cada 3.
  const morphologyBatchRef = useRef<TimedSignalSample[]>([]);
  const morphologyStreamActiveRef = useRef(false);
  const framesWithoutBpmRef = useRef(0);
  const acquisitionEpochRef = useRef<number | null>(null);
  const measurementLatchRef = useLazyRef(createMeasurementSessionLatch);
  const lastGoodBpmRef = useRef(0);
  const lastBpmSeenAtRef = useRef(0);
  const signalGapSinceRef = useRef(-1);
  const signalGapClearedRef = useRef(false);
  const prevHasUsableContactRef = useRef(false);
  const contactStartedAtRef = useRef(0);
  // Bucle cerrado de presión: veredicto canónico + anti-rebote del háptico.
  const pressureVerdictRef = useRef<PressureVerdict>('NONE');
  const lastPressureHapticAtRef = useRef(0);
  const lastContactSeenAtRef = useRef(0);
  const noContactSessionFramesRef = useRef(0);
  const displayFilterRef = useLazyRef(() => new VitalDisplayFilter());
  const displaySnapshotRef = useRef(vitalSigns);
  const lastHrFilterInputRef = useRef('');
  // Latch de estabilización de adquisición: hasta que la señal estabiliza
  // (acquisitionStage READY) no se publica el número de HR (evita BPM errático
  // mientras la cámara/AE y el contacto se asientan). Una vez estabilizado, se
  // mantiene durante toda la sesión de contacto.
  const acqReadyLatchRef = useRef(false);
  const stabilizationRef = useLazyRef(createStabilizationState);

  // Throttle timers
  const lastHrPushRef = useRef(0);
  const lastVitalsPushRef = useRef(0);
  const lastRrPushRef = useRef(0);
  const lastDiagPushRef = useRef(0);
  const beatMarkerTimerRef = useRef<number | null>(null);

  // App Integrity Sentinel: observa timestamps, ciclos del motor y display.
  // Solo registra incidentes — no altera señal ni gates.
  const integrityRef = useLazyRef(() => new IntegritySentinel());
  // Episodios de integridad ya avisados al usuario (clave tipo:sujeto:firstSeenAt).
  const integrityNotifiedRef = useLazyRef(() => new Set<string>());
  // Snapshot para diagnósticos en vivo y persistencia de intentos. Tail
  // acotado: el registro circular puede llegar a INCIDENT_LOG_MAX.
  const getIntegritySnapshot = useCallback((): IntegritySnapshot => {
    const sentinel = integrityRef.current;
    return {
      report: sentinel.getReport(),
      incidents: sentinel
        .getIncidents()
        .slice(-VITAL_THRESHOLDS.INTEGRITY.DIAGNOSTICS_INCIDENT_TAIL),
    };
  }, [integrityRef]);

  // Sanity checker
  const [sanityProfileId] = useState(getActiveProfileId);
  const bpmSanityRef = useLazyRef(() =>
    new VitalsSanityChecker({
      ...resolveProfile(sanityProfileId).effective,
      onVerdict: (sample, verdict, win) => {
        if (!isLocalLabCapture?.()) recordAuditVerdict(sample, verdict, win);
      },
    })
  );
  // El verificador de cordura espera muestras POR LATIDO (~30 muestras ≈ 30 s),
  // no por frame. `bpmOut` sólo cambia cuando entra un RR nuevo, así que sin
  // este gate se empujaba el mismo BPM ~30 veces/s y el guard "CONSTANT" se
  // disparaba sobre un ritmo sano y estable.
  const lastSanitySampleRef = useRef<{ peakTime: number; bpm: number }>({ peakTime: -1, bpm: -1 });
  // Dedup de error de sanity: el ref es la única fuente de verdad (no hay UI que
  // renderice el mensaje; el aviso al usuario va por toast más abajo).
  const sanityErrorRef = useRef<string | null>(null);
  const sanityToastAtRef = useRef<number>(0);
  const isMonitoringRef = useRef(false);

  // Cleanup: cancela cualquier timer pendiente al desmontar para evitar
  // setBeatMarker sobre un componente desmontado.
  useEffect(() => {
    return () => {
      if (beatMarkerTimerRef.current) {
        window.clearTimeout(beatMarkerTimerRef.current);
        beatMarkerTimerRef.current = null;
      }
    };
  }, []);

  const resetFingerContactSession = useCallback(() => {
    processHeartBeat.reset();
    measurementLatchRef.current = createMeasurementSessionLatch();
    lastGoodBpmRef.current = 0;
    lastBpmSeenAtRef.current = 0;
    framesWithoutBpmRef.current = 0;
    contactStartedAtRef.current = 0;
    lastContactSeenAtRef.current = 0;
    prevHasUsableContactRef.current = false;
    noContactSessionFramesRef.current = 0;
    vitalSignsFrameCounter.current = 0;
    arrhythmiaDetectedRef.current = false;
    pressureVerdictRef.current = 'NONE';
    lastPressureHapticAtRef.current = 0;
    acqReadyLatchRef.current = false;
    stabilizationRef.current = createStabilizationState();
    setRRIntervals([]);
    setBeatMarker(0);
    if (beatMarkerTimerRef.current) {
      window.clearTimeout(beatMarkerTimerRef.current);
      beatMarkerTimerRef.current = null;
    }
    bpmSanityRef.current.reset();
    lastSanitySampleRef.current = { peakTime: -1, bpm: -1 };
    sanityErrorRef.current = null;
    displayFilterRef.current.reset();
    lastHrFilterInputRef.current = '';
    signalGapSinceRef.current = -1;
    signalGapClearedRef.current = false;
    integrityRef.current.reset();
    integrityNotifiedRef.current.clear();
    vitalSignsRef.current = createDefaultVitalSignsResult();
    displaySnapshotRef.current = vitalSignsRef.current;
    setVitalSigns(displaySnapshotRef.current);
    lastHrPushRef.current = 0;
    lastVitalsPushRef.current = 0;
    lastRrPushRef.current = 0;
    lastDiagPushRef.current = 0;
    morphologyBatchRef.current = [];
    morphologyStreamActiveRef.current = false;
    ppgMeterRef?.current?.clearBuffer();
  }, [processHeartBeat, ppgMeterRef, displayFilterRef, bpmSanityRef, integrityRef,
    integrityNotifiedRef, measurementLatchRef, stabilizationRef]);

  // startCalibration y fullReset ya vacían las ventanas del procesador de vitales.
  const resetSessionRefs = useCallback(() => {
    resetFingerContactSession();
    acquisitionEpochRef.current = null;
    setCurrentDiagnostics(null);
    totalBeatsRef.current = 0;
    rhythmWindowsRef.current = { assessed: 0, flagged: 0, lastPeak: 0 };
    motionArtifactFramesRef.current = 0;
    saturationFramesRef.current = 0;
    underexposedFramesRef.current = 0;
    artifactCheckFramesRef.current = 0;
    lastArrhythmiaData.current = null;
  }, [resetFingerContactSession]);

  /**
   * Corte de segmento de señal (el procesador reinició sus filtros): las
   * ventanas que no pueden cruzar el corte se vacían, pero los valores ya
   * medidos, el enganche de sesión y la estabilización se conservan.
   */
  const breakSignalSegment = useCallback(() => {
    processHeartBeat.breakSegment();
    stabilizationRef.current = createStabilizationState();
    lastSanitySampleRef.current = { peakTime: -1, bpm: -1 };
    morphologyBatchRef.current = [];
    morphologyStreamActiveRef.current = false;
    processVitalSigns.resetMorphologyWindow();
    processVitalSigns.resetRespirationWindow();
    processVitalSigns.resetOpticalWindow?.();
    vitalSignsFrameCounter.current = 0;
    ppgMeterRef?.current?.markSignalGap();
  }, [processHeartBeat, processVitalSigns, ppgMeterRef, stabilizationRef]);

  /**
   * Hueco observado por la captura, no una muestra sintética. El primer hueco
   * abre un segmento nuevo; si la cámara no vuelve dentro del plazo de retención
   * se quitan las lecturas visibles para no presentar datos congelados como si
   * fueran actuales. Al regresar un cuadro real, `handleSignalRealtime` cierra
   * el episodio y la adquisición continúa normalmente.
   */
  const markFrameGap = useCallback(() => {
    if (!isMonitoringRef.current) return;
    const now = performance.now();
    if (signalGapSinceRef.current < 0) {
      signalGapSinceRef.current = now;
      signalGapClearedRef.current = false;
      breakSignalSegment();
      return;
    }
    if (signalGapClearedRef.current || now - signalGapSinceRef.current < VITAL_THRESHOLDS.CONTACT.HR_DISPLAY_HOLD_MS) return;

    signalGapClearedRef.current = true;
    lastGoodBpmRef.current = 0;
    lastBpmSeenAtRef.current = 0;
    displayFilterRef.current.reset(['heartRate', 'spo2', 'bloodPressure']);
    lastHrFilterInputRef.current = '';
    setRRIntervals([]);
    setBeatMarker(0);
    const cleared: VitalSignsResult = {
      ...vitalSignsRef.current,
      heartRate: { ...vitalSignsRef.current.heartRate, value: 0, status: 'NO_VALID_SIGNAL' },
      spo2: { ...vitalSignsRef.current.spo2, value: 0, status: 'NO_VALID_SIGNAL' },
      bloodPressure: {
        ...vitalSignsRef.current.bloodPressure,
        value: { systolic: 0, diastolic: 0 },
        status: 'NO_VALID_SIGNAL',
      },
    };
    vitalSignsRef.current = cleared;
    displaySnapshotRef.current = cleared;
    setVitalSigns(cleared);
  }, [breakSignalSegment, displayFilterRef]);

  const handleSignalRealtime = useCallback((lastSignal: ProcessedSignal): StabilizationStage | undefined => {
    if (!isMonitoringRef.current) return;
    signalGapSinceRef.current = -1;
    signalGapClearedRef.current = false;
    const epoch = lastSignal.diagnostics?.continuity?.epoch;
    if (epoch !== undefined) {
      if (acquisitionEpochRef.current !== null && acquisitionEpochRef.current !== epoch) breakSignalSegment();
      acquisitionEpochRef.current = epoch;
    }
    const signalValue = lastSignal.filteredValue;
    const contactState: ContactState =
      lastSignal.contactState ??
      (lastSignal.fingerDetected ? "UNSTABLE_CONTACT" : "NO_CONTACT");
    const diag = lastSignal.diagnostics;
    const placementMode =
      lastSignal.placementMode ??
      (diag && typeof diag === 'object' && typeof diag.placementMode === 'string'
        ? (diag.placementMode as FingerPlacementMode)
        : 'hybrid');
    processHeartBeat.setFingerPlacementMode(placementMode);
    processVitalSigns.setPlacementMode(placementMode);
    const fingerConfirmed = !!lastSignal.fingerDetected;
    const nowT = performance.now();
    const hasUsableContact =
      fingerConfirmed && contactState !== 'NO_CONTACT';

    // La sesión termina por TIEMPO sin contacto usable, una sola vez. Un
    // microcorte más breve no borra valores ni progreso.
    if (!hasUsableContact && contactSessionExpired(lastContactSeenAtRef.current, nowT)) {
      resetFingerContactSession();
      processVitalSigns.resetMorphologyWindow();
      processVitalSigns.resetRespirationWindow();
    }
    if (hasUsableContact) {
      lastContactSeenAtRef.current = nowT;
      if (!prevHasUsableContactRef.current || contactStartedAtRef.current === 0) {
        contactStartedAtRef.current = nowT;
      }
    } else if (noContactSessionFramesRef.current >= PRESSURE_CONTACT_LOST_FRAMES) {
      contactStartedAtRef.current = 0;
    }
    prevHasUsableContactRef.current = hasUsableContact;

    if (!hasUsableContact) {
      noContactSessionFramesRef.current += 1;
    } else {
      noContactSessionFramesRef.current = 0;
    }

    artifactCheckFramesRef.current += 1;
    if (lastSignal.motionArtifact) {
      motionArtifactFramesRef.current += 1;
    }
    const sqm = diag && typeof diag === 'object' && diag.sqm && typeof diag.sqm === 'object'
      ? diag.sqm as Record<string, unknown>
      : {};
    if (typeof sqm.saturationRatio === 'number' && sqm.saturationRatio > VITAL_THRESHOLDS.ROUTER.SATURATION_FRAME_RATIO) {
      saturationFramesRef.current += 1;
    }
    if (typeof sqm.underexposureRatio === 'number' && sqm.underexposureRatio > VITAL_THRESHOLDS.ROUTER.UNDEREXPOSURE_FRAME_RATIO) {
      underexposedFramesRef.current += 1;
    }

    const hints = cameraHintsRef.current;
    const Q = VITAL_THRESHOLDS.QUALITY;
    const minConf =
      (contactState === 'STABLE_CONTACT'
        ? Q.MIN_ENSEMBLE_CONF_STABLE
        : Q.MIN_ENSEMBLE_CONF_UNSTABLE) * hints.ensembleConfScale;
    const observedSqi =
      (diag && typeof diag === 'object' && diag.sqm && typeof diag.sqm.sqi === 'number'
        ? diag.sqm.sqi
        : lastSignal.quality) || 0;

    // Los cruces reales por cero son muestras PPG legítimas; jamás los
    // reemplazamos por la muestra anterior. Las ventanas físicamente inválidas
    // se excluyen por estado del frame, no por su amplitud numérica.
    const status = diag?.status;
    const staleStatus = status === 'SATURATED' || status === 'UNDEREXPOSED' ||
      status === 'LOW_FPS' || status === 'MOTION_ARTIFACT';
    const sampleValid =
      diag?.continuity?.valid !== false &&
      hasUsableContact &&
      Number.isFinite(signalValue) &&
      !lastSignal.motionArtifact && !staleStatus &&
      status !== 'NO_FINGER' && status !== 'NO_VALID_SIGNAL';
    // Una calidad histórica alta no vuelve válida una observación rechazada.
    const rawSqi = sampleValid && Number.isFinite(observedSqi) ? observedSqi : 0;
    integrityRef.current.observeSampleValidity(sampleValid, hasUsableContact, nowT);
    const frameTimeMs =
      Number.isFinite(lastSignal.timestamp) && lastSignal.timestamp > 0
        ? lastSignal.timestamp
        : nowT;
    integrityRef.current.observeFrameTimestamp(lastSignal.timestamp, nowT);
    const heartBeatResult = processHeartBeat.processSignal(
      sampleValid ? signalValue : 0,
      contactState,
      frameTimeMs,
      fingerConfirmed,
      {
        sqi: sampleValid ? rawSqi : 0,
        perfusionIndex: lastSignal.perfusionIndex ?? 0,
        motionScore: typeof sqm.motionScore === 'number' ? sqm.motionScore : 0,
      },
      sampleValid,
    );

    // El detector ya estimó BPM y aplicó su caducidad. Recalcularlo desde
    // los RR históricos aquí resucitaría una lectura que acaba de retirar.
    const rrCount = heartBeatResult.rrData?.intervals.length ?? 0;
    const freshOptics = isFreshCapture(lastSignal.timestamp, nowT);
    const emittedPeak = freshOptics && sampleValid && heartBeatResult.isPeak;
    const bpmOut = freshOptics && sampleValid && heartBeatResult.bpm >= VITAL_THRESHOLDS.HR.MIN &&
      heartBeatResult.bpm <= VITAL_THRESHOLDS.HR.MAX ? heartBeatResult.bpm : 0;
    if (bpmOut > 0) {
      lastGoodBpmRef.current = bpmOut;
      lastBpmSeenAtRef.current = nowT;
    }

    measurementLatchRef.current = updateMeasurementSessionLatch(
      measurementLatchRef.current, hasUsableContact, bpmOut, rawSqi, nowT, emittedPeak,
    );
    const latchPeakMs = measurementLatchRef.current.lastPeakMs;
    const peakRecent = hasUsableContact && latchPeakMs > 0 && nowT - latchPeakMs < SESSION_LATCH.MAX_PEAK_GAP_MS;

    // El tiempo de entrega a React no suma evidencia óptica a la ventana.
    const stab = updateStabilization(stabilizationRef.current, {
      hasContact: hasUsableContact,
      bpm: peakRecent ? bpmOut : 0,
      sqi: freshOptics ? rawSqi : 0,
      perfusionIndex: lastSignal.perfusionIndex ?? 0,
      periodicity: typeof sqm.periodicity === 'number' ? sqm.periodicity : 0,
      motionScore: typeof sqm.motionScore === 'number' ? sqm.motionScore : NaN,
      confirmedRrCount: rrCount,
      nowMs: lastSignal.timestamp,
    });
    if (stab.stabilized) acqReadyLatchRef.current = true;
    const acqStabilized = acqReadyLatchRef.current;
    // Sin pulso nuevo en este cuadro (corte de segmento, re-adquisición de
    // picos): se muestra el último MEDIDO mientras sea reciente y el dedo siga
    // apoyado. Nunca alimenta estimadores ni se publica como VALID.
    const bpmHeld = bpmOut > 0 ? 0 : heldHeartRate({
      lastBpm: lastGoodBpmRef.current,
      lastBpmAtMs: lastBpmSeenAtRef.current,
      nowMs: nowT,
      hasUsableContact,
    });
    const bpmDisplay = acqStabilized ? (bpmOut > 0 ? bpmOut : bpmHeld) : 0;

    const opticalSignalVerified = diag?.continuity?.valid === true && !diag.continuity.transferActive &&
      !staleStatus && contactState === 'STABLE_CONTACT' && stab.stabilized && stab.qualified &&
      placementAllowsVerifiedSignal(diag.placementEvidence, diag.previewOptics?.wrongLensDark);
    // El enganche conserva lo ya medido durante un microcorte. La indicación
    // en vivo sólo anuncia señal lista mientras la guía también la verifica.
    const stage = !hasUsableContact ? 'SEARCHING' : opticalSignalVerified ? 'READY' : 'STABILIZING';
    // Sin verificación actual, un 100 % retenido contradiría la guía.
    const waitingForOptics = stab.stabilized && !opticalSignalVerified;
    const acquisitionProgress = waitingForOptics ? undefined : stab.progress;
    if (opticalSignalVerified) onOpticalSignalVerified?.(epoch);
    if (nowT - lastDiagPushRef.current >= DIAG_PUSH_THROTTLE_MS) {
      lastDiagPushRef.current = nowT;
      const integritySnapshot = getIntegritySnapshot();
      // WARN_USER / CRITICAL → un toast por episodio (dedup por firstSeenAt).
      for (const inc of integritySnapshot.incidents) {
        if (inc.action !== 'WARN_USER' && inc.severity !== 'CRITICAL') continue;
        const key = `${inc.incident}:${inc.subject}:${inc.firstSeenAt}`;
        if (integrityNotifiedRef.current.has(key)) continue;
        if (integrityNotifiedRef.current.size > 500) integrityNotifiedRef.current.clear();
        integrityNotifiedRef.current.add(key);
        toast({
          title: INTEGRITY_INCIDENT_TITLES[inc.incident] ?? 'Incidencia de integridad',
          description: inc.detail,
          variant: inc.severity === 'CRITICAL' ? 'destructive' : 'default',
          duration: 5000,
        });
      }
      setCurrentDiagnostics({
        ...diag,
        peakDetection: heartBeatResult.ensembleDiagnostics,
        acquisitionStage: stage,
        acquisitionProgress,
        stabilizationReason: waitingForOptics ? 'WAIT_OPTICS' : stab.reason,
        opticalSignalVerified,
        integrity: integritySnapshot,
      });
    }

    // Bucle cerrado de presión (modelo transmural único). La evidencia se
    // actualiza por frame y el diagnóstico va throttled: se lee aquí para que
    // el háptico reaccione con la cadencia real de la señal, no con la UI.
    const pressureEvidence = diag?.placementEvidence;
    if (pressureEvidence && !staleStatus) {
      const verdict = pressureEvidence.pressure;
      if (verdict === 'NONE' || !hasUsableContact) {
        // No resetear el veredicto con un solo frame NONE: mantener el
        // anterior hasta salida real de contacto (anti-parpadeo).
        if (!hasUsableContact && noContactSessionFramesRef.current >= PRESSURE_CONTACT_LOST_FRAMES) {
          pressureVerdictRef.current = 'NONE';
        }
      } else {
        const prev = pressureVerdictRef.current;
        const sinceHaptic = nowT - lastPressureHapticAtRef.current;
        const globalOk = sinceHaptic >= PRESSURE_HAPTIC_MIN_INTERVAL_MS;
        // El PRIMER aviso de cada estado no espera asentamiento: si el dedo está
        // mal apoyado hay que decirlo ya (el settle de 2 s hacía que el usuario
        // corrigiera a ciegas durante los primeros segundos). El asentamiento
        // solo gobierna la REPATICIÓN, que sí necesita cadencia.
        const isTransition = prev !== verdict;
        const contactAge = contactStartedAtRef.current > 0 ? nowT - contactStartedAtRef.current : 0;
        const settled = contactAge >= PRESSURE_FEEDBACK_SETTLE_MS;
        const repeatable = !isTransition && settled;
        let fire = false;
        if (verdict === 'HEAVY') {
          fire = globalOk && (isTransition || (repeatable && sinceHaptic >= PRESSURE_HEAVY_REPEAT_MS));
        } else if (verdict === 'LIGHT') {
          fire = globalOk && (isTransition || (repeatable && sinceHaptic >= PRESSURE_LIGHT_REPEAT_MS));
        } else {
          // IDEAL solo confirma la transición desde un estado corregible.
          fire = globalOk && isTransition && (prev === 'LIGHT' || prev === 'HEAVY');
        }
        if (fire && opticalSignalVerified) {
          lastPressureHapticAtRef.current = nowT;
          // El grado continuo del modelo transmural gradúa el patrón: no es un
          // aviso on/off, la severidad cambia con la distancia al óptimo.
          triggerPressureHaptic(verdict, pressureEvidence.pressureScore).catch(() => undefined);
        }
        pressureVerdictRef.current = verdict;
      }
    } else {
      // Sin evidencia fresca: no afirmar presión; mantener veredicto anterior
      // hasta salida real de contacto.
      if (!hasUsableContact && noContactSessionFramesRef.current >= PRESSURE_CONTACT_LOST_FRAMES) {
        pressureVerdictRef.current = 'NONE';
      }
    }

    const piMin = Q.MIN_PI * Math.max(
      VITAL_THRESHOLDS.ROUTER.PI_MIN_READINESS_FLOOR,
      hints.minPiScale * VITAL_THRESHOLDS.ROUTER.PI_MIN_READINESS_SCALE,
    );
    const readiness = evaluateMeasurementReadiness({
      hasUsableContact,
      contactState,
      rawSqi,
      perfusionIndex: lastSignal.perfusionIndex ?? 0,
      piMin,
      bpm: bpmOut,
      peakRecent,
      ensembleConfidence: heartBeatResult.confidence,
      minEnsembleConf: minConf,
      latch: measurementLatchRef.current,
      nowMs: nowT,
    });
    const { vitalsDspReady, fullVitalsReady, hrDisplayReady: hrReady } = readiness;

    // Muestreamos morfología a la frecuencia de captura, no a la cadencia
    // reducida de VitalSignsProcessor. Los timestamps provienen del frame real.
    const morphologyValue = lastSignal.morphologyFiltered;
    const morphologyFrame = {
      vitalsDspReady: sampleValid && vitalsDspReady && !diag?.continuity?.transferActive,
      hasUsableContact,
      contactState,
      motionArtifact: !!lastSignal.motionArtifact,
      value: morphologyValue,
      timestampMs: lastSignal.timestamp,
    };

    if (canCollectMorphologyFrame(morphologyFrame)) {
      morphologyStreamActiveRef.current = true;
      morphologyBatchRef.current.push({
        value: morphologyFrame.value,
        timestampMs: morphologyFrame.timestampMs,
      });
      // Mantener 6 s como máximo para resampleo y análisis de calidad.
      if (morphologyBatchRef.current.length > 180) {
        morphologyBatchRef.current.splice(0, morphologyBatchRef.current.length - 180);
      }
    } else if (morphologyStreamActiveRef.current || morphologyBatchRef.current.length > 0) {
      morphologyBatchRef.current = [];
      morphologyStreamActiveRef.current = false;
      processVitalSigns.resetMorphologyWindow();
      processVitalSigns.resetRespirationWindow();
    }

    if (ppgMeterRef?.current) {
      if (sampleValid) {
        ppgMeterRef.current.pushSignal(
          lastSignal.displayValue ?? signalValue,
          lastSignal.timestamp,
          lastSignal.morphologyFiltered ?? signalValue,
        );
      } else {
        ppgMeterRef.current.markSignalGap();
      }
      if (lastSignal.ecgEstimate) ppgMeterRef.current.pushEcgEstimate(lastSignal.ecgEstimate);
    }

    if (hasUsableContact && nowT - lastHrPushRef.current >= HR_PUSH_THROTTLE_MS) {
      lastHrPushRef.current = nowT;
      const sqRounded = Math.round(rawSqi);
      const hrStatus: import('@/types/measurements').MeasurementStatus =
        opticalSignalVerified && hrReady
          ? 'VALID'
          : bpmDisplay > 0
            ? 'WARMUP'
            : 'NO_VALID_SIGNAL';
      const raw = {
        ...vitalSignsRef.current,
        heartRate: { ...vitalSignsRef.current.heartRate, value: bpmDisplay, status: hrStatus },
        signalQuality: sqRounded,
      };
      vitalSignsRef.current = raw;
      const inputKey = `${heartBeatResult.rrData?.lastPeakTime ?? 0}:${bpmDisplay}:${hrStatus}`;
      // Held BPM frames are not new observations. Never filter inside an updater.
      if (inputKey !== lastHrFilterInputRef.current) {
        lastHrFilterInputRef.current = inputKey;
        displaySnapshotRef.current = displayFilterRef.current.update(
          { ...displaySnapshotRef.current, heartRate: raw.heartRate, signalQuality: sqRounded },
          ['heartRate'],
        );
      }
      setVitalSigns({ ...displaySnapshotRef.current, signalQuality: sqRounded });
    }

    // Ocultar el pulso al retirar el dedo sin cerrar todavía la sesión.
    if (
      !hasUsableContact &&
      contactState === 'NO_CONTACT' &&
      (displaySnapshotRef.current.heartRate.value !== 0 || vitalSignsRef.current.heartRate.value !== 0)
    ) {
      lastHrPushRef.current = nowT;
      displayFilterRef.current.reset(['heartRate']);
      lastHrFilterInputRef.current = '';
      const heartRate = { ...vitalSignsRef.current.heartRate, value: 0, status: 'NO_VALID_SIGNAL' as const };
      vitalSignsRef.current = { ...vitalSignsRef.current, heartRate };
      displaySnapshotRef.current = { ...displaySnapshotRef.current, heartRate };
      setVitalSigns(displaySnapshotRef.current);
    }

    // Sólo contar cuadros consecutivos sin BPM con el dedo apoyado.
    if (!hasUsableContact || bpmOut > 0) framesWithoutBpmRef.current = 0;
    if (hrReady && bpmOut > 0) {
      // Nueva observación = nuevo latido (peakTime cambia) o BPM distinto.
      // Entre latidos el BPM es constante por diseño; muestrear por frame lo
      // haría parecer un stream "congelado".
      const peakTime = heartBeatResult.rrData?.lastPeakTime ?? 0;
      const lastSample = lastSanitySampleRef.current;
      if (peakTime !== lastSample.peakTime || bpmOut !== lastSample.bpm) {
        lastSanitySampleRef.current = { peakTime, bpm: bpmOut };
        const verdict = bpmSanityRef.current.push(bpmOut);
        if (verdict.ok === false) {
          const msg = `BPM stream ${verdict.reason} (${verdict.detail})`;
          if (sanityErrorRef.current !== verdict.reason) {
            sanityErrorRef.current = verdict.reason;
            const now = performance.now();
            if (now - sanityToastAtRef.current > VITAL_THRESHOLDS.ROUTER.SANITY_TOAST_COOLDOWN_MS) {
              sanityToastAtRef.current = now;
              toast({
                variant: "destructive",
                title: "⚠ Señal sospechosa detectada",
                description: msg,
              });
            }
          }
        } else if (sanityErrorRef.current) {
          sanityErrorRef.current = null;
        }
      }
    } else if (hasUsableContact && bpmOut <= 0) {
      const missing = ++framesWithoutBpmRef.current;
      if (missing === STALE_PEAK_REACQUIRE_FRAMES) processHeartBeat.reacquirePeaks(frameTimeMs);
      if (missing === STALE_NO_BPM_FRAMES && lastBpmSeenAtRef.current > 0) {
        processHeartBeat.reacquirePeaks(frameTimeMs);
        displayFilterRef.current.reset(['spo2', 'bloodPressure']);
        vitalSignsRef.current = {
          ...vitalSignsRef.current,
          spo2: { ...vitalSignsRef.current.spo2, value: 0, status: 'NO_VALID_SIGNAL' },
          bloodPressure: {
            ...vitalSignsRef.current.bloodPressure,
            value: { systolic: 0, diastolic: 0 },
            status: 'NO_VALID_SIGNAL',
          },
        };
        displaySnapshotRef.current = {
          ...displaySnapshotRef.current,
          spo2: vitalSignsRef.current.spo2,
          bloodPressure: vitalSignsRef.current.bloodPressure,
        };
        setVitalSigns(displaySnapshotRef.current);
      }
    }

    // La evidencia de colocación ya contiene el desplazamiento del centroide
    // medido en el cuadro completo. Hasta ahora se actualizaba la huella, pero
    // se descartaba este vector antes de llegar a la diana de la previsualización:
    // la guía podía mostrar un dedo corrido sin decirle al usuario cómo
    // corregirlo. Mantenerlo en el mismo paquete live evita estado React extra
    // y conserva una única fuente de verdad para el procesador y la UI.
    const placementOffset = diag?.placementEvidence?.offset;
    ppgMeterRef?.current?.updatePreviewPlacement({
      opticalSignalVerified,
      placementEvidence: diag?.placementEvidence,
      placementCorrection: placementOffset
        && Number.isFinite(placementOffset.x)
        && Number.isFinite(placementOffset.y)
        ? { u: placementOffset.x, v: placementOffset.y }
        : undefined,
      acquisitionStage: stage,
      acquisitionProgress,
      previewOptics: diag?.previewOptics,
      contactState,
      isFingerDetected: fingerConfirmed,
      updatedAtMs: frameTimeMs,
    });
    ppgMeterRef?.current?.updatePreviewSignal(
      opticalSignalVerified,
      emittedPeak,
      frameTimeMs,
      heartBeatResult.rrData?.lastPeakTime,
    );

    if (emittedPeak) {
      setBeatMarker(1);
      if (beatMarkerTimerRef.current) window.clearTimeout(beatMarkerTimerRef.current);
      beatMarkerTimerRef.current = window.setTimeout(() => {
        setBeatMarker(0);
        beatMarkerTimerRef.current = null;
      }, VITAL_THRESHOLDS.ROUTER.BEAT_MARKER_MS);
      totalBeatsRef.current++;
    }

    if (
      emittedPeak &&
      heartBeatResult.rrData?.intervals &&
      nowT - lastRrPushRef.current >= RR_PUSH_THROTTLE_MS
    ) {
      lastRrPushRef.current = nowT;
      setRRIntervals(heartBeatResult.rrData.intervals.slice(-5));
    }

    // Un traspaso regional prueba pulso R/G, pero no certifica que sus
    // coeficientes cromáticos sean comparables para SpO2/PA/glucosa.
    if (!sampleValid || !vitalsDspReady || diag?.continuity?.transferActive) {
      if (
        hasUsableContact &&
        (vitalSignsRef.current.spo2.value ?? 0) > 0 &&
        nowT - lastVitalsPushRef.current >= VITALS_PUSH_THROTTLE_MS
      ) {
        lastVitalsPushRef.current = nowT;
        setVitalSigns(prev => ({
          ...prev,
          spo2: displaySnapshotRef.current.spo2,
          bloodPressure: displaySnapshotRef.current.bloodPressure,
          signalQuality: Math.round(rawSqi),
        }));
      }
      return stage;
    }

    vitalSignsFrameCounter.current++;

    const dspDue = vitalSignsFrameCounter.current >= VITALS_PROCESS_EVERY_N_FRAMES;
    if (dspDue) {
      vitalSignsFrameCounter.current = 0;

      // Condiciones ópticas medidas del frame: CCT del iluminante (cámara) y
      // presión de contacto (modelo transmural). Alimentan la mBLL y el ajuste
      // físico de PA; no son constantes inventadas.
      const framePressure = diag?.placementEvidence;
      processVitalSigns.setOpticalEnvironment({
        illuminantCctK: cameraHintsRef.current.illuminantCctK ?? null,
        contactPressureScore: framePressure?.pressureScore,
        blanching: framePressure?.blanching,
        seal: framePressure?.seal,
      });

      if (!lastSignal.spo2Channels) {
        const rgbStats = processVitalSigns.getRGBStats();
        // Invalid stats explicitly clear current RGB rather than reusing a
        // previous sample. The setter validates all four required channels.
        processVitalSigns.setRGBData({
          redAC: rgbStats.redAC,
          redDC: rgbStats.redDC,
          greenAC: rgbStats.greenAC,
          greenDC: rgbStats.greenDC,
          blueAC: rgbStats.blueAC,
          blueDC: rgbStats.blueDC,
        });
      }

      const peakDiag = heartBeatResult.ensembleDiagnostics as
        | { agreement?: { elgendi?: number; spectral?: number }; confidence?: number }
        | undefined;
      const sqmRaw = diag?.sqm && typeof diag.sqm === "object" ? diag.sqm : {};
      const enrichedSqm = SignalQualityIndex.enrichMetrics(
        {
          ...sqmRaw,
          sqi: rawSqi || lastSignal.quality || 0,
          perfusionIndex: lastSignal.perfusionIndex ?? 0,
        },
        {
          agreement: peakDiag?.agreement,
          elgendiConfidence: peakDiag?.agreement?.elgendi,
        },
      );

      // El detector conserva la ventana durante microcortes. Una ventana
      // vacía tras su vencimiento no puede sustituirse por otra de la UI.
      const rrForVitals = fullVitalsReady && heartBeatResult.rrData && rrCount >= 2
        ? { ...heartBeatResult.rrData, timestampNow: nowT }
        : undefined;

      // Extraer canales del banco de filtros especializado (PPGSignalSplitter)
      const splitterChannels = {
        morphologyFiltered: lastSignal.morphologyFiltered,
        respirationFiltered: lastSignal.respirationFiltered,
        arrhythmiaFiltered: lastSignal.arrhythmiaFiltered,
        spo2Channels: lastSignal.spo2Channels,
      };

      const morphologyBatch = morphologyBatchRef.current;
      morphologyBatchRef.current = [];

      const vitals = processVitalSigns.processSignal(
        lastSignal.filteredValue,
        rawSqi || lastSignal.quality || 0,
        bpmOut,
        rrForVitals,
        lastSignal.perfusionIndex,
        enrichedSqm,
        lastSignal.morphologyValue ?? lastSignal.filteredValue,
        splitterChannels,
        lastSignal.accelRespiration,
        morphologyBatch,
        lastSignal.timestamp
      );

      // Un evento puede abarcar varias ventanas. Contar cada ventana
      // evaluada una sola vez, aunque el DSP se ejecute entre latidos.
      const rhythm = rhythmWindowsRef.current;
      const peakMs = rrForVitals?.lastPeakTime;
      if (opticalSignalVerified && vitals.arrhythmia.status === 'VALID' && peakMs && peakMs > rhythm.lastPeak) {
        rhythm.lastPeak = peakMs;
        rhythm.assessed++;
        if (vitals.lastArrhythmiaData) rhythm.flagged++;
      }
      vitalSignsRef.current = vitals;
      displaySnapshotRef.current = displayFilterRef.current.update(
        { ...vitals, heartRate: displaySnapshotRef.current.heartRate },
        ['spo2', 'bloodPressure'],
      );

      integrityRef.current.observeEngineCycle(
        {
          heartRate: vitals.heartRate,
          spo2: vitals.spo2,
          bloodPressure: vitals.bloodPressure,
          respiration: vitals.respiration,
          arrhythmia: vitals.arrhythmia,
        },
        nowT,
      );
      // heartRate queda fuera de la auditoría de display: su valor en pantalla
      // proviene de la política de retención del router (último BPM medido),
      // no del campo `value` del procesador. El sanity checker de BPM ya lo cubre.
      integrityRef.current.auditDisplayedMeasurements(
        {
          spo2: displaySnapshotRef.current.spo2,
          bloodPressure: displaySnapshotRef.current.bloodPressure,
          respiration: displaySnapshotRef.current.respiration,
          arrhythmia: displaySnapshotRef.current.arrhythmia,
        },
        nowT,
      );
      // vitalSignsRef.current = salida del motor (pre-filtro de display);
      // displaySnapshotRef = lo que la UI muestra. La divergencia sostenida
      // entre ambos es un incidente de integridad, no un suavizado legítimo.
      integrityRef.current.auditDisplayEngineDelta(
        {
          spo2: displaySnapshotRef.current.spo2,
          bloodPressure: displaySnapshotRef.current.bloodPressure,
          respiration: displaySnapshotRef.current.respiration,
        },
        {
          spo2: vitals.spo2,
          bloodPressure: vitals.bloodPressure,
          respiration: vitals.respiration,
        },
        nowT,
      );

      const uiDue = nowT - lastVitalsPushRef.current >= VITALS_PUSH_THROTTLE_MS;
      if (uiDue) {
        lastVitalsPushRef.current = nowT;
        setVitalSigns(displaySnapshotRef.current);
      }

      if (
        fullVitalsReady &&
        heartBeatResult.rrData &&
        heartBeatResult.rrData.intervals.length >= 2 &&
        heartBeatResult.confidence > VITAL_THRESHOLDS.ROUTER.ARRHYTHMIA_MIN_CONF &&
        vitals.heartRate.status === 'VALID' && vitals.arrhythmia.status === 'VALID'
      ) {
        const arrhythmiaStatus = vitals.arrhythmia.value?.status ?? '';
        if (arrhythmiaStatus) {
          lastArrhythmiaData.current = vitals.lastArrhythmiaData || null;

          const isArrhythmiaDetected = arrhythmiaStatus.includes("ARRITMIA DETECTADA");
          if (isArrhythmiaDetected !== arrhythmiaDetectedRef.current) {
            arrhythmiaDetectedRef.current = isArrhythmiaDetected;

            if (isArrhythmiaDetected && !isLocalLabCapture?.()) {
              triggerArrhythmiaHaptic().catch(() => undefined);
              toast({
                title: "⚠️ Arritmia detectada",
                description: `Latido irregular #${vitals.arrhythmia.value?.count ?? 0}`,
                variant: "destructive",
                duration: 4000
              });
            }
          }
        }
      }
    }
    return stage;
  }, [
    measurementLatchRef, stabilizationRef, displayFilterRef, bpmSanityRef, integrityRef, integrityNotifiedRef,
    onOpticalSignalVerified,
    isLocalLabCapture,
    processHeartBeat,
    processVitalSigns,
    cameraHintsRef,
    resetFingerContactSession,
    breakSignalSegment,
    ppgMeterRef,
    getIntegritySnapshot,
  ]);

  return {
    // State outputs
    vitalSigns,
    setVitalSigns,
    beatMarker,
    rrIntervals,
    currentDiagnostics,

    // Refs for save
    vitalSignsRef,
    totalBeatsRef,
    rhythmWindowsRef,
    lastArrhythmiaData,
    motionArtifactFramesRef,
    saturationFramesRef,
    underexposedFramesRef,
    artifactCheckFramesRef,
    isMonitoringRef,

    // Sanity state
    sanityProfileId,

    // Callbacks
    handleSignalRealtime,
    getIntegritySnapshot,

    resetSessionRefs,
    markFrameGap,
  };
}

