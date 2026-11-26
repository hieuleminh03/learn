import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { APIRoute } from 'astro';
import { ASSETS_DIR, ASSETS_ID } from '../../../lib/assets';
import { pathFromUrl } from '../../../lib/docs';
import { codeLang } from '../../../lib/docs/formats';
import { getSource, sourceRoots } from '../../../lib/registry';

const TYPES: Record<string, string> = {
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

function contentType(rel: string): string {
  const ext = path.posix.extname(rel).slice(1).toLowerCase();
  return TYPES[ext] ?? (codeLang(rel) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
}

const within = (root: string, p: string) => p.startsWith(root + path.sep);

/** The file at `rel` inside one of the source's roots. `forbidden` when it resolves outside them. */
function resolveRaw(roots: string[], rel: string): { abs: string; st: fs.Stats } | 'forbidden' | null {
  let escaped = false;
  for (const root of roots) {
    const candidate = path.resolve(root, ...rel.split('/'));
    if (!within(root, candidate)) {
      escaped = true;
      continue;
    }
    let real: string;
    let realRoot: string;
    try {
      real = fs.realpathSync.native(candidate);
      realRoot = fs.realpathSync.native(root);
    } catch {
      continue;
    }
    if (!within(realRoot, real)) {
      escaped = true;
      continue;
    }
    const st = fs.statSync(real);
    if (st.isFile()) return { abs: real, st };
  }
  return escaped ? 'forbidden' : null;
}

function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  const m = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null; // absent, multi-range or another unit: send the whole file
  const [, a, b] = m as unknown as [string, string, string];
  if (!a && !b) return 'invalid';
  let start: number;
  let end: number;
  if (!a) {
    if (Number(b) === 0) return 'invalid';
    start = Math.max(0, size - Number(b));
    end = size - 1;
  } else {
    start = Number(a);
    end = b ? Math.min(Number(b), size - 1) : size - 1;
  }
  return start > end || start >= size ? 'invalid' : { start, end };
}

const handler: APIRoute = ({ params, url, request }) => {
  // `/raw/assets/…` serves mirrored remote images from sources/assets (same confinement rules).
  const id = params.source === ASSETS_ID ? ASSETS_ID : getSource(params.source ?? '')?.id;
  const roots = id === ASSETS_ID ? (fs.existsSync(ASSETS_DIR) ? [ASSETS_DIR] : []) : id ? sourceRoots(getSource(id)!) : [];
  const rel = id && pathFromUrl(url.pathname, `/raw/${encodeURIComponent(id)}/`);
  if (!id || !rel) return new Response('Not found', { status: 404 });
  const found = resolveRaw(roots, rel);
  if (found === 'forbidden') return new Response('Forbidden', { status: 403 });
  if (!found) return new Response('Not found', { status: 404 });

  const { abs, st } = found;
  const type = contentType(rel);
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Last-Modified': st.mtime.toUTCString(),
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  // Third-party HTML/SVG opened directly must not run script on this origin. Chrome refuses to show PDFs in a sandbox.
  if (type !== 'application/pdf') headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'";

  const range = parseRange(request.headers.get('range'), st.size);
  if (range === 'invalid') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${st.size}` } });
  const { start, end } = range ?? { start: 0, end: st.size - 1 };
  headers['Content-Length'] = String(st.size === 0 ? 0 : end - start + 1);
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  const status = range ? 206 : 200;
  if (request.method === 'HEAD' || st.size === 0) return new Response(null, { status, headers });
  const body = Readable.toWeb(fs.createReadStream(abs, { start, end })) as ReadableStream<Uint8Array>;
  return new Response(body, { status, headers });
};

export const GET = handler;
export const HEAD = handler;
