import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { getDocs, resolveFile, splitDocPath } from './docs';
import { indexDb } from './indexdb';
import { ROOT } from './paths';
import { problemDefs, problemPromptText, PROBLEMS_FILE } from './problems';
import { getSources } from './registry';
import { docSections } from './render';
import type { DocRef, Source } from './types';

/** Bump when chunking or extracted text changes; every file is then re-indexed. */
const INDEXER_VERSION = 2;
/** Same for PDF page text, which has its own extraction (unchanged since version 1). */
const PDF_INDEXER_VERSION = 1;
const MAX_WORDS = 900;
const PROBLEMS_SOURCE = '_problems';

interface Chunk {
  path: string;
  page: number | null;
  title: string;
  heading: string;
  body: string;
  kind: string;
  anchor: string;
}

export interface IndexStats {
  files: number;
  indexed: number;
  skipped: number;
  removed: number;
  failed: { file: string; error: string }[];
  /** Files skipped after failing MAX_FAILURES runs in a row (until they change). */
  poisoned: { file: string; error: string }[];
  chunks: number;
  ms: number;
}

/** Splits long text into ~MAX_WORDS pieces at line breaks. */
function pieces(text: string): string[] {
  const words = text.split(/\s+/).length;
  if (words <= MAX_WORDS * 1.3) return [text];
  const out: string[] = [];
  let cur: string[] = [];
  let n = 0;
  for (const line of text.split('\n')) {
    cur.push(line);
    n += line.split(/\s+/).length;
    if (n >= MAX_WORDS) {
      out.push(cur.join('\n'));
      cur = [];
      n = 0;
    }
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}

// ---------- PDF text in worker threads ----------

/** The largest PDFs here (1,400-2,200 pages) extract in under 20 s. */
const PDF_JOB_TIMEOUT_MS = 120_000;
/** Worker deaths in a row, with no job coming back in between, before the pool stops replacing workers. */
const MAX_WORKER_DEATHS = 8;

interface PdfJob {
  file: string;
  resolve: (p: string[]) => void;
  reject: (e: Error) => void;
  timer?: NodeJS.Timeout;
  timedOut?: boolean;
}

/** A job the pool did not run because it gave up or was closed: not the file's fault. */
export class PdfPoolUnavailable extends Error {}
/** The job's worker crashed, exited or timed out: the file's fault, unless every worker dies (see runIndex). */
export class PdfWorkerDied extends Error {}

/**
 * Worker threads extracting PDF text. A worker that crashes, exits or runs past PDF_JOB_TIMEOUT_MS (a
 * hostile or broken PDF can take pdf.js down or spin it) rejects its current job and is replaced, so one
 * file cannot stop the run. If workers keep dying without finishing anything, the pool gives up.
 * Every job settles exactly once: by its worker's answer, or else by that worker's 'error'/'exit'.
 */
export class PdfPool {
  private readonly script = path.join(ROOT, 'scripts', 'lib', 'pdf-text.mjs');
  private workers = new Set<Worker>();
  private idle: Worker[] = [];
  private queue: PdfJob[] = [];
  private jobs = new Map<Worker, PdfJob>();
  private closing = false;
  private deaths = 0;
  private broken: PdfPoolUnavailable | null = null;

  constructor(size: number) {
    for (let i = 0; i < size; i++) this.spawn();
  }

  private spawn() {
    const w = new Worker(this.script);
    const fail = (err: Error) => {
      if (!this.workers.delete(w)) return;
      this.idle = this.idle.filter((x) => x !== w);
      const job = this.jobs.get(w);
      this.jobs.delete(w);
      if (job) {
        clearTimeout(job.timer);
        if (this.closing) job.reject(new PdfPoolUnavailable('PDF pool closed'));
        else job.reject(job.timedOut ? new PdfWorkerDied(`PDF text extraction timed out after ${PDF_JOB_TIMEOUT_MS / 1000} s`) : err);
      }
      if (this.closing) return;
      if (++this.deaths >= MAX_WORKER_DEATHS) {
        this.broken ??= new PdfPoolUnavailable(`PDF workers died ${this.deaths} times in a row without finishing a file (last: ${err.message}); not restarting them`);
        for (const q of this.queue.splice(0)) q.reject(this.broken);
        return;
      }
      this.spawn();
      this.pump();
    };
    w.on('message', (m: { pages?: string[]; error?: string }) => {
      const job = this.jobs.get(w);
      // Too late: the worker is gone (its 'exit'/'error' settled the job) or is being terminated after a
      // timeout (its 'exit' will). Never hand such a worker another job.
      if (!job || job.timedOut || !this.workers.has(w)) return;
      this.jobs.delete(w);
      clearTimeout(job.timer);
      this.deaths = 0;
      if (m.error) job.reject(new Error(m.error));
      else job.resolve(m.pages!);
      this.idle.push(w);
      this.pump();
    });
    w.on('error', (e) => fail(new PdfWorkerDied(`PDF worker crashed: ${e.message}`)));
    w.on('exit', (code) => fail(new PdfWorkerDied(`PDF worker exited (code ${code})`)));
    this.workers.add(w);
    this.idle.push(w);
  }

  /** Whether the pool gave up after MAX_WORKER_DEATHS. */
  get gaveUp(): boolean {
    return this.broken !== null;
  }

  pages(file: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
      if (this.broken || this.closing) return reject(this.broken ?? new PdfPoolUnavailable('PDF pool closed'));
      this.queue.push({ file, resolve, reject });
      this.pump();
    });
  }

  private pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop()!;
      const job = this.queue.shift()!;
      this.jobs.set(w, job);
      // Terminating the worker fires its 'exit', which rejects the job and replaces the worker.
      job.timer = setTimeout(() => {
        job.timedOut = true;
        void w.terminate();
      }, PDF_JOB_TIMEOUT_MS);
      w.postMessage({ id: 0, file: job.file });
    }
  }

  async close() {
    this.closing = true;
    for (const q of this.queue.splice(0)) q.reject(new PdfPoolUnavailable('PDF pool closed'));
    await Promise.all([...this.workers].map((w) => w.terminate()));
  }
}

// ---------- index ----------

interface FileJob {
  src: Source;
  file: string;
  abs: string;
  size: number;
  mtime: number;
  stamp: string;
  docs: DocRef[];
  /** Consecutive failed runs so far for this file version. */
  failures: number;
}

const MAX_FAILURES = 3;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Records a failed file so the next run retries it (see the `fail:` stamps in runIndex). If even that write
 * fails (the database is busy, say), the file keeps its old row and is simply tried again next run.
 */
function recordFailure(job: FileJob, stats: IndexStats, e: unknown, log: (msg: string) => void): void {
  stats.failed.push({ file: `${job.src.id}/${job.file}`, error: message(e) });
  try {
    writeFile({ ...job, stamp: `fail:${job.failures + 1}:${job.stamp}` }, [], null);
  } catch (err) {
    log(`  could not record the failure of ${job.src.id}/${job.file}: ${message(err)}`);
  }
}

/**
 * Each file is written in its own short transaction (IMMEDIATE: takes the write lock up front, so a
 * stale snapshot cannot fail it), never held across awaits: the app's own writes to index.db wait
 * milliseconds, not the length of a render. Committing per file costs ~0.5 ms.
 */
function writeFile(job: FileJob, chunks: Chunk[], pages: number | null): void {
  const db = indexDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const old = db.prepare('SELECT first_row, last_row FROM files WHERE source_id = ? AND file = ?').get(job.src.id, job.file) as
      | { first_row: number | null; last_row: number | null }
      | undefined;
    if (old?.first_row != null) deleteRows(old.first_row, old.last_row);
    const ins = db.prepare('INSERT INTO chunks (source_id, path, page, title, heading, body, kind, anchor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    let first: number | null = null;
    let last: number | null = null;
    for (const c of chunks) {
      const id = Number(ins.run(job.src.id, c.path, c.page, c.title, c.heading, c.body, c.kind, c.anchor).lastInsertRowid);
      first ??= id;
      last = id;
    }
    db.prepare(
      `INSERT INTO files (source_id, file, size, mtime, stamp, pages, first_row, last_row, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source_id, file) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, stamp = excluded.stamp, pages = excluded.pages,
         first_row = excluded.first_row, last_row = excluded.last_row, indexed_at = excluded.indexed_at`,
    ).run(job.src.id, job.file, job.size, job.mtime, job.stamp, pages, first, last, new Date().toISOString());
    db.exec('COMMIT');
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

/** Deletes chunk rows one rowid at a time: FTS5 scans the whole table for `DELETE … WHERE rowid BETWEEN`. */
function deleteRows(first: number, last: number | null): void {
  const del = indexDb().prepare('DELETE FROM chunks WHERE rowid = ?');
  for (let id = first; id <= (last ?? first); id++) del.run(id);
}

function removeFile(sourceId: string, file: string, first: number | null, last: number | null): void {
  const db = indexDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (first != null) deleteRows(first, last);
    db.prepare('DELETE FROM files WHERE source_id = ? AND file = ?').run(sourceId, file);
    db.exec('COMMIT');
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}

function bumpVersion(): void {
  indexDb().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('files_version', ?)").run(String(Date.now()));
}

async function docChunks(job: FileJob): Promise<Chunk[]> {
  const out: Chunk[] = [];
  for (const d of job.docs) {
    const res = await docSections(job.src.id, d.path);
    if (!res) continue;
    for (const s of res.sections) {
      for (const body of pieces(s.text)) out.push({ path: d.path, page: null, title: d.title, heading: s.heading, body, kind: 'doc', anchor: s.anchor });
    }
  }
  return out;
}

/**
 * Incremental, resumable search indexing into data/index.db. A file is skipped when its size, mtime and
 * stamp (indexer and renderer versions, its docs' paths and titles) are unchanged; each file commits on
 * its own, so an interrupted run resumes where it stopped. PDF text comes from worker threads.
 */
export async function runIndex(log: (msg: string) => void = () => {}): Promise<IndexStats> {
  const t0 = Date.now();
  const db = indexDb();
  const stats: IndexStats = { files: 0, indexed: 0, skipped: 0, removed: 0, failed: [], poisoned: [], chunks: 0, ms: 0 };
  const known = new Map<string, { size: number; mtime: number; stamp: string; first_row: number | null; last_row: number | null }>();
  for (const r of db.prepare('SELECT source_id, file, size, mtime, stamp, first_row, last_row FROM files').all() as {
    source_id: string;
    file: string;
    size: number;
    mtime: number;
    stamp: string;
    first_row: number | null;
    last_row: number | null;
  }[])
    known.set(`${r.source_id}\u0000${r.file}`, r);
  const seen = new Set<string>();

  const jobs: FileJob[] = [];
  for (const src of getSources()) {
    if (src.kind === 'link') continue;
    const byFile = new Map<string, DocRef[]>();
    for (const d of getDocs(src.id)) {
      const file = splitDocPath(d.path).file;
      byFile.set(file, [...(byFile.get(file) ?? []), d]);
    }
    for (const [file, docs] of byFile) {
      const abs = resolveFile(src, file);
      if (!abs) continue;
      const st = fs.statSync(abs);
      const stamp = crypto
        .createHash('sha1')
        .update(JSON.stringify([docs[0]?.format === 'pdf' ? PDF_INDEXER_VERSION : INDEXER_VERSION, src.domain, docs.map((d) => [d.path, d.title])]))
        .digest('hex');
      const key = `${src.id}\u0000${file}`;
      seen.add(key);
      stats.files++;
      const k = known.get(key);
      const same = !!k && k.size === st.size && k.mtime === st.mtimeMs;
      if (same && k!.stamp === stamp) {
        stats.skipped++;
        continue;
      }
      // A failed file carries `fail:<n>:<stamp>`: retried next run, skipped after MAX_FAILURES in a row.
      const fail = same ? k!.stamp.match(/^fail:(\d+):(.*)$/) : null;
      const failures = fail && fail[2] === stamp ? Number(fail[1]) : 0;
      if (failures >= MAX_FAILURES) {
        stats.skipped++;
        stats.poisoned.push({ file: `${src.id}/${file}`, error: `failed ${failures} runs in a row; skipped until the file changes` });
        continue;
      }
      jobs.push({ src, file, abs, size: st.size, mtime: st.mtimeMs, stamp, docs, failures });
    }
  }

  // Problems: one pseudo-file for curation/problems.yaml.
  const problemsKey = `${PROBLEMS_SOURCE}\u0000problems.yaml`;
  if (fs.existsSync(PROBLEMS_FILE)) {
    seen.add(problemsKey);
    const st = fs.statSync(PROBLEMS_FILE);
    const k = known.get(problemsKey);
    stats.files++;
    if (k && k.size === st.size && k.mtime === st.mtimeMs && k.stamp === String(INDEXER_VERSION)) stats.skipped++;
    else {
      const chunks = problemDefs().map((p): Chunk => ({ path: p.id, page: null, title: p.title, heading: p.category, body: problemPromptText(p), kind: 'problem', anchor: '' }));
      const fake = { id: PROBLEMS_SOURCE } as Source;
      writeFile({ src: fake, file: 'problems.yaml', abs: PROBLEMS_FILE, size: st.size, mtime: st.mtimeMs, stamp: String(INDEXER_VERSION), docs: [], failures: 0 }, chunks, null);
      stats.indexed++;
      stats.chunks += chunks.length;
    }
  }

  for (const [key, k] of known) {
    if (seen.has(key)) continue;
    const [sourceId, file] = key.split('\u0000') as [string, string];
    removeFile(sourceId, file, k.first_row, k.last_row);
    stats.removed++;
  }

  log(`${stats.files} files: ${stats.skipped} unchanged, ${jobs.length} to index, ${stats.removed} removed`);
  const pdfJobs = jobs.filter((j) => j.docs[0]?.format === 'pdf');
  const docJobs = jobs.filter((j) => j.docs[0]?.format !== 'pdf');
  const pool = pdfJobs.length ? new PdfPool(Math.max(1, Math.min(4, os.cpus().length - 2))) : null;
  let done = 0;
  const progress = () => {
    if (++done % 250 === 0 || done === jobs.length) {
      log(`  ${done}/${jobs.length} files, ${stats.chunks} chunks, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      bumpVersion();
    }
  };

  // Set when the run ends early: PDF jobs cut off by closing the pool are not the file's fault.
  let stopped = false;
  // Worker deaths and jobs the pool never ran are settled once the pool's fate is known: if it gave up
  // before any PDF came back, the environment is broken (pdfjs-dist, say), not the files.
  let pdfOk = 0;
  const deaths: { job: FileJob; e: unknown }[] = [];
  const unrun: IndexStats['failed'] = [];
  try {
    // PDFs extract in worker threads while the main thread indexes docs.
    const pdfDone = Promise.all(
      pdfJobs.map(async (job) => {
        try {
          const pages = await pool!.pages(job.abs);
          pdfOk++;
          const doc = job.docs[0]!;
          const kind = job.src.domain.startsWith('papers/') ? 'paper' : 'pdf';
          const chunks = pages.flatMap((text, i): Chunk[] => (text.trim() ? [{ path: doc.path, page: i + 1, title: doc.title, heading: '', body: text, kind, anchor: '' }] : []));
          writeFile(job, chunks, pages.length);
          stats.indexed++;
          stats.chunks += chunks.length;
        } catch (e) {
          if (stopped) return;
          // Not run by the pool: reported, but the file's row and chunks stay as they were, so the next run
          // simply retries it (no `fail:` count towards being skipped).
          if (e instanceof PdfPoolUnavailable) unrun.push({ file: `${job.src.id}/${job.file}`, error: e.message });
          else if (e instanceof PdfWorkerDied) deaths.push({ job, e });
          else recordFailure(job, stats, e, log);
        }
        progress();
      }),
    );
    // Handled at once: it can reject while the doc loop below is still running, before `await pdfDone`.
    pdfDone.catch(() => {});
    for (const job of docJobs) {
      try {
        const chunks = await docChunks(job);
        writeFile(job, chunks, null);
        stats.indexed++;
        stats.chunks += chunks.length;
      } catch (e) {
        recordFailure(job, stats, e, log);
      }
      progress();
    }
    await pdfDone;
    if (pool?.gaveUp && pdfOk === 0) {
      log(`PDF worker pool failed before any PDF succeeded; check pdfjs-dist; no PDFs were marked failed (${deaths.length + unrun.length} left for the next run)`);
    } else {
      for (const d of deaths) recordFailure(d.job, stats, d.e, log);
      stats.failed.push(...unrun);
    }
    bumpVersion();
  } finally {
    stopped = true;
    await pool?.close();
  }
  stats.ms = Date.now() - t0;
  return stats;
}

/** Totals for reporting: chunk count and database size. */
export function indexInfo(): { chunks: number; files: number; bytes: number } {
  const db = indexDb();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const chunks = (db.prepare('SELECT count(*) AS n FROM chunks').get() as { n: number }).n;
  const files = (db.prepare('SELECT count(*) AS n FROM files').get() as { n: number }).n;
  const file = path.join(ROOT, 'data', 'index.db');
  return { chunks, files, bytes: fs.statSync(file).size };
}
