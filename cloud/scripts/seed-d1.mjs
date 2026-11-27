#!/usr/bin/env node
// Exports current local data/user.db (strictly read-only) as idempotent INSERT OR IGNORE SQL
// into cloud/out/seed-user.sql, applies cloud/migrations/0001_init.sql (if --migrate or default),
// and executes cloud/out/seed-user.sql against remote D1 `learn-user`.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLOUD_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(CLOUD_DIR, '..');
const USER_DB_PATH = path.join(ROOT_DIR, 'data', 'user.db');
const MIGRATION_FILE = path.join(CLOUD_DIR, 'migrations', '0001_init.sql');
const OUT_DIR = path.join(CLOUD_DIR, 'out');
const SEED_FILE = path.join(OUT_DIR, 'seed-user.sql');

const EXPORT_ONLY = process.argv.includes('--export-only');
const SKIP_MIGRATE = process.argv.includes('--skip-migrate');

const TABLES = [
  { name: 'progress', cols: ['doc_key', 'status', 'scroll', 'heading', 'page', 'updated_at'] },
  { name: 'notes', cols: ['id', 'doc_key', 'page', 'body', 'created_at', 'updated_at', 'rev'] },
  { name: 'bookmarks', cols: ['id', 'doc_key', 'page', 'heading', 'label', 'created_at', 'updated_at'] },
  { name: 'practice', cols: ['problem_id', 'answer', 'revealed', 'grades', 'next_review_at', 'updated_at', 'rev'] },
  { name: 'activity', cols: ['date', 'seconds', 'updated_at'] },
  { name: 'settings', cols: ['key', 'value', 'updated_at'] },
  { name: 'queue', cols: ['doc_key', 'position', 'added_at', 'updated_at'] },
  { name: 'highlights', cols: ['id', 'doc_key', 'page', 'quote', 'prefix', 'suffix', 'note', 'color', 'created_at', 'updated_at'] },
  { name: 'cards', cols: ['id', 'doc_key', 'front', 'back', 'ease', 'interval_days', 'reps', 'lapses', 'due_at', 'last_reviewed_at', 'created_at', 'updated_at'] },
  { name: 'sync_tombstones', cols: ['entity', 'entity_id', 'deleted_at'] },
];

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'bigint') return String(val);
  const str = String(val).replace(/\0/g, '');
  return `'${str.replace(/'/g, "''")}'`;
}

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

if (!fs.existsSync(USER_DB_PATH)) {
  throw new Error(`Local user.db not found at ${USER_DB_PATH}`);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// Open strictly read-only so data/user.db is never touched or modified.
const db = new DatabaseSync(USER_DB_PATH, { open: true, readOnly: true });
const nowIso = new Date().toISOString();
const sqlLines = ['-- Auto-generated read-only export from data/user.db'];
const counts = {};
let totalRows = 0;

try {
  const existingTables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name),
  );

  for (const tbl of TABLES) {
    if (!existingTables.has(tbl.name)) {
      counts[tbl.name] = 0;
      continue;
    }
    const tableCols = new Set(
      db
        .prepare(`PRAGMA table_info("${tbl.name}")`)
        .all()
        .map((c) => c.name),
    );
    const rows = db.prepare(`SELECT * FROM "${tbl.name}"`).all();
    counts[tbl.name] = rows.length;
    totalRows += rows.length;
    if (!rows.length) continue;

    sqlLines.push(`\n-- ${tbl.name} (${rows.length} rows)`);
    for (const row of rows) {
      const vals = tbl.cols.map((col) => {
        let v = tableCols.has(col) ? row[col] : null;
        if (col === 'updated_at' && (v === null || v === undefined)) {
          v = row.created_at ?? nowIso;
        }
        return sqlLiteral(v);
      });
      sqlLines.push(`INSERT OR IGNORE INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES (${vals.join(', ')});`);
    }
  }
} finally {
  db.close();
}

fs.writeFileSync(SEED_FILE, `${sqlLines.join('\n')}\n`, 'utf8');
console.log(`[seed-d1] Exported ${totalRows} total rows to ${path.relative(ROOT_DIR, SEED_FILE)}:`, counts);

if (!EXPORT_ONLY) {
  if (!SKIP_MIGRATE) {
    console.log('[seed-d1] Applying migration 0001_init.sql to remote D1 learn-user...');
    runWrangler(['d1', 'execute', 'learn-user', '--remote', `--file=${MIGRATION_FILE}`]);
  }
  if (totalRows > 0) {
    console.log('[seed-d1] Seeding user rows into remote D1 learn-user...');
    runWrangler(['d1', 'execute', 'learn-user', '--remote', `--file=${SEED_FILE}`]);
  }
  const verifyOut = runWrangler([
    'd1',
    'execute',
    'learn-user',
    '--remote',
    '--json',
    '--command=SELECT (SELECT count(*) FROM progress) AS progress_count, (SELECT count(*) FROM activity) AS activity_count, (SELECT count(*) FROM notes) AS notes_count, (SELECT count(*) FROM bookmarks) AS bookmarks_count, (SELECT count(*) FROM highlights) AS highlights_count, (SELECT count(*) FROM cards) AS cards_count;',
  ]);
  const parsed = JSON.parse(verifyOut);
  console.log('[seed-d1] Remote D1 verification:', JSON.stringify(parsed?.[0]?.results?.[0] ?? parsed));
}
