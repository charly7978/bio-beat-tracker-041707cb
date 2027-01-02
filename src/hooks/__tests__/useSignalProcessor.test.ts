import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSignalProcessor } from '../useSignalProcessor';

type WorkerMessage = { type: string; data?: unknown };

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

  it('entrega la señal antes de enviar el cuadro pendiente, incluso si el consumidor falla', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('Worker', FakePpgWorker);
    let processor!: ReturnType<typeof useSignalProcessor>;
    function Harness() { processor = useSignalProcessor(); return null; }
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Harness)));
    try {
      const order: string[] = [];
      const callback = vi.fn(() => { order.push('signal'); throw new Error('consumer failure'); });
      act(() => { processor.setSignalCallback(callback); processor.startProcessing(); });
      await flushWorkerInit();
      const worker = fakeWorkers[0];
      const first = { data: new Uint8ClampedArray(4) } as ImageData;
      const latest = { data: new Uint8ClampedArray(4) } as ImageData;
      act(() => {
        processor.processFrame(first, 100);
        processor.processFrame(latest, 200);
      });
      expect(worker.messages.filter(message => message.type === 'processFrame')).toHaveLength(1);
      const signal = { timestamp: 100, rawValue: 0.25, contactState: 'STABLE_CONTACT', fingerDetected: true };
      worker.postMessage.mockImplementation(message => { worker.messages.push(message); order.push(message.type); });
      act(() => {
        worker.onmessage?.({ data: { type: 'frameProcessed', data: {
          result: { signal, rgbStats: null, backpressureState: null },
        } } } as MessageEvent);
      });
      expect(callback).toHaveBeenCalledExactlyOnceWith(signal);
      expect(order).toEqual(['signal', 'processFrame']);
      expect(processor.lastSignal).toEqual(signal);
      expect(worker.messages.filter(message => message.type === 'processFrame')).toHaveLength(2);
    } finally { act(() => { processor.stopProcessing(); root.unmount(); }); }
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
