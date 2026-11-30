import React, { useEffect, useRef, useCallback, useState, useLayoutEffect, useImperativeHandle } from 'react';
import { CircularBuffer } from '../utils/CircularBuffer';
import { isNative } from '@/lib/device/platform';
import { calculateHRV, isPhysiologicalRR } from '../utils/physio';
import {
  TARGET_FPS,
  BUFFER_SIZE,
  TREND_WINDOW_MS,
  TREND_MAX_POINTS,
  PpgLayout,
  PpgRenderProps,
  PpgRenderState,
  drawBackground,
  drawHeader,
  drawMetricsBar,
  drawPressureGauge,
  drawSignal,
  drawTrendStrip,
  drawFooter,
} from '@/lib/ui/ppgCanvasRenderer';
import {
  buildPreviewWellScene,
  drawGrid3DBackdrop,
  drawGrid3DLines,
  drawPreviewWell3D,
  previewBeatEnvelope,
  previewAdaptiveExpansion,
} from '@/lib/ui/ppg3dProjection';
import type { FingerPlacementEvidence } from '@/lib/finger/fingerPlacementEvidence';
import { FingerSilhouetteTracker } from '@/lib/ui/fingerSilhouetteTracker';
import { drawPpgGeometryDiagnostics } from '@/lib/ui/ppgGeometryDiagnostics';
import { realSignalStrength } from '@/lib/ui/waveHonesty';
import { PulseIndicator } from './PulseIndicator';
import { ActionButtons } from './ActionButtons';
import { MonitorControls } from './MonitorControls';
import { useMonitorViewport } from '@/hooks/useMonitorViewport';
import { PREVIEW_ACQUISITION_COPY } from '@/lib/ui/fingerPlacementOverlay';
import {
  previewAcquisitionPhaseAt,
  type PreviewAcquisition,
  type PreviewAcquisitionPhase,
} from '@/lib/measurement/signalStabilization';
import { computeMonitorLayout, splitMorphologyPlot } from '@/lib/ui/monitorLayout';
import { drawPulseMorphology } from '@/lib/ui/pulseMorphologyRenderer';
import { drawEstimatedEcg } from '@/lib/ui/estimatedEcgRenderer';
import type { EcgEstimate } from '@/types/signal';
import { Info } from 'lucide-react';
import { EcgModelInfo } from './EcgModelInfo';

// Opt-in, lectura pasiva: nunca cambia las muestras PPG ni el monitor normal.
const PPG_GEOMETRY_DEBUG = typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('ppgGeometry') === '1';

export interface PPGSignalMeterProps {
  value: number;
  cameraIssue?: string;
  quality: number;
  isFingerDetected: boolean;
  onStartMeasurement: () => void;
  onReset: () => void;
  isMonitoring?: boolean;
  arrhythmiaStatus?: string;
  rawArrhythmiaData?: {
    timestamp: number;
    rmssd: number;
    rrVariation: number;
  } | null;
  preserveResults?: boolean;
  isPeak?: boolean;
  bpm?: number | null;
  spo2?: number;
  respirationRate?: number;
  respirationStatus?: string;
  rrIntervals?: number[];
  elapsedTime?: number;
  perfusionIndex?: number;
  pressure?: { systolic: number; diastolic: number; confidence?: string; featureQuality?: number };
  bpStatus?: string | undefined;
  arrhythmiaCount?: number;
  contactState?: string;
  acquisitionStatus?: string;
  getPreviewVideo?: () => HTMLVideoElement | null;
  /** Contrato único del renderer (evita duplicar el tipo de diagnósticos). */
  diagnostics?: PpgRenderProps['diagnostics'];
}

export interface PPGSignalMeterHandle {
  pushSignal: (value: number, timestamp: number, sourceValue?: number) => void;
  /** Informar hueco óptico, sin añadir ninguna muestra al buffer de onda. */
  markSignalGap: (resetPreview?: boolean) => void;
  pushEcgEstimate: (estimate: EcgEstimate) => void;
  observeCameraFrame: (frame: ImageData, video: HTMLVideoElement, timestampMs: number) => void;
  clearBuffer: () => void;
  updatePreviewSignal: (acquisition: PreviewAcquisition, hasContact: boolean,
    beatAtMs?: number, evidence?: FingerPlacementEvidence) => void;
}

function readSafeArea() {
  const style = window.getComputedStyle(document.body);
  return {
    top: parseFloat(style.paddingTop) || 0,
    right: parseFloat(style.paddingRight) || 0,
    bottom: parseFloat(style.paddingBottom) || 0,
    left: parseFloat(style.paddingLeft) || 0,
  };
}

const PPGSignalMeter = React.forwardRef<PPGSignalMeterHandle, PPGSignalMeterProps>(({
  value,
  cameraIssue,
  quality,
  isFingerDetected,
  onStartMeasurement,
  onReset,
  isMonitoring = false,
  arrhythmiaStatus,
  rawArrhythmiaData,
  preserveResults = false,
  isPeak = false,
  bpm = null,
  spo2 = 0,
  respirationRate = 0,
  respirationStatus,
  rrIntervals = [],
  elapsedTime = 0,
  perfusionIndex = 0,
  pressure,
  bpStatus,
  arrhythmiaCount = 0,
  contactState,
  acquisitionStatus, getPreviewVideo,
  diagnostics,
}, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const animationRef = useRef<number | null>(null);
  const isRunningRef = useRef(false);
  const dataBufferRef = useRef<CircularBuffer | null>(null);
  const waveGapPendingRef = useRef(false);
  const ecgBufferRef = useRef<CircularBuffer | null>(null);
  const ecgEstimateRef = useRef<EcgEstimate>();
  const ecgInspectionRef = useRef<{ buffer: CircularBuffer; estimate?: EcgEstimate }>();
  const previewSourceRef = useRef<MediaProvider | null>(null);
  const silhouetteTrackerRef = useRef<FingerSilhouetteTracker | null>(null);
  const silhouetteSourceRef = useRef<MediaProvider | null>(null);
  const previewAnimRef = useRef({ expansion: 0.16, morph: 0, init: false });
  const previewAnimAtRef = useRef<number | null>(null);
  const previewSignalRef = useRef({
    acquisition: { phase: 'ACQUIRING', validUntilMs: 0 } as PreviewAcquisition,
    beatAt: -Infinity,
    strength: 0,
    quality: 0,
    anchor: undefined as FingerPlacementEvidence['centroid'] | undefined,
    evidence: undefined as FingerPlacementEvidence | undefined,
  });
  const [previewPhase, setPreviewPhase] = useState<PreviewAcquisitionPhase>('ACQUIRING');
  const publishedPhaseRef = useRef<PreviewAcquisitionPhase>('ACQUIRING');
  const publishPreviewPhase = useCallback((phase: PreviewAcquisitionPhase) => {
    if (publishedPhaseRef.current === phase) return;
    publishedPhaseRef.current = phase;
    setPreviewPhase(phase);
  }, []);
  const clearPreviewSignal = useCallback(() => {
    const preview = previewSignalRef.current;
    preview.acquisition = { phase: 'ACQUIRING', validUntilMs: 0 };
    preview.beatAt = -Infinity;
    preview.strength = 0;
    preview.quality = 0;
    preview.anchor = undefined;
    preview.evidence = undefined;
    publishPreviewPhase('ACQUIRING');
  }, [publishPreviewPhase]);

  useEffect(() => {
    if (!isMonitoring || previewPhase !== 'MEASURING') return;
    let timer: number;
    function expireReading() {
      const acquisition = previewSignalRef.current.acquisition;
      const now = performance.now();
      const phase = previewAcquisitionPhaseAt(acquisition, now);
      if (acquisition.phase === 'MEASURING' && phase === 'RECOVERING') {
        waveGapPendingRef.current = true;
      }
      publishPreviewPhase(phase);
      if (phase === 'MEASURING') timer = window.setTimeout(expireReading, acquisition.validUntilMs - now);
    }
    expireReading();
    return () => window.clearTimeout(timer);
  }, [isMonitoring, previewPhase, publishPreviewPhase]);

  const propsRef = useRef({
    value, quality, isFingerDetected, isMonitoring, arrhythmiaStatus,
    arrhythmiaCount, preserveResults, isPeak, bpm, spo2, respirationRate, respirationStatus, rrIntervals,
    rawArrhythmiaData, elapsedTime, perfusionIndex, pressure, bpStatus,
    contactState, acquisitionStatus, diagnostics, getPreviewVideo,
  });

  const sweepPulseRef = useRef(0);
  const lastPeakTimeRef = useRef(0);
  const lastPeakProcessedRef = useRef(0);
  const arrActiveUntilRef = useRef(0);
  /** Latch: la onda se revela solo cuando la adquisición llega a READY (señal estable). */
  const traceRevealedRef = useRef(false);
  const [showPulse, setShowPulse] = useState(false);
  const [hasSamples, setHasSamples] = useState(false);
  const hasSamplesRef = useRef(false);
  const waveVisibilityRef = useRef({ strength: 0, traceRevealed: false });

  const lastArrhythmiaCountRef = useRef(0);
  const beatHistoryRef = useRef<{ isArrhythmia: boolean; time: number; rr: number }[]>([]);

  const amplitudeStatsRef = useRef({ min: -50, max: 50, range: 100 });

  const ibiDisplayRef = useRef<number>(0);
  const hrvDisplayRef = useRef<{ sdnn: number; rmssd: number; pnn50: number; cv: number }>({ sdnn: 0, rmssd: 0, pnn50: 0, cv: 0 });
  const bpmStatsRef = useRef<{ min: number; max: number; sum: number; n: number }>({ min: 0, max: 0, sum: 0, n: 0 });
  const bpmTrendRef = useRef<{ t: number; bpm: number; isArr: boolean }[]>([]);
  const lastBpmSampleRef = useRef<number>(0);
  const pendingTrendArrRef = useRef(false);
  const smoothedBpmRef = useRef<number>(0);
  const displayBpmRef = useRef(0);
  const displaySpo2Ref = useRef(0);
  const displaySysRef = useRef(0);
  const displayDiaRef = useRef(0);
  const waveGainRef = useRef(4.2);
  // Una única traslación de reloj conserva los intervalos de captura originales.
  const clockOffsetRef = useRef<number | null>(null);

  useImperativeHandle(ref, () => ({
    pushSignal: (val: number, timestampMs: number, sourceValue?: number) => {
      if (!dataBufferRef.current) return;
      if (!hasSamplesRef.current) { hasSamplesRef.current = true; setHasSamples(true); }
      const scaledValue = val * waveGainRef.current;
      const now = Date.now();
      const perfNow = typeof performance !== 'undefined' ? performance.now() : 0;
      clockOffsetRef.current ??= now - perfNow;
      // El procesador entrega reloj monotónico de captura; lo convertimos al
      // dominio de pared usado por el renderer sin volver a fechar al recibirlo.
      const sampleTime = Number.isFinite(timestampMs)
        ? (timestampMs > 100_000_000_000 || perfNow === 0
          ? timestampMs
          : timestampMs + clockOffsetRef.current)
        : now;
      const isArrhythmia = now < arrActiveUntilRef.current;
      const breakBefore = waveGapPendingRef.current && dataBufferRef.current.getPointsCount() > 0;
      waveGapPendingRef.current = false;
      dataBufferRef.current.push({
        time: sampleTime,
        value: scaledValue,
        sourceValue,
        isArrhythmia,
        ...(breakBefore ? { breakBefore: true } : {}),
      });
    },
    markSignalGap: (resetPreview) => {
      if (resetPreview) clearPreviewSignal();
      // Solo memoriza el corte: nunca crea una muestra ficticia.
      if (dataBufferRef.current?.getPointsCount()) waveGapPendingRef.current = true;
    },
    pushEcgEstimate: (estimate: EcgEstimate) => {
      ecgEstimateRef.current = estimate;
      if (estimate.status !== 'AVAILABLE') {
        ecgBufferRef.current?.clear();
        return;
      }
      const offset = clockOffsetRef.current ?? Date.now() - performance.now();
      for (const sample of estimate.samples) {
        if (!Number.isFinite(sample.value) || !Number.isFinite(sample.timestamp)) continue;
        ecgBufferRef.current?.push({
          time: sample.timestamp > 100_000_000_000 ? sample.timestamp : sample.timestamp + offset,
          value: sample.value,
          isArrhythmia: false,
        });
      }
    },
    observeCameraFrame: (frame, video, timestampMs) => {
      if (!video.srcObject || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      silhouetteTrackerRef.current ??= new FingerSilhouetteTracker();
      const tracker = silhouetteTrackerRef.current;
      if (silhouetteSourceRef.current !== video.srcObject) {
        tracker.reset();
        silhouetteSourceRef.current = video.srcObject;
      }
      const stable = previewAcquisitionPhaseAt(previewSignalRef.current.acquisition, timestampMs) === 'MEASURING' &&
        propsRef.current.quality >= 70;
      tracker.update(frame, timestampMs, stable, video.videoWidth / video.videoHeight);
    },
    updatePreviewSignal: (acquisition, hasContact, beatAtMs, evidence) => {
      if (!hasContact) {
        clearPreviewSignal();
        return;
      }
      const preview = previewSignalRef.current;
      preview.acquisition = acquisition;
      preview.evidence = evidence;
      if (acquisition.phase === 'MEASURING') {
        if (evidence) preview.anchor = evidence.centroid;
        if (beatAtMs !== undefined) preview.beatAt = beatAtMs;
      }
      publishPreviewPhase(acquisition.phase);
    },
    clearBuffer: () => {
      dataBufferRef.current?.clear();
      waveGapPendingRef.current = false;
      ecgBufferRef.current?.clear();
      ecgEstimateRef.current = undefined;
      clockOffsetRef.current = null;
      silhouetteTrackerRef.current?.reset();
      clearPreviewSignal();
      hasSamplesRef.current = false; setHasSamples(false);
    }
  }));

  const layoutRef = useRef<PpgLayout>({
    width: 0, height: 0,
    header: { x: 0, y: 0, w: 0, h: 0 },
    metrics: { x: 0, y: 0, w: 0, h: 0 },
    plot: { x: 0, y: 0, w: 0, h: 0, centerY: 0 },
    trend: { x: 0, y: 0, w: 0, h: 0 },
    footer: { x: 0, y: 0, w: 0, h: 0 },
  });

  useEffect(() => {
    propsRef.current = {
      value, quality, isFingerDetected, isMonitoring, arrhythmiaStatus,
      arrhythmiaCount, preserveResults, isPeak, bpm, spo2, respirationRate, respirationStatus, rrIntervals,
      rawArrhythmiaData, elapsedTime, perfusionIndex, pressure, bpStatus,
      contactState, acquisitionStatus, diagnostics, getPreviewVideo,
    };

    if (rrIntervals && rrIntervals.length >= 2) {
      const last = rrIntervals[rrIntervals.length - 1];
      if (isPhysiologicalRR(last)) {
        ibiDisplayRef.current = Math.round(last);
      }
      const hrv = calculateHRV(rrIntervals);
      hrvDisplayRef.current = {
        sdnn: Math.round(hrv.sdnn),
        rmssd: Math.round(hrv.rmssd),
        pnn50: Math.round(hrv.pnn50 * 100),
        cv: Number(hrv.cv.toFixed(3)),
      };
    }

    const nowMs = Date.now();

    if (bpm != null && bpm > 0) {
      displayBpmRef.current = bpm;
      smoothedBpmRef.current = bpm;
    }

    const pi = perfusionIndex ?? 0;
    const q = quality ?? 0;
    const weakTarget =
      4.2 *
      (pi < 0.0025 ? 2.1 : pi < 0.005 ? 1.65 : pi < 0.01 ? 1.35 : 1.08) *
      (q < 20 ? 1.4 : q < 40 ? 1.2 : 1);
    waveGainRef.current = waveGainRef.current * 0.40 + weakTarget * 0.60;

    if (bpm != null && bpm > 30 && bpm < 220 && nowMs - lastBpmSampleRef.current > 500) {
      lastBpmSampleRef.current = nowMs;
      const s = bpmStatsRef.current;
      const valToRecord = Math.round(smoothedBpmRef.current);

      if (s.n === 0) { s.min = valToRecord; s.max = valToRecord; }
      else {
        if (valToRecord < s.min) s.min = valToRecord;
        if (valToRecord > s.max) s.max = valToRecord;
      }
      s.sum += valToRecord; s.n += 1;

      bpmTrendRef.current.push({ t: nowMs, bpm: valToRecord, isArr: pendingTrendArrRef.current });
      pendingTrendArrRef.current = false;

      const cutoff = nowMs - TREND_WINDOW_MS;
      while (bpmTrendRef.current.length > 0 && bpmTrendRef.current[0].t < cutoff) {
        bpmTrendRef.current.shift();
      }
      if (bpmTrendRef.current.length > TREND_MAX_POINTS) {
        bpmTrendRef.current = bpmTrendRef.current.slice(-TREND_MAX_POINTS);
      }
    }
    if (!isFingerDetected && !preserveResults) {
      bpmStatsRef.current = { min: 0, max: 0, sum: 0, n: 0 };
      bpmTrendRef.current = [];
      pendingTrendArrRef.current = false;
      smoothedBpmRef.current = 0;
    }

    if (!isFingerDetected && !preserveResults) {
      displayBpmRef.current = 0;
      displaySpo2Ref.current = 0;
      displaySysRef.current = 0;
      displayDiaRef.current = 0;
    }
  }, [
    value, quality, isFingerDetected, arrhythmiaStatus, preserveResults,
    isPeak, bpm, spo2, respirationRate, respirationStatus, rrIntervals, rawArrhythmiaData, elapsedTime,
    perfusionIndex, pressure, bpStatus, arrhythmiaCount, isMonitoring,
    contactState, acquisitionStatus, diagnostics, getPreviewVideo,
  ]);

  useEffect(() => {
    if (isPeak && isFingerDetected) {
      const now = Date.now();
      if (now - lastPeakTimeRef.current > 250) {
        lastPeakTimeRef.current = now;
        setShowPulse(true);
        const t = window.setTimeout(() => setShowPulse(false), 120);
        return () => window.clearTimeout(t);
      }
    }
  }, [isPeak, isFingerDetected]);

  useEffect(() => {
    if (!dataBufferRef.current) {
      dataBufferRef.current = new CircularBuffer(BUFFER_SIZE);
      ecgBufferRef.current = new CircularBuffer(BUFFER_SIZE);
    }
  }, []);

  const [layoutUi, setLayoutUi] = useState(layoutRef.current);
  const [hybrid, setHybrid] = useState(false);
  const [analysisMode, setAnalysisMode] = useState<'ecg' | 'derivatives'>('derivatives');
  const analysisModeRef = useRef<'ecg' | 'derivatives'>('derivatives');
  const [showModelInfo, setShowModelInfo] = useState(false);
  const toggleAnalysisMode = useCallback(() => {
    analysisModeRef.current = analysisModeRef.current === 'ecg' ? 'derivatives' : 'ecg';
    setAnalysisMode(analysisModeRef.current);
  }, []);
  const hybridRef = useRef(false);
  const toggleHybrid = useCallback(() => {
    hybridRef.current = !hybridRef.current;
    setHybrid(hybridRef.current);
  }, []);
  const viewport = useMonitorViewport(dataBufferRef, amplitudeStatsRef, layoutRef, waveVisibilityRef);
  const viewportRef = viewport.view;
  useLayoutEffect(() => {
    if (!viewport.inspecting) { ecgInspectionRef.current = undefined; return; }
    const points = ecgBufferRef.current?.getPoints() ?? [];
    const copy = new CircularBuffer(Math.max(1, points.length));
    for (const point of points) copy.push({ ...point });
    ecgInspectionRef.current = { buffer: copy, estimate: ecgEstimateRef.current };
  }, [viewport.inspecting]);
  const reducedMotionRef = useRef(false);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => { reducedMotionRef.current = media.matches; };
    update(); media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const recomputeLayout = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const cssW = Math.max(1, rect.width);
    const cssH = Math.max(1, rect.height);
    const nativeDpr = window.devicePixelRatio || 1;
    const dpr = Math.min(nativeDpr, Math.sqrt(8_300_000 / (cssW * cssH)));
    const pixelWidth = Math.max(1, Math.round(cssW * dpr));
    const pixelHeight = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx?.setTransform(pixelWidth / cssW, 0, 0, pixelHeight / cssH, 0, 0);

    layoutRef.current = computeMonitorLayout(cssW, cssH, readSafeArea());
    setLayoutUi(layoutRef.current);
  }, []);

  useLayoutEffect(() => {
    recomputeLayout();
    const ro = new ResizeObserver(() => recomputeLayout());
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('orientationchange', recomputeLayout);

    // MDN: `devicePixelRatio` cambia al arrastrar la ventana a otro monitor,
    // sin resize ni orientationchange. matchMedia por dppx lo detecta y se
    // re-suscribe con el nuevo valor (la query deja de coincidir al cambiar).
    let dprQuery: MediaQueryList | null = null;
    function onDprChange() {
      recomputeLayout();
      watchDpr();
    }
    function watchDpr() {
      dprQuery?.removeEventListener('change', onDprChange);
      const dpr = window.devicePixelRatio || 1;
      dprQuery = window.matchMedia(`(resolution: ${dpr}dppx)`);
      dprQuery.addEventListener('change', onDprChange);
    }
    watchDpr();

    return () => {
      ro.disconnect();
      window.removeEventListener('orientationchange', recomputeLayout);
      dprQuery?.removeEventListener('change', onDprChange);
    };
  }, [recomputeLayout]);

  useEffect(() => {
    if (isRunningRef.current) return;
    isRunningRef.current = true;

    // La cámara conserva su reloj. Si dibujar ocupa demasiado del frame,
    // sólo la presentación salta una actualización para dejar CPU a la captura.
    const mobile = isNative() || window.matchMedia('(pointer: coarse)').matches;
    const frameTime = 1000 / TARGET_FPS;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    let lastRenderTime = -Infinity;
    let drawCost = 0;
    let drawCount = 0;
    let frameBudget = 0;
    const initialClockOffset = Date.now() - performance.now();

    const render = (rafTimestamp: number) => {
      if (!isRunningRef.current) return;
      const buffer = dataBufferRef.current;
      const elapsed = rafTimestamp - lastRenderTime;
      const active = propsRef.current.isMonitoring;
      const minInterval = active
        ? frameTime * (mobile && frameBudget > 9 ? 2 : 1)
        : frameTime * 2;
      if (!ctx || !buffer || elapsed < minInterval - 1) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      const drawStarted = performance.now();
      lastRenderTime = rafTimestamp;
      const now = rafTimestamp + (clockOffsetRef.current ?? initialClockOffset);

      const p = propsRef.current;
      const fingerOn = p.isFingerDetected;
      const preserve = p.preserveResults;
      const targetBpm = !fingerOn && !preserve ? 0 : Math.max(0, p.bpm ?? 0);
      const targetSpo2 = fingerOn || preserve ? p.spo2 ?? 0 : 0;
      const targetSys = fingerOn || preserve ? p.pressure?.systolic ?? 0 : 0;
      const targetDia = fingerOn || preserve ? p.pressure?.diastolic ?? 0 : 0;
      // Already filtered by the router: render directly, regardless of canvas FPS.
      displayBpmRef.current = Math.round(targetBpm);
      displaySpo2Ref.current = Math.round(targetSpo2);
      displaySysRef.current = Math.round(targetSys);
      displayDiaRef.current = Math.round(targetDia);

      // La onda se muestra SIEMPRE, con altura honesta (signalStrength). El latch
      // solo controla el indicador fino de progreso (barra), que desaparece al
      // estabilizar (READY). No se oculta ni se limpia el trazo → onda continua.
      const diagRec = p.diagnostics as
        | { acquisitionStage?: string; sqm?: { periodicity?: number } }
        | undefined;
      const acqStage = diagRec?.acquisitionStage;
      if (!fingerOn && !preserve) {
        traceRevealedRef.current = false;
      } else if (!traceRevealedRef.current && acqStage === 'READY') {
        traceRevealedRef.current = true;
      }
      // Fuerza pulsátil real → comprime la altura de la onda (inerte → plana).
      const periodicityNow =
        typeof diagRec?.sqm?.periodicity === 'number' ? diagRec.sqm.periodicity : 0;
      const signalStrengthNow = fingerOn
        ? realSignalStrength(p.perfusionIndex ?? 0, periodicityNow)
        : 0;

      // La inspección conserva el último encuadre válido aunque se retire el dedo.
      if (fingerOn) {
        waveVisibilityRef.current = { strength: signalStrengthNow, traceRevealed: traceRevealedRef.current };
      }

      const renderState: PpgRenderState = {
        layout: layoutRef.current,
        props: {
          value: p.value, quality: p.quality, isFingerDetected: p.isFingerDetected,
          isMonitoring: p.isMonitoring, isPeak: p.isPeak ?? false, preserveResults: p.preserveResults,
          bpm: p.bpm, spo2: p.spo2 ?? 0, respirationRate: fingerOn || preserve ? p.respirationRate : 0, respirationStatus: p.respirationStatus, rrIntervals: p.rrIntervals ?? [],
          elapsedTime: p.elapsedTime ?? 0, perfusionIndex: p.perfusionIndex ?? 0,
          pressure: p.pressure, bpStatus: p.bpStatus,
          arrhythmiaStatus: p.arrhythmiaStatus, arrhythmiaCount: p.arrhythmiaCount ?? 0,
          contactState: p.contactState, acquisitionStatus: p.acquisitionStatus,
          diagnostics: p.diagnostics,
        },
        now,
        windowMs: viewportRef.current.windowMs,
        inspection: viewportRef.current.inspection,
        reducedMotion: reducedMotionRef.current,
        showAnnotations: viewportRef.current.annotations,
        displayBpm: displayBpmRef.current,
        displaySpo2: displaySpo2Ref.current,
        displaySys: displaySysRef.current,
        displayDia: displayDiaRef.current,
        hrv: hrvDisplayRef.current,
        bpmStats: bpmStatsRef.current,
        bpmTrend: bpmTrendRef.current,
        beatHistory: beatHistoryRef.current,
        amplitudeStats: amplitudeStatsRef.current,
        waveGain: waveGainRef.current,
        sweepPulse: sweepPulseRef.current,
        ibiDisplay: ibiDisplayRef.current,
        buffer: dataBufferRef.current,
        lastArrhythmiaCount: lastArrhythmiaCountRef.current,
        pendingTrendArr: pendingTrendArrRef.current,
        lastPeakProcessedTime: lastPeakProcessedRef.current,
        arrActiveUntil: arrActiveUntilRef.current,
        traceRevealed: traceRevealedRef.current,
        signalStrength: signalStrengthNow,
      };

      drawBackground(ctx, layoutRef.current.width, layoutRef.current.height);
      drawHeader(ctx, renderState);
      const fullLayout = renderState.layout;
      const channels = splitMorphologyPlot(fullLayout, hybridRef.current);
      renderState.layout = { ...fullLayout, plot: channels.main };
      drawGrid3DBackdrop(ctx, renderState);
      drawGrid3DLines(ctx, renderState);
      const video = p.getPreviewVideo?.() ?? null;
      const source = video?.srcObject ?? null;
      const hasVideo = !!source && !!video && video.readyState >= 2 &&
        video.videoWidth > 0 && video.videoHeight > 0;
      const ev = p.diagnostics?.placementEvidence;
      const hasContact = p.isMonitoring && hasVideo && p.contactState !== 'NO_CONTACT' &&
        ((ev?.seal ?? 0) > 0.05 || p.isFingerDetected);

      if (source !== previewSourceRef.current) {
        previewSourceRef.current = source;
        clearPreviewSignal();
      }
      const preview = previewSignalRef.current;
      const acquisitionPhase = hasContact
        ? previewAcquisitionPhaseAt(preview.acquisition, rafTimestamp)
        : 'ACQUIRING';
      const ready = acquisitionPhase === 'MEASURING';
      if (ready) {
        preview.strength = signalStrengthNow;
        preview.quality = p.quality ?? 0;
      }
      const recovering = acquisitionPhase === 'RECOVERING';
      if (recovering) renderState.signalStrength = preview.strength;
      const silhouette = p.isMonitoring && hasVideo && source === silhouetteSourceRef.current
        ? silhouetteTrackerRef.current?.current ?? null
        : null;
      const targetExpansion = previewAdaptiveExpansion(
        hasContact, silhouette, renderState.signalStrength,
        recovering ? preview.quality : p.quality ?? 0, ready || recovering,
      );
      const targetMorph = hasContact && silhouette &&
        (silhouette.exact || silhouette.retained) ? 1 : 0;
      const beatPulse = acquisitionPhase !== 'ACQUIRING' ? previewBeatEnvelope(rafTimestamp, preview.beatAt) : 0;

      const anim = previewAnimRef.current;
      const dt = previewAnimAtRef.current === null
        ? 16
        : Math.min(64, Math.max(1, rafTimestamp - previewAnimAtRef.current));
      previewAnimAtRef.current = rafTimestamp;

      if (reducedMotionRef.current) {
        anim.expansion = targetExpansion;
        anim.morph = targetMorph;
      } else {
        if (!anim.init) {
            anim.expansion = targetExpansion;
          anim.morph = targetMorph;
          anim.init = true;
        }
        anim.expansion += (targetExpansion - anim.expansion) * (1 - Math.exp(-dt / 150));
        anim.morph += (targetMorph - anim.morph) * (1 - Math.exp(-dt / 220));
      }

      // Escena ÚNICA: la misma evidencia → vista → geometría alimentan el pozo y
      // su texto. Se construye ANTES de la onda para que `sweepPulse` no cambie
      // a mitad del frame (antes el zócalo recalculaba la escena ya decayído).
      const wellAnim = {
        acquisitionPhase,
        placementEvidence: preview.evidence,
        recoveryAnchor: preview.anchor,
        recoveryQuality: preview.quality,
        expansion: anim.expansion,
        morph: anim.morph,
        silhouette,
        beatPulse,
      };
      const wellScene = buildPreviewWellScene(renderState, video, wellAnim);
      drawSignal(ctx, renderState);
      drawPreviewWell3D(ctx, renderState, video, p.contactState, wellAnim, wellScene);
      if (PPG_GEOMETRY_DEBUG && wellScene.hasVideo) {
        drawPpgGeometryDiagnostics(ctx, renderState, wellScene, video);
      }
      drawMetricsBar(ctx, renderState);
      drawPressureGauge(ctx, renderState);

      if (channels.morphology.h > 0) {
        renderState.layout = { ...fullLayout, plot: channels.morphology };
        if (analysisModeRef.current === 'ecg') {
          const frozen = renderState.inspection ? ecgInspectionRef.current : undefined;
          drawEstimatedEcg(ctx, renderState,
            renderState.inspection ? frozen?.buffer ?? null : ecgBufferRef.current,
            renderState.inspection ? frozen?.estimate : ecgEstimateRef.current,
          );
        } else {
          drawPulseMorphology(ctx, renderState);
        }
      }

      renderState.layout = fullLayout;
      if (layoutRef.current.trend.h > 0) drawTrendStrip(ctx, renderState);
      if (layoutRef.current.footer.h > 0) drawFooter(ctx, renderState);

      sweepPulseRef.current = renderState.sweepPulse;
      lastPeakProcessedRef.current = renderState.lastPeakProcessedTime;
      arrActiveUntilRef.current = renderState.arrActiveUntil;
      lastArrhythmiaCountRef.current = renderState.lastArrhythmiaCount;
      pendingTrendArrRef.current = renderState.pendingTrendArr;
      beatHistoryRef.current = renderState.beatHistory;
      amplitudeStatsRef.current = renderState.amplitudeStats;

      drawCost += performance.now() - drawStarted;
      drawCount++;
      if (drawCount === 20) {
        frameBudget = frameBudget * .35 + drawCost / drawCount * .65;
        drawCost = 0;
        drawCount = 0;
      }
      animationRef.current = requestAnimationFrame(render);
    };

    animationRef.current = requestAnimationFrame(render);

    return () => {
      isRunningRef.current = false;
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
    };
  }, [viewportRef, clearPreviewSignal]);

  const returnLive = viewport.returnLive;
  const handleReset = useCallback(() => {
    returnLive();
    dataBufferRef.current?.clear();
    waveGapPendingRef.current = false;
    ecgBufferRef.current?.clear();
    ecgEstimateRef.current = undefined;
    ecgInspectionRef.current = undefined;
    clockOffsetRef.current = null;
    silhouetteTrackerRef.current?.reset();
    clearPreviewSignal();
    hasSamplesRef.current = false; setHasSamples(false);
    amplitudeStatsRef.current = { min: -50, max: 50, range: 100 };
    beatHistoryRef.current = [];
    lastArrhythmiaCountRef.current = 0;
    lastPeakProcessedRef.current = 0;
    arrActiveUntilRef.current = 0;
    ibiDisplayRef.current = 0;
    hrvDisplayRef.current = { sdnn: 0, rmssd: 0, pnn50: 0, cv: 0 };
    bpmStatsRef.current = { min: 0, max: 0, sum: 0, n: 0 };
    bpmTrendRef.current = [];
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, canvas!.width, canvas!.height);
    }
    onReset();
  }, [onReset, returnLive, clearPreviewSignal]);

  const guidance = isMonitoring ? diagnostics?.placementEvidence?.guidance : undefined;
  const stage = isMonitoring ? diagnostics?.acquisitionStage : undefined;
  const [hadSignal, setHadSignal] = useState(false);
  useEffect(() => {
    if (!isMonitoring) setHadSignal(false);
    else if (previewPhase === 'MEASURING') setHadSignal(true);
  }, [isMonitoring, previewPhase]);
  const restoreContact = isMonitoring && hadSignal && contactState === 'NO_CONTACT';
  const ready = isMonitoring && previewPhase === 'MEASURING';
  const recovering = isMonitoring && previewPhase === 'RECOVERING';
  const previewCopy = ready ? PREVIEW_ACQUISITION_COPY.MEASURING
    : recovering ? PREVIEW_ACQUISITION_COPY.RECOVERING : undefined;
  const needsAdjustment = !previewCopy && guidance && ['RELEASE', 'REPOSITION', 'FIX_SATURATION', 'FIX_LIGHT', 'PRESS_MORE', 'CENTER', 'WARM', 'FIX_FPS'].includes(guidance.action);
  const sessionLabel = !isMonitoring
    ? preserveResults ? 'Sesión finalizada' : 'Listo para medir'
    : cameraIssue ?? previewCopy?.instruction ?? (restoreContact ? 'Volvé a apoyar el dedo'
      : needsAdjustment ? 'Ajustá el contacto'
      : stage === 'STABILIZING' ? 'Estabilizando la señal' : 'Colocá el dedo');
  const sessionHint = !isMonitoring
    ? preserveResults ? 'Podés inspeccionar la onda' : 'Iniciá para activar cámara y flash'
    : cameraIssue ? 'Revisá la cámara. Reiniciá y volvé a iniciar la medición'
    : ready && diagnostics?.continuity?.valid && diagnostics.continuity.transferActive
      ? 'La app sostiene la señal con otra zona observada del dedo'
    : previewCopy?.detail ?? (restoreContact ? 'Apoyalo suavemente para retomar la señal'
      : guidance?.headline ?? 'Apoyá la punta o la yema sobre la lente junto al flash');
  const feedback = layoutUi.feedback;
  const { morphology } = splitMorphologyPlot(layoutUi, hybrid);
  const progress = diagnostics?.acquisitionProgress;
  const showProgress = isMonitoring && stage === 'STABILIZING' && typeof progress === 'number' && Number.isFinite(progress);
  const acquisitionPercent = Math.round(Math.max(0, Math.min(1, progress ?? 0)) * 100);

  return (
    <div ref={containerRef} className="monitor-shell fixed inset-0 overflow-hidden">
      <canvas
        ref={canvasRef}
        className="monitor-canvas absolute inset-0 w-full h-full"
        role="img" tabIndex={0} aria-label="Monitor de señal óptica PPG en 3D" aria-describedby="monitor-gestures"
        {...viewport.canvasHandlers}
      />
      <dl className="sr-only" aria-label="Valores del monitor">
        <dt>Pulso</dt><dd>{isFingerDetected || preserveResults ? bpm || 'Sin lectura' : 'Sin lectura'} BPM</dd>
        <dt>Saturación estimada</dt><dd>{isFingerDetected || preserveResults ? spo2 || 'Sin lectura' : 'Sin lectura'} %</dd>
        <dt>Presión estimada</dt><dd>{(isFingerDetected || preserveResults) && pressure?.systolic && pressure?.diastolic ? `${pressure.systolic}/${pressure.diastolic} mmHg` : 'Sin lectura'} · {bpStatus}</dd>
        <dt>Respiración estimada</dt><dd>{(isFingerDetected || preserveResults) && respirationRate > 0 ? `${Math.round(respirationRate)} rpm` : 'Sin lectura'} · {respirationStatus}</dd>
      </dl>
      <MonitorControls viewport={viewport} layout={layoutUi} isMonitoring={isMonitoring} hasSamples={hasSamples} hybrid={hybrid} onToggleHybrid={toggleHybrid} analysisMode={analysisMode} onToggleAnalysisMode={toggleAnalysisMode} />
      {hybrid && analysisMode === 'ecg' && morphology.h > 0 && <button type="button" className="monitor-model-info" aria-label="Ver evaluación del modelo PPG a ECG" title="Resultados reales de evaluación del modelo" onClick={() => setShowModelInfo(true)} style={{ top: morphology.y, left: layoutUi.plot.x + layoutUi.plot.w - 36 }}><Info size={16}/></button>}
      {showModelInfo && <EcgModelInfo onClose={() => setShowModelInfo(false)}/>}
      <div
        className={feedback ? 'monitor-feedback' : 'sr-only'}
        data-tone={cameraIssue || needsAdjustment || restoreContact ? 'attention' : ready ? 'active' : 'neutral'}
        style={feedback ? { left: feedback.x, top: feedback.y, width: feedback.w, height: feedback.h } : undefined}
      >
        <div className="monitor-feedback-copy" role="status" aria-atomic="true">
          <strong>{sessionLabel}</strong>
          <span>{sessionHint}</span>
        </div>
        {showProgress && <progress aria-label="Estabilización de la señal" max={100} value={acquisitionPercent} />}
        {!showProgress && isMonitoring && isFingerDetected && stage === 'READY' &&
          <span className="monitor-quality">Calidad {Math.round(quality)}%</span>}
        {!showProgress && ready && <span className="monitor-feedback-beat"><PulseIndicator showPulse={showPulse} /></span>}
      </div>
      <ActionButtons
        isMonitoring={isMonitoring}
        onStartMeasurement={onStartMeasurement}
        onReset={handleReset}
      />
    </div>
  );
});

export default PPGSignalMeter;
