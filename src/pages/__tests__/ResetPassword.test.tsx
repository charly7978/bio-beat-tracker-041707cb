import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const auth = vi.hoisted(() => ({ getUser: vi.fn(), onAuthStateChange: vi.fn(), updateUser: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth } }));
import ResetPassword from '../ResetPassword';

describe('password recovery', () => {
  beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterAll(() => vi.unstubAllGlobals());
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(async () => {
    vi.resetAllMocks();
    auth.getUser.mockResolvedValue({ data: { user: null } });
    auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    auth.updateUser.mockResolvedValue({ error: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<MemoryRouter><ResetPassword /></MemoryRouter>));
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

  async function enterPasswords(first: string, second: string) {
    await act(async () => auth.onAuthStateChange.mock.calls[0][0]('PASSWORD_RECOVERY'));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) throw new Error('Missing input setter');
    const inputs = container.querySelectorAll('input');
    await act(async () => {
      [first, second].forEach((value, index) => {
        setter.call(inputs[index], value);
        inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
      });
    });
    await act(async () => container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  }

  it('updates the password through recovery without requiring the lost password', async () => {
    await enterPasswords('Recovered12$', 'Recovered12$');
    expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith({ password: 'Recovered12$' });
  });

  it('does not update a password when confirmation differs', async () => {
    await enterPasswords('Recovered12$', 'Different12$');
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

});