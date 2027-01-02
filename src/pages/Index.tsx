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
import { useAcquisitionLab } from "@/hooks/useAcquisitionLab";
import type { AcquisitionVariant } from "@/lib/finger/acquisitionLabEvents";
import { DisclaimerModal } from "@/components/DisclaimerModal";
import type { StabilizationListener } from "@/components/SignalStabilizationScreen";
import { resolveAcquisitionStatus } from "@/lib/acquisition/resolveAcquisitionStatus";
import { inferCameraRuntimeHints } from "@/lib/device/cameraDeviceProfile";
import type { ContactState } from "@/types/signal";
import type { VitalSignsResult } from "@/modules/vital-signs/VitalSignsProcessor";
import { useSessionRecorder } from '@/hooks/useSessionRecorder';
import type { RecordingContext } from '@/lib/recording/sessionRecording';
import { usePerfTelemetry } from "@/hooks/usePerfTelemetry";
import { triggerCalibrationCompleteHaptic, triggerTapHaptic } from "@/utils/haptics";
import { createLogger } from "@/utils/logger";

import { FingerLockPolicy } from '@/lib/device/fingerLockPolicy';
// Code-splitting: modales y paneles pesados se cargan bajo demanda para
// reducir el parse/execución del chunk inicial en dispositivos gama media.
// Los que se montan siempre usan un latch "montar una vez" para conservar su
// estado interno entre aperturas, igual que cuando estaban en el árbol.
const SignalStabilizationScreen = React.lazy(() =>
  import("@/components/SignalStabilizationScreen").then(m => ({ default: m.SignalStabilizationScreen })));
const AcquisitionLabPanel = React.lazy(() =>
  import("@/components/AcquisitionLabPanel").then(m => ({ default: m.AcquisitionLabPanel })));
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
  const stabilizationListenerRef = useRef<StabilizationListener | null>(null);
  const subscribeToStabilization = useCallback((listener: StabilizationListener) => {
    stabilizationListenerRef.current = listener;
    return () => {
      if (stabilizationListenerRef.current === listener) stabilizationListenerRef.current = null;
    };
  }, []);

  // Conectar handleSignalRealtime al pipeline
  const recorder = useSessionRecorder(() => cameraRef.current?.getDiagnostics?.() ?? {});
  const { start: startRecording, record: recordFrame, finish: finishRecording } = recorder;
  const routeSignal = router.handleSignalRealtime;
  const recorderVitalsRef = router.vitalSignsRef;
  const publishedStageRef = router.publishedStageRef;
  const recordingContextRef = useRef<RecordingContext>({});
  // Exposición fijada para el dedo actual (lo escribe el efecto que fija la cámara).
  const exposureLockedRef = useRef(false);
  useEffect(() => {
    setSignalCallback((signal) => {
      try {
        routeSignal(signal);
      } finally {
        // El grabador solo copia: el cuadro y, del mismo cuadro, lo que el
        // enrutador publicó. Se graba aunque el enrutado falle.
        const context = recordingContextRef.current;
        const reading = router.beatReadinessRef.current?.current();
        const capture = cameraRef.current?.getAcquisitionState?.();
        context.publishedStage = publishedStageRef.current;
        context.verifiedState = reading?.state;
        context.verifiedEvidence = reading?.evidence;
        context.usefulMs = reading?.usefulMs;
        context.exposureRevision = capture?.revision;
        context.exposureSettling = capture?.settling;
        context.exposureLocked = exposureLockedRef.current;
        recordFrame(signal, recorderVitalsRef.current.heartRate.value, context);
      }
      // La pantalla de estabilización muestra la misma etapa que el monitor.
      stabilizationListenerRef.current?.(signal, publishedStageRef.current);
    });
    return () => setSignalCallback(null);
  }, [setSignalCallback, routeSignal, recordFrame, recorderVitalsRef, publishedStageRef, router.beatReadinessRef]);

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

  // Una medición nueva empieza sin tiempo útil ni ritmo heredados de la anterior.
  // El efecto corre al confirmarse el inicio, antes de que llegue el primer cuadro.
  const beatReadinessRef = router.beatReadinessRef;
  useEffect(() => {
    if (session.isMonitoring) beatReadinessRef.current?.reset();
  }, [session.isMonitoring, beatReadinessRef]);

  // Fijar la cámara para el dedo: en cuanto cubre la lente y la escena quedó
  // quieta, ANTES de buscar el pulso (fijar cambia la imagen y corta la señal;
  // hacerlo después destruía el pulso recién encontrado). La decisión es de
  // `FingerLockPolicy`; acá solo se ejecuta.
  const lastRawRedRef = useRef(0);
  if (typeof lastSignal?.rawRed === 'number') lastRawRedRef.current = lastSignal.rawRed;
  const fingerLockPolicyRef = useRef<FingerLockPolicy | null>(null);
  if (fingerLockPolicyRef.current === null) fingerLockPolicyRef.current = new FingerLockPolicy();
  const hintTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
  }, []);

  useEffect(() => {
    const camera = cameraRef.current;
    const photometry = lastSignal?.diagnostics?.photometry;
    const action = fingerLockPolicyRef.current!.observe({
      timestampMs: lastSignal?.timestamp ?? NaN,
      contactState: lastSignal?.contactState,
      motionArtifact: lastSignal?.motionArtifact === true,
      cameraSettling: camera?.getAcquisitionState?.().settling === true,
      sealRatio: photometry?.sealRatio ?? NaN,
      clippedRatio: photometry?.clippedRatio ?? NaN,
      red: lastSignal?.rawRed ?? NaN,
      green: lastSignal?.rawGreen ?? NaN,
    });
    if (action === 'release') {
      exposureLockedRef.current = false;
      camera?.resumeFingerAcquisition();
    } else if (action === 'lock') {
      exposureLockedRef.current = true;
      camera?.optimizeForFinger?.(lastRawRedRef.current);
      // Tras fijar, refrescar la temperatura de color medida para que el
      // cálculo óptico use la realmente fijada, no la de la escena previa.
      if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = window.setTimeout(syncCameraHints, 1500);
    }
  }, [lastSignal, syncCameraHints]);

  // Antes de fijar: bajar la exposición si el dedo queda quemado (también en
  // NO_CONTACT: una imagen quemada aún no puede confirmar pulso). Después de
  // fijar: subirla si quedó oscura y no sale pulso.
  useEffect(() => {
    if (!session.isMonitoring) return;
    const photometry = lastSignal?.diagnostics?.photometry;
    if (!photometry || !lastSignal) return;
    if (exposureLockedRef.current) {
      cameraRef.current?.trimLockedExposure?.(photometry, lastSignal.timestamp, (lastSignal.perfusionIndex ?? 0) > 0);
    } else {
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
        title: "✓ Rendimiento óptimo",
        description: `Muestreo completo restaurado.`,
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
    const diagNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const diagCache = cameraDiagCacheRef.current;
    let cam = diagCache.value;
    if (!diagCache.value || diagNow - diagCache.at >= 500) {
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
        description: descriptions[errType] || "Verifica los permisos de cámara e intenta nuevamente.",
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
            <p className="welcome-description">Registrá la señal de tu pulso y explorá su forma en 2D o 3D.</p>
            <div className="welcome-steps">
              <p><b>01</b><span>Sentate.</span></p>
              <p><b>02</b><span>Asegurate de tener las manos limpias.</span></p>
              <p><b>03</b><span>Apoyá el dedo cuando lo indique la ventana de cámara.</span></p>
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
              onStartMeasurement={handleToggleMonitoring}
              onOpenStabilization={() => setShowStabilization(true)}
              onReset={handleReset}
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
              perfusionIndex={lastSignal?.perfusionIndex || 0}
              pressure={{
                ...(router.vitalSigns.bloodPressure.value ?? { systolic: 0, diastolic: 0 }),
                confidence: router.vitalSigns.bloodPressure.status,
                featureQuality:
                  typeof router.vitalSigns.bloodPressure.diagnostics?.featureQuality === 'number'
                    ? router.vitalSigns.bloodPressure.diagnostics.featureQuality
                    : undefined,
              }}
              bpStatus={router.vitalSigns.bloodPressure.status}
              contactState={
                lastSignal?.contactState ??
                (lastSignal?.fingerDetected ? 'UNSTABLE_CONTACT' : 'NO_CONTACT')
              }
              acquisitionStatus={acquisitionStatusLabel}
              diagnostics={{
                ...(router.currentDiagnostics as import('@/components/PPGSignalMeter').PPGSignalMeterProps['diagnostics']),
                roi: lastSignal?.roi,
                frameSize: { width: canvasRef.current?.width ?? 320, height: canvasRef.current?.height ?? 240 },
              }}
            />
          </div>

          {showStabilization && (
            <React.Suspense fallback={null}>
            <SignalStabilizationScreen
              subscribe={subscribeToStabilization}
              isMonitoring={session.isMonitoring}
              laboratory={
                  <AcquisitionLabPanel
                    isMonitoring={session.isMonitoring}
                    isRecording={lab.isRecording}
                    completed={lab.completed}
                    onStart={startLabCapture}
                    onStop={stopCapture}
                  />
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

