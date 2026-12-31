import type { CameraCaptureState } from '@/types/measurements';
import { useRef, useCallback, useEffect } from 'react';
import type { CameraViewHandle } from '@/components/CameraView';
import { acceptVideoFrame, createVideoFrameIdentityState, resolveFrameClock } from '@/lib/device/frameClock';
import { ppgPerf, logWarn } from '@/utils/logger';
import { getMonotonicNow } from '@/utils/time';
import { publishFingerPreviewFrame, clearFingerPreviewFrame } from '@/lib/ui/fingerSilhouetteTracker';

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
  const unsubscribeNative = useRef<(() => void) | null>(null);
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
    let lastAcceptedFrameAt = getMonotonicNow();
    let lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
    let videoCallbackToken = 0;
    // Un callback rVFC pertenece al elemento <video>, pero el elemento puede
    // cambiar de srcObject cuando Android reinicia la cámara. La identidad del
    // frame debe reiniciarse antes de aceptar cualquier cuadro del nuevo stream.
    let observedSource: MediaProvider | null | undefined;
    let observedVideo: HTMLVideoElement | null = null;
    let streamGeneration = 0;
    let everHadSource = false;
    let lastAcceptedTimestamp = 0;

    const clearStallWatchdog = () => {
      if (frameStallTimerRef.current !== null) {
        clearTimeout(frameStallTimerRef.current);
        frameStallTimerRef.current = null;
      }
    };

    const hasReliableVideoIdentity = (video: HTMLVideoElement): boolean => {
      const presentedFrames = video.getVideoPlaybackQuality?.()?.totalVideoFrames;
      return (typeof presentedFrames === 'number' && Number.isFinite(presentedFrames) && presentedFrames > 0) ||
        (Number.isFinite(video.currentTime) && video.currentTime > 0);
    };

    const syncVideoSource = (video: HTMLVideoElement): boolean => {
      const source = video.srcObject;
      if (source === observedSource && video === observedVideo) return false;
      if (observedVideo) clearFingerPreviewFrame(observedVideo);
      clearFingerPreviewFrame(video);
      const replacing = source !== null && everHadSource;
      if (source !== null) { if (replacing) streamGeneration++; everHadSource = true; }
      observedVideo = video;
      observedSource = source;
      frameIdentityRef.current = createVideoFrameIdentityState();
      ++videoCallbackToken;
      clearStallWatchdog();
      if (replacing) {
        try { onFrameStallRef.current?.(); } catch { /* el cambio de stream no debe detener la captura */ }
      }
      return true;
    };

    // La guía no necesita más de ~30 cuadros/s; el DSP recibe todos.
    const PREVIEW_MIN_INTERVAL_MS = 30;
    let lastPreviewAt = Number.NEGATIVE_INFINITY;
    const noteStall = () => {
      const now = getMonotonicNow();
      if (now - lastAcceptedFrameAt < FRAME_STALL_TIMEOUT_MS || now - lastStallNotifiedAt < FRAME_STALL_TIMEOUT_MS) return;
      lastStallNotifiedAt = now;
      try { onFrameStallRef.current?.(); } catch { /* conservar bucle */ }
    };

    // El visor es opcional. Un fallo gráfico no debe descartar píxeles válidos.
    const preview = (video: HTMLVideoElement, image: ImageData, surface: HTMLCanvasElement, timestamp: number) => {
      const now = getMonotonicNow();
      if (now - lastPreviewAt < PREVIEW_MIN_INTERVAL_MS) return;
      lastPreviewAt = now;
      try {
        publishFingerPreviewFrame(video, image, now, surface, timestamp);
      } catch {
        clearFingerPreviewFrame(video);
      }
    };

    const consumeNative = (): boolean => {
      if (!isProcessingRef.current || generation !== generationRef.current) return false;
      const camera = cameraRef.current;
      if (!camera?.isNativeAcquisition?.()) return false;
      const video = camera.getVideoElement();
      if (video) syncVideoSource(video);
      const frame = camera.takeNativeFrame?.();
      if (!frame || !Number.isFinite(frame.timestamp) || frame.timestamp <= lastAcceptedTimestamp) {
        noteStall();
        return false;
      }
      if (video) preview(video, frame.image, frame.surface, frame.timestamp);
      try {
        processFrame(frame.image, frame.timestamp, frame.state);
      } catch {
        noteStall();
        return false;
      }
      lastAcceptedTimestamp = frame.timestamp;
      lastAcceptedFrameAt = getMonotonicNow();
      lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
      return true;
    };

    const captureOneFrame = (
      frameTimestampMs?: number,
      metadata?: { presentedFrames?: number; mediaTime?: number },
      fromVideoCallback = false,
    ): boolean => {
      if (!isProcessingRef.current || generation !== generationRef.current) return false;
      const video = cameraRef.current?.getVideoElement();
      if (cameraRef.current?.isNativeAcquisition?.()) {
        // En adquisición nativa (Camera2 Android) los cuadros llegan por push
        // mediante subscribeNativeFrames. No girar rAF a 60 Hz compitiendo con
        // el hilo principal y el decodificador YUV: agendar un único rAF de
        // arranque y usar un respaldo lento para cambios de cámara.
        const accepted = consumeNative();
        if (frameLoopRef.current === null) {
          frameLoopRef.current = requestAnimationFrame(() => {
            if (!isProcessingRef.current || generation !== generationRef.current) return;
            frameLoopRef.current = null;
            consumeNative();
          });
        }
        clearStallWatchdog();
        frameStallTimerRef.current = window.setTimeout(() => {
          if (!isProcessingRef.current || generation !== generationRef.current) return;
          captureOneFrame(getMonotonicNow());
        }, 250);
        return accepted;
      }
      if (!video) {
        noteStall();
        frameLoopRef.current = requestAnimationFrame(ts => captureOneFrame(ts));
        return false;
      }
      const sourceChanged = syncVideoSource(video);
      // Quitar srcObject no obliga al elemento a perder inmediatamente
      // readyState/videoWidth. Esos píxeles son el frame viejo, nunca una nueva
      // muestra fisiológica.
      if (!video.srcObject || video.readyState < 2 || video.videoWidth === 0) {
        noteStall();
        frameLoopRef.current = requestAnimationFrame(ts => captureOneFrame(ts));
        return false;
      }
      if (sourceChanged) {
        scheduleNext(video);
        return false;
      }
      try {
        const quality = metadata ? undefined : video.getVideoPlaybackQuality?.();
        const identity = metadata ?? {
          presentedFrames: quality?.totalVideoFrames,
          mediaTime: video.currentTime,
        };
        if (!acceptVideoFrame(frameIdentityRef.current, identity, fromVideoCallback)) {
          noteStall();
          scheduleNext(video);
          return false;
        }
        const timestamp = frameTimestampMs ?? getMonotonicNow();
        if (!Number.isFinite(timestamp) || timestamp <= lastAcceptedTimestamp) {
          noteStall(); scheduleNext(video); return false;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        // Copia reducida para la guía antes de transferir el cuadro al DSP.
        preview(video, imageData, canvas, timestamp);
        const captureState = cameraRef.current?.getAcquisitionState?.();
        if (streamGeneration > 0) processFrame(imageData, timestamp, { revision: 0, settling: false, ...captureState, streamGeneration });
        else if (captureState) processFrame(imageData, timestamp, { ...captureState });
        else processFrame(imageData, timestamp);
        lastAcceptedTimestamp = timestamp;
        lastAcceptedFrameAt = getMonotonicNow();
        lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
      } catch {
        clearFingerPreviewFrame(video);
        noteStall();
        logWarn('useFrameLoop', 'drawImage/getImageData failed (video teardown)');
        scheduleNext(video);
        return false;
      }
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
          if (callbackToken !== videoCallbackToken || !isProcessingRef.current || generation !== generationRef.current) return;
          clearStallWatchdog();
          // Timestamp de sub-frame por hardware: `captureTime` es el instante real
          // de captura del sensor y `presentationTime` el de entrega a composición
          // (misma base monótona que performance.now(), precisión de µs). `now` es
          // el despacho del callback en el event loop y arrastra su jitter a la fs
          // estimada y a los RR. `resolveFrameClock` elige el reloj más fiel con
          // guarda de base temporal y cae a `now` solo si el UA no informa nada.
          const clock = resolveFrameClock(metadata, now, performance.now());
          ppgPerf.markFrame(metadata, clock.timestamp);
          captureOneFrame(clock.timestamp, metadata, true);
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
            noteStall();
            scheduleNext(video);
            return;
          }

          const fallbackNow = getMonotonicNow();
          ppgPerf.markFrame(undefined, fallbackNow);
          const quality = video.getVideoPlaybackQuality?.();
          const fallbackIdentity = {
            presentedFrames: quality?.totalVideoFrames,
            mediaTime: video.currentTime,
          };
          const captured = captureOneFrame(fallbackNow, fallbackIdentity);
          if (!captured) noteStall();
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
          captureOneFrame(ts);
        };
        frameLoopRef.current = requestAnimationFrame(tick);
      }
    };

    unsubscribeNative.current = cameraRef.current?.subscribeNativeFrames?.(consumeNative) ?? null;
    const initialTimestamp = getMonotonicNow();
    if (captureOneFrame(initialTimestamp)) lastAcceptedFrameAt = initialTimestamp;
  }, [cameraRef, canvasRef, ctxRef, processFrame]);

  const stopFrameLoop = useCallback(() => {
    isProcessingRef.current = false;
    generationRef.current++;
    unsubscribeNative.current?.();
    unsubscribeNative.current = null;
    if (frameStallTimerRef.current !== null) {
      clearTimeout(frameStallTimerRef.current);
      frameStallTimerRef.current = null;
    }
    const video = cameraRef.current?.getVideoElement() as (HTMLVideoElement & { cancelVideoFrameCallback?: (handle: number) => void }) | null;
    if (video) clearFingerPreviewFrame(video);
    if (videoFrameLoopRef.current !== null && typeof video?.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(videoFrameLoopRef.current);
      videoFrameLoopRef.current = null;
    }
    if (frameLoopRef.current !== null) {
      cancelAnimationFrame(frameLoopRef.current);
      frameLoopRef.current = null;
    }
  }, [cameraRef]);

  useEffect(() => () => stopFrameLoop(), [stopFrameLoop]);

  return { startFrameLoop, stopFrameLoop, isProcessingRef };
}

