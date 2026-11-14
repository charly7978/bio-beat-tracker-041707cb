import { describe, it, expect } from 'vitest';
import { PulseCoherenceField, type PulseFieldReading } from '../pulseCoherenceField';

const W = 96;
const H = 96;
const FS = 30;

/** PRNG determinista (mulberry32) para que cada caso sea reproducible. */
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

function gauss(rand: () => number): number {
  const u = Math.max(1e-9, rand());
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

interface SceneParams {
  base?: number;
  pulseAmp?: number;
  pulseHz?: number;
  pixelNoise?: number;
  /** Multiplicador de ganancia (AE) por frame. */
  gain?: (i: number) => number;
  /** Pulso por columna: permite antifase (temblor) o dedo parcial. */
  columnSign?: (x: number) => number;
  /** Región con dedo (x,y) → true. */
  inFinger?: (x: number, y: number) => boolean;
}

function frame(i: number, rand: () => number, p: SceneParams): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  const base = p.base ?? 110;
  const amp = p.pulseAmp ?? 0;
  const hz = p.pulseHz ?? 1.2;
  const noise = p.pixelNoise ?? 1.5;
  const gain = p.gain ? p.gain(i) : 1;
  const wave = Math.sin((2 * Math.PI * hz * i) / FS);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const finger = p.inFinger ? p.inFinger(x, y) : true;
      const sign = p.columnSign ? p.columnSign(x) : 1;
      const g = finger ? base * (1 - amp * sign * wave) * gain : base * 0.2 * gain;
      const o = (y * W + x) * 4;
      data[o] = Math.min(255, g * 1.9 + noise * gauss(rand));
      data[o + 1] = g + noise * gauss(rand);
      data[o + 2] = g * 0.5 + noise * gauss(rand);
      data[o + 3] = 255;
    }
  }
  return data;
}

function run(seconds: number, p: SceneParams, seed = 7): PulseFieldReading[] {
  const field = new PulseCoherenceField();
  const rand = rng(seed);
  const out: PulseFieldReading[] = [];
  const n = Math.round(seconds * FS);
  for (let i = 0; i < n; i++) {
    out.push(field.observe(frame(i, rand, p), W, H, 1000 + (i * 1000) / FS));
  }
  return out;
}

const everProven = (r: PulseFieldReading[]) => r.some((x) => x.proven);

describe('PulseCoherenceField — el contacto se prueba por fisiología', () => {
  it('dedo con pulso cardiaco coherente → PROVEN y frecuencia correcta', () => {
    const r = run(10, { pulseAmp: 0.015, pulseHz: 1.2 });
    const last = r[r.length - 1];
    expect(last.proven).toBe(true);
    expect(last.coherence).toBeGreaterThan(0.4);
    expect(last.signConsistency).toBeGreaterThan(0.85);
    expect(Math.abs(last.rateHz - 1.2)).toBeLessThan(0.15);
  });

  it('PROVEN llega en pocos segundos', () => {
    const r = run(10, { pulseAmp: 0.015 });
    const first = r.findIndex((x) => x.proven);
    expect(first).toBeGreaterThan(-1);
    expect(first / FS).toBeLessThan(6);
  });

  it('escena constante (flash sin dedo vivo) nunca se prueba', () => {
    expect(everProven(run(12, { pulseAmp: 0 }))).toBe(false);
  });

  it('ruido independiente por tesela, sin pulso, nunca se prueba', () => {
    expect(everProven(run(12, { pulseAmp: 0, pixelNoise: 6 }, 99))).toBe(false);
  });

  it('saltos de AE (ganancia ±10%) SIN pulso nunca se prueban', () => {
    const gain = (i: number) => (Math.floor(i / 40) % 2 === 0 ? 1 : 1.1);
    expect(everProven(run(14, { pulseAmp: 0, gain }))).toBe(false);
  });

  it('el pulso sobrevive a saltos de AE y mantiene la forma de onda', () => {
    const gain = (i: number) => (Math.floor(i / 55) % 2 === 0 ? 1 : 1.08);
    const r = run(16, { pulseAmp: 0.015, pulseHz: 1.2, gain });
    expect(r[r.length - 1].proven).toBe(true);
    // La energía emitida debe ser la sinusoide cardiaca. Se proyecta sobre
    // seno/coseno (inmune al desfase de los filtros) en la segunda mitad,
    // excluyendo los frames marcados como salto.
    let s = 0;
    let c = 0;
    let power = 0;
    let used = 0;
    for (let i = Math.floor(r.length / 2); i < r.length; i++) {
      if (r[i].settling) continue;
      const th = (2 * Math.PI * 1.2 * i) / FS;
      s += r[i].pulse * Math.sin(th);
      c += r[i].pulse * Math.cos(th);
      power += r[i].pulse * r[i].pulse;
      used++;
    }
    expect(used).toBeGreaterThan(100);
    const coherentPower = ((2 * Math.hypot(s, c)) / used) ** 2 / 2;
    expect(coherentPower / (power / used)).toBeGreaterThan(0.6);
  });

  it('el pulso emitido conserva la amplitud real de absorbancia (filtros compensados)', () => {
    const r = run(14, { pulseAmp: 0.015, pulseHz: 1.2 });
    const tail = r.slice(8 * FS);
    const rms = Math.sqrt(tail.reduce((a, x) => a + x.pulse * x.pulse, 0) / tail.length);
    // Sinusoide de amplitud 0.015 → RMS 0.0106 (la medida en log difiere <1%).
    expect(rms).toBeGreaterThan(0.0106 * 0.85);
    expect(rms).toBeLessThan(0.0106 * 1.15);
  });

  it('temblor en antifase (bordes que se desplazan) no se prueba', () => {
    const columnSign = (x: number) => (x < W / 2 ? 1 : -1);
    expect(everProven(run(12, { pulseAmp: 0.02, columnSign }))).toBe(false);
  });

  it('dedo parcial (solo ~40% del cuadro) sigue probándose', () => {
    const inFinger = (x: number) => x > W * 0.35;
    const r = run(12, { pulseAmp: 0.02, inFinger });
    expect(r[r.length - 1].proven).toBe(true);
  });

  it('se pierde la prueba al retirar el dedo', () => {
    const field = new PulseCoherenceField();
    const rand = rng(3);
    let last!: PulseFieldReading;
    for (let i = 0; i < 10 * FS; i++) {
      last = field.observe(frame(i, rand, { pulseAmp: 0.015 }), W, H, 1000 + (i * 1000) / FS);
    }
    expect(last.proven).toBe(true);
    for (let i = 10 * FS; i < 16 * FS; i++) {
      last = field.observe(
        frame(i, rand, { pulseAmp: 0, inFinger: () => false }),
        W,
        H,
        1000 + (i * 1000) / FS,
      );
    }
    expect(last.proven).toBe(false);
    expect(last.pulseScaled).toBe(0);
  });

  it('sin prueba no emite pulso inventado (pulse = 0)', () => {
    const r = run(6, { pulseAmp: 0 });
    for (const x of r) expect(x.pulse).toBe(0);
  });

  it('timestamps no monótonos se ignoran sin corromper el estado', () => {
    const field = new PulseCoherenceField();
    const rand = rng(5);
    field.observe(frame(0, rand, {}), W, H, 1000);
    const again = field.observe(frame(1, rand, {}), W, H, 1000);
    expect(Number.isFinite(again.proof)).toBe(true);
    expect(again.pulse).toBe(0);
  });
});
