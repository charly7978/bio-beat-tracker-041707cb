
import { useState, useEffect, useCallback, useRef } from 'react';
import { useLazyRef } from './useLazyRef';
import type { ProcessedSignal, ProcessingError } from '../types/signal';
import type { CameraCaptureState, MotionObservation } from '../types/measurements';
import {
  loadBackpressureConfig,
  saveBackpressureConfig,
  type BackpressureConfig,
} from '../lib/perf/backpressureConfig';
import { createLogger, ppgPerf } from '../utils/logger';
import { getMonotonicNow } from '../utils/time';
import type { AcquisitionLabMessage, AcquisitionLabOptions } from '../lib/finger/acquisitionLabEvents';
import type { BioMindAcquisitionResult } from '../lib/finger/acquisitionBroker';
import { isNative } from "../lib/device/platform";
import { hasNativeOptical, startNativeMotion, readNativeMotion, stopNativeMotion, type NativeAcousticSample } from '../lib/device/nativeOptical';
import { isAcousticContextEnabled } from "@/lib/device/acousticPreference";
import { estimateNativeMotionClock, mapNativeMotionSample } from '../lib/device/nativeMotionClock';

const log = createLogger('useSignalProcessor');

interface PendingPpgFrame {
  imageData: ImageData;
  timestamp?: number;
  captureState?: CameraCaptureState;
}

/**
 * Hook que adapta el procesamiento de PPG a través de un Web Worker en un hilo separado.
 * Mantiene compatibilidad total con la interfaz del hilo principal de React.
 */
export const useSignalProcessor = () => {
  const workerRef = useRef<Worker | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const isProcessingRef = useRef(false);
  const runIdRef = useRef(0);
  const cameraHintsCacheRef = useRef<Record<string, unknown> | null | undefined>(undefined);
  const postFrameRef = useRef<((frame: PendingPpgFrame) => void) | null>(null);
  const [lastSignal, setLastSignal] = useState<ProcessedSignal | null>(null);
  const [currentStride, setCurrentStride] = useState<number>(3);
  const [lastBioMindActionResult, setLastBioMindActionResult] = useState<BioMindAcquisitionResult | null>(null);

  // Guardar estadísticas recibidas del Worker para resolver getters síncronos
  const rgbStatsRef = useRef({
    redAC: 0,
    redDC: 0,
    greenAC: 0,
    greenDC: 0,
    blueAC: 0,
    blueDC: 0,
    rgRatio: 0,
    ratioOfRatios: 0
  });

  const backpressureStateRef = useLazyRef(() => ({
    pixelStride: 3,
    estimatedSampleRate: 0,
    activeSource: 'RG',
    config: loadBackpressureConfig(),
  }));

  // Hot-path callback: corre por cada frame SIN pasar por React.
  const realtimeCbRef = useRef<((s: ProcessedSignal) => void) | null>(null);
  const acquisitionLabOptions = useRef<AcquisitionLabOptions | null>(null);
  const acquisitionLabListener = useRef<((message: AcquisitionLabMessage) => void) | null>(null);
  const acquisitionLabEndListener = useRef<((token: number) => void) | null>(null);
  const bioMindActionRequestId = useRef(0);
  // Una imagen en proceso y, como máximo, la más reciente en espera.
  const frameInFlightRef = useRef(false);
  const pendingFrameRef = useRef<PendingPpgFrame | null>(null);
  // Throttle del snapshot UI (lastSignal): ~10 Hz es suficiente para HUD.
  const lastUiPushRef = useRef<number>(0);
  const UI_SNAPSHOT_INTERVAL_MS = 100;
  const lastUiContactRef = useRef<{ finger: boolean; contact: string }>({
    finger: false,
    contact: 'NO_CONTACT',
  });

  // Single-instance lifecycle guard.
  const initializationState = useRef<'IDLE' | 'INITIALIZING' | 'READY' | 'ERROR'>('IDLE');
  // Un fallo del Worker no puede dejar la sesión en un estado "activa pero
  // muda". La recuperación conserva la sesión y solo reinicia el consumidor
  // DSP; el frame más reciente vuelve a entrar por la cola acotada.
  const workerRecoveryTimerRef = useRef<number | null>(null);
  const workerRecoveryAttemptsRef = useRef(0);
  const recoverWorkerRef = useRef<(reason: string) => void>(() => undefined);
  const workerInitTimerRef = useRef<number | null>(null);
  const processingGapCallbackRef = useRef<(() => void) | null>(null);
  const lastFrameSentAtRef = useRef(0);
  const lastFrameAckAtRef = useRef(0);

  // El Worker DSP (~253 kB de bundle) se crea bajo demanda en el primer
  // startProcessing: antes se instanciaba en el mount aunque la cámara
  // estuviera apagada, robando CPU/memoria durante todo el arranque de la app.
  const ensureWorker = useCallback(() => {
    if (initializationState.current !== 'IDLE') {
      return;
    }

    initializationState.current = 'INITIALIZING';
    try {
      // Instanciar el Web Worker compatible con Vite y TypeScript
      const worker = new Worker(
        new URL('../workers/ppgSignal.worker.ts', import.meta.url),
        { type: 'module' }
      );
      workerRef.current = worker;

      const scheduleWorkerRecovery = (reason: string) => {
        if (!isProcessingRef.current || workerRef.current !== worker || workerRecoveryTimerRef.current !== null) return;

        try { processingGapCallbackRef.current?.(); } catch { /* la recuperación no puede quedar bloqueada por la UI */ }

        if (workerInitTimerRef.current !== null) {
          clearTimeout(workerInitTimerRef.current);
          workerInitTimerRef.current = null;
        }

        // Invalidar primero la instancia fallida para que cualquier mensaje
        // tardío no pueda contaminar la nueva sesión del DSP.
        if (workerRef.current === worker) workerRef.current = null;
        pendingFrameRef.current = null;
        frameInFlightRef.current = false;
        initializationState.current = 'IDLE';
        worker.terminate();

        const attempt = workerRecoveryAttemptsRef.current++;
        const delayMs = Math.min(2000, 100 * (2 ** Math.min(attempt, 4)));
        log.warn(`PPG Worker recovery scheduled (${reason}) in ${delayMs}ms`);
        workerRecoveryTimerRef.current = window.setTimeout(() => {
          workerRecoveryTimerRef.current = null;
          if (isProcessingRef.current) ensureWorker();
        }, delayMs);
      };
      recoverWorkerRef.current = scheduleWorkerRecovery;

      const postFrame = (frame: PendingPpgFrame) => {
        if (
          workerRef.current !== worker ||
          initializationState.current !== 'READY' ||
          !isProcessingRef.current
        ) return;

        frameInFlightRef.current = true;
        lastFrameSentAtRef.current = getMonotonicNow();
        try {
          const buffer = frame.imageData.data.buffer;
          worker.postMessage({
            type: 'processFrame',
            runId: runIdRef.current,
            data: {
              imageData: frame.imageData,
              timestamp: frame.timestamp,
              captureState: frame.captureState,
            }
          }, [buffer]);
        } catch (error) {
          frameInFlightRef.current = false;
          log.error('Could not transfer PPG frame to Worker:', error);
          scheduleWorkerRecovery('frame-transfer');
        }
      };
      postFrameRef.current = postFrame;

      const releaseFrameAndFlushLatest = () => {
        frameInFlightRef.current = false;
        const pending = pendingFrameRef.current;
        pendingFrameRef.current = null;
        if (pending && isProcessingRef.current) {
          postFrame(pending);
        }
      };

      worker.onmessage = (event: MessageEvent) => {
        if (workerRef.current !== worker) return;
        const { type, data, runId } = event.data;

        if (type === 'initialized') {
          initializationState.current = 'READY';
          if (workerInitTimerRef.current !== null) {
            clearTimeout(workerInitTimerRef.current);
            workerInitTimerRef.current = null;
          }
          if (isProcessingRef.current) {
            worker.postMessage({ type: 'start', runId: runIdRef.current, data: { acquisitionLab: acquisitionLabOptions.current } });
            if (cameraHintsCacheRef.current !== undefined) worker.postMessage({ type: 'setCameraRuntimeHints', data: cameraHintsCacheRef.current });
          }
        } else if (type === 'signalReady') {
          if (initializationState.current !== 'READY' || !isProcessingRef.current || runId !== runIdRef.current) return;
          workerRecoveryAttemptsRef.current = 0;
          const { signal, rgbStats, backpressureState, workerPerfStages, frameAck } = data;

          if (workerPerfStages && typeof workerPerfStages === 'object') {
            ppgPerf.mergeStages(workerPerfStages);
          }
          if (frameAck === true) {
            lastFrameAckAtRef.current = getMonotonicNow();
            releaseFrameAndFlushLatest();
          }

          // Actualizar las caches de telemetría.
          if (rgbStats) rgbStatsRef.current = rgbStats;
          if (backpressureState) {
            if (backpressureState.pixelStride !== backpressureStateRef.current.pixelStride) {
              setCurrentStride(backpressureState.pixelStride);
            }
            backpressureStateRef.current = backpressureState;
          }

          // 1) Hot path: callback síncrono (DSP, ringbuffers, refs en Index).
          const cb = realtimeCbRef.current;
          if (cb) {
            try {
              cb(signal);
            } catch {
              log.warn('Realtime callback threw — signal may be stale');
            }
          }

          // 2) Snapshot UI throttleado a ~10 Hz para HUD/diagnóstico.
          const nowMs = getMonotonicNow();
          const contactChanged =
            signal.fingerDetected !== lastUiContactRef.current.finger ||
            signal.contactState !== lastUiContactRef.current.contact;
          if (contactChanged) {
            lastUiContactRef.current = {
              finger: signal.fingerDetected,
              contact: signal.contactState,
            };
            lastUiPushRef.current = nowMs;
            setLastSignal(signal);
          } else if (nowMs - lastUiPushRef.current >= UI_SNAPSHOT_INTERVAL_MS) {
            lastUiPushRef.current = nowMs;
            setLastSignal(signal);
          }
        } else if (type === 'frameProcessed') {
          // Un ACK tardío nunca libera la imagen en vuelo de otra sesión.
          if (!isProcessingRef.current || runId !== runIdRef.current) return;
          lastFrameAckAtRef.current = getMonotonicNow();
          releaseFrameAndFlushLatest();
          if (data) acquisitionLabListener.current?.(data as AcquisitionLabMessage);
        } else if (type === 'acquisitionLabEvent') {
          acquisitionLabListener.current?.(data as AcquisitionLabMessage);
        } else if (type === 'bioMindActionResult') {
          setLastBioMindActionResult(data as BioMindAcquisitionResult);
        } else if (type === 'backpressureConfigChanged') {
          if (data) {
            backpressureStateRef.current.config = data;
          }
        } else if (type === 'error') {
          const err = data as ProcessingError;
          console.error(`PPGSignalProcessor Web Worker error: ${err.code} ${err.message}`);
          if (err.code === 'WORKER_INTERNAL_ERROR' && (runId === undefined || runId === runIdRef.current)) scheduleWorkerRecovery('internal-error');
        } else if (type === 'stopped') {
          if (runId === runIdRef.current && !isProcessingRef.current) {
            pendingFrameRef.current = null;
            frameInFlightRef.current = false;
          }
          if (typeof data?.acquisitionLabToken === 'number') {
            acquisitionLabEndListener.current?.(data.acquisitionLabToken);
          }
        }
      };

      worker.onerror = (event) => {
        if (workerRef.current !== worker) return;
        log.error('PPG Web Worker crashed:', event.message);
        scheduleWorkerRecovery(event.message || 'error');
      };
      worker.onmessageerror = () => {
        if (workerRef.current !== worker) return;
        log.error('PPG Web Worker message deserialization failed');
        scheduleWorkerRecovery('messageerror');
      };

      workerInitTimerRef.current = window.setTimeout(() => {
        workerInitTimerRef.current = null;
        if (
          isProcessingRef.current &&
          workerRef.current === worker &&
          initializationState.current === 'INITIALIZING'
        ) {
          scheduleWorkerRecovery('initialization-timeout');
        }
      }, 5000);

      // Inicializar el procesador dentro del worker
      worker.postMessage({
        type: 'init',
        data: {
          backpressureConfig: loadBackpressureConfig()
        }
      });
    } catch (e) {
      log.error('Failed to initialize PPG Web Worker:', e);
      if (workerInitTimerRef.current !== null) {
        clearTimeout(workerInitTimerRef.current);
        workerInitTimerRef.current = null;
      }
      workerRef.current?.terminate();
      workerRef.current = null;
      postFrameRef.current = null;
      initializationState.current = 'IDLE';
      if (isProcessingRef.current && workerRecoveryTimerRef.current === null) {
        workerRecoveryTimerRef.current = window.setTimeout(() => {
          workerRecoveryTimerRef.current = null;
          if (isProcessingRef.current) ensureWorker();
        }, 250);
      }
    }
  }, [backpressureStateRef]);

  // Al desmontar el hook, liberar el Worker si existe.
  useEffect(() => () => {
    if (workerRecoveryTimerRef.current !== null) {
      clearTimeout(workerRecoveryTimerRef.current);
      workerRecoveryTimerRef.current = null;
    }
    if (workerInitTimerRef.current !== null) {
      clearTimeout(workerInitTimerRef.current);
      workerInitTimerRef.current = null;
    }
    isProcessingRef.current = false;
    postFrameRef.current = null;
    pendingFrameRef.current = null;
    frameInFlightRef.current = false;
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    initializationState.current = 'IDLE';
  }, []);

  // Detecta un Worker que no lanza error pero deja una imagen sin ACK. Sin
  // este guard, la cola queda bloqueada en `frameInFlight` y la sesión sigue
  // abierta sin medir.
  useEffect(() => {
    if (!isProcessing) return;
    const watchdog = window.setInterval(() => {
      if (!isProcessingRef.current || !workerRef.current) return;
      const now = getMonotonicNow();
      if (!frameInFlightRef.current) return;
      const lastProgress = Math.max(lastFrameAckAtRef.current, lastFrameSentAtRef.current);
      if (lastProgress > 0 && now - lastProgress > 5000) {
        recoverWorkerRef.current('watchdog-timeout');
      }
    }, 1000);
    return () => clearInterval(watchdog);
  }, [isProcessing]);

  // Listener de movimiento en el hilo principal
  useEffect(() => {
    if (!isProcessing) return;

    let motionListenerActive = false;
    let motionSendTimer: number | undefined;
    let pendingMotionObservation: MotionObservation | null = null;
    let disposed = false;
    let timer: number | undefined;
    let nativeStarted = false;
    let nativeClosed = false;
    const motionRunId = runIdRef.current;
    const sessionId = `imu-${motionRunId}-${performance.now()}`;
    const current = () => !disposed && isProcessingRef.current && runIdRef.current === motionRunId;
    const sendMotion = (data: MotionObservation) => {
      if (current()) workerRef.current?.postMessage({ type: 'motion', runId: motionRunId, data });
    };

    const handleMotionEvent = (event: DeviceMotionEvent) => {
      if (!current()) return;
      const acc = event.accelerationIncludingGravity;
      const rot = event.rotationRate;
      pendingMotionObservation = {
        // Conservar el reloj del evento aunque el Worker reciba tarde.
        timestampMs: event.timeStamp,
        timeOriginMs: performance.timeOrigin,
        clockDomain: 'page-performance',
        accelerationIncludingGravity: acc ? { x: acc.x, y: acc.y, z: acc.z } : null,
        rotationRate: rot ? { alpha: rot.alpha, beta: rot.beta, gamma: rot.gamma } : null,
      };
      if (motionSendTimer !== undefined) return;
      motionSendTimer = window.setTimeout(() => {
        motionSendTimer = undefined;
        if (!pendingMotionObservation || !current()) return;
        const latest = pendingMotionObservation;
        pendingMotionObservation = null;
        sendMotion(latest);
      }, 32);
    };

    const startBrowserMotion = () => {
      if (!current() || motionListenerActive) return;
      try {
      if (typeof DeviceMotionEvent !== 'undefined') {
        const dme = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
        if (typeof dme.requestPermission === 'function') {
          dme.requestPermission()
            .then((state: string) => {
              if (state === 'granted' && current()) {
                window.addEventListener('devicemotion', handleMotionEvent, { passive: true });
                motionListenerActive = true;
              }
            })
            .catch(() => { log.warn('DeviceMotion permission denied'); });
        } else {
          window.addEventListener('devicemotion', handleMotionEvent, { passive: true });
          motionListenerActive = true;
        }
      }
      } catch {
        log.warn('DeviceMotionEvent not supported on this device');
      }
    };
    const closeNative = async () => {
      if (nativeClosed) return;
      nativeClosed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      if (nativeStarted) await stopNativeMotion(sessionId).catch(() => undefined);
    };
    const fallback = async () => {
      await closeNative();
      if (!current()) return;
      // Explicit discontinuity: never join two sensor coordinate/clock sources as one segment.
      sendMotion({
        timestampMs:performance.now(),timeOriginMs:performance.timeOrigin,clockDomain:'page-performance',
        accelerationIncludingGravity:null,rotationRate:null,
      });
      if (!isNative()) startBrowserMotion();
    };
    const startNative = async () => {
      try {
        if (!current()) return;
        await startNativeMotion(sessionId,isAcousticContextEnabled());
        nativeStarted = true;
        if (!current() || nativeClosed) { await stopNativeMotion(sessionId); return; }
        let clock: ReturnType<typeof estimateNativeMotionClock> = null;
        // Take the lowest-uncertainty bridge round trip, discard calibration batches.
        for (let i=0;i<3;i++) {
          const before=performance.now();
          const batch=await readNativeMotion(sessionId);
          const candidate=estimateNativeMotionClock(before,performance.now(),batch.elapsedMs);
          if (candidate && (!clock || candidate.uncertaintyMs<clock.uncertaintyMs)) clock=candidate;
          if (!current() || nativeClosed) return;
        }
        if (!clock) { await fallback(); return; }
        const offset=clock.offsetMs;
        let previous=0, lastFresh=performance.now();
        let previousAcoustic:NativeAcousticSample|undefined;
        const poll=async () => {
          if (!current() || nativeClosed) return;
          try {
            const before=performance.now(), batch=await readNativeMotion(sessionId), now=performance.now();
            if (!current() || nativeClosed) return;
            if (batch.sessionId!==sessionId) { await fallback(); return; }
            const check=estimateNativeMotionClock(before,now,batch.elapsedMs);
            if (check && Math.abs(check.offsetMs-offset)>75) { await fallback(); return; }
            if (batch.dropped > 0) {
              // An overrun is a discontinuity, never an uninterrupted IMU window.
              sendMotion({
                timestampMs:now,timeOriginMs:performance.timeOrigin,clockDomain:'page-performance',
                accelerationIncludingGravity:null,rotationRate:null,
              });
            }
            const useAcoustic = isAcousticContextEnabled();
            for (const sample of batch.samples) {
              const acoustic=batch.acoustic && batch.acoustic.elapsedMs<=sample.elapsedMs?batch.acoustic:previousAcoustic;
              const observed=mapNativeMotionSample(sample,offset,now,performance.timeOrigin,previous,useAcoustic?acoustic:undefined);
              if (!observed) continue;
              previous=observed.timestampMs; lastFresh=now;
              sendMotion(observed);
            }
            previousAcoustic=batch.acoustic;
            if(now-lastFresh>750){await fallback();return;}
            timer=window.setTimeout(()=>void poll(),60);
          } catch { await fallback(); }
        };
        void poll();
      } catch { await fallback(); }
    };
    if (hasNativeOptical()) void startNative();
    else if (!isNative()) startBrowserMotion();

    return () => {
      disposed = true;
      if (motionSendTimer !== undefined) window.clearTimeout(motionSendTimer);
      motionSendTimer = undefined;
      pendingMotionObservation = null;
      void closeNative();
      if (motionListenerActive) {
        window.removeEventListener('devicemotion', handleMotionEvent);
      }
    };
  }, [isProcessing]);

  const startProcessing = useCallback(() => {
    if (isProcessingRef.current) return;
    pendingFrameRef.current = null;
    frameInFlightRef.current = false;
    runIdRef.current++;
    isProcessingRef.current = true;
    workerRecoveryAttemptsRef.current = 0;
    lastFrameSentAtRef.current = 0;
    lastFrameAckAtRef.current = 0;
    setIsProcessing(true);
    ensureWorker();
    const worker = workerRef.current;
    if (worker && initializationState.current === 'READY') {
      worker.postMessage({ type: 'start', runId: runIdRef.current, data: { acquisitionLab: acquisitionLabOptions.current } });
      if (cameraHintsCacheRef.current !== undefined) worker.postMessage({ type: 'setCameraRuntimeHints', data: cameraHintsCacheRef.current });
    }
  }, [ensureWorker]);

  const configureAcquisitionLab = useCallback((options: AcquisitionLabOptions | null) => {
    acquisitionLabOptions.current = options;
  }, []);

  const listenToAcquisitionLab = useCallback((
    onEvent: (message: AcquisitionLabMessage) => void,
    onEnd: (token: number) => void,
  ) => {
    acquisitionLabListener.current = onEvent;
    acquisitionLabEndListener.current = onEnd;
    return () => {
      acquisitionLabListener.current = null;
      acquisitionLabEndListener.current = null;
    };
  }, []);

  const stopProcessing = useCallback(() => {
    isProcessingRef.current = false;
    pendingFrameRef.current = null;
    if (workerRecoveryTimerRef.current !== null) {
      clearTimeout(workerRecoveryTimerRef.current);
      workerRecoveryTimerRef.current = null;
    }
    if (workerInitTimerRef.current !== null) {
      clearTimeout(workerInitTimerRef.current);
      workerInitTimerRef.current = null;
    }
    workerRecoveryAttemptsRef.current = 0;
    frameInFlightRef.current = false;
    cameraHintsCacheRef.current = undefined;
    if (initializationState.current === 'INITIALIZING') {
      workerRef.current?.terminate();
      workerRef.current = null;
      postFrameRef.current = null;
      initializationState.current = 'IDLE';
    } else if (workerRef.current) {
      workerRef.current.postMessage({ type: 'stop', runId: runIdRef.current });
    }
    setIsProcessing(false);
    setLastSignal(null);
    lastUiPushRef.current = 0;
    lastUiContactRef.current = { finger: false, contact: 'NO_CONTACT' };
  }, []);

  const processFrame = useCallback((imageData: ImageData, frameTimestampMs?: number, captureState?: CameraCaptureState) => {
    if (!workerRef.current || initializationState.current !== 'READY' || !isProcessingRef.current) {
      return;
    }

    // Si el Worker está ocupado, reemplazamos el pendiente por el frame más nuevo.
    // La cola queda acotada a una imagen: la interfaz nunca reproduce señal atrasada.
    if (frameInFlightRef.current) {
      pendingFrameRef.current = {
        imageData,
        timestamp: frameTimestampMs,
        captureState,
      };
      return;
    }

    postFrameRef.current?.({ imageData, timestamp: frameTimestampMs, captureState });
  }, []);

  const getRGBStats = useCallback(() => {
    return rgbStatsRef.current;
  }, []);

  const getBackpressureState = useCallback(() => {
    return backpressureStateRef.current;
  }, [backpressureStateRef]);

  const getBackpressureConfig = useCallback((): BackpressureConfig => {
    return backpressureStateRef.current.config;
  }, [backpressureStateRef]);

  const setCameraRuntimeHints = useCallback((diag: Record<string, unknown> | null | undefined) => {
    cameraHintsCacheRef.current = diag;
    // Al inicializar se enviará una sola vez, después de start.
    if (initializationState.current !== 'READY' || !isProcessingRef.current) return;
    workerRef.current?.postMessage({
      type: 'setCameraRuntimeHints',
      data: diag
    });
  }, []);

  const submitBioMindRegion = useCallback((region: number, observedAtMs: number): number | null => {
    const worker = workerRef.current;
    if (!Number.isInteger(region) || region < 0 || region > 3 || !Number.isFinite(observedAtMs) ||
        !worker || initializationState.current !== 'READY' || !isProcessingRef.current) return null;

    const requestId = ++bioMindActionRequestId.current;
    try {
      worker.postMessage({
        type: 'bioMindRegion',
        data: { requestId, region, observedAtMs },
      });
      return requestId;
    } catch (error) {
      log.error('Could not send BioMind acquisition proposal to the DSP Worker:', error);
      return null;
    }
  }, []);

  const setBackpressureConfig = useCallback((partial: Partial<BackpressureConfig>): BackpressureConfig => {
    const nextCfg = { ...backpressureStateRef.current.config, ...partial };
    saveBackpressureConfig(nextCfg);
    backpressureStateRef.current.config = nextCfg;
    
    workerRef.current?.postMessage({
      type: 'setBackpressureConfig',
      data: partial
    });
    
    return nextCfg;
  }, [backpressureStateRef]);

  const setSignalCallback = useCallback((cb: ((s: ProcessedSignal) => void) | null) => {
    realtimeCbRef.current = cb;
  }, []);

  const setProcessingGapCallback = useCallback((cb: (() => void) | null) => {
    processingGapCallbackRef.current = cb;
  }, []);

  return {
    isProcessing,
    lastSignal,
    currentStride,
    startProcessing,
    stopProcessing,
    configureAcquisitionLab,
    listenToAcquisitionLab,
    processFrame,
    getRGBStats,
    getBackpressureState,
    getBackpressureConfig,
    setBackpressureConfig,
    setCameraRuntimeHints,
    submitBioMindRegion,
    lastBioMindActionResult,
    setSignalCallback,
    setProcessingGapCallback,
  };
};

