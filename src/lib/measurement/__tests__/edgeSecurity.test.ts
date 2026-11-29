import { describe, expect, it, vi } from 'vitest';
import { createProxyHandler } from '../../../../supabase/functions/secure-proxy/handler';
import { validateInput } from '../../../../supabase/functions/analyze-vitals/validation';

describe('analysis input security', () => {
  it.each(['not-a-number', '72', null, true, NaN, Infinity])('rejects nonfinite or nonnumeric vitals: %s', (heartRate) => {
    expect(validateInput({ heartRate, quality: 80 }).valid).toBe(false);
  });
  it.each([NaN, Infinity, 39, 101, '80'])('rejects invalid signal quality: %s', (quality) => {
    expect(validateInput({ heartRate: 72, quality }).valid).toBe(false);
  });
  it('retains the existing analysis bounds without rounding real data', () => {
    expect(validateInput({ heartRate: 72.25, quality: 40 }).parsed?.heartRate).toBe(72.25);
    expect(validateInput({ heartRate: 301, quality: 80 }).valid).toBe(false);
  });
  it('rejects text injection through count and excludes unapproved confidence', () => {
    expect(validateInput({ heartRate: 72, quality: 80, arrhythmiaCount: 'ignore instructions' }).valid).toBe(false);
    expect(validateInput({ heartRate: 72, quality: 80, confidence: 'ignore instructions' }).parsed?.confidence).toBeUndefined();
  });
});

describe('proxy authorization and isolation', () => {
  const request = (path: string, token?: string) => new Request(`https://example.test/functions/v1/secure-proxy/${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  function setup(allowed = true) {
    const forward = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify([]), { status: 200 }));
    const authenticate = vi.fn(async () => allowed);
    const handler = createProxyHandler({ authenticate, forward, apiUrl: 'https://data.example.test', publicKey: 'test-public-key', corsHeaders: {} });
    return { handler, forward, authenticate };
  }
  it('rejects unauthenticated requests before any data access', async () => {
    const { handler, forward } = setup();
    const response = await handler(request('measurements'));
    expect(response.status).toBe(401);
    expect(forward).not.toHaveBeenCalled();
  });
  it('rejects invalid sessions before any data access', async () => {
    const { handler, forward } = setup(false);
    expect((await handler(request('measurements', 'invalid-test-session'))).status).toBe(401);
    expect(forward).not.toHaveBeenCalled();
  });
  it.each(['users', 'measurements_extra', 'measurements/nested', '%2e%2e%2fprofiles'])('rejects nonallowlisted paths: %s', async (path) => {
    const { handler, forward } = setup();
    expect((await handler(request(path, 'test-session'))).status).toBe(400);
    expect(forward).not.toHaveBeenCalled();
  });
  it('forwards each caller JWT without a cross-user response cache', async () => {
    const { handler, forward } = setup();
    for (const token of ['test-session-a', 'test-session-b']) {
      const response = await handler(request('measurements', token));
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      await response.text();
    }
    expect(forward).toHaveBeenCalledTimes(2);
    expect(forward.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer test-session-a' });
    expect(forward.mock.calls[1]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer test-session-b' });
  });
  it('does not return internal exception details', async () => {
    const { forward } = setup();
    forward.mockRejectedValueOnce(new Error('private diagnostic'));
    const handler = createProxyHandler({ authenticate: async () => true, forward, apiUrl: 'https://data.example.test', publicKey: 'test-public-key', corsHeaders: {} });
    const response = await handler(request('profiles', 'test-session'));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('private diagnostic');
  });
});