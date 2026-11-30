import type { AuthContext, CloudSyncDevice, Env } from './env';

export const DEVICE_COOKIE = 'learn_device';
export const GUEST_COOKIE = 'learn_guest';
const PAIR_TTL_MS = 10 * 60 * 1000;
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LAST_SEEN_THROTTLE_MS = 60_000;

const lastSeenTouch = new Map<string, number>();

// ---------- WebCrypto primitives (zero Node crypto dependency) ----------

const enc = new TextEncoder();

export async function sha256Hex(raw: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(raw));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomHex(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomCode(len = 6): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += PAIR_ALPHABET[bytes[i]! % PAIR_ALPHABET.length]!;
  return out;
}

/** Constant-time equality over equal-length strings (used on SHA-256 hex digests). */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyAdminPasscode(candidate: string, env: Env): Promise<boolean> {
  const expected = env.LEARN_ADMIN_PASSCODE?.trim();
  const given = candidate.trim();
  if (!expected || !given) return false;
  const [hA, hB] = await Promise.all([sha256Hex(given), sha256Hex(expected)]);
  return timingSafeEqualStr(hA, hB);
}

// ---------- Cookie & Header helpers ----------

export function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

export function extractDeviceToken(request: Request): { token: string; via: 'bearer' | 'cookie' } | null {
  const auth = request.headers.get('authorization');
  if (auth) {
    const m = auth.match(/^Bearer\s+(\S+)$/i);
    if (m?.[1]) return { token: m[1], via: 'bearer' };
  }
  const cookie = parseCookie(request.headers.get('cookie'), DEVICE_COOKIE);
  if (cookie) return { token: cookie, via: 'cookie' };
  return null;
}

export function buildDeviceCookieHeader(token: string, url: URL): string {
  const parts = [`${DEVICE_COOKIE}=${encodeURIComponent(token)}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=31536000'];
  if (url.protocol === 'https:') parts.push('Secure');
  return parts.join('; ');
}

export function buildGuestCookieHeader(url: URL): string {
  const parts = [`${GUEST_COOKIE}=1`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=31536000'];
  if (url.protocol === 'https:') parts.push('Secure');
  return parts.join('; ');
}

export function clearCookieHeader(name: string, url: URL): string {
  const parts = [`${name}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (url.protocol === 'https:') parts.push('Secure');
  return parts.join('; ');
}

const EMPTY_D1_RESULT = {
  results: [],
  success: true,
  meta: { duration: 0, changes: 0, last_row_id: 0, changed_db: false, size_after: 0, rows_read: 0, rows_written: 0 },
};

const GUEST_D1_STMT = {
  bind: () => GUEST_D1_STMT,
  first: async () => null,
  run: async () => EMPTY_D1_RESULT,
  all: async () => EMPTY_D1_RESULT,
  raw: async () => [],
} as unknown as D1PreparedStatement;

const GUEST_D1_STUB = {
  __isGuestStub: true,
  prepare: () => GUEST_D1_STMT,
  batch: async (stmts: D1PreparedStatement[]) => stmts.map(() => EMPTY_D1_RESULT as D1Result),
  exec: async () => ({ count: 0, duration: 0 }),
  dump: async () => new ArrayBuffer(0),
  withSession: () => GUEST_D1_STUB,
} as unknown as D1Database;

/** Returns a zero-latency isolated Env where USER_DB never reads or writes owner D1 tables. */
export function guestSafeEnv(env: Env): Env {
  return {
    ...env,
    USER_DB: GUEST_D1_STUB,
  };
}

export function isGuestEnv(env: Env): boolean {
  return Boolean((env.USER_DB as unknown as { __isGuestStub?: boolean }).__isGuestStub);
}

export function buildCspHeader(): string {
  return [
    "default-src 'self'",
    "img-src 'self' data: https: http:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'wasm-unsafe-eval'",
  ].join('; ');
}

export function isPublicCloudPath(pathname: string): boolean {
  if (
    pathname === '/pair' ||
    pathname === '/pair/' ||
    pathname === '/canvas-sandbox' ||
    pathname === '/api/sync/claim' ||
    pathname === '/api/sync/guest' ||
    pathname === '/api/sync/logout' ||
    pathname === '/api/sync/health' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname === '/theme-init.js' ||
    pathname === '/favicon.ico'
  ) {
    return true;
  }
  return (
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/pdfjs/') ||
    pathname.startsWith('/excalidraw/') ||
    pathname.startsWith('/fonts/')
  );
}

// ---------- Cloudflare Access RS256 JWKS verification ----------

interface JwksResponse {
  keys: (JsonWebKey & { kid?: string })[];
}

interface JwksCacheEntry {
  at: number;
  keys: (JsonWebKey & { kid?: string })[];
}

const jwksMem = new Map<string, JwksCacheEntry>();
const JWKS_TTL_MS = 5 * 60 * 1000;

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function fetchAccessJwks(teamDomain: string): Promise<(JsonWebKey & { kid?: string })[]> {
  const now = Date.now();
  const cached = jwksMem.get(teamDomain);
  if (cached && now - cached.at < JWKS_TTL_MS) return cached.keys;

  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  const res = await fetch(url, { cf: { cacheTtl: 300, cacheEverything: true } } as RequestInit);
  if (!res.ok) return [];
  const data = (await res.json()) as JwksResponse;
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksMem.set(teamDomain, { at: now, keys });
  return keys;
}

async function verifyCfAccessJwt(request: Request, env: Env): Promise<{ email: string | null } | null> {
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const aud = env.CF_ACCESS_AUD?.trim();
  if (!teamDomain || !aud) return null;

  const token =
    request.headers.get('cf-access-jwt-assertion')?.trim() || parseCookie(request.headers.get('cookie'), 'CF_Authorization')?.trim();
  if (!token) return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  let header: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerB64))) as { alg?: string; kid?: string };
    payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64))) as {
      aud?: string | string[];
      iss?: string;
      exp?: number;
      nbf?: number;
      email?: string;
    };
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || !header.kid) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) return null;

  const audList = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === 'string' ? [payload.aud] : [];
  if (!audList.includes(aud)) return null;
  if (payload.iss !== `https://${teamDomain}`) return null;

  const keys = await fetchAccessJwks(teamDomain);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;

  try {
    const cryptoKey = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const sig = base64UrlToBytes(sigB64);
    const data = enc.encode(`${headerB64}.${payloadB64}`);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sig, data);
    return valid ? { email: typeof payload.email === 'string' ? payload.email : null } : null;
  } catch {
    return null;
  }
}

// ---------- D1 device session verification & pairing ----------

interface DeviceRowDb {
  id: string;
  name: string;
  token_hash: string;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  role?: string | null;
}

function toCloudDevice(r: DeviceRowDb): CloudSyncDevice {
  return {
    id: r.id,
    name: r.name,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    revokedAt: r.revoked_at,
    role: r.role === 'owner' ? 'owner' : 'device',
  };
}

export async function authenticateRequest(request: Request, env: Env, ctx?: ExecutionContext): Promise<AuthContext> {
  // 1. Cloudflare Access JWT (always owner-level when verified).
  const access = await verifyCfAccessJwt(request, env);
  if (access) {
    return { authenticated: true, isOwner: true, isGuest: false, via: 'cf-access', device: null, email: access.email };
  }

  // 2. Paired device cookie or Bearer token in D1.
  const extracted = extractDeviceToken(request);
  if (extracted && extracted.token.length >= 16 && extracted.token.length <= 256) {
    const hash = await sha256Hex(extracted.token);
    const row = await env.USER_DB.prepare('SELECT * FROM sync_devices WHERE token_hash = ? AND revoked_at IS NULL').bind(hash).first<DeviceRowDb>();
    if (row) {
      const nowMs = Date.now();
      const prev = lastSeenTouch.get(row.id) ?? 0;
      if (nowMs - prev > LAST_SEEN_THROTTLE_MS) {
        lastSeenTouch.set(row.id, nowMs);
        const ts = new Date(nowMs).toISOString();
        const touchPromise = env.USER_DB.prepare('UPDATE sync_devices SET last_seen_at = ? WHERE id = ?')
          .bind(ts, row.id)
          .run()
          .catch(() => {});
        if (ctx) ctx.waitUntil(touchPromise);
        row.last_seen_at = ts;
      }

      const device = toCloudDevice(row);
      return {
        authenticated: true,
        isOwner: device.role === 'owner',
        isGuest: false,
        via: extracted.via,
        device,
        email: null,
      };
    }
  }

  // 3. Public guest session cookie (zero D1 queries, zero quota features).
  if (parseCookie(request.headers.get('cookie'), GUEST_COOKIE) === '1') {
    return {
      authenticated: true,
      isOwner: false,
      isGuest: true,
      via: 'guest',
      device: null,
      email: null,
    };
  }

  return { authenticated: false, isOwner: false, isGuest: false, via: 'none', device: null, email: null };
}

export async function listCloudSyncDevices(env: Env, includeRevoked = false): Promise<CloudSyncDevice[]> {
  const sql = includeRevoked
    ? 'SELECT * FROM sync_devices ORDER BY created_at DESC'
    : 'SELECT * FROM sync_devices WHERE revoked_at IS NULL ORDER BY last_seen_at DESC';
  const { results } = await env.USER_DB.prepare(sql).all<DeviceRowDb>();
  return results.map(toCloudDevice);
}

export async function createCloudPairToken(env: Env): Promise<{ token: string; code: string; expiresAt: string }> {
  const nowIso = new Date().toISOString();
  await env.USER_DB.prepare('DELETE FROM sync_pair_tokens WHERE expires_at < ? OR used_at IS NOT NULL').bind(nowIso).run();

  const token = randomHex(32);
  const tokenHash = await sha256Hex(token);
  const code = randomCode(6);
  const expiresAt = new Date(Date.now() + PAIR_TTL_MS).toISOString();
  await env.USER_DB.prepare('INSERT INTO sync_pair_tokens (token_hash, code, expires_at, used_at) VALUES (?, ?, ?, NULL)')
    .bind(tokenHash, code, expiresAt)
    .run();
  return { token, code, expiresAt };
}

async function insertDeviceRow(env: Env, name: string, role: 'owner' | 'device'): Promise<{ device: CloudSyncDevice; bearerToken: string }> {
  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  const bearerToken = randomHex(32);
  const tokenHash = await sha256Hex(bearerToken);
  const cleanName = (name.trim() || (role === 'owner' ? 'Owner Browser' : 'Mobile Device')).slice(0, 80);

  try {
    await env.USER_DB.prepare(
      'INSERT INTO sync_devices (id, name, token_hash, created_at, last_seen_at, revoked_at, role) VALUES (?, ?, ?, ?, ?, NULL, ?)',
    )
      .bind(id, cleanName, tokenHash, nowIso, nowIso, role)
      .run();
  } catch {
    // Fallback if an older D1 schema lacks the `role` column.
    await env.USER_DB.prepare(
      'INSERT INTO sync_devices (id, name, token_hash, created_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)',
    )
      .bind(id, cleanName, tokenHash, nowIso, nowIso)
      .run();
  }

  return {
    device: { id, name: cleanName, createdAt: nowIso, lastSeenAt: nowIso, revokedAt: null, role },
    bearerToken,
  };
}

export async function claimCloudAuth(
  env: Env,
  opts: { passcode?: string; token?: string; code?: string; deviceName?: string },
): Promise<{ device: CloudSyncDevice; bearerToken: string } | { error: string; status: number }> {
  // Mode 1: Owner bootstrap passcode login
  if (opts.passcode !== undefined && opts.passcode.trim() !== '') {
    const ok = await verifyAdminPasscode(opts.passcode, env);
    if (!ok) return { error: 'Invalid passcode', status: 401 };
    return insertDeviceRow(env, opts.deviceName || 'Owner Device', 'owner');
  }

  // Mode 2: Single-use pairing token or 6-char code
  const cleanToken = opts.token?.trim();
  const cleanCode = opts.code?.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (!cleanToken && !cleanCode) return { error: 'passcode, token, or code is required', status: 400 };

  const nowIso = new Date().toISOString();
  let row: { token_hash: string; expires_at: string; used_at: string | null } | null = null;
  if (cleanToken) {
    const hash = await sha256Hex(cleanToken);
    row = await env.USER_DB.prepare('SELECT token_hash, expires_at, used_at FROM sync_pair_tokens WHERE token_hash = ?').bind(hash).first();
  } else if (cleanCode) {
    row = await env.USER_DB.prepare(
      'SELECT token_hash, expires_at, used_at FROM sync_pair_tokens WHERE code = ? AND used_at IS NULL ORDER BY expires_at DESC LIMIT 1',
    )
      .bind(cleanCode)
      .first();
  }

  if (!row || row.used_at !== null || row.expires_at <= nowIso) {
    return { error: 'Invalid or expired pairing code', status: 401 };
  }

  // Atomic single-use claim guard (prevents concurrent replay).
  const upd = await env.USER_DB.prepare('UPDATE sync_pair_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
    .bind(nowIso, row.token_hash)
    .run();
  if (!upd.meta.changes) {
    return { error: 'Pairing code already used', status: 401 };
  }

  return insertDeviceRow(env, opts.deviceName || 'Mobile Device', 'device');
}

export async function revokeCloudSyncDevice(env: Env, id: string): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const res = await env.USER_DB.prepare('UPDATE sync_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(nowIso, id).run();
  lastSeenTouch.delete(id);
  return (res.meta.changes ?? 0) > 0;
}
