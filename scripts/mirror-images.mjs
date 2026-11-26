#!/usr/bin/env node
// npm run mirror-images: copies remote images that docs embed (and that have no local file) into
// sources/assets/<host>/<path>, recorded in sources/assets/map.json. Renderers then use the local copy.
// Polite: one request at a time per host with a delay between them, the fetch-sources user agent,
// retries with Retry-After honoured. Images only (image/*), at most 15 MB each. Writes only under
// sources/assets/. Options: --dry-run (scan and count only), --retry-failed (retry 4xx failures too).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { notDevice } from './lib/fetch-paths.mjs';
import { libLoader, ROOT } from './lib/load.mjs';

const DRY = process.argv.includes('--dry-run');
const RETRY_FAILED = process.argv.includes('--retry-failed');
const HOST_DELAY_MS = 500;
const HOST_CONCURRENCY = 6;
const MAX_BYTES = 15 * 1024 * 1024;
const RETRIES = 3;
const TIMEOUT_MS = 60_000;
const FORMATS = new Set(['md', 'mdx', 'qmd', 'ipynb', 'html', 'asciidoc', 'rst']);
const ASSETS = path.join(ROOT, 'sources', 'assets');
const MAP_FILE = path.join(ASSETS, 'map.json');
const UA = JSON.parse(fs.readFileSync(path.join(ROOT, 'sources', 'manifest.json'), 'utf8')).defaults.user_agent;
const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/webp': '.webp', 'image/avif': '.avif', 'image/bmp': '.bmp', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico', 'image/tiff': '.tif' };
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico|tiff?)$/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');

/** Docs worth parsing: anything that can embed a remote image (saved pages resolve relative ones). */
const REMOTE_HINT = /!\[[^\]]*\]\(\s*<?(?:https?:)?\/\/|<img\b[^>]*?\bsrc\s*=\s*\\?["']?(?:https?:)?\/\/|image::?(?:https?:)?\/\/|^\s*\[[^\]]+\]:\s*https?:\/\/\S+\.(?:png|jpe?g|gif|svg|webp)/im;
const ANY_IMAGE = /!\[|<img\b|image::|\.\. (?:image|figure)::/i;

/** Windows-safe path segment: never a separator (a decoded `%2F` stays inside the segment), `.` or `..`. */
function seg(s) {
  let out = s;
  try {
    out = decodeURIComponent(s);
  } catch {}
  out = out.replace(/[/\\<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  if (!out || out === '.' || out === '..') out = '_';
  out = notDevice(out);
  return out.length > 120 ? `${out.slice(0, 80)}_${sha(out).slice(0, 10)}${path.extname(out).slice(0, 10)}` : out;
}

/** sources/assets-relative path for an image URL and its content type. */
function localPath(url, type) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean).map(seg);
  let name = parts.pop() ?? 'index';
  if (u.search) name = `${name.replace(/(\.[\w]+)?$/, `__${sha(u.search).slice(0, 10)}$1`)}`;
  const ext = EXT[type.split(';')[0].trim().toLowerCase()];
  if (!IMAGE_EXT.test(name) && ext) name += ext;
  let rel = ['assets', seg(u.host.toLowerCase()), ...parts, name].join('/');
  if (rel.length > 180) rel = ['assets', seg(u.host.toLowerCase()), '_long', `${sha(url)}${path.extname(name) || ext || ''}`].join('/');
  return rel;
}

function retryAfterMs(res) {
  const h = res.headers.get('retry-after');
  if (!h) return null;
  const n = Number(h);
  const ms = Number.isFinite(n) ? n * 1000 : Date.parse(h) - Date.now();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 1000), 300_000) : null;
}

/** Fetches one image with retries; resolves { buf, type } or throws Error with .status/.permanent. */
async function fetchImage(url) {
  let last;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'image/*' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      last = Object.assign(new Error(e.cause?.code ?? e.message), { permanent: false });
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      last = Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, permanent: false });
      await res.body?.cancel();
      await sleep(retryAfterMs(res) ?? 2000 * 2 ** attempt);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, permanent: true });
    }
    const type = res.headers.get('content-type') ?? '';
    if (!/^image\//i.test(type)) {
      await res.body?.cancel();
      throw Object.assign(new Error(`not an image (${type || 'no content-type'})`), { permanent: true });
    }
    if (Number(res.headers.get('content-length')) > MAX_BYTES) {
      await res.body?.cancel();
      throw Object.assign(new Error('over 15 MB'), { permanent: true });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw Object.assign(new Error('over 15 MB'), { permanent: true });
      chunks.push(chunk);
    }
    return { buf: Buffer.concat(chunks), type };
  }
  throw last;
}

function loadMap() {
  try {
    const m = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
    return { version: 1, items: m.items ?? {}, failed: m.failed ?? {} };
  } catch {
    return { version: 1, items: {}, failed: {} };
  }
}

function saveMap(map) {
  fs.mkdirSync(ASSETS, { recursive: true });
  const tmp = `${MAP_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 1));
  fs.renameSync(tmp, MAP_FILE);
}

// ---------- scan ----------

const t0 = Date.now();
const { load, close } = await libLoader();
const urls = new Map(); // url -> Set(sourceId)
let scanned = 0;
try {
  const { getSources } = await load('/src/lib/registry.ts');
  const { getDocs, resolveFile, splitDocPath } = await load('/src/lib/docs/index.ts');
  const { docRemoteImages } = await load('/src/lib/render/index.ts');
  const { imageKey } = await load('/src/lib/assets.ts');
  for (const src of getSources()) {
    if (!['git', 'md-sitemap', 'index'].includes(src.kind)) continue;
    const saved = src.kind !== 'git';
    const hint = new Map();
    for (const d of getDocs(src.id)) {
      if (!FORMATS.has(d.format)) continue;
      const file = splitDocPath(d.path).file;
      if (!hint.has(file)) {
        const abs = resolveFile(src, file);
        const text = abs ? fs.readFileSync(abs, 'utf8') : '';
        hint.set(file, d.format === 'html' ? /<img\b/i.test(text) : saved ? ANY_IMAGE.test(text) : REMOTE_HINT.test(text));
      }
      if (!hint.get(file)) continue;
      scanned++;
      for (const raw of await docRemoteImages(src.id, d.path).catch(() => [])) {
        const key = imageKey(raw);
        if (!key) continue;
        if (!urls.has(key)) urls.set(key, new Set());
        urls.get(key).add(src.id);
      }
    }
  }
} finally {
  await close();
}
console.log(`scanned ${scanned} docs in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${urls.size} remote image URLs`);

// ---------- download ----------

const map = loadMap();
const have = (u) => map.items[u] && fs.existsSync(path.join(ROOT, 'sources', ...map.items[u].path.split('/')));

// Paths in use, case-folded: NTFS ignores case, so `/x/Fig.png` and `/x/fig.png` would share one file.
const owners = new Map(Object.entries(map.items).map(([u, it]) => [it.path.toLowerCase(), { url: u, sha256: it.sha256, path: it.path }]));
/**
 * `rel`, unless another URL already has that path ignoring case: then its file when the content is the
 * same, else `name.<sha8>.ext`.
 */
function claimPath(rel, url, sha256) {
  const o = owners.get(rel.toLowerCase());
  if (o && o.url !== url) {
    if (o.sha256 === sha256) return o.path;
    rel = rel.replace(/(\.[^./]*)?$/, `.${sha256.slice(0, 8)}$1`);
  }
  owners.set(rel.toLowerCase(), { url, sha256, path: rel });
  return rel;
}
const todo = [...urls.keys()].filter((u) => !have(u) && (RETRY_FAILED || !map.failed[u]?.permanent));
const byHost = new Map();
for (const u of todo) {
  const host = new URL(u).host.toLowerCase();
  byHost.set(host, [...(byHost.get(host) ?? []), u]);
}
console.log(`${urls.size - todo.length} already mirrored or permanently failed, ${todo.length} to fetch from ${byHost.size} hosts${DRY ? ' (dry run)' : ''}`);

if (!DRY && todo.length) {
  let done = 0;
  let dirty = 0;
  const hosts = [...byHost.entries()].sort((a, b) => b[1].length - a[1].length);
  const worker = async () => {
    for (let h = hosts.shift(); h; h = hosts.shift()) {
      const [, list] = h;
      for (const url of list) {
        try {
          const { buf, type } = await fetchImage(url);
          const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
          const rel = claimPath(localPath(url, type), url, sha256);
          const abs = path.join(ROOT, 'sources', ...rel.split('/'));
          // Each host writes only under its own assets/<host>/.
          if (!abs.startsWith(path.join(ASSETS, rel.split('/')[1]) + path.sep)) throw Object.assign(new Error('unsafe path'), { permanent: true });
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, buf);
          map.items[url] = { path: rel, bytes: buf.length, sha256, content_type: type, retrieved_at: new Date().toISOString() };
          delete map.failed[url];
        } catch (e) {
          map.failed[url] = { error: e.message, ...(e.status ? { status: e.status } : {}), permanent: !!e.permanent, at: new Date().toISOString() };
        }
        if (++done % 50 === 0) console.log(`  ${done}/${todo.length}`);
        if (++dirty >= 25) {
          saveMap(map);
          dirty = 0;
        }
        await sleep(HOST_DELAY_MS);
      }
    }
  };
  await Promise.all(Array.from({ length: HOST_CONCURRENCY }, worker));
  saveMap(map);
}

// ---------- report ----------

const per = (key) => {
  const rows = new Map();
  for (const [url, sources] of urls) {
    const names = key === 'host' ? [new URL(url).host.toLowerCase()] : [...sources];
    for (const n of names) {
      const r = rows.get(n) ?? { images: 0, mirrored: 0, failed: 0, bytes: 0 };
      r.images++;
      if (have(url)) {
        r.mirrored++;
        r.bytes += map.items[url].bytes;
      } else if (map.failed[url]) r.failed++;
      rows.set(n, r);
    }
  }
  return [...rows.entries()].sort((a, b) => b[1].images - a[1].images);
};
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
console.log('\nper source (images / mirrored / failed / size):');
for (const [n, r] of per('source')) console.log(`  ${n.padEnd(36)} ${String(r.images).padStart(5)} ${String(r.mirrored).padStart(5)} ${String(r.failed).padStart(5)}  ${mb(r.bytes)}`);
console.log('\nper host (images / mirrored / failed / size):');
for (const [n, r] of per('host')) console.log(`  ${n.padEnd(36)} ${String(r.images).padStart(5)} ${String(r.mirrored).padStart(5)} ${String(r.failed).padStart(5)}  ${mb(r.bytes)}`);
const used = [...urls.keys()].filter(have);
console.log(`\nmirrored ${used.length}/${urls.size} images, ${mb(used.reduce((n, u) => n + map.items[u].bytes, 0))}`);
const failures = [...urls.keys()].filter((u) => !have(u) && map.failed[u]);
if (failures.length) {
  const reasons = new Map();
  for (const u of failures) reasons.set(map.failed[u].error, (reasons.get(map.failed[u].error) ?? 0) + 1);
  console.log(`failed ${failures.length}: ${[...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([e, n]) => `${e} ×${n}`).join(', ')}`);
}
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
