import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSignalProcessor } from '../useSignalProcessor';

type WorkerMessage = { type: string; data?: Record<string, unknown> };

class TestWorker {
  static instances: TestWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly messages: WorkerMessage[] = [];
  constructor() { TestWorker.instances.push(this); }
  postMessage(message: WorkerMessage): void { this.messages.push(message); }
  terminate(): void { /* tarea abandonada al desmontar */ }
  reply(type: string, data: Record<string, unknown> = {}): void {
    this.onmessage?.({ data: { type, data } } as MessageEvent);
  }
  messagesOf(type: string): WorkerMessage[] {
    return this.messages.filter(m => m.type === type);
  }
}

function mountProcessor() {
  let active!: ReturnType<typeof useSignalProcessor>;
  const root = createRoot(document.createElement('div'));
  function App() { active = useSignalProcessor(); return null; }
  act(() => root.render(createElement(App)));
  const worker = TestWorker.instances.at(-1)!;
  return { get api() { return active; }, worker, root };
}

function signal() {
  return { fingerDetected: true, contactState: 'STABLE_CONTACT',
    timestamp: 1000, quality: 80, filteredValue: 0.2 };
}

function frame(): ImageData {
  return { data: new Uint8ClampedArray(16), width: 2, height: 2 } as ImageData;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Worker', TestWorker);
  TestWorker.instances = [];
});
afterEach(() => vi.unstubAllGlobals());

describe('useSignalProcessor — primera sesión, pérdida y reinicio', () => {
  it('iniciar antes de que el Worker esté listo se ejecuta al recibir initialized', () => {
    const h = mountProcessor();
    try {
      act(() => h.api.startProcessing());
      expect(h.worker.messagesOf('start')).toHaveLength(0);
      act(() => h.worker.reply('initialized'));
      expect(h.worker.messagesOf('start')).toHaveLength(1);
      expect(h.worker.messagesOf('start')[0]?.data?.session).toBe(1);
    } finally { act(() => h.root.unmount()); }
  });

  it('Resetear e iniciar enseguida no heredan señales ni ACK de la sesión anterior', () => {
    const h = mountProcessor();
    const onSignal = vi.fn();
    try {
      act(() => h.worker.reply('initialized'));
      act(() => h.api.setSignalCallback(onSignal));
      act(() => h.api.startProcessing());
      const firstSession = h.worker.messagesOf('start')[0]!.data!.session as number;
      act(() => h.api.processFrame(frame(), 1000));
      expect(h.worker.messagesOf('processFrame').at(-1)?.data?.session).toBe(firstSession);

      // Un doble comando en el mismo tick era dependiente del state viejo React.
      act(() => { h.api.stopProcessing(); h.api.startProcessing(); });
      const secondSession = h.worker.messagesOf('start').at(-1)!.data!.session as number;
      expect(secondSession).toBeGreaterThan(firstSession);
      expect(h.worker.messagesOf('start')).toHaveLength(2);

      // El Worker aún puede despachar la respuesta del frame anterior.
      act(() => h.worker.reply('signalReady', { signal: signal(), session: firstSession }));
      expect(onSignal).not.toHaveBeenCalled();
      act(() => h.api.processFrame(frame(), 1033));
      expect(h.worker.messagesOf('processFrame').at(-1)?.data?.session).toBe(secondSession);
      expect(h.worker.messagesOf('processFrame')).toHaveLength(2);

      // ACK y STOP antiguos no liberan ni invalidan el nuevo frame en vuelo.
      act(() => h.worker.reply('frameProcessed', { session: firstSession }));
      act(() => h.worker.reply('stopped', { session: firstSession + 1 }));
      act(() => h.api.processFrame(frame(), 1066));
      expect(h.worker.messagesOf('processFrame')).toHaveLength(2);

      act(() => h.worker.reply('signalReady', { signal: signal(), session: secondSession }));
      expect(onSignal).toHaveBeenCalledTimes(1);
      act(() => h.worker.reply('frameProcessed', { session: secondSession }));
      expect(h.worker.messagesOf('processFrame')).toHaveLength(3);
      expect(h.worker.messagesOf('processFrame').at(-1)?.data?.session).toBe(secondSession);
    } finally { act(() => h.root.unmount()); }
  });

  it('después de Detener ignora respuestas tardías del Worker', () => {
    const h = mountProcessor();
    const onSignal = vi.fn();
    try {
      act(() => h.worker.reply('initialized'));
      act(() => h.api.setSignalCallback(onSignal));
      act(() => h.api.startProcessing());
      const session = h.worker.messagesOf('start')[0]!.data!.session as number;
      act(() => h.api.stopProcessing());
      act(() => h.worker.reply('signalReady', { signal: signal(), session }));
      expect(onSignal).not.toHaveBeenCalled();
      expect(h.api.lastSignal).toBeNull();
    } finally { act(() => h.root.unmount()); }
  });
});
