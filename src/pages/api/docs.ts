import type { APIRoute } from 'astro';
import { fail, intParam, json } from '../../lib/api';
import { getDocs } from '../../lib/docs';
import { getSource } from '../../lib/registry';

/** `?source=&limit=&offset=` -> `{ source, total, docs: DocRef[] }` in reading order. */
export const GET: APIRoute = ({ url }) => {
  const source = url.searchParams.get('source') ?? '';
  if (!getSource(source)) return fail(404, 'unknown source');
  const all = getDocs(source);
  const offset = intParam(url.searchParams.get('offset'), 0, 1_000_000, 0);
  const limit = intParam(url.searchParams.get('limit'), 1, 20_000, 500);
  return json({ source, total: all.length, docs: all.slice(offset, offset + limit) });
};
