import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { toast } from '@/hooks/use-toast';

vi.mock('@/pages/Index', () => ({ default: () => null }));
vi.mock('@/pages/NotFound', () => ({ default: () => null }));
vi.mock('@/pages/ResetPassword', () => ({ default: () => null }));
vi.mock('@/pages/ConfirmEmail', () => ({ default: () => null }));
vi.mock('@/components/AuthEmailReturn', () => ({ AuthEmailReturn: () => null }));

import App from '../App';

describe('application notifications', () => {
  beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterAll(() => vi.unstubAllGlobals());

  it('shows a camera error emitted by the application', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<App />));
    let notification: ReturnType<typeof toast>;
    await act(async () => {
      notification = toast({ title: 'No se encontró cámara trasera', description: 'Comprueba la cámara.' });
    });
    expect(container.textContent).toContain('No se encontró cámara trasera');
    expect(container.textContent).toContain('Comprueba la cámara.');
    await act(async () => notification.dismiss());
    await act(async () => root.unmount());
    container.remove();
  });
});
