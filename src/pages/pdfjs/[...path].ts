import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { APIRoute } from 'astro';

/**
 * pdf.js support files from the installed pdfjs-dist: `/pdfjs/<version>/<dir>/<file>`. Only the listed
 * directories, only plain file names (no separators, no dot files), so nothing else can be reached.
 * The version is in the URL, so responses can be cached for a year.
 * pdfjs-dist is resolved from this module's own location (src/ in dev, dist/server/ in the build), so it
 * does not depend on the data root (LEARN_ROOT) or the working directory.
 */
const PKG = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const VERSION = (JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')) as { version: string }).version;
const DIRS = new Set(['cmaps', 'standard_fonts', 'wasm', 'iccs']);
const TYPES: Record<string, string> = {
  bcmap: 'application/octet-stream',
  pfb: 'application/octet-stream',
  ttf: 'font/ttf',
  wasm: 'application/wasm',
  icc: 'application/vnd.iccprofile',
  js: 'text/javascript; charset=utf-8',
};

const handler: APIRoute = ({ params, request }) => {
  const [version, dir, file, ...rest] = (params.path ?? '').split('/');
  if (version !== VERSION || !dir || !DIRS.has(dir) || !file || rest.length || !/^[\w+-][\w.+-]*$/.test(file)) return new Response('Not found', { status: 404 });
  const abs = path.join(PKG, dir, file);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!st.isFile()) return new Response('Not found', { status: 404 });
  const headers = {
    'Content-Type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream',
    'Content-Length': String(st.size),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  };
  if (request.method === 'HEAD') return new Response(null, { headers });
  return new Response(Readable.toWeb(fs.createReadStream(abs)) as ReadableStream<Uint8Array>, { headers });
};

export const GET = handler;
export const HEAD = handler;
