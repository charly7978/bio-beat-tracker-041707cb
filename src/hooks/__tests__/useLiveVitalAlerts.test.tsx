import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLiveVitalAlerts } from '../useLiveVitalAlerts';
import { VitalAlertCard } from '@/components/VitalAlertCard';
import { createDefaultVitalSignsResult } from '@/lib/vitals/defaultVitalSignsResult';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

describe('contrato del panel experimental de alertas (no activado en producción)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it('no consulta con señal inválida y no muestra una respuesta de otra sesión', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    const root = createRoot(host);
    let time = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => time);
    const replies: Array<(value: string | null) => void> = [];
    const analyzeAlert = vi.fn(() => new Promise<string | null>(resolve => replies.push(resolve)));
    const vitals = createDefaultVitalSignsResult();
    Object.assign(vitals.heartRate, { value: 110, status: 'VALID', provenance: { algorithm: 'hr' } });
    Object.assign(vitals.spo2, { value: 98, status: 'VALID', provenance: { algorithm: 'spo2' } });
    Object.assign(vitals.bloodPressure, { value: { systolic: 120, diastolic: 80 }, status: 'VALID', provenance: { algorithm: 'bp' } });
    function Harness({ active, quality }: { active: boolean; quality: number }) {
      const v = useLiveVitalAlerts({ active, quality, vitalSigns: { ...vitals }, analyzeAlert });
      return v.alert ? createElement(VitalAlertCard, { alert: v.alert, advice: v.advice, isAnalyzing: v.isAnalyzing }) : null;
    }
    const render = (active: boolean, quality: number) => act(() => root.render(createElement(Harness, { active, quality })));
    const interval = VITAL_THRESHOLDS.ESCALATION.LIVE_ENTER_MS + VITAL_THRESHOLDS.ESCALATION.LIVE_EVALUATE_EVERY_MS;
    try {
      render(true, 10); time += interval; render(true, 10);
      expect(analyzeAlert).not.toHaveBeenCalled();
      time += interval; render(true, 90);
      time += interval; render(true, 90);
      expect(analyzeAlert).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain('110 BPM');
      render(false, 90);
      time += interval; render(true, 90);
      time += interval; render(true, 90);
      expect(analyzeAlert).toHaveBeenCalledTimes(2);
      await act(async () => { replies[0]('respuesta anterior'); });
      expect(host.textContent).not.toContain('respuesta anterior');
      await act(async () => { replies[1]('respuesta actual'); });
      expect(host.textContent).toContain('respuesta actual');
    } finally { act(() => root.unmount()); }
  });
});
