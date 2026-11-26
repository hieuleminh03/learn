import type { APIRoute } from 'astro';
import { fail, intParam, isDocKey, json } from '../../lib/api';
import { docHref, getDoc, getDocs, rawHref, splitDocPath } from '../../lib/docs';
import { getSource } from '../../lib/registry';
import { renderDoc } from '../../lib/render';
import type { OfflinePack } from '../../lib/types';

/** Extracts same-origin `/raw/...` asset URLs referenced in rendered HTML. */
function extractRawAssets(html: string): string[] {
  const out = new Set<string>();
  const re = /(?:src|href)=["'](\/raw\/[^"'\s#?]+(?:\?[^"'\s#]*)?)["']/gi;
  for (const m of html.matchAll(re)) {
    if (m[1]) out.add(m[1]);
  }
  return [...out];
}

/**
 * `?docKey=<sourceId>:<path>` OR `?source=<sourceId>` -> returns the manifest of page URLs and
 * `/raw/...` binary/image assets so the Service Worker can pre-cache chapters or PDFs for offline use.
 */
export const GET: APIRoute = async ({ url }) => {
  const docKeyParam = url.searchParams.get('docKey');
  const sourceParam = url.searchParams.get('source');

  if (docKeyParam) {
    if (!isDocKey(docKeyParam)) return fail(400, 'invalid docKey');
    const colon = docKeyParam.indexOf(':');
    const sourceId = docKeyParam.slice(0, colon);
    const docPath = docKeyParam.slice(colon + 1);
    const src = getSource(sourceId);
    if (!src) return fail(404, 'unknown source');
    const doc = getDoc(sourceId, docPath);
    const rendered = await renderDoc(sourceId, docPath);
    if (!doc && !rendered) return fail(404, 'unknown doc');

    const urls = new Set<string>();
    const assets = new Set<string>();
    urls.add(docHref(sourceId, docPath));
    urls.add(`/api/doc?source=${encodeURIComponent(sourceId)}&path=${encodeURIComponent(docPath)}`);

    if (doc?.format === 'pdf' || rendered?.meta.render === 'pdf') {
      const pdfUrl = rawHref(sourceId, splitDocPath(docPath).file);
      urls.add(pdfUrl);
      assets.add(pdfUrl);
    } else if (rendered?.html) {
      for (const a of extractRawAssets(rendered.html)) {
        urls.add(a);
        assets.add(a);
      }
    }

    const pack: OfflinePack = {
      id: `doc:${docKeyParam}`,
      kind: 'doc',
      title: doc?.title ?? rendered?.title ?? docPath,
      sourceId,
      docKey: docKeyParam,
      urls: [...urls],
      docCount: 1,
      assetCount: assets.size,
    };
    return json(pack);
  }

  if (sourceParam) {
    const src = getSource(sourceParam);
    if (!src || src.kind === 'link') return fail(404, 'unknown or link-only source');
    const limit = intParam(url.searchParams.get('limit'), 1, 500, 120);
    const docs = getDocs(src.id).slice(0, limit);
    const urls = new Set<string>([`/s/${encodeURIComponent(src.id)}`]);
    const assets = new Set<string>();

    // Render and extract image assets for reasonably sized packs (up to 40 docs) to stay snappy.
    const extractHtmlAssets = docs.length <= 40;
    for (const d of docs) {
      urls.add(docHref(src.id, d.path));
      if (d.format === 'pdf') {
        const pdfUrl = rawHref(src.id, splitDocPath(d.path).file);
        urls.add(pdfUrl);
        assets.add(pdfUrl);
      } else if (extractHtmlAssets) {
        const rendered = await renderDoc(src.id, d.path);
        if (rendered?.html) {
          for (const a of extractRawAssets(rendered.html)) {
            urls.add(a);
            assets.add(a);
          }
        }
      }
    }

    const pack: OfflinePack = {
      id: `source:${src.id}`,
      kind: 'source',
      title: src.title,
      sourceId: src.id,
      urls: [...urls],
      docCount: docs.length,
      assetCount: assets.size,
    };
    return json(pack);
  }

  return fail(400, 'docKey or source is required');
};
