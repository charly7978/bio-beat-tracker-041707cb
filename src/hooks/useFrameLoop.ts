import { CAPTURE_TIMING_DEFAULTS as timing } from '@/config/signalProcessing';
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
  const frameLoopRef = useRef<number | null>(null);
  const videoFrameLoopRef = useRef<number | null>(null);
  const frameStallTimerRef = useRef<number | null>(null);
  const isProcessingRef = useRef(false);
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
    let frameIdentity = createVideoFrameIdentityState();
    lastRafTsRef.current = 0;
    let lastAcceptedFrameAt = getMonotonicNow();
    let lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
    let videoCallbackToken = 0;
    let usingBackup = false;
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

    const syncVideoSource = (video: HTMLVideoElement): boolean => {
      const source = video.srcObject;
      if (source === observedSource && video === observedVideo) return false;
      if (observedVideo) clearFingerPreviewFrame(observedVideo);
      clearFingerPreviewFrame(video);
      const replacing = source !== null && everHadSource;
      if (source !== null) { if (replacing) streamGeneration++; everHadSource = true; }
      observedVideo = video;
      observedSource = source;
      usingBackup = false;
      if (source !== null) {
        lastAcceptedFrameAt = getMonotonicNow();
        lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
      }
      frameIdentity = createVideoFrameIdentityState();
      ++videoCallbackToken;
      clearStallWatchdog();
      if (replacing) {
        try { onFrameStallRef.current?.(); } catch { /* el cambio de stream no debe detener la captura */ }
      }
      return true;
    };

    const noteStall = () => {
      const now = getMonotonicNow();
      if (now - lastAcceptedFrameAt < timing.stallNoticeMs || now - lastStallNotifiedAt < timing.stallNoticeMs) return;
      lastStallNotifiedAt = now;
      if (observedSource && now - lastAcceptedFrameAt >= timing.reopenAfterMs && !document.hidden) {
        cameraRef.current?.recoverStalledStream?.(observedSource);
      }
      try { onFrameStallRef.current?.(); } catch { /* conservar bucle */ }
    };

    const captureOneFrame = (
      frameTimestampMs?: number,
      metadata?: { presentedFrames?: number; mediaTime?: number },
      fromVideoCallback = false,
    ): boolean => {
      if (!isProcessingRef.current || generation !== generationRef.current) return false;
      const video = cameraRef.current?.getVideoElement();
      if (cameraRef.current?.isNativeAcquisition?.()) {
        const frame = cameraRef.current.takeNativeFrame?.();
        if (video) syncVideoSource(video);
        const accepted = frame && Number.isFinite(frame.timestamp) && frame.timestamp > lastAcceptedTimestamp;
        if (accepted) {
          if (video) {
            try {
              const preview = frame.present(frame.image);
              publishFingerPreviewFrame(video, frame.image, getMonotonicNow(), preview, frame.timestamp);
            } catch {
              // Un fallo del visor no descarta una observación Camera2 válida.
              clearFingerPreviewFrame(video);
            }
          }
          try {
            processFrame(frame.image, frame.timestamp, frame.state);
            lastAcceptedTimestamp = frame.timestamp;
            lastAcceptedFrameAt = getMonotonicNow();
            lastStallNotifiedAt = Number.NEGATIVE_INFINITY;
          } catch { noteStall(); }
        } else noteStall();
        frameLoopRef.current = requestAnimationFrame(ts => captureOneFrame(ts));
        return !!accepted;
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
        if (!acceptVideoFrame(frameIdentity, identity, fromVideoCallback)) {
          noteStall();
          scheduleNext(video);
          return false;
        }
        const timestamp = frameTimestampMs ?? getMonotonicNow();
        if (!Number.isFinite(timestamp) || timestamp <= lastAcceptedTimestamp) {
          noteStall(); scheduleNext(video); return false;
        }
        const endCapture = ppgPerf.start('capture');
        let imageData: ImageData;
        try {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        } finally {
          endCapture();
        }
        // Copia reducida para la guía antes de transferir el cuadro al DSP.
        publishFingerPreviewFrame(video, imageData, getMonotonicNow(), canvas, timestamp);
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
          usingBackup = false;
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
        // Si el compositor deja de avisar, seguir el contador de cuadros
        // decodificados. currentTime por sí solo puede avanzar con vídeo fijo.
        const probe = () => {
          if (!isProcessingRef.current || generation !== generationRef.current || callbackToken !== videoCallbackToken) return;
          if (video.srcObject !== observedSource) {
            captureOneFrame();
            return;
          }
          const quality = video.getVideoPlaybackQuality?.();
          const count = quality ? quality.totalVideoFrames - (quality.droppedVideoFrames || 0) : 0;
          const previous = frameIdentity.source === 'presented' ? frameIdentity.value : null;
          if (video.readyState >= 2 && video.videoWidth > 0 && Number.isFinite(count) && count > (previous ?? 0)) {
            ++videoCallbackToken;
            if (videoFrameLoopRef.current !== null) vAny.cancelVideoFrameCallback?.(videoFrameLoopRef.current);
            videoFrameLoopRef.current = null;
            usingBackup = true;
            const now = getMonotonicNow();
            ppgPerf.markFrame(undefined, now);
            captureOneFrame(now, { presentedFrames: count });
            return;
          }
          noteStall();
          // Mantener pendiente el callback real, incluso en cámaras lentas.
          frameStallTimerRef.current = window.setTimeout(probe, timing.backupPollMs);
        };
        frameStallTimerRef.current = window.setTimeout(probe, usingBackup ? timing.backupPollMs : timing.videoCallbackGraceMs);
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

    captureOneFrame(getMonotonicNow());
  }, [cameraRef, canvasRef, ctxRef, processFrame]);

  const stopFrameLoop = useCallback(() => {
    isProcessingRef.current = false;
    generationRef.current++;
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

