#!/usr/bin/env node
// Builds cloud/out/doc-map.json mapping `{ [sourceId]: { [docPath]: { start, count, pages?: [page, chunkId][] } } }`
// aligned 1:1 with the 0-based `chunkId` ordering (`ORDER BY rowid ASC`) in R2 `search/chunks/<blockIdx>.json`,
// and uploads `search/doc-map.json` to Cloudflare R2 bucket `learn-content` (unless --no-upload).

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLOUD_DIR = path.join(ROOT_DIR, 'cloud');
const INDEX_DB_PATH = path.join(ROOT_DIR, 'data', 'index.db');
const OUT_DIR = path.join(CLOUD_DIR, 'out');
const DOC_MAP_FILE = path.join(OUT_DIR, 'doc-map.json');
const R2_DOC_MAP_COPY = path.join(OUT_DIR, 'r2', 'search', 'doc-map.json');
const UPLOADED_STATE_FILE = path.join(OUT_DIR, 'r2-uploaded.json');
const BUCKET_NAME = process.env.R2_BUCKET || 'learn-content';
const NO_UPLOAD = process.argv.includes('--no-upload');

function resolveWranglerJs() {
  const candidates = [
    path.join(CLOUD_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    path.join(ROOT_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'wrangler', 'bin', 'wrangler.js') : '',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function runWrangler(args) {
  const cfgPath = path.join(CLOUD_DIR, 'wrangler.jsonc');
  const fullArgs = [...args, ...(fs.existsSync(cfgPath) ? ['--config', cfgPath] : [])];
  const wranglerJs = resolveWranglerJs();
  if (wranglerJs) {
    return execFileSync(process.execPath, [wranglerJs, ...fullArgs], {
      cwd: CLOUD_DIR,
      stdio: 'pipe',
      encoding: 'utf8',
      windowsHide: true,
    });
  }
  const cmd = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  return execFileSync(cmd, fullArgs, {
    cwd: CLOUD_DIR,
    stdio: 'pipe',
    encoding: 'utf8',
    shell: process.platform === 'win32',
    windowsHide: true,
  });
}

if (!fs.existsSync(INDEX_DB_PATH)) {
  throw new Error(`Missing ${INDEX_DB_PATH} — run npm run index first.`);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const db = new DatabaseSync(INDEX_DB_PATH, { open: true, readOnly: true });
const rows = db.prepare('SELECT source_id, path, page FROM chunks ORDER BY rowid ASC').all();
db.close();

// Verify alignment against cloud/out/r2/search/chunks/0.json if present locally
const block0Path = path.join(OUT_DIR, 'r2', 'search', 'chunks', '0.json');
if (fs.existsSync(block0Path) && rows.length > 0) {
  const block0 = JSON.parse(fs.readFileSync(block0Path, 'utf8'));
  if (block0[0] && (block0[0][0] !== rows[0].source_id || block0[0][1] !== rows[0].path)) {
    throw new Error(
      `Chunk 0 mismatch between data/index.db (${rows[0].source_id}:${rows[0].path}) and search/chunks/0.json (${block0[0][0]}:${block0[0][1]})`,
    );
  }
}

/** @type {Record<string, Record<string, { start: number, count: number, pages?: [number, number][] }>>} */
const docMap = {};
let sourceCount = 0;
let docCount = 0;
let pdfWithPages = 0;

for (let chunkId = 0; chunkId < rows.length; chunkId++) {
  const r = rows[chunkId];
  const sid = r.source_id;
  const docPath = r.path;

  let bySource = docMap[sid];
  if (!bySource) {
    bySource = {};
    docMap[sid] = bySource;
    sourceCount++;
  }

  let entry = bySource[docPath];
  if (!entry) {
    entry = { start: chunkId, count: 1 };
    bySource[docPath] = entry;
    docCount++;
  } else {
    entry.count++;
  }

  if (r.page !== null && r.page !== undefined) {
    if (!entry.pages) {
      entry.pages = [];
      pdfWithPages++;
    }
    entry.pages.push([Number(r.page), chunkId]);
  }
}

const json = JSON.stringify(docMap);
fs.writeFileSync(DOC_MAP_FILE, json, 'utf8');

if (fs.existsSync(path.dirname(R2_DOC_MAP_COPY))) {
  fs.writeFileSync(R2_DOC_MAP_COPY, json, 'utf8');
}

const sha256 = crypto.createHash('sha256').update(json, 'utf8').digest('hex');
const sizeKb = Math.round((Buffer.byteLength(json, 'utf8') / 1024) * 10) / 10;

console.log(
  `[build-doc-map] Wrote ${path.relative(ROOT_DIR, DOC_MAP_FILE)} (${sizeKb} KB): ` +
    `${rows.length} chunks across ${sourceCount} sources, ${docCount} docs (${pdfWithPages} paged PDFs)`,
);

if (!NO_UPLOAD) {
  console.log(`[build-doc-map] Uploading search/doc-map.json to R2 bucket ${BUCKET_NAME}...`);
  runWrangler([
    'r2',
    'object',
    'put',
    `${BUCKET_NAME}/search/doc-map.json`,
    `--file=${DOC_MAP_FILE}`,
    '--content-type=application/json; charset=utf-8',
    '--remote',
  ]);
  if (fs.existsSync(UPLOADED_STATE_FILE)) {
    try {
      const st = JSON.parse(fs.readFileSync(UPLOADED_STATE_FILE, 'utf8')) ?? {};
      st['search/doc-map.json'] = sha256;
      fs.writeFileSync(UPLOADED_STATE_FILE, JSON.stringify(st, null, 2), 'utf8');
    } catch {}
  }
  console.log('[build-doc-map] Uploaded search/doc-map.json to R2 successfully.');
}
