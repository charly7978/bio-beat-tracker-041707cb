import { describe, it, expect } from 'vitest';
import { BandpassFilter } from '../BandpassFilter';

function generate(fs: number, freqs: { f: number; a: number }[], dc = 100, n = 1024): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let v = dc;
    for (const { f, a } of freqs) v += a * Math.sin(2 * Math.PI * f * (i / fs));
    out.push(v);
  }
  return out;
}

function rms(x: number[], from = 0): number {
  let s = 0; let n = 0;
  for (let i = from; i < x.length; i++) { s += x[i] * x[i]; n++; }
  return Math.sqrt(s / Math.max(1, n));
}

describe('BandpassFilter', () => {
  it('attenuates DC component (>0.99 reduction in steady state)', () => {
    const f = new BandpassFilter(30);
    const dc = generate(30, [], 200, 600);
    let last = 0;
    for (const v of dc) last = f.filter(v);
    // ignore transient: take last 200 samples
    const tail = dc.slice(400).map(v => f.filter(v));
    expect(Math.abs(last)).toBeLessThan(5);
    expect(rms(tail)).toBeLessThan(2);
  });

  it('passes a 1.2 Hz cardiac-band sine and rejects 10 Hz noise', () => {
    const fs = 30;
    const cardiac = generate(fs, [{ f: 1.2, a: 5 }], 120, 900);
    const noise = generate(fs, [{ f: 10, a: 5 }], 120, 900);
    const fc = new BandpassFilter(fs);
    const fn = new BandpassFilter(fs);
    const yc = cardiac.map(v => fc.filter(v));
    const yn = noise.map(v => fn.filter(v));
    // skip transient
    const rmsC = rms(yc, 300);
    const rmsN = rms(yn, 300);
    expect(rmsC).toBeGreaterThan(rmsN * 2.0);
  });

  it('handles non-finite input safely', () => {
    const f = new BandpassFilter(30);
    expect(f.filter(NaN)).toBe(0);
    expect(f.filter(Infinity)).toBe(0);
  });

  it('reset() returns filter to zero state', () => {
    const f = new BandpassFilter(30);
    for (let i = 0; i < 100; i++) f.filter(150 + Math.sin(i));
    f.reset();
    expect(f.filter(0)).toBe(0);
  });

  it('setSampleRate recomputes coefficients without throwing', () => {
    const f = new BandpassFilter(30);
    f.filter(120);
    expect(() => f.setSampleRate(60)).not.toThrow();
    expect(Number.isFinite(f.filter(120))).toBe(true);
  });
});

describe('pasabanda con cadencia de cámara observada', () => {
  it.each([5, 15, 24, 30, 60, 120])('mantiene un pulso de 1.2 Hz acotado con morfología de 8 Hz a %i fps', hz => {
    const filter = new BandpassFilter(hz, 8);
    const tail: number[] = [];
    for (let i = 0; i < hz * 12; i++) {
      const output = filter.filter(Math.sin(2 * Math.PI * 1.2 * i / hz));
      expect(Number.isFinite(output)).toBe(true);
      expect(Math.abs(output)).toBeLessThan(2);
      if (i > hz * 6) tail.push(output);
    }
    const rms = Math.sqrt(tail.reduce((sum, x) => sum + x * x, 0) / tail.length);
    expect(rms).toBeGreaterThan(0.4);
    expect(rms).toBeLessThan(0.9);
  });

  describe('re-sintonía por cambio de fs', () => {
    // DC alto + pulso pequeño: la forma real de una PPG de contacto.
    const sample = (n: number, fs: number) => 180 + 0.8 * Math.sin(2 * Math.PI * 1.2 * (n / fs));
    const settle = (fs: number) => {
      const f = new BandpassFilter(fs);
      let peak = 0;
      for (let n = 0; n < 600; n++) {
        const y = f.filter(sample(n, fs));
        if (n >= 450) peak = Math.max(peak, Math.abs(y));
      }
      return { f, peak };
    };
    const peakAfter = (f: BandpassFilter, count: number) => {
      let peak = 0;
      for (let n = 600; n < 600 + count; n++) peak = Math.max(peak, Math.abs(f.filter(sample(n, 30))));
      return peak;
    };

    it('una deriva pequeña de fps no inyecta un escalón en la señal filtrada', () => {
      const { f, peak } = settle(30);
      f.setSampleRate(27.5);
      expect(peakAfter(f, 45)).toBeLessThan(peak * 2);
    });

    it('un salto grande de cadencia reinicia el estado', () => {
      const { f, peak } = settle(30);
      f.setSampleRate(15);
      // Tras el reinicio el pasa-altos ve el DC completo como escalón.
      expect(peakAfter(f, 45)).toBeGreaterThan(peak * 20);
    });

    it('ignora frecuencias de muestreo inválidas', () => {
      const { f, peak } = settle(30);
      for (const bad of [0, -30, Number.NaN, Infinity]) f.setSampleRate(bad);
      const after = peakAfter(f, 45);
      expect(Number.isFinite(after)).toBe(true);
      expect(after).toBeLessThan(peak * 2);
    });
  });
});
