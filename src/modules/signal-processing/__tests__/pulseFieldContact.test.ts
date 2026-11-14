import { describe, it, expect } from 'vitest';
import { PPGSignalProcessor } from '../PPGSignalProcessor';
import type { ProcessedSignal } from '../../../types/signal';

const ImageDataCtor: typeof ImageData =
  (globalThis as any).ImageData ??
  (class {
    data: Uint8ClampedArray; width: number; height: number;
    constructor(data: Uint8ClampedArray, w: number, h: number) {
      this.data = data; this.width = w; this.height = h;
    }
  } as any);
(globalThis as any).ImageData = ImageDataCtor;

const W = 96;
const H = 96;
const FS = 30;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Frame con color de dedo configurable, pulso y ganancia multiplicativa (AE). */
function frame(
  rand: () => number,
  rgb: [number, number, number],
  pulse: number,
  gain: number,
): ImageData {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const k = (1 - pulse) * gain;
    data[i * 4] = rgb[0] * k + (rand() - 0.5) * 3;
    data[i * 4 + 1] = rgb[1] * k + (rand() - 0.5) * 3;
    data[i * 4 + 2] = rgb[2] * k + (rand() - 0.5) * 3;
    data[i * 4 + 3] = 255;
  }
  return new ImageDataCtor(data, W, H);
}

function drive(
  rgb: [number, number, number],
  amp: number,
  gain: (i: number) => number,
  seconds = 14,
): ProcessedSignal[] {
  const out: ProcessedSignal[] = [];
  const proc = new PPGSignalProcessor((s) => out.push(s));
  proc.start();
  const rand = rng(11);
  const n = seconds * FS;
  for (let i = 0; i < n; i++) {
    const pulse = amp * Math.sin((2 * Math.PI * 1.25 * i) / FS);
    proc.processFrame(frame(rand, rgb, pulse, gain(i)), 1000 + (i * 1000) / FS);
  }
  return out;
}

describe('Campo de coherencia de pulso en el procesador', () => {
  it('dedo con balance de blancos atípico (firma RGB falla) se acepta por su pulso', () => {
    // R≈G≈B: ninguna firma de hemoglobina lo reconocería.
    const out = drive([150, 140, 135], 0.02, () => 1);
    const fieldStates = out.map((s) => s.diagnostics?.pulseField?.state);
    expect(fieldStates).toContain('PROVEN');
    expect(out.some((s) => s.contactState !== 'NO_CONTACT')).toBe(true);
  });

  it('escena sin pulso con saltos de AE nunca se prueba ni llega a STABLE', () => {
    const out = drive([200, 80, 60], 0, (i) => (Math.floor(i / 45) % 2 === 0 ? 1 : 0.9));
    expect(out.map((s) => s.diagnostics?.pulseField?.state)).not.toContain('PROVEN');
    expect(out.map((s) => s.contactState)).not.toContain('STABLE_CONTACT');
  });

  it('dedo rojo clásico con pulso y saltos de AE llega a STABLE_CONTACT', () => {
    const out = drive([200, 80, 60], 0.02, (i) => (Math.floor(i / 70) % 2 === 0 ? 1 : 0.92), 18);
    expect(out.map((s) => s.contactState)).toContain('STABLE_CONTACT');
  });
});
