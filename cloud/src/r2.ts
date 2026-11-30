import type { DocRef, Position, RenderedDoc, TocNode } from '../../src/lib/types';
import type { CatalogData, CatalogSource, DocPackData, Env, SourceTocData } from './env';

export const TOC_FULL_LIMIT = 400;

const CACHE_ORIGIN = 'https://r2-cache.learn.internal/r25/';
const MEM_TTL_MS = 60_000;

interface MemEntry<T> {
  at: number;
  val: T;
}

const memJson = new Map<string, MemEntry<unknown>>();
const MEM_MAX = 48;

function memGet<T>(key: string): T | null {
  const hit = memJson.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > MEM_TTL_MS) {
    memJson.delete(key);
    return null;
  }
  memJson.delete(key);
  memJson.set(key, hit);
  return hit.val as T;
}

function memSet(key: string, val: unknown) {
  memJson.set(key, { at: Date.now(), val });
  if (memJson.size > MEM_MAX) {
    const first = memJson.keys().next().value;
    if (first !== undefined) memJson.delete(first);
  }
}

/** Reads a JSON object from R2 with Cloudflare edge `caches.default` + short isolate memory LRU. */
export async function getR2Json<T>(env: Env, ctx: ExecutionContext | undefined, key: string, ttlSec = 300): Promise<T | null> {
  const mem = memGet<T>(key);
  if (mem !== null) return mem;

  const cache = (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(CACHE_ORIGIN + encodeURIComponent(key), { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const val = (await hit.json()) as T;
        memSet(key, val);
        return val;
      }
    } catch {}
  }

  const obj = await env.CONTENT.get(key);
  if (!obj) return null;
  const text = await obj.text();
  const val = JSON.parse(text) as T;
  memSet(key, val);

  if (cache) {
    const resp = new Response(text, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=${ttlSec}`,
      },
    });
    const put = cache.put(cacheKey, resp).catch(() => {});
    if (ctx) ctx.waitUntil(put);
  }

  return val;
}

// ---------- Catalog, TOC, Docs ----------

export async function getCatalog(env: Env, ctx?: ExecutionContext): Promise<CatalogData> {
  const data = await getR2Json<CatalogData>(env, ctx, 'meta/catalog.json', 300);
  if (data) return data;
  return { generatedAt: new Date(0).toISOString(), sources: [], paths: [], problems: [] };
}

export async function getSourceById(env: Env, ctx: ExecutionContext | undefined, sourceId: string): Promise<CatalogSource | null> {
  const cat = await getCatalog(env, ctx);
  return cat.sources.find((s) => s.id === sourceId) ?? null;
}

export async function getSourceToc(env: Env, ctx: ExecutionContext | undefined, sourceId: string): Promise<SourceTocData | null> {
  if (!/^[\w.-]+$/.test(sourceId)) return null;
  return getR2Json<SourceTocData>(env, ctx, `meta/toc/${sourceId}.json`, 300);
}

export async function getDocPack(env: Env, ctx: ExecutionContext | undefined, packKey: string): Promise<DocPackData | null> {
  return getR2Json<DocPackData>(env, ctx, packKey, 3600);
}

export async function getRenderedDoc(
  env: Env,
  ctx: ExecutionContext | undefined,
  sourceId: string,
  docPath: string,
): Promise<RenderedDoc | null> {
  const [src, tocData] = await Promise.all([getSourceById(env, ctx, sourceId), getSourceToc(env, ctx, sourceId)]);
  if (!src || !tocData) return null;

  const doc = tocData.docs.find((d) => d.path === docPath);
  const rawPackRef = tocData.docToPack[docPath];

  if (rawPackRef) {
    const packKey = rawPackRef.startsWith('packs/') ? rawPackRef : `packs/${sourceId}/${rawPackRef.endsWith('.json') ? rawPackRef : `${rawPackRef}.json`}`;
    const pack = await getDocPack(env, ctx, packKey);
    const hit = pack?.[docPath];
    if (hit) return hit;
  }

  // Fallback for PDFs (which don't need HTML inside a pack).
  if (doc?.format === 'pdf') {
    const { prev, next } = getDocNeighbors(tocData, docPath);
    return {
      html: '',
      title: doc.title,
      headings: [],
      words: 0,
      ...(prev ? { prev: { path: prev.path, title: prev.title } } : {}),
      ...(next ? { next: { path: next.path, title: next.title } } : {}),
      meta: {
        format: 'pdf',
        updated: src.provenance.commit_date ?? src.provenance.retrieved_at,
        render: 'pdf',
      },
    };
  }

  return null;
}

// ---------- TOC slicing & URL helpers (exact parity with src/lib/docs) ----------

const collapse = (n: TocNode): TocNode => (n.children.length ? { ...n, children: [], collapsed: true } : n);

export function getTocSlice(tocData: SourceTocData | null, docPath?: string): TocNode[] {
  if (!tocData) return [];
  if (tocData.docs.length <= TOC_FULL_LIMIT) return tocData.toc;
  const chain = new Set<string>();
  const find = (nodes: TocNode[]): boolean =>
    nodes.some((n) => {
      if (n.path === docPath || find(n.children)) {
        if (n.key) chain.add(n.key);
        return true;
      }
      return false;
    });
  if (docPath) find(tocData.toc);
  const cut = (nodes: TocNode[]): TocNode[] => nodes.map((n) => (n.key && chain.has(n.key) ? { ...n, children: cut(n.children) } : collapse(n)));
  return cut(tocData.toc);
}

export function getTocChildren(tocData: SourceTocData | null, key?: string): TocNode[] | null {
  if (!tocData) return null;
  if (!key) return tocData.toc.map(collapse);
  const find = (nodes: TocNode[]): TocNode | null => {
    for (const n of nodes) {
      if (n.key === key) return n;
      const hit = find(n.children);
      if (hit) return hit;
    }
    return null;
  };
  return find(tocData.toc)?.children.map(collapse) ?? null;
}

export function getDocNeighbors(tocData: SourceTocData | null, docPath: string): { prev?: DocRef; next?: DocRef } {
  if (!tocData) return {};
  const idx = tocData.docs.findIndex((d) => d.path === docPath);
  if (idx === -1) return {};
  return { prev: tocData.docs[idx - 1], next: tocData.docs[idx + 1] };
}

export function splitDocPath(p: string): { file: string; fragment: string | null } {
  const slash = p.lastIndexOf('/');
  const hash = p.indexOf('#', slash + 1);
  return hash === -1 ? { file: p, fragment: null } : { file: p.slice(0, hash), fragment: p.slice(hash + 1) };
}

export function docHref(sourceId: string, docPath: string, anchor?: string): string {
  const enc = docPath.split('/').map(encodeURIComponent).join('/');
  return `/read/${encodeURIComponent(sourceId)}/${enc}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`;
}

export function rawHref(sourceId: string, rel: string): string {
  return `/raw/${encodeURIComponent(sourceId)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
}

export function resumeHref(sourceId: string, docPath: string, position?: Partial<Position> | null): string {
  if (position?.page) return `${docHref(sourceId, docPath)}?page=${position.page}`;
  return docHref(sourceId, docPath, position?.heading ?? undefined);
}

export function pathFromUrl(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  try {
    return pathname
      .slice(prefix.length)
      .split('/')
      .filter(Boolean)
      .map((s) => decodeURIComponent(s))
      .join('/');
  } catch {
    return null;
  }
}

// ---------- R2 Raw Asset & PDF Range 206 Streaming ----------

const MIME_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  xhtml: 'application/xhtml+xml',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  ipynb: 'application/json',
  xml: 'application/xml',
  md: 'text/markdown; charset=utf-8',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  zip: 'application/zip',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
};

function guessContentType(key: string, metaType?: string): string {
  if (metaType) return metaType;
  const dot = key.lastIndexOf('.');
  if (dot !== -1) {
    const ext = key.slice(dot + 1).toLowerCase();
    if (MIME_TYPES[ext]) return MIME_TYPES[ext]!;
  }
  return 'application/octet-stream';
}

function parseRangeHeader(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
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

/** Validates `/raw/<source>/<path>` against traversal and streams from R2 with full HTTP Range 206 support. */
export async function serveRawObject(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  const rawSegments = url.pathname.slice('/raw/'.length).split('/');
  const decoded: string[] = [];
  for (const seg of rawSegments) {
    if (!seg) continue;
    let d: string;
    try {
      d = decodeURIComponent(seg);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (!d || d === '.' || d === '..' || d.includes('/') || d.includes('\\') || d.includes('\0')) {
      return new Response('Forbidden', { status: 403 });
    }
    decoded.push(d);
  }
  if (decoded.length < 2) return new Response('Not found', { status: 404 });

  const r2Key = `raw/${decoded.join('/')}`;
  const rangeHeader = request.headers.get('range');
  const ifNoneMatch = request.headers.get('if-none-match');

  // Use HEAD metadata first for HEAD requests or Range validation (exact Content-Range & 416 handling).
  if (request.method === 'HEAD' || rangeHeader) {
    const head = await env.CONTENT.head(r2Key);
    if (!head) return new Response('Not found', { status: 404 });

    const size = head.size;
    const type = guessContentType(r2Key, head.httpMetadata?.contentType);
    const headers = new Headers({
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      ETag: head.httpEtag,
      'Last-Modified': head.uploaded.toUTCString(),
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    if (type !== 'application/pdf') {
      headers.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'");
    }

    if (!rangeHeader && ifNoneMatch && ifNoneMatch === head.httpEtag) {
      return new Response(null, { status: 304, headers });
    }

    if (rangeHeader) {
      const range = parseRangeHeader(rangeHeader, size);
      if (range === 'invalid') {
        headers.set('Content-Range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      if (range) {
        const length = range.end - range.start + 1;
        headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
        headers.set('Content-Length', String(length));
        if (request.method === 'HEAD') return new Response(null, { status: 206, headers });

        const obj = await env.CONTENT.get(r2Key, { range: { offset: range.start, length } });
        if (!obj) return new Response('Not found', { status: 404 });
        return new Response(obj.body, { status: 206, headers });
      }
    }

    headers.set('Content-Length', String(size));
    if (request.method === 'HEAD' || size === 0) return new Response(null, { status: 200, headers });
  }

  // Non-range full GET.
  const obj = await env.CONTENT.get(r2Key);
  if (!obj) return new Response('Not found', { status: 404 });

  const type = guessContentType(r2Key, obj.httpMetadata?.contentType);
  const headers = new Headers({
    'Content-Type': type,
    'Content-Length': String(obj.size),
    'Accept-Ranges': 'bytes',
    ETag: obj.httpEtag,
    'Last-Modified': obj.uploaded.toUTCString(),
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
  });
  if (type !== 'application/pdf') {
    headers.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'");
  }
  if (ifNoneMatch && ifNoneMatch === obj.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(obj.body, { status: 200, headers });
}
