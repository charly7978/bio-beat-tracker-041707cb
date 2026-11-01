import { useState, useRef, useCallback, useEffect } from 'react';
import type { ProcessedSignal, ContactState, FingerPlacementMode } from '@/types/signal';
import type { VitalSignsResult, RGBData } from '@/modules/vital-signs/VitalSignsProcessor';
import type { SignalQualityMetrics } from '@/types/measurements';
import type { CameraRuntimeHints } from '@/lib/device/cameraDeviceProfile';
import type { NexusBpObservation } from '@/lib/vitals/nexusFusionCore';
import type { BPNexusMeta } from '@/modules/vital-signs/BloodPressureProcessor';

import { SignalQualityIndex } from '@/modules/signal-quality/SignalQualityIndex';
import {
  createMeasurementSessionLatch,
  SESSION_LATCH,
  updateMeasurementSessionLatch,
} from '@/lib/measurement/measurementSessionLatch';
import {
  createElasticSessionState,
  updateElasticSession,
  type ElasticSessionState,
} from '@/lib/measurement/elasticSessionLatch';
import {
  createBreathGateState,
  updateBreathGate,
  type BreathGateState,
} from '@/lib/measurement/breathGate';
import { TremorCanceller } from '@/lib/tremor/tremorCancel';
import { evaluateMeasurementReadiness } from '@/lib/measurement/measurementReadiness';
import { bpmFromEmittedRr } from '@/lib/measurement/peakEmitPolicy';
import {
  createStabilizationState,
  updateStabilization,
} from '@/lib/measurement/signalStabilization';
import {
  DISPLAY_SMOOTH_ALPHAS,
  smoothDisplayPair,
  smoothDisplayValue,
} from '@/lib/measurement/displaySmoothing';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { VitalsSanityChecker } from '@/lib/sanity/vitalsSanity';
import {
  getActiveProfileId,
  resolveProfile,
} from '@/lib/sanity/sanityProfiles';
import { recordVerdict as recordAuditVerdict } from '@/lib/sanity/sanityAuditLog';
import { toast } from '@/hooks/use-toast';
import { triggerArrhythmiaHaptic } from '@/utils/haptics';
import { logWarn } from '@/utils/logger';

/**
 * Observación cross-site (cara→dedo) lista para entrar a la fusión de PA,
 * junto con la coherencia con la que fue emitida.
 */
export interface NexusObservationPayload {
  observation: NexusBpObservation;
  meta: Omit<BPNexusMeta, 'sourcesUsed'>;
}

interface HeartBeatProcessorAPI {
  processSignal: (
    value: number,
    contactState: ContactState,
    timestamp?: number,
    fingerConfirmed?: boolean,
    ppgQuality?: { sqi: number; perfusionIndex?: number; motionScore?: number },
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
    /**
     * Respiración del acelerómetro (modalidad ACC de la Smart Fusion, Karlen
     * 2013) — pre-estimada en el procesador porque vive con el listener
     * DeviceMotion; se propaga aquí para que llegue a VitalSignsProcessor.
     */
    accelRespiration?: { rpm: number; quality: number },
  ) => VitalSignsResult;
  setPlacementMode: (mode: FingerPlacementMode) => void;
  setRGBData: (data: RGBData) => void;
  /**
   * Puente NEXUS τ: entrega (o limpia con `null`) la observación de tránsito
   * cara→dedo que la próxima estimación de PA usará como evidencia propia.
   */
  setNexusCrossSiteObservation?: (
    observation: NexusBpObservation | null,
    meta: Omit<BPNexusMeta, 'sourcesUsed'> | null,
  ) => void;
  getRGBStats: () => { redAC: number; redDC: number; greenAC: number; greenDC: number; blueAC?: number; blueDC?: number; rgRatio: number; ratioOfRatios: number };
}

interface UseSignalRouterInput {
  processHeartBeat: HeartBeatProcessorAPI;
  processVitalSigns: VitalSignsProcessorAPI;
  cameraHintsRef: React.MutableRefObject<CameraRuntimeHints>;
  ppgMeterRef?: React.RefObject<import('@/components/PPGSignalMeter').PPGSignalMeterHandle | null>;
  /**
   * NEXUS (opcional): extensión de la señal en caliente — el motor dual
   * OBSERVA el canal del sitio distal; jamás muta el pipeline clínico.
   */
  realtimeExtraRef?: React.MutableRefObject<((signal: ProcessedSignal) => void) | null>;
  /**
   * Puente directo τ→PA (opcional): cuando el orquestador ya tiene la API de
   * signos vitales, el router la usa para entregar la observación sin passar
   * por `processVitalSigns` (desacopla el buzón del shape del callback).
   */
  setNexusCrossSiteObservation?: (
    observation: NexusBpObservation | null,
    meta: Omit<BPNexusMeta, 'sourcesUsed'> | null,
  ) => void;
  /**
   * NEXUS (opcional): buzón de la última observación cross-site publicada por el
   * motor dual. El router la retira y la entrega al motor de PA una sola vez
   * (take-and-clear); ningún otro consumidor la lee.
   */
  nexusObservationRef?: React.MutableRefObject<NexusObservationPayload | null>;
}

// Frame-gates de contacto y throttles/cadencia DSP — fuente única en VITAL_THRESHOLDS.
// A scope de módulo: react-hooks los reconoce como constantes estables (no deps).
const {
  UNSTABLE_ZERO_THRESHOLD_FRAMES: UNSTABLE_ZERO_THRESHOLD,
  SESSION_RESET_FRAMES: NO_CONTACT_SESSION_RESET_FRAMES,
  REGAIN_RESET_MIN_FRAMES: CONTACT_REGAIN_RESET_MIN_FRAMES,
  STALE_PEAK_REACQUIRE_FRAMES,
} = VITAL_THRESHOLDS.CONTACT;
const {
  HR_PUSH_THROTTLE_MS,
  VITALS_PUSH_THROTTLE_MS,
  RR_PUSH_THROTTLE_MS,
  DIAG_PUSH_THROTTLE_MS,
  VITALS_PROCESS_EVERY_N_FRAMES,
} = VITAL_THRESHOLDS.ROUTER;

export function useSignalRouter({ processHeartBeat, processVitalSigns, cameraHintsRef, ppgMeterRef, realtimeExtraRef, nexusObservationRef, setNexusCrossSiteObservation }: UseSignalRouterInput) {
  // Refs estables para evitar regeneración y desmontaje de callbacks de alta frecuencia
  const heartBeatApiRef = useRef(processHeartBeat);
  heartBeatApiRef.current = processHeartBeat;
  const vitalSignsApiRef = useRef(processVitalSigns);
  vitalSignsApiRef.current = processVitalSigns;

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
  const unstableFrameCounter = useRef<number>(0);
  const measurementLatchRef = useRef(createMeasurementSessionLatch());
  // AU-2 AURORA: memoria elástica — un micro-corte < TTL no destruye la sesión.
  const elasticSessionRef = useRef<ElasticSessionState>(createElasticSessionState());
  /** Momento (performance.now) de la última reanudación elástica (UI: "REANUDANDO…"). */
  const elasticResumeAtRef = useRef(0);
  // AU-4: respiro-gate — la inestabilidad sincronizada con respiración no rompe el latch.
  const breathGateRef = useRef<BreathGateState>(createBreathGateState());
  /** Fase respiratoria más reciente conocida (0..1) o null si el módulo respira no la dio. */
  const lastBreathPhaseRef = useRef<number | null>(null);
  // AU-5: TREMOR-CANCEL en modo observación (no muta señal clínica).
  const tremorCancellerRef = useRef<TremorCanceller | null>(null);
  const tremorPpgPrevRef = useRef(0);
  const lastRrSnapshotRef = useRef<{ intervals: number[]; lastPeakTime: number | null } | null>(null);
  const lastGoodBpmRef = useRef(0);
  const lastBpmSeenAtRef = useRef(0);
  const prevHasUsableContactRef = useRef(false);
  const noContactSessionFramesRef = useRef(0);
  const lastHbInputRef = useRef(0);
  const displayHrRef = useRef(0);
  const displaySpo2Ref = useRef(0);
  const displayBpRef = useRef({ systolic: 0, diastolic: 0 });
  // Latch de estabilización de adquisición: hasta que la señal estabiliza
  // (acquisitionStage READY) no se publica el número de HR (evita BPM errático
  // mientras la cámara/AE y el contacto se asientan). Una vez estabilizado, se
  // mantiene durante toda la sesión de contacto.
  const acqReadyLatchRef = useRef(false);
  const stabilizationRef = useRef(createStabilizationState());

  // Throttle timers
  const lastHrPushRef = useRef(0);
  const lastVitalsPushRef = useRef(0);
  const lastSignalPushRef = useRef(0);
  const lastHeartbeatPushRef = useRef(0);
  const lastRrPushRef = useRef(0);
  const lastDiagPushRef = useRef(0);
  const beatMarkerTimerRef = useRef<number | null>(null);

  // Sanity checker
  const [sanityProfileId] = useState<string>(() => getActiveProfileId());
  const bpmSanityRef = useRef<VitalsSanityChecker>(
    new VitalsSanityChecker({
      ...resolveProfile(getActiveProfileId()).effective,
      onVerdict: (sample, verdict, win) => {
        recordAuditVerdict(sample, verdict, win);
      },
    })
  );
  // Dedup de error de sanity: el ref es la única fuente de verdad (no hay UI que
  // renderice el mensaje; el aviso al usuario va por toast más abajo).
  const sanityErrorRef = useRef<string | null>(null);
  const sanityToastAtRef = useRef<number>(0);
  const isMonitoringRef = useRef(false);

  useEffect(() => {
    vitalSignsRef.current = vitalSigns;
  }, [vitalSigns]);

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
    const hr = vitals.heartRate.value ?? 0;
    const spo2 = typeof vitals.spo2.value === "number" ? vitals.spo2.value : 0;
    const sys = vitals.bloodPressure.value?.systolic ?? 0;
    const dia = vitals.bloodPressure.value?.diastolic ?? 0;

    displayHrRef.current = Math.round(
      smoothDisplayValue(displayHrRef.current, hr, DISPLAY_SMOOTH_ALPHAS.hr),
    );
    displaySpo2Ref.current = Math.round(
      smoothDisplayValue(displaySpo2Ref.current, spo2, DISPLAY_SMOOTH_ALPHAS.spo2),
    );
    displayBpRef.current = smoothDisplayPair(
      displayBpRef.current,
      { systolic: sys, diastolic: dia },
      DISPLAY_SMOOTH_ALPHAS.bp,
    );

    return {
      ...vitals,
      heartRate: { ...vitals.heartRate, value: displayHrRef.current },
      spo2: { ...vitals.spo2, value: displaySpo2Ref.current },
      bloodPressure: {
        ...vitals.bloodPressure,
        value: displayBpRef.current,
      },
    };
  }, []);

  const resetFingerContactSession = useCallback(() => {
    heartBeatApiRef.current.reset();
    measurementLatchRef.current = createMeasurementSessionLatch();
    elasticSessionRef.current = createElasticSessionState(); // AU-2: reset total ⇒ sin copia
    elasticResumeAtRef.current = 0;
    breathGateRef.current = createBreathGateState(); // AU-4
    tremorCancellerRef.current?.reset(); // AU-5
    lastGoodBpmRef.current = 0;
    lastBpmSeenAtRef.current = 0;
    lastRrSnapshotRef.current = null;
    unstableFrameCounter.current = 0;
    acqReadyLatchRef.current = false;
    stabilizationRef.current = createStabilizationState();
    setRRIntervals([]);
    setBeatMarker(0);
    if (beatMarkerTimerRef.current) {
      window.clearTimeout(beatMarkerTimerRef.current);
      beatMarkerTimerRef.current = null;
    }
    bpmSanityRef.current.reset();
    sanityErrorRef.current = null;
    displayHrRef.current = 0;
    displaySpo2Ref.current = 0;
    displayBpRef.current = { systolic: 0, diastolic: 0 };
    lastHbInputRef.current = 0;
    lastHrPushRef.current = 0;
    lastVitalsPushRef.current = 0;
    lastRrPushRef.current = 0;
    lastSignalPushRef.current = 0;
    lastDiagPushRef.current = 0;
    ppgMeterRef?.current?.clearBuffer();

  }, [ppgMeterRef]);


  const resetSessionRefs = useCallback(() => {
    totalBeatsRef.current = 0;
    arrhythmiaBeatsRef.current = 0;
    lastArrhythmiaCountForBeatsRef.current = 0;
    unstableFrameCounter.current = 0;
    measurementLatchRef.current = createMeasurementSessionLatch();
    elasticSessionRef.current = createElasticSessionState(); // AU-2
    elasticResumeAtRef.current = 0;
    breathGateRef.current = createBreathGateState(); // AU-4
    tremorCancellerRef.current?.reset(); // AU-5
    lastGoodBpmRef.current = 0;
    lastBpmSeenAtRef.current = 0;
    prevHasUsableContactRef.current = false;
    noContactSessionFramesRef.current = 0;
    lastRrSnapshotRef.current = null;
    motionArtifactFramesRef.current = 0;
    saturationFramesRef.current = 0;
    underexposedFramesRef.current = 0;
    artifactCheckFramesRef.current = 0;
    bpmSanityRef.current.reset();
    sanityErrorRef.current = null;
    lastArrhythmiaData.current = null;
    arrhythmiaDetectedRef.current = false;
    ppgMeterRef?.current?.clearBuffer();

  }, [ppgMeterRef]);

  const handleSignalRealtime = useCallback((lastSignal: ProcessedSignal) => {
    if (!isMonitoringRef.current) return;

    // ── NEXUS: extensión de la señal en caliente (solo-lectura) ──
    // El motor dual alimenta su canal distal con la señal filtrada que ya
    // produce el worker; un fallo de la extensión NUNCA detiene el routing
    // real del pipeline clínico (piel del observador, no del motor).
    const nexusExtra = realtimeExtraRef?.current;
    if (nexusExtra) {
      try {
        nexusExtra(lastSignal);
      } catch (nexusError) {
        logWarn('useSignalRouter', 'extensión NEXUS falló', nexusError);
      }
    }

    const signalValue = lastSignal.filteredValue;
    const contactState: ContactState =
      lastSignal.contactState ??
      (lastSignal.fingerDetected || lastSignal.faceDetected ? "UNSTABLE_CONTACT" : "NO_CONTACT");
    const diag = lastSignal.diagnostics;
    const placementMode =
      lastSignal.placementMode ??
      (diag && typeof diag === 'object' && typeof diag.placementMode === 'string'
        ? (diag.placementMode as FingerPlacementMode)
        : 'hybrid');
    heartBeatApiRef.current.setFingerPlacementMode(placementMode);
    vitalSignsApiRef.current.setPlacementMode(placementMode);
    const presenceConfirmed = !!lastSignal.fingerDetected || !!lastSignal.faceDetected;
    const nowT = performance.now();
    const hasUsableContact =
      presenceConfirmed && contactState !== 'NO_CONTACT';

    if (
      hasUsableContact &&
      !prevHasUsableContactRef.current &&
      noContactSessionFramesRef.current >= CONTACT_REGAIN_RESET_MIN_FRAMES
    ) {
      // AU-4: el respiro-gate decide si este "corte" era respiración — si fue
      // gated, no destruye la sesión (no llama resetFingerContactSession).
      const wasBreathGated = breathGateRef.current.consecutiveGated > 0;
      if (!wasBreathGated) resetFingerContactSession();
    }
    prevHasUsableContactRef.current = hasUsableContact;

    if (!hasUsableContact) {
      noContactSessionFramesRef.current += 1;
      if (noContactSessionFramesRef.current === NO_CONTACT_SESSION_RESET_FRAMES) {
        resetFingerContactSession();
      }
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

    // ── AU-4: respiro-gate — actualiza la fase respiratoria conocida ──
    // La respiración ACC llega pre-estimada en la señal ({rpm, quality}); la
    // fase la aproximamos con el acumulador de rpm (rpm/60 Hz → fase 0..1).
    if (lastSignal.accelRespiration && lastSignal.accelRespiration.quality > 0) {
      const rpm = lastSignal.accelRespiration.rpm;
      if (rpm > 0) {
        const prev = lastBreathPhaseRef.current ?? 0;
        lastBreathPhaseRef.current = (prev + rpm / 60 / 30) % 1; // 30 fps aprox
      }
    }
    const breathGate = updateBreathGate(breathGateRef.current, {
      instability: lastSignal.motionArtifact ? 0.8 : (contactState === 'UNSTABLE_CONTACT' ? 0.5 : 0),
      breathPhase: lastBreathPhaseRef.current,
    });
    breathGateRef.current = breathGate.state;

    // ── AU-5: TREMOR-CANCEL en modo observación ──
    // Perezoso: solo existe si hubo señal IMU alguna vez (accelRespiration ⇒
    // DeviceMotion vivo). NUNCA reemplaza la señal clínica: solo mide coherencia.
    if (!tremorCancellerRef.current && lastSignal.accelRespiration) {
      tremorCancellerRef.current = new TremorCanceller();
    }
    if (tremorCancellerRef.current) {
      try {
        // Referencia IMU proxy: la desviación de la señal filtrada ya integra
        // el temblor ópticamente; usamos |ΔPPG| como driver del identificador.
        const prevPpg = tremorPpgPrevRef.current;
        tremorPpgPrevRef.current = signalValue;
        if (prevPpg !== 0) {
          tremorCancellerRef.current.pushImu(Math.abs(signalValue - prevPpg));
        }
        tremorCancellerRef.current.process(signalValue);
      } catch (tremorError) {
        logWarn('useSignalRouter', 'TREMOR-CANCEL observación falló', tremorError);
      }
    }

    let hbInput = 0;
    if (presenceConfirmed) {
      if (Math.abs(signalValue) > 1e-7) {
        lastHbInputRef.current = signalValue;
        hbInput = signalValue;
      } else if (Math.abs(lastHbInputRef.current) > 1e-7) {
        hbInput = lastHbInputRef.current;
      }
    } else {
      lastHbInputRef.current = 0;
    }

    const heartBeatResult = heartBeatApiRef.current.processSignal(
      hbInput,
      contactState,
      nowT,
      presenceConfirmed,
      {
        sqi: rawSqi,
        perfusionIndex: lastSignal.perfusionIndex ?? 0,
        motionScore: typeof sqm.motionScore === 'number' ? sqm.motionScore : 0,
      },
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
    // ── AU-2 AURORA: memoria elástica alrededor del latch canónico ──
    // El latch de arriba sigue siendo LA fuente de verdad (ningún consumidor
    // cambia); la capa elástica solo ARCHIVA/RESTAURA su estado ante cortes.
    const elastic = updateElasticSession({
      state: elasticSessionRef.current,
      hasUsableContact,
      bpm: bpmForLatch,
      rawSqi,
      nowMs: nowT,
      isPeak: heartBeatResult.isPeak,
      updateLatch: updateMeasurementSessionLatch,
    });
    elasticSessionRef.current = elastic.state;
    if (elastic.resumed) {
      // Restaurar el latch canónico desde la copia elástica (reanudar, no reset).
      measurementLatchRef.current = { ...elastic.state.latch };
      elasticResumeAtRef.current = nowT;
    }
    const latchPeakMs = measurementLatchRef.current.lastPeakMs;
    const peakRecent =
      presenceConfirmed &&
      latchPeakMs > 0 &&
      nowT - latchPeakMs < SESSION_LATCH.MAX_PEAK_GAP_MS;

    const rrForBpm = heartBeatResult.rrData?.intervals ?? [];
    const bpmFromRr =
      rrForBpm.length >= 1 ? Math.round(bpmFromEmittedRr(rrForBpm)) : 0;
    const bpmProcessor =
      heartBeatResult.bpm >= VITAL_THRESHOLDS.HR.MIN &&
      heartBeatResult.bpm <= VITAL_THRESHOLDS.HR.MAX
        ? heartBeatResult.bpm
        : 0;
    const bpmLive =
      presenceConfirmed && (bpmProcessor > 0 || bpmFromRr > 0)
        ? bpmProcessor > 0
          ? bpmProcessor
          : bpmFromRr
        : 0;

    if (bpmLive > 0) {
      lastGoodBpmRef.current = bpmLive;
      lastBpmSeenAtRef.current = nowT;
    }

    const bpmOut =
      hasUsableContact && presenceConfirmed && bpmLive > 0 ? bpmLive : 0;

    // ESTABILIZACIÓN POR CONVERGENCIA (criterio REAL, reemplaza el warm-up fijo).
    // La señal está estable cuando la LECTURA DE HR convergió (dejó de moverse) y
    // la calidad se sostiene — el tiempo lo dicta la señal, no un reloj. Robusto a
    // arritmia: usa el BPM suavizado (la frecuencia media se asienta). Solo aquí se
    // revela la onda y el número.
    const stab = updateStabilization(stabilizationRef.current, {
      hasContact: hasUsableContact,
      bpm: bpmLive,
      sqi: rawSqi,
      perfusionIndex: lastSignal.perfusionIndex ?? 0,
      periodicity: typeof sqm.periodicity === 'number' ? sqm.periodicity : 0,
      motionScore: typeof sqm.motionScore === 'number' ? sqm.motionScore : 0,
      nowMs: nowT,
    });
    if (stab.stabilized) acqReadyLatchRef.current = true;
    const acqStabilized = acqReadyLatchRef.current;
    // Honesto: sin estabilización por convergencia NO hay lectura. La versión
    // anterior publicaba bpmLive pre-READY con estado WARMUP (fuga de número
    // no estabilizado a la UI). BPM en `--` hasta convergencia real.
    const bpmDisplay = acqStabilized ? bpmOut : 0;

    // Sobreescribe el stage/progress del diag con el criterio REAL de convergencia
    // (la UI revela la onda con ESTO, no con el warm-up por tiempo del procesador).
    const md = mergedDiag as Record<string, unknown>;
    md.acquisitionStage = hasUsableContact ? stab.stage : 'SEARCHING';
    md.acquisitionProgress = stab.progress;
    md.stabilizationReason = stab.reason;
    if (nowT - lastDiagPushRef.current >= DIAG_PUSH_THROTTLE_MS) {
      lastDiagPushRef.current = nowT;
      setCurrentDiagnostics(mergedDiag);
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

    const showWaveform = hasUsableContact;
    const displaySignal = showWaveform
      ? (heartBeatResult.filteredValue !== 0 ? heartBeatResult.filteredValue : signalValue)
      : 0;

    if (ppgMeterRef?.current) {
      ppgMeterRef.current.pushSignal(displaySignal, Date.now());
    }
    if (nowT - lastHeartbeatPushRef.current >= 100) {
      lastHeartbeatPushRef.current = nowT;
      setHeartbeatSignal(displaySignal);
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
      setVitalSigns(prev => {
        const next = {
          ...prev,
          heartRate: { ...prev.heartRate, value: bpmDisplay, status: hrStatus },
          signalQuality: sqRounded,
        };
        vitalSignsRef.current = next;
        return applyLiveDisplaySmooth(next);
      });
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
      displayHrRef.current = 0;
      setVitalSigns(prev => {
        const next = {
          ...prev,
          heartRate: { ...prev.heartRate, value: 0, status: 'NO_VALID_SIGNAL' as const },
        };
        vitalSignsRef.current = next;
        return next;
      });
    }

    if (hrReady && bpmOut > 0) {
      unstableFrameCounter.current = 0;
      if (bpmLive > 0) {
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
          heartBeatApiRef.current.reacquirePeaks(nowT);
        }
        const STALE_FINGER_NO_BPM = VITAL_THRESHOLDS.CONTACT.STALE_NO_BPM_FRAMES;
        if (
          hasUsableContact &&
          unstableFrameCounter.current === STALE_FINGER_NO_BPM
        ) {
          heartBeatApiRef.current.reacquirePeaks(nowT);
          setVitalSigns(prev => ({
            ...prev,
            spo2: { ...prev.spo2, value: 0, status: 'NO_VALID_SIGNAL' },
            bloodPressure: {
              ...prev.bloodPressure,
              value: { systolic: 0, diastolic: 0 },
              status: 'NO_VALID_SIGNAL',
            },
          }));
          vitalSignsRef.current = {
            ...vitalSignsRef.current,
            spo2: { ...vitalSignsRef.current.spo2, value: 0, status: 'NO_VALID_SIGNAL' },
            bloodPressure: {
              ...vitalSignsRef.current.bloodPressure,
              value: { systolic: 0, diastolic: 0 },
              status: 'NO_VALID_SIGNAL',
            },
          };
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
        setVitalSigns(prev => (
          prev.heartRate.value === 0 &&
          (prev.spo2.value == null || prev.spo2.value === 0) &&
          (prev.bloodPressure.value?.systolic ?? 0) === 0
            ? prev
            : {
                ...prev,
                heartRate: { ...prev.heartRate, value: 0, status: "NO_VALID_SIGNAL" },
                spo2: { ...prev.spo2, value: 0, status: "NO_VALID_SIGNAL" },
                bloodPressure: { ...prev.bloodPressure, value: { systolic: 0, diastolic: 0 }, status: "NO_VALID_SIGNAL" },
                arrhythmia: { ...prev.arrhythmia, value: { count: 0, status: "CALIBRANDO..." } },
                signalQuality: 0,
              }
        ));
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

    if (!vitalsDspReady) {
      if (
        hasUsableContact &&
        (vitalSignsRef.current.spo2.value ?? 0) > 0 &&
        nowT - lastVitalsPushRef.current >= VITALS_PUSH_THROTTLE_MS
      ) {
        lastVitalsPushRef.current = nowT;
        setVitalSigns(prev => ({
          ...prev,
          spo2: vitalSignsRef.current.spo2,
          bloodPressure: vitalSignsRef.current.bloodPressure,
          signalQuality: Math.round(rawSqi),
        }));
      }
      return;
    }

    vitalSignsFrameCounter.current++;

    const dspDue = vitalSignsFrameCounter.current >= VITALS_PROCESS_EVERY_N_FRAMES;
    if (dspDue) {
      vitalSignsFrameCounter.current = 0;
      const rgbStats = vitalSignsApiRef.current.getRGBStats();

      if (rgbStats.redDC > 0 && rgbStats.greenDC > 0) {
        vitalSignsApiRef.current.setRGBData({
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

      // ── NEXUS: puente τ (cara→dedo) hacia la fusión de PA ──
      // Take-and-clear: la observación se entrega UNA sola vez a la estimación
      // que viene y se retira del buzón; si el motor de PA la rechaza por
      // caducidad (TTL propio) no se reintenta con un τ viejo.
      const pendingNexus = nexusObservationRef?.current ?? null;
      if (nexusObservationRef) nexusObservationRef.current = null;
      if (pendingNexus) {
        try {
          if (setNexusCrossSiteObservation) {
            setNexusCrossSiteObservation(pendingNexus.observation, pendingNexus.meta);
          } else {
            vitalSignsApiRef.current.setNexusCrossSiteObservation?.(
              pendingNexus.observation,
              pendingNexus.meta,
            );
          }
        } catch (nexusObservationError) {
          logWarn('useSignalRouter', 'puente NEXUS τ falló', nexusObservationError);
        }
      }

      const vitals = vitalSignsApiRef.current.processSignal(
        lastSignal.filteredValue,
        rawSqi || lastSignal.quality || 0,
        effectiveBpm,
        rrForVitals,
        lastSignal.perfusionIndex,
        enrichedSqm,
        lastSignal.morphologyValue ?? lastSignal.filteredValue,
        splitterChannels,
        lastSignal.accelRespiration,
      );

      vitalSignsRef.current = vitals;

      const uiDue = nowT - lastVitalsPushRef.current >= VITALS_PUSH_THROTTLE_MS;
      if (uiDue) {
        lastVitalsPushRef.current = nowT;
        setVitalSigns(applyLiveDisplaySmooth(vitals));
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

            if (isArrhythmiaDetected) {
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
    cameraHintsRef,
    resetFingerContactSession,
    applyLiveDisplaySmooth,
    ppgMeterRef,
    realtimeExtraRef,
    nexusObservationRef,
    setNexusCrossSiteObservation,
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

    // Callbacks
    handleSignalRealtime,

    resetFingerContactSession,
    resetSessionRefs,
    setIsMonitoringRef,
  };
}
