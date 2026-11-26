import type { APIRoute } from 'astro';
import { enrichCard, enrichHighlight } from '../../lib/aggregate';
import { fail, intParam, json } from '../../lib/api';
import { search, SEARCH_KINDS, type SearchKind } from '../../lib/search';
import type { SearchHit } from '../../lib/types';
import { userDb } from '../../lib/userdb';

type ExtendedSearchKind = SearchKind | 'highlights' | 'cards';
const EXT_KINDS: ExtendedSearchKind[] = [...SEARCH_KINDS, 'highlights', 'cards'];
const WORD = /[\p{L}\p{N}]+/gu;

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function highlightTerms(raw: string, words: string[]): string {
  if (!words.length) return escapeHtml(raw);
  const re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  let out = '';
  let last = 0;
  for (const m of raw.matchAll(re)) {
    out += `${escapeHtml(raw.slice(last, m.index))}<mark>${escapeHtml(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(raw.slice(last));
}

function searchHighlights(q: string, limit: number, offset: number): { total: number; hits: SearchHit[] } {
  const words = [...new Set((q.match(WORD) ?? []).map((w) => w.toLowerCase()))];
  if (!words.length) return { total: 0, hits: [] };
  const where = words.map(() => "(lower(quote) LIKE ? ESCAPE '\\' OR lower(note) LIKE ? ESCAPE '\\')").join(' AND ');
  const args = words.flatMap((w) => {
    const pat = `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    return [pat, pat];
  });
  const db = userDb();
  const total = (db.prepare(`SELECT count(*) AS n FROM highlights WHERE ${where}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM highlights WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as {
    id: string;
    doc_key: string;
    page: number | null;
    quote: string;
    prefix: string | null;
    suffix: string | null;
    note: string;
    color: 'accent' | 'yellow' | 'green' | 'rose';
    created_at: string;
    updated_at: string;
  }[];
  const hits: SearchHit[] = rows.map((r) => {
    const e = enrichHighlight({
      id: r.id,
      docKey: r.doc_key,
      page: r.page,
      quote: r.quote,
      prefix: r.prefix,
      suffix: r.suffix,
      note: r.note,
      color: r.color,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    });
    const text = r.note ? `${r.quote} — ${r.note}` : r.quote;
    return {
      kind: 'highlight',
      sourceId: e.sourceId,
      sourceTitle: e.sourceTitle,
      path: e.path,
      ...(e.page ? { page: e.page } : {}),
      title: e.docTitle,
      snippet: highlightTerms(text.slice(0, 220), words),
      href: e.href,
      score: 0,
    };
  });
  return { total, hits };
}

function searchCards(q: string, limit: number, offset: number): { total: number; hits: SearchHit[] } {
  const words = [...new Set((q.match(WORD) ?? []).map((w) => w.toLowerCase()))];
  if (!words.length) return { total: 0, hits: [] };
  const where = words.map(() => "(lower(front) LIKE ? ESCAPE '\\' OR lower(back) LIKE ? ESCAPE '\\')").join(' AND ');
  const args = words.flatMap((w) => {
    const pat = `%${w.replace(/[\\%_]/g, '\\$&')}%`;
    return [pat, pat];
  });
  const db = userDb();
  const total = (db.prepare(`SELECT count(*) AS n FROM cards WHERE ${where}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM cards WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as {
    id: string;
    doc_key: string | null;
    front: string;
    back: string;
    ease: number;
    interval_days: number;
    reps: number;
    lapses: number;
    due_at: string;
    last_reviewed_at: string | null;
    created_at: string;
    updated_at: string;
  }[];
  const hits: SearchHit[] = rows.map((r) => {
    const e = enrichCard({
      id: r.id,
      docKey: r.doc_key,
      front: r.front,
      back: r.back,
      ease: r.ease,
      intervalDays: r.interval_days,
      reps: r.reps,
      lapses: r.lapses,
      dueAt: r.due_at,
      lastReviewedAt: r.last_reviewed_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    });
    return {
      kind: 'card',
      sourceId: e.sourceId ?? 'cards',
      sourceTitle: e.sourceTitle ?? 'Flashcards',
      path: e.id,
      title: r.front.slice(0, 120),
      snippet: highlightTerms(r.back.slice(0, 220), words),
      href: `/review?card=${encodeURIComponent(r.id)}`,
      score: 0,
    };
  });
  return { total, hits };
}

/** `?q=&kind=all|docs|pdfs|papers|problems|notes|highlights|cards&source=&limit=20&offset=0` -> `{ q, total, hits }`. */
export const GET: APIRoute = ({ url }) => {
  const q = (url.searchParams.get('q') ?? '').slice(0, 500);
  const kind = (url.searchParams.get('kind') ?? 'all') as ExtendedSearchKind;
  if (!EXT_KINDS.includes(kind)) return fail(400, `kind must be one of ${EXT_KINDS.join(', ')}`);
  const limit = intParam(url.searchParams.get('limit'), 1, 100, 20);
  const offset = intParam(url.searchParams.get('offset'), 0, 10_000, 0);
  const source = url.searchParams.get('source') || undefined;

  if (kind === 'highlights') return json({ q, ...searchHighlights(q, limit, offset) });
  if (kind === 'cards') return json({ q, ...searchCards(q, limit, offset) });

  const base = search(q, { kind, source, limit, offset });
  if (kind !== 'all' || source) return json(base);

  const hl = searchHighlights(q, 3, 0);
  const cards = searchCards(q, 3, 0);
  return json({
    q,
    total: base.total + hl.hits.length + cards.hits.length,
    hits: offset === 0 ? [...hl.hits, ...cards.hits, ...base.hits] : base.hits,
  });
};
