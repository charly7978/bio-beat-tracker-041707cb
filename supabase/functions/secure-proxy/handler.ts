interface ProxyDependencies {
  authenticate: (token: string) => Promise<boolean>;
  forward: typeof fetch;
  apiUrl: string;
  publicKey: string;
  corsHeaders: Record<string, string>;
}

const ALLOWED_TABLES = new Set(['measurements', 'measurement_attempts', 'profiles']);
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);

/** Compatibility endpoint: user JWTs, never administrative credentials or shared caches. */
export function createProxyHandler(deps: ProxyDependencies) {
  const respond = (status: number, error: string) => new Response(JSON.stringify({ error }), {
    status,
    headers: { ...deps.corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: deps.corsHeaders });
    if (!ALLOWED_METHODS.has(req.method)) return respond(405, 'Method not allowed');
    const authorization = req.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) return respond(401, 'Unauthorized');
    try {
      if (!await deps.authenticate(authorization.slice(7))) return respond(401, 'Unauthorized');
      const url = new URL(req.url);
      const match = url.pathname.match(/\/secure-proxy\/([a-z_]+)$/);
      if (!match || !ALLOWED_TABLES.has(match[1])) return respond(400, 'Invalid path');
      // Forward the caller's JWT so database row policies remain the authority.
      const upstream = await deps.forward(`${deps.apiUrl}/rest/v1/${match[1]}${url.search}`, {
        method: req.method,
        headers: {
          apikey: deps.publicKey,
          Authorization: authorization,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: ['POST', 'PATCH', 'PUT'].includes(req.method) ? await req.text() : undefined,
      });
      if (!upstream.ok) {
        await upstream.text();
        return respond(upstream.status, 'Request rejected');
      }
      return new Response(await upstream.text(), {
        status: upstream.status,
        headers: {
          ...deps.corsHeaders,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return respond(500, 'Internal server error');
    }
  };
}