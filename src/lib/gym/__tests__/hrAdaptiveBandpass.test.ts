/**
 * Tests de hrAdaptiveBandpass — SEÑALES SINTÉTICAS SOLO EN TESTS.
 * Producción solo procesa frames reales de cámara.
 */
import { describe, expect, it } from 'vitest';
import { HrAdaptiveBandpass } from '../hrAdaptiveBandpass';
import { estimateGroupDelayMs } from '../groupDelay';

function sine(n: number, fs: number, fHz: number, amp = 1): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(amp * Math.sin((2 * Math.PI * fHz * i) / fs));
  return out;
}

function rmsTail(x: number[], frac = 0.5): number {
  const k = Math.floor(x.length * (1 - frac));
  let s = 0;
  let c = 0;
  for (let i = k; i < x.length; i++) {
    s += x[i]! * x[i]!;
    c += 1;
  }
  return Math.sqrt(s / Math.max(1, c));
}

describe('HrAdaptiveBandpass (pasa-banda centrado en HR real)', () => {
  it('deja pasar f0 = HR/60 con ganancia ≈1 y atenúa f0/3', () => {
    const fs = 30;
    const bp = new HrAdaptiveBandpass(fs);
    bp.setReferenceBpm(72); // f0 = 1.2 Hz
    expect(bp.getCenterHz()).toBeCloseTo(1.2, 6);
    const pass = sine(600, fs, 1.2).map((v) => bp.filter(v));
    bp.reset();
    bp.setReferenceBpm(72);
    const stop = sine(600, fs, 0.4).map((v) => bp.filter(v));
    const gainPass = rmsTail(pass) / rmsTail(sine(600, fs, 1.2));
    const gainStop = rmsTail(stop) / rmsTail(sine(600, fs, 0.4));
    expect(gainPass).toBeGreaterThan(0.7);
    expect(gainPass).toBeLessThan(1.3);
    expect(gainStop).toBeLessThan(0.4);
  });

  it('sintoniza a HR partisanos: 50 lpm → f0 ≈ 0.83 Hz, 150 lpm → 2.5 Hz', () => {
    const bp = new HrAdaptiveBandpass(30);
    bp.setReferenceBpm(50);
    expect(bp.getCenterHz()).toBeCloseTo(50 / 60, 6);
    bp.setReferenceBpm(150);
    expect(bp.getCenterHz()).toBeCloseTo(2.5, 6);
  });

  it('sujeta el centro a [0.5, 3.5] Hz y conserva ante bpm inválido', () => {
    const bp = new HrAdaptiveBandpass(30);
    bp.setReferenceBpm(72);
    const before = bp.getCenterHz();
    expect(bp.setReferenceBpm(NaN)).toBe(false);
    expect(bp.setReferenceBpm(0)).toBe(false);
    expect(bp.getCenterHz()).toBe(before);
    bp.setReferenceBpm(300); // fuera de rango fisiológico
    expect(bp.getCenterHz()).toBe(before);
  });

  it('histéresis: cambio <5 lpm no re-sintoniza (sin transitorios)', () => {
    const bp = new HrAdaptiveBandpass(30);
    bp.setReferenceBpm(72);
    expect(bp.setReferenceBpm(74)).toBe(false);
    expect(bp.setReferenceBpm(90)).toBe(true);
    expect(bp.getCenterHz()).toBeCloseTo(1.5, 6);
  });

  it('retardo de grupo del biquad vigente: finito, ≥0 y computable', () => {
    const bp = new HrAdaptiveBandpass(30);
    bp.setReferenceBpm(72);
    const tau = estimateGroupDelayMs([bp.getBiquad()], 30, 1.2);
    expect(Number.isFinite(tau)).toBe(true);
    expect(tau).toBeGreaterThanOrEqual(0);
    expect(tau).toBeLessThan(500);
  });

  it('estable ante escalón y NaN (sin blowup, sin NaN)', () => {
    const bp = new HrAdaptiveBandpass(30);
    bp.setReferenceBpm(72);
    let last = 0;
    for (let i = 0; i < 300; i++) last = bp.filter(i < 10 ? 0 : 5);
    expect(Number.isFinite(last)).toBe(true);
    expect(Math.abs(last)).toBeLessThan(1e6);
    expect(bp.filter(NaN)).toBe(0);
  });

  it('reset restaura nominal 1.2 Hz y estados limpios', () => {
    const bp = new HrAdaptiveBandpass(30);
    bp.setReferenceBpm(150);
    for (let i = 0; i < 60; i++) bp.filter(3);
    bp.reset();
    expect(bp.getCenterHz()).toBeCloseTo(1.2, 6);
  });
});
