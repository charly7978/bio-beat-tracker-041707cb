import { beforeEach, describe, expect, it, vi } from 'vitest';
const auth = vi.hoisted(() => ({
  signUp: vi.fn(), signInWithPassword: vi.fn(), resetPasswordForEmail: vi.fn(), resend: vi.fn(),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth } }));
import { resendConfirmation, submitEmailAuth } from '../emailAuth';

describe('email access', () => {
  beforeEach(() => vi.resetAllMocks());

  it('does not sign in an unconfirmed signup', async () => {
    auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
    expect(await submitEmailAuth('signup', ' person@example.org ', 'Secret12$')).toBe('confirmation_required');
    expect(auth.signUp).toHaveBeenCalledWith({
      email: 'person@example.org', password: 'Secret12$', options: { emailRedirectTo: window.location.origin },
    });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it('keeps an existing password intact and removes spaces from the address', async () => {
    auth.signInWithPassword.mockResolvedValue({ error: null });
    expect(await submitEmailAuth('signin', ' person@example.org ', ' Secret12$ ')).toBe('signed_in');
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: 'person@example.org', password: ' Secret12$ ' });
  });

  it('routes password reset links to the public reset page', async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ error: null });
    expect(await submitEmailAuth('forgot', 'person@example.org', '')).toBe('reset_sent');
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('person@example.org', {
      redirectTo: `${window.location.origin}/reset-password`,
    });
  });

  it('resends confirmation without creating a second account', async () => {
    auth.resend.mockResolvedValue({ error: null });
    await resendConfirmation(' person@example.org ');
    expect(auth.resend).toHaveBeenCalledWith({ type: 'signup', email: 'person@example.org', options: { emailRedirectTo: window.location.origin } });
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it('propagates rejection instead of reporting success', async () => {
    const failure = { code: 'email_not_confirmed' };
    auth.signInWithPassword.mockResolvedValue({ error: failure });
    await expect(submitEmailAuth('signin', 'person@example.org', 'Secret12$')).rejects.toEqual(failure);
  });
});