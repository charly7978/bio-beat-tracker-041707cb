import { describe, it, expect } from 'vitest';
import { PPGSignalProcessor } from '../PPGSignalProcessor';
import { hasFingerHemoglobinSignature } from '../../../lib/finger/fingerContactSignature';
import { isOpenFlashWithoutContact } from '../../../lib/finger/fingerSceneClassifier';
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

function frame(
  rand: () => number,
  rgb: [number, number, number],
  pulse: number,
  gain: number,
  channelPulse: [number, number, number] = [0.8, 1.5, 0.5],
): ImageData {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const kR = (1 - pulse * channelPulse[0]) * gain;
    const kG = (1 - pulse * channelPulse[1]) * gain;
    const kB = (1 - pulse * channelPulse[2]) * gain;
    data[i * 4] = rgb[0] * kR + (rand() - 0.5) * 3;
    data[i * 4 + 1] = rgb[1] * kG + (rand() - 0.5) * 3;
    data[i * 4 + 2] = rgb[2] * kB + (rand() - 0.5) * 3;
    data[i * 4 + 3] = 255;
  }
  return new ImageDataCtor(data, W, H);
}

function drive(
  rgb: [number, number, number],
  amp: number,
  gain: (i: number) => number,
  seconds = 14,
  channelPulse?: [number, number, number],
): ProcessedSignal[] {
  const out: ProcessedSignal[] = [];
  const proc = new PPGSignalProcessor((s) => out.push(s));
  proc.start();
  const rand = rng(11);
  const n = seconds * FS;
  for (let i = 0; i < n; i++) {
    const pulse = amp * Math.sin((2 * Math.PI * 1.25 * i) / FS);
    proc.processFrame(frame(rand, rgb, pulse, gain(i), channelPulse), 1000 + (i * 1000) / FS);
  }
  return out;
}

function cardiacPowerFraction(x: number[], hz: number, from: number): number {
  let s = 0;
  let c = 0;
  let p = 0;
  let n = 0;
  for (let i = from; i < x.length; i++) {
    const th = (2 * Math.PI * hz * i) / FS;
    s += x[i] * Math.sin(th);
    c += x[i] * Math.cos(th);
    p += x[i] * x[i];
    n++;
  }
  return p > 0 ? ((2 * Math.hypot(s, c)) / n) ** 2 / 2 / (p / n) : 0;
}

describe('Campo de coherencia de pulso en el procesador', () => {
  it.each([
    ['saltos de AE del 5 %', (i: number) => (Math.floor(i / 75) % 2 ? 1.05 : 1)],
    ['saltos de AE del 3 %', (i: number) => (Math.floor(i / 50) % 2 ? 1.03 : 1)],
    [
      'rampas de AE del 6 %',
      (i: number) => {
        const ph = (i % 120) / 120;
        return 1 + 0.06 * Math.min(1, Math.max(0, (ph - 0.4) / 0.2)) * (ph < 0.8 ? 1 : 0);
      },
    ],
  ])('la señal de pulso del procesador conserva la onda cardiaca con %s', (_n, gain) => {
    const out: ProcessedSignal[] = [];
    const proc = new PPGSignalProcessor((s) => out.push(s));
    proc.start();
    const rand = rng(5);
    for (let i = 0; i < 20 * FS; i++) {
      const pulse = 0.015 * Math.sin((2 * Math.PI * 1.25 * i) / FS);
      proc.processFrame(frame(rand, [200, 80, 60], pulse, gain(i)), 1000 + (i * 1000) / FS);
    }
    const series = out.map((s) => s.filteredValue ?? 0);
    expect(cardiacPowerFraction(series, 1.25, 8 * FS)).toBeGreaterThan(0.5);
  });

  it('dedo con balance de blancos atípico (firma RGB falla) se acepta por su pulso', () => {
    const atypicalRgb = { red: 150, green: 120, blue: 110, coverage: 0.2, fingerScore: 0.3 };
    expect(isOpenFlashWithoutContact(atypicalRgb)).toBe(false);
    expect(hasFingerHemoglobinSignature(atypicalRgb)).toBe(false);
    const out = drive([150, 120, 110], 0.02, () => 1);
    const fieldStates = out.map((s) => s.diagnostics?.cardiacMode?.state);
    expect(fieldStates).toContain('TRACKING');
    expect(out.some((s) => s.contactState !== 'NO_CONTACT')).toBe(true);
  });

  it('escena sin pulso con saltos de AE nunca se prueba ni llega a STABLE', () => {
    const out = drive([200, 80, 60], 0, (i) => (Math.floor(i / 45) % 2 === 0 ? 1 : 0.9));
    expect(out.map((s) => s.diagnostics?.cardiacMode?.state)).not.toContain('TRACKING');
    expect(out.map((s) => s.contactState)).not.toContain('STABLE_CONTACT');
  });

  it('flash abierto estático sin pulso no se acepta por el lock-in', () => {
    const out = drive([200, 185, 175], 0, () => 1);
    expect(out.map((s) => s.diagnostics?.cardiacMode?.state)).not.toContain('TRACKING');
    expect(out.map((s) => s.contactState)).not.toContain('STABLE_CONTACT');
  });

  it('parpadeo blanco periódico no se acepta como pulso por el lock-in', () => {
    const out = drive([200, 185, 175], 0.12, () => 1, 14, [1, 1, 1]);
    expect(out.map((s) => s.contactState)).not.toContain('STABLE_CONTACT');
    expect(out.every((s) => s.contactState === 'NO_CONTACT')).toBe(true);
  });

  it('flash con flicker cromático no se acepta como contacto aunque parezca pulsátil', () => {
    const out = drive([200, 185, 175], 0.02, () => 1);
    expect(out.map((s) => s.contactState)).not.toContain('STABLE_CONTACT');
    expect(out.every((s) => s.contactState === 'NO_CONTACT')).toBe(true);
  });

  it('un flash abierto retira el contacto incluso tras probarse el lock-in', () => {
    const out: ProcessedSignal[] = [];
    const proc = new PPGSignalProcessor((s) => out.push(s));
    proc.start();
    const rand = rng(19);
    for (let i = 0; i < 12 * FS; i++) {
      const rgb: [number, number, number] = i < 8 * FS ? [200, 80, 60] : [200, 185, 175];
      const pulse = 0.02 * Math.sin((2 * Math.PI * 1.25 * i) / FS);
      proc.processFrame(frame(rand, rgb, pulse, 1), 1000 + (i * 1000) / FS);
    }

    const switchFrame = 8 * FS;
    expect(out.slice(0, switchFrame).map((s) => s.contactState)).toContain('STABLE_CONTACT');
    expect(out.slice(switchFrame).every((s) => s.contactState === 'NO_CONTACT')).toBe(true);
  });

  it('dedo rojo clásico con pulso y saltos de AE llega a STABLE_CONTACT', () => {
    const out = drive([200, 80, 60], 0.02, (i) => (Math.floor(i / 70) % 2 === 0 ? 1 : 0.92), 18);
    expect(out.map((s) => s.contactState)).toContain('STABLE_CONTACT');
  });

  it('converge al pulso espacial escalado solo tras evidencia TRACKING sostenida', () => {
    const out = drive([150, 120, 110], 0.02, () => 1, 30);
    const tracked = out.filter((sample) =>
      sample.diagnostics?.cardiacMode?.state === 'TRACKING' &&
      (sample.diagnostics.cardiacMode.sustainedMs ?? 0) > 5000);

    expect(tracked.length).toBeGreaterThan(0);
    for (const sample of tracked.slice(-30)) {
      expect(sample.rawValue).toBeCloseTo(sample.diagnostics?.cardiacMode?.pulseScaled ?? 0, 1);
    }
  });
});