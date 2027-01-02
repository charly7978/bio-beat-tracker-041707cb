import { describe, it, expect } from 'vitest';
import { RECORDING_ENUMS, SessionRecorder, decodeRecording } from '../sessionRecording';
import { compareSessions, sessionSummariesToCsv, summarizeSession, type SessionSummary } from '../sessionSummary';
import type { ProcessedSignal } from '@/types/signal';

const header = { startedAt: '2027-01-02T03:00:00.000Z', version: 5, enums: RECORDING_ENUMS };

/** 10 s a 25 cuadros/s: 2 s sin dedo, 2 s inestable, 6 s estable con un corte en el segundo 7. */
function columns() {
  const n = 250;
  const make = () => new Float32Array(n);
  const c = {
    t_ms: make(), finger_detected: make(), contact_state: make(), pulse: make(), segment_breaks: make(),
    cut_cause: make(), sqi: make(), perfusion_index: make(), periodicity: make(), bpm: make(),
    motion_artifact: make(), clip_high: make(), raw_red: make(), raw_green: make(), bridged_steps: make(),
  };
  for (let i = 0; i < n; i++) {
    const s = i / 25;
    c.t_ms[i] = i * 40;
    c.finger_detected[i] = s >= 2 ? 1 : 0;
    c.contact_state[i] = s >= 4 ? 2 : s >= 2 ? 1 : 0;
    // Sin pulso durante 1 s tras el corte del segundo 7.
    c.pulse[i] = s >= 4 && !(s >= 7 && s < 8) ? 1 : 0;
    c.segment_breaks[i] = s >= 7 ? 1 : 0;
    c.cut_cause[i] = s >= 7 ? RECORDING_ENUMS.cutCause.indexOf('ROI_SHIFT') : 0;
    c.sqi[i] = 80; c.perfusion_index[i] = 0.01; c.periodicity[i] = 0.5;
    c.bpm[i] = s >= 6 ? 72 : 0;
    c.raw_red[i] = 180; c.raw_green[i] = 30;
    c.bridged_steps[i] = s >= 5 ? 3 : 0;
  }
  return c;
}

describe('resumen por sesión', () => {
  it('cuenta estabilidad, cortes y pulso sobre el tiempo real con dedo', () => {
    const s = summarizeSession(header, columns());
    expect(s.fps).toBe(25);
    expect(s.contact_s).toBeCloseTo(8, 1);
    expect(s.time_to_finger_s).toBe(2);
    expect(s.time_to_stable_s).toBe(2);
    expect(s.stable_s).toBeCloseTo(6, 1);
    expect(s.stable_pct).toBeCloseTo(75, 0);
    expect(s.pulse_s).toBeCloseTo(5, 1);
    // El corte parte el pulso en dos tramos: 3 s y 2 s.
    expect(s.longest_pulse_s).toBeCloseTo(3, 1);
    expect(s.cuts).toBe(1);
    expect(s.cut_causes).toEqual({ ROI_SHIFT: 1 });
    expect(s.cuts_per_min).toBeCloseTo(7.5, 1);
    expect(s.bridged_steps).toBe(3);
    expect(s.sqi_median).toBe(80);
    expect(s.bpm_median).toBe(72);
  });

  it('deja sin dato lo que el archivo no trae, en vez de suponerlo', () => {
    const { bridged_steps: _b, cut_cause: _c, ...old } = columns();
    const s = summarizeSession({ ...header, version: 2 }, old);
    expect(s.bridged_steps).toBeNull();
    expect(s.cut_causes).toBeNull();
    expect(s.ready_s).toBeNull();
    expect(s.useful_s).toBeNull();
    expect(s.cuts).toBe(1);
    const csv = sessionSummariesToCsv([s]).split('\n');
    const fields = csv[0].split(','), values = csv[1].split(',');
    expect(values).toHaveLength(fields.length);
    expect(values[fields.indexOf('bridged_steps')]).toBe('');
    expect(values[fields.indexOf('stable_pct')]).toBe(String(s.stable_pct));
  });

  it('compara con la anterior: más estable y menos cortes es mejor; un cambio chico es igual', () => {
    const base = summarizeSession(header, columns());
    const better: SessionSummary = { ...base, stable_pct: base.stable_pct + 10, cuts_per_min: 1, pulse_pct: base.pulse_pct + 1 };
    expect(compareSessions(better, base)).toEqual({ stable: 'better', cuts: 'better', pulse: 'same', quality: 'same' });
    expect(compareSessions(base, better).stable).toBe('worse');
    expect(compareSessions(base, better).cuts).toBe('worse');
  });

  it('la grabación lleva su propio resumen en la cabecera', () => {
    const rec = new SessionRecorder();
    rec.start(new Date('2027-01-02T00:00:00Z'));
    for (let i = 0; i < 200; i++) {
      rec.record({
        timestamp: 5000 + i * 40, rawValue: 1, filteredValue: 1, quality: 70, fingerDetected: true,
        contactState: 'STABLE_CONTACT', roi: { x: 0, y: 0, width: 1, height: 1 },
        diagnostics: { message: '', hasPulsatility: true, pulsatilityValue: 0,
          continuity: { epoch: 1, cuts: { segmentBreaks: i < 100 ? 0 : 2, contactLosses: 0, lastCause: 'EXPOSURE_STEP', bridgedSteps: 7 } } },
      } as unknown as ProcessedSignal, 70);
    }
    const { bytes } = rec.finish({ labels: {}, device: {}, camera: {}, appVersion: 't' });
    const { header: read, columns: cols } = decodeRecording(bytes);
    expect(cols.bridged_steps[199]).toBe(7);
    expect(read.session?.cuts).toBe(2);
    expect(read.session?.cut_causes).toEqual({ EXPOSURE_STEP: 2 });
    expect(read.session?.bridged_steps).toBe(7);
    expect(read.session?.stable_pct).toBe(100);
  });
});
