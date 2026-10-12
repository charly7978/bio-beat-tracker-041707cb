import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { Heart, AlertTriangle, Activity, X, Shield, Clock, CheckCircle2, XCircle, Brain, Loader2, Sliders, User, Check } from "lucide-react";
import CameraView, { CameraViewHandle } from "@/components/CameraView";
import { CalibrationManager } from "@/modules/vital-signs/CalibrationManager";
import type { VitalSignsResult } from "@/modules/vital-signs/VitalSignsProcessor";
import { supabase } from "@/integrations/supabase/client";
import { useSignalProcessor } from "@/hooks/useSignalProcessor";
import { useHeartBeatProcessor } from "@/hooks/useHeartBeatProcessor";
import { useVitalSignsProcessor } from "@/hooks/useVitalSignsProcessor";
import { useSaveMeasurement, decryptLocalMeasurements } from "@/hooks/useSaveMeasurement";
import { toast } from "@/hooks/use-toast";
import { healthBridge } from "@/lib/capacitor/healthBridge";
import { useHealthAnalysis } from "@/hooks/useHealthAnalysis";
import { useFrameLoop } from "@/hooks/useFrameLoop";
import { useVisionTracker } from "@/hooks/useVisionTracker";
import { useSignalRouter } from "@/hooks/useSignalRouter";
import { useMeasurementSession } from "@/hooks/useMeasurementSession";
import PPGSignalMeter from "@/components/PPGSignalMeter";
import { PoincarePlot } from "@/components/PoincarePlot";
import { WebrtcCallWidget } from "@/components/WebrtcCallWidget";
import VisionOverlay from "@/components/VisionOverlay";
import { resolveAcquisitionStatus } from "@/lib/acquisition/resolveAcquisitionStatus";
import { inferCameraRuntimeHints } from "@/lib/device/cameraDeviceProfile";
import type { ContactState } from "@/types/signal";
import { usePerfTelemetry } from "@/hooks/usePerfTelemetry";
import { triggerCalibrationCompleteHaptic } from "@/utils/haptics";
import { createLogger } from "@/utils/logger";
import { SPLASH_HONEST_NOTE, SPLASH_STEPS } from "@/lib/ui/monitorCopy";
import { scoreFingerGeometry, fingerRoiFromLandmarks } from "@/lib/vision/fingerGeometry";
import { scoreFaceGeometry, faceRoisFromDetection } from "@/lib/vision/faceGeometry";
import { visionHintForProcessor } from "@/lib/vision/guidanceMapper";
import { COLOR, RADIUS, SPACE, TYPE, SHADOW, Z } from "@/design/tokens";
import { MedicalCard } from "@/components/medical/MedicalCard";
import { MetricTile } from "@/components/medical/MetricTile";
import { StatusPill } from "@/components/medical/StatusPill";
import { MedicalModal } from "@/components/medical/MedicalModal";

const log = createLogger('Index');

interface ActiveUser {
  id: string;
  email?: string;
}

interface HistoricalMeasurement {
  id: string;
  heart_rate: number;
  spo2: number;
  systolic: number;
  diastolic: number;
  arrhythmia_count: number;
  quality: number;
  measured_at: string;
  isCloud?: boolean;
}

const Index = () => {
  const cameraRef = useRef<CameraViewHandle>(null);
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

  const {
    startProcessing,
    stopProcessing,
    lastSignal,
    processFrame,
    isProcessing,
    getRGBStats,
    getBackpressureState,
    getBackpressureConfig,
    currentStride,
    setSignalCallback,
    setCameraRuntimeHints,
    setGymReferenceBpm,
    setVisionHint,
    setVisionRoiSeed,
    resetProcessor,
    measurementMode,
    setMeasurementMode,
  } = useSignalProcessor();

  const {
    processSignal: processHeartBeat,
    setFingerPlacementMode: setHeartBeatPlacementMode,
    setRuntimeHints: setHeartBeatRuntimeHints,
    reset: resetHeartBeat,
    reacquirePeaks: reacquireHeartPeaks,
    getAppliedCorrection: getHeartBeatAppliedCorrection,
  } = useHeartBeatProcessor();

  const {
    processSignal: processVitalSigns,
    setPlacementMode: setVitalsPlacementMode,
    setRGBData,
    reset: resetVitalSigns,
    fullReset: fullResetVitalSigns,
    lastValidResults,
    setLastValidResults,
    startCalibration,
    forceCalibrationCompletion,
    syncAnthropometric,
    getCalibrationProgress
  } = useVitalSignsProcessor();

  const { saveMeasurement } = useSaveMeasurement();
  const { analysis, isAnalyzing, analyzeVitals, clearAnalysis } = useHealthAnalysis();

  const cameraHintsRef = useRef(inferCameraRuntimeHints());
  const syncCameraHints = useCallback(() => {
    const d = cameraRef.current?.getDiagnostics?.() as Record<string, unknown> | undefined;
    if (!d?.active) return;
    cameraHintsRef.current = inferCameraRuntimeHints(d);
    setCameraRuntimeHints(d);
    setHeartBeatRuntimeHints(cameraHintsRef.current);
  }, [setCameraRuntimeHints, setHeartBeatRuntimeHints]);

  const processHeartBeatApi = useMemo(() => ({
    processSignal: processHeartBeat,
    setFingerPlacementMode: (mode: import('@/types/signal').FingerPlacementMode) => { setHeartBeatPlacementMode(mode); },
    setRuntimeHints: setHeartBeatRuntimeHints,
    reacquirePeaks: reacquireHeartPeaks,
    reset: resetHeartBeat,
    getAppliedCorrection: getHeartBeatAppliedCorrection,
  }), [processHeartBeat, setHeartBeatPlacementMode, setHeartBeatRuntimeHints, reacquireHeartPeaks, resetHeartBeat, getHeartBeatAppliedCorrection]);

  const processVitalSignsApi = useMemo(() => ({
    processSignal: processVitalSigns,
    setPlacementMode: setVitalsPlacementMode,
    setRGBData,
    getRGBStats,
  }), [processVitalSigns, setVitalsPlacementMode, setRGBData, getRGBStats]);

  const router = useSignalRouter({
    processHeartBeat: processHeartBeatApi,
    processVitalSigns: processVitalSignsApi,
    cameraHintsRef,
    ppgMeterRef,
    postGymReferenceBpm: setGymReferenceBpm,
  });

  const vision = useVisionTracker({
    enabled: isProcessing,
    mode: measurementMode,
  });

  useEffect(() => {
    if (!isProcessing) return;
    let frameId: number;
    const loop = () => {
      if (!isProcessing) return;
      const hand = vision.hand;
      const face = vision.face;
      const status = vision.status;

      if (measurementMode === 'finger' && hand?.present && hand.landmarks.length >= 21) {
        const geo = scoreFingerGeometry(hand.landmarks);
        const seed = fingerRoiFromLandmarks(hand.landmarks, Date.now());
        if (seed) {
          setVisionRoiSeed(seed);
        }
        const hint = visionHintForProcessor(geo.overall, status, Date.now());
        setVisionHint(hint.geometryOverall);
      } else if (measurementMode === 'gym' && face?.present && face.keypoints.length >= 6) {
        const geo = scoreFaceGeometry(face.box, face.keypoints);
        const seeds = faceRoisFromDetection(face.box, face.keypoints, Date.now());
        if (seeds.length > 0) {
          const foreheadSeed = seeds.find(s => s.kind === 'face-forehead');
          if (foreheadSeed) {
            setVisionRoiSeed(foreheadSeed);
          }
        }
        const hint = visionHintForProcessor(geo.overall, status, Date.now());
        setVisionHint(hint.geometryOverall);
      } else {
        setVisionHint(0);
        setVisionRoiSeed(null);
      }
      frameId = requestAnimationFrame(loop);
    };
    frameId = requestAnimationFrame(loop);
    return () => {
      if (frameId) cancelAnimationFrame(frameId);
    };
  }, [isProcessing, measurementMode, vision.hand, vision.face, vision.status, setVisionHint, setVisionRoiSeed]);

  const { startFrameLoop, stopFrameLoop } = useFrameLoop({
    cameraRef,
    canvasRef,
    ctxRef,
    processFrame,
    onFrame: vision.onFrame,
  });

  const session = useMeasurementSession({
    cameraRef,
    startFrameLoop,
    stopFrameLoop,
    startProcessing,
    stopProcessing,
    startCalibration,
    forceCalibrationCompletion,
    resetVitalSigns,
    fullResetVitalSigns,
    resetHeartBeat,
    saveMeasurement,
    setCameraRuntimeHints,
    resetProcessor,
    syncCameraHints,
    resetFingerContactSession: router.resetFingerContactSession,
    resetSessionRefs: router.resetSessionRefs,
    setShowResults: (v) => session.setLocalShowResults(v),
    setMeasurementSummary: (v) => session.setLocalMeasurementSummary(v),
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
    mode: measurementMode,
    getBackpressureConfig,
    setHeartBeatRuntimeHints,
  });

  useEffect(() => {
    setSignalCallback(router.handleSignalRealtime);
    return () => setSignalCallback(null);
  }, [setSignalCallback, router.handleSignalRealtime]);

  useEffect(() => {
    router.setIsMonitoringRef(session.isMonitoring);
  }, [session.isMonitoring, router]);

  const exposureLockedRef = useRef(false);
  const lastRawRedRef = useRef(0);
  if (typeof lastSignal?.rawRed === 'number') lastRawRedRef.current = lastSignal.rawRed;
  useEffect(() => {
    const cs = lastSignal?.contactState;
    if (cs === 'NO_CONTACT' || cs == null) {
      exposureLockedRef.current = false;
      return;
    }
    if (!exposureLockedRef.current && cs === 'STABLE_CONTACT' && measurementMode !== 'gym') {
      exposureLockedRef.current = true;
      cameraRef.current?.optimizeForFinger?.(lastRawRedRef.current);
    }
  }, [lastSignal?.contactState, measurementMode]);

  const { setVitalSigns: routerSetVitalSigns } = router;
  const { setLocalShowResults: sessionSetLocalShowResults } = session;
  useEffect(() => {
    if (
      lastValidResults &&
      !session.isMonitoring &&
      (!session.validationVerdict || session.validationVerdict.accepted)
    ) {
      routerSetVitalSigns(lastValidResults);
      sessionSetLocalShowResults(true);
    }
  }, [lastValidResults, session.isMonitoring, session.validationVerdict, routerSetVitalSigns, sessionSetLocalShowResults]);

  const [showAIAnalysis, setShowAIAnalysis] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showTelemedicine, setShowTelemedicine] = useState(false);
  const [webgpuAvail, setWebgpuAvail] = useState<'checking' | 'yes' | 'no'>('checking');
  const [healthAvail, setHealthAvail] = useState<'checking' | 'yes' | 'no'>('checking');
  const [encryptionReady, setEncryptionReady] = useState(false);
  const [riskResult, setRiskResult] = useState<string | null>(null);
  const [age, setAge] = useState<string>("35");
  const [height, setHeight] = useState<string>("172");
  const [weight, setWeight] = useState<string>("70");
  const [gender, setGender] = useState<"male" | "female">("male");
  const [refSys, setRefSys] = useState<string>("");
  const [refDia, setRefDia] = useState<string>("");
  const [refSpo2, setRefSpo2] = useState<string>("");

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

  const [activeTab, setActiveTab] = useState<'profile' | 'calibration' | 'history' | 'account'>('profile');
  const [history, setHistory] = useState<HistoricalMeasurement[]>([]);
  const [currentUser, setCurrentUser] = useState<ActiveUser | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [confirmClear, setConfirmClear] = useState(false);
  const confirmClearTimer = useRef<number | null>(null);

  const fetchHistory = useCallback(async () => {
    try {
      const localData = await decryptLocalMeasurements();
      const typedLocal = localData as HistoricalMeasurement[];
      const formattedLocal = typedLocal.map((m: HistoricalMeasurement) => ({
        ...m,
        isCloud: false,
      }));

      const { data: { user } } = await supabase.auth.getUser();
      let cloudData: HistoricalMeasurement[] = [];
      if (user) {
        const { data, error } = await supabase
          .from("measurements")
          .select("*")
          .eq("user_id", user.id)
          .order("measured_at", { ascending: false });
        if (!error && data) {
          cloudData = data.map((m: HistoricalMeasurement) => ({
            ...m,
            isCloud: true,
          }));
        }
      }

      const combined = [...formattedLocal, ...cloudData].sort(
        (a, b) => new Date(b.measured_at).getTime() - new Date(a.measured_at).getTime()
      );
      setHistory(combined);
    } catch (err) {
      log.error("Error fetching history:", err);
    }
  }, []);

  const handleClearHistory = useCallback(() => {
    if (!confirmClear) {
      setConfirmClear(true);
      toast({ title: "Confirmar borrado", description: "Pulsa LIMPIAR de nuevo para borrar el historial local." });
      if (confirmClearTimer.current !== null) window.clearTimeout(confirmClearTimer.current);
      confirmClearTimer.current = window.setTimeout(() => setConfirmClear(false), 5000);
      return;
    }
    if (confirmClearTimer.current !== null) window.clearTimeout(confirmClearTimer.current);
    confirmClearTimer.current = null;
    setConfirmClear(false);
    localStorage.removeItem("local_measurements");
    localStorage.removeItem("bb-crypto-key");
    fetchHistory();
    toast({ title: "Historial borrado", description: "Historial local de este dispositivo eliminado." });
  }, [fetchHistory, confirmClear]);

  useEffect(() => () => {
    if (confirmClearTimer.current !== null) window.clearTimeout(confirmClearTimer.current);
  }, []);

  const handleExportCSV = useCallback(() => {
    if (history.length === 0) {
      toast({ title: "Sin datos", description: "No hay mediciones en el historial para exportar." });
      return;
    }
    const esc = (v: unknown): string => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const vitalsCell = (v: number | null | undefined): string =>
      v != null && v > 0 ? String(Math.round(v)) : 'no disponible';
    const rows: string[] = [
      [
        esc('Fecha'),
        esc('Origen'),
        esc('Pulso (bpm, MED)'),
        esc('SpO2 (%, EXP)'),
        esc('Presion Sistolica (mmHg, EXP)'),
        esc('Presion Diastolica (mmHg, EXP)'),
        esc('Latidos Irregulares'),
      ].join(','),
    ];

    history.forEach((m) => {
      const date = new Date(m.measured_at).toISOString();
      const origin = m.isCloud ? "Nube" : "Local";
      const hr = vitalsCell(m.heart_rate);
      const spo2 = vitalsCell(m.spo2);
      const sys = vitalsCell(m.systolic);
      const dia = vitalsCell(m.diastolic);
      const arr = m.arrhythmia_count ?? 0;
      rows.push([esc(date), esc(origin), esc(hr), esc(spo2), esc(sys), esc(dia), esc(String(arr))].join(','));
    });

    const csvContent = '﻿' + rows.join('\r\n') + '\r\n';
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `historial_bio_beat_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }, [history]);

  const handleAuth = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      toast({ title: "Faltan campos", description: "Por favor rellene todos los campos." });
      return;
    }
    setAuthLoading(true);
    try {
      if (authMode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (error) throw error;
        toast({ title: "Sesión iniciada", description: "Sesión iniciada correctamente." });
      } else {
        const { error } = await supabase.auth.signUp({
          email,
          password,
        });
        if (error) throw error;
        toast({ title: "Registro completado", description: "Por favor revisa tu correo electrónico para confirmar la cuenta." });
      }
      setEmail("");
      setPassword("");
    } catch (error: unknown) {
      const err = error as Error;
      toast({ title: "Error de autenticación", description: err.message || "Error al procesar la autenticación" });
    } finally {
      setAuthLoading(false);
    }
  }, [email, password, authMode]);

  const handleSignOut = useCallback(async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      toast({ title: "Sesión cerrada", description: "Sesión cerrada." });
    } catch (error: unknown) {
      const err = error as Error;
      toast({ title: "Error", description: err.message || "Error al cerrar sesión" });
    }
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setCurrentUser(session?.user ?? null);
      fetchHistory();
    }).catch((err) => {
      log.warn('Sesión no disponible (modo local):', err);
      setCurrentUser(null);
      fetchHistory();
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setCurrentUser(session?.user ?? null);
      fetchHistory();
    });

    return () => subscription.unsubscribe();
  }, [fetchHistory]);

  useEffect(() => {
    if (showSettings) {
      fetchHistory();
    }
  }, [showSettings, fetchHistory]);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
      const gpu = (navigator as Record<string, unknown>).gpu as { requestAdapter: () => Promise<unknown> } | undefined;
      if (gpu) {
        gpu.requestAdapter().then((adapter) => {
          setWebgpuAvail(adapter ? 'yes' : 'no');
        }).catch(() => setWebgpuAvail('no'));
      } else {
        setWebgpuAvail('no');
      }
    } else {
      setWebgpuAvail('no');
    }
  }, []);

  useEffect(() => {
    healthBridge.checkAvailability().then(avail => {
      setHealthAvail(avail ? 'yes' : 'no');
    }).catch(() => setHealthAvail('no'));
  }, []);

  useEffect(() => {
    const check = () => setEncryptionReady(localStorage.getItem('bb-crypto-key') !== null);
    check();
    window.addEventListener('storage', check);
    return () => window.removeEventListener('storage', check);
  }, []);

  useEffect(() => {
    if (
      lastValidResults &&
      lastValidResults.heartRate.status === 'VALID' &&
      (lastValidResults.heartRate.value || 0) > 0
    ) {
      import('@/lib/ml/riskAnalyzer').then(({ healthRiskAnalyzer }) => {
        const risk = healthRiskAnalyzer.analyze(lastValidResults);
        setRiskResult(risk.timeline);
      }).catch((err) => {
        log.warn('Risk analysis evaluation failed:', err);
      });
    } else {
      setRiskResult(null);
    }
  }, [lastValidResults]);

  useEffect(() => {
    const profile = CalibrationManager.getInstance().getAnthropometric();
    if (profile) {
      setAge(profile.ageYears.toString());
      setHeight(profile.heightCm.toString());
      setWeight(profile.weightKg.toString());
      setGender(profile.isMale ? "male" : "female");
    }
  }, []);

  const handleSaveProfile = useCallback(() => {
    const ageVal = parseInt(age, 10);
    const heightVal = parseInt(height, 10);
    const weightVal = parseInt(weight, 10);

    if (isNaN(ageVal) || ageVal < 1 || ageVal > 120) {
      toast({ title: "Edad inválida", description: "Por favor introduce una edad válida" });
      return;
    }
    if (isNaN(heightVal) || heightVal < 50 || heightVal > 250) {
      toast({ title: "Altura inválida", description: "Por favor introduce una altura válida" });
      return;
    }
    if (isNaN(weightVal) || weightVal < 10 || weightVal > 300) {
      toast({ title: "Peso inválido", description: "Por favor introduce un peso válido" });
      return;
    }

    const profile = {
      ageYears: ageVal,
      heightCm: heightVal,
      weightKg: weightVal,
      isMale: gender === 'male',
    };
    CalibrationManager.getInstance().setAnthropometric(profile);
    syncAnthropometric();

    toast({
      title: "Perfil Guardado",
      description: "Parámetros guardados para el cálculo de bienestar (estimaciones experimentales).",
    });
  }, [age, height, weight, gender, syncAnthropometric]);

  const handleCalibrateReference = useCallback(() => {
    const sysVal = parseInt(refSys, 10);
    const diaVal = parseInt(refDia, 10);
    const spo2Val = parseInt(refSpo2, 10);
    const calib = CalibrationManager.getInstance();

    let calibratedBP = false;
    let calibratedSpo2 = false;

    if (sysVal && diaVal) {
      if (sysVal < 70 || sysVal > 220 || diaVal < 40 || diaVal > 130) {
        toast({ title: "Rango inválido", description: "Los valores de presión arterial están fuera de los rangos lógicos (Sistólica: 70-220, Diastólica: 40-130)." });
        return;
      }

      const lastBP = lastValidResults?.bloodPressure.value;
      if (lastBP) {
        const activeBp = calib.getActiveProfile('BP');
        const prevSbpOff = activeBp?.coefficients?.sbpOffset ?? activeBp?.coefficients?.systolicOffset ?? 0;
        const prevDbpOff = activeBp?.coefficients?.dbpOffset ?? activeBp?.coefficients?.diastolicOffset ?? 0;
        const rawSys = lastBP.systolic - prevSbpOff;
        const rawDia = lastBP.diastolic - prevDbpOff;
        const sbpOffset = sysVal - rawSys;
        const dbpOffset = diaVal - rawDia;

        calib.addProfile({
          id: `bp_${Date.now()}`,
          type: 'BP',
          deviceId: 'camera_ppg',
          modelName: 'Bio-PWA 2026 Engine',
          coefficients: { sbpOffset, dbpOffset },
          referenceValues: { systolic: sysVal, diastolic: diaVal },
          createdAt: Date.now(),
          expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
          method: 'cuff_reference'
        });
        calibratedBP = true;
      }
    }

    if (spo2Val) {
      if (spo2Val < 70 || spo2Val > 100) {
        toast({ title: "Rango inválido", description: "El valor de SpO2 debe estar entre 70 y 100." });
        return;
      }

      const lastSpo2 = lastValidResults?.spo2.value;
      if (lastSpo2) {
        const activeSpo2 = calib.getActiveProfile('SPO2');
        const prevSpo2Off = activeSpo2?.coefficients?.spo2Offset ?? 0;
        const rawSpo2 = lastSpo2 - prevSpo2Off;
        const spo2Offset = spo2Val - rawSpo2;

        calib.addProfile({
          id: `spo2_${Date.now()}`,
          type: 'SPO2',
          deviceId: 'camera_ppg',
          modelName: 'Beer-Lambert Camera Proxy',
          coefficients: { spo2Offset },
          referenceValues: { spo2: spo2Val },
          createdAt: Date.now(),
          expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
          method: 'oximeter_reference'
        });
        calibratedSpo2 = true;
      }
    }

    if (calibratedBP || calibratedSpo2) {
      toast({ title: "Referencia guardada", description: "Se aplicará a las estimaciones experimentales de bienestar (no es validación clínica)." });
      setRefSys("");
      setRefDia("");
      setRefSpo2("");

      if (lastValidResults) {
        const updatedBP = (sysVal && diaVal)
          ? { systolic: sysVal, diastolic: diaVal }
          : lastValidResults.bloodPressure.value;

        const updatedSpo2 = spo2Val ?? lastValidResults.spo2.value;

        const newVitals: VitalSignsResult = {
          ...lastValidResults,
          bloodPressure: (calibratedBP && updatedBP)
            ? {
                ...lastValidResults.bloodPressure,
                value: updatedBP,
                status: 'VALID',
                calibration: calib.getCalibrationInfo('BP')
              }
            : lastValidResults.bloodPressure,
          spo2: (calibratedSpo2 && updatedSpo2 != null)
            ? {
                ...lastValidResults.spo2,
                value: updatedSpo2,
                status: 'VALID',
                calibration: calib.getCalibrationInfo('SPO2')
              }
            : lastValidResults.spo2
        };

        setLastValidResults(newVitals);
        router.setVitalSigns(newVitals);
      }
    } else {
      toast({ title: "Sin referencia", description: "Introduce valores de referencia para calibrar." });
    }
  }, [refSys, refDia, refSpo2, lastValidResults, router, setLastValidResults]);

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
        title: "✓ Rendimiento restaurado",
        description: `Muestreo completo (stride ${currentStride}).`,
        duration: 2500,
      });
    }
  }, [currentStride, session.isMonitoring, getBackpressureConfig]);

  const acquisitionStatusLabel = React.useMemo(() => {
    if (!lastSignal) return "WARMUP";
    const d = lastSignal.diagnostics as Record<string, unknown> | undefined;
    const sqm = d?.sqm as Record<string, number> | undefined;
    const cam = cameraRef.current?.getDiagnostics?.() as Record<string, unknown> | undefined;
    const cs: ContactState =
      lastSignal.contactState ??
      (lastSignal.fingerDetected || lastSignal.faceDetected ? "UNSTABLE_CONTACT" : "NO_CONTACT");
    return resolveAcquisitionStatus({
      contactState: cs,
      fingerDetected: !!lastSignal.fingerDetected,
      faceDetected: !!lastSignal.faceDetected,
      mode: measurementMode,
      coverageRatio: (d?.coverageRatio as number) ?? 0,
      perfusionIndex: lastSignal.perfusionIndex ?? 0,
      motionScore: sqm?.motionScore ?? 0,
      saturationRatio: sqm?.saturationRatio ?? 0,
      underexposureRatio: sqm?.underexposureRatio ?? 0,
      fpsEffective: sqm?.fpsEffective ?? 30,
      frameDropRatio: sqm?.frameDropRatio ?? 0,
      timestampJitterMs: sqm?.timestampJitterMs ?? 0,
      torchActive: measurementMode === 'gym' ? undefined : (cam?.torchActive as boolean | undefined),
      torchSupported: measurementMode === 'gym' ? undefined : (cam?.torchSupported as boolean | undefined),
      contactVerdict: measurementMode === 'finger' ? lastSignal.contactVerdict : undefined,
    });
  }, [lastSignal, measurementMode, cameraRef]);

  useEffect(() => {
    if (!router.vitalSigns.isCalibrating) return;

    const interval = setInterval(() => {
      const currentProgress = getCalibrationProgress();

      if (currentProgress >= 100) {
        clearInterval(interval);
        triggerCalibrationCompleteHaptic().catch(() => undefined);
      }
    }, 500);

    return () => clearInterval(interval);
  }, [router.vitalSigns.isCalibrating, getCalibrationProgress]);

  const sessionResetRef = useRef(session.handleReset);
  sessionResetRef.current = session.handleReset;
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const errType = detail?.type;
      const titles: Record<string, string> = {
        permission_denied: "Permiso de cámara denegado",
        not_found: "No se encontró cámara trasera",
        not_readable: "Cámara en uso por otra aplicación",
        overconstrained: "Cámara no compatible",
        abort: "Inicio de cámara cancelado",
        timeout: "La cámara no responde",
        interrupted: "Medición interrumpida",
      };
      const descriptions: Record<string, string> = {
        permission_denied: "Concede el permiso en Ajustes > Aplicaciones > Bio-Beat Tracker > Permisos.",
        not_found: "Asegúrate de que el dispositivo tenga cámara trasera.",
        not_readable: "Cierra otras apps que usen la cámara e intenta de nuevo.",
        overconstrained: "Usando configuración por defecto.",
        abort: "Intenta nuevamente.",
        timeout: "La cámara no presentó imagen a tiempo. Reintenta con buena luz.",
        interrupted: "La pestaña se ocultó: la sesión se descartó sin guardar.",
      };
      toast({
        title: titles[errType] || "Cámara trasera no disponible",
        description: descriptions[errType] || "Verifica los permisos de cámara e intenta nuevamente.",
        duration: 6000,
      });
      if (
        (errType === 'permission_denied' || errType === 'not_found') &&
        router.isMonitoringRef.current
      ) {
        sessionResetRef.current();
      }
    };
    const interruptedHandler = () => {
      toast({
        title: "Medición interrumpida",
        description: "La pestaña se ocultó: pistas liberadas y sesión descartada sin guardar.",
        duration: 5000,
      });
    };
    const stallHandler = () => {
      if (!router.isMonitoringRef.current) return;
      toast({
        title: "Procesamiento detenido",
        description: "Sin señal del procesador. Detén y reinicia la medición.",
        variant: "destructive",
        duration: 6000,
      });
    };
    window.addEventListener('camera-error', handler);
    window.addEventListener('camera-interrupted', interruptedHandler);
    window.addEventListener('processor-stall', stallHandler);
    return () => {
      window.removeEventListener('camera-error', handler);
      window.removeEventListener('camera-interrupted', interruptedHandler);
      window.removeEventListener('processor-stall', stallHandler);
    };
  }, [router.isMonitoringRef]);

  const handleToggleMonitoring = () => {
    if (session.isMonitoring) {
      session.finalizeMeasurement();
    } else {
      session.startMonitoring();
    }
  };

  const handleReset = () => {
    session.handleReset();
  };

  const sqiValue = Math.round(lastSignal?.quality || 0);
  const sqiStatus = sqiValue > 60 ? 'good' : sqiValue > 30 ? 'weak' : 'none';
  const sqiColor = sqiStatus === 'good' ? COLOR.success.css : sqiStatus === 'weak' ? COLOR.warning.css : COLOR.textDim.css;

  const isMonitoring = session.isMonitoring;
  const monitoringBg = isMonitoring
    ? `color-mix(in oklch, ${COLOR.alarmHigh.css} 20%, transparent)`
    : `color-mix(in oklch, ${COLOR.signalTrace.css} 15%, transparent)`;
  const monitoringBorder = isMonitoring
    ? `color-mix(in oklch, ${COLOR.alarmHigh.css} 40%, transparent)`
    : `color-mix(in oklch, ${COLOR.signalTrace.css} 30%, transparent)`;
  const monitoringColor = isMonitoring ? COLOR.alarmHigh.css : COLOR.signalTrace.css;

  const isGym = measurementMode === 'gym';
  const modeBg = isGym
    ? `color-mix(in oklch, ${COLOR.alarmMedium.css} 20%, transparent)`
    : `color-mix(in oklch, ${COLOR.signalTrace.css} 15%, transparent)`;
  const modeBorder = isGym
    ? `color-mix(in oklch, ${COLOR.alarmMedium.css} 50%, transparent)`
    : `color-mix(in oklch, ${COLOR.signalTrace.css} 30%, transparent)`;
  const modeColor = isGym ? COLOR.alarmMedium.css : COLOR.signalTrace.css;

  const validationAccepted = session.validationVerdict?.accepted ?? false;
  const validationBg = validationAccepted
    ? `color-mix(in oklch, ${COLOR.success.css} 5%, transparent)`
    : `color-mix(in oklch, ${COLOR.warning.css} 5%, transparent)`;
  const validationBorder = validationAccepted
    ? `color-mix(in oklch, ${COLOR.success.css} 30%, transparent)`
    : `color-mix(in oklch, ${COLOR.warning.css} 30%, transparent)`;

  const sqiBg = sqiStatus === 'good'
    ? `color-mix(in oklch, ${COLOR.success.css} 10%, transparent)`
    : sqiStatus === 'weak'
    ? `color-mix(in oklch, ${COLOR.warning.css} 10%, transparent)`
    : `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`;
  const sqiBorder = sqiStatus === 'good'
    ? `color-mix(in oklch, ${COLOR.success.css} 30%, transparent)`
    : sqiStatus === 'weak'
    ? `color-mix(in oklch, ${COLOR.warning.css} 30%, transparent)`
    : `color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`;
  const sqiText = sqiStatus === 'good' ? 'BUENA' : sqiStatus === 'weak' ? 'DÉBIL' : 'SIN SEÑAL';

  return (
    <div
      className="fixed inset-0 flex flex-col"
      style={{
        height: '100svh',
        width: '100vw',
        maxWidth: '100vw',
        maxHeight: '100svh',
        overflow: 'hidden',
        background: COLOR.bg.css,
        touchAction: 'pan-y',
        overscrollBehavior: 'none',
        userSelect: 'none',
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      {!session.isFullscreen && (
        <div
          className="fixed inset-0 flex flex-col items-center justify-center"
          style={{
            zIndex: Z.boot,
            background: `linear-gradient(180deg, ${COLOR.bg.css} 0%, color-mix(in oklch, ${COLOR.surface.css} 50%, transparent) 50%, ${COLOR.bg.css} 100%)`,
          }}
        >
          <div className="relative flex flex-col items-center max-w-xs text-center px-4" style={{ gap: SPACE.xl }}>
            <div className="relative flex items-center justify-center">
              <div
                className="absolute rounded-full blur-3xl"
                style={{
                  width: 160,
                  height: 160,
                  background: `color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)`,
                  transform: 'scale(1.5)',
                }}
              />
              <div
                className="absolute rounded-full"
                style={{
                  width: 128,
                  height: 128,
                  border: `1px solid color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)`,
                  animation: 'spin 8s linear infinite',
                }}
              />
              <div
                className="relative rounded-full flex items-center justify-center"
                style={{
                  width: 96,
                  height: 96,
                  background: `color-mix(in oklch, ${COLOR.surface.css} 80%, transparent)`,
                  border: `1px solid color-mix(in oklch, ${COLOR.signalTrace.css} 40%, transparent)`,
                  boxShadow: SHADOW.xl,
                }}
              >
                <Heart
                  className="w-10 h-10 animate-cardiac"
                  style={{
                    color: COLOR.signalTrace.css,
                    filter: `drop-shadow(0 0 12px color-mix(in oklch, ${COLOR.signalTrace.css} 80%, transparent))`,
                  }}
                  fill="currentColor"
                />
              </div>
            </div>

            <div className="space-y-3">
              <h1
                className="font-extrabold"
                style={{
                  fontSize: '1.875rem',
                  fontFamily: 'var(--font-heading)',
                  letterSpacing: '0.18em',
                  background: `linear-gradient(90deg, ${COLOR.textPrimary.css}, ${COLOR.textSecondary.css}, ${COLOR.signalTrace.css})`,
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                  backgroundClip: 'text',
                }}
              >
                BIO-BEAT
              </h1>
              <div className="flex items-center justify-center gap-2">
                <span style={{ height: 1, width: 24, background: `color-mix(in oklch, ${COLOR.signalTrace.css} 40%, transparent)` }} />
                <p
                  className="uppercase"
                  style={{
                    fontSize: TYPE.MICRO,
                    fontFamily: 'var(--font-mono)',
                    fontWeight: 700,
                    letterSpacing: '0.25em',
                    color: `color-mix(in oklch, ${COLOR.signalTrace.css} 80%, transparent)`,
                  }}
                >
                  Monitor de Bienestar
                </p>
                <span style={{ height: 1, width: 24, background: `color-mix(in oklch, ${COLOR.signalTrace.css} 40%, transparent)` }} />
              </div>
            </div>

            <div
              className="flex items-center gap-1.5 p-1 rounded-2xl"
              style={{
                background: `color-mix(in oklch, ${COLOR.bg.css} 40%, transparent)`,
                backdropFilter: 'blur(12px)',
                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
              }}
            >
              <button
                type="button"
                aria-pressed={measurementMode === 'finger'}
                aria-label="Modo dedo (cámara trasera)"
                onClick={() => { setMeasurementMode('finger'); resetProcessor(); }}
                className="flex items-center gap-1.5 rounded-xl transition-all"
                style={{
                  padding: `${SPACE.sm}px ${SPACE.md}px`,
                  minHeight: 44,
                  fontSize: TYPE.MICRO,
                  fontFamily: 'var(--font-mono)',
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  color: measurementMode === 'finger' ? COLOR.bg.css : COLOR.textDim.css,
                  background: measurementMode === 'finger' ? COLOR.signalTrace.css : 'transparent',
                  boxShadow: measurementMode === 'finger' ? SHADOW.md : undefined,
                }}
              >
                <Heart className="w-3 h-3" />
                DEDO (TRASERA)
              </button>
              <button
                type="button"
                aria-pressed={measurementMode === 'gym'}
                aria-label="Modo gym facial (cámara frontal)"
                onClick={() => { setMeasurementMode('gym'); resetProcessor(); }}
                className="flex items-center gap-1.5 rounded-xl transition-all"
                style={{
                  padding: `${SPACE.sm}px ${SPACE.md}px`,
                  minHeight: 44,
                  fontSize: TYPE.MICRO,
                  fontFamily: 'var(--font-mono)',
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  color: measurementMode === 'gym' ? COLOR.bg.css : COLOR.textDim.css,
                  background: measurementMode === 'gym' ? COLOR.alarmMedium.css : 'transparent',
                  boxShadow: measurementMode === 'gym' ? SHADOW.md : undefined,
                }}
              >
                <Activity className="w-3 h-3" />
                MODO GYM (FACIAL)
              </button>
            </div>

            <button
              onClick={() => {
                session.enterFullScreen();
                session.startMonitoring();
              }}
              className="relative overflow-hidden rounded-2xl transition-all active:scale-95"
              style={{
                padding: `${SPACE.md}px ${SPACE.xl}px`,
                boxShadow: SHADOW.lg,
              }}
            >
              <div
                className="absolute inset-0 opacity-90"
                style={{
                  background: `linear-gradient(90deg, ${COLOR.success.css}, ${COLOR.alarmLow.css})`,
                }}
              />
              <div
                className="absolute inset-0 rounded-2xl"
                style={{
                  border: `1px solid color-mix(in oklch, ${COLOR.success.css} 40%, transparent)`,
                }}
              />
              <span
                className="relative uppercase flex items-center gap-2"
                style={{
                  fontSize: TYPE.BODY,
                  fontFamily: 'var(--font-mono)',
                  fontWeight: 700,
                  letterSpacing: '0.2em',
                  color: COLOR.textPrimary.css,
                }}
              >
                <Activity className="w-4 h-4" />
                INICIAR SISTEMA
              </span>
            </button>

            <div
              className="grid grid-cols-3 gap-x-3 gap-y-3 opacity-90"
              role="list"
              aria-label="Cómo medir en 3 pasos"
            >
              {SPLASH_STEPS.map((s) => (
                <div
                  key={s.n}
                  role="listitem"
                  className="text-left space-y-1 rounded-xl"
                  style={{
                    padding: SPACE.sm,
                    background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
                    backdropFilter: 'blur(12px)',
                    border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                  }}
                >
                  <p
                    className="uppercase"
                    style={{
                      fontSize: TYPE.MICRO,
                      fontFamily: 'var(--font-mono)',
                      fontWeight: 700,
                      letterSpacing: '0.08em',
                      color: COLOR.signalTrace.css,
                    }}
                  >
                    {s.n} · {s.title}
                  </p>
                  <p
                    style={{
                      fontSize: TYPE.MICRO,
                      fontFamily: 'var(--font-mono)',
                      lineHeight: 1.4,
                      color: COLOR.textSecondary.css,
                    }}
                  >
                    {s.detail}
                  </p>
                </div>
              ))}
            </div>

            <div
              className="space-y-1 text-center uppercase"
              style={{
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                color: COLOR.textDim.css,
                letterSpacing: '0.08em',
                opacity: 0.7,
              }}
            >
              <p>{SPLASH_HONEST_NOTE}</p>
              <p>Tu pulso se lee donde la luz atraviesa la piel</p>
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 relative">
        <div className="absolute inset-0">
          <CameraView
            ref={cameraRef}
            onStreamReady={session.handleStreamReady}
            isMonitoring={session.isCameraOn}
            measurementMode={measurementMode}
            faceDetected={lastSignal?.faceDetected}
          />
          <VisionOverlay
            hand={vision.hand}
            face={vision.face}
            status={vision.status}
            measurementMode={measurementMode}
            contactVerdict={lastSignal?.contactState ?? 'NO_CONTACT'}
          />
        </div>

        <div
          className="absolute top-0 left-0 right-0 z-30 flex items-center justify-between"
          style={{
            height: 44,
            paddingLeft: SPACE.md,
            paddingRight: SPACE.md,
            background: `color-mix(in oklch, ${COLOR.surface.css} 78%, transparent)`,
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            borderBottom: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
            boxShadow: SHADOW.sm,
          }}
        >
          <div className="flex items-center gap-2 min-w-0 shrink">
            <div className="relative flex items-center justify-center shrink-0">
              {session.isMonitoring && (
                <div
                  className="absolute rounded-full animate-ping pointer-events-none"
                  style={{
                    width: 20,
                    height: 20,
                    background: `color-mix(in oklch, ${COLOR.alarmHigh.css} 30%, transparent)`,
                  }}
                />
              )}
              <div
                className="rounded-xl flex items-center justify-center"
                style={{
                  padding: SPACE.xs,
                  background: monitoringBg,
                  color: monitoringColor,
                  border: `1px solid ${monitoringBorder}`,
                }}
              >
                <Heart
                  className={`w-3.5 h-3.5 ${session.isMonitoring ? 'animate-cardiac fill-current' : ''}`}
                />
              </div>
            </div>
            <div className="flex flex-col min-w-0">
              <span
                className="leading-none whitespace-nowrap"
                style={{
                  fontSize: TYPE.MICRO,
                  fontFamily: 'var(--font-heading)',
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  color: COLOR.textPrimary.css,
                }}
              >
                BIO-BEAT
              </span>
              <span
                className="uppercase leading-none mt-0.5 whitespace-nowrap"
                style={{
                  fontSize: TYPE.MICRO,
                  fontFamily: 'var(--font-mono)',
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  color: session.isMonitoring ? COLOR.signalTrace.css : COLOR.textDim.css,
                  animation: session.isMonitoring ? 'pulse 2s infinite' : undefined,
                }}
              >
                {session.isMonitoring ? 'MONITOREANDO' : 'EN ESPERA'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className="shrink-0 whitespace-nowrap rounded-full flex items-center gap-1"
              style={{
                padding: `${SPACE.xs}px ${SPACE.sm}px`,
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: sqiColor,
                background: sqiBg,
                border: `1px solid ${sqiBorder}`,
              }}
            >
              <div
                className="rounded-full shrink-0"
                style={{
                  width: 6,
                  height: 6,
                  background: sqiColor,
                  animation: sqiStatus === 'good' ? 'pulse 2s infinite' : undefined,
                }}
              />
              <span>SQI {sqiValue}% · {sqiText}</span>
            </div>

            <button
              type="button"
              onClick={() => {
                const nextMode = measurementMode === 'gym' ? 'finger' : 'gym';
                if (session.isMonitoring) {
                  session.handleReset();
                } else {
                  resetProcessor();
                }
                setMeasurementMode(nextMode);
                toast({
                  title: nextMode === 'gym' ? "MODO GYM ACTIVADO" : "MODO DEDO ACTIVADO",
                  description: nextMode === 'gym'
                    ? "Cámara frontal + algoritmo POS + filtro biomecánico activados."
                    : "Cámara trasera con flash para la mejor señal de pulso.",
                  duration: 2500,
                });
              }}
              aria-label="Cambiar Modo"
              title={measurementMode === 'gym' ? "Cambiar a Modo Dedo (trasera)" : "Cambiar a Modo GYM (Facial rPPG)"}
              className="rounded-full flex items-center gap-1 transition-all"
              style={{
                padding: `${SPACE.xs}px ${SPACE.sm}px`,
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: modeColor,
                background: modeBg,
                border: `1px solid ${modeBorder}`,
                boxShadow: isGym ? SHADOW.sm : undefined,
              }}
            >
              {measurementMode === 'gym' ? (
                <>
                  <Activity className="w-2.5 h-2.5" />
                  <span>GYM</span>
                </>
              ) : (
                <>
                  <Heart className="w-2.5 h-2.5" />
                  <span>DEDO</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowTelemedicine(true)}
              aria-label="Telemedicina"
              title="Telemedicina P2P WebRTC"
              className="flex items-center justify-center rounded-xl transition-all active:scale-95"
              style={{
                padding: SPACE.sm,
                minHeight: 44,
                minWidth: 44,
                background: `color-mix(in oklch, ${COLOR.surfaceRaised.css} 30%, transparent)`,
                color: `color-mix(in oklch, ${COLOR.signalTrace.css} 90%, transparent)`,
                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
              }}
            >
              <Activity className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setShowSettings(true)}
              aria-label="Ajustes"
              title="Ajustes y Calibración"
              className="flex items-center justify-center rounded-xl transition-all active:scale-95"
              style={{
                padding: SPACE.sm,
                minHeight: 44,
                minWidth: 44,
                background: `color-mix(in oklch, ${COLOR.surfaceRaised.css} 30%, transparent)`,
                color: COLOR.textSecondary.css,
                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
              }}
            >
              <Sliders className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {showTelemedicine && (
          <MedicalModal
            open={showTelemedicine}
            onClose={() => setShowTelemedicine(false)}
            title="Telemedicina P2P ·EXP"
          >
            <p
              style={{
                fontSize: TYPE.MICRO,
                fontFamily: 'var(--font-mono)',
                color: COLOR.textDim.css,
                lineHeight: 1.6,
                marginBottom: SPACE.md,
              }}
            >
              Conexión directa P2P entre dispositivos. Comparte tu descriptor de sesión (SDP) para una vista remota de bienestar (no clínica).
            </p>
            <WebrtcCallWidget vitals={router.vitalSigns} />
          </MedicalModal>
        )}

        <div className="relative z-10 h-full">
          <div className="flex-1 h-full">
            <PPGSignalMeter
              ref={ppgMeterRef}
              quality={lastSignal?.quality || 0}
              isFingerDetected={
                measurementMode === 'gym'
                  ? !!lastSignal?.faceDetected
                  : (!!lastSignal?.fingerDetected && lastSignal?.contactState !== 'NO_CONTACT')
              }
              measurementMode={measurementMode}
              faceDetected={lastSignal?.faceDetected}
              onStartMeasurement={handleToggleMonitoring}
              onReset={handleReset}
              isMonitoring={session.isMonitoring}
              arrhythmiaStatus={router.vitalSigns.arrhythmia.value?.status ?? ''}
              rawArrhythmiaData={router.lastArrhythmiaData.current}
              preserveResults={session.showResults}
              isPeak={router.beatMarker === 1}
              bpm={router.vitalSigns.heartRate.value ?? null}
              spo2={router.vitalSigns.spo2.value || 0}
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
                (lastSignal?.fingerDetected || lastSignal?.faceDetected ? 'UNSTABLE_CONTACT' : 'NO_CONTACT')
              }
              acquisitionStatus={acquisitionStatusLabel}
              getVideoElement={() => cameraRef.current?.getVideoElement() ?? canvasRef.current ?? null}
              visionHandLandmarks={vision.hand?.present ? vision.hand.landmarks : undefined}
              visionFaceBox={vision.face?.present ? vision.face.box : undefined}
              visionFaceKeypoints={vision.face?.present ? vision.face.keypoints : undefined}
              webgpuAvail={webgpuAvail}
              encryptionReady={encryptionReady}
              healthAvail={healthAvail}
              riskResult={riskResult}
              diagnostics={router.currentDiagnostics as unknown as import('@/components/PPGSignalMeter').PPGSignalMeterProps['diagnostics']}
            />
          </div>

          {session.showResults && session.measurementSummary && (() => {
            const { totalBeats, arrhythmiaBeats, normalPercent } = session.measurementSummary;
            const normalBeats = totalBeats - arrhythmiaBeats;
            const avgBpm = (router.vitalSigns.heartRate.value ?? 0) > 0 ? Math.round(router.vitalSigns.heartRate.value!) : '--';
            const statusColor = avgBpm === '--' ? COLOR.warning.css : normalPercent >= 95 ? COLOR.success.css : normalPercent >= 80 ? COLOR.warning.css : COLOR.alarmHigh.css;
            const statusText = avgBpm === '--' ? 'SIN PULSO VÁLIDO' : normalPercent >= 95 ? 'RITMO NORMAL' : normalPercent >= 80 ? 'LEVE IRREGULARIDAD' : 'IRREGULARIDAD DETECTADA';
            const statusIcon = avgBpm === '--' ? AlertTriangle : normalPercent >= 95 ? CheckCircle2 : normalPercent >= 80 ? AlertTriangle : XCircle;
            const StatusIcon = statusIcon;

            return (
              <MedicalModal
                open={session.showResults}
                onClose={() => {
                  session.setLocalMeasurementSummary(null);
                  session.setLocalShowResults(false);
                }}
                title={session.validationVerdict && !session.validationVerdict.accepted ? 'SESIÓN NO VÁLIDA' : 'MEDICIÓN COMPLETADA'}
              >
                <div
                  className="flex items-center gap-3 mb-4 p-3 rounded-xl"
                  style={{
                    background: `color-mix(in oklch, ${statusColor} 10%, transparent)`,
                    border: `1px solid color-mix(in oklch, ${statusColor} 20%, transparent)`,
                  }}
                >
                  <div
                    className="rounded-2xl flex items-center justify-center shrink-0"
                    style={{
                      padding: SPACE.sm,
                      background: `color-mix(in oklch, ${COLOR.bg.css} 40%, transparent)`,
                      border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                    }}
                  >
                    <StatusIcon className="w-5 h-5" style={{ color: statusColor }} />
                  </div>
                  <div>
                    <p
                      className="uppercase"
                      style={{
                        fontSize: TYPE.MICRO,
                        fontFamily: 'var(--font-mono)',
                        fontWeight: 600,
                        letterSpacing: '0.08em',
                        color: statusColor,
                      }}
                    >
                      {statusText}
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div
                      className="rounded-2xl p-3 text-center"
                      style={{
                        background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
                        border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                        boxShadow: SHADOW.sm,
                      }}
                    >
                      <Heart className="w-4 h-4 mx-auto mb-1 animate-cardiac" style={{ color: COLOR.alarmHigh.css }} fill="currentColor" />
                      <div
                        className="font-extrabold leading-none"
                        style={{ fontSize: '1.5rem', fontFamily: 'var(--font-mono)', color: COLOR.textPrimary.css }}
                      >
                        {avgBpm}
                      </div>
                      <div
                        className="uppercase mt-1"
                        style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, letterSpacing: '0.08em' }}
                      >
                        BPM PROMEDIO
                      </div>
                    </div>
                    <div
                      className="rounded-2xl p-3 text-center"
                      style={{
                        background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
                        border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                        boxShadow: SHADOW.sm,
                      }}
                    >
                      <Activity className="w-4 h-4 mx-auto mb-1" style={{ color: COLOR.alarmLow.css }} />
                      <div
                        className="font-extrabold leading-none"
                        style={{ fontSize: '1.5rem', fontFamily: 'var(--font-mono)', color: COLOR.textPrimary.css }}
                      >
                        {router.vitalSigns.spo2.value != null && router.vitalSigns.spo2.value > 0 ? Math.round(router.vitalSigns.spo2.value) : '--'}
                        <span style={{ fontSize: TYPE.BODY, color: `color-mix(in oklch, ${COLOR.alarmLow.css} 70%, transparent)` }} className="ml-0.5">%</span>
                      </div>
                      <div
                        className="uppercase mt-1"
                        style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, letterSpacing: '0.08em' }}
                      >
                        SpO₂ · experimental
                      </div>
                      <div className="mt-1.5 flex justify-center">
                        {router.vitalSigns.spo2.value != null && router.vitalSigns.spo2.value > 0 ? (
                          router.vitalSigns.spo2.calibration?.available ? (
                            <StatusPill status="valid" icon={<Check className="w-3 h-3" />}>CALIBRADO</StatusPill>
                          ) : (
                            <StatusPill status="warning" icon={<AlertTriangle className="w-3 h-3" />}>ESTIMADO</StatusPill>
                          )
                        ) : (
                          <StatusPill status="neutral">NO DISPONIBLE</StatusPill>
                        )}
                      </div>
                    </div>
                  </div>

                  {router.vitalSigns.bloodPressure.value && router.vitalSigns.bloodPressure.value.systolic > 0 && (
                    <div
                      className="rounded-2xl p-3.5 flex items-center gap-3"
                      style={{
                        background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
                        border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                        boxShadow: SHADOW.sm,
                      }}
                    >
                      <div
                        className="rounded-xl shrink-0"
                        style={{
                          padding: SPACE.sm,
                          background: `color-mix(in oklch, ${COLOR.alarmMedium.css} 10%, transparent)`,
                          border: `1px solid color-mix(in oklch, ${COLOR.alarmMedium.css} 20%, transparent)`,
                        }}
                      >
                        <Shield className="w-4 h-4" style={{ color: COLOR.alarmMedium.css }} />
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center justify-between mb-0.5">
                          <div
                            className="uppercase"
                            style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, letterSpacing: '0.08em' }}
                          >
                            PRESIÓN ARTERIAL · experimental
                          </div>
                          {router.vitalSigns.bloodPressure.calibration?.available ? (
                            <StatusPill status="valid" icon={<Check className="w-3 h-3" />}>CALIBRADO</StatusPill>
                          ) : (
                            <StatusPill status="warning" icon={<AlertTriangle className="w-3 h-3" />}>ESTIMADO</StatusPill>
                          )}
                        </div>
                        <div className="font-bold" style={{ fontSize: '1.125rem', fontFamily: 'var(--font-mono)', color: COLOR.textPrimary.css }}>
                          {Math.round(router.vitalSigns.bloodPressure.value.systolic)}/{Math.round(router.vitalSigns.bloodPressure.value.diastolic)}
                          <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-sans)', color: COLOR.textDim.css }} className="ml-1">mmHg</span>
                        </div>
                      </div>
                    </div>
                  )}

                  <div
                    className="rounded-2xl p-3.5 space-y-2"
                    style={{
                      background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
                      border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                      boxShadow: SHADOW.sm,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span
                        className="uppercase"
                        style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, letterSpacing: '0.08em', color: COLOR.textSecondary.css }}
                      >
                        ANÁLISIS DE RITMO
                      </span>
                      <div className="flex items-center gap-1" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>
                        <Clock className="w-3 h-3" />
                        <span>60s</span>
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between items-center mb-1">
                        <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.success.css }}>■ Latidos Normales</span>
                        <span style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textPrimary.css }}>{normalBeats}</span>
                      </div>
                      <div className="w-full h-2 rounded-full overflow-hidden p-0.5" style={{ background: `color-mix(in oklch, ${COLOR.bg.css} 40%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)` }}>
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${totalBeats > 0 ? (normalBeats / totalBeats) * 100 : 0}%`,
                            background: `linear-gradient(90deg, ${COLOR.success.css}, ${COLOR.alarmLow.css})`,
                            transitionDuration: '1000ms',
                            transitionTimingFunction: 'ease-out',
                          }}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between items-center mb-1">
                        <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.alarmHigh.css }}>■ Arrítmicos / Ectópicos</span>
                        <span style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textPrimary.css }}>{arrhythmiaBeats}</span>
                      </div>
                      <div className="w-full h-2 rounded-full overflow-hidden p-0.5" style={{ background: `color-mix(in oklch, ${COLOR.bg.css} 40%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)` }}>
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${totalBeats > 0 ? (arrhythmiaBeats / totalBeats) * 100 : 100}%`,
                            background: arrhythmiaBeats > 0 ? `linear-gradient(90deg, ${COLOR.alarmHigh.css}, ${COLOR.alarmMedium.css})` : `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`,
                            transitionDuration: '1000ms',
                            transitionTimingFunction: 'ease-out',
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {router.rrIntervals && router.rrIntervals.length >= 2 && (
                    <div className="flex justify-center my-1">
                      <PoincarePlot rrIntervals={router.rrIntervals} width={200} height={200} />
                    </div>
                  )}

                  <div
                    className="rounded-2xl p-3 flex items-center justify-center gap-4"
                    style={{
                      background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
                      border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                    }}
                  >
                    <div className="relative" style={{ width: 56, height: 56 }}>
                      <svg viewBox="0 0 36 36" className="w-full h-full" style={{ transform: 'rotate(-90deg)' }}>
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="3" />
                        <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          fill="none"
                          stroke={statusColor}
                          strokeWidth="3"
                          strokeDasharray={`${normalPercent}, 100`}
                          strokeLinecap="round" />
                      </svg>
                      <div className="absolute inset-0 flex items-center justify-center">
                        <span style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-mono)', fontWeight: 700, color: statusColor }}>
                          {normalPercent}%
                        </span>
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-heading)', fontWeight: 700, color: COLOR.textPrimary.css }}>Regularidad de Ritmo</div>
                      <div style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>{totalBeats} latidos registrados</div>
                      <div className="mt-0.5 font-bold" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: statusColor }}>
                        {statusText}
                      </div>
                    </div>
                  </div>

                  {session.validationVerdict && (
                    <div
                      className="rounded-2xl p-3 space-y-1.5"
                      style={{
                        background: validationBg,
                        border: `1px solid ${validationBorder}`,
                        boxShadow: SHADOW.sm,
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          {session.validationVerdict.accepted ? (
                            <CheckCircle2 className="w-3.5 h-3.5" style={{ color: COLOR.success.css }} />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5" style={{ color: COLOR.warning.css }} />
                          )}
                          <span
                            className="uppercase font-bold tracking-wider"
                            style={{
                              fontSize: TYPE.MICRO,
                              fontFamily: 'var(--font-mono)',
                              color: session.validationVerdict.accepted ? COLOR.success.css : COLOR.warning.css,
                            }}
                          >
                            {session.validationVerdict.accepted ? 'VENTANA VALIDADA' : 'CALIDAD DE SEÑAL SUBÓPTIMA'}
                          </span>
                        </div>
                        <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>
                          SQI {Math.round(session.validationVerdict.qualitySummary.sqiMedian)}% · {Math.round(session.validationVerdict.qualitySummary.fpsMedian)} FPS
                        </span>
                      </div>
                      {!session.validationVerdict.accepted && session.validationVerdict.rejectionReasons.length > 0 && (
                        <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: `color-mix(in oklch, ${COLOR.warning.css} 80%, transparent)`, lineHeight: 1.4 }}>
                          {session.validationVerdict.rejectionReasons[0]}
                        </p>
                      )}
                      {!session.validationVerdict.accepted && avgBpm === '--' && (
                        <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: `color-mix(in oklch, ${COLOR.warning.css} 80%, transparent)`, lineHeight: 1.4 }}>
                          Sin pulso válido: no genera fila de historial (BPM en --).
                        </p>
                      )}
                      <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, lineHeight: 1.4 }}>
                        SpO₂/PA son estimaciones experimentales de bienestar, no mediciones clínicas.
                      </p>
                    </div>
                  )}

                  <button
                    onClick={async () => {
                      try {
                        const { data: { user } } = await supabase.auth.getUser();
                        if (!user) {
                          toast({
                            title: "Inicia sesión para el análisis IA",
                            description: "El análisis en la nube requiere cuenta (el historial local sigue disponible sin entrar).",
                            duration: 5000,
                          });
                          return;
                        }
                      } catch {
                        toast({
                          title: "Sin conexión de cuenta",
                          description: "No se pudo verificar la sesión. Intenta de nuevo.",
                          variant: "destructive",
                          duration: 4000,
                        });
                        return;
                      }
                      analyzeVitals({ vitalSigns: router.vitalSigns, quality: lastSignal?.quality || 0 });
                      setShowAIAnalysis(true);
                    }}
                    disabled={isAnalyzing}
                    className="w-full mt-1 flex items-center justify-center gap-2 rounded-2xl font-bold uppercase transition-all active:scale-[0.98] disabled:opacity-50"
                    style={{
                      padding: `${SPACE.md}px`,
                      fontSize: TYPE.BODY,
                      fontFamily: 'var(--font-mono)',
                      letterSpacing: '0.08em',
                      color: COLOR.textPrimary.css,
                      background: `linear-gradient(90deg, color-mix(in oklch, ${COLOR.alarmLow.css} 30%, transparent), color-mix(in oklch, ${COLOR.info.css} 30%, transparent))`,
                      border: `1px solid color-mix(in oklch, ${COLOR.alarmLow.css} 30%, transparent)`,
                      boxShadow: SHADOW.lg,
                    }}
                  >
                    {isAnalyzing ? (
                      <><Loader2 className="w-4 h-4 animate-spin" /> Analizando...</>
                    ) : (
                      <><Brain className="w-4 h-4" style={{ color: `color-mix(in oklch, ${COLOR.alarmLow.css} 70%, transparent)` }} /> Análisis AI de Salud</>
                    )}
                  </button>
                </div>
              </MedicalModal>
            );
          })()}

          {showAIAnalysis && (
            <MedicalModal
              open={showAIAnalysis}
              onClose={() => { setShowAIAnalysis(false); clearAnalysis(); }}
              title="Análisis AI de Salud"
            >
              {isAnalyzing ? (
                <div className="flex flex-col items-center justify-center py-12 gap-3">
                  <Loader2 className="w-8 h-8 animate-spin" style={{ color: COLOR.alarmLow.css }} />
                  <p style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-sans)', color: COLOR.textDim.css }}>Analizando tus signos vitales...</p>
                </div>
              ) : analysis ? (
                <div
                  style={{
                    fontSize: TYPE.BODY,
                    fontFamily: 'var(--font-sans)',
                    color: COLOR.textSecondary.css,
                    lineHeight: 1.6,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {analysis}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-12 gap-3">
                  <p style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-sans)', color: COLOR.textDim.css }}>No se pudo generar el análisis.</p>
                </div>
              )}
            </MedicalModal>
          )}

          {showSettings && (
            <MedicalModal
              open={showSettings}
              onClose={() => setShowSettings(false)}
              title="Ajustes del Sistema"
            >
              <div className="space-y-4">
                <div
                  className="flex gap-1 p-1 rounded-2xl"
                  style={{
                    background: `color-mix(in oklch, ${COLOR.bg.css} 40%, transparent)`,
                    border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)`,
                  }}
                >
                  {(['profile', 'calibration', 'history', 'account'] as const).map((tab) => (
                    <button
                      key={tab}
                      onClick={() => setActiveTab(tab)}
                      className="flex-1 py-2.5 px-2 text-center rounded-xl transition-all min-h-[44px] font-bold uppercase"
                      style={{
                        fontSize: TYPE.MICRO,
                        fontFamily: 'var(--font-mono)',
                        color: activeTab === tab ? COLOR.signalTrace.css : COLOR.textDim.css,
                        background: activeTab === tab ? `color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)` : 'transparent',
                        border: `1px solid ${activeTab === tab ? `color-mix(in oklch, ${COLOR.signalTrace.css} 30%, transparent)` : 'transparent'}`,
                        boxShadow: activeTab === tab ? SHADOW.sm : undefined,
                      }}
                    >
                      {tab === 'profile' ? 'PERFIL' : tab === 'calibration' ? 'CALIBRACIÓN' : tab === 'history' ? 'HISTORIAL' : 'SYNC'}
                    </button>
                  ))}
                </div>

                {activeTab === 'profile' && (
                  <div className="space-y-4">
                    <div className="space-y-3">
                      <div className="flex items-center gap-1.5 uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, letterSpacing: '0.08em', color: COLOR.textDim.css }}>
                        <User className="w-3.5 h-3.5" style={{ color: COLOR.signalTrace.css }} />
                        <span>Perfil Fisiológico (PA Neuronal)</span>
                      </div>

                      <div className="rounded-xl p-3.5 space-y-3.5" style={{ background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)` }}>
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Edad (años)</label>
                            <input
                              type="number"
                              value={age}
                              onChange={(e) => setAge(e.target.value)}
                              className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                              style={{
                                fontSize: TYPE.BODY,
                                fontFamily: 'var(--font-sans)',
                                color: COLOR.textPrimary.css,
                                background: COLOR.bg.css,
                                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                              }}
                              placeholder="35"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Sexo Biológico</label>
                            <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg" style={{ background: COLOR.bg.css, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)` }}>
                              <button
                                type="button"
                                aria-pressed={gender === 'male'}
                                aria-label="Sexo masculino"
                                onClick={() => setGender('male')}
                                className="py-2.5 rounded font-bold min-h-[44px]"
                                style={{
                                  fontSize: TYPE.MICRO,
                                  fontFamily: 'var(--font-mono)',
                                  color: gender === 'male' ? COLOR.signalTrace.css : COLOR.textDim.css,
                                  background: gender === 'male' ? `color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)` : 'transparent',
                                  border: `1px solid ${gender === 'male' ? `color-mix(in oklch, ${COLOR.signalTrace.css} 30%, transparent)` : 'transparent'}`,
                                }}
                              >
                                MASC
                              </button>
                              <button
                                type="button"
                                aria-pressed={gender === 'female'}
                                aria-label="Sexo femenino"
                                onClick={() => setGender('female')}
                                className="py-2.5 rounded font-bold min-h-[44px]"
                                style={{
                                  fontSize: TYPE.MICRO,
                                  fontFamily: 'var(--font-mono)',
                                  color: gender === 'female' ? COLOR.signalTrace.css : COLOR.textDim.css,
                                  background: gender === 'female' ? `color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)` : 'transparent',
                                  border: `1px solid ${gender === 'female' ? `color-mix(in oklch, ${COLOR.signalTrace.css} 30%, transparent)` : 'transparent'}`,
                                }}
                              >
                                FEM
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Altura (cm)</label>
                            <input
                              type="number"
                              value={height}
                              onChange={(e) => setHeight(e.target.value)}
                              className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                              style={{
                                fontSize: TYPE.BODY,
                                fontFamily: 'var(--font-sans)',
                                color: COLOR.textPrimary.css,
                                background: COLOR.bg.css,
                                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                              }}
                              placeholder="172"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Peso (kg)</label>
                            <input
                              type="number"
                              value={weight}
                              onChange={(e) => setWeight(e.target.value)}
                              className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                              style={{
                                fontSize: TYPE.BODY,
                                fontFamily: 'var(--font-sans)',
                                color: COLOR.textPrimary.css,
                                background: COLOR.bg.css,
                                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                              }}
                              placeholder="70"
                            />
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleSaveProfile}
                          className="w-full py-2 rounded-lg font-bold flex items-center justify-center gap-1.5 transition-colors"
                          style={{
                            fontSize: TYPE.MICRO,
                            fontFamily: 'var(--font-mono)',
                            color: COLOR.textPrimary.css,
                            background: COLOR.success.css,
                            border: `1px solid color-mix(in oklch, ${COLOR.success.css} 60%, transparent)`,
                          }}
                        >
                          <Check className="w-3.5 h-3.5" /> GUARDAR PERFIL
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'calibration' && (
                  <div className="space-y-4">
                    <div className="space-y-3">
                      <div className="flex items-center gap-1.5 uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, letterSpacing: '0.08em', color: COLOR.textDim.css }}>
                        <Activity className="w-3.5 h-3.5" style={{ color: COLOR.signalTrace.css }} />
                        <span>Calibración con tu tensiómetro/oxímetro externo ·EXP</span>
                      </div>

                      <div className="rounded-xl p-3.5 space-y-3.5" style={{ background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)` }}>
                        {lastValidResults ? (
                          <>
                            <div className="rounded-lg p-2.5 space-y-1" style={{ background: `color-mix(in oklch, ${COLOR.bg.css} 60%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)` }}>
                              <span className="block uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 600, color: COLOR.textDim.css }}>
                                Última medición registrada: <span style={{ color: `color-mix(in oklch, ${COLOR.warning.css} 80%, transparent)` }}>·EXP</span>
                              </span>
                              <div className="flex justify-between font-bold" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textPrimary.css }}>
                                <span>PA: {lastValidResults.bloodPressure.value ? `${Math.round(lastValidResults.bloodPressure.value.systolic)}/${Math.round(lastValidResults.bloodPressure.value.diastolic)} mmHg` : 'No detectada'}</span>
                                <span>SpO₂: {lastValidResults.spo2.value ? `${Math.round(lastValidResults.spo2.value)}%` : 'No detectado'}</span>
                              </div>
                              <span className="block" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>
                                Estimaciones experimentales de bienestar, no referencia clínica.
                              </span>
                            </div>

                            <div className="space-y-2.5">
                              <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1">
                                  <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Ref. Sistólica (mmHg)</label>
                                  <input
                                    type="number"
                                    value={refSys}
                                    onChange={(e) => setRefSys(e.target.value)}
                                    className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                                    style={{
                                      fontSize: TYPE.BODY,
                                      fontFamily: 'var(--font-sans)',
                                      color: COLOR.textPrimary.css,
                                      background: COLOR.bg.css,
                                      border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                                    }}
                                    placeholder="120"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Ref. Diastólica (mmHg)</label>
                                  <input
                                    type="number"
                                    value={refDia}
                                    onChange={(e) => setRefDia(e.target.value)}
                                    className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                                    style={{
                                      fontSize: TYPE.BODY,
                                      fontFamily: 'var(--font-sans)',
                                      color: COLOR.textPrimary.css,
                                      background: COLOR.bg.css,
                                      border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                                    }}
                                    placeholder="80"
                                  />
                                </div>
                              </div>

                              <div className="space-y-1">
                                <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Ref. SpO₂ (%)</label>
                                <input
                                  type="number"
                                  value={refSpo2}
                                  onChange={(e) => setRefSpo2(e.target.value)}
                                  className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                                  style={{
                                    fontSize: TYPE.BODY,
                                    fontFamily: 'var(--font-sans)',
                                    color: COLOR.textPrimary.css,
                                    background: COLOR.bg.css,
                                    border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                                  }}
                                  placeholder="98"
                                />
                              </div>

                              <button
                                type="button"
                                onClick={handleCalibrateReference}
                                className="w-full py-2 rounded-lg font-bold flex items-center justify-center gap-1.5 transition-colors"
                                style={{
                                  fontSize: TYPE.MICRO,
                                  fontFamily: 'var(--font-mono)',
                                  color: COLOR.textPrimary.css,
                                  background: COLOR.success.css,
                                  border: `1px solid color-mix(in oklch, ${COLOR.success.css} 60%, transparent)`,
                                }}
                              >
                                <Activity className="w-3.5 h-3.5" /> GUARDAR REFERENCIA ·EXP
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className="text-center py-4 space-y-2">
                            <AlertTriangle className="w-6 h-6 mx-auto" style={{ color: COLOR.warning.css }} />
                            <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-sans)', fontWeight: 600, color: COLOR.textDim.css, lineHeight: 1.6 }}>
                              Realiza al menos una medición completa para poder calibrar los sensores ópticos con tus valores de referencia.
                            </p>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-3">
                      <div className="flex items-center gap-1.5 uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, letterSpacing: '0.08em', color: COLOR.textDim.css }}>
                        <Shield className="w-3.5 h-3.5" style={{ color: COLOR.signalTrace.css }} />
                        <span>Calibraciones Activas ·EXP</span>
                      </div>

                      <div className="rounded-xl p-3.5 space-y-2" style={{ background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)` }}>
                        {[
                          { label: 'Presión Arterial (BP)', key: 'BP' as const },
                          { label: 'Oxígeno en Sangre (SpO2)', key: 'SPO2' as const },
                        ].map((item) => (
                          <div key={item.key} className="flex justify-between items-center py-1" style={{ borderBottom: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)` }}>
                            <span style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-sans)', fontWeight: 600, color: COLOR.textDim.css }}>{item.label}</span>
                            {CalibrationManager.getInstance().getCalibrationInfo(item.key).available ? (
                              <span className="uppercase font-bold" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.success.css }}>Activo (Vigente)</span>
                            ) : (
                              <span className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>Sin calibrar</span>
                            )}
                          </div>
                        ))}
                        <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, lineHeight: 1.4 }}>
                          Vigente = referencia guardada, no sello clínico. Las estimaciones siguen siendo experimentales.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'history' && (
                  <div className="space-y-4">
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleExportCSV}
                        className="flex-1 py-2 rounded-xl font-bold flex items-center justify-center gap-2 transition-all"
                        style={{
                          fontSize: TYPE.BODY,
                          fontFamily: 'var(--font-mono)',
                          color: COLOR.textPrimary.css,
                          background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`,
                          border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                        }}
                      >
                        <Activity className="w-4 h-4" style={{ color: COLOR.alarmLow.css }} /> EXPORTAR CSV
                      </button>
                      <button
                        type="button"
                        onClick={handleClearHistory}
                        className="px-4 py-2 rounded-xl font-bold transition-all"
                        style={{
                          fontSize: TYPE.BODY,
                          fontFamily: 'var(--font-mono)',
                          color: COLOR.danger.css,
                          background: `color-mix(in oklch, ${COLOR.danger.css} 10%, transparent)`,
                          border: `1px solid color-mix(in oklch, ${COLOR.danger.css} 20%, transparent)`,
                        }}
                      >
                        {confirmClear ? "CONFIRMAR" : "LIMPIAR"}
                      </button>
                    </div>

                    <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
                      {history.length > 0 ? (
                        history.map((m: HistoricalMeasurement) => {
                          const dateStr = new Date(m.measured_at).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit'
                          });
                          return (
                            <div key={m.id} className="rounded-xl p-3 space-y-2 relative" style={{ background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)` }}>
                              <div className="flex justify-between items-center">
                                <span className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css }}>{dateStr}</span>
                                {m.isCloud ? (
                                  <StatusPill status="info">NUBE ·EXP</StatusPill>
                                ) : (
                                  <StatusPill status="neutral">LOCAL ·EXP</StatusPill>
                                )}
                              </div>
                              <div className="grid grid-cols-3 gap-2 text-center">
                                {[
                                  { label: 'PULSO ·MED', value: m.heart_rate, unit: 'bpm' },
                                  { label: 'SpO₂ ·EXP', value: m.spo2, unit: '%' },
                                  { label: 'PRESIÓN ·EXP', value: m.systolic && m.diastolic ? `${m.systolic}/${m.diastolic}` : '--', unit: '' },
                                ].map((item) => (
                                  <div key={item.label} className="rounded-lg py-1" style={{ background: `color-mix(in oklch, ${COLOR.bg.css} 40%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 10%, transparent)` }}>
                                    <span className="block font-bold" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>{item.label}</span>
                                    <span className="font-bold" style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-mono)', color: COLOR.textPrimary.css }}>
                                      {item.value || '--'}{item.unit && <span style={{ fontSize: TYPE.MICRO, color: COLOR.textDim.css }}>{item.unit}</span>}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })
                      ) : (
                        <div className="text-center py-10 space-y-2 rounded-xl" style={{ border: `1px dashed color-mix(in oklch, ${COLOR.border.css} 20%, transparent)` }}>
                          <Activity className="w-8 h-8 mx-auto animate-pulse" style={{ color: COLOR.textDim.css }} />
                          <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-sans)', fontWeight: 600, color: COLOR.textDim.css }}>Aún no hay mediciones guardadas en este dispositivo.</p>
                        </div>
                      )}
                      {history.length > 0 && (
                        <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css, lineHeight: 1.4, paddingLeft: SPACE.xs }}>
                          ·MED = pulso medido · ·EXP = estimación experimental de bienestar, no medición clínica (igual en nube y local). «--» = no disponible.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {activeTab === 'account' && (
                  <div className="space-y-4">
                    {currentUser ? (
                      <div className="rounded-xl p-4 space-y-4 text-center" style={{ background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)` }}>
                        <div className="rounded-full flex items-center justify-center mx-auto" style={{ width: 48, height: 48, background: `color-mix(in oklch, ${COLOR.signalTrace.css} 10%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)` }}>
                          <Check className="w-6 h-6" style={{ color: COLOR.signalTrace.css }} />
                        </div>
                        <div className="space-y-1">
                          <h4 className="font-bold" style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-mono)', color: COLOR.textPrimary.css }}>SESIÓN INICIADA</h4>
                          <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.textDim.css }}>{currentUser.email}</p>
                        </div>
                        <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-sans)', color: COLOR.textDim.css, lineHeight: 1.6 }}>
                          Tus signos vitales se guardarán automáticamente en la nube y se sincronizarán en todos tus dispositivos. La nube guarda los mismos datos experimentales de bienestar (no es validación clínica).
                        </p>
                        <button
                          type="button"
                          onClick={handleSignOut}
                          className="w-full py-2 rounded-xl font-bold transition-all"
                          style={{
                            fontSize: TYPE.BODY,
                            fontFamily: 'var(--font-mono)',
                            color: COLOR.danger.css,
                            background: `color-mix(in oklch, ${COLOR.danger.css} 10%, transparent)`,
                            border: `1px solid color-mix(in oklch, ${COLOR.danger.css} 20%, transparent)`,
                          }}
                        >
                          CERRAR SESIÓN
                        </button>
                      </div>
                    ) : (
                      <form onSubmit={handleAuth} className="rounded-xl p-4 space-y-4" style={{ background: `color-mix(in oklch, ${COLOR.surface.css} 60%, transparent)`, border: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)` }}>
                        <div className="text-center space-y-1 pb-2">
                          <h4 className="font-bold uppercase" style={{ fontSize: TYPE.BODY, fontFamily: 'var(--font-mono)', color: COLOR.textPrimary.css }}>Sincronización en la Nube</h4>
                          <p style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-sans)', color: COLOR.textDim.css, lineHeight: 1.6 }}>
                            Crea una cuenta para guardar tu historial en internet de forma permanente y segura.
                          </p>
                        </div>

                        <div className="space-y-2.5">
                          <div className="space-y-1">
                            <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Correo Electrónico</label>
                            <input
                              type="email"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                              style={{
                                fontSize: TYPE.BODY,
                                fontFamily: 'var(--font-sans)',
                                color: COLOR.textPrimary.css,
                                background: COLOR.bg.css,
                                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                              }}
                              placeholder="tu@correo.com"
                              required
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="uppercase" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', fontWeight: 700, color: COLOR.textDim.css, letterSpacing: '0.06em' }}>Contraseña</label>
                            <input
                              type="password"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              className="w-full rounded-lg px-2.5 py-1.5 font-semibold focus:outline-none transition-colors"
                              style={{
                                fontSize: TYPE.BODY,
                                fontFamily: 'var(--font-sans)',
                                color: COLOR.textPrimary.css,
                                background: COLOR.bg.css,
                                border: `1px solid color-mix(in oklch, ${COLOR.border.css} 20%, transparent)`,
                              }}
                              placeholder="••••••••"
                              required
                            />
                          </div>
                        </div>

                        <div className="pt-2 space-y-3">
                          <button
                            type="submit"
                            disabled={authLoading}
                            className="w-full py-2.5 rounded-xl font-bold tracking-wider transition-all disabled:opacity-50"
                            style={{
                              fontSize: TYPE.BODY,
                              fontFamily: 'var(--font-mono)',
                              color: COLOR.textPrimary.css,
                              background: `linear-gradient(90deg, ${COLOR.success.css}, ${COLOR.alarmLow.css})`,
                              border: `1px solid color-mix(in oklch, ${COLOR.success.css} 30%, transparent)`,
                            }}
                          >
                            {authLoading ? "Procesando..." : (authMode === 'signin' ? "INICIAR SESIÓN" : "CREAR CUENTA")}
                          </button>

                          <div className="text-center">
                            <button
                              type="button"
                              onClick={() => setAuthMode(prev => prev === 'signin' ? 'signup' : 'signin')}
                              className="font-bold"
                              style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-mono)', color: COLOR.signalTrace.css }}
                            >
                              {authMode === 'signin' ? "¿No tienes cuenta? Regístrate aquí" : "¿Ya tienes cuenta? Inicia sesión"}
                            </button>
                          </div>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            </MedicalModal>
          )}

          {!disclaimerAccepted && (
            <MedicalModal
              open={!disclaimerAccepted}
              onClose={handleAcceptDisclaimer}
              title="DESCARGO DE RESPONSABILIDAD MÉDICA"
            >
              <div
                className="space-y-3.5 overflow-y-auto pr-1"
                style={{
                  fontSize: TYPE.MICRO,
                  fontFamily: 'var(--font-sans)',
                  color: COLOR.textDim.css,
                  lineHeight: 1.6,
                  borderTop: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)`,
                  borderBottom: `1px solid color-mix(in oklch, ${COLOR.border.css} 15%, transparent)`,
                  padding: `${SPACE.md}px 0`,
                }}
              >
                <p>
                  Esta aplicación utiliza fotopletismografía (PPG) a través de la cámara y el flash de su smartphone para medir el pulso y producir estimaciones experimentales de la variabilidad de la frecuencia cardíaca, la saturación de oxígeno (SpO₂) y la presión arterial.
                </p>
                <p style={{ fontWeight: 600, color: COLOR.textPrimary.css }}>
                  Esta aplicación NO es un dispositivo médico y NO ha sido certificada por la FDA, EMA ni ninguna entidad reguladora de salud. Solo el pulso es una medición directa; SpO₂ y PA son estimaciones experimentales de bienestar.
                </p>
                <p>
                  Los resultados mostrados son estimaciones experimentales con fines informativos y de bienestar personal. No deben utilizarse para autodiagnóstico, prevención o tratamiento de ninguna condición médica.
                </p>
                <p>
                  Si usted tiene antecedentes de hipertensión, arritmia u otras afecciones cardiovasculares, debe utilizar dispositivos de medición validados y consultar con su médico antes de tomar cualquier decisión sobre su salud.
                </p>
                <p>
                  Al hacer clic en "Aceptar y Continuar", usted confirma que comprende y acepta que el uso de esta app es bajo su propio riesgo y discreción.
                </p>
              </div>

              <button
                onClick={handleAcceptDisclaimer}
                className="w-full py-3 rounded-xl font-bold tracking-wider transition-all hover:scale-[1.02] active:scale-[0.98]"
                style={{
                  fontSize: TYPE.BODY,
                  fontFamily: 'var(--font-mono)',
                  color: COLOR.textPrimary.css,
                  background: `linear-gradient(90deg, ${COLOR.success.css}, ${COLOR.alarmLow.css})`,
                  border: `1px solid color-mix(in oklch, ${COLOR.success.css} 30%, transparent)`,
                }}
              >
                ACEPTAR Y CONTINUAR
              </button>
              <p className="text-center" style={{ fontSize: TYPE.MICRO, fontFamily: 'var(--font-sans)', color: COLOR.textDim.css, lineHeight: 1.6 }}>
                Al continuar acepta los{" "}
                <a href="/terms.html" target="_blank" rel="noopener noreferrer" style={{ color: COLOR.signalTrace.css, textDecoration: 'underline' }}>
                  Términos de Uso
                </a>{" "}
                y la{" "}
                <a href="/privacy.html" target="_blank" rel="noopener noreferrer" style={{ color: COLOR.signalTrace.css, textDecoration: 'underline' }}>
                  Política de Privacidad
                </a>
                . Producto de bienestar: no es dispositivo médico.
              </p>
            </MedicalModal>
          )}
        </div>
      </div>
    </div>
  );
};

export default Index;
