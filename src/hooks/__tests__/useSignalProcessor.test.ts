import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSignalProcessor } from '../useSignalProcessor';

type WorkerMessage = { type: string; data?: unknown; runId?: number };

class FakePpgWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  readonly messages: WorkerMessage[] = [];
  readonly terminate = vi.fn();

  constructor() {
    fakeWorkers.push(this);
  }

  postMessage = vi.fn((message: WorkerMessage) => {
    this.messages.push(message);
    if (message.type === 'init' && autoInitializeWorkers) {
      queueMicrotask(() => this.onmessage?.({ data: { type: 'initialized' } } as MessageEvent));
    }
  });
}

const fakeWorkers: FakePpgWorker[] = [];
let autoInitializeWorkers = true;

async function flushWorkerInit(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('useSignalProcessor: continuidad del Worker DSP', () => {
  afterEach(() => {
    fakeWorkers.length = 0;
    autoInitializeWorkers = true;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('coalescea muestras de movimiento del navegador antes de enviarlas al Worker', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('Worker', FakePpgWorker);
    const FakeDeviceMotionEvent = class extends Event {
      accelerationIncludingGravity: { x: number | null; y: number | null; z: number | null } | null;
      rotationRate: { alpha: number | null; beta: number | null; gamma: number | null } | null;
      constructor(type: string, init: {
        accelerationIncludingGravity?: { x: number | null; y: number | null; z: number | null } | null;
        rotationRate?: { alpha: number | null; beta: number | null; gamma: number | null } | null;
      }) {
        super(type);
        this.accelerationIncludingGravity = init.accelerationIncludingGravity ?? null;
        this.rotationRate = init.rotationRate ?? null;
      }
    };
    vi.stubGlobal('DeviceMotionEvent', FakeDeviceMotionEvent);
    vi.useFakeTimers();

    let processor!: ReturnType<typeof useSignalProcessor>;
    function Harness() {
      processor = useSignalProcessor();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));
    try {
      act(() => processor.startProcessing());
      await flushWorkerInit();

      act(() => {
        window.dispatchEvent(new FakeDeviceMotionEvent('devicemotion', {
          accelerationIncludingGravity: { x: 0, y: 0, z: 9 },
        }));
        window.dispatchEvent(new FakeDeviceMotionEvent('devicemotion', {
          accelerationIncludingGravity: { x: 1, y: 0, z: 9 },
        }));
        vi.advanceTimersByTime(32);
      });

      const motionMessages = fakeWorkers[0].messages.filter(message => message.type === 'motion');
      expect(motionMessages).toHaveLength(1);
      expect((motionMessages[0].data as { accelerationIncludingGravity: { x: number } }).accelerationIncludingGravity.x).toBe(1);
    } finally {
      act(() => {
        processor.stopProcessing();
        root.unmount();
      });
    }
  });

  it('reconstruye el Worker después de un fallo y descarta mensajes de la instancia vieja', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('Worker', FakePpgWorker);
    vi.useFakeTimers();

    let processor!: ReturnType<typeof useSignalProcessor>;
    function Harness() {
      processor = useSignalProcessor();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));

    try {
      const signalCallback = vi.fn();
      const processingGapCallback = vi.fn();
      act(() => {
        processor.setSignalCallback(signalCallback);
        processor.setProcessingGapCallback(processingGapCallback);
        processor.startProcessing();
      });
      await flushWorkerInit();

      expect(fakeWorkers).toHaveLength(1);
      expect(fakeWorkers[0].messages.map(message => message.type)).toEqual(['init', 'start']);

      act(() => {
        fakeWorkers[0].onerror?.({ message: 'DSP crashed' } as ErrorEvent);
      });
      expect(fakeWorkers[0].terminate).toHaveBeenCalledTimes(1);
      expect(processingGapCallback).toHaveBeenCalledTimes(1);

      act(() => { vi.advanceTimersByTime(100); });
      await flushWorkerInit();

      expect(fakeWorkers).toHaveLength(2);
      expect(fakeWorkers[1].messages.map(message => message.type)).toEqual(['init', 'start']);

      act(() => {
        fakeWorkers[0].onmessage?.({
          data: {
            type: 'signalReady',
            data: { signal: { contactState: 'STALE' }, rgbStats: null, backpressureState: null },
          },
        } as MessageEvent);
      });
      expect(signalCallback).not.toHaveBeenCalled();
    } finally {
      act(() => {
        processor.stopProcessing();
        root.unmount();
      });
    }
  });

  it('recupera un Worker que queda colgado durante la inicialización', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('Worker', FakePpgWorker);
    vi.useFakeTimers();
    autoInitializeWorkers = false;

    let processor!: ReturnType<typeof useSignalProcessor>;
    function Harness() {
      processor = useSignalProcessor();
      return null;
    }

    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));

    try {
      act(() => { processor.startProcessing(); });
      expect(fakeWorkers).toHaveLength(1);

      act(() => { vi.advanceTimersByTime(5001); });
      expect(fakeWorkers[0].terminate).toHaveBeenCalledTimes(1);

      autoInitializeWorkers = true;
      act(() => { vi.advanceTimersByTime(100); });
      await flushWorkerInit();
      expect(fakeWorkers).toHaveLength(2);
      expect(fakeWorkers[1].messages.map(message => message.type)).toEqual(['init', 'start']);
    } finally {
      act(() => {
        processor.stopProcessing();
        root.unmount();
      });
    }
  });
});


describe('aislamiento de sesiones DSP', () => {
  afterEach(() => { fakeWorkers.length = 0; vi.unstubAllGlobals(); });
  it('libera el frame pendiente desde frameAck incluido en signalReady', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('Worker', FakePpgWorker);
    let processor!: ReturnType<typeof useSignalProcessor>;
    function Harness() { processor = useSignalProcessor(); return null; }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));
    try {
      act(() => processor.startProcessing());
      await flushWorkerInit();
      const worker = fakeWorkers[0];
      const runId = worker.messages.find(m => m.type === 'start')!.runId!;
      const frame = { width: 2, height: 2, data: new Uint8ClampedArray(16) } as ImageData;
      act(() => {
        processor.processFrame(frame, 100);
        processor.processFrame(frame, 133);
      });
      const count = () => worker.messages.filter(m => m.type === 'processFrame').length;
      expect(count()).toBe(1);
      act(() => worker.onmessage?.({
        data: {
          type: 'signalReady',
          runId,
          data: { signal: {}, rgbStats: null, backpressureState: null, frameAck: true },
        },
      } as MessageEvent));
      expect(count()).toBe(2);
    } finally { act(() => { processor.stopProcessing(); root.unmount(); }); }
  });
  it('un resultado o ACK anterior no modifica la nueva sesión', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('Worker', FakePpgWorker);
    let processor!: ReturnType<typeof useSignalProcessor>;
    function Harness() { processor = useSignalProcessor(); return null; }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));
    try {
      const cb = vi.fn();
      act(() => { processor.setSignalCallback(cb); processor.startProcessing(); });
      await flushWorkerInit();
      const worker = fakeWorkers[0];
      const oldRun = worker.messages.find(m => m.type === 'start')!.runId;
      act(() => { processor.stopProcessing(); processor.startProcessing(); });
      const newRun = worker.messages.filter(m => m.type === 'start').at(-1)!.runId;
      expect(newRun).not.toBe(oldRun);
      const frame = { width: 2, height: 2, data: new Uint8ClampedArray(16) } as ImageData;
      act(() => { processor.processFrame(frame, 100); processor.processFrame(frame, 133); });
      const count = () => worker.messages.filter(m => m.type === 'processFrame').length;
      const initial = count();
      act(() => {
        worker.onmessage?.({ data: { type: 'signalReady', runId: oldRun, data: { signal: {} } } } as MessageEvent);
        worker.onmessage?.({ data: { type: 'frameProcessed', runId: oldRun } } as MessageEvent);
        worker.onmessage?.({ data: { type: 'stopped', runId: oldRun } } as MessageEvent);
      });
      expect(cb).not.toHaveBeenCalled();
      expect(count()).toBe(initial);
      act(() => worker.onmessage?.({ data: { type: 'frameProcessed', runId: newRun } } as MessageEvent));
      expect(count()).toBe(initial + 1);
    } finally { act(() => { processor.stopProcessing(); root.unmount(); }); }
  });
});
