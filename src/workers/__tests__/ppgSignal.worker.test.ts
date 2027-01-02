import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ emit: true, fail: false, signal: { timestamp: 123, rawValue: 0.25 } }));
vi.mock('../../modules/signal-processing/PPGSignalProcessor', () => ({
  PPGSignalProcessor: class {
    isProcessing = false;
    constructor(private ready: (signal: unknown) => void) {}
    start() { this.isProcessing = true; }
    stop() { this.isProcessing = false; }
    setAcquisitionTraceEnabled() {}
    processFrame() {
      if (state.emit) this.ready({ ...state.signal });
      if (state.fail) throw new Error('frame failure');
    }
    getRGBStats() { return { redDC: 120 }; }
    getBackpressureState() { return { pixelStride: 3 }; }
  },
}));
vi.mock('../../lib/models/ppgToEcg', () => ({ PpgToEcgEstimator: class {
  ingest() { return { status: 'INSUFFICIENT' }; }
  reset() {}
} }));
vi.mock('../../lib/finger/acquisitionBroker', () => ({ AcquisitionBroker: class {
  start() {}
  stop() {}
  afterFrame() {}
} }));

describe('Worker PPG: entrega de señal y confirmación de cuadro', () => {
  const postMessage = vi.fn();
  let scope: { postMessage: typeof postMessage; onmessage?: (event: MessageEvent) => Promise<void> };
  const send = async (type: string, data?: unknown) => scope.onmessage?.({ data: { type, data } } as MessageEvent);

  beforeEach(async () => {
    vi.resetModules();
    postMessage.mockClear();
    state.emit = true;
    state.fail = false;
    scope = { postMessage };
    vi.stubGlobal('self', scope);
    await import('../ppgSignal.worker');
    await send('init');
    await send('start', { acquisitionLab: { token: 7, variant: 'baseline' } });
    postMessage.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('entrega la muestra intacta y confirma el cuadro exactamente una vez', async () => {
    await send('processFrame', { imageData: {}, timestamp: 123 });
    const messages = postMessage.mock.calls.map(([message]) => message);
    expect(messages).toHaveLength(1);
    const result = messages[0].data.result;
    expect(result.signal).toMatchObject(state.signal);
    expect(result.rgbStats).toEqual({ redDC: 120 });
    expect(result.backpressureState).toEqual({ pixelStride: 3 });
    const acks = messages.filter(message => message.type === 'frameProcessed');
    expect(acks).toHaveLength(1);
    const lab = acks[0].data.acquisitionLab;
    expect(lab).toMatchObject({ token: 7, event: { frameId: 1, captureTimestamp: 123 } });
  });

  it('confirma también los cuadros sin muestra', async () => {
    state.emit = false;
    await send('processFrame', { imageData: {}, timestamp: 124 });
    expect(postMessage.mock.calls.filter(([message]) => message.type === 'frameProcessed')).toHaveLength(1);
    expect(postMessage.mock.calls.some(([message]) => message.type === 'signalReady')).toBe(false);
  });

  it('libera el cuadro aunque el procesamiento falle y no reutiliza la muestra anterior', async () => {
    state.fail = true;
    await send('processFrame', { imageData: {}, timestamp: 123 });
    expect(postMessage.mock.calls.filter(([message]) => message.type === 'frameProcessed')).toHaveLength(1);
    expect(postMessage.mock.calls.some(([message]) => message.type === 'error')).toBe(true);
    postMessage.mockClear();
    state.fail = false;
    state.emit = false;
    await send('processFrame', { imageData: {}, timestamp: 124 });
    expect(postMessage.mock.calls.some(([message]) => message.type === 'signalReady')).toBe(false);
    expect(postMessage.mock.calls.find(([message]) => message.type === 'frameProcessed')?.[0].data?.result).toBeUndefined();
  });

  it('confirma sin señal cuando el procesador está detenido', async () => {
    await send('stop');
    postMessage.mockClear();
    await send('processFrame', { imageData: {}, timestamp: 125 });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'frameProcessed' });
  });
});
