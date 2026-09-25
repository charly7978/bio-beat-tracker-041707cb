/**
 * Tests de windowedPos — SEÑALES SINTÉTICAS SOLO EN TESTS.
 * Producción solo procesa frames reales de cámara.
 */
import { describe, expect, it } from 'vitest';
import { WindowedPosOla } from '../windowedPos';

/** Tono sintético: DC + pulsátil senoidal de amplitud relativa fija. */
function synthTone(
  n: number,
  fs: number,
  dc: number,
  bpm: number,
  relAmp: number,
  drift = 0,
): { r: number[]; g: number[]; b: number[] } {
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / fs;
    const pulse = 1 + relAmp * Math.sin(2 * Math.PI * (bpm / 60) * t);
    const d = 1 + drift * t;
    // Verde con mayor pulsatilidad (absorción hemoglobina), como en piel.
    r.push(dc * d * (1 + relAmp * 0.4 * Math.sin(2 * Math.PI * (bpm / 60) * t)));
    g.push(dc * d * pulse);
    b.push(dc * d * (1 + relAmp * 0.25 * Math.sin(2 * Math.PI * (bpm / 60) * t)));
  }
  return { r, g, b };
}

/**
 * Referencia offline = transcripción directa de Wang et al. TBME 2017 Alg. 1
 * (ventanas completas, solape L−1, sin clamp: la señal limpia no lo activa).
 */
function posOffline(
  r: number[],
  g: number[],
  b: number[],
  L: number,
): number[] {
  const N = r.length;
  const H = new Array<number>(N).fill(0);
  for (let n = L - 1; n < N; n++) {
    const m = n - L + 1;
    let mr = 0;
    let mg = 0;
    let mb = 0;
    for (let i = m; i <= n; i++) {
      mr += r[i]!;
      mg += g[i]!;
      mb += b[i]!;
    }
    mr /= L;
    mg /= L;
    mb /= L;
    const s1: number[] = [];
    const s2: number[] = [];
    for (let i = m; i <= n; i++) {
      const gn = g[i]! / mg;
      const bn = b[i]! / mb;
      const rn = r[i]! / mr;
      s1.push(gn - bn);
      s2.push(gn + bn - 2 * rn);
    }
    const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;
    const sd = (a: number[], mu: number): number =>
      Math.sqrt(a.reduce((x, y) => x + (y - mu) * (y - mu), 0) / a.length);
    const alpha = sd(s1, mean(s1)) / sd(s2, mean(s2));
    const h = s1.map((v, i) => v + alpha * s2[i]!);
    const mh = mean(h);
    for (let i = m; i <= n; i++) H[i]! += h[i - m]! - mh;
  }
  return H;
}

/** Frecuencia dominante por conteo de cruces por cero (suficiente en test). */
function dominantHz(x: number[], fs: number): number {
  let crossings = 0;
  for (let i = 1; i < x.length; i++) {
    if ((x[i - 1]! <= 0 && x[i]! > 0) || (x[i - 1]! > 0 && x[i]! <= 0)) crossings += 1;
  }
  return (crossings / 2 / x.length) * fs;
}

describe('WindowedPosOla (POS canónico en streaming)', () => {
  it('no emite nada hasta completar la primera ventana (sin fabricar)', () => {
    const pos = new WindowedPosOla();
    pos.setSampleRate(30);
    const L = pos.windowLength;
    expect(L).toBe(48);
    for (let i = 0; i < L - 1; i++) {
      expect(pos.pushSample(120, 130, 110)).toBeNull();
    }
    const first = pos.pushSample(120, 130, 110);
    expect(first).not.toBeNull();
    expect(first!.warm).toBe(true);
  });

  it('OLA streaming == referencia offline de Wang Alg.1 (equivalencia exacta)', () => {
    const fs = 30;
    const N = 240;
    const { r, g, b } = synthTone(N, fs, 120, 72, 0.01);
    const pos = new WindowedPosOla();
    pos.setSampleRate(fs);
    const L = pos.windowLength;
    const olas: number[] = [];
    for (let i = 0; i < N; i++) {
      const s = pos.pushSample(r[i]!, g[i]!, b[i]!);
      if (s) olas.push(s.ola);
    }
    const H = posOffline(r, g, b, L);
    // `ola` emitido al completar la ventana que cierra t0 == H[t0] canónico.
    // Primeras (N−L+1) emisiones corresponden a t0 = 0..N−L. Tolerancia
    // ABSOLUTA escalada al rango (H cruza cero: el error relativo explotaría
    // por ruido fp en los cruces aunque el valor sea bit a bit correcto).
    expect(olas.length).toBe(N - L + 1);
    const peak = Math.max(...H.map((v) => Math.abs(v)));
    expect(peak).toBeGreaterThan(1e-6);
    let maxAbs = 0;
    for (let k = 0; k < olas.length; k++) {
      maxAbs = Math.max(maxAbs, Math.abs(olas[k]! - H[k]!));
    }
    expect(maxAbs).toBeLessThan(1e-9 * peak);
  });

  it('recupera 72 lpm con DC claro (200) y oscuro (40): independencia del tono', () => {
    for (const dc of [40, 200]) {
      const fs = 30;
      const N = 300;
      const { r, g, b } = synthTone(N, fs, dc, 72, 0.01);
      const pos = new WindowedPosOla();
      pos.setSampleRate(fs);
      const inst: number[] = [];
      let conf = 0;
      for (let i = 0; i < N; i++) {
        const s = pos.pushSample(r[i]!, g[i]!, b[i]!);
        if (s) {
          inst.push(s.instant);
          conf = s.confidence;
        }
      }
      const f = dominantHz(inst.slice(-180), fs);
      expect(f).toBeGreaterThan(1.2 * 0.9);
      expect(f).toBeLessThan(1.2 * 1.1);
      expect(conf).toBeGreaterThan(0.3);
      expect(Number.isFinite(pos.alpha)).toBe(true);
    }
  });

  it('canales planos (σ2≈0): congela α, sin NaN, confianza ~0', () => {
    const pos = new WindowedPosOla();
    pos.setSampleRate(30);
    let last: ReturnType<WindowedPosOla['pushSample']> = null;
    for (let i = 0; i < 120; i++) {
      last = pos.pushSample(100, 100, 100);
    }
    expect(last).not.toBeNull();
    expect(Number.isFinite(last!.instant)).toBe(true);
    expect(Number.isFinite(last!.alpha)).toBe(true);
    expect(last!.confidence).toBeLessThan(0.5);
  });

  it('reset vacía ventana y OLA (sin estado arrastrado)', () => {    const pos = new WindowedPosOla();
    pos.setSampleRate(30);
    const { r, g, b } = synthTone(120, 30, 120, 72, 0.01);
    for (let i = 0; i < 120; i++) pos.pushSample(r[i]!, g[i]!, b[i]!);
    pos.reset();
    expect(pos.pushSample(120, 130, 110)).toBeNull();
  });

  it('rechaza muestras no finitas sin corromper el estado', () => {
    const pos = new WindowedPosOla();
    pos.setSampleRate(30);
    const { r, g, b } = synthTone(120, 30, 120, 72, 0.01);
    for (let i = 0; i < 120; i++) pos.pushSample(r[i]!, g[i]!, b[i]!);
    expect(pos.pushSample(NaN, 130, 110)).toBeNull();
    const s = pos.pushSample(r[0]!, g[0]!, b[0]!);
    expect(s).not.toBeNull();
    expect(Number.isFinite(s!.instant)).toBe(true);
  });

  it('spike monocanal: el clamp rezagado acota y el stream se recupera', () => {
    const fs = 30;
    const N = 420;
    const { r, g, b } = synthTone(N, fs, 120, 72, 0.01);
    // Glitch de sensor: 1 frame con verde ×5 (el clamp con escala actual lo
    // dejaría pasar al inflar su propio σ; el rezagado lo recorta).
    const gg = [...g];
    gg[150] = gg[150]! * 5;
    const pos = new WindowedPosOla();
    pos.setSampleRate(fs);
    const inst: number[] = [];
    for (let i = 0; i < N; i++) {
      const s = pos.pushSample(r[i]!, gg[i]!, b[i]!);
      if (s) inst.push(s.instant);
    }
    for (const v of inst) expect(Number.isFinite(v)).toBe(true);
    const peak = Math.max(...inst.map((v) => Math.abs(v)));
    // Sin clamp rezagado el spike llegaría a ~10; acotado a ~4σ históricas.
    expect(peak).toBeLessThan(0.5);
    // Recuperación: 6 s limpios tras el spike (ventanas que aún lo contienen
    // quedan fuera) siguen a 72 lpm.
    const f = dominantHz(inst.slice(-180), fs);
    expect(f).toBeGreaterThan(1.2 * 0.85);
    expect(f).toBeLessThan(1.2 * 1.15);
  });

  it('penumbra (DC≈5): confianza colapsa sin NaN (sensor hambriento)', () => {
    const fs = 30;
    const N = 200;
    const { r, g, b } = synthTone(N, fs, 5, 72, 0.01);
    const pos = new WindowedPosOla();
    pos.setSampleRate(fs);
    let conf = 1;
    for (let i = 0; i < N; i++) {
      const s = pos.pushSample(r[i]!, g[i]!, b[i]!);
      if (s) {
        conf = s.confidence;
        expect(Number.isFinite(s.instant)).toBe(true);
      }
    }
    expect(conf).toBeLessThan(0.3);
  });
});
