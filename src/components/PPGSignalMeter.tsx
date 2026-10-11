import React, { useEffect, useRef, useCallback, useLayoutEffect, useImperativeHandle, useState } from 'react';
import { CircularBuffer } from '../utils/CircularBuffer';
import { cappedDevicePixelRatio } from '@/lib/device/platform';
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
  drawAcquisitionOverlay,
  drawTrendStrip,
  drawFooter,
} from '@/lib/ui/ppgCanvasRenderer';
import { resetBeatWaves } from '@/lib/ui/lensGuideRenderer';
import { createRenderPacingState, updateRenderPacing } from '@/lib/ui/renderPacing';
import { createRenderBudget, timed } from '@/lib/ui/renderBudget';
import { detectRenderBackend } from '@/lib/ui/renderBackend';
import { drawGrid3D } from '@/lib/ui/ppg3dProjection';
import { usePpg3dSettings } from '@/store/ppg3dSettings';
import { realSignalStrength } from '@/lib/ui/waveHonesty';
import { ActionButtons } from './ActionButtons';
import { createLogger } from '@/utils/logger';
import { useHapticTick } from '@/feedback/useHapticTick';
import { createAudioEngine, type AudioEngine } from '@/feedback/audioEngine';
import { useFeedbackSettings } from '@/store/feedbackSettings';
import { derivePhase, type MeasurementPhase } from '@/design/phaseModel';
import { toPhaseInput } from '@/design/phaseAdapter';
import type { AcquisitionStage } from '@/lib/acquisition/AcquisitionStabilizer';
import { createLensIntroClock, type LensPhase, advanceLensIntro } from '@/lib/ui/lensGuide';
import {
  drawPlacementFocusScrim,
  placementFocusActive,
  placementLensGeometry,
} from '@/lib/ui/ppgCanvasRenderer';
import { buildPlacementSnapshot } from '@/lib/ui/placementSnapshot';
import { FingerPlacementStage } from './FingerPlacementStage';
import { publishPlacementIdle, usePlacementStage } from '@/store/placementStage';

const log = createLogger('PPGSignalMeter');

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
    fingerPressure?: 'LIGHT' | 'IDEAL' | 'HEAVY';
    coverageRatio?: number;
    fingerCenter?: { x: number; y: number };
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
  /** Estado de revelación de la traza: true cuando la onda es visible (READY). */
  getTraceRevealed: () => boolean;
}

let cachedSafeAreaBottom: number | null = null;

/**
 * Cadencia de publicación del snapshot de la etapa (ms). ~12 Hz: suficiente
 * para que la retícula y las flechas del DOM sigan la realidad sin pedir a
 * React 60 renders por segundo.
 */
const STAGE_PUBLISH_MS = 80;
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
  /**
   * Presupuesto de coste por sección de dibujo. Es la fuente de verdad para
   * saber QUÉ capa cuesta qué: sin ella, cualquier optimización es a ciegas.
   * `useState` con inicializador perezoso: se crea UNA vez por instancia y su
   * identidad es estable de por vida, y React lo reconoce como estable (por eso
   * el efecto de diagnóstico no necesita depender de él). Se expone en
   * `window.__ppgRenderBudget` para medición en dispositivo real.
   */
  const [budget] = useState(createRenderBudget);

  const propsRef = useRef({
    quality, isFingerDetected, measurementMode, faceDetected, isMonitoring, arrhythmiaStatus,
    arrhythmiaCount, preserveResults, isPeak, bpm, spo2, rrIntervals,
    rawArrhythmiaData, elapsedTime, perfusionIndex, pressure, bpStatus,
    contactState, acquisitionStatus, getVideoElement, diagnostics,
  });

  const sweepPulseRef = useRef(0);
  const lensIntroRef = useRef(createLensIntroClock());
  const previousMonitoringRef = useRef(false);
  const previousPhaseRef = useRef<MeasurementPhase>('M0_IDLE');
  const lastPeakProcessedRef = useRef(0);
  const arrActiveUntilRef = useRef(0);
  /** Latch: la onda se revela solo cuando la adquisición llega a READY (señal estable). */
  const traceRevealedRef = useRef(false);
  /** Fundido 0.42→1 para evitar el corte seco binario (confort visual 400ms). */
  const traceFadeRef = useRef(0.42);
  /** Instante del reveal (para fundido temporal real, no lerp por frame). */
  const revealStartRef = useRef(0);
  /** Instante del inicio del fundido de salida (regresión temporal real). */
  const fadeStartRef = useRef(0);
  /** Valor del fundido al iniciar la transición (para decaer desde ahí). */
  const fadeFromRef = useRef(0.42);
  /** Estado revelado del frame anterior (las transiciones arrancan el reloj). */
  const prevRevealedRef = useRef(false);
  /** Última publicación del snapshot de la etapa de colocación (reloj). */
  const lastStagePublishRef = useRef(0);
  /** prefers-reduced-motion también en canvas (WCAG 2.3.3): se propaga al renderer. */
  const reducedMotionRef = useRef(false);
  /**
   * El MISMO valor, pero como estado.
   *
   * El ref solo sirve para el bucle de render, que lee sin re-renderizar (lo
   * correcto a 60 fps). La háptica, en cambio, necesita REACT: su decisión se
   * toma en un efecto, y un efecto no se re-ejecuta porque un ref mutó. Con
   * solo el ref, un usuario que activa "reducir movimiento" en el sistema con
   * la app abierta seguiría sintiendo el pulso rítmico hasta que recargara.
   *
   * Se mantienen los dos sincronizados a propósito: el ref para el hot path
   * (cero renders), el estado para la reactividad de la retroalimentación.
   */
  const [reducedMotion, setReducedMotion] = useState(false);

  // ─── RETROALIMENTACIÓN ───
  //
  // La fase se deriva con el MISMO modelo que usa el canvas (`toPhaseInput` +
  // `derivePhase`). No es una segunda decisión: es la misma, leída por dos
  // sentidos. Si aquí se dedujera la fase con otro criterio, el dedo podría
  // marcar en M1 mientras la pantalla sigue pidiendo colocar el dedo, y la
  // jerarquía se contradiría entre lo que se ve y lo que se siente.
  const phaseDescriptor = derivePhase(
    toPhaseInput({
      isMonitoring,
      preserveResults,
      measurementMode,
      isFingerDetected,
      faceDetected,
      contactState,
      acquisitionStatus,
      acquisitionStage: diagnostics?.acquisitionStage as AcquisitionStage | undefined,
      quality,
      perfusionIndex,
    }),
  );
  const phaseRef = useRef(phaseDescriptor.phase);
  phaseRef.current = phaseDescriptor.phase;

  // ─── RELOJ DE INTRO DE LENTE ───
  // Reinicia el reloj cuando cambia la fase para que la animación se reproduzca
  // en cada transición (M0→M1, M1→M2, M2→M3, M3→M1/M2 por pérdida de contacto)
  useEffect(() => {
    const currentPhase = phaseDescriptor.phase;
    if (currentPhase !== previousPhaseRef.current) {
      previousPhaseRef.current = currentPhase;
      // Mapear MeasurementPhase a LensPhase
      let lensPhase: LensPhase | null = null;
      if (currentPhase === 'M1_PLACING' || currentPhase === 'M2_STABILIZING') {
        lensPhase = 'CALIBRATION';
      } else if (currentPhase === 'M3_MEASURING' || currentPhase === 'M4_RESULT') {
        lensPhase = 'LIVE_MONITORING';
      }
      // Reiniciar reloj si cambia la fase de lente
      if (lensIntroRef.current.phase !== lensPhase) {
        lensIntroRef.current.phase = lensPhase;
        lensIntroRef.current.appearAt = performance.now();
        lensIntroRef.current.lockAt = -1;
        lensIntroRef.current.wasDetected = false;
      }
    }
  }, [phaseDescriptor.phase]);

  const hapticsEnabled = useFeedbackSettings((s) => s.hapticsEnabled);
  const audioEnabled = useFeedbackSettings((s) => s.audioEnabled);
  // Un solo motor de audio por host, creado de forma perezosa. `AudioContext`
  // es un recurso del sistema: crear uno por render desperdiciaría, y crearlo
  // al montar sin gesto de usuario lo dejaría suspendido para siempre.
  const [audio] = useState<AudioEngine>(() => createAudioEngine());
  const haptics = useHapticTick({
    phase: phaseDescriptor.phase,
    sqi: quality,
    isPeak,
    bpm,
    enabled: hapticsEnabled,
    reducedMotion,
    mode: measurementMode,
    audio,
  });
  const notifyHaptic = haptics.notify;

  /**
   * Desbloquea el audio dentro del gesto del usuario.
   *
   * WebAudio exige *sticky user activation*: un `AudioContext` creado sin gesto
   * queda suspendido para siempre y no suena. Este es el ÚNICO momento válido,
   * porque el usuario está presionando un botón. Si el motor no arranca, la
   * razón queda en el log de arranque: eso distingue "el navegador no dejó
   * sonar" de "el audio está apagado".
   */
  const unlockAudio = useCallback(() => {
    void audio.unlock().then((ok) => {
      if (!ok) {
        log.warn(`audio no desbloqueado (estado=${audio.state})`);
        return;
      }
      log.info(`audio desbloqueado por gesto (estado=${audio.state})`);
    });
  }, [audio]);

  // El audio va apagado por defecto (decisión de producto: un tono audible sin
  // permiso es una sorpresa en el bolsillo). El interruptor lo controla.
  useEffect(() => {
    audio.setEnabled(audioEnabled);
  }, [audio, audioEnabled]);

  /**
   * LOG DE ARRANQUE DEL FEEDBACK — la línea que dice si el problema es código o
   * entorno. Se lee en `chrome://inspect` con el móvil conectado por USB.
   *
   * Sin ella, un "no vibra / no suena" es indistinguible de un "está apagado",
   * un "sin permisos", un "modo silencioso" o un bug. Con ella, el campo dice
   * exactamente qué canal hay y en qué estado.
   */
  useEffect(() => {
    const ch = haptics.channels();
    log.info(
      `canales: tactil=${ch.haptics} audio=${ch.audio} ` +
        `tactilOn=${hapticsEnabled} audioOn=${audioEnabled}`,
    );
    // Se expone en `window` para poder consultarlo sin abrir el debugger.
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__ppgFeedback = {
        channels: ch,
        hubStats: () => haptics.hub.stats(),
        audioStats: () => audio.stats(),
        audioState: () => audio.state,
        lastHapticReason: () => haptics.hub.lastReason(),
      };
    }
  }, [haptics, audio, hapticsEnabled, audioEnabled]);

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
  /** Anuncio accesible con throttle (WCAG 4.1.3): máx 1 cada 5s o cambio grande. */
  const [announcedText, setAnnouncedText] = useState(
    'En espera. Cubre el lente trasero con la yema sin presionar.',
  );
  const lastAnnounceRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });

  React.useEffect(() => {
    const now = Date.now();
    const last = lastAnnounceRef.current;
    const lastRec = last as {
      bpm?: number;
      quality?: number;
      contactState?: string;
      isMonitoring?: boolean;
      acquisitionStage?: string;
    };
    const placementHint = measurementMode !== 'gym' && diagnostics?.acquisitionStage !== 'READY'
      ? ' Sigue la huella y coloca el centro de la yema sobre la retícula; cubre el lente sin presionar.'
      : '';
    const next = isMonitoring
      ? `Midiendo. Pulso ${bpm != null && bpm > 0 ? `${Math.round(bpm)} por minuto` : 'aún sin valor'}. Calidad ${Math.round(quality)} por ciento.${placementHint} ${contactState === 'NO_CONTACT' ? 'Cubre el lente trasero con la yema.' : ''}`
      : 'En espera. Cubre el lente trasero con la yema sin presionar.';
    // Cambio grande = anuncio inmediato (sin esperar los 5s): aparece/desaparece
    // el pulso, salto ≥5 BPM, cambio de contacto, cruce de umbral SQI 30/60 o
    // toggle Iniciar/Detener (el SR debe reflejar la acción al instante).
    const q = Math.round(quality);
    const lastQ = typeof lastRec.quality === 'number' ? lastRec.quality : -1;
    const crossedThreshold = (a: number, b: number): boolean =>
      (a > 30) !== (b > 30) || (a > 60) !== (b > 60);
    const bigChange = next !== last.text && (
      /aún sin valor/.test(last.text) !== /aún sin valor/.test(next) ||
      Math.abs((bpm ?? 0) - (lastRec.bpm ?? 0)) >= 5 ||
      lastRec.contactState !== contactState ||
      lastRec.isMonitoring !== isMonitoring ||
      lastRec.acquisitionStage !== diagnostics?.acquisitionStage ||
      (lastQ >= 0 && crossedThreshold(q, lastQ))
    );
    if (next !== last.text && (now - last.at >= 5000 || last.at === 0 || bigChange)) {
      lastAnnounceRef.current = { text: next, at: now } as { text: string; at: number };
      const rec = lastAnnounceRef.current as {
        bpm?: number;
        quality?: number;
        contactState?: string;
        isMonitoring?: boolean;
        acquisitionStage?: string;
      };
      rec.bpm = bpm ?? 0;
      rec.quality = q;
      rec.contactState = contactState;
      rec.isMonitoring = isMonitoring;
      rec.acquisitionStage = diagnostics?.acquisitionStage;
      setAnnouncedText(next);
    }
  }, [bpm, quality, contactState, isMonitoring, measurementMode, diagnostics?.acquisitionStage]);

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
    },
    getTraceRevealed: () => traceRevealedRef.current,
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

  const recomputeLayout = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const dpr = cappedDevicePixelRatio();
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

    const topBarH = 44; // Altura de la barra unificada superior de Index.tsx
    // Pantallas bajas (svh 568px): modo compacto para que el plot no se
    // aplaste bajo 150px (falla P20 de la auditoría). Solo visual.
    const isCompact = cssH < 640;
    const header = { x: 0, y: topBarH, w: cssW, h: 32 };
    // Métricas ICU: altura para números ≥48-52px en HR (jerarquía por criticidad)
    const metricsH = isCompact
      ? Math.max(88, Math.min(100, Math.round(cssH * 0.12)))
      : Math.max(96, Math.min(116, Math.round(cssH * 0.13)));
    const metrics = { x: 0, y: topBarH + header.h, w: cssW, h: metricsH };

    // Altura de la tira de tendencia.
    //
    // No es un capricho de espacio: la etiqueta del eje temporal se dibuja
    // DEBAJO de la gráfica, y con el piso tipográfico de 11 px necesita su
    // propia banda. Antes (7 px) cabía por casualidad; al subir a 11 px se
    // salía de la caja en pantallas compactas. La altura se deriva de lo que
    // el texto ocupa: relleno superior + línea mínima legible + relleno
    // inferior + banda de la etiqueta. Así el mínimo es una consecuencia de la
    // tipografía y no una constante que hay que acertar a ojo.
    const TREND_PAD_TOP = isCompact ? 22 : 30;
    const TREND_PAD_BOTTOM = isCompact ? 10 : 16;
    const TREND_MIN_INNER = 20;   // altura mínima de la línea de tendencia
    const TREND_AXIS_BAND = 14;   // 11 px + interlínea
    const trendMinH =
      TREND_PAD_TOP + TREND_MIN_INNER + TREND_PAD_BOTTOM + TREND_AXIS_BAND;

    const lowerH = isCompact
      ? Math.max(trendMinH + 4, Math.min(84, Math.round(cssH * 0.1)))
      : Math.max(trendMinH + 4, Math.min(100, Math.round(cssH * 0.11)));
    // Pie HRV: dos filas de texto (etiqueta + valor) a 12 px necesitan más que
    // los 24 px de separación conmutados que servían con 9 px y 11 px.
    const footerH = isCompact ? 38 : 50;
    const safeAreaBottom = getSafeAreaBottom();
    // Deck inferior clínico: badges compactos + botón pulgar 60px + panel.
    // 124px reserva el alcance del pulgar sin solapar el pie HRV.
    const buttonsH = (isCompact ? 112 : 124) + safeAreaBottom; // Bottom clinical deck unificado
    const plotY = topBarH + header.h + metricsH;
    const plotH = cssH - plotY - lowerH - footerH - buttonsH;

    const plotX = 12;
    const plotW = cssW - plotX * 2;
    const plot = { x: plotX, y: plotY + 4, w: plotW, h: Math.max(150, plotH - 4), centerY: 0 };
    plot.centerY = plot.y + plot.h / 2;

    const lowerY = plot.y + plot.h + 4;
    const trend = { x: plotX, y: lowerY, w: plotW, h: Math.max(48, lowerH - 4) };

    const footer = { x: 0, y: cssH - buttonsH - footerH, w: cssW, h: footerH };

    layoutRef.current = { width: cssW, height: cssH, header, metrics, plot, trend, footer };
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
    return () => {
      ro.disconnect();
      window.removeEventListener('orientationchange', handleOrientation);
    };
  }, [recomputeLayout]);

  useEffect(() => {
    // Diagnóstico de plataforma (Fase 0). Se resuelve UNA vez: sondear en cada
    // frame sería absurdo. Se publica en `window` para poder inspeccionarlo
    // desde `chrome://inspect`, que es la única forma fiable de medir el coste
    // de GPU real (el simulador no lo reproduce).
    window.__ppgRenderBudget = budget;
    let alive = true;
    void detectRenderBackend()
      .then((info) => {
        if (!alive) return;
        window.__ppgBackend = info;
        log.debug(`Render backend: ${info.id} — ${info.reason}`);
      })
      .catch(() => {
        // La detección no debería rechazar, pero si lo hace el dibujo continúa
        // en el hilo principal: la UI nunca puede depender de un sondeo.
      });
    return () => {
      alive = false;
      window.__ppgRenderBudget = null;
    };
  }, [budget]);

  useEffect(() => {
    if (isRunningRef.current) return;
    isRunningRef.current = true;
    const pacingHandle = pacingRef.current;
    // prefers-reduced-motion real también en canvas (no solo CSS).
    // Fallback addListener para Safari<14 (obj. Safari sin addEventListener).
    try {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotionRef.current = mq.matches;
      setReducedMotion(mq.matches);
      const onChange = (e: MediaQueryListEvent): void => {
        reducedMotionRef.current = e.matches;
        setReducedMotion(e.matches);
      };
      const mqLegacy = mq as MediaQueryList & {
        addListener?: (fn: (e: MediaQueryListEvent) => void) => void;
        removeListener?: (fn: (e: MediaQueryListEvent) => void) => void;
      };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange);
        (pacingHandle as { __rmCleanup?: () => void }).__rmCleanup = () => {
          mq.removeEventListener('change', onChange);
        };
      } else if (typeof mqLegacy.addListener === 'function') {
        mqLegacy.addListener(onChange);
        (pacingHandle as { __rmCleanup?: () => void }).__rmCleanup = () => {
          mqLegacy.removeListener?.(onChange);
        };
      }
    } catch {
      reducedMotionRef.current = false;
    }

    const pacing = pacingHandle;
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
      if (p.isMonitoring && !previousMonitoringRef.current) {
        // Medición nueva: la intro de la lente y las ondas de latido arrancan
        // de cero (nunca heredan ondas de la sesión anterior).
        lensIntroRef.current.phase = null;
        lensIntroRef.current.appearAt = now;
        lensIntroRef.current.lockAt = -1;
        lensIntroRef.current.wasDetected = false;
        resetBeatWaves();
      }
      previousMonitoringRef.current = p.isMonitoring;
      const fingerOn = p.measurementMode === 'gym' ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
      const preserve = p.preserveResults;

      // ─── Avanzar reloj de intro de lente ───
      const currentLensPhase = lensIntroRef.current.phase ?? 'CALIBRATION';
      const lensIntro = advanceLensIntro(
        lensIntroRef.current,
        currentLensPhase,
        fingerOn,
        now,
        reducedMotionRef.current,
      );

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

      // Latch con regresión: READY revela; si la señal colapsa o los
      // diagnósticos desaparecen (stage undefined) con dedo presente, vuelve a
      // atenuar (no deja métricas al 100% con valores rancios). El latch NO
      // toca los relojes: solo las transiciones los arrancan (resetear
      // fadeStart cada frame congelaría k=0 y el idle quedaría a brillo 1,
      // obj. N10-init).
      const diagRec = p.diagnostics as
        | { acquisitionStage?: string; sqm?: { periodicity?: number } }
        | undefined;
      const acqStage = diagRec?.acquisitionStage;
      if (!fingerOn && !preserve) {
        traceRevealedRef.current = false;
        revealStartRef.current = 0;
      } else if (acqStage === 'READY') {
        if (!traceRevealedRef.current) {
          traceRevealedRef.current = true;
          revealStartRef.current = now;
        }
      } else if (traceRevealedRef.current && fingerOn && !preserve) {
        traceRevealedRef.current = false;
        revealStartRef.current = 0;
      }
      // Fundido temporal real por reloj (entrada 400ms, salida 400ms;
      // reduced-motion 200ms en ambas): sin lerp por frame dependiente de fps.
      // En frío parte de 0.42; las transiciones decaen desde el valor actual.
      const fadeDur = reducedMotionRef.current ? 200 : 400;
      const revealedNow = traceRevealedRef.current;
      if (revealedNow !== prevRevealedRef.current) {
        prevRevealedRef.current = revealedNow;
        fadeFromRef.current = traceFadeRef.current;
        fadeStartRef.current = now;
        if (!revealedNow) revealStartRef.current = 0;
      }
      if (revealedNow) {
        const k = revealStartRef.current > 0
          ? Math.max(0, Math.min(1, (now - revealStartRef.current) / fadeDur)) : 1;
        traceFadeRef.current = 0.42 + 0.58 * k;
      } else if (fadeStartRef.current <= 0) {
        traceFadeRef.current = 0.42;
      } else {
        const k = Math.max(0, Math.min(1, (now - fadeStartRef.current) / fadeDur));
        traceFadeRef.current = fadeFromRef.current + (0.42 - fadeFromRef.current) * k;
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
        traceFade: traceFadeRef.current,
        reducedMotion: reducedMotionRef.current,
        lensIntro: lensIntroRef.current,
        lensIntroAppear: lensIntro.appear,
        lensIntroLock: lensIntro.lock,
      };

      try {
        // Presupuesto por sección (Fase 0). No cambia el dibujo: solo mide.
        // `traceGeometry` y `fiducials` todavía no se atribuyen por separado
        // porque ambos viven dentro de `drawSignal`; se desglosan cuando esa
        // función se descomponga. Reportarlos en 0 es honesto; inventar una
        // división sería mentir sobre el coste real.
        timed(budget, 'staticBlit', () => {
          drawBackground(ctx, layoutRef.current.width, layoutRef.current.height);
          if (threeDState.enabled) {
            drawGrid3D(ctx, renderState);
          } else {
            drawECGGrid(ctx, renderState);
          }
        });
        // En la sala de colocación la cabecera y las tarjetas de métricas se
        // retiran: su estado («coloca el dedo») lo dice el héroe DOM, y sus
        // cifras son "--" hasta que hay señal. Quedaría una fila de guiones
        // pidiendo atención que aún no tiene nada que decir.
        const focusRoom = placementFocusActive(renderState);
        if (!focusRoom) {
          timed(budget, 'chromeText', () => drawHeader(ctx, renderState));
          timed(budget, 'chromeMetrics', () => drawMetricsBar(ctx, renderState));
        }
        // Lente óptica transparente del dedo en el fondo del monitor cardíaco.
        timed(budget, 'lens', () => drawAcquisitionOverlay(ctx, renderState));
        // Ondas cardíacas en primer plano, por encima de la lente.
        timed(budget, 'traceStroke', () => drawSignal(ctx, renderState));
        // La tira de tendencia CEDE su banda en la sala de colocación: todavía
        // no hay nada medido que mostrar («Registrando tendencia…») y ese sitio
        // es el que la ventana de referencia usa para crecer entera, sin tapar
        // información viva. Al estabilizarse, la tendencia vuelve con el dato.
        if (!focusRoom) {
          timed(budget, 'trend', () => drawTrendStrip(ctx, renderState));
        }
        timed(budget, 'footer', () => drawFooter(ctx, renderState));
        // Velo de foco de la etapa de colocación: se dibuja al FINAL para que
        // ni la tendencia ni el pie se pinten por encima a brillo completo. Un
        // solo fillRect con degradado cacheado: el centro queda intacto, así
        // que la lente y su cromo NO se redibujan.
        if (placementFocusActive(renderState)) {
          timed(budget, 'focus', () => drawPlacementFocusScrim(ctx, renderState, placementLensGeometry(renderState)));
        }
      } catch (err) {
        // El loop nunca muere: ante un fallo de dibujo se pinta fondo y se
        // sigue al próximo frame (robustez roundRect/WebView viejos).
        try {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, layoutRef.current.width, layoutRef.current.height);
        } catch {
          /* sin canvas válido: el próximo rAF lo reintenta */
        }
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[PPGSignalMeter] draw error contenido:', err);
        }
      }

      sweepPulseRef.current = reducedMotionRef.current ? 0 : renderState.sweepPulse;
      lastPeakProcessedRef.current = renderState.lastPeakProcessedTime;
      arrActiveUntilRef.current = renderState.arrActiveUntil;
      lastArrhythmiaCountRef.current = renderState.lastArrhythmiaCount;
      pendingTrendArrRef.current = renderState.pendingTrendArr;
      beatHistoryRef.current = renderState.beatHistory;
      amplitudeStatsRef.current = renderState.amplitudeStats;

      // ─── Publicar el snapshot de la etapa de colocación ───
      //
      // Con freno de ~80 ms (≈12 Hz). La escena va a 60 fps, pero la retícula
      // DOM y las flechas no necesitan esa cadencia: su velocidad de cambio
      // real es de cientos de milisegundos y React no debe re-renderizar 60
      // veces por segundo para contar una corrección que tarda en llegar.
      // La condición de mando y cada valor salen del pipeline: el DOM no
      // reinterpreta nada.
      if (placementFocusActive(renderState)) {
        if (now - lastStagePublishRef.current >= STAGE_PUBLISH_MS) {
          lastStagePublishRef.current = now;
          usePlacementStage.getState().publish(buildPlacementSnapshot(renderState, now));
        }
      } else if (lastStagePublishRef.current !== 0) {
        lastStagePublishRef.current = 0;
        publishPlacementIdle();
      }


      // Pacing adaptativo: si el costo medio supera el presupuesto, el loop
      // baja solo a 30 fps estables (y remonta al recuperarse). En hardware
      // capaz siempre son 60 fps: sin degradación visual.
      // reduced-motion: fuerza 30fps estables (menos parpadeo, menos batería).
      if (typeof performance !== 'undefined') {
        updateRenderPacing(pacing, performance.now() - costStart);
        if (reducedMotionRef.current && pacing.intervalMs < 33) {
          pacing.intervalMs = 33;
        }
      }

      animationRef.current = requestAnimationFrame(render);
    };

    animationRef.current = requestAnimationFrame(render);

    return () => {
      isRunningRef.current = false;
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
      const cleanup = (pacingHandle as { __rmCleanup?: () => void }).__rmCleanup;
      if (cleanup) cleanup();
      // La etapa no puede quedarse «activa» en un componente desmontado: si el
      // monitor se remonta (cambio de pestaña, reset de sesión) encontraría una
      // sala de colocación fantasma.
      publishPlacementIdle();
      lastStagePublishRef.current = 0;
    };
  }, [budget]);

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
        role="img"
        aria-label={isMonitoring ? 'Monitor de pulso en curso. Los valores se anuncian en texto.' : 'Monitor de pulso en espera. Cubre el lente trasero con el dedo.'}
      />
      {/* Espejo accesible del canvas (WCAG 1.1.1 / 1.3.1): el canvas es píxeles
          sin DOM; este live-region anuncia como máximo 1 vez cada 5s. */}
      <div role="status" aria-live="polite" className="sr-only">
        {announcedText}
      </div>
      {/* Ventana de referencia interactiva: sólo manda mientras la señal no es
          estable (la condición la resuelve el snapshot, no este componente). */}
      <FingerPlacementStage onHaptic={notifyHaptic} />
      <ActionButtons
        isMonitoring={isMonitoring}
        onStartMeasurement={onStartMeasurement}
        onReset={handleReset}
        webgpuAvail={webgpuAvail}
        encryptionReady={encryptionReady}
        healthAvail={healthAvail}
        riskResult={riskResult}
        elapsedTime={elapsedTime}
        onHaptic={notifyHaptic}
        onUnlockAudio={unlockAudio}
      />
    </div>
  );
});

export default PPGSignalMeter;
