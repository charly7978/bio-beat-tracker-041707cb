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
import { bpmFromEmittedRr } from '@/lib/measurement/peakEmitPolicy';
import {
  createStabilizationState,
  updateStabilization,
  type StabilizationStage,
} from '@/lib/measurement/signalStabilization';
import { VitalDisplayFilter } from '@/lib/measurement/displaySmoothing';
import { BeatVerifiedReadiness, type BeatEvidenceSample } from '@/lib/measurement/beatVerifiedReadiness';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { VitalsSanityChecker } from '@/lib/sanity/vitalsSanity';
import { IntegritySentinel } from '@/lib/sanity/integritySentinel';
import type { IntegrityIncidentType, IntegritySnapshot } from '@/lib/sanity/integritySentinel';
import {
  getActiveProfileId,
  getCustomOverrides,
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
  UNSTABLE_ZERO_THRESHOLD_FRAMES: UNSTABLE_ZERO_THRESHOLD,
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
  const [heartbeatSignal, setHeartbeatSignal] = useState(0);
  const [beatMarker, setBeatMarker] = useState(0);
  const [rrIntervals, setRRIntervals] = useState<number[]>([]);
  const [currentDiagnostics, setCurrentDiagnostics] = useState<Record<string, unknown> | null>(null);


  // Refs de sesión compartidos
  const vitalSignsRef = useRef<VitalSignsResult>(vitalSigns);
  const totalBeatsRef = useRef(0);
  const arrhythmiaBeatsRef = useRef(0);
  const lastArrhythmiaCountForBeatsRef = useRef(0);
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
  const unstableFrameCounter = useRef<number>(0);
  const measurementLatchRef = useRef(createMeasurementSessionLatch());
  const lastRrSnapshotRef = useRef<{ intervals: number[]; lastPeakTime: number | null } | null>(null);
  const lastGoodBpmRef = useRef(0);
  const lastBpmSeenAtRef = useRef(0);
  const signalGapSinceRef = useRef(-1);
  const signalGapClearedRef = useRef(false);
  const prevHasUsableContactRef = useRef(false);
  const contactStartedAtRef = useRef(0);
  // Bucle cerrado de presión: veredicto canónico + anti-rebote del háptico.
  const pressureVerdictRef = useRef<PressureVerdict>('NONE');
  const pressureNoneSinceRef = useRef(0);
  const lastPressureHapticAtRef = useRef(0);
  const lastContactSeenAtRef = useRef(0);
  const noContactSessionFramesRef = useRef(0);
  const displayFilterRef = useRef(new VitalDisplayFilter());
  const displaySnapshotRef = useRef(vitalSigns);
  const lastHrFilterInputRef = useRef('');
  // Latch de estabilización de adquisición: hasta que la señal estabiliza
  // (acquisitionStage READY) no se publica el número de HR (evita BPM errático
  // mientras la cámara/AE y el contacto se asientan). Una vez estabilizado, se
  // mantiene durante toda la sesión de contacto.
  const acqReadyLatchRef = useRef(false);
  /** Etapa que se PUBLICA a la interfaz (criterio de convergencia); única para todas las pantallas. */
  const publishedStageRef = useRef<StabilizationStage>('SEARCHING');
  const stabilizationRef = useRef(createStabilizationState());
  // Verificación de señal lista por latido, EN SOMBRA: solo observa. Se publica
  // en el diagnóstico y en el grabador; no decide pantalla, estado ni cierre.
  const beatReadinessRef = useRef<BeatVerifiedReadiness | null>(null);
  if (beatReadinessRef.current === null) beatReadinessRef.current = new BeatVerifiedReadiness();
  const beatEvidenceSampleRef = useRef<BeatEvidenceSample>({
    timestampMs: 0, hasContact: false, opticsValid: false, epoch: -1, lastPeakMs: 0, pulseQuality: false,
  });

  // Throttle timers
  const lastHrPushRef = useRef(0);
  const lastVitalsPushRef = useRef(0);
  const lastSignalPushRef = useRef(0);
  const lastRrPushRef = useRef(0);
  const lastDiagPushRef = useRef(0);
  const beatMarkerTimerRef = useRef<number | null>(null);

  // App Integrity Sentinel: observa timestamps, ciclos del motor y display.
  // Solo registra incidentes — no altera señal ni gates.
  const integrityRef = useRef(new IntegritySentinel());
  // Episodios de integridad ya avisados al usuario (clave tipo:sujeto:firstSeenAt).
  const integrityNotifiedRef = useRef(new Set<string>());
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
  }, []);

  // Sanity checker
  const [sanityProfileId, setSanityProfileId] = useState<string>(() => getActiveProfileId());
  const [customJSON, setCustomJSON] = useState<string>(() => {
    const o = getCustomOverrides();
    return Object.keys(o).length ? JSON.stringify(o, null, 2) : "";
  });
  const bpmSanityRef = useRef<VitalsSanityChecker>(
    new VitalsSanityChecker({
      ...resolveProfile(getActiveProfileId()).effective,
      onVerdict: (sample, verdict, win) => {
        if (!isLocalLabCapture?.()) recordAuditVerdict(sample, verdict, win);
      },
    })
  );
  // El verificador de cordura espera muestras POR LATIDO (~30 muestras ≈ 30 s),
  // no por frame. `bpmLive` sólo cambia cuando entra un RR nuevo, así que sin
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

  const applyLiveDisplaySmooth = useCallback((vitals: VitalSignsResult): VitalSignsResult => {
    const shown = displayFilterRef.current.update(vitals);
    displaySnapshotRef.current = shown;
    return shown;
  }, []);

  const resetFingerContactSession = useCallback(() => {
    processHeartBeat.reset();
    measurementLatchRef.current = createMeasurementSessionLatch();
    lastGoodBpmRef.current = 0;
    lastBpmSeenAtRef.current = 0;
    lastRrSnapshotRef.current = null;
    unstableFrameCounter.current = 0;
    contactStartedAtRef.current = 0;
    lastContactSeenAtRef.current = 0;
    pressureVerdictRef.current = 'NONE';
    pressureNoneSinceRef.current = 0;
    lastPressureHapticAtRef.current = 0;
    acqReadyLatchRef.current = false;
    publishedStageRef.current = 'SEARCHING';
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
    lastSignalPushRef.current = 0;
    lastDiagPushRef.current = 0;
    morphologyBatchRef.current = [];
    morphologyStreamActiveRef.current = false;
    processVitalSigns.resetMorphologyWindow();
    processVitalSigns.resetRespirationWindow();
    ppgMeterRef?.current?.clearBuffer();

  }, [processHeartBeat, processVitalSigns, ppgMeterRef]);


  const resetSessionRefs = useCallback(() => {
    displayFilterRef.current.reset();
    lastHrFilterInputRef.current = '';
    totalBeatsRef.current = 0;
    arrhythmiaBeatsRef.current = 0;
    lastArrhythmiaCountForBeatsRef.current = 0;
    unstableFrameCounter.current = 0;
    measurementLatchRef.current = createMeasurementSessionLatch();
    lastGoodBpmRef.current = 0;
    lastBpmSeenAtRef.current = 0;
    signalGapSinceRef.current = -1;
    signalGapClearedRef.current = false;
    prevHasUsableContactRef.current = false;
    noContactSessionFramesRef.current = 0;
    lastRrSnapshotRef.current = null;
    motionArtifactFramesRef.current = 0;
    saturationFramesRef.current = 0;
    underexposedFramesRef.current = 0;
    artifactCheckFramesRef.current = 0;
    bpmSanityRef.current.reset();
    lastSanitySampleRef.current = { peakTime: -1, bpm: -1 };
    sanityErrorRef.current = null;
    lastArrhythmiaData.current = null;
    arrhythmiaDetectedRef.current = false;
    morphologyBatchRef.current = [];
    morphologyStreamActiveRef.current = false;
    processVitalSigns.resetMorphologyWindow();
    processVitalSigns.resetRespirationWindow();
    ppgMeterRef?.current?.clearBuffer();
    integrityRef.current.reset();
    integrityNotifiedRef.current.clear();

  }, [processVitalSigns, ppgMeterRef]);

  /**
   * Corte de segmento de señal (el procesador reinició sus filtros): las
   * ventanas que no pueden cruzar el corte se vacían, pero los valores ya
   * medidos, el enganche de sesión y la estabilización se conservan.
   */
  const breakSignalSegment = useCallback(() => {
    processHeartBeat.breakSegment();
    lastRrSnapshotRef.current = null;
    lastSanitySampleRef.current = { peakTime: -1, bpm: -1 };
    morphologyBatchRef.current = [];
    morphologyStreamActiveRef.current = false;
    processVitalSigns.resetMorphologyWindow();
    processVitalSigns.resetRespirationWindow();
    ppgMeterRef?.current?.markSignalGap();
  }, [processHeartBeat, processVitalSigns, ppgMeterRef]);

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
    lastRrSnapshotRef.current = null;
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
  }, [breakSignalSegment]);

  const acquisitionEpochRef = useRef<number | null>(null);
  /** Hay una sesión de contacto abierta que todavía no se dio por terminada. */
  const contactSessionOpenRef = useRef(false);
  const handleSignalRealtime = useCallback((lastSignal: ProcessedSignal) => {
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
    if (
      !hasUsableContact &&
      contactSessionOpenRef.current &&
      contactSessionExpired(lastContactSeenAtRef.current, nowT)
    ) {
      contactSessionOpenRef.current = false;
      resetFingerContactSession();
    }
    if (hasUsableContact) {
      contactSessionOpenRef.current = true;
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
    const rawSqi =
      (diag && typeof diag === 'object' && diag.sqm && typeof diag.sqm.sqi === 'number'
        ? diag.sqm.sqi
        : lastSignal.quality) || 0;

    // Los cruces reales por cero son muestras PPG legítimas; jamás los
    // reemplazamos por la muestra anterior. Las ventanas físicamente inválidas
    // se excluyen por estado del frame, no por su amplitud numérica.
    const statusForHeartbeat = typeof diag?.status === 'string' ? diag.status : '';
    const sampleValid =
      diag?.continuity?.valid !== false &&
      hasUsableContact &&
      Number.isFinite(signalValue) &&
      !lastSignal.motionArtifact &&
      statusForHeartbeat !== 'SATURATED' &&
      statusForHeartbeat !== 'UNDEREXPOSED' &&
      statusForHeartbeat !== 'LOW_FPS' &&
      statusForHeartbeat !== 'NO_FINGER';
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

    const mergedDiag =
      diag && typeof diag === 'object'
        ? { ...diag, peakDetection: heartBeatResult.ensembleDiagnostics }
        : { peakDetection: heartBeatResult.ensembleDiagnostics };
    // El push del diag se hace MÁS ABAJO, tras sobreescribir el stage/progress de
    // estabilización con el criterio REAL por convergencia (necesita bpmLive).

    const bpmForLatch =
      heartBeatResult.bpm > 0
        ? heartBeatResult.bpm
        : hasUsableContact
          ? lastGoodBpmRef.current
          : 0;
    if (bpmForLatch > 0 && hasUsableContact) lastGoodBpmRef.current = bpmForLatch;

    measurementLatchRef.current = updateMeasurementSessionLatch(
      measurementLatchRef.current,
      hasUsableContact,
      bpmForLatch,
      rawSqi,
      nowT,
      heartBeatResult.isPeak,
    );
    const latchPeakMs = measurementLatchRef.current.lastPeakMs;
    const peakRecent =
      fingerConfirmed &&
      latchPeakMs > 0 &&
      nowT - latchPeakMs < SESSION_LATCH.MAX_PEAK_GAP_MS;

    const rrForBpm = heartBeatResult.rrData?.intervals ?? [];
    const bpmFromRr =
      rrForBpm.length >= 1 ? bpmFromEmittedRr(rrForBpm) : 0;
    const bpmProcessor =
      heartBeatResult.bpm >= VITAL_THRESHOLDS.HR.MIN &&
      heartBeatResult.bpm <= VITAL_THRESHOLDS.HR.MAX
        ? heartBeatResult.bpm
        : 0;
    const bpmLive =
      fingerConfirmed && (bpmProcessor > 0 || bpmFromRr > 0)
        ? bpmProcessor > 0
          ? bpmProcessor
          : bpmFromRr
        : 0;

    if (bpmLive > 0) {
      lastGoodBpmRef.current = bpmLive;
      lastBpmSeenAtRef.current = nowT;
    }

    const bpmOut =
      hasUsableContact && fingerConfirmed && bpmLive > 0 ? bpmLive : 0;

    // ESTABILIZACIÓN POR CONVERGENCIA (criterio REAL, reemplaza el warm-up fijo).
    // La señal está estable cuando la LECTURA DE HR convergió (dejó de moverse) y
    // la calidad se sostiene — el tiempo lo dicta la señal, no un reloj. Robusto a
    // arritmia: usa el BPM suavizado (la frecuencia media se asienta). Solo aquí se
    // revela la onda y el número.
    const stab = updateStabilization(stabilizationRef.current, {
      hasContact: hasUsableContact,
      bpm: bpmLive,
      sqi: sampleValid ? rawSqi : 0,
      perfusionIndex: lastSignal.perfusionIndex ?? 0,
      periodicity: typeof sqm.periodicity === 'number' ? sqm.periodicity : 0,
      motionScore: typeof sqm.motionScore === 'number' ? sqm.motionScore : 0,
      confirmedRrCount: rrForBpm.length,
      nowMs: nowT,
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
      hasUsableContact: hasUsableContact && fingerConfirmed,
    });
    const bpmDisplay = acqStabilized ? (bpmOut > 0 ? bpmOut : bpmHeld) : 0;

    // Sobreescribe el stage/progress del diag con el criterio REAL de convergencia
    // (la UI revela la onda con ESTO, no con el warm-up por tiempo del procesador).
    const status = typeof diag?.status === 'string' ? diag.status : '';
    const staleStatus = status === 'SATURATED' || status === 'UNDEREXPOSED' ||
      status === 'LOW_FPS' || status === 'MOTION_ARTIFACT';
    const previewQualityReady =
      rawSqi >= VITAL_THRESHOLDS.STABILIZATION.MIN_SQI &&
      (lastSignal.perfusionIndex ?? 0) >= VITAL_THRESHOLDS.STABILIZATION.MIN_PI &&
      (typeof sqm.periodicity === 'number' ? sqm.periodicity : 0) >= VITAL_THRESHOLDS.STABILIZATION.MIN_PERIODICITY &&
      (typeof sqm.motionScore === 'number' ? sqm.motionScore : Infinity) <= VITAL_THRESHOLDS.STABILIZATION.MAX_MOTION;
    // Mismo cuadro, mismo reloj de muestra que el detector de latidos.
    const beatSample = beatEvidenceSampleRef.current;
    beatSample.timestampMs = frameTimeMs;
    beatSample.hasContact = hasUsableContact;
    beatSample.opticsValid = sampleValid;
    beatSample.epoch = typeof epoch === 'number' ? epoch : -1;
    beatSample.lastPeakMs = heartBeatResult.rrData?.lastPeakTime ?? 0;
    beatSample.pulseQuality = previewQualityReady;
    const verifiedReading = beatReadinessRef.current!.observe(beatSample);
    const opticalSignalVerified = diag?.continuity?.valid === true && sampleValid && !staleStatus &&
      contactState === 'STABLE_CONTACT' && stab.stage === 'READY' && previewQualityReady;
    const md = mergedDiag as Record<string, unknown>;
    publishedStageRef.current = hasUsableContact ? stab.stage : 'SEARCHING';
    md.acquisitionStage = publishedStageRef.current;
    md.acquisitionProgress = stab.progress;
    md.stabilizationReason = stab.reason;
    md.opticalSignalVerified = opticalSignalVerified;
    if (opticalSignalVerified) onOpticalSignalVerified?.(epoch);
    if (nowT - lastDiagPushRef.current >= DIAG_PUSH_THROTTLE_MS) {
      lastDiagPushRef.current = nowT;
      const integritySnapshot = getIntegritySnapshot();
      md.integrity = integritySnapshot;
      md.verifiedReadiness = {
        state: verifiedReading.state,
        evidence: verifiedReading.evidence,
        usefulMs: verifiedReading.usefulMs,
        expectedPeriodMs: verifiedReading.expectedPeriodMs,
      };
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
      setCurrentDiagnostics(mergedDiag);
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
      vitalsDspReady: vitalsDspReady && !diag?.continuity?.transferActive,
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
        acqStabilized && contactState === 'STABLE_CONTACT' && bpmLive > 0 && hrReady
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

    // Limpieza INMEDIATA del BPM ante NO_CONTACT inequívoco: evita el "BPM sin
    // dedo" fantasma que persistía mientras el contador de inestabilidad llegaba
    // a su umbral (~2 s) tras retirar el dedo. Solo dispara con NO_CONTACT (no con
    // UNSTABLE), así no afecta la tolerancia a artefactos breves con el dedo puesto.
    // Resetea también el ref del EMA para que el valor caiga a 0 sin decaer.
    if (
      !hasUsableContact &&
      contactState === 'NO_CONTACT' &&
      nowT - lastHrPushRef.current >= HR_PUSH_THROTTLE_MS &&
      vitalSignsRef.current.heartRate.value !== 0
    ) {
      lastHrPushRef.current = nowT;
      displayFilterRef.current.reset(['heartRate']);
      lastHrFilterInputRef.current = '';
      const heartRate = { ...vitalSignsRef.current.heartRate, value: 0, status: 'NO_VALID_SIGNAL' as const };
      vitalSignsRef.current = { ...vitalSignsRef.current, heartRate };
      displaySnapshotRef.current = { ...displaySnapshotRef.current, heartRate };
      setVitalSigns(displaySnapshotRef.current);
    }

    if (hrReady && bpmOut > 0) {
      unstableFrameCounter.current = 0;
      if (bpmLive > 0) {
        // Nueva observación = nuevo latido (peakTime cambia) o BPM distinto.
        // Entre latidos el BPM es constante por diseño; muestrear por frame lo
        // haría parecer un stream "congelado".
        const peakTime = heartBeatResult.rrData?.lastPeakTime ?? 0;
        const lastSample = lastSanitySampleRef.current;
        if (peakTime !== lastSample.peakTime || bpmLive !== lastSample.bpm) {
          lastSanitySampleRef.current = { peakTime, bpm: bpmLive };
          const verdict = bpmSanityRef.current.push(bpmLive);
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
      }
    } else {
      if (!hasUsableContact) {
        unstableFrameCounter.current++;
      } else if (bpmOut <= 0) {
        unstableFrameCounter.current = Math.min(
          unstableFrameCounter.current + 1,
          UNSTABLE_ZERO_THRESHOLD,
        );
        if (
          hasUsableContact &&
          unstableFrameCounter.current === STALE_PEAK_REACQUIRE_FRAMES
        ) {
          processHeartBeat.reacquirePeaks(nowT);
        }
        const STALE_FINGER_NO_BPM = VITAL_THRESHOLDS.CONTACT.STALE_NO_BPM_FRAMES;
        if (
          hasUsableContact &&
          unstableFrameCounter.current === STALE_FINGER_NO_BPM
        ) {
          processHeartBeat.reacquirePeaks(nowT);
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
      } else {
        unstableFrameCounter.current = Math.max(0, unstableFrameCounter.current - 2);
      }
      if (unstableFrameCounter.current >= UNSTABLE_ZERO_THRESHOLD && !hasUsableContact) {
        vitalSignsFrameCounter.current = 0;
        setBeatMarker(0);
        setRRIntervals([]);
        arrhythmiaDetectedRef.current = false;
        measurementLatchRef.current = createMeasurementSessionLatch();
        lastGoodBpmRef.current = 0;
        lastRrSnapshotRef.current = null;
        displayFilterRef.current.reset();
        lastHrFilterInputRef.current = '';
        const raw: VitalSignsResult = {
          ...vitalSignsRef.current,
          heartRate: { ...vitalSignsRef.current.heartRate, value: 0, status: 'NO_VALID_SIGNAL' },
          spo2: { ...vitalSignsRef.current.spo2, value: 0, status: 'NO_VALID_SIGNAL' },
          bloodPressure: { ...vitalSignsRef.current.bloodPressure, value: { systolic: 0, diastolic: 0 }, status: 'NO_VALID_SIGNAL' },
          arrhythmia: { ...vitalSignsRef.current.arrhythmia, value: { count: 0, status: 'NORMAL' } },
          signalQuality: 0,
        };
        vitalSignsRef.current = raw;
        displaySnapshotRef.current = raw;
        setVitalSigns(raw);
      }
    }

    if (
      hasUsableContact &&
      heartBeatResult.rrData &&
      heartBeatResult.rrData.intervals.length >= 2
    ) {
      lastRrSnapshotRef.current = heartBeatResult.rrData;
    } else if (!hasUsableContact) {
      lastRrSnapshotRef.current = null;
    }

    const emittedPeak = hasUsableContact && heartBeatResult.isPeak;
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
      acquisitionStage: hasUsableContact ? stab.stage : 'SEARCHING',
      acquisitionProgress: stab.progress,
      previewOptics: diag?.previewOptics,
      contactState,
      isFingerDetected: fingerConfirmed,
      updatedAtMs: nowT,
    });
    ppgMeterRef?.current?.updatePreviewSignal(
      opticalSignalVerified,
      emittedPeak,
      nowT,
      heartBeatResult.rrData?.lastPeakTime,
    );

    if (emittedPeak) {
      setBeatMarker(1);
      if (beatMarkerTimerRef.current) window.clearTimeout(beatMarkerTimerRef.current);
      beatMarkerTimerRef.current = window.setTimeout(() => {
        setBeatMarker(0);
        beatMarkerTimerRef.current = null;
      }, VITAL_THRESHOLDS.ROUTER.BEAT_MARKER_MS);
    }

    if (emittedPeak) {
      totalBeatsRef.current++;
      const currentArrCount = vitalSignsRef.current.arrhythmia.value?.count ?? 0;
      if (currentArrCount > lastArrhythmiaCountForBeatsRef.current) {
        arrhythmiaBeatsRef.current++;
        lastArrhythmiaCountForBeatsRef.current = currentArrCount;
      }
    }

    if (
      emittedPeak &&
      heartBeatResult.rrData?.intervals &&
      heartBeatResult.rrData.intervals.length > 0 &&
      nowT - lastRrPushRef.current >= RR_PUSH_THROTTLE_MS
    ) {
      lastRrPushRef.current = nowT;
      setRRIntervals(heartBeatResult.rrData.intervals.slice(-5));
    }

    // Un traspaso regional prueba pulso R/G, pero no certifica que sus
    // coeficientes cromáticos sean comparables para SpO2/PA/glucosa.
    if (!vitalsDspReady || diag?.continuity?.transferActive) {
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
      return;
    }

    vitalSignsFrameCounter.current++;

    const dspDue = vitalSignsFrameCounter.current >= VITALS_PROCESS_EVERY_N_FRAMES;
    if (dspDue) {
      vitalSignsFrameCounter.current = 0;
      const rgbStats = processVitalSigns.getRGBStats();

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

      if (rgbStats.redDC > 0 && rgbStats.greenDC > 0) {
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

      const rrForVitals =
        fullVitalsReady &&
        heartBeatResult.rrData &&
        heartBeatResult.rrData.intervals.length >= 2
          ? { ...heartBeatResult.rrData, timestampNow: nowT }
          : fullVitalsReady &&
              lastRrSnapshotRef.current &&
              lastRrSnapshotRef.current.intervals.length >= 2
            ? { ...lastRrSnapshotRef.current, timestampNow: nowT }
            : undefined;

      // Extraer canales del banco de filtros especializado (PPGSignalSplitter)
      const splitterChannels = {
        morphologyFiltered: lastSignal.morphologyFiltered,
        respirationFiltered: lastSignal.respirationFiltered,
        arrhythmiaFiltered: lastSignal.arrhythmiaFiltered,
        spo2Channels: lastSignal.spo2Channels,
      };

      const effectiveBpm = bpmOut || lastGoodBpmRef.current;
      const morphologyBatch = morphologyBatchRef.current;
      morphologyBatchRef.current = [];

      const vitals = processVitalSigns.processSignal(
        lastSignal.filteredValue,
        rawSqi || lastSignal.quality || 0,
        effectiveBpm,
        rrForVitals,
        lastSignal.perfusionIndex,
        enrichedSqm,
        lastSignal.morphologyValue ?? lastSignal.filteredValue,
        splitterChannels,
        lastSignal.accelRespiration,
        morphologyBatch,
        lastSignal.timestamp
      );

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
        vitals.heartRate.status === 'VALID'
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
  }, [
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



  // Conectar isMonitoringRef externamente
  const setIsMonitoringRef = useCallback((val: boolean) => {
    isMonitoringRef.current = val;
  }, []);

  return {
    // State outputs
    vitalSigns,
    setVitalSigns,
    heartbeatSignal,
    setHeartbeatSignal,
    beatMarker,
    setBeatMarker,
    rrIntervals,
    setRRIntervals,
    currentDiagnostics,
    setCurrentDiagnostics,


    // Refs for save
    vitalSignsRef,
    totalBeatsRef,
    arrhythmiaBeatsRef,
    lastArrhythmiaData,
    motionArtifactFramesRef,
    saturationFramesRef,
    underexposedFramesRef,
    artifactCheckFramesRef,
    isMonitoringRef: isMonitoringRef,

    // Sanity state
    sanityProfileId,
    setSanityProfileId,
    customJSON,
    setCustomJSON,

    // Callbacks
    handleSignalRealtime,
    getIntegritySnapshot,

    resetFingerContactSession,
    resetSessionRefs,
    markFrameGap,
    setIsMonitoringRef,
    bpmSanityRef,
    applyLiveDisplaySmooth,
    publishedStageRef,
    beatReadinessRef,
  };
}

