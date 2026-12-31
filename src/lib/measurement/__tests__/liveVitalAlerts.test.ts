import { describe, expect, it } from 'vitest';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { deriveLiveVitalAlert, LiveAlertTracker } from '../liveVitalAlerts';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

function vitals(hr = 72, spo2 = 98, systolic = 120, diastolic = 80) {
  const v = createDefaultVitalSignsResult();
  Object.assign(v.heartRate, { value: hr, status: 'VALID', provenance: { algorithm: 'hr' } });
  Object.assign(v.spo2, { value: spo2, status: 'VALID', provenance: { algorithm: 'spo2' } });
  Object.assign(v.bloodPressure, { value: { systolic, diastolic }, status: 'VALID', provenance: { algorithm: 'bp' } });
  return v;
}

describe('alertas de valores medidos', () => {
  it('pulso 105 y SpO2 94 generan avisos con los valores exactos', () => {
    const alert = deriveLiveVitalAlert(vitals(105, 94), 90)!;
    expect(alert.triggers).toEqual(expect.arrayContaining(['HR_HIGH', 'SPO2_BELOW_USUAL']));
    expect(alert.readings.map(r => r.value)).toEqual([105, 94]);
  });

  it('presión 145/95 queda marcada para confirmación, sin inventar otra cifra', () => {
    const alert = deriveLiveVitalAlert(vitals(72, 98, 145, 95), 90)!;
    expect(alert.triggers).toContain('BP_ELEVATED');
    expect(alert.readings).toEqual([{ id: 'bloodPressure', label: 'Presión', value: { systolic: 145, diastolic: 95 }, unit: 'mmHg' }]);
  });

  it('SpO2 87 requiere evaluación urgente', () => {
    expect(deriveLiveVitalAlert(vitals(72, 87), 90)?.level).toBe('URGENT_MEDICAL_EVALUATION');
  });

  it('un valor inválido o calidad 39 no producen alerta', () => {
    const invalid = vitals(180);
    invalid.heartRate.status = 'NO_VALID_SIGNAL';
    expect(deriveLiveVitalAlert(invalid, 90)).toBeNull();
    expect(deriveLiveVitalAlert(vitals(180), 39)).toBeNull();
  });

  it('cobertura parcial normal no se presenta como alerta clínica', () => {
    const partial = vitals();
    partial.spo2.status = 'NO_VALID_SIGNAL';
    partial.bloodPressure.status = 'NO_VALID_SIGNAL';
    expect(deriveLiveVitalAlert(partial, 90)).toBeNull();
  });
});

describe('persistencia y límite de consultas', () => {
  it('exige ocho segundos, conserva ante pausa breve y sale tras cuatro segundos normales', () => {
    const tracker = new LiveAlertTracker();
    const high = vitals(110);
    const normal = vitals();
    const enter = VITAL_THRESHOLDS.ESCALATION.LIVE_ENTER_MS;
    expect(tracker.observe(high, 90, 1000).alert).toBeNull();
    expect(tracker.observe(high, 90, 1000 + enter - 1).alert).toBeNull();
    expect(tracker.observe(high, 90, 1000 + enter).alert?.readings[0].value).toBe(110);
    expect(tracker.observe(normal, 90, 1000 + enter + 1000).alert).not.toBeNull();
    expect(tracker.observe(normal, 90, 1000 + enter + 1000 + VITAL_THRESHOLDS.ESCALATION.LIVE_EXIT_MS).alert).toBeNull();
  });

  it('una misma alerta consulta IA una sola vez por sesión', () => {
    const tracker = new LiveAlertTracker();
    const high = vitals(110);
    const at = VITAL_THRESHOLDS.ESCALATION.LIVE_ENTER_MS;
    expect(tracker.observe(high, 90, 0).request).toBeNull();
    expect(tracker.observe(high, 90, at).request).not.toBeNull();
    expect(tracker.observe(high, 90, at + 1000).request).toBeNull();
    tracker.observe(vitals(), 90, at + 5000);
    expect(tracker.observe(high, 90, at + 10000).request).toBeNull();
  });
});
