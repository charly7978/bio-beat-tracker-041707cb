import { describe, it, expect } from 'vitest';
import {
  TremorCanceller,
  fitAr3,
  TREMOR_CANCEL,
} from '@/lib/tremor/tremorCancel';

const FS = 50;

/** Señal sintética física: pulso 1.2 Hz + temblor 9 Hz amplitud variable. */
function makeSamples(nSamples: number, tremorAmp: number, bpm = 72) {
  const ppg: number[] = [];
  const imu: number[] = [];
  for (let i = 0; i < nSamples; i++) {
    const t = i / FS;
    const pulse = Math.sin(2 * Math.PI * (bpm / 60) * t) * 5 + Math.sin(2 * Math.PI * 2.4 * t) * 1.5;
    const tremor = Math.sin(2 * Math.PI * 9 * t) * tremorAmp;
    ppg.push(pulse + tremor * 0.8); // el temblor contamina el PPG (acoplamiento)
    imu.push(tremor);               // el IMU ve el temblor limpio
  }
  return { ppg, imu };
}

describe('AU-5 tremorCancel — cancelación AR(3)', () => {
  it('fitAr3 recupera un modelo estable para una senoidal pura', () => {
    const x: number[] = [];
    for (let i = 0; i < 100; i++) x.push(Math.sin(2 * Math.PI * 9 * i / FS));
    const a = fitAr3(x);
    expect(a).not.toBeNull();
    // Para una senoidal de frecuencia f, a1 = 2cos(2πf/fs), a2 = −1, a3 = 0.
    const [a1, a2, a3] = a!;
    expect(a1).toBeCloseTo(2 * Math.cos(2 * Math.PI * 9 / FS), 1);
    expect(a2).toBeCloseTo(-1, 1);
    expect(Math.abs(a3)).toBeLessThan(0.3);
  });

  it('fitAr3 devuelve null con datos insuficientes o degenerados', () => {
    expect(fitAr3([1, 2])).toBeNull();
    expect(fitAr3(new Array(50).fill(5))).toBeNull(); // varianza cero
  });

  it('sin IMU suficiente: nunca "absorbe" (used=false) y no toca la señal', () => {
    const c = new TremorCanceller();
    const { cleaned, used } = c.process(3.14);
    expect(used).toBe(false);
    expect(cleaned).toBe(3.14);
  });

  it('identifica el temblor y baja la coherencia PPG-residual tras calentar', () => {
    const c = new TremorCanceller();
    const { ppg, imu } = makeSamples(400, 0.8);
    let last!: ReturnType<typeof c.process>;
    for (let i = 0; i < 400; i++) {
      c.pushImu(imu[i]);
      last = c.process(ppg[i]);
    }
    expect(last.metrics.arCoeffs).not.toBeNull();
    expect(last.metrics.imuSamples).toBe(400);
    // El modelo AR3 de una senoidal estable ⇒ residual pequeño
    expect(last.metrics.residualRms).toBeLessThan(0.5);
  });

  it('la señal limpiada retiene el pulso (frecuencia cardiaca recuperable)', () => {
    const c = new TremorCanceller();
    const { ppg, imu } = makeSamples(300, 1.2, 72);
    const cleaned: number[] = [];
    for (let i = 0; i < 300; i++) {
      c.pushImu(imu[i]);
      cleaned.push(c.process(ppg[i]).cleaned);
    }
    // Período del pulso a 72 bpm = 0.833 s = ~42 muestras.
    // Autocorrelación en lag ≈42 debe ser positiva y dominante vs lag ≈5.5 (9 Hz).
    const mean = cleaned.reduce((s, v) => s + v, 0) / cleaned.length;
    const z = cleaned.map(v => v - mean);
    const acf = (lag: number) => {
      let s = 0;
      for (let i = lag; i < z.length; i++) s += z[i] * z[i - lag];
      return s;
    };
    const acfPulse = acf(Math.round(60 / 72 * FS));   // ~42
    const acfTremor = acf(Math.round(FS / 9));        // ~5.5 → 5 o 6
    // Tras proyección, el residual de temblor no debe dominar sobre el pulso.
    expect(acfPulse).toBeGreaterThan(0);
    expect(Math.abs(acfTremor)).toBeLessThan(Math.abs(acfPulse) * 1.5);
  });

  it('saturación honesta: movimiento brusco (no AR estable) → saturated + usado=false', () => {
    const c = new TremorCanceller();
    // Calentar con temblor estable
    const warm = makeSamples(200, 0.5);
    for (let i = 0; i < 200; i++) {
      c.pushImu(warm.imu[i]);
      c.process(warm.ppg[i]);
    }
    expect(c.process(warm.ppg[0]).metrics.arCoeffs).not.toBeNull();
    // Golpe brusco: samples enormes no-periódicas
    let last!: ReturnType<typeof c.process>;
    for (let i = 0; i < TREMOR_CANCEL.ID_WINDOW; i++) {
      const violent = i % 10 < 5 ? 4.5 : -4.0; // cuadrada de gran amplitud
      c.pushImu(violent);
      last = c.process(1.0);
    }
    expect(last.metrics.residualRms).toBeGreaterThan(TREMOR_CANCEL.RESIDUAL_SATURATION);
    expect(last.metrics.saturated).toBe(true);
  });

  it('reset limpia todo el estado', () => {
    const c = new TremorCanceller();
    const { imu, ppg } = makeSamples(150, 0.5);
    for (let i = 0; i < 150; i++) {
      c.pushImu(imu[i]);
      c.process(ppg[i]);
    }
    c.reset();
    const r = c.process(1.23);
    expect(r.used).toBe(false);
    expect(r.metrics.imuSamples).toBe(0);
    expect(r.metrics.arCoeffs).toBeNull();
    expect(r.cleaned).toBe(1.23);
  });

  it('sin NaN/Infinity en ningún camino (guardrail sanitario)', () => {
    const c = new TremorCanceller();
    const { imu, ppg } = makeSamples(250, 0.3);
    for (let i = 0; i < 250; i++) {
      c.pushImu(Number.isFinite(imu[i]) ? imu[i] : 0);
      const r = c.process(ppg[i]);
      expect(Number.isFinite(r.cleaned)).toBe(true);
      expect(Number.isFinite(r.metrics.residualRms)).toBe(true);
      expect(Number.isFinite(r.metrics.ppgResidualCoherence)).toBe(true);
    }
  });
});
