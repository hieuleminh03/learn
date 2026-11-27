#!/usr/bin/env node
// Fast, resumable, incremental uploader for cloud/out/r2/** + cloud/out/raw-manifest.json
// to Cloudflare R2 bucket `learn-content`.
// - Tracks `{ [r2Key]: sha256 }` in cloud/out/r2-uploaded.json so re-runs skip unchanged objects.
// - Reads wrangler's OAuth token strictly in-memory (NEVER printed or logged).
// - Uploads objects <= 40 MB via 20 concurrent HTTPS PUT requests with Content-Type + retry backoff.
// - Uploads objects > 40 MB via `wrangler r2 object put "learn-content/<key>" --file=... --remote`.

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLOUD_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(CLOUD_DIR, '..');
const OUT_DIR = path.join(CLOUD_DIR, 'out');
const R2_DIR = path.join(OUT_DIR, 'r2');
const RAW_MANIFEST_FILE = path.join(OUT_DIR, 'raw-manifest.json');
const UPLOADED_STATE_FILE = path.join(OUT_DIR, 'r2-uploaded.json');

const ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '2af49d7e0e0ade5b46b8b4c9d4f4a95f';
const BUCKET_NAME = process.env.R2_BUCKET || 'learn-content';
const CONCURRENCY = Number(process.env.R2_CONCURRENCY) || 20;
const LARGE_FILE_THRESHOLD = 40 * 1024 * 1024; // 40 MB
const MAX_RETRIES = 5;
const DRY_RUN = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveWranglerConfigPaths() {
  const paths = [];
  if (process.env.APPDATA) {
    paths.push(path.join(process.env.APPDATA, 'xdg.config', '.wrangler', 'config', 'default.toml'));
  }
  const home = os.homedir();
  paths.push(
    path.join(home, '.wrangler', 'config', 'default.toml'),
    path.join(home, '.config', '.wrangler', 'config', 'default.toml'),
  );
  return paths;
}

function readWranglerTokenInMemory() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN.trim();
  for (const p of resolveWranglerConfigPaths()) {
    if (!fs.existsSync(p)) continue;
    const raw = fs.readFileSync(p, 'utf8');
    const m = raw.match(/^\s*oauth_token\s*=\s*"([^"]+)"/m);
    if (m?.[1]) return m[1].trim();
  }
  throw new Error('Wrangler OAuth token not found in default.toml (and CLOUDFLARE_API_TOKEN is unset)');
}

function resolveWranglerJs() {
  const candidates = [
    path.join(CLOUD_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    path.join(ROOT_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', 'wrangler', 'bin', 'wrangler.js') : '',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

async function execWrangler(args, timeoutMs = 600_000) {
  const cfgPath = path.join(CLOUD_DIR, 'wrangler.jsonc');
  const fullArgs = [...args, ...(fs.existsSync(cfgPath) ? ['--config', cfgPath] : [])];
  const wranglerJs = resolveWranglerJs();
  if (wranglerJs) {
    return execFileAsync(process.execPath, [wranglerJs, ...fullArgs], {
      cwd: CLOUD_DIR,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
  }
  const cmd = process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler';
  return execFileAsync(cmd, fullArgs, {
    cwd: CLOUD_DIR,
    shell: process.platform === 'win32',
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
}

let cachedToken = null;
let refreshPromise = null;

async function getValidToken(forceRefresh = false) {
  if (!forceRefresh && cachedToken) return cachedToken;
  if (forceRefresh) {
    if (!refreshPromise) {
      refreshPromise = (async () => {
        try {
          await execWrangler(['whoami'], 30_000);
        } catch {
          // Ignore output; reading default.toml picks up any refreshed token
        }
        cachedToken = readWranglerTokenInMemory();
        return cachedToken;
      })().finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  }
  cachedToken = readWranglerTokenInMemory();
  return cachedToken;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function encodeR2KeyForUrl(key) {
  return key.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

function collectJsonTasks() {
  const tasks = [];
  const walk = (dir, relPrefix) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else {
        const buf = fs.readFileSync(full);
        tasks.push({
          key: rel,
          localPath: full,
          bytes: buf.length,
          contentType: 'application/json; charset=utf-8',
          sha256: sha256Buffer(buf),
        });
      }
    }
  };
  walk(R2_DIR, '');
  return tasks;
}

function loadUploadedState() {
  if (FORCE || !fs.existsSync(UPLOADED_STATE_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(UPLOADED_STATE_FILE, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

function saveUploadedState(state) {
  const tmp = `${UPLOADED_STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, UPLOADED_STATE_FILE);
}

async function putViaRestApi(task) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET_NAME}/objects/${encodeR2KeyForUrl(task.key)}`;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const token = await getValidToken(false);
    let body;
    if (task.bytes <= 4 * 1024 * 1024) {
      body = fs.readFileSync(task.localPath);
    } else {
      body = Readable.toWeb(fs.createReadStream(task.localPath));
    }

    let res;
    try {
      res = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': task.contentType,
          'Content-Length': String(task.bytes),
        },
        body,
        ...(task.bytes > 4 * 1024 * 1024 ? { duplex: 'half' } : {}),
        signal: AbortSignal.timeout(180_000),
      });
    } catch (err) {
      if (attempt === MAX_RETRIES) throw new Error(`Network error uploading ${task.key}: ${err.message}`);
      await sleep(1000 * 2 ** attempt + Math.floor(Math.random() * 400));
      continue;
    }

    if (res.ok) {
      await res.body?.cancel();
      return;
    }

    const status = res.status;
    const errBody = await res.text().catch(() => '');

    if (status === 401 && attempt < MAX_RETRIES) {
      await getValidToken(true);
      continue;
    }

    if ((status === 429 || status >= 500) && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get('retry-after'));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1200 * 2 ** attempt + Math.floor(Math.random() * 500);
      await sleep(Math.min(waitMs, 60_000));
      continue;
    }

    throw new Error(`HTTP ${status} uploading ${task.key}: ${errBody.slice(0, 240)}`);
  }
}

async function putLargeViaWrangler(task) {
  for (let attempt = 0; attempt <= 3; attempt++) {
    try {
      await execWrangler(
        [
          'r2',
          'object',
          'put',
          `${BUCKET_NAME}/${task.key}`,
          `--file=${task.localPath}`,
          `--content-type=${task.contentType}`,
          '--remote',
        ],
        900_000,
      );
      return;
    } catch (err) {
      if (attempt === 3) {
        throw new Error(`wrangler r2 object put failed for ${task.key}: ${err.stderr || err.message}`);
      }
      await sleep(3000 * (attempt + 1));
    }
  }
}

if (!fs.existsSync(R2_DIR) || !fs.existsSync(RAW_MANIFEST_FILE)) {
  throw new Error('Missing cloud/out/r2 or cloud/out/raw-manifest.json — run export-content.mjs first.');
}

const t0 = Date.now();
await getValidToken(true); // Ensure Wrangler OAuth token is fresh before starting parallel batch

const jsonTasks = collectJsonTasks();
const rawManifest = JSON.parse(fs.readFileSync(RAW_MANIFEST_FILE, 'utf8'));
const rawTasks = rawManifest.items ?? [];
const allTasks = [...jsonTasks, ...rawTasks];

const uploadedState = loadUploadedState();
const toUpload = [];
let skippedCount = 0;
let skippedBytes = 0;

for (const task of allTasks) {
  if (!FORCE && uploadedState[task.key] === task.sha256) {
    skippedCount++;
    skippedBytes += task.bytes;
  } else {
    toUpload.push(task);
  }
}

const smallTasks = toUpload.filter((t) => t.bytes <= LARGE_FILE_THRESHOLD);
const largeTasks = toUpload.filter((t) => t.bytes > LARGE_FILE_THRESHOLD);

const totalBytesAll = allTasks.reduce((acc, t) => acc + t.bytes, 0);
const toUploadBytes = toUpload.reduce((acc, t) => acc + t.bytes, 0);

console.log(
  `[upload-r2] Total R2 objects: ${allTasks.length} (${(totalBytesAll / 1024 ** 3).toFixed(3)} GB) | ` +
    `Skipped unchanged: ${skippedCount} | To upload: ${toUpload.length} (${(toUploadBytes / 1024 ** 3).toFixed(3)} GB; ` +
    `${smallTasks.length} <=40MB, ${largeTasks.length} >40MB)`,
);

if (DRY_RUN) {
  process.exit(0);
}

let uploadedCount = 0;
let uploadedBytes = 0;
let sinceLastSave = 0;
const errors = [];

// 1. Upload <= 40 MB objects with 20x concurrency
let cursor = 0;
async function worker() {
  while (true) {
    const idx = cursor++;
    if (idx >= smallTasks.length) break;
    const task = smallTasks[idx];
    try {
      await putViaRestApi(task);
      uploadedState[task.key] = task.sha256;
      uploadedCount++;
      uploadedBytes += task.bytes;
      sinceLastSave++;

      if (sinceLastSave >= 250) {
        sinceLastSave = 0;
        saveUploadedState(uploadedState);
      }
      if (uploadedCount % 500 === 0 || uploadedCount === smallTasks.length) {
        const sec = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `[upload-r2] Uploaded ${uploadedCount}/${toUpload.length} objects (${(uploadedBytes / 1024 ** 2).toFixed(1)} MB) in ${sec}s...`,
        );
      }
    } catch (err) {
      console.error(`[upload-r2] ERROR ${task.key}: ${err.message}`);
      errors.push({ key: task.key, error: err.message });
    }
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, smallTasks.length)) }, () => worker()));
saveUploadedState(uploadedState);

// 2. Upload > 40 MB objects via wrangler r2 object put --remote
for (const task of largeTasks) {
  const mb = (task.bytes / 1024 ** 2).toFixed(1);
  console.log(`[upload-r2] Uploading large object (${mb} MB) via wrangler: ${task.key}...`);
  try {
    await putLargeViaWrangler(task);
    uploadedState[task.key] = task.sha256;
    uploadedCount++;
    uploadedBytes += task.bytes;
    saveUploadedState(uploadedState);
    console.log(`[upload-r2] Completed large object: ${task.key}`);
  } catch (err) {
    console.error(`[upload-r2] ERROR large object ${task.key}: ${err.message}`);
    errors.push({ key: task.key, error: err.message });
  }
}

const totalSec = ((Date.now() - t0) / 1000).toFixed(1);
console.log('\n=== UPLOAD SUMMARY ===');
console.log(
  JSON.stringify(
    {
      elapsedSec: Number(totalSec),
      bucket: BUCKET_NAME,
      totalObjectsInManifest: allTasks.length,
      totalGB: Math.round((totalBytesAll / 1024 ** 3) * 1000) / 1000,
      uploadedNow: uploadedCount,
      skippedUnchanged: skippedCount,
      failed: errors.length,
    },
    null,
    2,
  ),
);

if (errors.length > 0) {
  console.error('[upload-r2] Failed keys:', errors.slice(0, 20));
  process.exitCode = 1;
}
