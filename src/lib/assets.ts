import fs from 'node:fs';
import path from 'node:path';
import { SOURCES_DIR } from './paths';

/**
 * Mirrored remote images (`npm run mirror-images`): files under `sources/assets/<host>/<path>`, listed in
 * `sources/assets/map.json`. Renderers use the local copy when one exists, served from `/raw/assets/…`.
 */
export const ASSETS_DIR = path.join(SOURCES_DIR, 'assets');
export const ASSETS_MAP = path.join(ASSETS_DIR, 'map.json');
/** Pseudo source id under /raw for mirrored files. */
export const ASSETS_ID = 'assets';

export interface MirrorEntry {
  /** Relative to `sources/`, e.g. `assets/i.imgur.com/BKsBnmG.png`. */
  path: string;
  bytes: number;
  sha256: string;
  content_type: string;
  retrieved_at: string;
}

export interface MirrorMap {
  version: 1;
  items: Record<string, MirrorEntry>;
  failed: Record<string, { error: string; status?: number; at: string }>;
}

/** Key for an image URL: parsed and re-serialized, fragment dropped; null for anything but http(s). */
export function imageKey(url: string): string | null {
  try {
    const u = new URL(url.startsWith('//') ? `https:${url}` : url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

const TRACKERS = /(^|\.)(amazon-adsystem\.com|assoc-amazon\.com|doubleclick\.net|google-analytics\.com|googletagmanager\.com|scorecardresearch\.com|facebook\.com|pixel\.wp\.com)$/i;

/** Ad and tracking pixels embedded in some saved pages: never loaded, never mirrored. */
export function isTracker(url: string): boolean {
  try {
    return TRACKERS.test(new URL(url.startsWith('//') ? `https:${url}` : url).hostname);
  } catch {
    return false;
  }
}

let state: { checkedAt: number; stamp: string; items: Map<string, string> } | null = null;

function load() {
  const now = Date.now();
  if (state && now - state.checkedAt < 1000) return state;
  let stamp = 'none';
  try {
    const st = fs.statSync(ASSETS_MAP);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch {}
  if (!state || state.stamp !== stamp) {
    const items = new Map<string, string>();
    if (stamp !== 'none') {
      try {
        const map = JSON.parse(fs.readFileSync(ASSETS_MAP, 'utf8')) as MirrorMap;
        for (const [url, e] of Object.entries(map.items ?? {})) items.set(url, e.path);
      } catch {}
    }
    state = { checkedAt: now, stamp, items };
  }
  state.checkedAt = now;
  return state;
}

/** Changes whenever map.json changes (part of the render cache key). */
export function assetsStamp(): string {
  return load().stamp;
}

/** `/raw/assets/<host>/<path>` for a mirrored image URL (http and https count as the same), else null. */
export function mirrorHref(url: string): string | null {
  const key = imageKey(url);
  if (!key) return null;
  const items = load().items;
  const rel = items.get(key) ?? items.get(key.replace(/^https?:/, (p) => (p === 'https:' ? 'http:' : 'https:')));
  if (!rel?.startsWith(`${ASSETS_ID}/`)) return null;
  return `/raw/${rel.split('/').map(encodeURIComponent).join('/')}`;
}
