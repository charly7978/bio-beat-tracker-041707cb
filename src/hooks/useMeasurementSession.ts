import { useState, useRef, useCallback, useEffect } from 'react';
import { playCompletionSound } from '@/utils/soundUtils';
import { triggerSessionStartHaptic, triggerSessionEndHaptic } from '@/utils/haptics';
import { logWarn } from '@/utils/logger';
import { inferCameraRuntimeHints } from '@/lib/device/cameraDeviceProfile';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import {
  setActiveProfile as setAuditProfile,
} from '@/lib/sanity/sanityAuditLog';
import type { ValidationFrame } from '@/lib/acquisition/MeasurementWindowValidator';
import type { IntegritySnapshot } from '@/lib/sanity/integritySentinel';
import { healthBridge } from '@/lib/capacitor/healthBridge';
import { MeasurementCopilot, copilotSessionComplete, type CopilotSnapshot } from '@/lib/measurement/measurementCopilot';
import { MEASUREMENT_COPILOT } from '@/config/signalProcessing';

interface UseMeasurementSessionInput {
  startFrameLoop: () => void;
  stopFrameLoop: () => void;
  startProcessing: () => void;
  stopProcessing: () => void;
  isLocalLabCapture?: () => boolean;
  startCalibration: () => void;
  forceCalibrationCompletion: () => void;
  resetVitalSigns: () => VitalSignsResult | null;
  fullResetVitalSigns: () => void;
  saveMeasurement: (data: {
    vitalSigns: VitalSignsResult;
    signalQuality: number;
    artifactMetrics?: {
      motionArtifactRatio: number;
      saturationRatio: number;
      underexposureRatio: number;
      totalFrames: number;
    };
    integritySnapshot?: IntegritySnapshot;
  }) => Promise<boolean>;
  syncCameraHints: () => void;
  resetSessionRefs: () => void;
  setVitalSigns: (v: VitalSignsResult | ((prev: VitalSignsResult) => VitalSignsResult)) => void;
  vitalSignsRef: React.MutableRefObject<VitalSignsResult>;
  totalBeatsRef: React.MutableRefObject<number>;
  rhythmWindowsRef: React.MutableRefObject<{ assessed: number; flagged: number }>;
  motionArtifactFramesRef: React.MutableRefObject<number>;
  saturationFramesRef: React.MutableRefObject<number>;
  underexposedFramesRef: React.MutableRefObject<number>;
  artifactCheckFramesRef: React.MutableRefObject<number>;
  isMonitoringRef: React.MutableRefObject<boolean>;
  lastSignal: import('@/types/signal').ProcessedSignal | null;
  sanityProfileId: string;
  setHeartBeatRuntimeHints: (hints: import('@/lib/device/cameraDeviceProfile').CameraRuntimeHints) => void;
  getIntegritySnapshot?: () => IntegritySnapshot;
}

export function useMeasurementSession({
  startFrameLoop, stopFrameLoop,
  startProcessing, stopProcessing, isLocalLabCapture,
  startCalibration, forceCalibrationCompletion,
  resetVitalSigns, fullResetVitalSigns,
  saveMeasurement,
  syncCameraHints,
  resetSessionRefs,
  setVitalSigns,
  vitalSignsRef,
  totalBeatsRef, rhythmWindowsRef,
  motionArtifactFramesRef, saturationFramesRef,
  underexposedFramesRef, artifactCheckFramesRef,
  isMonitoringRef,
  lastSignal,
  sanityProfileId,
  setHeartBeatRuntimeHints,
  getIntegritySnapshot,
}: UseMeasurementSessionInput) {
  // La señal cambia ~10 veces por segundo; leerla por ref evita recrear el
  // cierre de la medición (y re-ejecutar sus efectos) en cada actualización.
  const lastSignalRef = useRef(lastSignal);
  lastSignalRef.current = lastSignal;
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [isCameraOn, setIsCameraOn] = useState(false);
  const [elapsedTime, setElapsedTime] = useState(0);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const [measurementSummary, setLocalMeasurementSummary] = useState<{
    totalBeats: number;
    assessed: number;
    flagged: number;
    usefulMs: number;
  } | null>(null);
  const [showResults, setLocalShowResults] = useState(false);
  const [validationVerdict, setValidationVerdict] = useState<import('@/lib/acquisition/MeasurementWindowValidator').ValidationVerdict | null>(null);

  const validationBufferRef = useRef<ValidationFrame[]>([]);
  const measurementTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  const monitoringStartedAtRef = useRef<number>(0);
  const copilotRef = useRef<MeasurementCopilot | null>(null);
  if (!copilotRef.current) copilotRef.current = new MeasurementCopilot();
  const finalizeRef = useRef<(() => Promise<void>) | null>(null);
  const [copilotSnapshot, setCopilotSnapshot] = useState<CopilotSnapshot | null>(null);
  const [copilotFresh, setCopilotFresh] = useState(false);
  const reachedReadyRef = useRef(false);
  const lastCopilotFrameAtRef = useRef<number | null>(null);
  const publishCopilot = useCallback(() => {
    const s = copilotRef.current!.snapshot;
    // Publicación a 4 Hz; nunca se entrega a React el objeto mutable del DSP.
    setCopilotSnapshot({ ...s, posterior: s.posterior.slice(), features: { ...s.features },
      personal: { ...s.personal }, actions: { ...s.actions } });
    const frameAt = lastCopilotFrameAtRef.current;
    setCopilotFresh(frameAt !== null && performance.now() - frameAt <= MEASUREMENT_COPILOT.maxStepMs);
  }, []);

  const observeCopilotSignal = useCallback((signal: import('@/types/signal').ProcessedSignal, ready: boolean) => {
    if (!isMonitoringRef.current || isLocalLabCapture?.() ||
        !Number.isFinite(signal.timestamp) || performance.now() - signal.timestamp > MEASUREMENT_COPILOT.maxStepMs ||
        signal.timestamp > performance.now() + MEASUREMENT_COPILOT.maxStepMs) return;
    if (ready) reachedReadyRef.current = true;
    copilotRef.current!.observe(signal, ready);
    lastCopilotFrameAtRef.current = signal.timestamp;
    if (copilotSessionComplete(copilotRef.current!.snapshot.usefulMs)) {
      publishCopilot();
      void finalizeRef.current?.().catch(error => logWarn('useMeasurementSession', 'Measurement finalization failed', error));
    }
  }, [isLocalLabCapture, publishCopilot, isMonitoringRef]);

  // Fullscreen
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const handleFullscreenChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element };
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
    };
  }, []);

  // Una solicitud por sesión visible. Si el permiso llega tarde, liberar
  // ese bloqueo sin tocar el que pueda pertenecer a otra medición.
  const releaseWakeLock = useCallback(() => {
    const lock = wakeLockRef.current;
    wakeLockRef.current = null;
    if (lock && !lock.released) void lock.release().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!isMonitoring) return;
    let disposed = false;
    let pending = false;
    const requestWakeLock = async () => {
      if (disposed || pending || !isMonitoringRef.current || !navigator.wakeLock ||
          (wakeLockRef.current && !wakeLockRef.current.released)) return;
      pending = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (disposed || !isMonitoringRef.current) await lock.release();
        else wakeLockRef.current = lock;
      } catch {
        logWarn('useMeasurementSession', 'WakeLock request failed');
      } finally {
        pending = false;
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void requestWakeLock();
    };
    void requestWakeLock();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const preventScroll = (e: Event) => {
      const target = e.target as HTMLElement;
      if (target.closest('.overflow-y-auto')) {
        return;
      }
      e.preventDefault();
    };

    document.body.addEventListener('touchmove', preventScroll, { passive: false });
    document.body.addEventListener('scroll', preventScroll, { passive: false });

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.body.removeEventListener('touchmove', preventScroll);
      document.body.removeEventListener('scroll', preventScroll);
      releaseWakeLock();
    };
  }, [isMonitoring, isMonitoringRef, releaseWakeLock]);

  // Fullscreen
  const enterFullScreen = useCallback(async () => {
    if (isFullscreen) return;
    // Ocultar splash INMEDIATAMENTE (primera instrucción, sin condiciones)
    setIsFullscreen(true);
    // Intento best-effort de fullscreen nativo + orientación
    try {
      const docEl = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };
      if (docEl.requestFullscreen) await docEl.requestFullscreen();
      else if (docEl.webkitRequestFullscreen) await docEl.webkitRequestFullscreen();
    } catch {
      logWarn('useMeasurementSession', 'Fullscreen request failed');
    }
    try {
      const orient = screen.orientation as ScreenOrientation & { lock?: (o: OrientationLockType) => Promise<void> };
      if (orient?.lock) await orient.lock('portrait').catch(() => undefined);
    } catch {
      logWarn('useMeasurementSession', 'Screen orientation lock failed');
    }
  }, [isFullscreen]);

  const finalizingRef = useRef(false);
  const sessionId = useRef(0);

  // === INICIO DE MONITOREO ===
  const startMonitoring = useCallback(() => {
    if (isMonitoring || isMonitoringRef.current) return;
    sessionId.current++;
    reachedReadyRef.current = false;
    finalizingRef.current = false;
    isMonitoringRef.current = true;
    monitoringStartedAtRef.current = performance.now();
    copilotRef.current!.reset();
    lastCopilotFrameAtRef.current = null;
    publishCopilot();

    void triggerSessionStartHaptic();

    enterFullScreen();
    setLocalShowResults(false);
    setLocalMeasurementSummary(null);
    setValidationVerdict(null);
    validationBufferRef.current = [];
    setElapsedTime(0);

    startProcessing();
    setIsCameraOn(true);
    setIsMonitoring(true);

    if (measurementTimerRef.current) {
      clearInterval(measurementTimerRef.current);
    }
    measurementTimerRef.current = window.setInterval(() => {
      setElapsedTime(Math.floor((performance.now() - monitoringStartedAtRef.current) / 1000));
      if (!isLocalLabCapture?.()) publishCopilot();
    }, MEASUREMENT_COPILOT.publishEveryMs);

    setAuditProfile(sanityProfileId);

    startCalibration();
    resetSessionRefs();
    setHeartBeatRuntimeHints(inferCameraRuntimeHints());
  }, [isMonitoring, enterFullScreen, startProcessing, startCalibration, sanityProfileId, setHeartBeatRuntimeHints, isMonitoringRef, resetSessionRefs, publishCopilot, isLocalLabCapture]);

  // === CUANDO LA CÁMARA ESTÁ LISTA ===
  const handleStreamReady = useCallback((stream: MediaStream) => {
    if (!isMonitoringRef.current) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    cameraStreamRef.current = stream;
    syncCameraHints();
    // El propio bucle espera readyState. No dejar listeners canplay vivos
    // después de terminar o reiniciar la sesión.
    startFrameLoop();
  }, [startFrameLoop, syncCameraHints, isMonitoringRef]);

  const stopCapture = useCallback(() => {
    isMonitoringRef.current = false;
    stopFrameLoop();
    if (measurementTimerRef.current !== null) {
      clearInterval(measurementTimerRef.current);
      measurementTimerRef.current = null;
    }
    stopProcessing();
    setIsCameraOn(false);
    cameraStreamRef.current?.getTracks().forEach(track => track.stop());
    cameraStreamRef.current = null;
    releaseWakeLock();
  }, [isMonitoringRef, stopFrameLoop, stopProcessing, releaseWakeLock]);

  // === FINALIZAR MEDICIÓN ===
  const finalizeMeasurement = useCallback(async () => {
    if (!isMonitoring || !isMonitoringRef.current || finalizingRef.current) return;
    finalizingRef.current = true;
    const id = sessionId.current;

    try {
      const localTrial = isLocalLabCapture?.() === true;
      playCompletionSound();
      void triggerSessionEndHaptic();

      stopCapture();

      if (vitalSignsRef.current.isCalibrating) {
        forceCalibrationCompletion();
      }

      const savedResults = resetVitalSigns();

      const result = savedResults ?? vitalSignsRef.current;
      // Un cierre manual antes de la convergencia conserva el intento para
      // auditoría, sin convertir el pulso provisional en una lectura válida.
      const dataToSave = !reachedReadyRef.current && result.heartRate.status === 'VALID'
        ? { ...result, heartRate: { ...result.heartRate, status: 'WARMUP' as const,
            reason: 'La señal no llegó a estabilizarse.' } }
        : result;
      const sqForSave = Math.round(
        dataToSave.signalQuality ?? lastSignalRef.current?.quality ?? 0,
      );
      const hasMeasurable =
        (dataToSave.heartRate.value != null && dataToSave.heartRate.value > 0) ||
        (dataToSave.spo2.value != null &&
          dataToSave.spo2.value >= VITAL_THRESHOLDS.SPO2.MIN_VALID) ||
        (dataToSave.bloodPressure.value?.systolic ?? 0) > 0;

      const totalCheckFrames = artifactCheckFramesRef.current;
      const artifactMetrics = totalCheckFrames > 0
        ? {
            motionArtifactRatio: motionArtifactFramesRef.current / totalCheckFrames,
            saturationRatio: saturationFramesRef.current / totalCheckFrames,
            underexposureRatio: underexposedFramesRef.current / totalCheckFrames,
            totalFrames: totalCheckFrames,
          }
        : undefined;

      if (hasMeasurable && !localTrial) {
        const wasSaved = await saveMeasurement({
          vitalSigns: dataToSave,
          signalQuality: sqForSave,
          artifactMetrics,
          integritySnapshot: getIntegritySnapshot?.(),
        });
        if (wasSaved) {
          healthBridge.checkAvailability().then(avail => {
            if (avail) healthBridge.saveVitals(dataToSave);
          }).catch(error => {
            logWarn('useMeasurementSession', 'Health data sync failed', error);
          });
        } else {
          logWarn('useMeasurementSession', 'Measurement finalized without being persisted');
        }
      }

      if (sessionId.current !== id) return;
      setIsMonitoring(false);

      if (localTrial) {
        fullResetVitalSigns();
        setVitalSigns(createDefaultVitalSignsResult());
        setLocalShowResults(false);
        setElapsedTime(0);
        return;
      }

      setVitalSigns(dataToSave);
      setLocalShowResults(true);

      setLocalMeasurementSummary({
        totalBeats: totalBeatsRef.current,
        assessed: rhythmWindowsRef.current.assessed,
        flagged: rhythmWindowsRef.current.flagged,
        usefulMs: copilotRef.current!.snapshot.usefulMs,
      });

      setElapsedTime(0);
    } catch (error) {
      if (sessionId.current !== id) return;
      finalizingRef.current = false;
      if (!isMonitoringRef.current) setIsMonitoring(false);
      throw error;
    }
  }, [isMonitoring, stopCapture, isLocalLabCapture, forceCalibrationCompletion, resetVitalSigns, fullResetVitalSigns, saveMeasurement, vitalSignsRef, isMonitoringRef, totalBeatsRef, rhythmWindowsRef, motionArtifactFramesRef, saturationFramesRef, underexposedFramesRef, artifactCheckFramesRef, setVitalSigns, getIntegritySnapshot]);

  finalizeRef.current = finalizeMeasurement;

  // === RESET COMPLETO ===
  const handleReset = useCallback(() => {
    sessionId.current++;
    stopCapture();
    copilotRef.current!.reset();
    lastCopilotFrameAtRef.current = null;
    setCopilotSnapshot(null);
    setCopilotFresh(false);
    fullResetVitalSigns();
    setIsMonitoring(false);
    setLocalShowResults(false);
    setLocalMeasurementSummary(null);
    setValidationVerdict(null);
    validationBufferRef.current = [];
    setElapsedTime(0);
    resetSessionRefs();
  }, [stopCapture, fullResetVitalSigns, resetSessionRefs]);

  const abortCameraStartup = useCallback(() => {
    // Un error al abrir no deja el Worker, el IMU y el reloj esperando.
    // Con un stream previo se conserva la medición parcial para su cierre.
    if (isMonitoringRef.current && !cameraStreamRef.current) handleReset();
  }, [handleReset, isMonitoringRef]);

  // La captura de laboratorio conserva su límite previo; la medición usa tiempo útil.
  useEffect(() => {
    if (isMonitoring && isLocalLabCapture?.() && elapsedTime >= 90) {
      void finalizeMeasurement().catch(error => {
        logWarn('useMeasurementSession', 'Measurement finalization failed', error);
      });
    }
  }, [elapsedTime, isMonitoring, finalizeMeasurement, isLocalLabCapture]);

  useEffect(() => () => {
    isMonitoringRef.current = false;
    if (measurementTimerRef.current !== null) clearInterval(measurementTimerRef.current);
  }, [isMonitoringRef]);

  return {
    copilotSnapshot, copilotFresh, observeCopilotSignal,
    isMonitoring, isCameraOn, elapsedTime, abortCameraStartup,
    measurementSummary,
    showResults,
    isFullscreen,
    startMonitoring,
    handleStreamReady,
    finalizeMeasurement,
    handleReset,
    enterFullScreen,
    setLocalShowResults,
    setLocalMeasurementSummary, validationVerdict,
  };
}
