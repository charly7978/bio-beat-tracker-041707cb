import { z } from 'npm:zod@3.25.76';

interface ProxyDependencies {
  authenticate: (token: string) => Promise<boolean>;
  forward: typeof fetch;
  apiUrl: string;
  publicKey: string;
  corsHeaders: Record<string, string>;
}

/** Columns each table may project or order by; nothing else reaches the data API. */
const TABLE_COLUMNS: Record<string, ReadonlySet<string>> = {
  measurements: new Set([
    'id', 'user_id', 'heart_rate', 'spo2', 'systolic', 'diastolic', 'arrhythmia_count', 'quality',
    'measured_at', 'created_at', 'glucose', 'hemoglobin', 'total_cholesterol', 'triglycerides',
    'sdnn', 'rmssd', 'pnn50', 'lf_power', 'hf_power', 'lf_hf_ratio', 'signal_quality_index',
    'measurement_confidence', 'algorithm_version', 'measurement_window_seconds', 'calibration_id',
  ]),
  measurement_attempts: new Set(['id', 'user_id', 'outcome', 'signal_quality', 'diagnostics', 'created_at']),
  profiles: new Set(['id', 'full_name', 'created_at', 'updated_at']),
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 100;
const MAX_OFFSET = 100000;

type QueryResult = { ok: true; search: string } | { ok: false; errors: Record<string, string> };

/**
 * Rebuilds the upstream query from a fixed vocabulary (select, order, limit, offset, id).
 * Caller text is never forwarded verbatim: only allowlisted columns, a row id and bounded
 * paging are re-serialised, so operators, embeds and arbitrary filters cannot be injected.
 */
export function buildUpstreamQuery(table: string, method: string, params: URLSearchParams): QueryResult {
  const columns = TABLE_COLUMNS[table];
  const errors: Record<string, string> = {};
  const values = new Map<string, string>();
  for (const [key, value] of params) {
    if (!['select', 'order', 'limit', 'offset', 'id'].includes(key)) errors[key] = 'Unsupported parameter';
    else if (values.has(key)) errors[key] = 'Parameter repeated';
    else values.set(key, value);
  }
  const out = new URLSearchParams();
  const isRead = method === 'GET';

  const select = values.get('select');
  if (select !== undefined) {
    const cols = select.split(',');
    if (cols.length === 0 || cols.some((c) => !columns.has(c))) errors.select = 'Unknown column';
    else out.set('select', cols.join(','));
  }

  const id = values.get('id');
  if (id !== undefined) {
    if (!UUID_RE.test(id)) errors.id = 'Must be a row id';
    else out.set('id', `eq.${id.toLowerCase()}`);
  } else if (method === 'PATCH' || method === 'PUT' || method === 'DELETE') {
    errors.id = 'Required for this method';
  }

  const order = values.get('order');
  if (order !== undefined) {
    const [col, dir = 'asc', extra] = order.split('.');
    if (!isRead) errors.order = 'Only allowed when reading';
    else if (extra !== undefined || !columns.has(col) || (dir !== 'asc' && dir !== 'desc')) errors.order = 'Invalid ordering';
    else out.set('order', `${col}.${dir}`);
  }

  const paging = (key: 'limit' | 'offset', min: number, max: number): number | undefined => {
    const raw = values.get(key);
    if (raw === undefined) return undefined;
    if (!isRead) { errors[key] = 'Only allowed when reading'; return undefined; }
    const n = /^\d{1,6}$/.test(raw) ? Number(raw) : NaN;
    if (!(n >= min && n <= max)) { errors[key] = `Must be an integer from ${min} to ${max}`; return undefined; }
    return n;
  };
  const limit = paging('limit', 1, MAX_LIMIT);
  const offset = paging('offset', 0, MAX_OFFSET);
  if (isRead) out.set('limit', String(limit ?? DEFAULT_LIMIT));
  if (offset !== undefined) out.set('offset', String(offset));

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const search = out.toString();
  return { ok: true, search: search ? `?${search}` : '' };
}
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);

// Dates are server-owned. Strict schemas reject them rather than silently
// accepting a request that appears to have changed profile history.
const profileInsert = z.object({
  id: z.string().regex(UUID_RE),
  full_name: z.string().nullable().optional(),
}).strict();
const profileUpdate = z.object({
  full_name: z.string().nullable(),
}).strict();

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
      if (!match || !Object.hasOwn(TABLE_COLUMNS, match[1])) return respond(400, 'Invalid path');
      const query = buildUpstreamQuery(match[1], req.method, url.searchParams);
      if (!query.ok) {
        return new Response(JSON.stringify({ error: 'Invalid query', fields: query.errors }), {
          status: 400,
          headers: { ...deps.corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }
      let body: string | undefined;
      if (['POST', 'PATCH', 'PUT'].includes(req.method)) {
        if (match[1] === 'profiles') {
          let input: unknown;
          try { input = await req.json(); }
          catch { return respond(400, 'Invalid profile body'); }
          const parsed = (req.method === 'POST' ? profileInsert : profileUpdate).safeParse(input);
          if (!parsed.success) return respond(400, 'Invalid profile body');
          body = JSON.stringify(parsed.data);
        } else {
          body = await req.text();
        }
      }
      // Forward the caller's JWT so database row policies remain the authority.
      const upstream = await deps.forward(`${deps.apiUrl}/rest/v1/${match[1]}${query.search}`, {
        method: req.method,
        headers: {
          apikey: deps.publicKey,
          Authorization: authorization,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body,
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