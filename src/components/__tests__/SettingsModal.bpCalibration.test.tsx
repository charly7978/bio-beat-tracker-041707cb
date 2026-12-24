import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
const doubles = vi.hoisted(() => ({ addProfile: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: {
  getUser: async () => ({ data: { user: null } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
} } }));
vi.mock('@/modules/vital-signs/CalibrationManager', () => ({ CalibrationManager: { getInstance: () => ({
  getAnthropometric: () => null, addProfile: doubles.addProfile,
  getCalibrationInfo: () => ({ available: false }), getPulseVerification: () => null,
}) } }));
vi.mock('@/hooks/useSaveMeasurement', () => ({ clearLocalMeasurements: vi.fn(), decryptLocalMeasurements: async () => [] }));
vi.mock('@/hooks/use-toast', () => ({ toast: doubles.toast }));
vi.mock('@/components/SessionRecordingSettings', () => ({ SessionRecordingSettings: () => null }));
import { SettingsModal } from '../SettingsModal';

function results(pressureState: 'IDEAL' | 'HEAVY'): VitalSignsResult {
  const measurement = { name: '', value: null, unit: '', timestamp: 1, confidence: 0.8,
    status: 'VALID' as const, reason: '', diagnostics: {},
    signalQuality: { sqi: 80, perfusionIndex: 0.01, snr: null, periodicity: 0.9,
      motionScore: 0, saturationRatio: 0, frameDropRatio: 0, fpsEffective: 30,
      timestampJitterMs: 0, pressureState } };
  return { heartRate: { ...measurement, value: 72 }, spo2: measurement, respiration: measurement,
    arrhythmia: measurement, signalQuality: 80, isCalibrating: false, calibrationProgress: 0,
    bloodPressure: { ...measurement, value: { systolic: 131.25, diastolic: 84.5 },
      status: 'REQUIRES_CALIBRATION', diagnostics: {
        morphologyIndices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 },
        opticalEnvironment: { contactPressureScore: 0.5, seal: 0.8, blanching: 0, illuminantCctK: 5500 },
      } },
  };
}

describe('independent cuff calibration', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
  afterEach(() => vi.unstubAllGlobals());
  async function run(pressureState: 'IDEAL' | 'HEAVY') {
    const container = document.createElement('div');
    const root = createRoot(container);
    const update = vi.fn();
    try {
      await act(async () => root.render(<SettingsModal isOpen onClose={() => {}}
        lastValidResults={results(pressureState)} onCalibrationUpdated={update} />));
      const button = (name: string) => Array.from(container.querySelectorAll('button')).find(b => b.textContent?.trim() === name)!;
      await act(async () => button('CALIBRACIÓN').click());
      async function fill(id: string, value: string) {
        const input = container.querySelector<HTMLInputElement>(`#${id}`)!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      await fill('ref-sys', '122.5'); await fill('ref-dia', '81.25');
      await fill('ref-pulse', '180'); await fill('ref-spo2', '99');
      await act(async () => button('CALIBRAR SOLO PRESIÓN ARTERIAL').click());
      return update;
    } finally { await act(async () => root.unmount()); }
  }
  it('saves only pressure with decimal reference, ignoring other fields and leaving pulse untouched', async () => {
    const update = await run('IDEAL');
    expect(doubles.addProfile).toHaveBeenCalledOnce();
    expect(doubles.addProfile.mock.calls[0][0]).toMatchObject({ type: 'BP',
      referenceValues: { systolic: 122.5, diastolic: 81.25 },
      optical: { referenceIndices: { resistanceIndex: 0.3, complianceIndex: 0.6, reflectionIndex: 0.2 } },
    });
    expect(update).toHaveBeenCalledOnce();
    expect(Object.keys(update.mock.calls[0][0])).toEqual(['bloodPressure']);
    expect(update.mock.calls[0][0].bloodPressure.value).toEqual({ systolic: 131.25, diastolic: 84.5 });
  });
  it('does not save any profile when the finger pressure is excessive', async () => {
    const update = await run('HEAVY');
    expect(doubles.addProfile).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(doubles.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Medición no calibrable' }));
  });
});
