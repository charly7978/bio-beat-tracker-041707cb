import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeNativeCameraFrame } from './nativePpgCamera';

afterEach(() => vi.unstubAllGlobals());

function packet() {
  vi.stubGlobal('ImageData', class {
    constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
  });
  const bytes = new ArrayBuffer(60);
  const header = new DataView(bytes);
  header.setUint32(0, 0x42425031, true);
  header.setUint16(4, 2, true);
  header.setUint16(6, 1, true);
  header.setFloat64(8, 10123.5, true);
  header.setFloat64(16, 9, true);
  header.setUint32(24, 413, true);
  header.setUint32(28, 2, true);
  header.setFloat64(32, 10_000_000, true);
  header.setInt32(40, 160, true);
  header.setUint32(44, 13, true);
  header.setUint32(48, 7, true);
  new Uint8ClampedArray(bytes, 52).set([180, 48, 33, 255, 176, 45, 36, 255]);
  return bytes;
}

describe('cuadros binarios de CameraX', () => {
  it('usa el mismo RGBA con su timestamp y metadatos del sensor', () => {
    const bytes = packet();
    const frame = decodeNativeCameraFrame(bytes, 7);
    expect(frame).toMatchObject({
      sensorMs: 10123.5, ageMs: 9, sequence: 413, revision: 2,
      exposureTimeNs: 10_000_000, iso: 160, torchOn: true, aeLocked: true, awbLocked: true, settling: false,
    });
    expect(frame?.image.data.buffer).toBe(bytes);
    expect(Array.from(frame!.image.data)).toEqual([180, 48, 33, 255, 176, 45, 36, 255]);
  });

  it('rechaza cuadros truncados o que pertenecen a una sesión previa', () => {
    const bytes = packet();
    expect(decodeNativeCameraFrame(bytes, 8)).toBeNull();
    expect(decodeNativeCameraFrame(bytes.slice(0, 55), 7)).toBeNull();
    new DataView(bytes).setUint16(4, 1024, true);
    expect(decodeNativeCameraFrame(bytes, 7)).toBeNull();
  });
});
