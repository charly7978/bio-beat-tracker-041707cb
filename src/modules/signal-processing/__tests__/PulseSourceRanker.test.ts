import { describe, it, expect } from 'vitest';
import { PulseSourceRanker, type PulseSourceContext } from '../PulseSourceRanker';
import { OPTICAL_ANALYSIS_DEFAULTS, PULSE_SOURCE_RANKING } from '../../../config/signalProcessing';

const FPS = 30;
const DT = 1000 / FPS;
const CLEAN: PulseSourceContext = { redClip: 0, greenClip: 0, motion: 0, frozen: false };

/** Pulso cardíaco de 72 lpm en log-absorbancia. */
const pulse = (i: number, amplitude: number) => amplitude * Math.sin(2 * Math.PI * 1.2 * (i / FPS));

/** Ruido determinista de banda ancha (LCG), sin periodicidad cardíaca. */
function noiseSeries(amplitude: number) {
  let state = 12345;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return (state / 0xffffffff - 0.5) * 2 * amplitude;
  };
}

function run(
  ranker: PulseSourceRanker, seconds: number,
  sample: (i: number) => [number, number], ctx: PulseSourceContext = CLEAN, startFrame = 0,
) {
  const weights: number[] = [];
  const n = Math.round(seconds * FPS);
  for (let i = startFrame; i < startFrame + n; i++) {
    const [red, green] = sample(i);
    weights.push(ranker.observe(red, green, 1000 + i * DT, ctx));
  }
  return weights;
}

describe('PulseSourceRanker', () => {
  it('arranca en la mezcla fija y no cambia por microventajas entre fuentes equivalentes', () => {
    const ranker = new PulseSourceRanker(FPS);
    // El verde pulsa un 5 % más que el rojo: ventaja real pero irrelevante.
    const weights = run(ranker, 20, (i) => [pulse(i, 0.004), pulse(i, 0.0042)]);
    const snap = ranker.snapshot();
    expect(snap.active).toBe('RG');
    expect(snap.reason).toBe('DEFAULT');
    expect(weights.every((w) => w === OPTICAL_ANALYSIS_DEFAULTS.greenWeight)).toBe(true);
    expect(snap.sqiBySource.RG).toBeGreaterThan(0.5);
  });

  it('gana el rojo cuando el verde es ruido, solo tras sostener la ventaja', () => {
    const ranker = new PulseSourceRanker(FPS);
    const noise = noiseSeries(0.02);
    const sample = (i: number): [number, number] => [pulse(i, 0.004), noise()];

    // Antes de completar ventana + permanencia no puede haber cambiado.
    const early = (PULSE_SOURCE_RANKING.settleMs + PULSE_SOURCE_RANKING.minWindowMs + PULSE_SOURCE_RANKING.dwellMs) / 1000 - 0.5;
    run(ranker, early, sample);
    expect(ranker.active).toBe('RG');

    run(ranker, 8, sample, CLEAN, Math.round(early * FPS));
    const snap = ranker.snapshot();
    expect(snap.active).toBe('RED');
    expect(snap.sqiBySource.RED).toBeGreaterThan(snap.sqiBySource.GREEN + PULSE_SOURCE_RANKING.switchMargin);
    expect(snap.greenWeight).toBe(0);
  });

  it('el cambio de fuente es un fundido: el peso nunca salta entre cuadros', () => {
    const ranker = new PulseSourceRanker(FPS);
    const noise = noiseSeries(0.02);
    const weights = run(ranker, 16, (i) => [pulse(i, 0.004), noise()]);
    const maxStep = DT / PULSE_SOURCE_RANKING.crossfadeMs + 1e-9;
    for (let i = 1; i < weights.length; i++) {
      expect(Math.abs(weights[i] - weights[i - 1])).toBeLessThanOrEqual(maxStep);
    }
    expect(weights[weights.length - 1]).toBe(0);
  });

  it('con evidencia congelada (artefacto o presión excesiva) no cambia de fuente', () => {
    const ranker = new PulseSourceRanker(FPS);
    const noise = noiseSeries(0.02);
    run(ranker, 16, (i) => [pulse(i, 0.004), noise()], { ...CLEAN, frozen: true });
    const snap = ranker.snapshot();
    expect(snap.active).toBe('RG');
    expect(snap.reason).toBe('FROZEN');
    expect(snap.greenWeight).toBe(OPTICAL_ANALYSIS_DEFAULTS.greenWeight);
  });

  it('un canal recortado pierde frente al otro con la misma onda', () => {
    const ranker = new PulseSourceRanker(FPS);
    run(ranker, 16, (i) => [pulse(i, 0.004), pulse(i, 0.004)], { ...CLEAN, redClip: 0.9 });
    const snap = ranker.snapshot();
    expect(snap.sqiBySource.RED).toBeLessThan(snap.sqiBySource.GREEN * 0.2);
    expect(snap.active).toBe('GREEN');
  });

  it('breakSegment conserva la fuente ganada; reset vuelve a la mezcla fija', () => {
    const ranker = new PulseSourceRanker(FPS);
    const noise = noiseSeries(0.02);
    run(ranker, 16, (i) => [pulse(i, 0.004), noise()]);
    expect(ranker.active).toBe('RED');
    ranker.breakSegment();
    expect(ranker.active).toBe('RED');
    expect(ranker.snapshot().sqiBySource.RED).toBe(0);
    ranker.reset();
    expect(ranker.active).toBe('RG');
    expect(ranker.greenWeight).toBe(OPTICAL_ANALYSIS_DEFAULTS.greenWeight);
  });
});

it.each([15, 30, 60, 120])('conserva una ventana completa y sigue el canal aprovechable a %i Hz', hz => {
  const ranker = new PulseSourceRanker(hz);
  let selectedAt = 0;
  for (let i = 0; i < hz * 10; i++) {
    const t = i * 1000 / hz;
    const wave = 0.004 * Math.sin(2 * Math.PI * 1.2 * t / 1000);
    ranker.observe(wave, wave, 1000 + t, { ...CLEAN, redClip: .95 });
    if (!selectedAt && ranker.active === 'GREEN') selectedAt = t;
  }
  expect(ranker.active).toBe('GREEN');
  expect(selectedAt).toBeGreaterThanOrEqual(6500);
  expect(selectedAt).toBeLessThan(7300);
  expect(ranker.greenWeight).toBe(1);
});
