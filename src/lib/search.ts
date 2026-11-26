import { docHref, splitDocPath } from './docs';
import { indexDb } from './indexdb';
import { getSource } from './registry';
import type { SearchHit } from './types';
import { userDb } from './userdb';

export type SearchKind = 'all' | 'docs' | 'pdfs' | 'papers' | 'problems' | 'notes';
export const SEARCH_KINDS: SearchKind[] = ['all', 'docs', 'pdfs', 'papers', 'problems', 'notes'];

export interface SearchOptions {
  kind?: SearchKind;
  source?: string;
  limit?: number;
  offset?: number;
}

export interface SearchResult {
  q: string;
  total: number;
  hits: SearchHit[];
}

/** Chunk kinds stored in the index, per search filter. */
const CHUNK_KIND: Partial<Record<SearchKind, string>> = { docs: 'doc', pdfs: 'pdf', papers: 'paper', problems: 'problem' };

const WORD = /[\p{L}\p{N}]+/gu;
const NOTES_IN_ALL = 3;

/**
 * User query -> FTS5 query. Words are ANDed, "quoted text" is a phrase and `pre*` a prefix. Every term is
 * rebuilt from its letters and digits inside double quotes, so no FTS5 syntax from the input survives.
 */
export function toFtsQuery(q: string): string | null {
  const terms: string[] = [];
  for (const m of q.matchAll(/"([^"]*)"?|(\S+)/g)) {
    const words = (m[1] ?? m[2] ?? '').match(WORD);
    if (!words?.length) continue;
    const prefix = m[2] !== undefined && m[2].endsWith('*');
    terms.push(`"${words.join(' ')}"${prefix ? '*' : ''}`);
  }
  return terms.length ? terms.join(' AND ') : null;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** FTS snippet markers \u0001…\u0002 -> escaped HTML with <mark>. */
const markSnippet = (s: string) => escapeHtml(s).replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>');

function hitHref(kind: string, sourceId: string, path: string, page: number | null, anchor: string | null): string {
  if (kind === 'problem') return `/problems/${encodeURIComponent(path)}`;
  if (page) return `${docHref(sourceId, path)}?page=${page}`;
  return docHref(sourceId, path, anchor || undefined);
}

interface ChunkRow {
  source_id: string;
  path: string;
  page: number | null;
  title: string;
  heading: string;
  kind: string;
  anchor: string | null;
  snip: string;
  score: number;
}

function searchChunks(fts: string, kind: SearchKind, source: string | undefined, limit: number, offset: number): { total: number; hits: SearchHit[] } {
  const where = ['chunks MATCH ?'];
  const args: (string | number)[] = [fts];
  if (CHUNK_KIND[kind]) {
    where.push('kind = ?');
    args.push(CHUNK_KIND[kind]!);
  }
  if (source) {
    where.push('source_id = ?');
    args.push(source);
  }
  const db = indexDb();
  const total = (db.prepare(`SELECT count(*) AS n FROM chunks WHERE ${where.join(' AND ')}`).get(...args) as { n: number }).n;
  const rows = db
    .prepare(
      `SELECT source_id, path, page, title, heading, kind, anchor,
         snippet(chunks, 5, char(1), char(2), '…', 16) AS snip,
         bm25(chunks, 0, 0, 0, 8.0, 3.0, 1.0, 0, 0) AS score
       FROM chunks WHERE ${where.join(' AND ')} ORDER BY score LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset) as unknown as ChunkRow[];
  const hits = rows.map(
    (r): SearchHit => ({
      kind: r.kind,
      sourceId: r.source_id,
      sourceTitle: r.kind === 'problem' ? 'Problems' : (getSource(r.source_id)?.title ?? r.source_id),
      path: r.path,
      ...(r.page ? { page: r.page } : {}),
      title: r.title,
      ...(r.heading ? { heading: r.heading } : {}),
      snippet: markSnippet(r.snip),
      href: hitHref(r.kind, r.source_id, r.path, r.page, r.anchor),
      score: -r.score,
    }),
  );
  return { total, hits };
}

/** Notes are searched live in user.db (all words must appear). */
function searchNotes(q: string, limit: number, offset: number): { total: number; hits: SearchHit[] } {
  const words = [...new Set((q.match(WORD) ?? []).map((w) => w.toLowerCase()))];
  if (!words.length) return { total: 0, hits: [] };
  const where = words.map(() => "lower(body) LIKE ? ESCAPE '\\'").join(' AND ');
  const args = words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);
  const db = userDb();
  const total = (db.prepare(`SELECT count(*) AS n FROM notes WHERE ${where}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT id, doc_key, page, body FROM notes WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as {
    id: number;
    doc_key: string;
    page: number | null;
    body: string;
  }[];
  const re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  /** Marks matches in the raw text, escaping each piece (never matching inside escaped entities). */
  const highlight = (raw: string) => {
    let out = '';
    let last = 0;
    for (const m of raw.matchAll(re)) {
      out += `${escapeHtml(raw.slice(last, m.index))}<mark>${escapeHtml(m[0])}</mark>`;
      last = m.index + m[0].length;
    }
    return out + escapeHtml(raw.slice(last));
  };
  const hits = rows.map((r): SearchHit => {
    const colon = r.doc_key.indexOf(':');
    const sourceId = r.doc_key.slice(0, colon);
    const path = r.doc_key.slice(colon + 1);
    const at = Math.max(0, r.body.toLowerCase().indexOf(words[0]!) - 60);
    const excerpt = (at ? '…' : '') + r.body.slice(at, at + 200) + (r.body.length > at + 200 ? '…' : '');
    return {
      kind: 'note',
      sourceId,
      sourceTitle: getSource(sourceId)?.title ?? sourceId,
      path,
      ...(r.page ? { page: r.page } : {}),
      title: splitDocPath(path).file.split('/').pop() ?? path,
      snippet: highlight(excerpt),
      href: r.page ? `${docHref(sourceId, path)}?page=${r.page}` : docHref(sourceId, path),
      score: 0,
    };
  });
  return { total, hits };
}

/**
 * Full-text search. `kind=all` returns index hits, with matching notes first on the first page.
 * Snippets are escaped HTML with <mark>.
 */
export function search(q: string, opts: SearchOptions = {}): SearchResult {
  const kind = opts.kind ?? 'all';
  const limit = Math.min(100, Math.max(1, opts.limit ?? 20));
  const offset = Math.max(0, opts.offset ?? 0);
  if (kind === 'notes') return { q, ...searchNotes(q, limit, offset) };
  const fts = toFtsQuery(q);
  if (!fts) return { q, total: 0, hits: [] };
  const docs = searchChunks(fts, kind, opts.source, limit, offset);
  if (kind !== 'all' || opts.source) return { q, ...docs };
  // kind=all shows up to NOTES_IN_ALL notes, on the first page only; `total` counts exactly what can be paged.
  const notes = searchNotes(q, NOTES_IN_ALL, 0);
  return { q, total: docs.total + notes.hits.length, hits: [...(offset === 0 ? notes.hits : []), ...docs.hits] };
}
