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
