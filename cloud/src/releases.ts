import type { Env } from './env';

export interface ReleaseArtifact {
  version: string;
  versionCode?: number;
  electronVersion?: string;
  asset: string;
  size: number;
  sha256: string;
  downloadUrl?: string;
  appAsset?: string;
  appSize?: number;
  appSha256?: string;
  appDownloadUrl?: string;
}

export interface ReleaseManifest {
  version: string;
  tag: string;
  releasedAt: string;
  notes?: string;
  desktop?: ReleaseArtifact | null;
  android?: ReleaseArtifact | null;
}

const RELEASE_MANIFEST_KEY = 'releases/latest.json';
const VALID_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(zip|apk)$/;

function isSafeAssetName(name: string): boolean {
  return VALID_ASSET_NAME.test(name) && !name.includes('..');
}

function contentTypeForAsset(name: string): string {
  return name.toLowerCase().endsWith('.apk')
    ? 'application/vnd.android.package-archive'
    : 'application/zip';
}

function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header) return null;
  const m = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null;
  const [, a, b] = m as unknown as [string, string, string];
  if (!a && !b) return 'invalid';
  let start: number;
  let end: number;
  if (!a) {
    const suffix = Number(b);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(a);
    end = b ? Math.min(Number(b), size - 1) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid';
  return { start, end };
}

function enrichArtifact(art?: ReleaseArtifact | null): ReleaseArtifact | null {
  if (!art || typeof art.asset !== 'string' || !isSafeAssetName(art.asset)) return null;
  const hasAppBundle =
    typeof art.appAsset === 'string' &&
    isSafeAssetName(art.appAsset) &&
    typeof art.appSha256 === 'string' &&
    art.appSha256.length === 64;
  return {
    ...art,
    downloadUrl: `/api/releases/download/${encodeURIComponent(art.asset)}`,
    ...(hasAppBundle
      ? { appDownloadUrl: `/api/releases/download/${encodeURIComponent(art.appAsset!)}` }
      : {}),
  };
}

/**
 * `GET /api/releases/latest` — returns the latest Desktop & Android release metadata from R2.
 * Always served with `private, no-store` so newly published releases appear immediately.
 */
export async function handleReleasesLatest(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'method not allowed' }), {
      status: 405,
      headers: { Allow: 'GET, HEAD', 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  const obj = await env.CONTENT.get(RELEASE_MANIFEST_KEY);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };

  if (!obj) {
    return new Response(request.method === 'HEAD' ? null : JSON.stringify({ available: false }), {
      status: 200,
      headers,
    });
  }

  let parsed: ReleaseManifest;
  try {
    parsed = (await obj.json()) as ReleaseManifest;
  } catch {
    return new Response(request.method === 'HEAD' ? null : JSON.stringify({ available: false }), {
      status: 200,
      headers,
    });
  }

  const payload = {
    available: true,
    version: parsed.version,
    tag: parsed.tag || `v${parsed.version}`,
    releasedAt: parsed.releasedAt,
    notes: parsed.notes ?? '',
    desktop: enrichArtifact(parsed.desktop),
    android: enrichArtifact(parsed.android),
  };

  return new Response(request.method === 'HEAD' ? null : JSON.stringify(payload), {
    status: 200,
    headers,
  });
}

/**
 * `GET|HEAD /api/releases/download/:asset` — authenticated zero-buffer R2 streaming with Range 206 support.
 */
export async function handleReleasesDownload(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  const rawName = url.pathname.slice('/api/releases/download/'.length);
  let assetName: string;
  try {
    assetName = decodeURIComponent(rawName);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
  if (!isSafeAssetName(assetName)) {
    return new Response('Bad Request', { status: 400 });
  }

  const r2Key = `releases/${assetName}`;
  const rangeHeader = request.headers.get('range');
  const ifNoneMatch = request.headers.get('if-none-match');
  const contentType = contentTypeForAsset(assetName);

  if (request.method === 'HEAD' || rangeHeader) {
    const head = await env.CONTENT.head(r2Key);
    if (!head) return new Response('Not found', { status: 404 });

    const size = head.size;
    const headers = new Headers({
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${assetName}"`,
      'Accept-Ranges': 'bytes',
      ETag: head.httpEtag,
      'Last-Modified': head.uploaded.toUTCString(),
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });

    if (!rangeHeader && ifNoneMatch && ifNoneMatch === head.httpEtag) {
      return new Response(null, { status: 304, headers });
    }

    if (rangeHeader) {
      const range = parseRange(rangeHeader, size);
      if (range === 'invalid') {
        headers.set('Content-Range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      if (range) {
        const length = range.end - range.start + 1;
        headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
        headers.set('Content-Length', String(length));
        if (request.method === 'HEAD') return new Response(null, { status: 206, headers });
        const part = await env.CONTENT.get(r2Key, { range: { offset: range.start, length } });
        if (!part) return new Response('Not found', { status: 404 });
        return new Response(part.body, { status: 206, headers });
      }
    }

    headers.set('Content-Length', String(size));
    if (request.method === 'HEAD' || size === 0) return new Response(null, { status: 200, headers });
  }

  const obj = await env.CONTENT.get(r2Key);
  if (!obj) return new Response('Not found', { status: 404 });

  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${assetName}"`,
    'Content-Length': String(obj.size),
    'Accept-Ranges': 'bytes',
    ETag: obj.httpEtag,
    'Last-Modified': obj.uploaded.toUTCString(),
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
  });
  if (ifNoneMatch && ifNoneMatch === obj.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(obj.body, { status: 200, headers });
}
