import { describe, expect, it } from 'vitest';
import { buildMeasurementWorld, worldHash, MEASUREMENT_WORLD_VERSION } from '../measurementWorld';
import { interpretMeasurement } from '../measurementInterpreter';
import { evaluateEscalation } from '../escalationPolicy';
import type { VitalReading } from '../measurementInterpreter';
import type { IntegritySnapshot } from '../integritySentinel';

function vital(status: string, value: unknown, provenance: unknown = { algorithm: 'x' }): VitalReading {
  return { status, value, confidence: 0.9, provenance };
}

const VITALS: Record<string, VitalReading> = {
  heartRate: vital('VALID', 72),
  spo2: vital('VALID', 97),
  bloodPressure: vital('VALID', { systolic: 120, diastolic: 80 }),
  respiration: vital('VALID', 16),
  arrhythmia: { status: 'VALID', value: { status: 'NORMAL', count: 0 } },
};

function build(over: Partial<Parameters<typeof buildMeasurementWorld>[0]> = {}) {
  const interpretation = interpretMeasurement({ vitals: VITALS, signalQuality: 90 });
  const escalation = evaluateEscalation(VITALS, interpretation);
  return buildMeasurementWorld({
    vitals: VITALS,
    perVitalUsable: Object.fromEntries(interpretation.perVital.map((v) => [v.name, v.usable])),
    signalQuality: 90,
    interpretation,
    escalation,
    timestampMs: 12345,
    ...over,
  });
}

describe('buildMeasurementWorld', () => {
  it('produce mundo versionado y determinista', () => {
    const a = build();
    const b = build();
    expect(a.version).toBe(MEASUREMENT_WORLD_VERSION);
    expect(worldHash(a)).toBe(worldHash(b));
    expect(worldHash(a)).toMatch(/^[0-9a-f]+$/);
  });

  it('PA se aplana a "sys/dia" ySpO2 queda numérico', () => {
    const w = build();
    expect(w.vitals.bloodPressure.value).toBe('120/80');
    expect(w.vitals.spo2.value).toBe(97);
    expect(w.vitals.heartRate.usable).toBe(true);
  });

  it('vital usable sin provenance genera contradicción explícita', () => {
    const vitals = { ...VITALS, spo2: vital('VALID', 97, null) };
    const interp = interpretMeasurement({ vitals, signalQuality: 90 });
    const w = buildMeasurementWorld({
      vitals,
      perVitalUsable: Object.fromEntries(interp.perVital.map((v) => [v.name, v.usable])),
      signalQuality: 90,
      interpretation: interp,
      escalation: evaluateEscalation(vitals, interp),
      timestampMs: 1,
    });
    expect(w.contradictions).toContain('VITAL_WITHOUT_PROVENANCE:spo2');
    expect(w.vitals.spo2.hasProvenance).toBe(false);
  });

  it('incidentes CRITICAL activos aparecen en contradicciones e integrity', () => {
    const integrity: IntegritySnapshot = {
      report: { totalIncidents: 1, distinctIncidents: 1, bySeverity: { INFO: 0, WARN: 0, CRITICAL: 1 }, byType: {}, lastIncidentAt: 1 },
      incidents: [{
        incident: 'TIMESTAMP_INCOHERENT', severity: 'CRITICAL', subject: 'pipeline',
        detail: 'x', action: 'BLOCK_RESULT', count: 1, firstSeenAt: 1, lastSeenAt: 1,
      }],
    };
    const w = build({ integrity });
    expect(w.integrity.criticalIncidents).toBe(1);
    expect(w.integrity.activeIncidentTypes).toContain('TIMESTAMP_INCOHERENT');
    expect(w.contradictions).toContain('ACTIVE_CRITICAL_INCIDENTS:1');
  });

  it('hash cambia si cambia cualquier campo anidado (no colisiona por claves)', () => {
    const a = build();
    const b = build({ signalQuality: 91 });
    expect(worldHash(a)).not.toBe(worldHash(b));
    const c = build({ timestampMs: 999 });
    expect(worldHash(a)).not.toBe(worldHash(c));
  });
});
