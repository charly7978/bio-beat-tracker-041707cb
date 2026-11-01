import { describe, it, expect } from 'vitest';
import {
  createElasticSessionState,
  updateElasticSession,
  ELASTIC_LATCH,
} from '@/lib/measurement/elasticSessionLatch';
import {
  updateMeasurementSessionLatch,
} from '@/lib/measurement/measurementSessionLatch';

function establish(state = createElasticSessionState(), peaks = 3, bpm = 72) {
  let s = state;
  const dt = 1000; // 1 s entre picos
  for (let i = 0; i < peaks; i++) {
    const r = updateElasticSession({
      state: s,
      hasUsableContact: true,
      bpm,
      rawSqi: 20,
      nowMs: 10_000 + i * dt,
      isPeak: true,
      updateLatch: updateMeasurementSessionLatch,
    });
    s = r.state;
  }
  return s;
}

describe('AU-2 elasticSessionLatch — memoria elástica', () => {
  it('estado inicial: sin copia, sin reconfirmación', () => {
    const s = createElasticSessionState();
    expect(s.elastic).toBeNull();
    expect(s.reconfirming).toBe(false);
    expect(s.resumeCount).toBe(0);
  });

  it('establece sesión normal y registra lastGoodBpm', () => {
    const s = establish();
    expect(s.latch.established).toBe(true);
    expect(s.lastGoodBpm).toBe(72);
    expect(s.elastic).toBeNull();
    expect(s.resumeCount).toBe(0);
  });

  it('pierde contacto → archiva copia elástica (no la descarta)', () => {
    const s = establish();
    const r = updateElasticSession({
      state: s,
      hasUsableContact: false,
      bpm: 72,
      rawSqi: 0,
      nowMs: 14_000,
      isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(r.state.elastic).not.toBeNull();
    expect(r.discarded).toBe(false);
    expect(r.state.lastGoodBpm).toBe(72);
  });

  it('reanuda dentro del TTL: restaura sesión y exige reconfirmación', () => {
    const s = establish();
    const lost = updateElasticSession({
      state: s, hasUsableContact: false, bpm: 72, rawSqi: 0, nowMs: 14_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    }).state;
    const resume = updateElasticSession({
      state: lost, hasUsableContact: true, bpm: 74, rawSqi: 20, nowMs: 16_000, isPeak: true,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(resume.resumed).toBe(true);
    expect(resume.state.resumeCount).toBe(1);
    expect(resume.state.latch.established).toBe(true);
    expect(resume.state.reconfirming).toBe(true);
    expect(resume.state.reconfirmPeaks).toBe(1);
  });

  it('reanudación se cierra tras RESUME_RECONFIRM_PEAKS picos buenos', () => {
    const s = establish();
    const lost = updateElasticSession({
      state: s, hasUsableContact: false, bpm: 72, rawSqi: 0, nowMs: 14_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    }).state;
    let r = updateElasticSession({
      state: lost, hasUsableContact: true, bpm: 73, rawSqi: 20, nowMs: 16_000, isPeak: true,
      updateLatch: updateMeasurementSessionLatch,
    });
    r = updateElasticSession({
      state: r.state, hasUsableContact: true, bpm: 73, rawSqi: 20, nowMs: 17_000, isPeak: true,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(r.resumed).toBe(false); // ya no es la restauración inicial
    expect(r.state.reconfirming).toBe(false);
    expect(r.state.latch.established).toBe(true);
  });

  it('rechaza reanudación con ΔHR fuera de tolerancia → reset honesto', () => {
    const s = establish(undefined, 3, 70);
    const lost = updateElasticSession({
      state: s, hasUsableContact: false, bpm: 70, rawSqi: 0, nowMs: 14_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    }).state;
    const r = updateElasticSession({
      state: lost, hasUsableContact: true, bpm: 70 + ELASTIC_LATCH.RESUME_BPM_TOLERANCE + 5, rawSqi: 20,
      nowMs: 16_000, isPeak: false, updateLatch: updateMeasurementSessionLatch,
    });
    expect(r.discarded).toBe(true);
    expect(r.resumed).toBe(false);
    expect(r.state.latch.established).toBe(false);
  });

  it('rechaza reanudación con SQI insuficiente → reset honesto', () => {
    const s = establish();
    const lost = updateElasticSession({
      state: s, hasUsableContact: false, bpm: 72, rawSqi: 0, nowMs: 14_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    }).state;
    const r = updateElasticSession({
      state: lost, hasUsableContact: true, bpm: 72, rawSqi: 1, nowMs: 16_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(r.discarded).toBe(true);
  });

  it('pasado el TTL sin contacto → descarta la copia (reset real)', () => {
    const s = establish();
    const lost = updateElasticSession({
      state: s, hasUsableContact: false, bpm: 72, rawSqi: 0, nowMs: 14_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    }).state;
    const r = updateElasticSession({
      state: lost, hasUsableContact: false, bpm: 0, rawSqi: 0,
      nowMs: 14_000 + ELASTIC_LATCH.ELASTIC_TTL_MS + 1, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(r.discarded).toBe(true);
    expect(r.state.elastic).toBeNull();
  });

  it('sin sesión previa, perder contacto NO crea copia', () => {
    const s = createElasticSessionState();
    const r = updateElasticSession({
      state: s, hasUsableContact: false, bpm: 0, rawSqi: 0, nowMs: 1000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(r.state.elastic).toBeNull();
  });

  it('no cuenta picos de reconfirmación con SQI bajo', () => {
    const s = establish();
    const lost = updateElasticSession({
      state: s, hasUsableContact: false, bpm: 72, rawSqi: 0, nowMs: 14_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    }).state;
    // Restaurar SIN pico (isPeak: false) → reconfirmPeaks = 0
    const resumed = updateElasticSession({
      state: lost, hasUsableContact: true, bpm: 73, rawSqi: 20, nowMs: 16_000, isPeak: false,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(resumed.resumed).toBe(true);
    expect(resumed.state.reconfirmPeaks).toBe(0);
    // Un pico con SQI insuficiente NO suma ni re-confirma: reset honesto.
    const r = updateElasticSession({
      state: resumed.state, hasUsableContact: true, bpm: 73, rawSqi: 1, nowMs: 17_000, isPeak: true,
      updateLatch: updateMeasurementSessionLatch,
    });
    expect(r.discarded).toBe(true);
    expect(r.state.reconfirming).toBe(false);
  });
});
