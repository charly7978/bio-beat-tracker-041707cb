import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFrameLoop } from '../useFrameLoop';
import { getFingerPreviewCanvas, getFingerPreviewCaptureTime } from '@/lib/ui/fingerSilhouetteTracker';
import type { CameraViewHandle } from '@/components/CameraView';

function setup(
  captureState?: { revision: number; settling: boolean },
  onFrameStall = vi.fn(),
) {
  let handle = 0;
  let presentedFrames = 0;
  const callbacks = new Map<number, VideoFrameRequestCallback>();
  let source: MediaStream | null = {} as MediaStream;
  const video = {
    readyState: 2, videoWidth: 48, currentTime: 0,
    get srcObject() { return source; },
    getVideoPlaybackQuality: () => ({ totalVideoFrames: presentedFrames }),
    requestVideoFrameCallback: (cb: VideoFrameRequestCallback) => { callbacks.set(++handle, cb); return handle; },
    cancelVideoFrameCallback: vi.fn(),
  };
  const pixels = { data: new Uint8ClampedArray(48 * 48 * 4), width: 48, height: 48 } as ImageData;
  const ctx = { drawImage: vi.fn(), putImageData: vi.fn(), getImageData: () => pixels };
  const processFrame = vi.fn();
  const cameraRef = { current: { getVideoElement: () => video, getAcquisitionState: () => captureState } as unknown as CameraViewHandle };
  const canvasRef = { current: { width: 48, height: 48 } as HTMLCanvasElement };
  const ctxRef = { current: ctx as unknown as CanvasRenderingContext2D };
  let loop!: ReturnType<typeof useFrameLoop>;
  function Harness() { loop = useFrameLoop({ cameraRef, canvasRef, ctxRef, processFrame, onFrameStall }); return null; }
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Harness)));
  const fire = (id: number, frame: number, time: number) => callbacks.get(id)!(time, {
    presentedFrames: frame, mediaTime: 0, presentationTime: time,
  } as VideoFrameCallbackMetadata);
  return {
    loop, cameraRef, pixels,
    processFrame,
    onFrameStall,
    ctx,
    callbacks,
    fire,
    root,
    advanceVideo: (frame: number) => {
      presentedFrames = frame;
      video.currentTime = frame / 30;
    },
    replaceSource: (next: MediaStream | null) => { source = next; },
  };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('useFrameLoop: cuadros del sensor y ciclos de captura', () => {
  it('comparte una sola presentación Camera2 con la guía y entrega al DSP los píxeles y el reloj originales', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tick!: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { tick = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const h = setup();
    const video = h.cameraRef.current.getVideoElement()!;
    Object.assign(video, { videoHeight: 48 });
    const surface = document.createElement('canvas');
    const present = vi.fn(() => surface);
    const state = { revision: 1, settling: true };
    const frame = { image: h.pixels, timestamp: 1234, state, present };
    h.cameraRef.current.isNativeAcquisition = () => true;
    h.cameraRef.current.takeNativeFrame = () => frame;
    try {
      h.loop.startFrameLoop();
      tick(1267); // Una segunda entrega con la misma marca no es una muestra nueva.
      expect(present).toHaveBeenCalledTimes(1);
      expect(h.ctx.putImageData).not.toHaveBeenCalled();
      expect(getFingerPreviewCanvas(video, performance.now())).toBe(surface);
      expect(getFingerPreviewCaptureTime(video, performance.now())).toBe(1234);
      expect(h.processFrame).toHaveBeenCalledTimes(1);
      expect(h.processFrame).toHaveBeenCalledWith(h.pixels, 1234, state);
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('conserva muestras nuevas con píxeles idénticos y omite sólo la misma identidad', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const h = setup();
    try {
      h.loop.startFrameLoop();
      h.processFrame.mockClear();
      for (let i = 1; i <= 90; i++) h.fire(i, i, 10_000 + i * 33);
      expect(h.processFrame).toHaveBeenCalledTimes(90);
      h.fire(91, 90, 13_003);
      expect(h.processFrame).toHaveBeenCalledTimes(90);
      h.fire(92, 91, 13_036);
      expect(h.processFrame).toHaveBeenLastCalledWith(expect.objectContaining({ width: 48 }), 13_036);
      expect(h.processFrame).toHaveBeenCalledTimes(91);
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('asocia la revisión ISP al cuadro y conserva su snapshot', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const state = { revision: 2, settling: true };
    const h = setup(state);
    try {
      h.loop.startFrameLoop(); h.processFrame.mockClear();
      h.fire(1, 1, 5000);
      state.revision = 3; state.settling = false;
      expect(h.processFrame.mock.calls[0][2]).toEqual({ revision: 2, settling: true });
      h.fire(2, 2, 5033);
      expect(h.processFrame.mock.calls[1][2]).toEqual({ revision: 3, settling: false });
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('un callback antiguo no procesa ni crea otro bucle después de reiniciar', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const h = setup();
    try {
      h.loop.startFrameLoop();
      const stale = h.callbacks.get(1)!;
      h.loop.stopFrameLoop();
      h.loop.startFrameLoop();
      h.processFrame.mockClear();
      const before = h.callbacks.size;
      stale(5000, { presentedFrames: 1, presentationTime: 5000 } as VideoFrameCallbackMetadata);
      expect(h.processFrame).not.toHaveBeenCalled();
      expect(h.callbacks.size).toBe(before);
      h.fire(2, 1, 5033);
      expect(h.processFrame).toHaveBeenCalledTimes(1);
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('recupera un callback rVFC estancado solo cuando el vídeo avanzó', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const h = setup();
    try {
      h.loop.startFrameLoop();
      h.processFrame.mockClear();
      h.advanceVideo(1);
      act(() => { vi.advanceTimersByTime(1500); });
      expect(h.processFrame).toHaveBeenCalledTimes(1);
      expect(h.onFrameStall).not.toHaveBeenCalled();

      // Un frame idéntico no se vuelve a publicar como una segunda muestra.
      act(() => { vi.advanceTimersByTime(1500); });
      expect(h.processFrame).toHaveBeenCalledTimes(1);
      expect(h.onFrameStall).toHaveBeenCalledTimes(1);
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('sigue el vídeo sin rVFC, retoma el reloj del sensor y reabre sólo si deja de avanzar', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const h = setup();
    const recover = vi.fn();
    h.cameraRef.current.recoverStalledStream = recover;
    try {
      h.loop.startFrameLoop();
      for (let i = 1; i <= 30; i++) {
        h.advanceVideo(i);
        vi.advanceTimersByTime(i === 1 ? 180 : 32);
      }
      expect(h.processFrame).toHaveBeenCalledTimes(30);
      h.fire(1, 30, performance.now());
      expect(h.processFrame).toHaveBeenCalledTimes(30);
      vi.advanceTimersByTime(33);
      h.fire(31, 31, performance.now());
      expect(h.processFrame).toHaveBeenCalledTimes(31);
      vi.advanceTimersByTime(2000);
      expect(recover).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1200);
      expect(recover).toHaveBeenCalledTimes(1);
      expect(h.processFrame).toHaveBeenCalledTimes(31);
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('descarta el frame viejo al cambiar de stream y retoma con identidad nueva', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const h = setup();
    try {
      h.loop.startFrameLoop();
      h.processFrame.mockClear();
      h.fire(1, 1, 10_000);
      expect(h.processFrame).toHaveBeenCalledTimes(1);

      h.replaceSource({} as MediaStream);
      h.fire(2, 1, 10_033);
      expect(h.processFrame).toHaveBeenCalledTimes(1);
      expect(h.onFrameStall).toHaveBeenCalledTimes(1);

      h.fire(3, 2, 10_066);
      expect(h.processFrame).toHaveBeenCalledTimes(2);
      expect(h.processFrame.mock.calls[1][2]).toEqual({ revision: 0, settling: false, streamGeneration: 1 });
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('conserva la identidad de startFrameLoop aunque onFrameStall se recree por render', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const ctx = { drawImage: vi.fn(), getImageData: vi.fn() };
    const video = { readyState: 2, videoWidth: 1, currentTime: 0, srcObject: null };
    const cameraRef = { current: { getVideoElement: () => video } as unknown as CameraViewHandle };
    const canvasRef = { current: { width: 1, height: 1 } as HTMLCanvasElement };
    const ctxRef = { current: ctx as unknown as CanvasRenderingContext2D };
    const processFrame = vi.fn();
    let loop!: ReturnType<typeof useFrameLoop>;
    // El padre puede entregar un callback nuevo en cada render; el bucle no
    // debe propagar esa inestabilidad a los efectos que poseen hardware.
    function Harness() {
      loop = useFrameLoop({ cameraRef, canvasRef, ctxRef, processFrame, onFrameStall: () => undefined });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      act(() => root.render(createElement(Harness)));
      const first = loop.startFrameLoop;
      act(() => root.render(createElement(Harness)));
      act(() => root.render(createElement(Harness)));
      expect(loop.startFrameLoop).toBe(first);
    } finally { act(() => root.unmount()); }
  });

  it('no procesa el último píxel cuando el stream queda desconectado', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const h = setup();
    try {
      h.loop.startFrameLoop();
      h.processFrame.mockClear();
      h.replaceSource(null);
      h.fire(1, 1, 10_000);
      expect(h.processFrame).not.toHaveBeenCalled();
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });
});
