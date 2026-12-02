import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const spies = vi.hoisted(() => ({ getUser: vi.fn(), onAuthStateChange: vi.fn(), navigate: vi.fn(), rememberRecovery: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: spies } }));
vi.mock('react-router-dom', () => ({ useNavigate: () => spies.navigate }));
vi.mock('@/lib/auth/emailLinkReturn', () => ({ initialEmailLinkReturn: 'confirmation', rememberRecovery: spies.rememberRecovery, clearRecovery: vi.fn() }));
import { AuthEmailReturn } from '../AuthEmailReturn';

describe('email callback routing', () => {
  beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterAll(() => vi.unstubAllGlobals());
  it('waits for the SDK to consume the link before replacing its URL', async () => {
    let finish: ((value: unknown) => void) | undefined;
    spies.getUser.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    spies.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<AuthEmailReturn />));
      expect(spies.navigate).not.toHaveBeenCalled();
      if (!finish) throw new Error('Verification was not started');
      await act(async () => finish?.({ data: { user: { id: 'confirmed' } } }));
      expect(spies.navigate).toHaveBeenCalledExactlyOnceWith('/auth/confirm', { replace: true });
      spies.getUser.mockClear();
      await act(async () => spies.onAuthStateChange.mock.calls[0][0]('PASSWORD_RECOVERY', { user: { id: 'recovery' } }));
      expect(spies.rememberRecovery).toHaveBeenCalledWith('recovery');
      expect(spies.navigate).toHaveBeenLastCalledWith('/reset-password', { replace: true });
      expect(spies.getUser).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  });
});