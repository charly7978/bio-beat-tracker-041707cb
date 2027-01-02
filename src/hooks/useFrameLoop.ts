import { CAPTURE_TIMING_DEFAULTS as timing } from '@/config/signalProcessing';
import type { CameraCaptureState } from '@/types/measurements';
import { useRef, useCallback, useEffect } from 'react';
import type { CameraViewHandle } from '@/components/CameraView';
import { acceptVideoFrame, createVideoFrameIdentityState, resolveFrameClock } from '@/lib/device/frameClock';
import { ppgPerf, logWarn } from '@/utils/logger';

interface UseFrameLoopInput {
  cameraRef: React.RefObject<CameraViewHandle>;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  ctxRef: React.MutableRefObject<CanvasRenderingContext2D | null>;
  processFrame: (imageData: ImageData, timestamp?: number, captureState?: CameraCaptureState) => void;
  /** Informa al router que no llegó un cuadro nuevo; nunca entrega una muestra inventada. */
  onFrameStall?: () => void;
}

export function useFrameLoop({ cameraRef, canvasRef, ctxRef, processFrame, onFrameStall }: UseFrameLoopInput) {
  const FRAME_STALL_TIMEOUT_MS = 1500;
  const frameLoopRef = useRef<number | null>(null);
  const videoFrameLoopRef = useRef<number | null>(null);
  const frameStallTimerRef = useRef<number | null>(null);
  const isProcessingRef = useRef(false);
  const frameIdentityRef = useRef(createVideoFrameIdentityState());
  const generationRef = useRef(0);
  const lastRafTsRef = useRef<number>(0);
  // El callback puede llegar con identidad nueva en cada render del padre;
  // el bucle lee siempre la versión más reciente sin reiniciar la captura.
  const onFrameStallRef = useRef<(() => void) | undefined>(onFrameStall);
  useEffect(() => {
    onFrameStallRef.current = onFrameStall;
  });

  const startFrameLoop = useCallback(() => {
    if (isProcessingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = ctxRef.current;
    if (!canvas || !ctx) return;
    isProcessingRef.current = true;
    const generation = ++generationRef.current;
    frameIdentityRef.current = createVideoFrameIdentityState();
    lastRafTsRef.current = 0;
    let lastAcceptedFrameAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
    let videoCallbackToken = 0;
    // Un callback rVFC pertenece al elemento <video>, pero el elemento puede
    // cambiar de srcObject cuando Android reinicia la cámara. La identidad del
    // frame debe reiniciarse antes de aceptar cualquier cuadro del nuevo stream.
    let observedSource: MediaProvider | null | undefined;

    const clearStallWatchdog = () => {
      if (frameStallTimerRef.current !== null) {
        clearTimeout(frameStallTimerRef.current);
        frameStallTimerRef.current = null;
      }
    };

    // Aviso de corte al router y, si el stream publicado lleva demasiado sin un
    // cuadro nuevo con la app visible, pedido de reapertura a la cámara. Nunca
    // se repite un cuadro viejo para tapar el hueco.
    const reportStall = (now: number) => {
      if (observedSource && now - lastAcceptedFrameAt >= timing.reopenAfterMs && !document.hidden) {
        try { cameraRef.current?.recoverStalledStream?.(observedSource); } catch { /* conservar bucle */ }
      }
      try { onFrameStallRef.current?.(); } catch { /* el watchdog no debe detener el bucle */ }
    };

    const hasReliableVideoIdentity = (video: HTMLVideoElement): boolean => {
      const presentedFrames = video.getVideoPlaybackQuality?.()?.totalVideoFrames;
      return (typeof presentedFrames === 'number' && Number.isFinite(presentedFrames) && presentedFrames > 0) ||
        (Number.isFinite(video.currentTime) && video.currentTime > 0);
    };

    const syncVideoSource = (video: HTMLVideoElement): boolean => {
      const source = video.srcObject;
      if (source === observedSource) return false;
      const hadActiveSource = observedSource !== undefined && observedSource !== null;
      observedSource = source;
      // Un stream nuevo empieza su propia cuenta: no hereda el corte del anterior.
      if (source !== null) lastAcceptedFrameAt = performance.now();
      frameIdentityRef.current = createVideoFrameIdentityState();
      ++videoCallbackToken;
      clearStallWatchdog();
      if (hadActiveSource && source !== null) {
        try { onFrameStallRef.current?.(); } catch { /* el cambio de stream no debe detener la captura */ }
      }
      return true;
    };

    const captureOneFrame = (frameTimestampMs?: number, metadata?: { presentedFrames?: number; mediaTime?: number }): boolean => {
      if (!isProcessingRef.current || generation !== generationRef.current) return false;
      const video = cameraRef.current?.getVideoElement();
      if (!video) {
        frameLoopRef.current = requestAnimationFrame(captureOneFrame);
        return false;
      }
      const sourceChanged = syncVideoSource(video);
      // Quitar srcObject no obliga al elemento a perder inmediatamente
      // readyState/videoWidth. Esos píxeles son el frame viejo, nunca una nueva
      // muestra fisiológica.
      if (!video.srcObject || video.readyState < 2 || video.videoWidth === 0) {
        frameLoopRef.current = requestAnimationFrame(captureOneFrame);
        return false;
      }
      if (sourceChanged) {
        scheduleNext(video);
        return false;
      }
      try {
        const quality = video.getVideoPlaybackQuality?.();
        const identity = metadata ?? {
          presentedFrames: quality?.totalVideoFrames,
          mediaTime: video.currentTime,
        };
        if (!acceptVideoFrame(frameIdentityRef.current, identity)) {
          scheduleNext(video);
          return false;
        }
        // Medir la captura en este hilo: el singleton del Worker es independiente.
        // No usar el reloj de muestreo del sensor para medir costes de ejecución.
        const drawStart = performance.now();
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const readStart = performance.now();
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const readEnd = performance.now();
        ppgPerf.recordStage('captureDraw', readStart - drawStart);
        ppgPerf.recordStage('captureRead', readEnd - readStart);
        const captureState = cameraRef.current?.getAcquisitionState?.();
        if (captureState) processFrame(imageData, frameTimestampMs, { ...captureState });
        else processFrame(imageData, frameTimestampMs);
      } catch {
        logWarn('useFrameLoop', 'drawImage/getImageData failed (video teardown)');
        scheduleNext(video);
        return false;
      }
      lastAcceptedFrameAt = performance.now();
      scheduleNext(video);
      return true;
    };

    const scheduleNext = (video: HTMLVideoElement) => {
      if (!isProcessingRef.current || generation !== generationRef.current) return;
      const vAny = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: (now: number, metadata: VideoFrameCallbackMetadata) => void) => number;
        cancelVideoFrameCallback?: (handle: number) => void;
      };
      if (typeof vAny.requestVideoFrameCallback === 'function') {
        const callbackToken = ++videoCallbackToken;
        videoFrameLoopRef.current = vAny.requestVideoFrameCallback((now, metadata) => {
          if (callbackToken !== videoCallbackToken) return;
          clearStallWatchdog();
          if (!isProcessingRef.current || generation !== generationRef.current) return;
          // Timestamp de sub-frame por hardware: `captureTime` es el instante real
          // de captura del sensor y `presentationTime` el de entrega a composición
          // (misma base monótona que performance.now(), precisión de µs). `now` es
          // el despacho del callback en el event loop y arrastra su jitter a la fs
          // estimada y a los RR. `resolveFrameClock` elige el reloj más fiel con
          // guarda de base temporal y cae a `now` solo si el UA no informa nada.
          const clock = resolveFrameClock(metadata, now, performance.now());
          ppgPerf.markFrame(metadata, clock.timestamp);
          captureOneFrame(clock.timestamp, metadata);
        });

        clearStallWatchdog();
        frameStallTimerRef.current = window.setTimeout(() => {
          if (!isProcessingRef.current || generation !== generationRef.current) return;

          // Invalidate the callback even on browsers that do not implement
          // cancelVideoFrameCallback; a late callback then becomes harmless.
          ++videoCallbackToken;
          if (videoFrameLoopRef.current !== null && typeof vAny.cancelVideoFrameCallback === 'function') {
            vAny.cancelVideoFrameCallback(videoFrameLoopRef.current);
          }
          videoFrameLoopRef.current = null;

          // Do not turn a frozen video frame into a repeated physiological
          // sample. The fallback is allowed only when the browser exposes a
          // new video identity that rVFC failed to deliver.
          if (video.readyState < 2 || video.videoWidth <= 0 || !hasReliableVideoIdentity(video)) {
            reportStall(performance.now());
            scheduleNext(video);
            return;
          }

          const fallbackNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
          ppgPerf.markFrame(undefined, fallbackNow);
          const quality = video.getVideoPlaybackQuality?.();
          const fallbackIdentity = {
            presentedFrames: quality?.totalVideoFrames,
            mediaTime: video.currentTime,
          };
          const captured = captureOneFrame(fallbackNow, fallbackIdentity);
          if (!captured) reportStall(fallbackNow);
        }, FRAME_STALL_TIMEOUT_MS);
      } else {
        const tick = (ts: number) => {
          if (!isProcessingRef.current || generation !== generationRef.current) return;
          if (ts - lastRafTsRef.current < 28) {
            frameLoopRef.current = requestAnimationFrame(tick);
            return;
          }
          lastRafTsRef.current = ts;
          ppgPerf.markFrame(undefined, ts);
          const captured = captureOneFrame(ts);
          if (captured) {
            lastAcceptedFrameAt = ts;
            lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
          } else if (
            ts - lastAcceptedFrameAt >= FRAME_STALL_TIMEOUT_MS &&
            ts - lastStallNotifiedAt >= FRAME_STALL_TIMEOUT_MS
          ) {
            lastStallNotifiedAt = ts;
            reportStall(ts);
          }
        };
        frameLoopRef.current = requestAnimationFrame(tick);
      }
    };

    const initialTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (captureOneFrame(initialTimestamp)) lastAcceptedFrameAt = initialTimestamp;
  }, [cameraRef, canvasRef, ctxRef, processFrame]);

  const stopFrameLoop = useCallback(() => {
    isProcessingRef.current = false;
    generationRef.current++;
    if (frameStallTimerRef.current !== null) {
      clearTimeout(frameStallTimerRef.current);
      frameStallTimerRef.current = null;
    }
    const video = cameraRef.current?.getVideoElement() as (HTMLVideoElement & { cancelVideoFrameCallback?: (handle: number) => void }) | null;
    if (videoFrameLoopRef.current !== null && typeof video?.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(videoFrameLoopRef.current);
      videoFrameLoopRef.current = null;
    }
    if (frameLoopRef.current) {
      cancelAnimationFrame(frameLoopRef.current);
      frameLoopRef.current = null;
    }
  }, [cameraRef]);

  return { startFrameLoop, stopFrameLoop, isProcessingRef };
}

