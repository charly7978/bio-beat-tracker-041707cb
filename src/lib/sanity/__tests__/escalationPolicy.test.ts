import { describe, expect, it } from 'vitest';
import { evaluateEscalation } from '../escalationPolicy';
import { interpretMeasurement } from '../measurementInterpreter';
import type { VitalReading } from '../measurementInterpreter';

function vital(status: string, value: unknown): VitalReading {
  return { status, value, confidence: 0.9, provenance: { algorithm: 'x' } };
}

function interpFor(vitals: Record<string, VitalReading>, sq = 90) {
  return interpretMeasurement({ vitals, signalQuality: sq });
}

const HEALTHY: Record<string, VitalReading> = {
  heartRate: vital('VALID', 72),
  spo2: vital('VALID', 97),
  bloodPressure: vital('VALID', { systolic: 120, diastolic: 80 }),
  respiration: vital('VALID', 16),
  arrhythmia: { status: 'VALID', value: { status: 'NORMAL', count: 0 } },
};

describe('evaluateEscalation', () => {
  it('medición sana completa → NONE sin mensaje', () => {
    const d = evaluateEscalation(HEALTHY, interpFor(HEALTHY));
    expect(d.level).toBe('NONE');
    expect(d.triggers).toEqual([]);
    expect(d.message).toBe('');
    expect(d.policyVersion).toBe('escalation-v1');
  });

  it('señal insuficiente → REPEAT_MEASUREMENT (nunca escalar sobre ruido)', () => {
    const bad: Record<string, VitalReading> = {
      heartRate: vital('INSUFFICIENT_DATA', null),
      spo2: vital('INSUFFICIENT_DATA', null),
      bloodPressure: vital('INSUFFICIENT_DATA', null),
    };
    const d = evaluateEscalation(bad, interpFor(bad, 10));
    expect(d.level).toBe('REPEAT_MEASUREMENT');
    expect(d.message).toContain('Repite la medición');
  });

  it('PA 185/125 válida → CONTACT_HEALTHCARE_PROFESSIONAL', () => {
    const v = { ...HEALTHY, bloodPressure: vital('VALID', { systolic: 185, diastolic: 125 }) };
    const d = evaluateEscalation(v, interpFor(v));
    expect(d.level).toBe('CONTACT_HEALTHCARE_PROFESSIONAL');
    expect(d.triggers).toContain('BP_HIGH');
    expect(d.message).toContain('profesional de salud');
    expect(d.message).not.toMatch(/diagnóstico|medicamento|aspirina/i);
  });

  it('PA 210/135 válida → URGENT_MEDICAL_EVALUATION', () => {
    const v = { ...HEALTHY, bloodPressure: vital('VALID', { systolic: 210, diastolic: 135 }) };
    const d = evaluateEscalation(v, interpFor(v));
    expect(d.level).toBe('URGENT_MEDICAL_EVALUATION');
    expect(d.triggers).toContain('BP_EXTREME');
  });

  it('SpO2 89 válido → CONTACT; SpO2 87 → URGENT', () => {
    const c = { ...HEALTHY, spo2: vital('VALID', 89) };
    expect(evaluateEscalation(c, interpFor(c)).level).toBe('CONTACT_HEALTHCARE_PROFESSIONAL');
    const u = { ...HEALTHY, spo2: vital('VALID', 87) };
    expect(evaluateEscalation(u, interpFor(u)).level).toBe('URGENT_MEDICAL_EVALUATION');
  });

  it('FC 35 válida → CONTACT; FC 160 → CONTACT', () => {
    const lo = { ...HEALTHY, heartRate: vital('VALID', 35) };
    expect(evaluateEscalation(lo, interpFor(lo)).level).toBe('CONTACT_HEALTHCARE_PROFESSIONAL');
    const hi = { ...HEALTHY, heartRate: vital('VALID', 160) };
    expect(evaluateEscalation(hi, interpFor(hi)).level).toBe('CONTACT_HEALTHCARE_PROFESSIONAL');
  });

  it('valor extremo con status NO válido NO escala (solo repetir)', () => {
    const v = {
      ...HEALTHY,
      bloodPressure: vital('INSUFFICIENT_DATA', { systolic: 250, diastolic: 150 }),
    };
    const d = evaluateEscalation(v, interpFor(v));
    expect(d.level).not.toBe('CONTACT_HEALTHCARE_PROFESSIONAL');
    expect(d.level).not.toBe('URGENT_MEDICAL_EVALUATION');
  });

  it('cobertura parcial sin extremos → MONITOR_TREND', () => {
    const v: Record<string, VitalReading> = {
      heartRate: vital('VALID', 72),
      spo2: vital('INSUFFICIENT_DATA', null),
      bloodPressure: vital('INSUFFICIENT_DATA', null),
    };
    const d = evaluateEscalation(v, interpFor(v));
    expect(d.level).toBe('MONITOR_TREND');
    expect(d.triggers).toContain('PARTIAL_COVERAGE');
  });

  it('es determinista: misma entrada → misma decisión', () => {
    const v = { ...HEALTHY, spo2: vital('VALID', 89) };
    const interp = interpFor(v);
    expect(evaluateEscalation(v, interp)).toEqual(evaluateEscalation(v, interp));
  });
});
