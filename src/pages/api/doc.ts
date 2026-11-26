import type { APIRoute } from 'astro';
import { fail, json } from '../../lib/api';
import { renderDoc } from '../../lib/render';

/** `?source=&path=` -> RenderedDoc (sanitized `html`, `headings`, `words`, `prev`/`next`, `meta.render`). */
export const GET: APIRoute = async ({ url }) => {
  const doc = await renderDoc(url.searchParams.get('source') ?? '', url.searchParams.get('path') ?? '');
  return doc ? json(doc) : fail(404, 'unknown doc');
};
