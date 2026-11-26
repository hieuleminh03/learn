import type { APIRoute } from 'astro';
import { enrichHighlight, getHighlightsList } from '../../lib/aggregate';
import { fail, intParam, isDocKey, isInt, json, readJson } from '../../lib/api';
import { notifySyncChange } from '../../lib/sync';
import type { HighlightColor } from '../../lib/types';
import { createHighlight, deleteHighlight, getHighlight, HIGHLIGHT_COLORS, updateHighlight } from '../../lib/userdb';

const MAX_QUOTE = 20_000;
const MAX_NOTE = 100_000;

/** `?id=` one highlight · `?docKey=` highlights of a doc · else latest `?limit=N`. */
export const GET: APIRoute = ({ url }) => {
  const id = url.searchParams.get('id');
  if (id !== null) {
    const h = getHighlight(id);
    return h ? json(enrichHighlight(h)) : fail(404, 'highlight not found');
  }
  const docKey = url.searchParams.get('docKey');
  if (docKey !== null) {
    if (!isDocKey(docKey)) return fail(400, 'invalid docKey');
    return json(getHighlightsList({ docKey }));
  }
  return json(getHighlightsList({ limit: intParam(url.searchParams.get('limit'), 1, 5000, 500) }));
};

/** Create `{ id?, docKey, page?, quote, prefix?, suffix?, note?, color? }`. */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (!isDocKey(b.docKey)) return fail(400, 'invalid docKey');
  if (typeof b.quote !== 'string' || !b.quote.trim() || b.quote.length > MAX_QUOTE) return fail(400, 'quote must be a non-empty string');
  if (b.page !== undefined && b.page !== null && !(isInt(b.page) && b.page >= 1)) return fail(400, 'page must be a positive integer');
  if (b.prefix !== undefined && b.prefix !== null && (typeof b.prefix !== 'string' || b.prefix.length > 500)) return fail(400, 'invalid prefix');
  if (b.suffix !== undefined && b.suffix !== null && (typeof b.suffix !== 'string' || b.suffix.length > 500)) return fail(400, 'invalid suffix');
  if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return fail(400, 'invalid note');
  if (b.color !== undefined && !HIGHLIGHT_COLORS.includes(b.color as HighlightColor)) {
    return fail(400, `color must be one of ${HIGHLIGHT_COLORS.join(', ')}`);
  }
  if (b.id !== undefined && (typeof b.id !== 'string' || b.id.length > 128)) return fail(400, 'invalid id');

  const hl = createHighlight({
    id: b.id as string | undefined,
    docKey: b.docKey,
    page: (b.page as number | null | undefined) ?? null,
    quote: b.quote,
    prefix: (b.prefix as string | null | undefined) ?? null,
    suffix: (b.suffix as string | null | undefined) ?? null,
    note: (b.note as string | undefined) ?? '',
    color: (b.color as HighlightColor | undefined) ?? 'accent',
  });
  notifySyncChange('highlights', 'upsert', hl.id);
  return json(enrichHighlight(hl), 201);
};

/** Update `{ id, note?, color?, quote? }`. */
const update: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (typeof b.id !== 'string' || !b.id.trim()) return fail(400, 'id is required');
  if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_NOTE)) return fail(400, 'invalid note');
  if (b.quote !== undefined && (typeof b.quote !== 'string' || !b.quote.trim() || b.quote.length > MAX_QUOTE)) return fail(400, 'invalid quote');
  if (b.color !== undefined && !HIGHLIGHT_COLORS.includes(b.color as HighlightColor)) {
    return fail(400, `color must be one of ${HIGHLIGHT_COLORS.join(', ')}`);
  }
  const hl = updateHighlight(b.id, {
    note: b.note as string | undefined,
    color: b.color as HighlightColor | undefined,
    quote: b.quote as string | undefined,
  });
  if (!hl) return fail(404, 'highlight not found');
  notifySyncChange('highlights', 'upsert', hl.id);
  return json(enrichHighlight(hl));
};

export const PATCH = update;
export const PUT = update;

/** `?id=` */
export const DELETE: APIRoute = ({ url }) => {
  const id = url.searchParams.get('id')?.trim();
  if (!id) return fail(400, 'id is required');
  if (!deleteHighlight(id)) return fail(404, 'highlight not found');
  notifySyncChange('highlights', 'delete', id);
  return new Response(null, { status: 204 });
};
