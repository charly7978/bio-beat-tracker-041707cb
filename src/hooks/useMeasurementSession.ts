import { useState, useRef, useCallback, useEffect } from 'react';
import { playCompletionSound } from '@/utils/soundUtils';
import { triggerSessionStartHaptic, triggerSessionEndHaptic } from '@/utils/haptics';
import { logWarn } from '@/utils/logger';
import { inferCameraRuntimeHints } from '@/lib/device/cameraDeviceProfile';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';

import {
  setActiveProfile as setAuditProfile,
} from '@/lib/sanity/sanityAuditLog';
import type { CameraViewHandle } from '@/components/CameraView';
import type { ValidationFrame } from '@/lib/acquisition/MeasurementWindowValidator';
import type { IntegritySnapshot } from '@/lib/sanity/integritySentinel';
import { healthBridge } from '@/lib/capacitor/healthBridge';
import { MeasurementCopilot, copilotSessionComplete, type CopilotSnapshot } from '@/lib/measurement/measurementCopilot';
import { MEASUREMENT_COPILOT } from '@/config/signalProcessing';

interface UseMeasurementSessionInput {
  cameraRef: React.RefObject<CameraViewHandle>;
  startFrameLoop: () => void;
  stopFrameLoop: () => void;
  startProcessing: () => void;
  stopProcessing: () => void;
  isLocalLabCapture?: () => boolean;
  startCalibration: () => void;
  forceCalibrationCompletion: () => void;
  resetVitalSigns: () => VitalSignsResult | null;
  fullResetVitalSigns: () => void;
  resetHeartBeat: () => void;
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
  setCameraRuntimeHints: (diag: Record<string, unknown> | null | undefined) => void;
  syncCameraHints: () => void;
  resetFingerContactSession: () => void;
  resetSessionRefs: () => void;
  setShowResults: (v: boolean) => void;
  setMeasurementSummary: (v: { totalBeats: number; arrhythmiaBeats: number; normalPercent: number; usefulMs: number } | null) => void;
  setHeartbeatSignal: (v: number) => void;
  setBeatMarker: (v: number) => void;
  setRRIntervals: (v: number[]) => void;
  setVitalSigns: (v: VitalSignsResult | ((prev: VitalSignsResult) => VitalSignsResult)) => void;
  vitalSignsRef: React.MutableRefObject<VitalSignsResult>;
  totalBeatsRef: React.MutableRefObject<number>;
  arrhythmiaBeatsRef: React.MutableRefObject<number>;
  motionArtifactFramesRef: React.MutableRefObject<number>;
  saturationFramesRef: React.MutableRefObject<number>;
  underexposedFramesRef: React.MutableRefObject<number>;
  artifactCheckFramesRef: React.MutableRefObject<number>;
  lastArrhythmiaData: React.MutableRefObject<{ timestamp: number; rmssd: number; rrVariation: number } | null>;
  isMonitoringRef: React.MutableRefObject<boolean>;
  lastSignal: import('@/types/signal').ProcessedSignal | null;
  sanityProfileId: string;
  getBackpressureConfig: () => import('@/lib/perf/backpressureConfig').BackpressureConfig;
  setHeartBeatRuntimeHints: (hints: import('@/lib/device/cameraDeviceProfile').CameraRuntimeHints) => void;
  getIntegritySnapshot?: () => IntegritySnapshot;
}

export function useMeasurementSession({
  cameraRef: _cameraRef,
  startFrameLoop, stopFrameLoop,
  startProcessing, stopProcessing, isLocalLabCapture,
  startCalibration, forceCalibrationCompletion,
  resetVitalSigns, fullResetVitalSigns,
  resetHeartBeat,
  saveMeasurement,
  setCameraRuntimeHints: _setCameraRuntimeHints,
  syncCameraHints,
  resetFingerContactSession,
  resetSessionRefs,
  setShowResults: _setShowResults, setMeasurementSummary: _setMeasurementSummary,
  setHeartbeatSignal, setBeatMarker, setRRIntervals,
  setVitalSigns,
  vitalSignsRef,
  totalBeatsRef, arrhythmiaBeatsRef,
  motionArtifactFramesRef, saturationFramesRef,
  underexposedFramesRef, artifactCheckFramesRef,
  lastArrhythmiaData,
  isMonitoringRef,
  lastSignal,
  sanityProfileId,
  getBackpressureConfig: _getBackpressureConfig,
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
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [measurementSummary, setLocalMeasurementSummary] = useState<{
    totalBeats: number;
    arrhythmiaBeats: number;
    normalPercent: number;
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
  const monitoringActiveRef = useRef(false);
  const finalizeRef = useRef<(() => Promise<void>) | null>(null);
  const [copilotSnapshot, setCopilotSnapshot] = useState<CopilotSnapshot | null>(null);
  const [copilotFresh, setCopilotFresh] = useState(false);
  const lastCopilotFrameAtRef = useRef<number | null>(null);
  const publishCopilot = useCallback(() => {
    const s = copilotRef.current!.snapshot;
    // Publicación a 4 Hz; nunca se entrega a React el objeto mutable del DSP.
    setCopilotSnapshot({ ...s, posterior: s.posterior.slice(), features: { ...s.features },
      personal: { ...s.personal }, actions: { ...s.actions } });
    const frameAt = lastCopilotFrameAtRef.current;
    setCopilotFresh(frameAt !== null && performance.now() - frameAt <= MEASUREMENT_COPILOT.maxStepMs);
  }, []);

  const observeCopilotSignal = useCallback((signal: import('@/types/signal').ProcessedSignal, verified: boolean) => {
    if (!monitoringActiveRef.current || isLocalLabCapture?.() ||
        !Number.isFinite(signal.timestamp) || performance.now() - signal.timestamp > MEASUREMENT_COPILOT.maxStepMs ||
        signal.timestamp > performance.now() + 16 ||
        (lastCopilotFrameAtRef.current !== null && signal.timestamp <= lastCopilotFrameAtRef.current)) return;
    copilotRef.current!.observe(signal, verified);
    lastCopilotFrameAtRef.current = signal.timestamp;
    if (copilotSessionComplete(copilotRef.current!.snapshot.usefulMs)) {
      publishCopilot();
      void finalizeRef.current?.().catch(error => logWarn('useMeasurementSession', 'Measurement finalization failed', error));
    }
  }, [isLocalLabCapture, publishCopilot]);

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

  // Wake lock
  const requestWakeLock = useCallback(async () => {
    if ('wakeLock' in navigator && navigator.wakeLock) {
      try {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
      } catch {
        logWarn('useMeasurementSession', 'WakeLock request failed');
      }
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      wakeLockRef.current.release();
      wakeLockRef.current = null;
    }
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isMonitoring) {
        requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const preventScroll = (e: Event) => {
      const target = e.target as HTMLElement;
      if (target.closest('.overflow-y-auto')) {
        return;
      }
      e.preventDefault();
    };

    if (isMonitoring) {
      document.body.addEventListener('touchmove', preventScroll, { passive: false });
      document.body.addEventListener('scroll', preventScroll, { passive: false });
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.body.removeEventListener('touchmove', preventScroll);
      document.body.removeEventListener('scroll', preventScroll);
      releaseWakeLock();
    };
  }, [isMonitoring, requestWakeLock, releaseWakeLock]);

  useEffect(() => {
    if (isMonitoring) {
      if (isMonitoring && monitoringStartedAtRef.current === 0) {
        monitoringStartedAtRef.current = performance.now();
      }
    } else {
      monitoringStartedAtRef.current = 0;
    }
  }, [isMonitoring]);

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

  // === INICIO DE MONITOREO ===
  const startMonitoring = useCallback(() => {
    if (isMonitoring || monitoringActiveRef.current) return;
    finalizingRef.current = false;
    monitoringActiveRef.current = true;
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
    totalBeatsRef.current = 0;
    arrhythmiaBeatsRef.current = 0;
    // arrhythmia se resetea desde VitalSignsProcessor; no hay propiedad plana

    startProcessing();
    setIsCameraOn(true);
    setIsMonitoring(true);
    requestWakeLock();

    if (measurementTimerRef.current) {
      clearInterval(measurementTimerRef.current);
    }
    measurementTimerRef.current = window.setInterval(() => {
      setElapsedTime(Math.floor((performance.now() - monitoringStartedAtRef.current) / 1000));
      if (!isLocalLabCapture?.()) publishCopilot();
    }, MEASUREMENT_COPILOT.publishEveryMs);

    setAuditProfile(sanityProfileId);

    startCalibration();
    resetFingerContactSession();
    setHeartBeatRuntimeHints(inferCameraRuntimeHints());
  }, [isMonitoring, enterFullScreen, startProcessing, startCalibration, requestWakeLock, sanityProfileId, setHeartBeatRuntimeHints, totalBeatsRef, arrhythmiaBeatsRef, resetFingerContactSession, publishCopilot, isLocalLabCapture]);

  // === CUANDO LA CÁMARA ESTÁ LISTA ===
  const handleStreamReady = useCallback((stream: MediaStream) => {
    if (!monitoringActiveRef.current) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    setCameraStream(stream);
    syncCameraHints();
    // El propio bucle espera readyState. No dejar listeners canplay vivos
    // después de terminar o reiniciar la sesión.
    startFrameLoop();
  }, [startFrameLoop, syncCameraHints]);

  // === FINALIZAR MEDICIÓN ===
  const finalizeMeasurement = useCallback(async () => {
    if (!isMonitoring || finalizingRef.current) return;
    finalizingRef.current = true;
    monitoringActiveRef.current = false;

    try {
      const localTrial = isLocalLabCapture?.() === true;
      playCompletionSound();
      void triggerSessionEndHaptic();

      stopFrameLoop();
      if (measurementTimerRef.current) {
        clearInterval(measurementTimerRef.current);
        measurementTimerRef.current = null;
      }

      stopProcessing();
      setIsCameraOn(false);

      if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        setCameraStream(null);
      }
      releaseWakeLock();

      if (vitalSignsRef.current.isCalibrating) {
        forceCalibrationCompletion();
      }

      const savedResults = resetVitalSigns();

      const dataToSave = savedResults ?? vitalSignsRef.current;
      const sqForSave = Math.round(
        dataToSave.signalQuality ?? lastSignalRef.current?.quality ?? 0,
      );
      const usefulMs = copilotRef.current!.snapshot.usefulMs;
      const hasMeasurable = usefulMs > 0 && totalBeatsRef.current > 0 &&
        dataToSave.heartRate.status === 'VALID' && Number.isFinite(dataToSave.heartRate.value) &&
        (dataToSave.heartRate.value ?? 0) > 0;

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


      setIsMonitoring(false);
      isMonitoringRef.current = false;
      releaseWakeLock();

      if (localTrial) {
        fullResetVitalSigns();
        setVitalSigns(createDefaultVitalSignsResult());
        setLocalShowResults(false);
        setElapsedTime(0);
        return;
      }

      setVitalSigns(hasMeasurable ? dataToSave : createDefaultVitalSignsResult());
      setLocalShowResults(true);

      const total = totalBeatsRef.current;
      const arrBeats = arrhythmiaBeatsRef.current;
      setLocalMeasurementSummary({
        usefulMs: hasMeasurable ? usefulMs : 0,
        totalBeats: total,
        arrhythmiaBeats: arrBeats,
        normalPercent: total > 0 ? Math.round(((total - arrBeats) / total) * 100) : 0,
      });

      setElapsedTime(0);
    } catch (error) {
      finalizingRef.current = false;
      throw error;
    }
  }, [isMonitoring, cameraStream, stopFrameLoop, stopProcessing, isLocalLabCapture, forceCalibrationCompletion, resetVitalSigns, fullResetVitalSigns, saveMeasurement, vitalSignsRef, releaseWakeLock, isMonitoringRef, totalBeatsRef, arrhythmiaBeatsRef, motionArtifactFramesRef, saturationFramesRef, underexposedFramesRef, artifactCheckFramesRef, setVitalSigns, getIntegritySnapshot]);

  finalizeRef.current = finalizeMeasurement;

  // === RESET COMPLETO ===
  const handleReset = useCallback(() => {
    monitoringActiveRef.current = false;
    copilotRef.current!.reset();
    lastCopilotFrameAtRef.current = null;
    setCopilotSnapshot(null);
    setCopilotFresh(false);
    stopFrameLoop();
    if (measurementTimerRef.current) {
      clearInterval(measurementTimerRef.current);
      measurementTimerRef.current = null;
    }

    stopProcessing();
    fullResetVitalSigns();
    resetHeartBeat();

    setIsCameraOn(false);

    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      setCameraStream(null);
    }

    setIsMonitoring(false);
    isMonitoringRef.current = false;
    setLocalShowResults(false);
    setLocalMeasurementSummary(null);
    setValidationVerdict(null);
    validationBufferRef.current = [];
    setElapsedTime(0);
    setVitalSigns(createDefaultVitalSignsResult());

    resetSessionRefs();
    setHeartbeatSignal(0);
    setBeatMarker(0);
    setRRIntervals([]);
    lastArrhythmiaData.current = null;
  }, [cameraStream, stopFrameLoop, stopProcessing, fullResetVitalSigns, resetHeartBeat, resetSessionRefs, isMonitoringRef, setHeartbeatSignal, setBeatMarker, setRRIntervals, lastArrhythmiaData, setVitalSigns]);

  // La captura de laboratorio conserva su límite previo; la medición usa tiempo útil.
  useEffect(() => {
    if (isMonitoring && isLocalLabCapture?.() && elapsedTime >= 90) {
      void finalizeMeasurement().catch(error => {
        logWarn('useMeasurementSession', 'Measurement finalization failed', error);
      });
    }
  }, [elapsedTime, isMonitoring, finalizeMeasurement, isLocalLabCapture]);

  useEffect(() => () => {
    monitoringActiveRef.current = false;
    if (measurementTimerRef.current) clearInterval(measurementTimerRef.current);
  }, []);

  // Sincronizar isMonitoringRef
  useEffect(() => {
    isMonitoringRef.current = isMonitoring;
  }, [isMonitoring, isMonitoringRef]);

  return {
    copilotSnapshot, copilotFresh, observeCopilotSignal,
    isMonitoring,
    setIsMonitoring,
    isCameraOn,
    setIsCameraOn,
    elapsedTime,
    setElapsedTime,
    cameraStream,
    setCameraStream,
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
