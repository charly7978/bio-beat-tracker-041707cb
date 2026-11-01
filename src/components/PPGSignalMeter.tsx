import React, { useEffect, useRef, useCallback, useLayoutEffect, useImperativeHandle } from 'react';
import { CircularBuffer } from '../utils/CircularBuffer';
import { isNative } from '@/lib/device/platform';
import { calculateHRV, isPhysiologicalRR } from '../utils/physio';
import {
  TARGET_FPS,
  BUFFER_SIZE,
  TREND_WINDOW_MS,
  TREND_MAX_POINTS,
  PpgLayout,
  PpgRenderState,
  drawBackground,
  drawHeader,
  drawMetricsBar,
  drawECGGrid,
  drawSignal,
  drawAcquisitionOverlay,
  drawTrendStrip,
  drawFooter,
} from '@/lib/ui/ppgCanvasRenderer';
import { drawGrid3D } from '@/lib/ui/ppg3dProjection';
import { usePpg3dSettings } from '@/store/ppg3dSettings';
import { realSignalStrength } from '@/lib/ui/waveHonesty';
import {
  createPressureGuideState,
  updatePressureGuide,
  firePressureHaptics,
} from '@/lib/finger/pressureGuide';
import { ActionButtons } from './ActionButtons';

export interface PPGSignalMeterProps {
  value: number;
  quality: number;
  isFingerDetected: boolean;
  measurementMode?: 'finger' | 'gym';
  faceDetected?: boolean;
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
  rrIntervals?: number[];
  elapsedTime?: number;
  perfusionIndex?: number;
  pressure?: { systolic: number; diastolic: number; confidence?: string; featureQuality?: number; uncertainty?: { sbpP5: number; sbpP95: number }; nexus?: { tauMs?: number; coherenceLevel?: string; sourcesUsed?: string[] } };
  bpStatus?: string | undefined;
  arrhythmiaCount?: number;
  contactState?: string;
  acquisitionStatus?: string;
  getVideoElement?: () => HTMLVideoElement | HTMLCanvasElement | null;
  encryptionReady?: boolean;
  healthAvail?: 'yes' | 'no' | 'checking';
  riskResult?: string | null;
  diagnostics?: {
    status?: string;
    message?: string;
    placementHint?: string;
    hasPulsatility?: boolean;
    acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY';
    acquisitionProgress?: number;
    sqm?: {
      fpsEffective?: number;
      timestampJitterMs?: number;
      underexposureRatio?: number;
    };
    peakDetection?: {
      confidence?: number;
      agreement?: { elgendi?: number };
      fusedPeakTimes?: number[];
      elgendiPeakTimes?: number[];
      fusedPeakCount?: number;
      rejectedPeaks?: Array<{ index: number; reason: string; detector: string }>;
    };
    /** AU-3 AURORA: presión del dedo estimada (LIGHT/IDEAL/HEAVY) con guía háptica. */
    fingerPressure?: 'LIGHT' | 'IDEAL' | 'HEAVY';
  };
}

export interface PPGSignalMeterHandle {
  pushSignal: (value: number, timestamp: number) => void;
  clearBuffer: () => void;
}

let cachedSafeAreaBottom: number | null = null;
function getSafeAreaBottom(): number {
  if (typeof document === 'undefined') return 0;
  if (cachedSafeAreaBottom !== null) return cachedSafeAreaBottom;
  try {
    const div = document.createElement('div');
    div.style.paddingBottom = 'env(safe-area-inset-bottom, 0px)';
    div.style.position = 'absolute';
    div.style.visibility = 'hidden';
    document.body.appendChild(div);
    const offset = parseInt(window.getComputedStyle(div).paddingBottom, 10) || 0;
    document.body.removeChild(div);
    cachedSafeAreaBottom = offset;
    return offset;
  } catch {
    return 0;
  }
}

const TRACE_REVEALED_DEFAULT = false;

const PPGSignalMeter = React.forwardRef<PPGSignalMeterHandle, PPGSignalMeterProps>(({
  value,
  quality,
  isFingerDetected,
  measurementMode = 'finger',
  faceDetected = false,
  onStartMeasurement,
  onReset,
  isMonitoring = false,
  arrhythmiaStatus,
  rawArrhythmiaData,
  preserveResults = false,
  isPeak = false,
  bpm = null,
  spo2 = 0,
  rrIntervals = [],
  elapsedTime = 0,
  perfusionIndex = 0,
  pressure,
  bpStatus,
  arrhythmiaCount = 0,
  contactState,
  acquisitionStatus,
  getVideoElement,
  encryptionReady = false,
  healthAvail = 'no',
  riskResult = null,
  diagnostics,
}, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const animationRef = useRef<number | null>(null);
  const isRunningRef = useRef(false);
  const dataBufferRef = useRef<CircularBuffer | null>(null);

  const propsRef = useRef({
    value, quality, isFingerDetected, measurementMode, faceDetected, isMonitoring, arrhythmiaStatus,
    arrhythmiaCount, preserveResults, isPeak, bpm, spo2, rrIntervals,
    rawArrhythmiaData, elapsedTime, perfusionIndex, pressure, bpStatus,
    contactState, acquisitionStatus, getVideoElement, diagnostics,
  });

  const sweepPulseRef = useRef(0);
  const lastPeakProcessedRef = useRef(0);
  const arrActiveUntilRef = useRef(0);
  /** Latch: la onda se revela solo cuando la adquisición llega a READY (señal estable). */
  const traceRevealedRef = useRef(TRACE_REVEALED_DEFAULT);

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

  useImperativeHandle(ref, () => ({
    pushSignal: (val: number, ts?: number) => {
      if (!dataBufferRef.current) return;
      const scaledValue = val * waveGainRef.current;
      // Dominio temporal del canvas: reloj de pared (coherente con `state.now`
      // y la ventana de tendencia del renderer). Se honra el timestamp
      // provisto cuando es finito; antes se ignoraba siempre.
      const now = typeof ts === 'number' && Number.isFinite(ts) ? ts : Date.now();
      const isArrhythmia = now < arrActiveUntilRef.current;
      dataBufferRef.current.push({
        time: now,
        value: scaledValue,
        isArrhythmia
      });
    },
    clearBuffer: () => {
      dataBufferRef.current?.clear();
    }
  }));

  const layoutRef = useRef<PpgLayout>({
    width: 0, height: 0,
    header: { x: 0, y: 0, w: 0, h: 0 },
    metrics: { x: 0, y: 0, w: 0, h: 0 },
    plot: { x: 0, y: 0, w: 0, h: 0, centerY: 0 },
    trend: { x: 0, y: 0, w: 0, h: 0 },
    footer: { x: 0, y: 0, w: 0, h: 0 },
    waveViewport: { offsetX: 0, scale: 1 },
  });

  // Estado de interactividad táctil para zoom/pan
  const touchStateRef = useRef({
    active: false,
    lastX: 0,
    lastY: 0,
    initialScale: 1,
    initialDistance: 0,
  });

  useEffect(() => {
    propsRef.current = {
      value, quality, isFingerDetected, measurementMode, faceDetected, isMonitoring, arrhythmiaStatus,
      arrhythmiaCount, preserveResults, isPeak, bpm, spo2, rrIntervals,
      rawArrhythmiaData, elapsedTime, perfusionIndex, pressure, bpStatus,
      contactState, acquisitionStatus, getVideoElement, diagnostics,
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

    const isPresent = measurementMode === 'gym' ? (faceDetected || isFingerDetected) : isFingerDetected;
    if (!isPresent && !preserveResults) {
      bpmStatsRef.current = { min: 0, max: 0, sum: 0, n: 0 };
      bpmTrendRef.current = [];
      pendingTrendArrRef.current = false;
      smoothedBpmRef.current = 0;
    }

    if (!isPresent && !preserveResults) {
      displayBpmRef.current = 0;
      displaySpo2Ref.current = 0;
      displaySysRef.current = 0;
      displayDiaRef.current = 0;
    }
  }, [
    value, quality, isFingerDetected, measurementMode, faceDetected, arrhythmiaStatus, preserveResults,
    isPeak, bpm, spo2, rrIntervals, rawArrhythmiaData, elapsedTime,
    perfusionIndex, pressure, bpStatus, arrhythmiaCount, isMonitoring,
    contactState, acquisitionStatus, diagnostics, getVideoElement,
  ]);



  useEffect(() => {
    if (!dataBufferRef.current) {
      dataBufferRef.current = new CircularBuffer(BUFFER_SIZE);
    }
  }, []);

  useEffect(() => {
    const isPresent = measurementMode === 'gym' ? (faceDetected || isFingerDetected) : isFingerDetected;
    if (preserveResults && !isPresent) {
      dataBufferRef.current?.clear();
    }
  }, [preserveResults, isFingerDetected, faceDetected, measurementMode]);

  // ── AU-3 AURORA: guía de presión háptica con histéresis ──
  // Solo en modo dedo y midiendo: la zona HEAVY confirmada genera un buzz
  // único ("aflojá") y la vuelta a IDEAL apaga el aviso. Sin spam por frame.
  const pressureGuideStateRef = useRef<ReturnType<typeof createPressureGuideState> | null>(null);
  useEffect(() => {
    if (measurementMode !== 'finger' || !isMonitoring) {
      pressureGuideStateRef.current = null;
      return;
    }
    if (!pressureGuideStateRef.current) {
      pressureGuideStateRef.current = createPressureGuideState();
    }
    const zone = diagnostics?.fingerPressure;
    if (!zone) return;
    const result = updatePressureGuide(pressureGuideStateRef.current, zone);
    pressureGuideStateRef.current = result.state;
    const buzzed = pressureGuideStateRef.current.lastZone === 'HEAVY' && result.showHeavyWarning;
    if (buzzed) {
      const prevWarned = result.state.warnedHeavy && pressureGuideStateRef.current.heavyStreak <= 1;
      if (prevWarned) void firePressureHaptics(true, false);
    }
  }, [measurementMode, isMonitoring, diagnostics?.fingerPressure]);

  const recomputeLayout = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const maxDpr = isNative() ? 1.5 : 2.0;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const cssW = Math.max(320, Math.floor(rect.width));
    const cssH = Math.max(480, Math.floor(rect.height));
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (ctx) {
      ctxRef.current = ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'medium';
    }

    const header = { x: 0, y: 0, w: cssW, h: 36 }; // Header compacto
    const metricsH = Math.max(68, Math.min(84, Math.round(cssH * 0.08))); // Métricas reducidas
    const metrics = { x: 0, y: header.h, w: cssW, h: metricsH };

    const footerH = 40; // Footer más compacto
    const safeAreaBottom = getSafeAreaBottom();
    const buttonsH = 84 + safeAreaBottom; // Bottom deck más compacto

    // DRASTICO: ondas cardíacas ocupan 60% de la pantalla
    const plotY = header.h + metricsH;
    const plotH = Math.round(cssH * 0.60); // 60% de la altura para ondas

    const plotX = 8;
    const plotW = cssW - plotX * 2;
    const plot = { x: plotX, y: plotY, w: plotW, h: Math.max(200, plotH), centerY: 0 };
    plot.centerY = plot.y + plot.h / 2;

    // Tendencia compacta en el espacio restante
    const remainingH = cssH - plotY - plotH - footerH - buttonsH;
    const trendH = Math.max(48, remainingH);
    const trend = { x: plotX, y: plot.y + plot.h + 8, w: plotW, h: trendH };

    const footer = { x: 0, y: cssH - buttonsH - footerH, w: cssW, h: footerH };

    layoutRef.current = { width: cssW, height: cssH, header, metrics, plot, trend, footer, waveViewport: { offsetX: 0, scale: 1 } };
  }, []);

  useLayoutEffect(() => {
    const handleOrientation = () => {
      cachedSafeAreaBottom = null;
      recomputeLayout();
    };
    recomputeLayout();
    const ro = new ResizeObserver(() => recomputeLayout());
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('orientationchange', handleOrientation);

    // Agregar interactividad táctil para zoom/pan de ondas cardíacas
    const canvas = canvasRef.current;
    if (canvas) {
      const handleTouchStart = (e: TouchEvent) => {
        const touch = e.touches[0];
        const rect = canvas.getBoundingClientRect();
        const layout = layoutRef.current;
        const plot = layout.plot;

        // Verificar si el toque está en el área de ondas
        if (touch.clientX >= rect.left + plot.x && touch.clientX <= rect.left + plot.x + plot.w &&
            touch.clientY >= rect.top + plot.y && touch.clientY <= rect.top + plot.y + plot.h) {
          if (e.touches.length === 2) {
            // Pinch zoom
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const distance = Math.sqrt(dx * dx + dy * dy);
            touchStateRef.current = {
              active: true,
              lastX: 0,
              lastY: 0,
              initialScale: layout.waveViewport.scale,
              initialDistance: distance,
            };
          } else if (e.touches.length === 1) {
            // Pan
            touchStateRef.current = {
              active: true,
              lastX: touch.clientX,
              lastY: touch.clientY,
              initialScale: layout.waveViewport.scale,
              initialDistance: 0,
            };
          }
        }
      };

      const handleTouchMove = (e: TouchEvent) => {
        if (!touchStateRef.current.active) return;
        e.preventDefault();

        const layout = layoutRef.current;
        const touch = e.touches[0];

        if (e.touches.length === 2) {
          // Pinch zoom
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          const distance = Math.sqrt(dx * dx + dy * dy);
          const scaleChange = distance / touchStateRef.current.initialDistance;
          const newScale = Math.max(0.5, Math.min(3, touchStateRef.current.initialScale * scaleChange));
          layout.waveViewport.scale = newScale;
        } else if (e.touches.length === 1) {
          // Pan horizontal
          const deltaX = touch.clientX - touchStateRef.current.lastX;
          layout.waveViewport.offsetX += deltaX * 0.5;
          touchStateRef.current.lastX = touch.clientX;
        }
      };

      const handleTouchEnd = () => {
        touchStateRef.current.active = false;
      };

      const handleWheel = (e: WheelEvent) => {
        const rect = canvas.getBoundingClientRect();
        const layout = layoutRef.current;
        const plot = layout.plot;

        // Verificar si el wheel está en el área de ondas
        if (e.clientX >= rect.left + plot.x && e.clientX <= rect.left + plot.x + plot.w &&
            e.clientY >= rect.top + plot.y && e.clientY <= rect.top + plot.y + plot.h) {
          e.preventDefault();
          const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
          const newScale = Math.max(0.5, Math.min(3, layout.waveViewport.scale * zoomFactor));
          layout.waveViewport.scale = newScale;
        }
      };

      canvas.addEventListener('touchstart', handleTouchStart, { passive: false });
      canvas.addEventListener('touchmove', handleTouchMove, { passive: false });
      canvas.addEventListener('touchend', handleTouchEnd);
      canvas.addEventListener('wheel', handleWheel, { passive: false });

      return () => {
        ro.disconnect();
        window.removeEventListener('orientationchange', handleOrientation);
        canvas.removeEventListener('touchstart', handleTouchStart);
        canvas.removeEventListener('touchmove', handleTouchMove);
        canvas.removeEventListener('touchend', handleTouchEnd);
        canvas.removeEventListener('wheel', handleWheel);
      };
    }

    return () => {
      ro.disconnect();
      window.removeEventListener('orientationchange', handleOrientation);
    };
  }, [recomputeLayout]);

  useEffect(() => {
    if (isRunningRef.current) return;
    isRunningRef.current = true;

    const frameTime = 1000 / TARGET_FPS;
    let lastRenderTime = 0;

    const render = () => {
      if (!isRunningRef.current) return;
      const canvas = canvasRef.current;
      const buffer = dataBufferRef.current;
      if (!canvas || !buffer) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      let ctx = ctxRef.current;
      if (!ctx) {
        ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) {
          animationRef.current = requestAnimationFrame(render);
          return;
        }
        ctxRef.current = ctx;
      }
      const now = Date.now();
      if (now - lastRenderTime < frameTime) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      lastRenderTime = now;

      const p = propsRef.current;
      const fingerOn = p.measurementMode === 'gym' ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
      const preserve = p.preserveResults;
      const targetBpm = !fingerOn && !preserve ? 0 : Math.max(0, p.bpm ?? 0);
      const targetSpo2 = fingerOn || preserve ? p.spo2 ?? 0 : 0;
      const targetSys = fingerOn || preserve ? p.pressure?.systolic ?? 0 : 0;
      const targetDia = fingerOn || preserve ? p.pressure?.diastolic ?? 0 : 0;
      // Suavizado único en useSignalRouter.applyLiveDisplaySmooth: aquí solo se
      // refleja el valor ya suavizado (evita doble EMA que retrasaba la lectura).
      displayBpmRef.current = targetBpm;
      displaySpo2Ref.current = targetSpo2;
      displaySysRef.current = targetSys;
      displayDiaRef.current = targetDia;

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

      const threeDState = usePpg3dSettings.getState();

      const renderState: PpgRenderState = {
        layout: layoutRef.current,
        props: {
          value: p.value, quality: p.quality, isFingerDetected: p.isFingerDetected,
          measurementMode: p.measurementMode, faceDetected: p.faceDetected,
          isMonitoring: p.isMonitoring, isPeak: p.isPeak ?? false, preserveResults: p.preserveResults,
          bpm: p.bpm, spo2: p.spo2 ?? 0, rrIntervals: p.rrIntervals ?? [],
          elapsedTime: p.elapsedTime ?? 0, perfusionIndex: p.perfusionIndex ?? 0,
          pressure: p.pressure, bpStatus: p.bpStatus,
          arrhythmiaStatus: p.arrhythmiaStatus, arrhythmiaCount: p.arrhythmiaCount ?? 0,
          contactState: p.contactState, acquisitionStatus: p.acquisitionStatus,
          getVideoElement: p.getVideoElement,
          diagnostics: p.diagnostics,
        },
        now,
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
        threeD: { enabled: threeDState.enabled, intensity: threeDState.intensity },
      };

      drawBackground(ctx, layoutRef.current.width, layoutRef.current.height);
      drawHeader(ctx, renderState);
      drawMetricsBar(ctx, renderState);
      if (threeDState.enabled) {
        drawGrid3D(ctx, renderState);
      } else {
        drawECGGrid(ctx, renderState);
      }
      // Dibuja la lente óptica transparente del dedo en el fondo del monitor cardíaco
      drawAcquisitionOverlay(ctx, renderState);
      // Dibuja las ondas cardíacas en primer plano por encima de la lente
      drawSignal(ctx, renderState);
      drawTrendStrip(ctx, renderState);
      drawFooter(ctx, renderState);

      sweepPulseRef.current = renderState.sweepPulse;
      lastPeakProcessedRef.current = renderState.lastPeakProcessedTime;
      arrActiveUntilRef.current = renderState.arrActiveUntil;
      lastArrhythmiaCountRef.current = renderState.lastArrhythmiaCount;
      pendingTrendArrRef.current = renderState.pendingTrendArr;
      beatHistoryRef.current = renderState.beatHistory;
      amplitudeStatsRef.current = renderState.amplitudeStats;

      animationRef.current = requestAnimationFrame(render);
    };

    animationRef.current = requestAnimationFrame(render);

    return () => {
      isRunningRef.current = false;
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
    };
  }, []);

  const handleReset = useCallback(() => {
    dataBufferRef.current?.clear();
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
  }, [onReset]);

  return (
    <div ref={containerRef} className="fixed inset-0 bg-slate-950 overflow-hidden">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full"
      />
      <ActionButtons
        isMonitoring={isMonitoring}
        onStartMeasurement={onStartMeasurement}
        onReset={handleReset}
        encryptionReady={encryptionReady}
        healthAvail={healthAvail}
        riskResult={riskResult}
      />
    </div>
  );
});

export default React.memo(PPGSignalMeter);
