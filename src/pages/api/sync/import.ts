import type { APIRoute } from 'astro';
import { json, readJson } from '../../../lib/api';
import { importSnapshot } from '../../../lib/sync';

/** Safe additive merge import of a previously exported JSON snapshot. */
export const POST: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;
  return json(importSnapshot(b));
};
