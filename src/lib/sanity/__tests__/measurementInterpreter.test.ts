import { describe, expect, it } from 'vitest';
import { interpretMeasurement } from '../measurementInterpreter';
import type { VitalReading } from '../measurementInterpreter';
import type { IntegritySnapshot } from '../integritySentinel';

function vital(status: string, value: unknown, provenance: unknown = { algorithm: 'x' }): VitalReading {
  return { status, value, confidence: 0.9, provenance };
}

const FULL_VITALS: Record<string, VitalReading> = {
  heartRate: vital('VALID', 72),
  spo2: vital('VALID', 97),
  bloodPressure: vital('VALID', { systolic: 120, diastolic: 80 }),
  respiration: vital('VALID', 16),
  arrhythmia: { status: 'VALID', value: { status: 'NORMAL', count: 0 } },
};

describe('interpretMeasurement', () => {
  it('medición completa con buena SQI → HIGH', () => {
    const r = interpretMeasurement({ vitals: FULL_VITALS, signalQuality: 90 });
    expect(r.level).toBe('HIGH');
    expect(r.score).toBeGreaterThanOrEqual(80);
    expect(r.perVital.filter((v) => v.usable)).toHaveLength(5);
  });

  it('sin vitales usables → NONE y cautela explícita', () => {
    const r = interpretMeasurement({
      vitals: {
        heartRate: vital('INSUFFICIENT_DATA', null, undefined),
        spo2: vital('LOW_SIGNAL', null, undefined),
        bloodPressure: vital('INSUFFICIENT_DATA', null, undefined),
      },
      signalQuality: 10,
    });
    expect(r.level).toBe('NONE');
    expect(r.cautions.some((c) => c.includes('Ningún vital'))).toBe(true);
    expect(r.summary).toContain('Sin lectura confiable');
  });

  it('vital usable sin provenance genera cautela', () => {
    const r = interpretMeasurement({
      vitals: { ...FULL_VITALS, spo2: vital('VALID', 97, null) },
      signalQuality: 90,
    });
    expect(r.cautions.some((c) => c.includes('procedencia'))).toBe(true);
  });

  it('incidentes CRITICAL de integridad degradan el score y agregan cautela', () => {
    const integrity: IntegritySnapshot = {
      report: { totalIncidents: 1, distinctIncidents: 1, bySeverity: { INFO: 0, WARN: 0, CRITICAL: 1 }, byType: {}, lastIncidentAt: 1 },
      incidents: [{
        incident: 'TIMESTAMP_INCOHERENT', severity: 'CRITICAL', subject: 'pipeline',
        detail: 'x', action: 'BLOCK_RESULT', count: 1, firstSeenAt: 1, lastSeenAt: 1,
      }],
    };
    const r = interpretMeasurement({ vitals: FULL_VITALS, signalQuality: 90, integrity });
    expect(r.score).toBeLessThan(interpretMeasurement({ vitals: FULL_VITALS, signalQuality: 90 }).score);
    expect(r.cautions.some((c) => c.includes('integridad'))).toBe(true);
  });

  it('siempre incluye el disclaimer de no-clinical', () => {
    const r = interpretMeasurement({ vitals: FULL_VITALS, signalQuality: 90 });
    expect(r.cautions.some((c) => c.includes('no sustituye una medición clínica'))).toBe(true);
  });

  it('es determinista: mismas entradas → misma salida', () => {
    const a = interpretMeasurement({ vitals: FULL_VITALS, signalQuality: 75 });
    const b = interpretMeasurement({ vitals: FULL_VITALS, signalQuality: 75 });
    expect(a).toEqual(b);
  });
});
