import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const auth = vi.hoisted(() => ({ getUser: vi.fn(), onAuthStateChange: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth } }));
vi.mock('@/modules/vital-signs/CalibrationManager', () => ({ CalibrationManager: {
  getInstance: () => ({ getAnthropometric: () => null }),
} }));
vi.mock('@/hooks/useSaveMeasurement', () => ({ clearLocalMeasurements: vi.fn(), decryptLocalMeasurements: vi.fn() }));
vi.mock('@/components/SessionRecordingSettings', () => ({ SessionRecordingSettings: () => null }));
import { SettingsModal } from '../SettingsModal';

describe('session listener', () => {
  beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterAll(() => vi.unstubAllGlobals());
  it('does not call Auth inside its locked state-change callback', async () => {
    const unsubscribe = vi.fn();
    auth.getUser.mockResolvedValue({ data: { user: null } });
    auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe } } });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<SettingsModal isOpen={false} onClose={() => {}} lastValidResults={null} onCalibrationUpdated={() => {}} />));
      auth.getUser.mockClear();
      const listener = auth.onAuthStateChange.mock.calls[0][0];
      await act(async () => listener('SIGNED_IN', { user: { id: 'test-account' } }));
      expect(auth.getUser).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});