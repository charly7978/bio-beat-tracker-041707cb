import { describe, expect, it, vi } from 'vitest';
import { selectTorchCapableStream } from '../torchLensSelection';

function fakeStream(deviceId: string, caps: Record<string, unknown> | null, facingMode = 'environment') {
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId, facingMode }),
    ...(caps === null ? {} : { getCapabilities: () => caps }),
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
  return { stream, track };
}
const device = (deviceId: string, kind = 'videoinput', facing?: string[]) => ({
  deviceId, kind, label: '', groupId: '',
  ...(facing ? { getCapabilities: () => ({ facingMode: facing }) } : {}),
}) as unknown as MediaDeviceInfo;

describe('selectTorchCapableStream', () => {
  it('conserva la lente por defecto si ya declara torch, sin abrir otras cámaras', async () => {
    const { stream, track } = fakeStream('main', { torch: true });
    const openDevice = vi.fn();
    const result = await selectTorchCapableStream(stream, {
      enumerateDevices: vi.fn(), openDevice, reopenDefault: vi.fn(), isCurrent: () => true,
    });
    expect(result.stream).toBe(stream);
    expect(result.selection).toEqual({ reason: 'default-has-torch', probed: 0, switched: false });
    expect(openDevice).not.toHaveBeenCalled();
    expect(track.stop).not.toHaveBeenCalled();
  });

  it.each([null, {}])('sin capacidades publicadas no cambia de lente (caps=%j)', async (caps) => {
    const { stream, track } = fakeStream('main', caps);
    const enumerateDevices = vi.fn();
    const result = await selectTorchCapableStream(stream, {
      enumerateDevices, openDevice: vi.fn(), reopenDefault: vi.fn(), isCurrent: () => true,
    });
    expect(result.stream).toBe(stream);
    expect(result.selection.reason).toBe('capabilities-unavailable');
    expect(enumerateDevices).not.toHaveBeenCalled();
    expect(track.stop).not.toHaveBeenCalled();
  });

  it('cambia a la lente trasera que declara torch, liberando antes la actual', async () => {
    const wide = fakeStream('wide', { width: { max: 1920 } });
    const tele = fakeStream('tele', { width: { max: 1920 } });
    const main = fakeStream('main', { torch: true });
    const order: string[] = [];
    wide.track.stop.mockImplementation(() => order.push('stop-wide'));
    const openDevice = vi.fn(async (id: string) => { order.push(`open-${id}`); return id === 'tele' ? tele.stream : main.stream; });
    const result = await selectTorchCapableStream(wide.stream, {
      enumerateDevices: async () => [device('wide'), device('mic', 'audioinput'), device('front', 'videoinput', ['user']), device('tele'), device('main')],
      openDevice, reopenDefault: vi.fn(), isCurrent: () => true,
    });
    expect(result.stream).toBe(main.stream);
    expect(result.selection).toEqual({ reason: 'switched', probed: 2, switched: true });
    expect(order).toEqual(['stop-wide', 'open-tele', 'open-main']);
    expect(tele.track.stop).toHaveBeenCalled();
    expect(main.track.stop).not.toHaveBeenCalled();
  });

  it('nunca elige una cámara frontal aunque declare torch', async () => {
    const wide = fakeStream('wide', { width: { max: 1920 } });
    const front = fakeStream('front', { torch: true }, 'user');
    const restored = fakeStream('wide', { width: { max: 1920 } });
    const result = await selectTorchCapableStream(wide.stream, {
      enumerateDevices: async () => [device('wide'), device('front')],
      openDevice: async () => front.stream, reopenDefault: async () => restored.stream, isCurrent: () => true,
    });
    expect(result.stream).toBe(restored.stream);
    expect(result.selection).toEqual({ reason: 'no-torch-lens', probed: 1, switched: false });
    expect(front.track.stop).toHaveBeenCalled();
  });

  it('reabre la lente original si ninguna otra se puede abrir', async () => {
    const wide = fakeStream('wide', { width: { max: 1920 } });
    const restored = fakeStream('wide', { width: { max: 1920 } });
    const result = await selectTorchCapableStream(wide.stream, {
      enumerateDevices: async () => [device('wide'), device('other')],
      openDevice: async () => { throw new Error('NotReadableError'); },
      reopenDefault: async () => restored.stream, isCurrent: () => true,
    });
    expect(result.stream).toBe(restored.stream);
    expect(result.selection.probed).toBe(0);
  });

  it('con una sola cámara trasera no reinicia el stream', async () => {
    const only = fakeStream('only', { width: { max: 1920 } });
    const result = await selectTorchCapableStream(only.stream, {
      enumerateDevices: async () => [device('only'), device('front', 'videoinput', ['user'])],
      openDevice: vi.fn(), reopenDefault: vi.fn(), isCurrent: () => true,
    });
    expect(result.stream).toBe(only.stream);
    expect(result.selection.reason).toBe('single-camera');
    expect(only.track.stop).not.toHaveBeenCalled();
  });

  it('una sesión cancelada no deja ninguna cámara abierta', async () => {
    const wide = fakeStream('wide', { width: { max: 1920 } });
    const main = fakeStream('main', { torch: true });
    let current = true;
    const result = await selectTorchCapableStream(wide.stream, {
      enumerateDevices: async () => [device('wide'), device('main')],
      openDevice: async () => { current = false; return main.stream; },
      reopenDefault: vi.fn(), isCurrent: () => current,
    });
    expect(result.stream).toBeNull();
    expect(result.selection.reason).toBe('cancelled');
    expect(wide.track.stop).toHaveBeenCalled();
    expect(main.track.stop).toHaveBeenCalled();
  });
});
