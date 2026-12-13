import { describe, expect, it } from 'vitest';
import { MeasurementCopilot, copilotSessionComplete, type CopilotFeatures } from '../measurementCopilot';

const good: CopilotFeatures = { contact: true, seal: .95, pulsatility: .4, pressureScore: .5,
  pressure: 'IDEAL', clipHigh: .01, clipLow: .01, motion: .01, sqi: .8, periodicity: .85, proven: true };
function feed(model: MeasurementCopilot, from: number, to: number, features = good) {
  for (let t = from; t <= to; t += 40) model.observeFeatures(features, t);
}

describe('copiloto: evidencia y tiempo útil', () => {
  it('completa exactamente con 60 segundos buenos acumulados, no antes', () => {
    expect(copilotSessionComplete(59_999)).toBe(false);
    expect(copilotSessionComplete(60_000)).toBe(true);
    expect(copilotSessionComplete(NaN)).toBe(false);
    const model = new MeasurementCopilot();
    feed(model, 0, 80_000);
    expect(model.snapshot.usefulMs).toBe(60_000);
    expect(model.snapshot.condition).toBe('CLEAN');
  });
  it('sin prueba de pulso no cuenta aunque SQI y cobertura sean altos', () => {
    const model = new MeasurementCopilot();
    feed(model, 0, 100_000, { ...good, proven: false });
    expect(model.snapshot.usefulMs).toBe(0);
    expect(copilotSessionComplete(model.snapshot.usefulMs)).toBe(false);
  });
  it.each([
    { contact: false }, { pressure: 'HEAVY' as const }, { clipHigh: .6 },
    { clipLow: .6 }, { sqi: .01 }, { periodicity: 0 }, { proven: false },
  ])('la inercia del modelo no cuenta cuadros malos: %o', bad => {
    const model = new MeasurementCopilot();
    feed(model, 0, 10_000);
    const before = model.snapshot.usefulMs;
    feed(model, 10_040, 12_000, { ...good, ...bad });
    expect(model.snapshot.usefulMs).toBe(before);
    feed(model, 12_040, 20_000);
    expect(model.snapshot.usefulMs).toBeGreaterThan(before);
  });
  it('las pausas y los timestamps duplicados no añaden tiempo ni borran lo acumulado', () => {
    const model = new MeasurementCopilot();
    feed(model, 0, 10_000);
    const before = model.snapshot.usefulMs;
    model.observeFeatures(good, 12_000);
    expect(model.snapshot.usefulMs).toBe(before);
    model.observeFeatures({ ...good, contact: false }, 12_000);
    model.observeFeatures(good, 11_000);
    expect(model.snapshot.usefulMs).toBe(before);
    model.observeFeatures(good, 12_040);
    expect(model.snapshot.usefulMs).toBe(before + 40);
    model.reset();
    expect(model.snapshot.usefulMs).toBe(0);
    expect(model.snapshot.condition).toBe('NO_FINGER');
  });
  it('cuenta tiempo real con cadencias distintas, no cantidad de cuadros', () => {
    const counts: number[] = [];
    for (const step of [20, 40, 100]) {
      const model = new MeasurementCopilot();
      for (let t = 0; t <= 40_000; t += step) model.observeFeatures(good, t);
      counts.push(model.snapshot.usefulMs);
    }
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThan(800);
    expect(Math.min(...counts)).toBeGreaterThan(37_000);
  });
});

it('sólo suma tiempo entre verificaciones consecutivas con SQI crudo en el mismo segmento', () => {
  const model = new MeasurementCopilot();
  let t = 1000;
  const frame = (verified = true, epoch = 1, valid = true, transferActive = false, sqi = 80) =>
    model.observe({
      timestamp: t += 40, quality: 80, fingerDetected: true, contactState: 'STABLE_CONTACT',
      diagnostics: { cardiacMode: { proven: true }, sqm: { sqi, periodicity: .85, motionScore: .01 },
        placementEvidence: { seal: .95, pulsatility: .4, pressureScore: .5, pressure: 'IDEAL' },
        continuity: { epoch, valid, transferActive } },
    } as Parameters<MeasurementCopilot['observe']>[0], verified);
  for (let i=0;i<100;i++) frame();
  const before = model.snapshot.usefulMs;
  expect(before).toBeGreaterThan(0);
  frame(true, 2);
  frame(false);
  frame(true, 1, false);
  frame(true, 1, true, true);
  frame(true, 1, true, false, 0);
  frame();
  expect(model.snapshot.usefulMs).toBe(before);
  expect(frame().usefulMs).toBe(before+40);
});
