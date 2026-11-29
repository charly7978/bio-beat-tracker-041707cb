import { describe, expect, it } from 'vitest';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import { extractPhysiologicalEvidence } from '../physiologicalEvidence';
import { healthRiskAnalyzer } from '../riskAnalyzer';

function vitals(): VitalSignsResult {
  return {
    heartRate: { value: null, status: 'NO_VALID_SIGNAL' },
    spo2: { value: null, status: 'NO_VALID_SIGNAL' },
    bloodPressure: { value: null, status: 'NO_VALID_SIGNAL' },
    respiration: { value: null, status: 'NO_VALID_SIGNAL' },
    arrhythmia: {
      value: { count: 0, status: 'CALIBRANDO...', score: 0 },
      status: 'NO_VALID_SIGNAL',
    },
    signalQuality: 0,
  } as unknown as VitalSignsResult;
}

describe('physiological evidence fusion', () => {
  it('does not fill unknown measurements with normal numbers', () => {
    const e = extractPhysiologicalEvidence(vitals());
    const risk = healthRiskAnalyzer.analyze(vitals());
    expect(e.heartRate).toBeNull();
    expect(e.spo2).toBeNull();
    expect(e.bloodPressure).toBeNull();
    expect(e.observedCount).toBe(0);
    expect(risk.overall).toBeNull();
    expect(risk.timeline).toBe('INSUFFICIENT');
    expect(risk.flags).toEqual([]);
    expect(risk.recommendations[0]).toContain('parcial');
  });

  it('does not interpret tachycardia as hypoxemia', () => {
    const v = vitals();
    v.heartRate.value = 145;
    v.heartRate.status = 'VALID';
    const risk = healthRiskAnalyzer.analyze(v);
    expect(risk.categories.hypoxia).toBeNull();
    expect(risk.flags).toContain('TAQUICARDIA');
    expect(risk.flags).not.toContain('HIPOXIA_SEVERA');
    expect(risk.flags).not.toContain('DESATURACION_CRITICA');
  });

  it('recognizes preserved observed oxygenation with elevated pulse', () => {
    const v = vitals();
    v.heartRate = { ...v.heartRate, status: 'VALID', value: 145 };
    v.spo2 = { ...v.spo2, status: 'VALID', value: 98 };
    const e = extractPhysiologicalEvidence(v);
    expect(e.context).toContain('PULSO_ELEVADO_CON_SATURACION_CONSERVADA');
    expect(healthRiskAnalyzer.analyze(v).categories.hypoxia).toBe(0);
  });

  it('does not use a value whose pipeline status requires calibration', () => {
    const v = vitals();
    v.spo2 = { ...v.spo2, value: 86, status: 'REQUIRES_CALIBRATION' };
    v.bloodPressure = {
      ...v.bloodPressure,
      value: { systolic: 200, diastolic: 120 },
      status: 'REQUIRES_CALIBRATION',
    };
    const risk = healthRiskAnalyzer.analyze(v);
    expect(risk.evidence.spo2).toBeNull();
    expect(risk.evidence.bloodPressure).toBeNull();
    expect(risk.flags).not.toContain('DESATURACION_CRITICA');
    expect(risk.flags).not.toContain('CRISIS_HIPERTENSIVA');
  });

  it('does not use pulse irregularity from the rhythm learning phase', () => {
    const v = vitals();
    v.arrhythmia = {
      ...v.arrhythmia,
      status: 'VALID',
      value: { status: 'APRENDIENDO RITMO...', count: 0, score: 0.9 },
    };
    expect(extractPhysiologicalEvidence(v).pulseIrregularity).toBeNull();
  });

  it('combines independent respiratory and optical observations without adjusting SpO2', () => {
    const v = vitals();
    v.spo2 = { ...v.spo2, value: 93, status: 'VALID' };
    v.respiration = { ...v.respiration, value: 26, status: 'VALID' };
    const e = extractPhysiologicalEvidence(v);
    expect(e.context).toContain('DESCENSO_OPTICO_Y_RESPIRACION_ELEVADA');
    expect(e.spo2).toBe(93);
    expect(e.observedCount).toBe(2);
  });

  it('can report a complete no-alert case without inventing measurements', () => {
    const v = vitals();
    v.heartRate = { ...v.heartRate, value: 72, status: 'VALID' };
    v.spo2 = { ...v.spo2, value: 98, status: 'VALID' };
    v.bloodPressure = { ...v.bloodPressure, value: { systolic: 120, diastolic: 80 }, status: 'VALID' };
    v.respiration = { ...v.respiration, value: 16, status: 'VALID' };
    v.arrhythmia = { ...v.arrhythmia, value: { count: 0, status: 'RITMO NORMAL', score: 0 }, status: 'VALID' };
    const risk = healthRiskAnalyzer.analyze(v);
    expect(risk.evidence.coverage).toBe(1);
    expect(risk.timeline).toBe('NORMAL');
    expect(risk.flags).toEqual([]);
    expect(risk.overall).toBe(0);
  });
  it('accepts a reduced results-panel payload without respiration or rhythm score', () => {
    const partial = {
      heartRate: { value: 75, status: 'VALID' },
      spo2: { value: null, status: 'REQUIRES_CALIBRATION' },
      bloodPressure: { value: null, status: 'NO_VALID_SIGNAL' },
      arrhythmia: { value: { count: 0, status: 'CALIBRANDO...' }, status: 'WARMUP' },
    } as unknown as VitalSignsResult;
    const evidence = extractPhysiologicalEvidence(partial);
    expect(evidence.heartRate).toBe(75);
    expect(evidence.respiration).toBeNull();
    expect(evidence.pulseIrregularity).toBeNull();
    expect(evidence.observedCount).toBe(1);
    expect(healthRiskAnalyzer.analyze(partial).timeline).toBe('INSUFFICIENT');
  });

});
