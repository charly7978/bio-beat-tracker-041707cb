import { describe, it, expect } from 'vitest';
import { MotionArtifactCanceller } from '../MotionArtifactCanceller';
import { BandpassFilter } from '../BandpassFilter';

const FS = 30;
const DT = 1000 / FS;

/** Ruido determinista (LCG) en [-1, 1]. */
function noiseSource(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x7fffffff - 1;
  };
}

interface Scene {
  seconds: number;
  /** Corrimiento del dedo (fracción de cuadro) en el cuadro n. */
  shift: (n: number, t: number) => number;
  /** Cuánto del corrimiento se cuela en el pulso. */
  coupling: number;
  /** Bamboleo del centroide sincrónico con el latido (reposo). */
  cardiacWobble?: number;
  breakAtSeconds?: number;
  resetAtSeconds?: number;
}

function run(scene: Scene) {
  const canceller = new MotionArtifactCanceller(FS);
  const bandInput = new BandpassFilter(FS, 4.5);
  const bandClean = new BandpassFilter(FS, 4.5);
  const jitter = noiseSource(7);
  const total = Math.round(scene.seconds * FS);
  const input: number[] = [], output: number[] = [], clean: number[] = [], states: string[] = [];
  for (let n = 0; n < total; n++) {
    const t = n / FS;
    if (scene.breakAtSeconds !== undefined && n === Math.round(scene.breakAtSeconds * FS)) {
      canceller.breakSegment(); bandInput.reset(); bandClean.reset();
    }
    if (scene.resetAtSeconds !== undefined && n === Math.round(scene.resetAtSeconds * FS)) {
      canceller.reset(); bandInput.reset(); bandClean.reset();
    }
    const beat = Math.sin(2 * Math.PI * 1.2 * t) + 0.35 * Math.sin(2 * Math.PI * 2.4 * t + 0.6);
    const pulse = 0.01 * beat;
    const shift = scene.shift(n, t);
    const centroid = 0.5 + shift + (scene.cardiacWobble ?? 0) * beat + 1e-4 * jitter();
    const refs = canceller.references;
    refs[0] = centroid; refs[1] = 0.5 + 1e-4 * jitter(); refs[2] = 0.9 + 5e-4 * jitter();
    refs[3] = 0; refs[4] = 0; refs[5] = 0;
    const d = bandInput.filter(pulse + scene.coupling * shift);
    const c = bandClean.filter(pulse);
    input.push(d); clean.push(c);
    output.push(canceller.process(d, n * DT));
    states.push(canceller.snapshot().state);
  }
  return { input, output, clean, states, canceller };
}

function errorPower(a: number[], b: number[], fromS: number, toS: number): number {
  let acc = 0, count = 0;
  for (let n = Math.round(fromS * FS); n < Math.round(toS * FS); n++) { acc += (a[n] - b[n]) ** 2; count++; }
  return acc / count;
}

/**
 * Sacudidas de 0,8 s cada 4 s, a partir del segundo 5. La amplitud queda por
 * encima del reposo medido en teléfonos reales (centroide ~3e-3 RMS).
 */
function bursts() {
  const wander = noiseSource(99);
  let level = 0;
  return (_n: number, t: number) => {
    const active = t >= 5 && (t % 4) < 0.8;
    level = active ? 0.8 * level + 0.05 * wander() : level * 0.5;
    return level;
  };
}

describe('MotionArtifactCanceller', () => {
  it('en reposo devuelve la señal sin tocarla', () => {
    const r = run({ seconds: 20, shift: () => 0, coupling: 0.4 });
    expect(r.output).toEqual(r.input);
    expect(r.canceller.snapshot().learnedSamples).toBe(0);
  });

  it('aprende el acople del dedo y resta el micromovimiento', () => {
    const r = run({ seconds: 40, shift: bursts(), coupling: 0.4 });
    const before = errorPower(r.input, r.clean, 25, 40);
    const after = errorPower(r.output, r.clean, 25, 40);
    expect(before).toBeGreaterThan(0);
    expect(after).toBeLessThan(before * 0.4);
    expect(r.states).toContain('CANCELLING');
    expect(r.canceller.snapshot().removedFraction).toBeGreaterThan(0.2);
  });

  it('no resta nada cuando el movimiento no se cuela en el pulso', () => {
    const r = run({ seconds: 40, shift: bursts(), coupling: 0 });
    const added = errorPower(r.output, r.clean, 5, 40);
    const pulsePower = errorPower(r.clean, r.clean.map(() => 0), 5, 40);
    expect(added).toBeLessThan(pulsePower * 0.02);
  });

  it('no cancela el latido aunque el dedo se mueva al ritmo del pulso', () => {
    const r = run({ seconds: 30, shift: () => 0, coupling: 0, cardiacWobble: 2e-3 });
    expect(r.output).toEqual(r.input);
  });

  it('un corte de señal conserva lo aprendido; un reinicio lo olvida', () => {
    const kept = run({ seconds: 40, shift: bursts(), coupling: 0.4, breakAtSeconds: 30 });
    expect(kept.canceller.snapshot().learnedSamples).toBeGreaterThan(20);
    expect(errorPower(kept.output, kept.clean, 33, 40))
      .toBeLessThan(errorPower(kept.input, kept.clean, 33, 40) * 0.5);

    const forgotten = run({ seconds: 31, shift: bursts(), coupling: 0.4, resetAtSeconds: 30 });
    expect(forgotten.canceller.snapshot().learnedSamples).toBe(0);
  });

  it('entradas no finitas no contaminan el estado', () => {
    const c = new MotionArtifactCanceller(FS);
    c.references[0] = Number.NaN;
    expect(Number.isNaN(c.process(Number.NaN, 0))).toBe(true);
    c.references[3] = Number.POSITIVE_INFINITY;
    for (let n = 1; n < 120; n++) expect(Number.isFinite(c.process(0.001 * Math.sin(n), n * DT))).toBe(true);
  });
});
