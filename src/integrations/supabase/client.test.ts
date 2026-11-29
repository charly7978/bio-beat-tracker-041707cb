import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('configuración de nube durante el arranque', () => {
  it.each([
    ['', ''],
    ['   ', 'publishable-test'],
    ['https://biobeat-test.supabase.co', ''],
    ['dominio inválido', 'publishable-test'],
  ])('permite usar el monitor local con configuración incompleta o inválida', async (url, key) => {
    vi.stubEnv('VITE_SUPABASE_URL', url);
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', key);

    const { supabase } = await import('./client');
    expect(supabase).toBeNull();
  });

  it('conserva la integración con una configuración válida', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://biobeat-test.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'publishable-test');

    const { supabase } = await import('./client');
    expect(supabase?.auth.getSession).toBeTypeOf('function');
  });
});
