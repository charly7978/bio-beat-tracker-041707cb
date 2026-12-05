import type { CameraCaptureState } from '@/types/measurements';
import { useRef, useCallback } from 'react';
import type { CameraViewHandle } from '@/components/CameraView';
import { acceptVideoFrame, createVideoFrameIdentityState, resolveFrameClock } from '@/lib/device/frameClock';
import { ppgPerf, logWarn } from '@/utils/logger';

interface UseFrameLoopInput {
  cameraRef: React.RefObject<CameraViewHandle>;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  ctxRef: React.MutableRefObject<CanvasRenderingContext2D | null>;
  processFrame: (imageData: ImageData, timestamp?: number, captureState?: CameraCaptureState) => void;
}

export function useFrameLoop({ cameraRef, canvasRef, ctxRef, processFrame }: UseFrameLoopInput) {
  const FRAME_STALL_TIMEOUT_MS = 1500;
  const frameLoopRef = useRef<number | null>(null);
  const videoFrameLoopRef = useRef<number | null>(null);
  const frameStallTimerRef = useRef<number | null>(null);
  const isProcessingRef = useRef(false);
  const frameIdentityRef = useRef(createVideoFrameIdentityState());
  const generationRef = useRef(0);
  const lastRafTsRef = useRef<number>(0);

  const startFrameLoop = useCallback(() => {
    if (isProcessingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = ctxRef.current;
    if (!canvas || !ctx) return;
    isProcessingRef.current = true;
    const generation = ++generationRef.current;
    frameIdentityRef.current = createVideoFrameIdentityState();
    lastRafTsRef.current = 0;
    let videoCallbackToken = 0;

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

    const captureOneFrame = (frameTimestampMs?: number, metadata?: { presentedFrames?: number; mediaTime?: number }) => {
      if (!isProcessingRef.current || generation !== generationRef.current) return;
      const video = cameraRef.current?.getVideoElement();
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        frameLoopRef.current = requestAnimationFrame(captureOneFrame);
        return;
      }
      try {
        const quality = video.getVideoPlaybackQuality?.();
        const identity = metadata ?? {
          presentedFrames: quality?.totalVideoFrames,
          mediaTime: video.currentTime,
        };
        if (!acceptVideoFrame(frameIdentityRef.current, identity)) {
          scheduleNext(video);
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const captureState = cameraRef.current?.getAcquisitionState?.();
        if (captureState) processFrame(imageData, frameTimestampMs, { ...captureState });
        else processFrame(imageData, frameTimestampMs);
      } catch {
        logWarn('useFrameLoop', 'drawImage/getImageData failed (video teardown)');
      }
      scheduleNext(video);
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
          if (!hasReliableVideoIdentity(video)) {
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
          captureOneFrame(fallbackNow, fallbackIdentity);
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

    captureOneFrame(performance.now());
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

