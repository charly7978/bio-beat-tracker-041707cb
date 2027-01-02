import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFrameLoop } from '../useFrameLoop';
import { ppgPerf } from '@/utils/logger';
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
  const ctx = { drawImage: vi.fn(), getImageData: vi.fn(() => pixels) };
  const processFrame = vi.fn();
  const recover = vi.fn();
  const cameraRef = { current: { getVideoElement: () => video, getAcquisitionState: () => captureState, recoverStalledStream: recover } as unknown as CameraViewHandle };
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
    loop,
    processFrame,
    onFrameStall,
    recover,
    currentSource: () => source,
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

  it('mide dibujo y lectura sin alterar píxeles, timestamp ni contabilizar duplicados', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    ppgPerf.reset();
    const h = setup();
    try {
      h.loop.startFrameLoop();
      h.fire(1, 1, 5000);
      const pixels = h.ctx.getImageData.mock.results[0].value;
      expect(h.processFrame).toHaveBeenCalledExactlyOnceWith(pixels, 5000);
      expect(h.ctx.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 48, 48);
      expect(ppgPerf.snapshot().stages.captureDraw.n).toBe(1);
      expect(ppgPerf.snapshot().stages.captureRead.n).toBe(1);
      h.fire(2, 1, 5033);
      expect(h.ctx.getImageData).toHaveBeenCalledTimes(1);
      expect(ppgPerf.snapshot().stages.captureRead.n).toBe(1);
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); ppgPerf.reset(); }
  });

  it('no publica píxeles ni tiempos de lectura completada si getImageData falla', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    ppgPerf.reset();
    const h = setup();
    try {
      h.ctx.getImageData.mockImplementationOnce(() => { throw new Error('video teardown'); });
      h.loop.startFrameLoop();
      h.fire(1, 1, 5000);
      expect(h.processFrame).not.toHaveBeenCalled();
      expect(ppgPerf.snapshot().stages.captureRead).toBeUndefined();
      h.fire(2, 2, 5033);
      expect(h.processFrame).toHaveBeenCalledTimes(1);
      expect(ppgPerf.snapshot().stages.captureRead.n).toBe(1);
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); ppgPerf.reset(); }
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

  it('pide reabrir la cámara tras 3 s sin cuadros nuevos, nunca antes y sin repetir el cuadro viejo', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const h = setup();
    try {
      h.loop.startFrameLoop();
      h.processFrame.mockClear();
      // 1,5 s sin vídeo nuevo: se avisa el corte, todavía no se reabre.
      act(() => { vi.advanceTimersByTime(1500); });
      expect(h.onFrameStall).toHaveBeenCalledTimes(1);
      expect(h.recover).not.toHaveBeenCalled();
      // 3 s: se pide la reapertura del stream observado.
      act(() => { vi.advanceTimersByTime(1500); });
      expect(h.recover).toHaveBeenCalledTimes(1);
      expect(h.recover).toHaveBeenCalledWith(h.currentSource());
      expect(h.processFrame).not.toHaveBeenCalled();
    } finally { h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
  });

  it('un cuadro nuevo reinicia la cuenta y la app oculta no reabre la cámara', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const h = setup();
    const hidden = vi.spyOn(document, 'hidden', 'get');
    try {
      h.loop.startFrameLoop();
      act(() => { vi.advanceTimersByTime(1500); });
      // El vídeo avanza: el respaldo lo captura y la cuenta vuelve a cero.
      h.advanceVideo(1);
      act(() => { vi.advanceTimersByTime(1500); });
      act(() => { vi.advanceTimersByTime(1500); });
      expect(h.recover).not.toHaveBeenCalled();
      // Con la app oculta el navegador pausa la cámara: no es una cámara trabada.
      hidden.mockReturnValue(true);
      act(() => { vi.advanceTimersByTime(6000); });
      expect(h.recover).not.toHaveBeenCalled();
      hidden.mockReturnValue(false);
      act(() => { vi.advanceTimersByTime(1500); });
      expect(h.recover).toHaveBeenCalledTimes(1);
    } finally { hidden.mockRestore(); h.loop.stopFrameLoop(); act(() => h.root.unmount()); }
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
