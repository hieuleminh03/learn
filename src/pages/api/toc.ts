import type { APIRoute } from 'astro';
import { fail, json } from '../../lib/api';
import { getTocChildren, getTocSlice } from '../../lib/docs';
import { getSource } from '../../lib/registry';

/**
 * `?source=&node=KEY` children of one TOC node (top level without `node`), each collapsed with its `count`;
 * `?source=&path=DOC` the page-sized slice for that doc (same as getTocSlice).
 */
export const GET: APIRoute = ({ url }) => {
  const source = url.searchParams.get('source') ?? '';
  if (!getSource(source)) return fail(404, 'unknown source');
  const path = url.searchParams.get('path');
  if (path !== null) return json({ source, path, toc: getTocSlice(source, path) });
  const node = url.searchParams.get('node') ?? undefined;
  const children = getTocChildren(source, node);
  return children ? json({ source, node: node ?? null, children }) : fail(404, 'unknown node');
};
