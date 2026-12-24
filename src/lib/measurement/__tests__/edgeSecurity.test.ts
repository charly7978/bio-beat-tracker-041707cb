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
  it.each([
    'measurements?user_id=neq.x',
    'measurements?select=*,profiles(*)',
    'measurements?select=secret_column',
    'measurements?or=(id.gt.0)',
    'measurements?id=gt.0',
    'measurements?order=heart_rate.desc.nullsfirst',
    'measurements?limit=100000',
    'measurements?limit=5&limit=6',
    'profiles?select=full_name&and=(id.not.is.null)',
  ])('rejects caller-shaped queries before any data access: %s', async (path) => {
    const { handler, forward } = setup();
    const response = await handler(request(path, 'test-session'));
    expect(response.status).toBe(400);
    expect(forward).not.toHaveBeenCalled();
  });
  it('rebuilds the lookup from allowlisted columns, a row id and bounded paging', async () => {
    const { handler, forward } = setup();
    const id = '3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    await handler(request(`measurements?select=id,heart_rate&order=measured_at.desc&limit=20&id=${id}`, 'test-session'));
    const sent = new URL(String(forward.mock.calls[0]?.[0]));
    expect(sent.pathname).toBe('/rest/v1/measurements');
    expect(Object.fromEntries(sent.searchParams)).toEqual({ select: 'id,heart_rate', id: `eq.${id}`, order: 'measured_at.desc', limit: '20' });
  });
  it('caps unpaged reads and requires a row id to change or delete', async () => {
    const { handler, forward } = setup();
    await handler(request('measurements', 'test-session'));
    expect(new URL(String(forward.mock.calls[0]?.[0])).searchParams.get('limit')).toBe('100');
    const response = await handler(new Request('https://example.test/functions/v1/secure-proxy/measurements', {
      method: 'DELETE', headers: { Authorization: 'Bearer test-session' },
    }));
    expect(response.status).toBe(400);
    expect(forward).toHaveBeenCalledTimes(1);
  });

  const profileId = '3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
  const profileWrite = (method: string, body: unknown) => new Request(
    `https://example.test/functions/v1/secure-proxy/profiles?id=${profileId}`, {
      method, headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  it.each(['POST', 'PATCH', 'PUT'])('rejects caller-supplied profile dates for %s', async (method) => {
    for (const field of ['created_at', 'updated_at']) {
      const { handler, forward } = setup();
      const body = { full_name: 'Ana', ...(method === 'POST' ? { id: profileId } : {}), [field]: '2000-01-01T00:00:00Z' };
      expect((await handler(profileWrite(method, body))).status).toBe(400);
      expect(forward).not.toHaveBeenCalled();
    }
  });
  it.each(['PATCH', 'PUT'])('allows only editable fields in profile %s', async (method) => {
    const { handler, forward } = setup();
    expect((await handler(profileWrite(method, { full_name: 'Ana' }))).status).toBe(200);
    expect(JSON.parse(String(forward.mock.calls[0]?.[1]?.body))).toEqual({ full_name: 'Ana' });
    expect(forward.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer test-session' });
    expect((await handler(profileWrite(method, { id: profileId, full_name: 'Ana' }))).status).toBe(400);
    expect(forward).toHaveBeenCalledTimes(1);
  });
  it('allows profile creation without client-owned history fields', async () => {
    const { handler, forward } = setup();
    const body = { id: profileId, full_name: 'Ana' };
    expect((await handler(profileWrite('POST', body))).status).toBe(200);
    expect(JSON.parse(String(forward.mock.calls[0]?.[1]?.body))).toEqual(body);
  });
  it.each([null, [], [{ full_name: 'Ana' }], 'Ana', {}, { full_name: 42 }, { full_name: 'Ana', unexpected: true }])(
    'rejects malformed and bulk profile writes: %s', async (body) => {
      const { handler, forward } = setup();
      expect((await handler(profileWrite('PATCH', body))).status).toBe(400);
      expect(forward).not.toHaveBeenCalled();
    });
  it('rejects malformed JSON and allows clearing a name', async () => {
    const { handler, forward } = setup();
    const req = profileWrite('PATCH', null);
    expect((await handler(new Request(req.url, { method: 'PATCH', headers: req.headers, body: '{' }))).status).toBe(400);
    expect(forward).not.toHaveBeenCalled();
    expect((await handler(profileWrite('PATCH', { full_name: null }))).status).toBe(200);
    expect(JSON.parse(String(forward.mock.calls[0]?.[1]?.body))).toEqual({ full_name: null });
  });
});