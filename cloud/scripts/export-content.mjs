#!/usr/bin/env node
// Exports all rendered content, catalog metadata, TOCs, raw asset manifest, and prefix-sharded
// BM25 search index into cloud/out/r2/ + cloud/out/raw-manifest.json for Cloudflare R2.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { libLoader, ROOT } from '../../scripts/lib/load.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLOUD_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(CLOUD_DIR, 'out');
const R2_DIR = path.join(OUT_DIR, 'r2');
const RAW_MANIFEST_FILE = path.join(OUT_DIR, 'raw-manifest.json');
const INDEX_DB_PATH = path.join(ROOT, 'data', 'index.db');

const MAX_PACK_BYTES = 1_400_000; // ~1.4 MB max uncompressed JSON per pack (under 1.5 MB target)
const RENDER_BATCH = 16;
const BLOCK_SIZE = 256;
const TOP_POSTINGS = 260;
const TOP_POSTINGS_COMMON = 160;
const MAX_BODY_EXCERPT = 3200;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const SEARCH_ONLY = process.argv.includes('--search-only');
const SOURCES_ARG = process.argv.find((a) => a.startsWith('--sources='));
const ONLY_SOURCES = SOURCES_ARG ? new Set(SOURCES_ARG.slice('--sources='.length).split(',').map((s) => s.trim()).filter(Boolean)) : null;

const MIME_TYPES = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  xhtml: 'application/xhtml+xml',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
  ipynb: 'application/json',
  xml: 'application/xml',
  md: 'text/markdown; charset=utf-8',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  zip: 'application/zip',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
};

const RAW_ATTR_RE = /(?:src|href)=["'](\/raw\/[^"'\s#?]+)(?:\?[^"'\s#]*)?(?:#[^"'\s]*)?["']/gi;

function within(root, p) {
  return p.startsWith(root + path.sep);
}

function resolveRaw(roots, rel) {
  for (const root of roots) {
    const candidate = path.resolve(root, ...rel.split('/'));
    if (!within(root, candidate)) continue;
    let real;
    let realRoot;
    try {
      real = fs.realpathSync.native(candidate);
      realRoot = fs.realpathSync.native(root);
    } catch {
      continue;
    }
    if (!within(realRoot, real)) continue;
    const st = fs.statSync(real);
    if (st.isFile()) return { abs: real, bytes: st.size };
  }
  return null;
}

function sha256File(absPath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(absPath, 'r');
  const buf = Buffer.allocUnsafe(256 * 1024);
  try {
    let n = 0;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function tokenize(text) {
  if (!text) return [];
  const norm = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const matches = norm.match(/[a-z0-9]{2,40}/g);
  if (!matches) return [];
  const out = [];
  for (let i = 0; i < matches.length; i++) {
    const t = matches[i];
    if (/^\d{5,}$/.test(t) || /^[0-9a-f]{16,}$/.test(t)) continue;
    out.push(t);
  }
  return out;
}

function countTerms(tokens) {
  const map = new Map();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    map.set(t, (map.get(t) ?? 0) + 1);
  }
  return map;
}

const t0 = Date.now();
const { load, close } = await libLoader();

try {
  const { getSources, getSource, sourceRoots } = await load('/src/lib/registry.ts');
  const { getDocs, getToc, splitDocPath } = await load('/src/lib/docs/index.ts');
  const { codeLang } = await load('/src/lib/docs/formats.ts');
  const { ASSETS_DIR, ASSETS_ID } = await load('/src/lib/assets.ts');
  const { getPaths } = await load('/src/lib/curation.ts');
  const { problemDefs, getProblem } = await load('/src/lib/problems.ts');
  const { renderDoc } = await load('/src/lib/render/index.ts');

  const contentTypeFor = (rel) => {
    const ext = path.posix.extname(rel).slice(1).toLowerCase();
    return MIME_TYPES[ext] ?? (codeLang(rel) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
  };

  // Reset output tree cleanly
  if (SEARCH_ONLY) {
    fs.rmSync(path.join(R2_DIR, 'search'), { recursive: true, force: true });
    fs.mkdirSync(path.join(R2_DIR, 'search', 'idx'), { recursive: true });
    fs.mkdirSync(path.join(R2_DIR, 'search', 'chunks'), { recursive: true });
  } else if (ONLY_SOURCES) {
    fs.mkdirSync(path.join(R2_DIR, 'meta', 'toc'), { recursive: true });
    fs.mkdirSync(path.join(R2_DIR, 'packs'), { recursive: true });
  } else {
    fs.rmSync(R2_DIR, { recursive: true, force: true });
    fs.mkdirSync(path.join(R2_DIR, 'meta', 'toc'), { recursive: true });
    fs.mkdirSync(path.join(R2_DIR, 'packs'), { recursive: true });
    fs.mkdirSync(path.join(R2_DIR, 'search', 'idx'), { recursive: true });
    fs.mkdirSync(path.join(R2_DIR, 'search', 'chunks'), { recursive: true });
  }

  // Read PDF page counts from index.db (read-only)
  const idb = new DatabaseSync(INDEX_DB_PATH, { open: true, readOnly: true });
  const pagesMap = new Map();
  for (const r of idb.prepare('SELECT source_id, file, pages FROM files WHERE pages IS NOT NULL').all()) {
    pagesMap.set(`${r.source_id}:${r.file}`, r.pages);
  }

  /** @type {Map<string, { key: string, localPath: string, bytes: number, contentType: string }>} */
  const rawMap = new Map();
  let unresolvedRaw = 0;

  const registerRawKey = (sourceId, rel) => {
    const r2Key = `raw/${sourceId}/${rel}`;
    if (rawMap.has(r2Key)) return;
    const roots = sourceId === ASSETS_ID ? (fs.existsSync(ASSETS_DIR) ? [ASSETS_DIR] : []) : (() => {
      const s = getSource(sourceId);
      return s ? sourceRoots(s) : [];
    })();
    const found = resolveRaw(roots, rel);
    if (!found) {
      unresolvedRaw++;
      return;
    }
    rawMap.set(r2Key, {
      key: r2Key,
      localPath: found.abs,
      bytes: found.bytes,
      contentType: contentTypeFor(rel),
    });
  };

  const scanHtmlRawRefs = (html) => {
    if (!html) return;
    for (const m of html.matchAll(RAW_ATTR_RE)) {
      const pathname = m[1];
      const segs = pathname.slice('/raw/'.length).split('/').filter(Boolean);
      if (segs.length < 2) continue;
      let decoded;
      try {
        decoded = segs.map((s) => decodeURIComponent(s));
      } catch {
        continue;
      }
      if (decoded.some((d) => !d || d === '.' || d === '..' || d.includes('/') || d.includes('\\') || d.includes('\0'))) {
        continue;
      }
      const sourceId = decoded[0];
      const rel = decoded.slice(1).join('/');
      registerRawKey(sourceId, rel);
    }
  };

  // ---------- Stage 1: Sources, TOCs, Rendered Doc Packs & Raw Assets ----------
  const sources = getSources();
  const catalogSources = [];
  let totalDocsCount = 0;
  let renderedDocsCount = 0;
  let pdfDocsCount = 0;
  let totalPacksCount = 0;
  let renderErrorCount = 0;
  const problems = [];

  if (!SEARCH_ONLY) {
    const targetSources = ONLY_SOURCES ? sources.filter((s) => ONLY_SOURCES.has(s.id)) : sources;
    console.log(`[export] Exporting ${targetSources.length} source(s)${ONLY_SOURCES ? ' (incremental --sources)' : ''}...`);

    if (ONLY_SOURCES && fs.existsSync(RAW_MANIFEST_FILE)) {
      const prev = JSON.parse(fs.readFileSync(RAW_MANIFEST_FILE, 'utf8'));
      for (const item of prev.items ?? []) rawMap.set(item.key, item);
    }

    for (const src of targetSources) {
      const docs = src.kind === 'link' ? [] : getDocs(src.id);
      const toc = src.kind === 'link' ? [] : getToc(src.id);
      totalDocsCount += docs.length;

      const docToPack = {};
      const nonPdfDocs = [];

      for (const d of docs) {
        if (d.format === 'pdf') {
          pdfDocsCount++;
          const rel = splitDocPath(d.path).file;
          registerRawKey(src.id, rel);
        } else {
          nonPdfDocs.push(d);
        }
      }

      if (nonPdfDocs.length > 0) {
        const srcPackDir = path.join(R2_DIR, 'packs', src.id);
        fs.mkdirSync(srcPackDir, { recursive: true });
        if (ONLY_SOURCES) {
          for (const f of fs.readdirSync(srcPackDir)) fs.rmSync(path.join(srcPackDir, f), { force: true });
        }

        let packIdx = 0;
        let currentPack = {};
        let currentBytes = 2; // "{}"
        let currentCount = 0;

        const flushPack = () => {
          if (currentCount === 0) return;
          const packFile = path.join(srcPackDir, `${packIdx}.json`);
          fs.writeFileSync(packFile, JSON.stringify(currentPack), 'utf8');
          totalPacksCount++;
          packIdx++;
          currentPack = {};
          currentBytes = 2;
          currentCount = 0;
        };

        for (let i = 0; i < nonPdfDocs.length; i += RENDER_BATCH) {
          const batch = nonPdfDocs.slice(i, i + RENDER_BATCH);
          const renderedBatch = await Promise.all(batch.map((d) => renderDoc(src.id, d.path)));

          for (let j = 0; j < batch.length; j++) {
            const d = batch[j];
            const rendered = renderedBatch[j];
            if (!rendered || rendered.meta.render === 'error') {
              renderErrorCount++;
              console.error(`[export] RENDER ERROR: ${src.id}:${d.path}`);
              continue;
            }
            scanHtmlRawRefs(rendered.html);

            const entryJson = JSON.stringify(rendered);
            const entryBytes = Buffer.byteLength(d.path, 'utf8') + Buffer.byteLength(entryJson, 'utf8') + 6;
            if (currentCount > 0 && currentBytes + entryBytes > MAX_PACK_BYTES) {
              flushPack();
            }
            const packKey = `packs/${src.id}/${packIdx}.json`;
            currentPack[d.path] = rendered;
            docToPack[d.path] = packKey;
            currentBytes += entryBytes;
            currentCount++;
            renderedDocsCount++;

            if (renderedDocsCount % 2000 === 0) {
              console.log(`[export] Rendered ${renderedDocsCount} non-PDF docs (${totalPacksCount} packs written)...`);
            }
          }
        }
        flushPack();
      }

      fs.writeFileSync(
        path.join(R2_DIR, 'meta', 'toc', `${src.id}.json`),
        JSON.stringify({ sourceId: src.id, toc, docs, docToPack }),
        'utf8',
      );

      let pdfPages = null;
      if (src.kind === 'file') {
        const firstKey = docs[0] ? `${src.id}:${docs[0].path}` : [...pagesMap.keys()].find((k) => k.startsWith(`${src.id}:`));
        pdfPages = (firstKey ? pagesMap.get(firstKey) : null) ?? docs[0]?.pages ?? null;
      }

      catalogSources.push({
        ...src,
        docCount: docs.length,
        pdfPages,
        firstDocPath: docs[0]?.path ?? null,
      });
    }

    // ---------- Stage 2: Pre-render all 52 Problems & Write meta/catalog.json ----------
    if (!ONLY_SOURCES) {
      const defs = problemDefs();
      for (const def of defs) {
        const prob = await getProblem(def.id);
        if (!prob) {
          throw new Error(`Failed to pre-render problem ${def.id}`);
        }
        scanHtmlRawRefs(prob.promptHtml);
        for (const sec of prob.sections) scanHtmlRawRefs(sec.html);
        problems.push({
          id: prob.id,
          title: prob.title,
          category: prob.category,
          sourceId: prob.sourceId,
          sourceTitle: getSource(prob.sourceId)?.title ?? prob.sourceId,
          docPath: prob.docPath,
          promptHtml: prob.promptHtml,
          sections: prob.sections,
        });
      }

      const catalog = {
        generatedAt: new Date().toISOString(),
        sources: catalogSources,
        paths: getPaths(),
        problems,
      };
      fs.writeFileSync(path.join(R2_DIR, 'meta', 'catalog.json'), JSON.stringify(catalog), 'utf8');
      console.log(`[export] Wrote meta/catalog.json (${catalogSources.length} sources, ${catalog.paths.length} paths, ${problems.length} pre-rendered problems)`);
    }
  }

  if (ONLY_SOURCES) {
    idb.close();
    const rawItems = [...rawMap.values()].sort((a, b) => a.key.localeCompare(b.key));
    const rawTotalBytes = rawItems.reduce((s, r) => s + r.bytes, 0);
    fs.writeFileSync(
      RAW_MANIFEST_FILE,
      JSON.stringify({ generatedAt: new Date().toISOString(), totalCount: rawItems.length, totalBytes: rawTotalBytes, items: rawItems }),
      'utf8',
    );
    console.log(`[export] Incremental export done: ${renderedDocsCount} docs, ${totalPacksCount} packs, ${renderErrorCount} errors.`);
    if (renderErrorCount > 0) process.exitCode = 1;
    await close();
    process.exit(process.exitCode ?? 0);
  }

  // ---------- Stage 3: Prefix-Sharded BM25 Search Index ----------
  console.log('[export] Building prefix-sharded BM25 index from data/index.db...');
  const chunkRows = idb
    .prepare('SELECT source_id, path, page, title, heading, body, kind, anchor FROM chunks ORDER BY rowid ASC')
    .all();
  idb.close();

  const totalChunks = chunkRows.length;
  const numBlocks = Math.ceil(totalChunks / BLOCK_SIZE);
  const docLens = new Float32Array(totalChunks);
  let totalWeightedLen = 0;

  /** @type {Map<string, number[]>} term -> flat [chunkId, titleTf, headingTf, bodyTf, ...] */
  const postingsMap = new Map();
  let blockBuf = [];

  for (let chunkId = 0; chunkId < totalChunks; chunkId++) {
    const r = chunkRows[chunkId];
    const titleStr = r.title ?? '';
    const headingStr = r.heading ?? '';
    const bodyStr = r.body ?? '';

    const tToks = tokenize(titleStr);
    const hToks = tokenize(headingStr);
    const bToks = tokenize(bodyStr);

    const dl = tToks.length * 8 + hToks.length * 3 + bToks.length;
    docLens[chunkId] = dl;
    totalWeightedLen += dl;

    const tCounts = countTerms(tToks);
    const hCounts = countTerms(hToks);
    const bCounts = countTerms(bToks);

    const allTerms = new Set([...tCounts.keys(), ...hCounts.keys(), ...bCounts.keys()]);
    for (const term of allTerms) {
      let arr = postingsMap.get(term);
      if (!arr) {
        arr = [];
        postingsMap.set(term, arr);
      }
      arr.push(chunkId, tCounts.get(term) ?? 0, hCounts.get(term) ?? 0, bCounts.get(term) ?? 0);
    }

    const excerptBody = bodyStr.length > MAX_BODY_EXCERPT ? bodyStr.slice(0, MAX_BODY_EXCERPT) : bodyStr;
    blockBuf.push([
      r.source_id,
      r.path,
      r.page ?? null,
      titleStr,
      headingStr,
      r.kind,
      r.anchor || null,
      excerptBody,
    ]);

    if (blockBuf.length === BLOCK_SIZE || chunkId === totalChunks - 1) {
      const blockIdx = Math.floor(chunkId / BLOCK_SIZE);
      fs.writeFileSync(path.join(R2_DIR, 'search', 'chunks', `${blockIdx}.json`), JSON.stringify(blockBuf), 'utf8');
      blockBuf = [];
    }
  }

  const avgLen = totalChunks > 0 ? Math.round((totalWeightedLen / totalChunks) * 100) / 100 : 1;

  // Group terms by 2-char prefix bucket
  /** @type {Map<string, string[]>} */
  const buckets = new Map();
  for (const term of postingsMap.keys()) {
    const p2 = /^[a-z0-9]{2}$/.test(term.slice(0, 2)) ? term.slice(0, 2) : '_other';
    let list = buckets.get(p2);
    if (!list) {
      list = [];
      buckets.set(p2, list);
    }
    list.push(term);
  }

  let idxShardCount = 0;
  let maxShardBytes = 0;
  let maxShardName = '';

  for (const [p2, terms] of buckets) {
    terms.sort();
    const shardObj = {};
    for (const term of terms) {
      const flat = postingsMap.get(term);
      const df = flat.length / 4;
      const scored = [];
      for (let i = 0; i < flat.length; i += 4) {
        const cid = flat[i];
        const tTf = flat[i + 1];
        const hTf = flat[i + 2];
        const bTf = flat[i + 3];
        const tf = tTf * 8 + hTf * 3 + bTf;
        const normDl = 1 - BM25_B + BM25_B * (docLens[cid] / avgLen);
        const score = tf / (tf + BM25_K1 * normDl);
        scored.push({ cid, tTf, hTf, bTf, score });
      }
      scored.sort((a, b) => b.score - a.score || a.cid - b.cid);
      const maxP = df > 1200 ? TOP_POSTINGS_COMMON : TOP_POSTINGS;
      const limit = Math.min(scored.length, maxP);
      const p = new Array(limit);
      for (let i = 0; i < limit; i++) {
        const s = scored[i];
        p[i] = [s.cid, s.tTf, s.hTf, s.bTf];
      }
      shardObj[term] = { df, p };
    }
    const json = JSON.stringify(shardObj);
    const bytes = Buffer.byteLength(json, 'utf8');
    if (bytes > maxShardBytes) {
      maxShardBytes = bytes;
      maxShardName = `${p2}.json`;
    }
    fs.writeFileSync(path.join(R2_DIR, 'search', 'idx', `${p2}.json`), json, 'utf8');
    idxShardCount++;
  }

  fs.writeFileSync(
    path.join(R2_DIR, 'search', 'meta.json'),
    JSON.stringify({
      totalChunks,
      avgLen,
      blockSize: BLOCK_SIZE,
      numBlocks,
      k1: BM25_K1,
      b: BM25_B,
    }),
    'utf8',
  );

  // ---------- Stage 4: Compute SHA-256 & Sizes for Raw Assets + Summary ----------
  let rawItems = [];
  let rawTotalBytes = 0;
  if (SEARCH_ONLY && fs.existsSync(RAW_MANIFEST_FILE)) {
    const existingRaw = JSON.parse(fs.readFileSync(RAW_MANIFEST_FILE, 'utf8'));
    rawItems = existingRaw.items ?? [];
    rawTotalBytes = existingRaw.totalBytes ?? 0;
  } else {
    console.log(`[export] Hashing ${rawMap.size} referenced raw files & PDFs...`);
    for (const item of rawMap.values()) {
      rawTotalBytes += item.bytes;
      rawItems.push({
        ...item,
        sha256: sha256File(item.localPath),
      });
    }
    rawItems.sort((a, b) => a.key.localeCompare(b.key));

    fs.writeFileSync(
      RAW_MANIFEST_FILE,
      JSON.stringify({
        generatedAt: new Date().toISOString(),
        totalCount: rawItems.length,
        totalBytes: rawTotalBytes,
        items: rawItems,
      }),
      'utf8',
    );
  }

  // Count generated JSON files & bytes under cloud/out/r2
  let jsonFilesCount = 0;
  let jsonTotalBytes = 0;
  const walkR2 = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkR2(full);
      else {
        jsonFilesCount++;
        jsonTotalBytes += fs.statSync(full).size;
      }
    }
  };
  walkR2(R2_DIR);

  const totalObjects = jsonFilesCount + rawItems.length;
  const totalBytes = jsonTotalBytes + rawTotalBytes;
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);

  console.log('\n=== EXPORT SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        elapsedSec: Number(elapsedSec),
        sources: catalogSources.length,
        totalDocs: totalDocsCount,
        renderedNonPdfDocs: renderedDocsCount,
        pdfDocs: pdfDocsCount,
        renderErrors: renderErrorCount,
        packs: totalPacksCount,
        problems: problems.length,
        searchChunks: totalChunks,
        searchChunkBlocks: numBlocks,
        searchIdxShards: idxShardCount,
        maxIdxShard: { file: maxShardName, kb: Math.round((maxShardBytes / 1024) * 10) / 10 },
        r2JsonObjects: jsonFilesCount,
        r2JsonMB: Math.round((jsonTotalBytes / 1024 / 1024) * 100) / 100,
        r2RawObjects: rawItems.length,
        r2RawGB: Math.round((rawTotalBytes / 1024 ** 3) * 1000) / 1000,
        unresolvedRaw,
        totalR2Objects: totalObjects,
        totalR2GB: Math.round((totalBytes / 1024 ** 3) * 1000) / 1000,
      },
      null,
      2,
    ),
  );

  if (renderErrorCount > 0) {
    process.exitCode = 1;
  }
} finally {
  await close();
}
