import React, { useEffect, useRef, useCallback, useState, useLayoutEffect, useImperativeHandle } from 'react';
import { CircularBuffer } from '../utils/CircularBuffer';
import { isNative } from '@/lib/device/platform';
import { calculateHRV, isPhysiologicalRR } from '../utils/physio';
import { getMonotonicNow } from '../utils/time';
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
  drawPulseZoneGauge,
  drawPressureGauge,
  drawSignal,
  drawAcquisitionOverlay,
  drawTrendStrip,
  drawFooter,
} from '@/lib/ui/ppgCanvasRenderer';
import {
  buildPreviewWellScene,
  drawGrid3DBackdrop,
  drawGrid3DLines,
  drawPreviewWell3D,
  drawPreviewWellText,
} from '@/lib/ui/ppg3dProjection';
import { usePpg3dSettings } from '@/store/ppg3dSettings';
import { FingerSilhouetteTracker, getFingerPreviewCanvas, getFingerPreviewCaptureTime } from '@/lib/ui/fingerSilhouetteTracker';
import type { WellPlacementStatus } from '@/lib/ui/fingerPlacementOverlay';
import { PulseFeedbackTracker, createPulseFeedbackFrame } from '@/lib/ui/previewFeedback';
import { realSignalStrength } from '@/lib/ui/waveHonesty';
import { PulseIndicator } from './PulseIndicator';
import { ActionButtons } from './ActionButtons';
import { MonitorControls } from './MonitorControls';
import { useMonitorViewport } from '@/hooks/useMonitorViewport';
import { PressureCoach } from './PressureCoach';
import { computeMonitorLayout, splitMorphologyPlot } from '@/lib/ui/monitorLayout';
import { drawPulseMorphology } from '@/lib/ui/pulseMorphologyRenderer';
import { drawEstimatedEcg } from '@/lib/ui/estimatedEcgRenderer';
import { drawBeatEnsemble } from '@/lib/ui/beatEnsemble';
import { drawLiveRhythm } from '@/lib/ui/liveRhythmRenderer';
import { ANALYSIS_MODES, type AnalysisMode } from '@/lib/ui/monitorViewport';
import type { EcgEstimate } from '@/types/signal';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { FingerPlacementEvidence } from '@/lib/finger/fingerPlacementEvidence';
import { Camera, Info } from 'lucide-react';
import { EcgModelInfo } from './EcgModelInfo';
import type { CopilotSnapshot } from '@/lib/measurement/measurementCopilot';
import { MEASUREMENT_COPILOT } from '@/config/signalProcessing';

export interface PPGSignalMeterProps {
  value: number;
  quality: number;
  isFingerDetected: boolean;
  onStartMeasurement: () => void;
  onOpenStabilization: () => void;
  onReset: () => void;
  isMonitoring?: boolean;
  isLabCapture?: boolean;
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
  /** Inferencia observada; nunca interviene en el dibujo o los estimadores. */
  copilot?: CopilotSnapshot | null;
  copilotFresh?: boolean;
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

export interface LivePreviewPlacement {
  placementEvidence?: FingerPlacementEvidence;
  opticalSignalVerified?: boolean;
  placementCorrection?: { u: number; v: number };
  acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY';
  acquisitionProgress?: number;
  previewOptics?: NonNullable<PpgRenderProps['diagnostics']>['previewOptics'];
  contactState?: string;
  isFingerDetected?: boolean;
  /** Reloj monotónico de la evidencia que alimenta la guía. */
  updatedAtMs?: number;
}

export interface PPGSignalMeterHandle {
  pushSignal: (value: number, timestamp: number, sourceValue?: number) => void;
  markSignalGap: () => void;
  pushEcgEstimate: (estimate: EcgEstimate) => void;
  clearBuffer: () => void;
  /** `peakMs`: instante de muestra del pico, en el mismo reloj que `nowMs`. */
  updatePreviewSignal: (ready: boolean, isBeat: boolean, nowMs: number, peakMs?: number | null) => void;
  updatePreviewPlacement: (placement: LivePreviewPlacement) => void;
  /** Frame PNG del preview (dataURL) para el BioMind Director; null sin cámara. */
  capturePreviewFrame: () => string | null;
  /** Estado de la guía de colocación vigente (para evidencia del director). */
  getPreviewStatus: () => WellPlacementStatus | undefined;
}

function getSafeAreaBottom(): number {
  if (typeof document === 'undefined') return 0;
  const div = document.createElement('div');
  div.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
  div.style.position = 'absolute';
  div.style.visibility = 'hidden';
  document.body.appendChild(div);
  const offset = parseInt(window.getComputedStyle(div).paddingBottom, 10) || 0;
  document.body.removeChild(div);
  return offset;
}

const PPGSignalMeter = React.forwardRef<PPGSignalMeterHandle, PPGSignalMeterProps>(({
  value,
  quality,
  isFingerDetected,
  onStartMeasurement,
  onOpenStabilization,
  onReset,
  isMonitoring = false,
  isLabCapture = false,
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
  copilot = null, copilotFresh = false,
  perfusionIndex = 0,
  pressure,
  bpStatus,
  arrhythmiaCount = 0,
  contactState,
  acquisitionStatus, getPreviewVideo,
  diagnostics,
}, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mainCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const backgroundCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backgroundSizeRef = useRef({ width: 0, height: 0, cssWidth: 0, cssHeight: 0 });
  const displayWindowMsRef = useRef(4000);

  const animationRef = useRef<number | null>(null);
  const isRunningRef = useRef(false);
  const dataBufferRef = useRef<CircularBuffer | null>(null);
  const waveGapPendingRef = useRef(false);
  const ecgBufferRef = useRef<CircularBuffer | null>(null);
  const ecgEstimateRef = useRef<EcgEstimate>();
  const ecgInspectionRef = useRef<{ buffer: CircularBuffer; estimate?: EcgEstimate }>();
  const previewSourceRef = useRef<MediaProvider | null>(null);
  const silhouetteTrackerRef = useRef<FingerSilhouetteTracker | null>(null);
  const previewAnimRef = useRef({ alpha: 0, expansion: 0.14, morph: 0, init: false });
  const railStartRef = useRef<number | null>(null);
  const previewAnimAtRef = useRef<number | null>(null);
  const previewSignalRef = useRef({ readyAt: -Infinity, beatAt: -Infinity });
  const pulseFeedbackRef = useRef<PulseFeedbackTracker | null>(null);
  const pulseFrameRef = useRef(createPulseFeedbackFrame());
  const previewPlacementRef = useRef<LivePreviewPlacement | null>(null);
  const previewStatusRef = useRef<WellPlacementStatus>();
  const previewStatusEmitAtRef = useRef(0);
  const [previewStatus, setPreviewStatus] = useState<WellPlacementStatus>();
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const propsRef = useRef({
    value, quality, isFingerDetected, isMonitoring, arrhythmiaStatus,
    arrhythmiaCount, preserveResults, isPeak, bpm, spo2, respirationRate, respirationStatus, rrIntervals,
    rawArrhythmiaData, elapsedTime, perfusionIndex, pressure, bpStatus,
    contactState, acquisitionStatus, diagnostics, getPreviewVideo,
  });

  const sweepPulseRef = useRef(0);
  // Contador de frames elegibles para dormir el raster: la escena vacía es
  // pixel-estática, pero las EMA visuales (alpha/morph/ripple) necesitan ~1.5 s
  // para asentarse antes de congelar el último frame idéntico.
  const idleSettleRef = useRef(0);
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
  const gradientCacheRef = useRef(new Map<string, CanvasGradient>());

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
      const d = propsRef.current.diagnostics;
      const rawSrc = d?.continuity?.opticalSource;
      const channel = rawSrc === 'R' || rawSrc === 'G' || rawSrc === 'RG' ? rawSrc : undefined;
      const integrity: 'ok' | 'clip' | 'motion' | 'pressure' = (d?.sqm?.saturationRatio ?? 0) > 0.15
        ? 'clip'
        : (d?.sqm?.motionScore ?? 0) > 0.5
          ? 'motion'
          : d?.placementEvidence?.pressure === 'HEAVY'
            ? 'pressure'
            : 'ok';
      dataBufferRef.current.push({
        time: sampleTime,
        value: scaledValue,
        sourceValue,
        isArrhythmia,
        channel,
        integrity,
        ...(breakBefore ? { breakBefore: true } : {}),
      });
    },
    markSignalGap: () => {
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
    updatePreviewSignal: (ready, isBeat, nowMs, peakMs) => {
      const preview = previewSignalRef.current;
      const feedback = (pulseFeedbackRef.current ??= new PulseFeedbackTracker());
      if (!ready) {
        preview.readyAt = preview.beatAt = -Infinity;
        feedback.blank();
        return;
      }
      preview.readyAt = nowMs;
      if (isBeat) {
        preview.beatAt = nowMs;
        feedback.onBeat(peakMs ?? nowMs, nowMs);
      }
    },
    updatePreviewPlacement: (placement) => {
      const suppliedAtMs = placement.updatedAtMs;
      const updatedAtMs = typeof suppliedAtMs === 'number' && Number.isFinite(suppliedAtMs)
        ? suppliedAtMs
        : getMonotonicNow();
      const previous = previewPlacementRef.current;
      // Una recuperación de Worker/cámara puede dejar mensajes viejos en
      // tránsito. La guía nunca debe retroceder a una posición anterior.
      if (previous && Number.isFinite(previous.updatedAtMs)
        && updatedAtMs < (previous.updatedAtMs as number)) return;
      previewPlacementRef.current = { ...placement, updatedAtMs };
    },
    capturePreviewFrame: () => {
      const video = propsRef.current.getPreviewVideo?.() ?? null;
      if (!video) return null;
      const shared = getFingerPreviewCanvas(video, getMonotonicNow());
      if (!shared && (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0)) return null;
      const width = shared?.width ?? video.videoWidth;
      const height = shared?.height ?? video.videoHeight;
      const maxSide = 640;
      const scale = Math.min(1, maxSide / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      let canvas = captureCanvasRef.current;
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        captureCanvasRef.current = canvas;
      } else if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(shared ?? video, 0, 0, w, h);
      try {
        return canvas.toDataURL('image/png');
      } catch {
        return null;
      }
    },
    getPreviewStatus: () => previewStatusRef.current,
    clearBuffer: () => {
      dataBufferRef.current?.clear();
      waveGapPendingRef.current = false;
      ecgBufferRef.current?.clear();
      ecgEstimateRef.current = undefined;
      clockOffsetRef.current = null;
      silhouetteTrackerRef.current?.reset();
      // El nuevo contacto vuelve al contorno reducido, sin eventos luminosos.
      previewAnimRef.current.expansion = 0.14;
      previewAnimRef.current.morph = 0;
      previewSignalRef.current.readyAt = previewSignalRef.current.beatAt = -Infinity;
      pulseFeedbackRef.current?.reset();

      previewPlacementRef.current = null;
      previewStatusRef.current = undefined;
      setPreviewStatus(undefined);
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
    // Cualquier prop nueva puede cambiar píxeles: despierta el raster dormido.
    idleSettleRef.current = 0;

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

  // IBI/HRV dependen solo de los intervalos RR: se recalculan con cada latido
  // nuevo, no con cada actualización de pantalla.
  useEffect(() => {
    if (!rrIntervals || rrIntervals.length < 2) return;
    const last = rrIntervals[rrIntervals.length - 1];
    if (isPhysiologicalRR(last)) ibiDisplayRef.current = Math.round(last);
    const hrv = calculateHRV(rrIntervals);
    hrvDisplayRef.current = {
      sdnn: Math.round(hrv.sdnn),
      rmssd: Math.round(hrv.rmssd),
      pnn50: Math.round(hrv.pnn50 * 100),
      cv: Number(hrv.cv.toFixed(3)),
    };
  }, [rrIntervals]);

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

  useEffect(() => {
    if (preserveResults && !isFingerDetected) {
      dataBufferRef.current?.clear();
      ecgBufferRef.current?.clear();
      hasSamplesRef.current = false; setHasSamples(false);
    }
  }, [preserveResults, isFingerDetected]);

  const [layoutUi, setLayoutUi] = useState(layoutRef.current);
  const [hybrid, setHybrid] = useState(true);
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('derivatives');
  const analysisModeRef = useRef<AnalysisMode>('derivatives');
  const analysisFadeRef = useRef<{ startedAt: number; prev: AnalysisMode | null }>({ startedAt: -Infinity, prev: null });
  const [showModelInfo, setShowModelInfo] = useState(false);
  const toggleAnalysisMode = useCallback(() => {
    // El escritorio reserva su panel lateral para los latidos superpuestos.
    const modes: readonly AnalysisMode[] = layoutRef.current.capturePreview ? ANALYSIS_MODES.filter(mode => mode !== 'beats') : ANALYSIS_MODES;
    const prev = analysisModeRef.current;
    analysisModeRef.current = modes[(modes.indexOf(prev) + 1) % modes.length];
    analysisFadeRef.current = { startedAt: getMonotonicNow(), prev };
    setAnalysisMode(analysisModeRef.current);
  }, []);
  const hybridRef = useRef(true);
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

  // Cambios de vista o de modo de análisis invalidan el frame dormido: el
  // siguiente RAF vuelve a rasterizar antes de poder volver a dormir.
  useEffect(() => {
    idleSettleRef.current = 0;
  }, [viewport.windowMs, viewport.inspecting, viewport.annotations, viewport.focus, hybrid, analysisMode]);

  const layoutHasCopilot = isMonitoring && !!copilot;
  const recomputeLayout = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    // El monitor dibuja vídeo, gradientes y la onda en el mismo canvas. En
    // Android la densidad física de la pantalla no justifica rasterizar ocho
    // millones de píxeles por frame: ese presupuesto competía directamente con
    // la cámara y el Worker PPG. La captura sigue en su canvas 320×240; aquí
    // sólo reducimos resolución de presentación para recuperar fluidez.
    const pixelBudget = isNative() ? 2_500_000 : 8_000_000;
    const maxDpr = Math.max(1, Math.min(isNative() ? 1.5 : 3,
      Math.sqrt(pixelBudget / Math.max(1, rect.width * rect.height))));
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const cssW = Math.max(320, Math.floor(rect.width));
    const cssH = Math.max(320, Math.floor(rect.height));
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = mainCtxRef.current ?? canvas.getContext('2d', { alpha: false });
    mainCtxRef.current = ctx;
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    layoutRef.current = computeMonitorLayout(cssW, cssH, getSafeAreaBottom(), viewportRef.current.focus, layoutHasCopilot);
    setLayoutUi(layoutRef.current);
    // Un nuevo layout cambia el encuadre pintado: fuerza un frame de dibujo.
    idleSettleRef.current = 0;
  }, [viewportRef, layoutHasCopilot]);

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
  }, [recomputeLayout, viewport.focus]);

  useEffect(() => {
    if (isRunningRef.current) return;
    isRunningRef.current = true;

    // En Android, 30 fps de renderizado bastan para una captura PPG de ~30 Hz
    // y liberan tiempo de CPU para cámara y Worker. Escritorio conserva 60 fps.
    const mobile = isNative() || window.matchMedia('(pointer: coarse)').matches;
    let frameTime = 1000 / TARGET_FPS;
    let renderCost = 0;
    let overBudget = 0;
    let underBudget = 0;
    let lastRenderTime = 0;
    let wasVisible = !document.hidden;
    const initialClockOffset = Date.now() - performance.now();

    const render = (rafTimestamp: number) => {
      if (!isRunningRef.current) return;
      // La captura mantiene su propio ciclo; al ocultar la página detenemos sólo
      // el repintado para no consumir CPU/batería en un canvas que no se ve.
      if (document.hidden) {
        animationRef.current = null;
        return;
      }
      if (!wasVisible) {
        lastRenderTime = rafTimestamp;
        wasVisible = true;
      }
      const canvas = canvasRef.current;
      const buffer = dataBufferRef.current;
      if (!canvas || !buffer) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      const cachedCtx = mainCtxRef.current;
      const ctx = cachedCtx && cachedCtx.canvas === canvas
        ? cachedCtx
        : (mainCtxRef.current = canvas.getContext('2d', { alpha: false }));
      if (!ctx) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      // RAF provee un reloj monotónico para evitar jitter por Date.now().
      if (rafTimestamp - lastRenderTime < frameTime - 0.25) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      // Preserve fractional cadence: do not drift into every third v-sync.
      const elapsed = rafTimestamp - lastRenderTime;
      lastRenderTime = elapsed > frameTime * 4 ? rafTimestamp : rafTimestamp - Math.max(0, elapsed - frameTime) % frameTime;
      const renderStarted = performance.now();
      const now = rafTimestamp + (clockOffsetRef.current ?? initialClockOffset);

      const p = propsRef.current;

      // Sueño del raster: sin monitoreo, sin inspección y sin NINGUNA fuente de
      // datos en pantalla (onda, ECG, tendencia), el frame es pixel-estático.
      // Antes de congelar se rasterizan ~3 s de asentamiento (EMA visuales);
      // después el RAF sólo reevalúa este predicado cada frame, así que el
      // primer dato nuevo despierta el dibujo en un frame. Antes la escena
      // vacía se rasterizaba a 30 fps de forma permanente: calor, batería y
      // presión de GC que derivaban en throttling y trabas de gama media.
      const sceneIdle =
        !p.isMonitoring &&
        !viewportRef.current.inspection &&
        !hasSamplesRef.current &&
        bpmTrendRef.current.length < 2 &&
        (ecgBufferRef.current?.getPointsCount() ?? 0) < 2;
      if (sceneIdle) {
        idleSettleRef.current += 1;
        if (idleSettleRef.current > 90) {
          animationRef.current = requestAnimationFrame(render);
          return;
        }
      } else {
        idleSettleRef.current = 0;
      }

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

      waveVisibilityRef.current = { strength: signalStrengthNow, traceRevealed: traceRevealedRef.current };
      const threeDState = usePpg3dSettings.getState();

      const previewPlacement = previewPlacementRef.current;
      const previewPlacementAge = previewPlacement && Number.isFinite(previewPlacement.updatedAtMs)
        // `updatedAtMs` y `rafTimestamp` viven en performance.now(); `now`
        // abajo está convertido a reloj de pared para las marcas del canvas.
        ? Math.max(0, getMonotonicNow() - (previewPlacement.updatedAtMs as number))
        : Number.POSITIVE_INFINITY;
      // Se tolera un microcorte o bloqueo ISP sin colapsar la ventana; sólo al
      // vencer 1100 ms sin observaciones la guía vuelve a buscar señal.
      const livePlacement = p.isMonitoring && previewPlacement && previewPlacementAge <= 1100
        ? previewPlacement
        : null;
      const liveDiagnostics: PpgRenderProps['diagnostics'] = livePlacement
        ? {
            ...p.diagnostics,
            placementEvidence: livePlacement.placementEvidence,
            opticalSignalVerified: livePlacement.opticalSignalVerified === true && previewPlacementAge <= 1100,
            placementCorrection: livePlacement.placementCorrection,
            acquisitionStage: livePlacement.acquisitionStage ?? p.diagnostics?.acquisitionStage,
            acquisitionProgress: livePlacement.acquisitionProgress ?? p.diagnostics?.acquisitionProgress,
            previewOptics: livePlacement.previewOptics,
          }
        : previewPlacement && p.isMonitoring && previewPlacementAge > 1100
          ? {
              ...p.diagnostics,
              placementEvidence: undefined,
              placementCorrection: undefined,
              previewOptics: undefined,
              opticalSignalVerified: false,
              acquisitionStage: 'SEARCHING',
              acquisitionProgress: 0,
            }
          : p.diagnostics;
      const liveContactState = livePlacement?.contactState ?? p.contactState;
      const liveFingerOn = livePlacement?.isFingerDetected ?? fingerOn;

      const renderState: PpgRenderState = {
        layout: layoutRef.current,
        props: {
          value: p.value, quality: p.quality, isFingerDetected: liveFingerOn,
          isMonitoring: p.isMonitoring, isPeak: p.isPeak ?? false, preserveResults: p.preserveResults,
          bpm: p.bpm, spo2: p.spo2 ?? 0, respirationRate: fingerOn || preserve ? p.respirationRate : 0, respirationStatus: p.respirationStatus, rrIntervals: p.rrIntervals ?? [],
          elapsedTime: p.elapsedTime ?? 0, perfusionIndex: p.perfusionIndex ?? 0,
          pressure: p.pressure, bpStatus: p.bpStatus,
          arrhythmiaStatus: p.arrhythmiaStatus, arrhythmiaCount: p.arrhythmiaCount ?? 0,
          contactState: liveContactState, acquisitionStatus: p.acquisitionStatus,
          diagnostics: liveDiagnostics,
        },
        now,
        windowMs: (() => {
          const target = viewportRef.current.windowMs;
          const cur = displayWindowMsRef.current;
          const next = reducedMotionRef.current || Math.abs(target - cur) < 4
            ? target
            : cur + (target - cur) * 0.25;
          displayWindowMsRef.current = next;
          return next;
        })(),
        inspection: viewportRef.current.inspection,
        reducedMotion: reducedMotionRef.current,
        showAnnotations: viewportRef.current.annotations,
        showRespOverlay: viewportRef.current.respOverlay,
        eventMarkers: viewportRef.current.eventMarkers,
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
        threeD: { intensity: threeDState.intensity },
        gradientCache: gradientCacheRef.current,
      };

      const { width, height } = layoutRef.current;
      // El fondo y la retícula comparten una capa cacheada de resolución limitada
      // para no duplicar los hasta 8 MP del canvas visible en móviles densos.
      const cacheScale = Math.min(1, canvas.width / width, Math.sqrt(2_000_000 / Math.max(1, width * height)));
      const cacheWidth = Math.max(1, Math.floor(width * cacheScale));
      const cacheHeight = Math.max(1, Math.floor(height * cacheScale));
      let background = backgroundCanvasRef.current;
      if (!background) {
        background = document.createElement('canvas');
        backgroundCanvasRef.current = background;
      }
      if (background.width !== cacheWidth || background.height !== cacheHeight ||
          backgroundSizeRef.current.cssWidth !== width || backgroundSizeRef.current.cssHeight !== height) {
        background.width = cacheWidth;
        background.height = cacheHeight;
        const backgroundCtx = background.getContext('2d', { alpha: false });
        if (backgroundCtx) {
          backgroundCtx.setTransform(cacheWidth / width, 0, 0, cacheHeight / height, 0, 0);
          drawBackground(backgroundCtx, width, height);
        }
        backgroundSizeRef.current = { width: background.width, height: background.height, cssWidth: width, cssHeight: height };
      }
      // El fondo con gradientes es invariable entre frames; rasterizarlo una vez
      // evita recrear gradientes y volver a cubrir toda la pantalla en cada RAF.
      // Background is opaque and covers the entire canvas; clearing first is redundant.
      ctx.drawImage(background, 0, 0, width, height);
      drawHeader(ctx, renderState);
      const fullLayout = renderState.layout;
      const showAnalysis = hybridRef.current && (hasSamplesRef.current || !!renderState.inspection);
      const channels = splitMorphologyPlot(fullLayout.plot, showAnalysis, fullLayout.contentBottom);
      renderState.layout = { ...fullLayout, plot: channels.main };

      // 1) Sólo el fondo opaco del escenario 3D. La GRILLA se pinta DESPUÉS del
      //    pozo: la imagen del dedo llega desde el dorso del teléfono y queda
      //    detrás del papel milimetrado del monitor (ilusión de transmitancia).
      // Una sola apertura por sesión. No reiniciar al perder contacto o vídeo.
      if (!p.isMonitoring) railStartRef.current = null;
      else railStartRef.current ??= rafTimestamp;
      const progress = reducedMotionRef.current || railStartRef.current === null ? 1
        : Math.max(0, Math.min(1, (rafTimestamp - railStartRef.current) / 520));
      drawGrid3DBackdrop(ctx, renderState, 1 - (1 - progress) ** 3);

      // La ventana usa exclusivamente el vídeo de la cámara de medición.
      const cameraVideo = p.getPreviewVideo?.() ?? null;
      const previewNow = getMonotonicNow();
      const source = cameraVideo?.srcObject ?? null;
      const video = source && cameraVideo &&
        getFingerPreviewCanvas(cameraVideo, previewNow) ? cameraVideo : null;
      const hasVideo = video !== null;

      silhouetteTrackerRef.current ??= new FingerSilhouetteTracker({ minIntervalMs: 16 });
      const tracker = silhouetteTrackerRef.current;
      if (source !== previewSourceRef.current) {
        tracker.reset();
        // La evidencia de la lente anterior no puede dibujarse sobre la nueva.
        previewPlacementRef.current = null;
        renderState.props.diagnostics = { ...renderState.props.diagnostics,
          placementEvidence: undefined, placementCorrection: undefined, previewOptics: undefined,
          opticalSignalVerified: false, acquisitionProgress: 0, acquisitionStage: 'SEARCHING' };
        previewSourceRef.current = source;
        previewSignalRef.current.readyAt = -Infinity;
        previewSignalRef.current.beatAt = -Infinity;
        pulseFeedbackRef.current?.reset();

      }
      // Recoge el borde durante la aproximación. Al sellarse la lente, el borde
      // puede desaparecer del encuadre y el tracker conserva el último perfil
      // fiable de este mismo stream para la salida visual.
      const silhouette = p.isMonitoring && hasVideo ? tracker.update(video, previewNow) : null;
      const targetMorph = silhouette && ((silhouette.exact && silhouette.confidence >= 0.3) || silhouette.transitionHeld) ? 1 : 0;
      const preview = previewSignalRef.current;
      const captureTimestamp = video ? getFingerPreviewCaptureTime(video, previewNow) : null;
      const captureAge = captureTimestamp === null ? Infinity : previewNow - captureTimestamp;
      const ready = p.isMonitoring && hasVideo && captureAge >= -16 && captureAge <= 150 &&
        renderState.props.diagnostics?.opticalSignalVerified === true
        && previewNow - preview.readyAt >= 0 && previewNow - preview.readyAt <= 250;
      if (!ready && renderState.props.diagnostics?.opticalSignalVerified) {
        renderState.props.diagnostics = { ...renderState.props.diagnostics, opticalSignalVerified: false };
      }

      // El contorno es sólo presentación. La corrección y los cuadrantes provienen
      // del mismo cuadro procesado por el worker, nunca del frame siguiente.

      // Destello y onda salen del mismo seguidor de ritmo; sin señal verificada no hay ninguno.
      const pulse = (pulseFeedbackRef.current ??= new PulseFeedbackTracker())
        .sample(rafTimestamp, pulseFrameRef.current);
      const beatPulse = ready ? pulse.envelope : 0;
      // Proyección fija durante la sesión: SQI, pulso, exposición y cambios de
      // fase nunca mueven la referencia geométrica. Sólo responde el contorno.
      const anim = previewAnimRef.current;
      const dt = previewAnimAtRef.current === null ? 16
        : Math.min(64, Math.max(1, rafTimestamp - previewAnimAtRef.current));
      previewAnimAtRef.current = rafTimestamp;
      anim.expansion = p.isMonitoring ? VITAL_THRESHOLDS.PLACEMENT.OVERLAY.GUIDE_FLOOR : 0.14;
      anim.morph = targetMorph;
      anim.alpha = reducedMotionRef.current || !anim.init ? (p.isMonitoring ? 1 : 0)
        : anim.alpha + ((p.isMonitoring ? 1 : 0) - anim.alpha) * (1 - Math.exp(-dt / 160));
      anim.init = true;
      // Más campo óptico en vertical, sin responder al pulso ni al contacto.
      const stage = fullLayout.width <= fullLayout.height && p.isMonitoring ? 0.32 : 0;
      const wellAnim = {
        alpha: anim.alpha,
        expansion: anim.expansion,
        morph: anim.morph,
        silhouette,
        placementRegistration: {
          captureTimestamp,
          evidenceTimestamp: previewPlacementRef.current?.updatedAtMs ?? null,
        },
        beatPulse,
        stage,
        ripple: ready ? pulse.ripple : 0,
        rippleAlpha: ready ? pulse.rippleAlpha : 0,
      };
      const wellScene = buildPreviewWellScene(renderState, video, wellAnim);
      const { phase, instruction, detail } = wellScene.view;
      const prevStatus = previewStatusRef.current;
      const phaseOrTitleChanged = phase !== prevStatus?.phase || instruction !== prevStatus?.instruction;
      const detailChanged = detail !== prevStatus?.detail;
      if (phaseOrTitleChanged || (detailChanged && (phase === 'ALIGN' || rafTimestamp - previewStatusEmitAtRef.current >= 150))) {
        const status = { phase, instruction, detail };
        previewStatusRef.current = status;
        previewStatusEmitAtRef.current = rafTimestamp;
        setPreviewStatus(status);
      }
      // Presencia real del pozo → contraste adaptativo de la onda. Sin vídeo no
      // hay imagen cálida que compita: el subtrazo no se activa.
      renderState.wellPresence = wellScene.hasVideo
        ? wellScene.alpha * (0.25 + 0.75 * wellAnim.expansion)
        : 0;
      drawPreviewWell3D(ctx, renderState, video, liveContactState, wellAnim, wellScene);

      // 3) La GRILLA se pinta ENCIMA del pozo: el dedo queda detrás del papel
      //    milimetrado, como una imagen que atraviesa el dorso del teléfono.
      drawGrid3DLines(ctx, renderState);

      // 4) HUD absorbido por el monitor: se pinta DESPUÉS de la grilla (el papel
      //    no atraviesa las tarjetas) pero ANTES de la onda, para que la cresta
      //    quede SIEMPRE por encima y ninguna tarjeta opaque pueda taparla.
      drawMetricsBar(ctx, renderState);
      // 4b) Arco de zona de pulso: lectura dinámica que late con la señal real.
      drawPulseZoneGauge(ctx, renderState);
      // 5) Las ondas cardíacas fluyen por encima de grilla, pozo y HUD con total
      //    nitidez: vídeo, cavidad y relleno del zócalo nunca las tapan.
      drawSignal(ctx, renderState);
      // 5b) En modo compacto, el texto del visor va encima de la onda.
      drawPreviewWellText(ctx, wellScene);
      // Bucle visual cerrado con el háptico, también por encima de la onda.
      drawPressureGauge(ctx, renderState);
      if (!fullLayout.feedback) drawAcquisitionOverlay(ctx, renderState);

      if (channels.morphology.h > 0) {
        renderState.layout = { ...fullLayout, plot: channels.morphology };
        const fade = analysisFadeRef.current;
        const fadeProgress = reducedMotionRef.current ? 1 : Math.min(1, Math.max(0, (getMonotonicNow() - fade.startedAt) / 200));
        const drawMode = (mode: AnalysisMode, alpha: number) => {
          if (alpha <= 0.01) return;
          ctx.save();
          ctx.globalAlpha *= alpha;
          if (mode === 'ecg') {
            const frozen = renderState.inspection ? ecgInspectionRef.current : undefined;
            drawEstimatedEcg(ctx, renderState,
              renderState.inspection ? frozen?.buffer ?? null : ecgBufferRef.current,
              renderState.inspection ? frozen?.estimate : ecgEstimateRef.current,
            );
          } else if (mode === 'beats') {
            drawBeatEnsemble(ctx, renderState);
          } else if (mode === 'poincare') {
            drawLiveRhythm(ctx, renderState);
          } else {
            drawPulseMorphology(ctx, renderState);
          }
          ctx.restore();
        };
        if (fadeProgress < 1 && fade.prev && fade.prev !== analysisModeRef.current) {
          drawMode(fade.prev, 1 - fadeProgress);
          drawMode(analysisModeRef.current, fadeProgress);
        } else {
          drawMode(analysisModeRef.current, 1);
        }
      }

      // El panel lateral aparece cuando hay ciclos medidos para comparar.
      const side = fullLayout.capturePreview;
      if (side && side.w >= 160 && (hasSamplesRef.current || renderState.inspection)) {
        const sideBottom = Math.min(side.y + (fullLayout.width >= 1024 ? 220 : side.h), fullLayout.footer.y - 12);
        if (sideBottom - side.y >= 90) {
          renderState.layout = { ...fullLayout, plot: { ...side, h: sideBottom - side.y, centerY: (side.y + sideBottom) / 2 } };
          drawBeatEnsemble(ctx, renderState, false);
        }
      }

      renderState.layout = fullLayout;
      if (fullLayout.trend.h > 0 && renderState.bpmTrend.length > 1) drawTrendStrip(ctx, renderState);
      if (layoutRef.current.footer.h > 0) drawFooter(ctx, renderState);

      sweepPulseRef.current = renderState.sweepPulse;
      lastPeakProcessedRef.current = renderState.lastPeakProcessedTime;
      arrActiveUntilRef.current = renderState.arrActiveUntil;
      lastArrhythmiaCountRef.current = renderState.lastArrhythmiaCount;
      pendingTrendArrRef.current = renderState.pendingTrendArr;
      beatHistoryRef.current = renderState.beatHistory;
      amplitudeStatsRef.current = renderState.amplitudeStats;

      // Lower only presentation cadence if the measured drawing cost is high.
      // Recovery has hysteresis; optical samples retain their own clock.
      const cost = performance.now() - renderStarted;
      renderCost = renderCost ? renderCost * 0.9 + cost * 0.1 : cost;
      if (mobile) {
        overBudget = renderCost > 10 ? overBudget + 1 : 0;
        underBudget = renderCost < 6 ? underBudget + 1 : 0;
        if (overBudget >= 8) { frameTime = 1000 / 30; overBudget = 0; underBudget = 0; }
        else if (underBudget >= 90) { frameTime = 1000 / TARGET_FPS; underBudget = 0; }
      }
      animationRef.current = requestAnimationFrame(render);
    };

    const startRender = () => {
      if (!isRunningRef.current || document.hidden || animationRef.current !== null) return;
      wasVisible = true;
      animationRef.current = requestAnimationFrame(render);
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        wasVisible = false;
        if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
        return;
      }
      startRender();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    startRender();

    return () => {
      isRunningRef.current = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    };
  }, [viewportRef]);

  const returnLive = viewport.returnLive;
  const handleReset = useCallback(() => {
    returnLive();
    dataBufferRef.current?.clear();
    ecgBufferRef.current?.clear();
    ecgEstimateRef.current = undefined;
    ecgInspectionRef.current = undefined;
    clockOffsetRef.current = null;
    silhouetteTrackerRef.current?.reset();
    // Nuevo registro óptico: la ventana retorna a la posición de reposo.
    previewAnimRef.current.expansion = 0.14;
    previewAnimRef.current.morph = 0;
    previewSignalRef.current.readyAt = previewSignalRef.current.beatAt = -Infinity;
    pulseFeedbackRef.current?.reset();

    previewPlacementRef.current = null;
    previewStatusRef.current = undefined;
    setPreviewStatus(undefined);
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
    const ctx = mainCtxRef.current ?? canvas?.getContext('2d') ?? null;
    mainCtxRef.current = ctx;
    if (ctx) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, canvas!.width, canvas!.height);
    }
    onReset();
  }, [onReset, returnLive]);

  const stage = isMonitoring ? diagnostics?.acquisitionStage : undefined;
  const ready = isMonitoring && previewStatus?.phase === 'LOCKED';
  const needsAdjustment = isMonitoring && previewStatus?.phase === 'ALIGN';
  const sessionLabel = viewport.inspecting ? 'Inspección' : !isMonitoring
    ? preserveResults ? 'Medición finalizada' : 'Cámara en espera'
    : previewStatus && previewStatus.phase !== 'INACTIVE' ? previewStatus.instruction : 'Esperando cámara…';
  const sessionHint = viewport.inspecting ? (isMonitoring ? 'La captura continúa' : 'Registro de la sesión')
    : !isMonitoring ? (preserveResults ? 'Podés inspeccionar la onda' : '')
    : previewStatus?.detail ?? '';
  const feedback = layoutUi.feedback;
  const usefulSeconds = Math.min(MEASUREMENT_COPILOT.usefulTargetS, (copilot?.usefulMs ?? 0) / 1000);
  const remainingSeconds = Math.ceil(MEASUREMENT_COPILOT.usefulTargetS - usefulSeconds);
  const showCopilot = isMonitoring && !!copilot;
  // La creencia suavizada del copiloto nunca confirma un pulso. Sólo la
  // observación registrada y vigente puede encender el indicador.
  const paused = showCopilot && !viewport.inspecting && usefulSeconds > 0 &&
    (!copilotFresh || !ready || copilot.actions.discarding);
  const guideLabel = ready && !viewport.inspecting ? 'Señal estable' : sessionLabel;
  const guideHint = ready && !viewport.inspecting ? 'Mantené el apoyo suave.'
    : sessionLabel === 'Apoyá el dedo' ? 'Cubrí la lente junto al flash sin apretar.' : sessionHint;
  const { morphology } = splitMorphologyPlot(layoutUi.plot, hybrid && hasSamples, layoutUi.contentBottom);
  const progress = diagnostics?.acquisitionProgress;
  const showProgress = isMonitoring && previewStatus?.phase === 'SETTLING' && stage === 'STABILIZING'
    && typeof progress === 'number' && Number.isFinite(progress) && progress > 0;
  const acquisitionPercent = Math.round(Math.max(0, Math.min(1, progress ?? 0)) * 100);

  return (
    <div ref={containerRef} className="monitor-shell fixed inset-0 overflow-hidden">
      <canvas
        ref={canvasRef}
        className="monitor-canvas absolute inset-0 w-full h-full"
        role="img" tabIndex={0} aria-label="Monitor de señal óptica PPG interactivo" aria-describedby="monitor-gestures"
        {...viewport.canvasHandlers}
      />
      <dl className="sr-only" aria-label="Valores del monitor">
        <dt>Pulso</dt><dd>{isFingerDetected || preserveResults ? bpm || 'Sin lectura' : 'Sin lectura'} BPM</dd>
        <dt>Saturación estimada</dt><dd>{isFingerDetected || preserveResults ? spo2 || 'Sin lectura' : 'Sin lectura'} %</dd>
        <dt>Presión estimada</dt><dd>{(isFingerDetected || preserveResults) && pressure?.systolic && pressure?.diastolic ? `${pressure.systolic}/${pressure.diastolic} mmHg` : 'Sin lectura'} · {bpStatus}</dd>
        <dt>Respiración estimada</dt><dd>{(isFingerDetected || preserveResults) && respirationRate > 0 ? `${Math.round(respirationRate)} rpm` : 'Sin lectura'} · {respirationStatus}</dd>
      </dl>
      {!feedback && <PulseIndicator showPulse={showPulse && ready && !viewport.inspecting} />}
      <MonitorControls viewport={viewport} layout={layoutUi} quality={quality} signalVerified={ready} isMonitoring={isMonitoring} hasSamples={hasSamples} hybrid={hybrid} onToggleHybrid={toggleHybrid} analysisMode={analysisMode} onToggleAnalysisMode={toggleAnalysisMode} onMarkEvent={() => viewport.addEventMarker(Date.now(), 'Hito')} />
      {hybrid && analysisMode === 'ecg' && morphology.h > 0 && <button type="button" className="monitor-model-info" aria-label="Ver evaluación del modelo PPG a ECG" title="Resultados reales de evaluación del modelo" onClick={() => setShowModelInfo(true)} style={{ top: morphology.y, left: layoutUi.plot.x + layoutUi.plot.w - 36 }}><Info size={16}/></button>}
      {showModelInfo && <EcgModelInfo onClose={() => setShowModelInfo(false)}/>}
      <div
        className={feedback ? 'monitor-feedback' : 'sr-only'}
        data-tone={viewport.inspecting ? 'neutral' : needsAdjustment ? 'attention' : ready ? 'active' : 'neutral'}
        style={feedback ? { left: feedback.x, top: feedback.y, width: feedback.w, height: feedback.h } : undefined}
      >
        <div className="monitor-feedback-main">
          {feedback && <span className="monitor-feedback-icon"><Camera size={17} aria-hidden="true" /></span>}
          <PressureCoach instruction={guideLabel} detail={guideHint} />
        </div>
        {!showCopilot && feedback && showProgress && !viewport.inspecting && <div className="monitor-feedback-progress">
          <progress aria-label="Estabilización de la señal" max={100} value={acquisitionPercent} />
        </div>}
        {!showCopilot && feedback && ready && showPulse && !viewport.inspecting && <span className="monitor-feedback-beat">
          <PulseIndicator showPulse={showPulse} />
        </span>}
        {showCopilot && <div className="monitor-copilot-time" role="timer" aria-label={`${paused ? 'En pausa. ' : ''}Faltan ${remainingSeconds} segundos de señal buena`}>
          <strong>{paused ? 'En pausa' : 'Faltan'} {remainingSeconds} s</strong>
          <progress aria-label="Segundos de señal buena" max={MEASUREMENT_COPILOT.usefulTargetS} value={usefulSeconds} />
        </div>}
      </div>
      <ActionButtons
        isMonitoring={isMonitoring}
        isLabCapture={isLabCapture}
        onStartMeasurement={onStartMeasurement}
        onOpenStabilization={onOpenStabilization}
        onReset={handleReset}
      />
    </div>
  );
});

export default React.memo(PPGSignalMeter);
