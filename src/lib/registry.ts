import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SOURCES_DIR } from './paths';
import type { Source, SourceFormat, SourceKind, SourceStatus } from './types';

interface ManifestEntry {
  id: string;
  kind: SourceKind;
  domain: string;
  title: string;
  url: string | string[];
  branch?: string;
  sparse?: string[];
  license?: string | null;
  manual?: boolean;
  notes?: string;
  year?: number;
}

export interface LockItem {
  url: string;
  final_url: string | null;
  path: string;
  bytes: number;
  sha256: string | null;
  content_type: string | null;
}

export interface Lock {
  id: string;
  status: Exclude<SourceStatus, 'link' | 'pending'>;
  retrieved_at: string | null;
  urls: string[];
  items: LockItem[];
  error: string | null;
  final_url?: string | null;
  git?: { commit: string; commit_date: string; branch: string };
  target?: string;
  license_detected?: { file: string; text: string } | null;
}

interface State {
  stamp: string;
  sources: Source[];
  byId: Map<string, Source>;
  locks: Map<string, Lock>;
  lockStamps: Map<string, string>;
}

const MANIFEST = path.join(SOURCES_DIR, 'manifest.json');
const LOCK_DIR = path.join(SOURCES_DIR, 'lock');
const RECHECK_MS = 1000;

let state: State | null = null;
let checkedAt = 0;

const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function statStamp(file: string): string {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'none';
  }
}

function formatOf(kind: SourceKind, domain: string): SourceFormat {
  switch (kind) {
    case 'git':
      return 'REPO';
    case 'file':
      return domain.startsWith('papers/') ? 'PAPER' : 'PDF';
    case 'index':
      return 'WEB';
    case 'md-sitemap':
      return 'PAGES';
    case 'link':
      return 'LINK';
  }
}

function readLock(id: string): Lock | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(LOCK_DIR, `${id}.json`), 'utf8')) as Lock;
  } catch {
    return null;
  }
}

/**
 * Short SPDX-like label from a manifest license or a license file's opening text:
 * "Attribution-ShareAlike 4.0 International" -> CC-BY-SA-4.0, "The MIT License (MIT)" -> MIT, … ; "—" when unknown.
 */
export function licenseLabel(text: string | null | undefined): string {
  const t = (text ?? '').trim();
  if (!t) return '—';
  if (/^[\w.+-]+( OR [\w.+-]+)*$/.test(t) && !/\s/.test(t.replace(/ OR /g, ''))) return t;
  // The license name is in the first lines; the body is only used for MIT/BSD texts without a title.
  const head = t
    .split(/\r?\n/)
    .filter((l) => /[A-Za-z]{2}/.test(l))
    .slice(0, 4)
    .join(' ');
  if (/\bCC0\b/.test(head)) return 'CC0-1.0';
  if (/attribution|creative commons/i.test(head)) {
    const parts = ['CC-BY'];
    if (/non-?commercial/i.test(head)) parts.push('NC');
    if (/no-?deriv/i.test(head)) parts.push('ND');
    else if (/share-?alike/i.test(head)) parts.push('SA');
    const v = head.match(/\b(\d\.\d)\b/)?.[1];
    return v ? `${parts.join('-')}-${v}` : parts.join('-');
  }
  if (/\bMIT License\b/i.test(head) || /permission is hereby granted, free of charge/i.test(t)) return 'MIT';
  if (/apache license/i.test(head)) return `Apache-${t.match(/version (\d\.\d)/i)?.[1] ?? '2.0'}`;
  if (/affero general public license/i.test(head)) return 'AGPL-3.0';
  if (/lesser general public license/i.test(head)) return `LGPL-${t.match(/version (\d(\.\d)?)/i)?.[1] ?? '3.0'}`;
  if (/general public license/i.test(head)) return `GPL-${t.match(/version (\d(\.\d)?)/i)?.[1] ?? '3.0'}`;
  if (/mozilla public license/i.test(head)) return 'MPL-2.0';
  if (/\bBSD[ -]3-Clause\b/i.test(t)) return 'BSD-3-Clause';
  if (/\bBSD[ -]2-Clause\b/i.test(t)) return 'BSD-2-Clause';
  if (/redistribution and use in source and binary forms/i.test(t)) return 'BSD';
  if (/unlicense/i.test(head)) return 'Unlicense';
  if (/public domain/i.test(head)) return 'public-domain';
  if (/all rights reserved|protected by (the )?copyright/i.test(t)) return 'All rights reserved';
  return '—';
}

/** First line of the repo's license file that reads as a name, e.g. "The MIT License (MIT)". */
function detectedLicense(lock: Lock | null): string | null {
  const line = lock?.license_detected?.text
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s#=*_>-]+|[\s#=*_]+$/g, ''))
    .find((l) => /[A-Za-z]{3}/.test(l));
  return line ? line.slice(0, 80) : null;
}

function build(entries: ManifestEntry[], lockStamps: Map<string, string>, stamp: string): State {
  const sources: Source[] = [];
  const locks = new Map<string, Lock>();
  for (const m of entries) {
    const lock = m.kind === 'link' ? null : readLock(m.id);
    if (lock) locks.set(m.id, lock);
    let status: SourceStatus = m.kind === 'link' ? 'link' : (lock?.status ?? 'pending');
    // A manual file saved after the last fetch run counts as downloaded; a source the manifest no longer
    // marks manual is waiting on its next fetch run, which reports it as failed while its host is down.
    if (status === 'manual' && lock?.target && fs.existsSync(path.join(SOURCES_DIR, lock.target))) status = 'ok';
    else if (status === 'manual' && !m.manual) status = 'failed';
    const detected = m.license ? null : detectedLicense(lock);
    const items = lock?.items ?? [];
    sources.push({
      id: m.id,
      title: m.title,
      author: m.title.match(/\(([^()]+)\)\s*$/)?.[1] ?? null,
      domain: m.domain,
      kind: m.kind,
      format: formatOf(m.kind, m.domain),
      license: m.license ?? detected,
      licenseSource: m.license ? 'manifest' : detected ? 'detected' : null,
      licenseLabel: licenseLabel(m.license ?? lock?.license_detected?.text),
      licenseText: m.license ?? lock?.license_detected?.text?.trim() ?? null,
      urls: lock?.urls.length ? lock.urls : arr(m.url),
      status,
      notes: m.notes ?? null,
      provenance: {
        retrieved_at: lock?.retrieved_at ?? null,
        commit: lock?.git?.commit ?? null,
        commit_date: lock?.git?.commit_date ?? null,
        final_url: lock?.final_url ?? items[0]?.final_url ?? null,
        sha256: m.kind === 'file' ? (items[0]?.sha256 ?? null) : null,
      },
      sizeBytes: items.reduce((n, i) => n + (i.bytes || 0), 0),
      year: m.year ?? null,
      target: lock?.target ?? null,
      error: status === 'failed' && lock?.status === 'manual' ? (m.notes ?? null) : (lock?.error ?? null),
    });
  }
  return { stamp, sources, byId: new Map(sources.map((s) => [s.id, s])), locks, lockStamps };
}

function current(): State {
  const now = Date.now();
  if (state && now - checkedAt < RECHECK_MS) return state;
  checkedAt = now;
  const entries = (JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as { sources: ManifestEntry[] }).sources;
  const lockStamps = new Map<string, string>();
  const parts = [statStamp(MANIFEST)];
  for (const m of entries) {
    if (m.kind === 'link') continue;
    let s = statStamp(path.join(LOCK_DIR, `${m.id}.json`));
    // The directory's mtime changes when a manual download is saved into it.
    if (m.manual) s += `:${statStamp(path.join(SOURCES_DIR, 'files', m.id))}`;
    // Manifest edits (kind, url, pattern) change what a source contains, so they are part of its stamp too.
    s += `:${crypto.createHash('sha1').update(JSON.stringify(m)).digest('hex').slice(0, 12)}`;
    lockStamps.set(m.id, s);
    parts.push(s);
  }
  const stamp = parts.join('|');
  if (!state || state.stamp !== stamp) state = build(entries, lockStamps, stamp);
  return state;
}

/** All manifest sources, in manifest order. Rebuilt when the manifest or any lock file changes. */
export function getSources(): Source[] {
  return current().sources;
}

export function getSource(id: string): Source | undefined {
  return current().byId.get(id);
}

export function getLock(id: string): Lock | undefined {
  return current().locks.get(id);
}

/** Changes whenever the source's lock file changes (or a manual file appears). */
export function lockStamp(id: string): string {
  return current().lockStamps.get(id) ?? 'none';
}

/** Absolute directories holding a source's downloaded files, in lookup order. */
export function sourceRoots(src: Source): string[] {
  const dirs =
    src.kind === 'git'
      ? [path.join(SOURCES_DIR, 'git', src.id)]
      : src.kind === 'file'
        ? [path.join(SOURCES_DIR, 'files', src.id)]
        : src.kind === 'link'
          ? []
          : [path.join(SOURCES_DIR, 'web', src.id), path.join(SOURCES_DIR, 'files', src.id)];
  return dirs.filter((d) => fs.existsSync(d));
}
