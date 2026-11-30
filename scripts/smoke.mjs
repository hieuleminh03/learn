#!/usr/bin/env node
// Smoke test over HTTP.
// - Every non-link source: its overview page returns 200, and its first 3 docs return 200 as reader pages
//   and render non-empty (PDFs: /raw answers a Range request with %PDF-).
// - Every reader format (md, mdx, qmd, ipynb, html, asciidoc, rst, code, pdf) renders on known samples.
// - The JSON APIs answer: search, toc, docs/doc, practice, progress, notes, bookmarks, activity.
// Content checks use the JSON APIs, so page markup can change freely; pages are only checked for status.
// Uses a running server at SMOKE_BASE (default http://127.0.0.1:4322), or starts dist/server/entry.mjs there.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.SMOKE_PORT ?? '4322';
const BASE = (process.env.SMOKE_BASE ?? `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const DOCS_PER_SOURCE = 3;
const CONCURRENCY = 4;
const PAGE_LIMIT = 200 * 1024;

/** One known doc per format, beyond what the per-source sampling reaches. */
const SAMPLES = [
  ['md', 'rust-book', 'src/ch03-02-data-types.md'],
  ['md', 'karan-system-design', 'README.md#url-shortener'],
  ['md', 'bytebytego-system-design-101', 'data/guides/consistent-hashing.md'],
  ['md', 'algorithmica', 'content/english/hpc/algorithms/gcd.md'],
  ['mdx', 'hf-llm-course', 'chapters/en/chapter2/2.mdx'],
  ['qmd', 'mlsysbook', 'books/vol1/01_introduction/01_introduction.qmd'],
  ['ipynb', 'system-design-primer', 'solutions/object_oriented_design/lru_cache/lru_cache.ipynb'],
  ['html', 'google-sre-book', 'sre-book/introduction/index.html'],
  ['html', 'underactuated', 'book/pend.html'],
  ['html', 'nielsen-nndl', 'chap1.html'],
  ['html', 'rust-atomics-and-locks', 'atomics/basics.html'],
  ['html', 'distill', '2017/momentum/index.html'],
  ['asciidoc', 'pro-git', 'ch01-getting-started.asc'],
  ['rst', 'spinningup', 'docs/spinningup/rl_intro.rst'],
  ['rst', 'computer-networks-systems-approach', 'foundation/problem.rst'],
  ['code', 'system-design-primer', 'solutions/system_design/pastebin/pastebin.py'],
  ['text', 'mit-6-5840', '6.824/notes/l-paxos.txt'],
  ['pdf', 'jeffe-algorithms', 'Algorithms-JeffE.pdf'],
  ['pdf', 'crypto-101', 'Crypto101.pdf'],
];

const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const readUrl = (source, p) => `${BASE}/read/${encodeURIComponent(source)}/${enc(p)}`;

async function get(url, headers = {}) {
  const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(180_000) });
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
}
async function getJson(url) {
  const r = await get(url);
  let data = null;
  try {
    data = JSON.parse(r.body.toString('utf8'));
  } catch {}
  return { status: r.status, data };
}

async function up() {
  try {
    return (await fetch(`${BASE}/api/progress?recent=1`, { signal: AbortSignal.timeout(120_000) })).ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await up()) return null;
  const entry = path.join(ROOT, 'dist', 'server', 'entry.mjs');
  if (!fs.existsSync(entry)) throw new Error(`no server at ${BASE} and no build; run "npm run build" first`);
  const child = spawn(process.execPath, [entry], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT } });
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await up()) return child;
  }
  child.kill();
  throw new Error(`server did not start at ${BASE}`);
}

/** Checks one doc: reader page status, then rendered content via /api/doc. */
async function checkDoc(source, docPath) {
  const page = await get(readUrl(source, docPath));
  const { status, data } = await getJson(`${BASE}/api/doc?source=${encodeURIComponent(source)}&path=${encodeURIComponent(docPath)}`);
  const format = data?.meta?.format ?? 'unknown';
  if (page.status !== 200) return { format, result: 'fail', detail: `reader HTTP ${page.status}`, bytes: page.body.length };
  if (status !== 200 || !data) return { format, result: 'fail', detail: `api/doc HTTP ${status}` };
  const render = data.meta.render;
  if (render === 'unsupported') return { format, result: 'unsupported' };
  if (render === 'error') return { format, result: 'fail', detail: `render error: ${data.html.replace(/<[^>]*>/g, '').slice(0, 120)}` };
  if (render === 'pdf') {
    const pdf = await get(`${BASE}/raw/${encodeURIComponent(source)}/${enc(docPath)}`, { Range: 'bytes=0-4' });
    if (pdf.status !== 206 || pdf.body.toString('latin1') !== '%PDF-') return { format, result: 'fail', detail: `raw PDF range: HTTP ${pdf.status}` };
    return { format, result: 'ok', bytes: page.body.length };
  }
  const text = data.html.replace(/<[^>]*>/g, '').trim();
  return text || /<(img|pre)\b/.test(data.html) ? { format, result: 'ok', bytes: page.body.length } : { format, result: 'fail', detail: 'empty body' };
}

async function checkSource(s, out) {
  const r = await get(`${BASE}/s/${encodeURIComponent(s.id)}`);
  if (r.status !== 200) {
    out.push({ source: s.id, format: 'overview', result: 'fail', detail: `overview HTTP ${r.status}` });
    return;
  }
  const { data } = await getJson(`${BASE}/api/docs?source=${encodeURIComponent(s.id)}&limit=${DOCS_PER_SOURCE}`);
  const docs = data?.docs ?? [];
  if (!docs.length) {
    out.push({ source: s.id, format: 'none', result: 'nodocs', detail: 'no docs' });
    return;
  }
  for (const d of docs) {
    try {
      out.push({ source: s.id, path: d.path, ...(await checkDoc(s.id, d.path)) });
    } catch (e) {
      out.push({ source: s.id, path: d.path, format: 'unknown', result: 'fail', detail: e.message });
    }
  }
}

/** API checks: [name, ok?, detail]. */
async function checkApis() {
  const out = [];
  const check = (name, ok, detail = '') => out.push({ name, ok: !!ok, detail });
  for (const q of ['consistent hashing', 'raft leader election', 'KV cache', 'eigenvalue', 'backpropagation']) {
    const t = Date.now();
    const { status, data } = await getJson(`${BASE}/api/search?q=${encodeURIComponent(q)}&limit=3`);
    const ms = Date.now() - t;
    const top = (data?.hits ?? []).map((h) => `${h.sourceId}/${h.path}${h.page ? ` p.${h.page}` : ''}`).join(' | ');
    check(`search "${q}"`, status === 200 && data.total > 0 && data.hits[0]?.href, `${data?.total ?? 0} hits, ${ms} ms: ${top}`);
  }
  for (const kind of ['docs', 'pdfs', 'papers', 'problems', 'notes']) {
    const { status } = await getJson(`${BASE}/api/search?q=attention&kind=${kind}&limit=1`);
    check(`search kind=${kind}`, status === 200);
  }
  check('search rejects a bad kind', (await getJson(`${BASE}/api/search?q=x&kind=nope`)).status === 400);
  check('search escapes FTS syntax', (await getJson(`${BASE}/api/search?q=${encodeURIComponent('NEAR( "a* OR -b:c ^d')}`)).status === 200);

  const top = await getJson(`${BASE}/api/toc?source=developer-roadmap`);
  check('toc top level (developer-roadmap)', top.status === 200 && top.data.children.length > 1 && top.data.children.every((c) => c.collapsed && c.count > 0));
  const key = top.data?.children?.[0]?.key;
  const kids = key ? await getJson(`${BASE}/api/toc?source=developer-roadmap&node=${encodeURIComponent(key)}`) : { status: 0 };
  check('toc node expansion', kids.status === 200 && kids.data.children.length > 0, key);
  const first = kids.data?.children?.[0]?.path;
  if (first) {
    const slice = await get(`${BASE}/api/toc?source=developer-roadmap&path=${encodeURIComponent(first)}`);
    check('toc slice for a developer-roadmap doc under 200 KB', slice.status === 200 && slice.body.length < PAGE_LIMIT, `${(slice.body.length / 1024).toFixed(1)} KB`);
    const page = await get(readUrl('developer-roadmap', first));
    // The reader page is UI-owned: it must render getTocSlice, not getToc, to stay under the limit.
    out.push({ name: 'developer-roadmap reader page under 200 KB', ok: page.body.length < PAGE_LIMIT, detail: `${(page.body.length / 1024).toFixed(1)} KB`, warn: true });
  }
  check('toc unknown source', (await getJson(`${BASE}/api/toc?source=nope`)).status === 404);

  const probs = await getJson(`${BASE}/api/search?q=design&kind=problems&limit=1`);
  const pid = probs.data?.hits?.[0]?.path;
  check('practice GET ?id', pid && (await getJson(`${BASE}/api/practice?id=${encodeURIComponent(pid)}`)).status === 200, pid);
  check('practice GET ?due=1', Array.isArray((await getJson(`${BASE}/api/practice?due=1`)).data));
  const bad = await fetch(`${BASE}/api/practice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: pid, grade: 'perfect' }) });
  check('practice rejects a bad grade', bad.status === 400);
  check('progress GET recent', Array.isArray((await getJson(`${BASE}/api/progress?recent=3`)).data));
  check('notes GET', Array.isArray((await getJson(`${BASE}/api/notes?limit=1`)).data));
  check('bookmarks GET', Array.isArray((await getJson(`${BASE}/api/bookmarks`)).data));
  check('activity GET', Array.isArray((await getJson(`${BASE}/api/activity?days=7`)).data));
  check('raw refuses traversal', (await get(`${BASE}/raw/system-design-primer/..%2F..%2Fmanifest.json`)).status === 403);

  // pdf.js support files.
  const pdfjsVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'pdfjs-dist', 'package.json'), 'utf8')).version;
  const font = await get(`${BASE}/pdfjs/${pdfjsVersion}/standard_fonts/FoxitSerif.pfb`);
  check('pdfjs standard font', font.status === 200 && font.body.length > 1000);
  check('pdfjs cmap', (await get(`${BASE}/pdfjs/${pdfjsVersion}/cmaps/78-H.bcmap`)).status === 200);
  check('pdfjs refuses other files', (await get(`${BASE}/pdfjs/${pdfjsVersion}/standard_fonts/..%2F..%2Fpackage.json`)).status === 404);

  // Mirrored remote images (npm run mirror-images): karan's diagrams come from /raw/assets/.
  if (fs.existsSync(path.join(ROOT, 'sources', 'assets', 'map.json'))) {
    const doc = await getJson(`${BASE}/api/doc?source=karan-system-design&path=${encodeURIComponent('README.md#url-shortener')}`);
    const srcs = [...(doc.data?.html ?? '').matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
    const local = srcs.filter((s) => s.startsWith('/raw/assets/'));
    const img = local[0] ? await get(BASE + local[0]) : { status: 0 };
    check('mirrored images used (karan URL shortener)', local.length === srcs.length && img.status === 200, `${local.length}/${srcs.length} local`);
    check('raw/assets refuses traversal', (await get(`${BASE}/raw/assets/..%2Fmanifest.json`)).status === 403);
  }
  // Content-quality regressions across adapted books & web sources.
  const qCheck = async (name, src, docPath, fn) => {
    const r = await getJson(`${BASE}/api/doc?source=${encodeURIComponent(src)}&path=${encodeURIComponent(docPath)}`);
    check(name, r.status === 200 && !!r.data && fn(r.data), `status=${r.status} words=${r.data?.words}`);
  };
  await qCheck('d2l-en/index.md renders clickable chapter TOC', 'd2l-en', 'index.md', (d) =>
    d.html.includes('/read/d2l-en/chapter_') && !d.html.includes(':maxdepth:') && !d.html.includes('.. raw::'),
  );
  await qCheck('d2l-en linear-regression-scratch strips markers/tabs', 'd2l-en', 'chapter_linear-regression/linear-regression-scratch.md', (d) =>
    !/\[\*\*|\(\*\*|#@save|tab\.selected\(/.test(d.html),
  );
  await qCheck('eloquent-javascript converts quotes/figures/index', 'eloquent-javascript', '01_values.md', (d) =>
    d.html.includes('<img ') && !/\{\{(?:quote|figure|index)|\(\(/.test(d.html),
  );
  await qCheck('scaling-book converts Liquid figures and details', 'scaling-book', 'index.md', (d) =>
    d.html.includes('<img ') && !/figure\.liquid|\{%\s*details/.test(d.html),
  );
  await qCheck('crafting-interpreters uses site HTML with code & images', 'crafting-interpreters', 'site/scanning.html', (d) =>
    d.html.includes('<pre') && d.html.includes('<img '),
  );
  await qCheck('sicp preserves MathML and SVG figures', 'sicp', 'html/1_002e2.xhtml', (d) =>
    d.html.includes('<math') && d.html.includes('<img '),
  );
  await qCheck('aosa-500lines expands aosafigure', 'aosa-500lines', 'crawler/crawler.markdown', (d) =>
    d.html.includes('<img ') && !d.html.includes('\\aosafigure'),
  );
  await qCheck('distsysbook resolves images & chapter number', 'distsysbook', 'input/1_intro.md', (d) =>
    d.html.includes('/raw/distsysbook/output/images/') && !d.html.includes('%chapter_number%'),
  );
  await qCheck('mlsysbook merges intro & resolves notation macros', 'mlsysbook', 'books/vol1/01_introduction/01_introduction.qmd', (d) =>
    d.words > 200 && !d.html.includes('\\chapterminitoc') && !d.html.includes('katex-error'),
  );
  await qCheck('distill recovers KaTeX & clean title', 'distill', '2021/understanding-gnns/index.html', (d) =>
    d.html.includes('class="katex"') && !String(d.title ?? '').includes('Ameya Daigavane'),
  );
  await qCheck('oceanbase-doc strips meta table & converts notice callouts', 'oceanbase-doc', 'en-US/100.learn-more-about-oceanbase/300.system-architecture.md', (d) =>
    d.html.includes('callout') && d.html.includes('/read/oceanbase-doc/') && !/dir-name|tenant-type|<main\b/i.test(d.html),
  );
  await qCheck('oceanbase-doc mirrors architecture diagrams locally', 'oceanbase-doc', 'en-US/700.reference/100.oceanbase-database-concepts/100.architecture-of-oceanbase.md', (d) =>
    d.html.includes('/raw/assets/') && !/dir-name|tenant-type/i.test(d.html),
  );
  await qCheck('oceanbase-seekdb-doc unwraps DocsCards & TabItem code blocks', 'oceanbase-seekdb-doc', 'en-US/10.doc-overview.md', (d) =>
    d.html.includes('/read/oceanbase-seekdb-doc/') && d.html.includes('<pre') && !/\bimport\s+DocsCard|<TabItem\b/i.test(d.html),
  );
  return out;
}

/**
 * XSS regression: crafted markdown through the real renderer (via the lib loader), then parsed the way a
 * browser would. Nothing executable may survive: no on* attributes, no script-capable elements, no
 * javascript:/vbscript:/data:text URLs.
 */
const XSS_CASES = [
  ['title becomes figcaption', '![](x.png "<img src=x onerror=fetch(\'/api/notes?id=1\',{method:\'DELETE\'})>")'],
  ['alt + title around a code block', 'Text ![\\<pre data-lang="](a.png \'"><img src=z onerror=alert(2)>\') more\n\n```js\nlet a = 1;\n```'],
  ['raw HTML handler', '<img src=x onerror=alert(1)> <svg onload=alert(1)></svg> <script>alert(1)</script>'],
  ['javascript: links', '[a](javascript:alert(1)) <a href="javascript:alert(1)">b</a> <a href=" JaVaScRiPt:alert(1)">c</a>'],
  ['heading text', '## "><img src=x onerror=alert(1)>\n\n### <a href="#" onclick="alert(1)">x</a>'],
  ['table cell', '| a |\n|---|\n| <img src=x onerror=alert(1)> |'],
  ['MDX-style component', '<Tip warning="x" onmouseover="alert(1)">hi</Tip>'],
  ['data: URLs', '![x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==) <a href="data:text/html,<script>alert(1)</script>">d</a>'],
];

async function checkXss() {
  const { libLoader } = await import('./lib/load.mjs');
  const { load, close } = await libLoader();
  const out = [];
  try {
    const { renderFragment } = await load('/src/lib/render/index.ts');
    const { default: rehypeParse } = await import('rehype-parse');
    const { unified } = await import('unified');
    for (const [name, md] of XSS_CASES) {
      const body = await renderFragment('system-design-primer', 'README.md', md);
      const tree = unified().use(rehypeParse, { fragment: true }).parse(body?.html ?? '');
      const bad = [];
      const walk = (n) => {
        if (n.type === 'element') {
          if (['script', 'iframe', 'object', 'embed', 'frame', 'base', 'meta', 'form'].includes(n.tagName)) bad.push(`<${n.tagName}>`);
          for (const [k, v] of Object.entries(n.properties ?? {})) {
            if (/^on/i.test(k)) bad.push(`${n.tagName}[${k}]`);
            if (/^(href|src|action|formAction|xLinkHref)$/.test(k) && /^\s*(javascript|vbscript|data:text)/i.test(String(v))) bad.push(`${n.tagName}[${k}=${String(v).slice(0, 30)}]`);
          }
        }
        (n.children ?? []).forEach(walk);
      };
      walk(tree);
      out.push({ name: `no executable markup: ${name}`, ok: !!body && bad.length === 0, detail: bad.join(' ') });
    }
  } finally {
    await close();
  }
  return out;
}

function group(rows, key) {
  const m = new Map();
  for (const r of rows) m.set(r[key], [...(m.get(r[key]) ?? []), r]);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'sources', 'manifest.json'), 'utf8'));
const sources = manifest.sources.filter((s) => s.kind !== 'link');
const child = await ensureServer();
const t0 = Date.now();
const results = [];
let apis = [];
try {
  const queue = [...sources];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) await checkSource(s, results);
    }),
  );
  for (const [expect, source, p] of SAMPLES) {
    const r = await checkDoc(source, p).catch((e) => ({ format: 'unknown', result: 'fail', detail: e.message }));
    results.push({ source, path: p, sample: expect, ...r, ...(r.result === 'ok' && r.format !== expect ? { result: 'fail', detail: `expected ${expect}, got ${r.format}` } : {}) });
  }
  apis = [...(await checkApis()), ...(await checkXss())];
} finally {
  child?.kill();
}

const docs = results.filter((r) => r.path);
console.log(`smoke: ${sources.length} sources, ${docs.length} docs checked in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log('\nby format:');
const formats = new Set(['md', 'mdx', 'qmd', 'ipynb', 'html', 'asciidoc', 'rst', 'code', 'pdf']);
for (const [fmt, rows] of group(docs, 'format')) formats.add(fmt);
for (const fmt of [...formats].sort()) {
  const rows = docs.filter((r) => r.format === fmt);
  const n = (k) => rows.filter((r) => r.result === k).length;
  console.log(`  ${fmt.padEnd(10)} ok ${String(n('ok')).padStart(4)}   unsupported ${String(n('unsupported')).padStart(4)}   fail ${String(n('fail')).padStart(4)}`);
  if (!n('ok') && ['md', 'mdx', 'qmd', 'ipynb', 'html', 'asciidoc', 'rst', 'code', 'pdf'].includes(fmt)) results.push({ source: '-', format: fmt, result: 'fail', detail: 'no doc of this format rendered' });
}
const unsupported = docs.filter((r) => r.result === 'unsupported');
if (unsupported.length) {
  console.log('\nunsupported (not rendered yet):');
  for (const [fmt, rows] of group(unsupported, 'format')) console.log(`  ${fmt}: ${[...new Set(rows.map((r) => r.source))].join(', ')}`);
}
const nodocs = results.filter((r) => r.result === 'nodocs');
if (nodocs.length) console.log(`\nno docs: ${nodocs.map((r) => r.source).join(', ')}`);
console.log('\nAPIs:');
for (const a of apis) console.log(`  ${a.ok ? 'ok  ' : a.warn ? 'WARN' : 'FAIL'} ${a.name}${a.detail ? ` (${a.detail})` : ''}`);
const failures = results.filter((r) => r.result === 'fail');
const apiFailures = apis.filter((a) => !a.ok && !a.warn);
if (failures.length) {
  console.log('\nFAILURES by format:');
  for (const [fmt, rows] of group(failures, 'format')) {
    console.log(`  ${fmt}:`);
    for (const r of rows) console.log(`    ${r.source} ${r.path ?? ''} - ${r.detail}`);
  }
  console.log('\nFAILURES by source:');
  for (const [src, rows] of group(failures, 'source')) console.log(`  ${src}: ${rows.length} (${[...new Set(rows.map((r) => r.format))].join(', ')})`);
}
if (failures.length || apiFailures.length) process.exitCode = 1;
else console.log('\nno failures');
