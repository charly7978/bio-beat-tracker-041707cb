/**
 * Servidores ICE para la telemetría P2P (WebrtcCallWidget).
 * Única fuente de verdad: si en el futuro se añade TURN propio,
 * debe declararse aquí y NO inline en el componente.
 * Permite override vía VITE_STUN_URLS (coma-separado) y VITE_TURN_URL +
 * VITE_TURN_USERNAME + VITE_TURN_CREDENTIAL para no cablear proveedor.
 */
const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
  'stun:stun2.l.google.com:19302',
] as const;

function parsePort(portStr: string | undefined): boolean {
  if (portStr === undefined) return true; // puerto opcional
  if (!/^\d{1,5}$/.test(portStr)) return false;
  const p = Number(portStr);
  return Number.isInteger(p) && p >= 1 && p <= 65535;
}

function parseIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  return m.slice(1).every((o) => {
    if (o.length > 1 && o.startsWith('0')) return Number(o) >= 0 && Number(o) <= 255;
    const n = Number(o);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function parseHostname(host: string): boolean {
  // Acepta FQDN, single-label de 2+ caracteres (dev: "mi-servidor"),
  // "localhost" e IPv4. Rechaza cadenas vacías, espacios y tokens de 1
  // carácter (criterio uniforme: ningún hostname real de 1 letra se usa
  // para STUN/TURN; evita parches por token individual).
  // Si parece IPv4 (cuatro grupos numéricos), exige octetos 0-255.
  if (!host || /\s/.test(host)) return false;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (bare === 'localhost') return true;
  if (/^\d+(\.\d+){3}$/.test(bare)) return parseIpv4(bare);
  if (parseIpv4(bare)) return true;
  if (bare.length < 2) return false;
  if (/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/.test(bare) && /[A-Za-z0-9]/.test(bare)) return true;
  return false;
}

function splitHostPort(rest: string): { host: string; port?: string } | null {
  // RFC 5766: permite "?transport=tcp|udp" tras host/puerto; se valida y se
  // ignora para el parse (WebRTC lo acepta en RTCIceServer.urls).
  const qIndex = rest.indexOf('?');
  let main = rest;
  if (qIndex !== -1) {
    const query = rest.slice(qIndex + 1);
    main = rest.slice(0, qIndex);
    if (!/^(transport=(tcp|udp))$/i.test(query)) return null;
  }
  const idx = main.lastIndexOf(':');
  if (idx === -1) return { host: main };
  const host = main.slice(0, idx);
  const port = main.slice(idx + 1);
  if (!host || !port) return null;
  return { host, port };
}

function isValidStunUrl(u: string): boolean {
  const m = /^(stun|stuns):(.+)$/.exec(u);
  if (!m) return false;
  const parts = splitHostPort(m[2]);
  if (!parts) return false;
  return parseHostname(parts.host) && parsePort(parts.port);
}

function isValidTurnUrl(u: string): boolean {
  const m = /^(turn|turns):(.+)$/.exec(u);
  if (!m) return false;
  const parts = splitHostPort(m[2]);
  if (!parts) return false;
  return parseHostname(parts.host) && parsePort(parts.port);
}

export { isValidStunUrl, isValidTurnUrl };

function resolveIceServers(): RTCIceServer[] {
  const env = import.meta.env;
  const stunRaw = (env.VITE_STUN_URLS as string | undefined)?.trim();
  let stunUrls: string[] = [...DEFAULT_STUN_URLS];
  if (stunRaw) {
    const parsed = stunRaw.split(",").map((s) => s.trim()).filter(Boolean).filter(isValidStunUrl);
    // Si el override existe pero nada es válido, conservar defaults (fail-safe, nunca lista vacía).
    if (parsed.length > 0) stunUrls = parsed;
  }
  const servers: RTCIceServer[] = stunUrls.map((u) => ({ urls: u }));
  const turnUrl = (env.VITE_TURN_URL as string | undefined)?.trim();
  const turnUser = (env.VITE_TURN_USERNAME as string | undefined)?.trim();
  const turnCred = (env.VITE_TURN_CREDENTIAL as string | undefined)?.trim();
  // TURN solo se añade con credenciales completas y URL válida; a medias se ignora (fail-safe).
  if (turnUrl && isValidTurnUrl(turnUrl) && turnUser && turnCred) {
    servers.push({ urls: turnUrl, username: turnUser, credential: turnCred });
  }
  return servers;
}

export const ICE_SERVERS: RTCIceServer[] = resolveIceServers();
