import React, { useEffect, useRef, useCallback, useLayoutEffect, useImperativeHandle } from 'react';
import { CircularBuffer } from '../utils/CircularBuffer';
import { isNative } from '@/lib/device/platform';
import { calculateHRV, isPhysiologicalRR } from '../utils/physio';
import {
  DISPLAY_SMOOTH_ALPHAS,
  lerpDisplayValue,
} from '@/lib/measurement/displaySmoothing';
import {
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
  drawOpticalBay,
  drawTraceStatusBand,
  drawAcquisitionProgressBar,
  drawVariabilityLane,
  drawBeatFrameGlow,
  drawTrendStrip,
  drawFooter,
} from '@/lib/ui/ppgCanvasRenderer';
import { resolveMonitorLayout } from '@/lib/ui/ppgMonitorLayout';
import type { BaySurface } from '@/lib/ui/opticalBay';
import { createRenderPacingState, updateRenderPacing } from '@/lib/ui/renderPacing';
import { drawGrid3D } from '@/lib/ui/ppg3dProjection';
import { usePpg3dSettings } from '@/store/ppg3dSettings';
import { realSignalStrength } from '@/lib/ui/waveHonesty';
import { ActionButtons } from './ActionButtons';

export interface PPGSignalMeterProps {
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
  pressure?: { systolic: number; diastolic: number; confidence?: string; featureQuality?: number };
  bpStatus?: string | undefined;
  arrhythmiaCount?: number;
  contactState?: string;
  acquisitionStatus?: string;
  getVideoElement?: () => HTMLVideoElement | HTMLCanvasElement | null;
  webgpuAvail?: 'yes' | 'no' | 'checking';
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

const PPGSignalMeter = React.forwardRef<PPGSignalMeterHandle, PPGSignalMeterProps>(({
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
  webgpuAvail = 'no',
  encryptionReady = false,
  healthAvail = 'no',
  riskResult = null,
  diagnostics,
}, ref) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const animationRef = useRef<number | null>(null);
  const isRunningRef = useRef(false);
  const dataBufferRef = useRef<CircularBuffer | null>(null);
  /** Contexto 2D cacheado: `getContext` por frame ×60fps es overhead puro. */
  const ctx2dRef = useRef<CanvasRenderingContext2D | null>(null);
  /** Pacing adaptativo 60⇄30fps (cero allocs, con histéresis). */
  const pacingRef = useRef(createRenderPacingState());

  const propsRef = useRef({
    quality, isFingerDetected, measurementMode, faceDetected, isMonitoring, arrhythmiaStatus,
    arrhythmiaCount, preserveResults, isPeak, bpm, spo2, rrIntervals,
    rawArrhythmiaData, elapsedTime, perfusionIndex, pressure, bpStatus,
    contactState, acquisitionStatus, getVideoElement, diagnostics,
  });

  const sweepPulseRef = useRef(0);
  const lastPeakProcessedRef = useRef(0);
  const arrActiveUntilRef = useRef(0);
  /** Latch: la onda se revela solo cuando la adquisición llega a READY (señal estable). */
  const traceRevealedRef = useRef(false);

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

  // Refs de entrada para el solver de geometría: mantienen su identidad estable aunque
  // el componente padre re-renderice (ver `computeGeometry`).
  const measurementModeRef = useRef(measurementMode);
  const getVideoElementRef = useRef(getVideoElement);
  const videoAspectRef = useRef('');

  useEffect(() => {
    measurementModeRef.current = measurementMode;
    // El cambio de sensor cambia la columna óptica: hay que re-resolver aunque el
    // contenedor no se redimensione.
    const canvas = canvasRef.current;
    const layout = layoutRef.current;
    const video = getVideoElementRef.current?.() ?? null;
    videoAspectRef.current = `${video instanceof HTMLVideoElement ? video.videoWidth : 0}x${
      video instanceof HTMLVideoElement ? video.videoHeight : 0
    }`;
    if (canvas && layout.width > 0) recomputeLayoutRef.current?.();
  }, [measurementMode]);

  useEffect(() => {
    getVideoElementRef.current = getVideoElement;
  }, [getVideoElement]);

  // Semilla de layout a viewport mínimo: `recomputeLayout` la sustituye en cuanto el
  // contenedor tiene tamaño. Se usa el solver real con 360×640 para que `trace` y `bay`
  // existan desde el primer frame en lugar de ser indefinidos.
  const layoutRef = useRef<PpgLayout>(
    resolveMonitorLayout({
      cssW: 360,
      cssH: 640,
      safeAreaBottom: 0,
      surface: measurementMode === 'gym' ? 'gym' : 'finger',
      videoWidth: 0,
      videoHeight: 0,
    })
  );

  useEffect(() => {
    propsRef.current = {
      quality, isFingerDetected, measurementMode, faceDetected, isMonitoring, arrhythmiaStatus,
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
    quality, isFingerDetected, measurementMode, faceDetected, arrhythmiaStatus, preserveResults,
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

  /**
     * Geometría del monitor: presupuesto vertical + apertura de la columna óptica.
     *
     * El solver vive en `ppgMonitorLayout` para poder testearlo sin DOM: decide cuánto
     * le toca a cada banda y abre la columna de la bahía **en horizontal**, de modo que
     * el plano del trazo conserva altura y ventana temporal completas. Antes este cálculo
     * estaba en línea y no existía `trace` ni `bay`.
     *
     * Se apoya en refs, no en props: `getVideoElement` llega como función en línea desde
     * `Index`, así que su identidad cambia en cada render. Depender de ella hacia que
     * `recomputeLayout` se recreara, el `useLayoutEffect` de abajo volviera a dispararse
     * y `canvas.width = …` **borrara el canvas después de cada frame**: el monitor se
     * quedaba en negro sin ningún error en consola. Por eso el bucle llama a
     * `syncLayoutToVideo()`, que recalcula sólo la geometría cuando cambia el aspecto
     * real del vídeo.
     */
const computeGeometry = useCallback((cssW: number, cssH: number) => {
    const surface: BaySurface =
      measurementModeRef.current === 'gym' ? 'gym' : 'finger';
    const video = getVideoElementRef.current?.() ?? null;
    const vw = video instanceof HTMLVideoElement ? video.videoWidth : 0;
    const vh = video instanceof HTMLVideoElement ? video.videoHeight : 0;
    videoAspectRef.current = `${vw}x${vh}`;
    layoutRef.current = resolveMonitorLayout({
      cssW,
      cssH,
      safeAreaBottom: getSafeAreaBottom(),
      surface,
      videoWidth: vw,
      videoHeight: vh,
    });
  }, []);

  /** Re-resuelve la geometría si el vídeo ya decodificó o cambió de aspecto. */
  const syncLayoutToVideo = useCallback(() => {
    const layout = layoutRef.current;
    if (!layout || layout.width <= 0) return;
    const video = getVideoElementRef.current?.() ?? null;
    const vw = video instanceof HTMLVideoElement ? video.videoWidth : 0;
    const vh = video instanceof HTMLVideoElement ? video.videoHeight : 0;
    const key = `${vw}x${vh}`;
    if (key === videoAspectRef.current) return;
    computeGeometry(layout.width, layout.height);
  }, [computeGeometry]);

  const recomputeLayout = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const maxDpr = isNative() ? 1.5 : 2.5;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const cssW = Math.max(320, Math.floor(rect.width));
    const cssH = Math.max(480, Math.floor(rect.height));
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Clínico: sin suavizado (grid bitmap nítida, trazo 2px quirúrgico).
      ctx.imageSmoothingEnabled = false;
      // Cachear: el loop lo reutiliza sin re-fetch (se invalida al
      // redimensionar porque `canvas.width=` resetea el contexto).
      ctx2dRef.current = ctx;
    } else {
      ctx2dRef.current = null;
    }

    computeGeometry(cssW, cssH);
  }, [computeGeometry]);

  // El bucle de render consulta estos refs: re-resolver la geometría sin tocar
  // `canvas.width` es lo que permite seguir el aspecto real del vídeo sin borrar el frame.
  const recomputeLayoutRef = useRef<(() => void) | null>(null);
  recomputeLayoutRef.current = recomputeLayout;
  const syncLayoutToVideoRef = useRef<(() => void) | null>(null);
  syncLayoutToVideoRef.current = syncLayoutToVideo;

  useLayoutEffect(() => {
    const handleOrientation = () => {
      cachedSafeAreaBottom = null;
      recomputeLayout();
    };
    recomputeLayout();
    const ro = new ResizeObserver(() => recomputeLayout());
    if (containerRef.current) ro.observe(containerRef.current);
    window.addEventListener('orientationchange', handleOrientation);
    return () => {
      ro.disconnect();
      window.removeEventListener('orientationchange', handleOrientation);
    };
  }, [recomputeLayout]);

  useEffect(() => {
    if (isRunningRef.current) return;
    isRunningRef.current = true;

    const pacing = pacingRef.current;
    let lastRenderTime = 0;

    const render = () => {
      if (!isRunningRef.current) return;
      const canvas = canvasRef.current;
      const buffer = dataBufferRef.current;
      if (!canvas || !buffer) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      // Contexto cacheado (re-fetch solo si el resize lo invalidó).
      let ctx = ctx2dRef.current;
      if (!ctx || ctx.canvas !== canvas) {
        ctx = canvas.getContext('2d', { alpha: false });
        ctx2dRef.current = ctx;
      }
      if (!ctx) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      const now = Date.now();
      if (now - lastRenderTime < pacing.intervalMs) {
        animationRef.current = requestAnimationFrame(render);
        return;
      }
      lastRenderTime = now;
      const costStart = typeof performance !== 'undefined' ? performance.now() : now;

      const p = propsRef.current;
      const fingerOn = p.measurementMode === 'gym' ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
      const preserve = p.preserveResults;
      const targetBpm = !fingerOn && !preserve ? 0 : Math.max(0, p.bpm ?? 0);
      const targetSpo2 = fingerOn || preserve ? p.spo2 ?? 0 : 0;
      const targetSys = fingerOn || preserve ? p.pressure?.systolic ?? 0 : 0;
      const targetDia = fingerOn || preserve ? p.pressure?.diastolic ?? 0 : 0;
      displayBpmRef.current = Math.round(
        lerpDisplayValue(displayBpmRef.current, targetBpm, DISPLAY_SMOOTH_ALPHAS.hr),
      );
      displaySpo2Ref.current = Math.round(
        lerpDisplayValue(displaySpo2Ref.current, targetSpo2, DISPLAY_SMOOTH_ALPHAS.spo2),
      );
      displaySysRef.current = Math.round(
        lerpDisplayValue(displaySysRef.current, targetSys, DISPLAY_SMOOTH_ALPHAS.bp),
      );
      displayDiaRef.current = Math.round(
        lerpDisplayValue(displayDiaRef.current, targetDia, DISPLAY_SMOOTH_ALPHAS.bp),
      );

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
          quality: p.quality, isFingerDetected: p.isFingerDetected,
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

      // La escena óptica depende del aspecto real del vídeo, que sólo se conoce cuando el
    // primer frame decodifica. Re-resolver aquí (geometría pura, sin tocar
    // `canvas.width`) mantiene la bahía fiel al encuadre sin borrar el frame ya pintado.
    syncLayoutToVideoRef.current?.();
    drawBackground(ctx, layoutRef.current.width, layoutRef.current.height);
      drawHeader(ctx, renderState);
      drawMetricsBar(ctx, renderState);

      // Bahía óptica: se dibuja en 2D y en 3D, antes que el plano del trazo, de modo
      // que el cristal queda por detrás de la rejilla y la onda. Es el ancla física de
      // la medición: lo que el sensor está mirando, a tamaño real. Antes el overlay
      // hacía early-return en 3D y la cámara desaparecía por completo.
      drawOpticalBay(ctx, renderState);

      const trace = layoutRef.current.trace;
      if (threeDState.enabled) {
        // La rejilla 3D se recorta al plano del trazo. Antes ocupaba todo `plot`, que
        // ahora incluye la columna óptica, así que en 3D la rejilla borraba la imagen de
        // cámara que en 2D sí se veía: el mismo instrumento se comportaba distinto según
        // el modo (`docs/optical-bay-design.md` §7).
        ctx.save();
        ctx.beginPath();
        ctx.rect(trace.x, trace.y, trace.w, trace.h);
        ctx.clip();
        drawGrid3D(ctx, renderState);
        ctx.restore();
      } else {
        drawECGGrid(ctx, renderState);
      }

      // Trazo y marcas de latido sobre el plano del trazo.
      drawSignal(ctx, renderState);

      // HUD desacoplado del número de muestras: telemetría, marco de latido, carril de
      // variabilidad y progreso de adquisición. Antes vivían al final de `drawSignal`,
      // tras sus guardas de "sin muestras", así que desaparecían justo cuando el usuario
      // más necesita la guía (`docs/optical-bay-design.md` §1 D5).
      drawTraceStatusBand(ctx, renderState);
      drawAcquisitionProgressBar(ctx, renderState);
      drawVariabilityLane(ctx, renderState);
      drawBeatFrameGlow(ctx, renderState);

      drawTrendStrip(ctx, renderState);
      drawFooter(ctx, renderState);

      sweepPulseRef.current = renderState.sweepPulse;
      lastPeakProcessedRef.current = renderState.lastPeakProcessedTime;
      arrActiveUntilRef.current = renderState.arrActiveUntil;
      lastArrhythmiaCountRef.current = renderState.lastArrhythmiaCount;
      pendingTrendArrRef.current = renderState.pendingTrendArr;
      beatHistoryRef.current = renderState.beatHistory;
      amplitudeStatsRef.current = renderState.amplitudeStats;

      // Pacing adaptativo: si el costo medio supera el presupuesto, el loop
      // baja solo a 30 fps estables (y remonta al recuperarse). En hardware
      // capaz siempre son 60 fps: sin degradación visual.
      if (typeof performance !== 'undefined') {
        updateRenderPacing(pacing, performance.now() - costStart);
      }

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
    <div ref={containerRef} className="fixed inset-0 bg-black overflow-hidden">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full"
      />
      <ActionButtons
        isMonitoring={isMonitoring}
        onStartMeasurement={onStartMeasurement}
        onReset={handleReset}
        webgpuAvail={webgpuAvail}
        encryptionReady={encryptionReady}
        healthAvail={healthAvail}
        riskResult={riskResult}
      />
    </div>
  );
});

export default PPGSignalMeter;
