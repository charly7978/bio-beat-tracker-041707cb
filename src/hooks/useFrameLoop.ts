import type { CameraCaptureState } from '@/types/measurements';
import { useRef, useCallback } from 'react';
import type { CameraViewHandle } from '@/components/CameraView';
import { acceptVideoFrame, createVideoFrameIdentityState, resolveFrameClock } from '@/lib/device/frameClock';
import { getPlatform } from '@/lib/device/platform';
import { ppgPerf, logWarn } from '@/utils/logger';

interface UseFrameLoopInput {
  cameraRef: React.RefObject<CameraViewHandle>;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  ctxRef: React.MutableRefObject<CanvasRenderingContext2D | null>;
  observeFrame?: (imageData: ImageData, video: HTMLVideoElement, timestampMs: number) => void;
  processFrame: (imageData: ImageData, timestamp?: number, captureState?: CameraCaptureState) => void;
}

export function useFrameLoop({ cameraRef, canvasRef, ctxRef, processFrame, observeFrame }: UseFrameLoopInput) {
  const frameLoopRef = useRef<number | null>(null);
  const videoFrameLoopRef = useRef<number | null>(null);
  const isProcessingRef = useRef(false);
  const frameIdentityRef = useRef(createVideoFrameIdentityState());
  const generationRef = useRef(0);
  const lastRafTsRef = useRef<number>(0);
  const unsubscribeNativeRef = useRef<(() => void) | undefined>();

  const startFrameLoop = useCallback(() => {
    if (isProcessingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = ctxRef.current;
    if (!canvas || !ctx) return;
    isProcessingRef.current = true;
    const generation = ++generationRef.current;
    const spatialRecovery = getPlatform() === 'android' ||
      new URLSearchParams(window.location.search).get('ppgSpatialRecovery') === '1';
    frameIdentityRef.current = createVideoFrameIdentityState();
    lastRafTsRef.current = 0;

    const deliverFrame = (image: ImageData, video: HTMLVideoElement, timestampMs?: number, state?: CameraCaptureState) => {
      try {
        observeFrame?.(image, video, timestampMs ?? performance.now());
      } catch {
        logWarn('useFrameLoop', 'No se pudo actualizar el contorno del visor');
      }
      if (state) processFrame(image, timestampMs, state);
      else processFrame(image, timestampMs);
    };
    const camera = cameraRef.current;
    const nativeVideo = camera?.getVideoElement();
    if (nativeVideo) {
      unsubscribeNativeRef.current = camera?.subscribeNativeFrames?.(frame => {
        if (!isProcessingRef.current || generation !== generationRef.current) return;
        ppgPerf.markFrame({ presentedFrames: frame.sequence }, frame.timestampMs);
        deliverFrame(frame.image, nativeVideo, frame.timestampMs, frame.state);
      });
      if (unsubscribeNativeRef.current) return;
    }

    const captureOneFrame = (frameTimestampMs?: number, metadata?: { presentedFrames?: number; mediaTime?: number }) => {
      if (!isProcessingRef.current || generation !== generationRef.current) return;
      const video = cameraRef.current?.getVideoElement();
      if (!video || video.readyState < 2 || video.videoWidth === 0) {
        frameLoopRef.current = requestAnimationFrame(captureOneFrame);
        return;
      }
      try {
        const identity = metadata ?? {
          presentedFrames: video.getVideoPlaybackQuality?.().totalVideoFrames,
          mediaTime: video.currentTime,
        };
        if (!acceptVideoFrame(frameIdentityRef.current, identity)) {
          scheduleNext(video);
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const captureState = cameraRef.current?.getAcquisitionState?.();
        const state = captureState && (spatialRecovery ? { ...captureState, spatialRecovery } : { ...captureState });
        deliverFrame(imageData, video, frameTimestampMs, state);
      } catch {
        logWarn('useFrameLoop', 'drawImage/getImageData failed (video teardown)');
      }
      scheduleNext(video);
    };

    const scheduleNext = (video: HTMLVideoElement) => {
      if (!isProcessingRef.current || generation !== generationRef.current) return;
      const vAny = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: (now: number, metadata: VideoFrameCallbackMetadata) => void) => number;
      };
      if (typeof vAny.requestVideoFrameCallback === 'function') {
        videoFrameLoopRef.current = vAny.requestVideoFrameCallback((now, metadata) => {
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
  }, [cameraRef, canvasRef, ctxRef, processFrame, observeFrame]);

  const stopFrameLoop = useCallback(() => {
    isProcessingRef.current = false;
    generationRef.current++;
    unsubscribeNativeRef.current?.();
    unsubscribeNativeRef.current = undefined;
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

