import crypto from 'node:crypto';
import type { SyncDevice } from './types';
import { userDb } from './userdb';

export const DEVICE_COOKIE = 'learn_device';
const PAIR_TTL_MS = 10 * 60 * 1000;
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LAST_SEEN_THROTTLE_MS = 60_000;

const lastSeenTouch = new Map<string, number>();

export function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

/** Strips port from a Host / X-Forwarded-Host header, preserving bare IPv6 without brackets. */
export function parseHostName(hostHeader: string | null): string {
  if (!hostHeader) return '';
  const first = hostHeader.split(',')[0]?.trim().toLowerCase() ?? '';
  if (!first) return '';
  if (first.startsWith('[')) {
    const end = first.indexOf(']');
    return end === -1 ? '' : first.slice(1, end);
  }
  const colon = first.lastIndexOf(':');
  if (colon !== -1 && first.indexOf(':') === colon) {
    const port = first.slice(colon + 1);
    if (/^\d+$/.test(port)) return first.slice(0, colon);
    return '';
  }
  return first;
}

export function parseHostPort(hostHeader: string | null): number | null {
  if (!hostHeader) return null;
  const first = hostHeader.split(',')[0]?.trim() ?? '';
  const m = first.match(/:(\d+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

export function isLoopbackHost(host: string): boolean {
  const h = parseHostName(host);
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '::ffff:127.0.0.1';
}

export function isPrivateLanIp(host: string): boolean {
  const ip = parseIpv4(host);
  if (!ip) return false;
  const [a, b] = ip;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function isTailscaleIp(host: string): boolean {
  const ip = parseIpv4(host);
  if (ip) return ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127;
  // Tailscale IPv6 ULA range: fd7a:115c:a1e0::/48
  return /^fd7a:115c:a1e0:[0-9a-f:]+$/i.test(host);
}

export function isTailscaleDomain(host: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/i.test(host);
}

export type HostClass = 'loopback' | 'lan' | 'tailscale' | 'forbidden';

export function classifyHost(hostHeader: string | null): HostClass {
  const h = parseHostName(hostHeader);
  if (!h) return 'forbidden';
  if (isLoopbackHost(h)) return 'loopback';
  if (isPrivateLanIp(h)) return 'lan';
  if (isTailscaleIp(h) || isTailscaleDomain(h)) return 'tailscale';
  return 'forbidden';
}

export function isRemoteAccessEnabled(): boolean {
  return process.env.LEARN_ALLOW_REMOTE !== '0';
}

function isLoopbackIp(addr: string | undefined | null): boolean {
  if (!addr) return true;
  const clean = addr.split(',')[0]?.trim().toLowerCase() ?? '';
  if (!clean) return true;
  return clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1';
}

/**
 * True ONLY when the request is genuinely local (loopback Host, no reverse-proxy forwarding
 * headers from Tailscale/LAN, and loopback clientAddress when available).
 */
export function isLoopbackRequest(request: Request, clientAddress?: string): boolean {
  if (classifyHost(request.headers.get('host')) !== 'loopback') return false;
  const xfh = request.headers.get('x-forwarded-host');
  if (xfh && classifyHost(xfh) !== 'loopback') return false;
  const xff = request.headers.get('x-forwarded-for');
  if (xff && !isLoopbackIp(xff)) return false;
  if (request.headers.get('tailscale-user-login')) return false;
  if (clientAddress && !isLoopbackIp(clientAddress)) return false;
  return true;
}

/**
 * Classifies the effective host of a request (considering Tailscale Serve's `X-Forwarded-Host`).
 * Rejects any forged/unknown external host with `'forbidden'`.
 */
export function classifyRequestHost(request: Request, clientAddress?: string): HostClass {
  const hostClass = classifyHost(request.headers.get('host'));
  if (hostClass === 'forbidden') return 'forbidden';

  const xfh = request.headers.get('x-forwarded-host');
  if (xfh) {
    const xfhClass = classifyHost(xfh);
    if (xfhClass === 'forbidden') return 'forbidden';
    if (xfhClass !== 'loopback') return xfhClass;
  }

  if (request.headers.get('tailscale-user-login')) return 'tailscale';

  if (hostClass === 'loopback') {
    if (clientAddress && !isLoopbackIp(clientAddress)) {
      if (isTailscaleIp(clientAddress.replace(/^::ffff:/i, ''))) return 'tailscale';
      if (isPrivateLanIp(clientAddress.replace(/^::ffff:/i, ''))) return 'lan';
      return 'forbidden';
    }
    const xff = request.headers.get('x-forwarded-for');
    if (xff && !isLoopbackIp(xff)) {
      const ip = xff.split(',')[0]?.trim().replace(/^::ffff:/i, '') ?? '';
      if (isTailscaleIp(ip)) return 'tailscale';
      if (isPrivateLanIp(ip)) return 'lan';
      return 'forbidden';
    }
  }
  return hostClass;
}

export function isHttpsRequest(request: Request, url: URL): boolean {
  if (url.protocol === 'https:') return true;
  const xfp = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return xfp === 'https';
}

// ---------- token & cookie extraction ----------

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

export function extractDeviceToken(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (auth) {
    const m = auth.match(/^Bearer\s+(\S+)$/i);
    if (m?.[1]) return m[1];
  }
  return parseCookie(request.headers.get('cookie'), DEVICE_COOKIE);
}

export function buildDeviceCookieHeader(token: string, secure: boolean): string {
  const parts = [`${DEVICE_COOKIE}=${encodeURIComponent(token)}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=31536000'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// ---------- paired devices & pair tokens ----------

interface DeviceRowDb {
  id: string;
  name: string;
  token_hash: string;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
}

const toDevice = (r: DeviceRowDb): SyncDevice => ({
  id: r.id,
  name: r.name,
  createdAt: r.created_at,
  lastSeenAt: r.last_seen_at,
  revokedAt: r.revoked_at,
});

export function listSyncDevices(includeRevoked = false): SyncDevice[] {
  const sql = includeRevoked
    ? 'SELECT * FROM sync_devices ORDER BY created_at DESC'
    : 'SELECT * FROM sync_devices WHERE revoked_at IS NULL ORDER BY last_seen_at DESC';
  return (userDb().prepare(sql).all() as unknown as DeviceRowDb[]).map(toDevice);
}

export function verifyDeviceToken(rawToken: string | null): SyncDevice | null {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) return null;
  const hash = sha256Hex(rawToken);
  const row = userDb()
    .prepare('SELECT * FROM sync_devices WHERE token_hash = ? AND revoked_at IS NULL')
    .get(hash) as DeviceRowDb | undefined;
  if (!row) return null;

  const nowMs = Date.now();
  const prev = lastSeenTouch.get(row.id) ?? 0;
  if (nowMs - prev > LAST_SEEN_THROTTLE_MS) {
    lastSeenTouch.set(row.id, nowMs);
    const ts = new Date(nowMs).toISOString();
    try {
      userDb().prepare('UPDATE sync_devices SET last_seen_at = ? WHERE id = ?').run(ts, row.id);
      row.last_seen_at = ts;
    } catch {}
  }
  return toDevice(row);
}

export function verifyRequestDevice(request: Request): SyncDevice | null {
  return verifyDeviceToken(extractDeviceToken(request));
}

function randomCode(len = 6): string {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += PAIR_ALPHABET[bytes[i]! % PAIR_ALPHABET.length]!;
  return out;
}

export function createPairToken(): { token: string; code: string; expiresAt: string } {
  const db = userDb();
  const nowIso = new Date().toISOString();
  // Prune old expired/used tokens opportunistically.
  db.prepare('DELETE FROM sync_pair_tokens WHERE expires_at < ? OR used_at IS NOT NULL').run(nowIso);

  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(token);
  const code = randomCode(6);
  const expiresAt = new Date(Date.now() + PAIR_TTL_MS).toISOString();
  db.prepare('INSERT INTO sync_pair_tokens (token_hash, code, expires_at, used_at) VALUES (?, ?, ?, NULL)').run(tokenHash, code, expiresAt);
  return { token, code, expiresAt };
}

export function claimPairToken(opts: {
  token?: string;
  code?: string;
  deviceName?: string;
}): { device: SyncDevice; bearerToken: string } | { error: string; status: number } {
  const db = userDb();
  const nowIso = new Date().toISOString();
  const cleanToken = opts.token?.trim();
  const cleanCode = opts.code?.trim().toUpperCase().replace(/[\s-]+/g, '');

  if (!cleanToken && !cleanCode) return { error: 'token or code is required', status: 400 };

  db.exec('BEGIN IMMEDIATE');
  try {
    let row: { token_hash: string; expires_at: string; used_at: string | null } | undefined;
    if (cleanToken) {
      row = db.prepare('SELECT token_hash, expires_at, used_at FROM sync_pair_tokens WHERE token_hash = ?').get(sha256Hex(cleanToken)) as
        | { token_hash: string; expires_at: string; used_at: string | null }
        | undefined;
    } else if (cleanCode) {
      row = db
        .prepare('SELECT token_hash, expires_at, used_at FROM sync_pair_tokens WHERE code = ? AND used_at IS NULL ORDER BY expires_at DESC LIMIT 1')
        .get(cleanCode) as { token_hash: string; expires_at: string; used_at: string | null } | undefined;
    }

    if (!row || row.used_at !== null || row.expires_at <= nowIso) {
      db.exec('ROLLBACK');
      return { error: 'Invalid or expired pairing code', status: 401 };
    }

    const updated = db.prepare('UPDATE sync_pair_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(nowIso, row.token_hash);
    if (!updated.changes) {
      db.exec('ROLLBACK');
      return { error: 'Pairing code already used', status: 401 };
    }

    const id = crypto.randomUUID();
    const bearerToken = crypto.randomBytes(32).toString('hex');
    const name = (opts.deviceName?.trim() || 'Mobile Device').slice(0, 80);
    db.prepare('INSERT INTO sync_devices (id, name, token_hash, created_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)').run(
      id,
      name,
      sha256Hex(bearerToken),
      nowIso,
      nowIso,
    );
    db.exec('COMMIT');
    return {
      device: { id, name, createdAt: nowIso, lastSeenAt: nowIso, revokedAt: null },
      bearerToken,
    };
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

export function revokeSyncDevice(id: string): boolean {
  const nowIso = new Date().toISOString();
  const r = userDb().prepare('UPDATE sync_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso, id);
  lastSeenTouch.delete(id);
  return Number(r.changes) > 0;
}

/** Public paths allowed on LAN / Tailscale before a device is paired (pairing page + PWA shell assets). */
export function isPublicRemotePath(pathname: string): boolean {
  if (
    pathname === '/pair' ||
    pathname === '/pair/' ||
    pathname === '/api/sync/claim' ||
    pathname === '/api/sync/health' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname === '/theme-init.js' ||
    pathname === '/favicon.ico'
  ) {
    return true;
  }
  return pathname.startsWith('/icons/') || pathname.startsWith('/_astro/') || pathname.startsWith('/fonts/');
}
