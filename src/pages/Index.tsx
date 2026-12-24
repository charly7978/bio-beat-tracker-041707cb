import React, { useState, useRef, useEffect, useCallback } from "react";
import { Sliders, Activity, ScanLine } from "lucide-react";
import CameraView, { CameraViewHandle } from "@/components/CameraView";
import { useSignalProcessor } from "@/hooks/useSignalProcessor";
import { useHeartBeatProcessor } from "@/hooks/useHeartBeatProcessor";
import { useVitalSignsProcessor } from "@/hooks/useVitalSignsProcessor";
import { useSaveMeasurement } from "@/hooks/useSaveMeasurement";
import { useHealthAnalysis } from "@/hooks/useHealthAnalysis";
import { useFrameLoop } from "@/hooks/useFrameLoop";
import { useSignalRouter } from "@/hooks/useSignalRouter";
import { useMeasurementSession } from "@/hooks/useMeasurementSession";
import { toast } from "@/hooks/use-toast";
import PPGSignalMeter from "@/components/PPGSignalMeter";
import { OpticalStatus } from "@/components/OpticalStatus";
import type { AcquisitionVariant } from "@/lib/finger/acquisitionLabEvents";
import { useAcquisitionLab } from "@/hooks/useAcquisitionLab";
import { DisclaimerModal } from "@/components/DisclaimerModal";
import { resolveAcquisitionStatus } from "@/lib/acquisition/resolveAcquisitionStatus";
import { inferCameraRuntimeHints } from "@/lib/device/cameraDeviceProfile";
import type { ContactState, ProcessedSignal } from "@/types/signal";
import type { VitalSignsResult } from "@/modules/vital-signs/VitalSignsProcessor";
import { useSessionRecorder } from '@/hooks/useSessionRecorder';
import { useFacePulseChannel } from '@/hooks/useFacePulseChannel';
import { isNative } from "@/lib/device/platform";
import { useFacePulseEnabled } from '@/hooks/useFacePulseEnabled';
import { usePerfTelemetry } from "@/hooks/usePerfTelemetry";
import { triggerCalibrationCompleteHaptic, triggerTapHaptic } from "@/utils/haptics";
import { createLogger } from "@/utils/logger";
import { getMonotonicNow } from "@/utils/time";
import { contactSessionExpired } from "@/lib/measurement/contactSessionPolicy";
import { VITAL_THRESHOLDS } from "@/config/vitalThresholds";

// Code-splitting: modales y paneles pesados se cargan bajo demanda para
// reducir el parse/execución del chunk inicial en dispositivos gama media.
// Los que se montan siempre usan un latch "montar una vez" para conservar su
// estado interno entre aperturas, igual que cuando estaban en el árbol.
const SignalStabilizationScreen = React.lazy(() =>
  import("@/components/SignalStabilizationScreen").then(m => ({ default: m.SignalStabilizationScreen })));
const AcquisitionLabPanel = React.lazy(() =>
  import("@/components/AcquisitionLabPanel").then(m => ({ default: m.AcquisitionLabPanel })));
const BioMindAssistant = React.lazy(() =>
  import("@/components/BioMindAssistant").then(m => ({ default: m.BioMindAssistant })));
const SettingsModal = React.lazy(() =>
  import("@/components/SettingsModal").then(m => ({ default: m.SettingsModal })));
const ResultsModal = React.lazy(() =>
  import("@/components/ResultsModal").then(m => ({ default: m.ResultsModal })));
const AIAnalysisModal = React.lazy(() =>
  import("@/components/AIAnalysisModal").then(m => ({ default: m.AIAnalysisModal })));
const TelemedicineModal = React.lazy(() =>
  import("@/components/TelemedicineModal").then(m => ({ default: m.TelemedicineModal })));

const log = createLogger('Index');

const Index = () => {
  // Canvas sincrónico (render-phase, fuera de effects)
  const cameraRef = useRef<CameraViewHandle>(null);
  const getPreviewVideo = useCallback(() => cameraRef.current?.getVideoElement() ?? null, []);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const ppgMeterRef = useRef<import('@/components/PPGSignalMeter').PPGSignalMeterHandle>(null);
  const capturePreviewFrame = useCallback(() => ppgMeterRef.current?.capturePreviewFrame() ?? null, []);
  const getGuideStatus = useCallback(() => ppgMeterRef.current?.getPreviewStatus(), []);

  if (!canvasRef.current && typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    canvasRef.current = c;
    ctxRef.current = c.getContext('2d', { willReadFrequently: true, alpha: false });
  }

  // Hooks de procesamiento
  const { 
    startProcessing, 
    stopProcessing, 
    configureAcquisitionLab,
    listenToAcquisitionLab,
    lastSignal, 
    processFrame, 
    isProcessing: _isProcessing, 
    getRGBStats,
    getBackpressureState,
    getBackpressureConfig,
    currentStride,
    setSignalCallback,
    setProcessingGapCallback,
    setCameraRuntimeHints,
    submitBioMindRegion,
    lastBioMindActionResult,
  } = useSignalProcessor();

  const {
    processSignal: processHeartBeat,
    setFingerPlacementMode: setHeartBeatPlacementMode,
    setRuntimeHints: setHeartBeatRuntimeHints,
    reset: resetHeartBeat,
    reacquirePeaks: reacquireHeartPeaks,
    breakSegment: breakHeartSegment,
  } = useHeartBeatProcessor();

  const { 
    processSignal: processVitalSigns,
    resetMorphologyWindow,
    resetRespirationWindow,
    resetOpticalWindow,
    setPlacementMode: setVitalsPlacementMode,
    setRGBData,
    setOpticalEnvironment,
    reset: resetVitalSigns,
    fullReset: fullResetVitalSigns,
    lastValidResults,
    startCalibration,
    forceCalibrationCompletion,
    getCalibrationProgress
  } = useVitalSignsProcessor();
  
  const { saveMeasurement } = useSaveMeasurement();
  const { analysis, isAnalyzing, analyzeVitals, clearAnalysis } = useHealthAnalysis();

  const lab = useAcquisitionLab();
  const {
    start: startLabAttempt, startNormal, record: recordLabEvent, finish: finishLabAttempt,
    acknowledgeStop, markCameraReady, markSignalConfirmed, isLocalCapture,
  } = lab;
  useEffect(() => listenToAcquisitionLab(recordLabEvent, acknowledgeStop),
    [listenToAcquisitionLab, recordLabEvent, acknowledgeStop]);

  // Camera hints (shared)
  const cameraHintsRef = useRef(inferCameraRuntimeHints());
  // `getDiagnostics()` sondea settings/capabilities y construye el ledger: hacerlo
  // en cada snapshot de UI (~10 Hz) competía con la cámara y el Worker. Se cachea
  // ~0,5 s; el estado de adquisición sigue refrescándose con cada señal.
  const cameraDiagCacheRef = useRef<{ at: number; value: Record<string, unknown> | undefined }>({ at: 0, value: undefined });
  const syncCameraHints = useCallback(() => {
    const d = cameraRef.current?.getDiagnostics?.() as Record<string, unknown> | undefined;
    if (!d?.active) return;
    cameraHintsRef.current = inferCameraRuntimeHints(d);
    setCameraRuntimeHints(d);
    setHeartBeatRuntimeHints(cameraHintsRef.current);
  }, [setCameraRuntimeHints, setHeartBeatRuntimeHints]);

  // Signal router (encapsula todo el routing de señal, throttling, latch, sanity)
  const router = useSignalRouter({
    processHeartBeat: {
      processSignal: processHeartBeat,
      setFingerPlacementMode: (mode) => { setHeartBeatPlacementMode(mode); },
      setRuntimeHints: setHeartBeatRuntimeHints,
      reacquirePeaks: reacquireHeartPeaks,
      breakSegment: breakHeartSegment,
      reset: resetHeartBeat,
    },
    processVitalSigns: {
      processSignal: processVitalSigns,
      resetMorphologyWindow,
      resetRespirationWindow,
      resetOpticalWindow,
      setPlacementMode: setVitalsPlacementMode,
      setRGBData,
      setOpticalEnvironment,
      getRGBStats,
    },
    cameraHintsRef,
    ppgMeterRef,
    onOpticalSignalVerified: markSignalConfirmed,
    isLocalLabCapture: isLocalCapture,
  });

  useEffect(() => setProcessingGapCallback(router.markFrameGap), [setProcessingGapCallback, router.markFrameGap]);

  // Frame loop
  const { startFrameLoop, stopFrameLoop } = useFrameLoop({
    cameraRef,
    canvasRef,
    ctxRef,
    processFrame,
    onFrameStall: router.markFrameGap,
  });

  // Session management
  const session = useMeasurementSession({
    cameraRef,
    startFrameLoop,
    stopFrameLoop,
    startProcessing,
    stopProcessing,
    isLocalLabCapture: isLocalCapture,
    startCalibration,
    forceCalibrationCompletion,
    resetVitalSigns,
    fullResetVitalSigns,
    resetHeartBeat,
    saveMeasurement,
    setCameraRuntimeHints,
    syncCameraHints,
    resetFingerContactSession: router.resetFingerContactSession,
    resetSessionRefs: router.resetSessionRefs,
    setShowResults: (v) => session.setLocalShowResults(v),
    setMeasurementSummary: (v) => session.setLocalMeasurementSummary(v),
    setHeartbeatSignal: (v) => router.setHeartbeatSignal(v),
    setBeatMarker: (v) => router.setBeatMarker(v),
    setRRIntervals: (v) => router.setRRIntervals(v),
    setVitalSigns: router.setVitalSigns,
    vitalSignsRef: router.vitalSignsRef,
    totalBeatsRef: router.totalBeatsRef,
    arrhythmiaBeatsRef: router.arrhythmiaBeatsRef,
    motionArtifactFramesRef: router.motionArtifactFramesRef,
    saturationFramesRef: router.saturationFramesRef,
    underexposedFramesRef: router.underexposedFramesRef,
    artifactCheckFramesRef: router.artifactCheckFramesRef,
    lastArrhythmiaData: router.lastArrhythmiaData,
    isMonitoringRef: router.isMonitoringRef,
    lastSignal,
    sanityProfileId: router.sanityProfileId,
    getBackpressureConfig,
    setHeartBeatRuntimeHints,
    getIntegritySnapshot: router.getIntegritySnapshot,
  });

  const handleStreamReady = session.handleStreamReady;
  const streamReady = useCallback((stream: MediaStream) => {
    markCameraReady();
    handleStreamReady(stream);
  }, [markCameraReady, handleStreamReady]);

  const setRouterIsMonitoringRef = router.setIsMonitoringRef;
  const setRouterVitalSigns = router.setVitalSigns;
  const setSessionResultsVisible = session.setLocalShowResults;
  const stabilizationListenerRef = useRef<((signal: ProcessedSignal) => void) | null>(null);
  const subscribeToStabilization = useCallback((listener: (signal: ProcessedSignal) => void) => {
    stabilizationListenerRef.current = listener;
    return () => {
      if (stabilizationListenerRef.current === listener) stabilizationListenerRef.current = null;
    };
  }, []);

  // Conectar handleSignalRealtime al pipeline
  const recorder = useSessionRecorder(() => cameraRef.current?.getDiagnostics?.() ?? {});
  // Canal cardíaco facial (rPPG): paralelo e independiente del dedo.
  // Arranca solo cuando el dedo ya está en la cámara: pedir dos streams a la vez
  // al abrir el monitoreo hace competir a los getUserMedia por el hardware y la
  // trasera podía fallar. Con contacto confirmado, la trasera ya está establecida.
  // La segunda cámara (frontal) es opt-in: en gama media duplica la carga del
  // sensor/ISP y puede saturar el pipeline completo durante la medición.
  const facePulseEnabled = useFacePulseEnabled();
  const faceActive = !isNative() && session.isMonitoring && !isLocalCapture() && !!lastSignal?.fingerDetected && facePulseEnabled;
  const facePulse = useFacePulseChannel(faceActive);
  const { start: startRecording, record: recordFrame, finish: finishRecording } = recorder;
  const routeSignal = router.handleSignalRealtime;
  const observeCopilotSignal = session.observeCopilotSignal;
  const recorderVitalsRef = router.vitalSignsRef;
  useEffect(() => {
    setSignalCallback((signal) => {
      // El grabador solo copia el cuadro; la medición sigue su camino intacta.
      recordFrame(signal, recorderVitalsRef.current.heartRate.value);
      const verified = routeSignal(signal);
      observeCopilotSignal(signal, verified);
      stabilizationListenerRef.current?.(signal);
    });
    return () => setSignalCallback(null);
  }, [setSignalCallback, routeSignal, observeCopilotSignal, recordFrame, recorderVitalsRef]);

  // Una grabación por medición: empieza y termina con ella.
  const wasMonitoringRef = useRef(false);
  const finalVitals = router.vitalSigns;
  useEffect(() => {
    if (session.isMonitoring === wasMonitoringRef.current) return;
    wasMonitoringRef.current = session.isMonitoring;
    if (session.isMonitoring) {
      if (!isLocalCapture()) startRecording();
      return;
    }
    if (isLocalCapture()) return;
    finishRecording({
      heartRate: { value: finalVitals.heartRate.value, status: finalVitals.heartRate.status },
      spo2: { value: finalVitals.spo2.value, status: finalVitals.spo2.status },
      bloodPressure: { value: finalVitals.bloodPressure.value, status: finalVitals.bloodPressure.status },
    });
  }, [session.isMonitoring, startRecording, finishRecording, finalVitals, isLocalCapture]);

  // Sincronizar isMonitoringRef
  useEffect(() => {
    setRouterIsMonitoringRef(session.isMonitoring);
  }, [session.isMonitoring, setRouterIsMonitoringRef]);

  // Al estabilizarse el contacto, bloquear la exposición de la cámara a la
  // escena real del dedo iluminado. Frena la deriva del auto-exposure.
  const exposureLockedRef = useRef(false);
  const exposureStableSinceRef = useRef<number | null>(null);
  const exposureUncoveredSinceRef = useRef<number | null>(null);
  const exposureHintTimerRef = useRef<number | null>(null);

  // La cámara cambia de régimen sólo por una nueva colocación sostenida.
  // Un cuadro rechazado o un microcorte no desbloquean AE/AWB.
  useEffect(() => {
    if (!session.isMonitoring) {
      exposureLockedRef.current = false;
      exposureStableSinceRef.current = null;
      exposureUncoveredSinceRef.current = null;
      if (exposureHintTimerRef.current !== null) {
        window.clearTimeout(exposureHintTimerRef.current);
        exposureHintTimerRef.current = null;
      }
      return;
    }
    if (!lastSignal) return;
    const timestamp = lastSignal.timestamp;
    if (!Number.isFinite(timestamp) || timestamp <= 0) return;
    const seal = lastSignal.diagnostics?.photometry?.sealRatio;
    const uncovered = lastSignal.contactState === 'NO_CONTACT' &&
      typeof seal === 'number' && seal < VITAL_THRESHOLDS.PRESSURE.COVER_MIN;
    if (uncovered) {
      if (exposureUncoveredSinceRef.current === null || timestamp < exposureUncoveredSinceRef.current) {
        exposureUncoveredSinceRef.current = timestamp;
      }
      if (exposureLockedRef.current && contactSessionExpired(exposureUncoveredSinceRef.current, timestamp)) {
        exposureLockedRef.current = false;
        cameraRef.current?.resumeFingerAcquisition();
      }
    } else {
      exposureUncoveredSinceRef.current = null;
    }
    const stable = lastSignal.contactState === 'STABLE_CONTACT' &&
      lastSignal.diagnostics?.continuity?.valid === true && !lastSignal.motionArtifact;
    if (!stable) {
      exposureStableSinceRef.current = null;
      return;
    }
    if (exposureStableSinceRef.current === null || timestamp < exposureStableSinceRef.current) {
      exposureStableSinceRef.current = timestamp;
    }
    // No congelar una escena que está recortando: el bloqueo espera a que la
    // exposición automática la saque del recorte.
    const lockRed = lastSignal.rawRed ?? 0;
    const lockClip = lastSignal.diagnostics?.photometry?.clippedRatio;
    const sceneClipping = lockRed >= 250 || (typeof lockClip === 'number' && lockClip >= 0.15);
    if (!exposureLockedRef.current && !sceneClipping && timestamp - exposureStableSinceRef.current >= 250) {
      exposureLockedRef.current = true;
      cameraRef.current?.optimizeForFinger?.(lastSignal.rawRed ?? 0);
      if (exposureHintTimerRef.current !== null) window.clearTimeout(exposureHintTimerRef.current);
      exposureHintTimerRef.current = window.setTimeout(() => {
        exposureHintTimerRef.current = null;
        syncCameraHints();
      }, 1500);
    }
  }, [lastSignal, session.isMonitoring, syncCameraHints]);

  useEffect(() => () => {
    if (exposureHintTimerRef.current !== null) window.clearTimeout(exposureHintTimerRef.current);
  }, []);

  // Recuperar recorte sostenido mientras AE sigue automático. También se recibe
  // fotometría en NO_CONTACT: un ROI recortado aún no puede confirmar pulso.
  useEffect(() => {
    if (!session.isMonitoring || exposureLockedRef.current) return;
    const photometry = lastSignal?.diagnostics?.photometry;
    if (photometry && lastSignal) {
      cameraRef.current?.recoverFingerExposure(photometry, lastSignal.timestamp);
    }
  }, [lastSignal, session.isMonitoring]);

  // Sincronizar resultados post-medición
  useEffect(() => {
    if (lastValidResults && !session.isMonitoring) {
      setRouterVitalSigns(lastValidResults);
      setSessionResultsVisible(true);
    }
  }, [lastValidResults, session.isMonitoring, setRouterVitalSigns, setSessionResultsVisible]);

  // UI Modal states
  const [showAIAnalysis, setShowAIAnalysis] = useState(false);
  const [aiAnalysisMounted, setAiAnalysisMounted] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [showTelemedicine, setShowTelemedicine] = useState(false);
  const [telemedicineMounted, setTelemedicineMounted] = useState(false);
  const [showStabilization, setShowStabilization] = useState(false);
  const closeStabilization = useCallback(() => setShowStabilization(false), []);

  // Descargo de responsabilidad médica (persiste en localStorage)
  const [disclaimerAccepted, setDisclaimerAccepted] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem("disclaimer_accepted") === "true";
    }
    return false;
  });

  const handleAcceptDisclaimer = useCallback(() => {
    localStorage.setItem("disclaimer_accepted", "true");
    setDisclaimerAccepted(true);
  }, []);

  usePerfTelemetry({
    enabled: false,
    intervalMs: 15000,
    context: {
      getCamera: () => cameraRef.current?.getDiagnostics?.() ?? {},
      getPipeline: () => ({
        sqi: lastSignal?.quality ?? 0,
        fingerDetected: !!lastSignal?.fingerDetected,
        perfusionIndex: lastSignal?.perfusionIndex ?? 0,
        bpm: router.vitalSigns.heartRate.value,
        spo2: router.vitalSigns.spo2.value,
        confidence: router.vitalSigns.heartRate.status === 'VALID' ? 'HIGH' : 'INVALID',
        backpressure: getBackpressureState(),
      }),
    },
  });

  // Backpressure toast notification
  const prevStrideRef = useRef<number>(currentStride);
  useEffect(() => {
    if (session.isMonitoring && prevStrideRef.current === currentStride) return;
    const prev = prevStrideRef.current;
    prevStrideRef.current = currentStride;
    if (!session.isMonitoring || currentStride === prev) return;
    try {
      const cfg = getBackpressureConfig();
      if (typeof cfg.forceStride === 'number' || !cfg.enabled) return;
    } catch {
      log.warn('getBackpressureConfig failed');
      return;
    }
    if (currentStride > prev) {
      toast({
        title: "⚡ Modo ahorro activado",
        description: `Rendimiento bajo detectado (stride ${currentStride}).`,
        duration: 3000,
      });
    } else {
      toast({
        title: "Muestreo restaurado",
        description: `La cámara recuperó la frecuencia de muestreo.`,
        duration: 2500,
      });
    }
  }, [currentStride, session.isMonitoring, getBackpressureConfig]);

  // Adquisición status para UI
  const acquisitionStatusLabel = React.useMemo(() => {
    if (!lastSignal) return "WARMUP";
    const d = lastSignal.diagnostics as Record<string, unknown> | undefined;
    const sqm = d?.sqm as Record<string, number> | undefined;
    const cs: ContactState =
      lastSignal.contactState ??
      (lastSignal.fingerDetected ? "UNSTABLE_CONTACT" : "NO_CONTACT");
    const diagNow = getMonotonicNow();
    const diagCache = cameraDiagCacheRef.current;
    let cam = diagCache.value;
    if (cameraRef.current?.isNativeAcquisition?.() || !diagCache.value || diagNow - diagCache.at >= 500) {
      cam = cameraRef.current?.getDiagnostics?.() as Record<string, unknown> | undefined;
      cameraDiagCacheRef.current = { at: diagNow, value: cam };
    }
    return resolveAcquisitionStatus({
      contactState: cs,
      fingerDetected: !!lastSignal.fingerDetected,
      coverageRatio: (d?.coverageRatio as number) ?? 0,
      perfusionIndex: lastSignal.perfusionIndex ?? 0,
      motionScore: sqm?.motionScore ?? 0,
      saturationRatio: sqm?.saturationRatio ?? 0,
      underexposureRatio: sqm?.underexposureRatio ?? 0,
      fpsEffective: sqm?.fpsEffective ?? 30,
      frameDropRatio: sqm?.frameDropRatio ?? 0,
      timestampJitterMs: sqm?.timestampJitterMs ?? 0,
      torchActive: cam?.torchActive as boolean | undefined,
      torchSupported: cam?.torchSupported as boolean | undefined,
    });
  }, [lastSignal]);

  // Control de haptic al completar calibración
  useEffect(() => {
    if (!router.vitalSigns.isCalibrating) return;
    
    const interval = setInterval(() => {
      const currentProgress = getCalibrationProgress();
      if (currentProgress >= 100) {
        clearInterval(interval);
        void triggerCalibrationCompleteHaptic();
      }
    }, 500);

    return () => clearInterval(interval);
  }, [router.vitalSigns.isCalibrating, getCalibrationProgress]);

  const resetMeasurement = session.handleReset;

  // Toasts de error de cámara
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const errType = detail?.type;
      if (isLocalCapture()) {
        finishLabAttempt('camera_error');
        resetMeasurement();
        return;
      }
      resetMeasurement();
      const titles: Record<string, string> = {
        permission_denied: "Permiso de cámara denegado",
        not_found: "No se encontró cámara trasera",
        not_readable: "Cámara en uso por otra aplicación",
        overconstrained: "Cámara no compatible",
        abort: "Inicio de cámara cancelado",
      };
      const descriptions: Record<string, string> = {
        permission_denied: "Concede el permiso en los ajustes de tu dispositivo.",
        not_found: "Asegúrate de que el dispositivo disponga de cámara trasera.",
        not_readable: "Cierra otras apps que utilicen la cámara e intenta de nuevo.",
        overconstrained: "Usando configuración compatible por defecto.",
        abort: "Intenta nuevamente.",
      };
      toast({
        title: titles[errType] || "Cámara trasera no disponible",
        description: descriptions[errType] || (isNative() && detail?.message ? String(detail.message).slice(0, 240) : "Verifica los permisos de cámara e intenta nuevamente."),
        duration: 5000,
      });
    };
    window.addEventListener('camera-error', handler);
    return () => window.removeEventListener('camera-error', handler);
  }, [isLocalCapture, finishLabAttempt, resetMeasurement]);

  const stopCapture = () => {
    void session.finalizeMeasurement().catch(err => {
      log.error('Error finalizing measurement:', err);
      finishLabAttempt('interrupted');
    });
  };

  const handleToggleMonitoring = () => {
    if (session.isMonitoring) {
      stopCapture();
    } else {
      startNormal();
      configureAcquisitionLab(null);
      session.startMonitoring();
    }
  };

  const startLabCapture = (variant: AcquisitionVariant) => {
    if (session.isMonitoring || lab.isRecording) return;
    configureAcquisitionLab(startLabAttempt(variant));
    session.startMonitoring();
  };

  const handleReset = () => {
    finishLabAttempt('interrupted');
    resetMeasurement();
  };

  const handleCalibrationUpdated = useCallback((updatedSigns: Partial<VitalSignsResult>) => {
    router.setVitalSigns((prev) => ({
      ...prev,
      ...updatedSigns,
    }));
  }, [router]);

  // Respuesta táctil de todos los botones de la app desde un único punto.
  const tapFeedback = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest?.('button');
    if (button && !button.disabled) void triggerTapHaptic();
  }, []);

  // Props del monitor con identidad estable: sin esto cada actualización de
  // señal (~10 Hz) creaba objetos y funciones nuevas y obligaba a rehacer el
  // monitor completo aunque nada visible hubiera cambiado.
  const meterHandlersRef = useRef({ toggle: handleToggleMonitoring, reset: handleReset });
  meterHandlersRef.current = { toggle: handleToggleMonitoring, reset: handleReset };
  const onMeterStart = useCallback(() => meterHandlersRef.current.toggle(), []);
  const onMeterReset = useCallback(() => meterHandlersRef.current.reset(), []);
  const openStabilization = useCallback(() => setShowStabilization(true), []);

  const bloodPressure = router.vitalSigns.bloodPressure;
  const meterPressure = React.useMemo(() => ({
    ...(bloodPressure.value ?? { systolic: 0, diastolic: 0 }),
    confidence: bloodPressure.status,
    featureQuality:
      typeof bloodPressure.diagnostics?.featureQuality === 'number'
        ? bloodPressure.diagnostics.featureQuality
        : undefined,
  }), [bloodPressure]);

  const routerDiagnostics = router.currentDiagnostics;
  const signalRoi = lastSignal?.roi;
  const roiX = signalRoi?.x, roiY = signalRoi?.y, roiW = signalRoi?.width, roiH = signalRoi?.height;
  const frameW = canvasRef.current?.width ?? 320;
  const frameH = canvasRef.current?.height ?? 240;
  // El canal facial se lee al ritmo del render; inactivo devuelve una constante.
  const faceReading = facePulse.getReading();
  const faceKey = faceActive ? faceReading : faceReading.state;
  const meterDiagnostics = React.useMemo(() => ({
    ...(routerDiagnostics as import('@/components/PPGSignalMeter').PPGSignalMeterProps['diagnostics']),
    roi: signalRoi,
    frameSize: { width: frameW, height: frameH },
    facePulse: faceReading,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [routerDiagnostics, roiX, roiY, roiW, roiH, frameW, frameH, faceKey]);

  return (
    <div className="fixed inset-0 flex flex-col bg-black" onPointerDownCapture={tapFeedback} style={{ 
      height: '100svh',
      width: '100vw',
      maxWidth: '100vw',
      maxHeight: '100svh',
      overflow: 'hidden',
      touchAction: 'pan-y pinch-zoom',
      overscrollBehavior: 'none',
      userSelect: 'none',
      WebkitTouchCallout: 'none',
      WebkitUserSelect: 'none'
    }}>
      {/* SPLASH / BOOT SCREEN — Portada de inicio limpia y profesional */}
      {!session.isFullscreen && (
        <div className="welcome-screen fixed inset-0 z-[100]">
          <div className="welcome-content">
            <div className="welcome-brand"><span className="brand-mark" aria-hidden="true"><i/><i/><i/><i/></span>BIO / BEAT</div>
            <div className="welcome-instrument" aria-hidden="true"><div/><div/><div/><span>PPG</span></div>
            <p className="welcome-kicker">FOTOPLETISMOGRAFÍA POR CÁMARA</p>
            <h1>Monitor óptico <span>de pulso</span></h1>
            <p className="welcome-description">Registrá la señal de tu pulso y explorá su forma en el monitor 3D.</p>
            <div className="welcome-steps">
              <p><b>01</b><span>Sentate y apoyá la mano en una mesa.</span></p>
              <p><b>02</b><span>Con las manos limpias, ubicá la cámara trasera junto al flash.</span></p>
              <p><b>03</b><span>Al iniciar, cubrí la lente con la yema sin apretar. Si sentís calor, retirá el dedo.</span></p>
            </div>
            <button onClick={session.enterFullScreen} className="welcome-start">Abrir monitor <ScanLine size={18} aria-hidden="true" /></button>
            <p className="welcome-note">Estimaciones orientativas · Sin validación clínica</p>
          </div>
        </div>
      )}

      <div className="flex-1 relative">

        {/* CÁMARA TRASERA */}
        <div className="absolute inset-0">
          <CameraView 
            ref={cameraRef}
            onStreamReady={streamReady}
            isMonitoring={session.isCameraOn}
          />
        </div>

        <OpticalStatus enabled={isNative() && session.isCameraOn} />
        {/* BOTÓN AJUSTES */}
        <button
          type="button"
          onClick={() => { setSettingsMounted(true); setShowSettings(true); }}
          aria-label="Ajustes y Calibración"
          className="app-top-action absolute top-1 right-3 z-30"
        >
          <Sliders className="h-4 w-4" />
        </button>

        {/* BOTÓN TELEMEDICINA */}
        <button
          type="button"
          onClick={() => { setTelemedicineMounted(true); setShowTelemedicine(true); }}
          aria-label="Telemedicina WebRTC"
          className="app-top-action absolute top-1 right-[64px] z-30"
        >
          <Activity className="h-4 w-4" />
        </button>

        {/* MONITOR CARDÍACO Y CANVAS PPG */}
        <div className="relative z-10 h-full">
          <div className="flex-1 h-full">
            <PPGSignalMeter 
              ref={ppgMeterRef}
              getPreviewVideo={getPreviewVideo}
              value={router.heartbeatSignal}
              quality={lastSignal?.quality || 0}
              isFingerDetected={
                !!lastSignal?.fingerDetected &&
                lastSignal?.contactState !== 'NO_CONTACT'
              }
              isLabCapture={session.isMonitoring && isLocalCapture()}
              onStartMeasurement={onMeterStart}
              onOpenStabilization={openStabilization}
              onReset={onMeterReset}
              isMonitoring={session.isMonitoring}
              arrhythmiaStatus={router.vitalSigns.arrhythmia.value?.status ?? ''}
              rawArrhythmiaData={router.lastArrhythmiaData.current}
              preserveResults={session.showResults}
              isPeak={router.beatMarker === 1}
              bpm={router.vitalSigns.heartRate.value ?? null}
              spo2={router.vitalSigns.spo2.value || 0}
              respirationRate={router.vitalSigns.respiration.value ?? 0}
              respirationStatus={router.vitalSigns.respiration.status}
              arrhythmiaCount={router.vitalSigns.arrhythmia.value?.count ?? 0}
              rrIntervals={router.rrIntervals}
              elapsedTime={session.elapsedTime}
              copilot={session.isMonitoring && !isLocalCapture() ? session.copilotSnapshot : null}
              copilotFresh={session.copilotFresh}
              perfusionIndex={lastSignal?.perfusionIndex || 0}
              pressure={meterPressure}
              bpStatus={router.vitalSigns.bloodPressure.status}
              contactState={
                lastSignal?.contactState ??
                (lastSignal?.fingerDetected ? 'UNSTABLE_CONTACT' : 'NO_CONTACT')
              }
              acquisitionStatus={acquisitionStatusLabel}
              diagnostics={meterDiagnostics}
            />
            {faceActive && (() => {
              const fp = faceReading;
              const label =
                fp.state === 'TRACKING' ? `CARA ${Math.round(fp.bpm)} BPM`
                : fp.state === 'WARMUP' ? 'CARA: CALENTANDO'
                : fp.state === 'WEAK_SIGNAL' ? 'CARA: SEÑAL DEBIL'
                : fp.state === 'NO_FACE' ? 'CARA: SIN ROSTRO'
                : 'CARA: SIN CAMARA';
              return (
                <div
                  className="absolute bottom-2 left-2 z-20 rounded-md px-2 py-1 text-[10px] font-mono"
                  style={{
                    background: 'rgba(0,0,0,0.55)',
                    color: fp.state === 'TRACKING' ? '#7CFC98' : '#9fb3c8',
                  }}
                >
                  {label}
                </div>
              );
            })()}
          </div>

          {showStabilization && (
            <React.Suspense fallback={null}>
            <SignalStabilizationScreen
              subscribe={subscribeToStabilization}
              isMonitoring={session.isMonitoring}
              laboratory={
                <>
                  <BioMindAssistant
                    signal={lastSignal}
                    active={session.isMonitoring &&
                      lastSignal?.contactState !== 'STABLE_CONTACT' &&
                      lastSignal?.diagnostics?.cardiacMode?.proven !== true}
                    captureFrame={capturePreviewFrame}
                    getGuideStatus={getGuideStatus}
                    submitAcquisitionRegion={submitBioMindRegion}
                    actionResult={lastBioMindActionResult}
                  />
                  <AcquisitionLabPanel isMonitoring={session.isMonitoring} isRecording={lab.isRecording} completed={lab.completed} onStart={startLabCapture} onStop={stopCapture} />
                </>
              }
              onClose={closeStabilization}
            />
            </React.Suspense>
          )}

          {/* MODAL: RESUMEN DE MEDICIÓN */}
          {session.showResults && session.measurementSummary && (
            <React.Suspense fallback={null}>
            <ResultsModal
              summary={session.measurementSummary}
              vitalSigns={router.vitalSigns}
              rrIntervals={router.rrIntervals}
              signalQuality={lastSignal?.quality || 0}
              isAnalyzing={isAnalyzing}
              onClose={() => {
                session.setLocalMeasurementSummary(null);
                session.setLocalShowResults(false);
              }}
              onAnalyzeAI={() => {
                analyzeVitals({ vitalSigns: router.vitalSigns, quality: lastSignal?.quality || 0 });
                setAiAnalysisMounted(true);
                setShowAIAnalysis(true);
              }}
              integritySnapshot={router.getIntegritySnapshot()}
            />
            </React.Suspense>
          )}

          {/* MODAL: ANÁLISIS AI */}
          {aiAnalysisMounted && (
            <React.Suspense fallback={null}>
              <AIAnalysisModal
                isOpen={showAIAnalysis}
                isAnalyzing={isAnalyzing}
                analysis={analysis}
                onClose={() => {
                  setShowAIAnalysis(false);
                  clearAnalysis();
                }}
              />
            </React.Suspense>
          )}

          {/* MODAL: AJUSTES Y CALIBRACIÓN */}
          {settingsMounted && (
            <React.Suspense fallback={null}>
              <SettingsModal
                isOpen={showSettings}
                onClose={() => setShowSettings(false)}
                lastValidResults={lastValidResults}
                onCalibrationUpdated={handleCalibrationUpdated}
              />
            </React.Suspense>
          )}

          {/* MODAL: TELEMEDICINA */}
          {telemedicineMounted && (
            <React.Suspense fallback={null}>
              <TelemedicineModal
                isOpen={showTelemedicine}
                onClose={() => setShowTelemedicine(false)}
              />
            </React.Suspense>
          )}

          {/* MODAL: DESCARGO DE RESPONSABILIDAD MÉDICA */}
          <DisclaimerModal
            isOpen={!disclaimerAccepted}
            onAccept={handleAcceptDisclaimer}
          />

        </div>
      </div>
    </div>
  );
};

export default Index;

