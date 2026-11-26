import type { APIRoute } from 'astro';
import { fail, json, readJson } from '../../lib/api';
import { renderMarkdownPreview } from '../../lib/render';

const MAX_MARKDOWN = 250_000;

export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  if (typeof b.markdown !== 'string') return fail(400, 'markdown must be a string');
  if (b.markdown.length > MAX_MARKDOWN) return fail(400, 'markdown too large');
  const html = await renderMarkdownPreview(b.markdown);
  return json({ html });
};
