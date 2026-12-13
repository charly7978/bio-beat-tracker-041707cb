import { describe, expect, it } from 'vitest';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { createHealthAnalysisPayload } from '../healthAnalysisPayload';

describe('datos enviados a IA', () => {
  it('conserva las lecturas reales sin redondearlas', () => {
    const v = createDefaultVitalSignsResult();
    Object.assign(v.heartRate, { value: 102.4, status: 'VALID' });
    Object.assign(v.spo2, { value: 93.6, status: 'VALID' });
    Object.assign(v.bloodPressure, { value: { systolic: 141.2, diastolic: 91.3 }, status: 'VALID' });
    expect(createHealthAnalysisPayload(v, 80, 'alert')).toMatchObject({
      heartRate: 102.4, spo2: 93.6, systolic: 141.2, diastolic: 91.3, quality: 80, mode: 'alert',
    });
  });

  it('excluye valores inválidos y no los sustituye por normales', () => {
    const v = createDefaultVitalSignsResult();
    Object.assign(v.heartRate, { value: 72, status: 'VALID' });
    Object.assign(v.spo2, { value: 82, status: 'NO_VALID_SIGNAL' });
    Object.assign(v.bloodPressure, { value: { systolic: 190, diastolic: 120 }, status: 'WARMUP' });
    const payload = createHealthAnalysisPayload(v, 80, 'alert')!;
    expect(payload).toEqual({ heartRate: 72, quality: 80, mode: 'alert' });
    expect(payload).not.toHaveProperty('spo2');
    expect(payload).not.toHaveProperty('systolic');
  });

  it('sin ninguna lectura válida no realiza una consulta', () => {
    expect(createHealthAnalysisPayload(createDefaultVitalSignsResult(), 80, 'alert')).toBeNull();
  });
});
