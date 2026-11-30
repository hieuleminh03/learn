#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import tls from 'node:tls';
import { assertInside, fileTarget, indexFilePath, webPath, xmlUnescape } from './lib/fetch-paths.mjs';

// some hosts send incomplete chains that only the OS store (with its cached intermediates) completes
tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sources');
const M = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
const D = M.defaults;
const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(k); return i < 0 ? null : argv[i + 1]?.split(',').map(s => s.trim()); };
const ONLY = opt('--only'), KIND = opt('--kind');
const UPDATE = argv.includes('--update'), DRY = argv.includes('--dry-run'), REPORT = argv.includes('--report');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const arr = v => (Array.isArray(v) ? v : [v]);
const abs = rel => path.join(SRC, rel);
const exists = rel => fs.existsSync(abs(rel));
const log = msg => {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  if (!REPORT) fs.appendFileSync(path.join(SRC, 'fetch.log'), line + '\n');
};
const lockPath = id => path.join(SRC, 'lock', `${id}.json`);
const readLock = id => { try { return JSON.parse(fs.readFileSync(lockPath(id), 'utf8')); } catch { return null; } };
const writeLock = l => { fs.mkdirSync(path.join(SRC, 'lock'), { recursive: true }); fs.writeFileSync(lockPath(l.id), JSON.stringify(l, null, 2) + '\n'); };

const sem = n => { let a = 0; const q = []; return async fn => { if (a < n) a++; else await new Promise(r => q.push(r)); try { return await fn(); } finally { const w = q.shift(); w ? w() : a--; } }; };
const netSlot = sem(D.concurrency), gitSlot = sem(D.git_concurrency);

const hosts = new Map(), crawlDelay = new Map();
const hostState = h => { if (!hosts.has(h)) hosts.set(h, { p: Promise.resolve(), last: 0, until: 0 }); return hosts.get(h); };
const delayFor = h => Math.max(D.host_delay_ms, crawlDelay.get(h) || 0,
  ...Object.entries(D.host_delay_overrides || {}).filter(([k]) => h === k || h.endsWith('.' + k)).map(([, v]) => v));
function onHost(host, fn) {
  const h = hostState(host);
  const run = h.p.then(async () => {
    const wait = Math.max(h.last + delayFor(host), h.until) - Date.now();
    if (wait > 0) await sleep(wait);
    try { return await netSlot(fn); } finally { h.last = Date.now(); }
  });
  h.p = run.catch(() => {});
  return run;
}

async function fetchOnce(url, dest) {
  const ac = new AbortController();
  let timer;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(new Error(`timeout ${D.timeout_ms}ms`)), D.timeout_ms); };
  arm();
  try {
    const res = await fetch(url, { headers: { 'user-agent': D.user_agent }, redirect: 'follow', signal: ac.signal });
    const r = { status: res.status, final_url: res.url, content_type: res.headers.get('content-type') || '', retryAfter: res.headers.get('retry-after') };
    if (!res.ok) { await res.body?.cancel(); return r; }
    const hash = crypto.createHash('sha256'), chunks = [];
    let bytes = 0, head = Buffer.alloc(0), ws;
    if (dest) { assertInside(SRC, dest); fs.mkdirSync(path.dirname(dest), { recursive: true }); assertInside(SRC, dest); ws = fs.createWriteStream(dest + '.part'); }
    try {
      for await (const c of res.body) {
        arm();
        hash.update(c); bytes += c.length;
        if (head.length < 64) head = Buffer.concat([head, c]).subarray(0, 64);
        if (ws) { if (!ws.write(c)) await once(ws, 'drain'); } else chunks.push(c);
      }
      if (ws) await new Promise((ok, ko) => ws.end(e => (e ? ko(e) : ok())));
    } catch (e) {
      if (ws) { ws.destroy(); fs.rmSync(dest + '.part', { force: true }); }
      throw e;
    }
    return { ...r, bytes, sha256: hash.digest('hex'), head, body: ws ? null : Buffer.concat(chunks) };
  } finally { clearTimeout(timer); }
}

async function get(url, dest) {
  const host = new URL(url).host;
  let err;
  for (let i = 0; i <= D.retries; i++) {
    let wait = 2000 * 2 ** i;
    try {
      const r = await onHost(host, () => fetchOnce(url, dest));
      if (r.status === 429 || r.status >= 500) {
        err = new Error(`HTTP ${r.status}`);
        const ra = r.retryAfter && (/^\d+$/.test(r.retryAfter) ? +r.retryAfter * 1000 : Date.parse(r.retryAfter) - Date.now());
        if (ra > 0) wait = Math.min(ra, 1800000);
      } else if (r.status >= 400) throw Object.assign(new Error(`HTTP ${r.status}`), { fatal: true });
      else return r;
    } catch (e) { if (e.fatal) throw e; err = new Error(e.cause?.code || e.cause?.message || e.message); }
    if (i < D.retries) { log(`retry ${url} in ${wait}ms (${err.message})`); hostState(host).until = Date.now() + wait; }
  }
  throw err;
}

const robotsCache = new Map();
const toRe = p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
function parseRobots(txt) {
  const groups = []; let cur = null, inUA = false;
  for (let line of txt.split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').trim().match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') { if (!inUA) groups.push(cur = { ua: [], rules: [], delay: 0 }); cur.ua.push(v.toLowerCase()); inUA = true; continue; }
    inUA = false;
    if (!cur) continue;
    if ((k === 'allow' || k === 'disallow') && v) cur.rules.push({ allow: k === 'allow', re: toRe(v), len: v.length });
    else if (k === 'crawl-delay' && +v > 0) cur.delay = Math.max(cur.delay, +v * 1000);
  }
  const g = groups.filter(g => g.ua.includes('*'));
  return { rules: g.flatMap(g => g.rules), delay: Math.max(0, ...g.map(g => g.delay)) };
}
function robots(url) {
  const u = new URL(url);
  if (!robotsCache.has(u.origin)) robotsCache.set(u.origin, (async () => {
    let r = { rules: [], delay: 0 };
    try { r = parseRobots((await get(u.origin + '/robots.txt')).body.toString('utf8')); }
    catch (e) { log(`robots ${u.origin}: ${e.message} (treated as allow-all)`); }
    if (r.delay > (crawlDelay.get(u.host) || 0)) { crawlDelay.set(u.host, r.delay); if (r.delay > D.host_delay_ms) log(`robots ${u.host}: Crawl-delay ${r.delay}ms`); }
    return r;
  })());
  return robotsCache.get(u.origin);
}
async function allowed(url) {
  const u = new URL(url), p = u.pathname + u.search;
  let best = null;
  for (const r of (await robots(url)).rules)
    if (r.re.test(p) && (!best || r.len > best.len || (r.len === best.len && r.allow))) best = r;
  return !best || best.allow;
}

const isPdf = rel => /\.pdf$/i.test(rel);
const looksHtml = head => /^\s*<(!doctype html|html|head|body)/i.test(head.toString('latin1'));
async function download(url, rel, check) {
  const dest = abs(rel);
  const r = await get(url, dest);
  const bad = check?.(r);
  if (!bad && isPdf(rel) && r.head.subarray(0, 5).toString('latin1') !== '%PDF-') { fs.rmSync(dest + '.part', { force: true }); throw new Error(`not a PDF (${r.content_type}, starts ${JSON.stringify(r.head.subarray(0, 16).toString('latin1'))})`); }
  if (bad) { fs.rmSync(dest + '.part', { force: true }); throw new Error(bad); }
  assertInside(SRC, dest);
  fs.renameSync(dest + '.part', dest);
  return { url, final_url: r.final_url, path: rel.split(path.sep).join('/'), bytes: r.bytes, sha256: r.sha256, content_type: r.content_type };
}
const notHtml = r => (/text\/html/i.test(r.content_type) ? `served text/html (${r.final_url})` : null);
const notHtmlBody = r => (/text\/html/i.test(r.content_type) || looksHtml(r.head) ? `body looks like HTML (${r.content_type})` : null);

function sha256File(file) {
  return new Promise((ok, ko) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', c => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', ko); });
}

async function doManual(s, L) {
  const rel = fileTarget(s), f = abs(rel);
  L.manual = true;
  L.target = rel.split(path.sep).join('/');
  if (!fs.existsSync(f)) { L.status = 'manual'; L.error = 'waiting for manual download'; return; }
  const fd = fs.openSync(f, 'r'), b = Buffer.alloc(5); fs.readSync(fd, b, 0, 5, 0); fs.closeSync(fd);
  if (isPdf(rel) && b.toString('latin1') !== '%PDF-') { L.status = 'manual'; L.error = 'manual file present but not a PDF'; return; }
  L.items = [{ url: arr(s.url)[0], final_url: null, path: L.target, bytes: fs.statSync(f).size, sha256: await sha256File(f), content_type: null }];
  L.status = 'ok';
}

async function doFile(s, L) {
  const rel = fileTarget(s), errs = [];
  for (const u of arr(s.url)) {
    L.urls.push(u);
    try {
      if (!(await allowed(u))) throw new Error('disallowed by robots.txt');
      L.items = [await download(u, rel, notHtml)]; L.status = 'ok'; return;
    }
    catch (e) { errs.push(`${u}: ${e.message}`); log(`  ${s.id} ${u} failed: ${e.message}`); }
  }
  L.status = 'failed'; L.error = errs.join('; ');
}

async function doItems(s, L, prev, urls) {
  const re = new RegExp(s.pattern);
  let list = [...new Set(urls.map(u => { const x = new URL(u); x.hash = ''; return x.href; }))].filter(u => re.test(u));
  if (s.max_items) list = list.slice(0, s.max_items);
  if (!list.length) { L.status = 'failed'; L.error = `pattern ${s.pattern} matched nothing`; return; }
  const kept = new Map((prev?.items || []).filter(i => exists(i.path)).map(i => [i.url, i]));
  L.failed_items = []; L.robots_disallowed = [];
  log(`  ${s.id}: ${list.length} items`);
  for (const u of list) {
    if (!UPDATE && kept.has(u)) { L.items.push(kept.get(u)); continue; }
    if (!(await allowed(u))) { L.robots_disallowed.push(u); log(`  ${s.id} robots disallows ${u}`); continue; }
    const pdf = /\.pdf$/i.test(new URL(u).pathname);
    const rel = s.kind === 'index' && pdf ? indexFilePath(s.id, u) : webPath(s.id, u);
    try { L.items.push(await download(u, rel, s.kind === 'md-sitemap' ? notHtmlBody : pdf ? notHtml : null)); }
    catch (e) { L.failed_items.push({ url: u, error: e.message }); log(`  ${s.id} ${u} failed: ${e.message}`); }
  }
  L.item_count = list.length;
  const ok = L.items.length - (s.kind === 'index' ? 1 : 0);
  L.status = L.failed_items.length ? (ok ? 'partial' : 'failed') : 'ok';
  if (L.failed_items.length) L.error = `${L.failed_items.length}/${list.length} items failed`;
}

async function doIndex(s, L, prev) {
  L.urls.push(s.url);
  if (!(await allowed(s.url))) { L.status = 'failed'; L.error = 'index page disallowed by robots.txt'; return; }
  const page = await download(s.url, path.join('web', s.id, '_index.html'));
  L.items.push(page);
  const html = fs.readFileSync(abs(page.path), 'utf8'), hrefs = [];
  for (const m of html.matchAll(/href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi)) {
    try { hrefs.push(new URL((m[1] ?? m[2] ?? m[3]).replace(/&amp;/g, '&'), page.final_url).href); } catch {}
  }
  await doItems(s, L, prev, hrefs);
}

async function doSitemap(s, L, prev) {
  L.urls.push(s.url);
  if (!(await allowed(s.url))) { L.status = 'failed'; L.error = 'sitemap disallowed by robots.txt'; return; }
  const r = await get(s.url);
  const body = r.body.toString('utf8');
  if (/text\/html/i.test(r.content_type) || looksHtml(r.head)) { L.status = 'failed'; L.error = 'sitemap is HTML'; return; }
  // Sitemap URLs are XML text: unescape `&amp;` and friends before use.
  await doItems(s, L, prev, [...body.matchAll(/https?:\/\/[^\s<>"'()[\]]+/g)].map(m => xmlUnescape(m[0])));
}

function git(args, cwd) {
  return new Promise((ok, ko) => {
    // core.symlinks=false: repo symlinks are checked out as plain files (clone, and fetch/reset on --update).
    const p = spawn('git', ['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', ...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    let out = '', err = '';
    p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (err += d));
    p.on('error', ko);
    p.on('close', c => (c ? ko(new Error(`git ${args[0]} exited ${c}: ${err.trim().split('\n').pop()}`)) : ok(out.trim())));
  });
}
function dirBytes(d) {
  let n = 0;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    n += e.isDirectory() ? dirBytes(p) : e.isFile() ? fs.statSync(p).size : 0;
  }
  return n;
}
async function doGit(s, L) {
  const rel = path.join('git', s.id), dir = abs(rel);
  const sparse = Array.isArray(s.sparse) && s.sparse.length ? s.sparse : null;
  const br = s.branch ? ['-b', s.branch] : [];
  await gitSlot(async () => {
    if (UPDATE && fs.existsSync(path.join(dir, '.git'))) {
      L.urls.push(arr(s.url)[0]);
      if (sparse) {
        await git(['sparse-checkout', 'init', '--cone'], dir);
        await git(['sparse-checkout', 'set', ...sparse], dir);
      }
      await git(['fetch', '--depth', '1', 'origin', ...(s.branch ? [s.branch] : [])], dir);
      await git(sparse ? ['-c', 'core.protectNTFS=false', 'reset', '--hard', 'FETCH_HEAD'] : ['reset', '--hard', 'FETCH_HEAD'], dir);
    } else {
      let done = false, err;
      for (const u of arr(s.url)) {
        L.urls.push(u);
        for (let i = 0; i <= D.retries && !done; i++) {
          if (i) await sleep(2000 * 2 ** i);
          fs.rmSync(dir, { recursive: true, force: true });
          try {
            if (sparse) {
              await git(['clone', '--depth', '1', ...br, '--filter=blob:none', '--no-checkout', u, dir]);
              await git(['sparse-checkout', 'init', '--cone'], dir);
              await git(['sparse-checkout', 'set', ...sparse], dir);
              await git(['-c', 'core.protectNTFS=false', 'checkout'], dir);
            } else {
              await git(['clone', '--depth', '1', ...br, u, dir]);
            }
            done = true; L.final_url = u;
          } catch (e) { err = e; log(`  ${s.id} clone ${u} attempt ${i + 1} failed: ${e.message}`); }
        }
        if (done) break;
      }
      if (!done) throw err;
    }
  });
  const [commit, commit_date] = (await git(['log', '-1', '--format=%H%n%cI'], dir)).split('\n');
  L.git = { commit, commit_date, branch: await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir) };
  const lic = fs.readdirSync(dir).find(f => /^(LICEN[SC]E|COPYING)/i.test(f) && fs.statSync(path.join(dir, f)).isFile());
  L.license_detected = lic ? { file: lic, text: fs.readFileSync(path.join(dir, lic), 'utf8').slice(0, 200) } : null;
  L.items = [{ url: L.urls.at(-1), final_url: null, path: rel.split(path.sep).join('/'), bytes: dirBytes(dir), sha256: null, content_type: null }];
  L.status = 'ok';
}

const isDone = (s, l) => l?.status === 'ok' && (s.kind === 'git' ? exists(path.join('git', s.id, '.git')) : l.items?.length && l.items.every(i => exists(i.path)));

async function run(s) {
  const prev = readLock(s.id);
  if (!UPDATE && isDone(s, prev)) return prev;
  const L = { id: s.id, kind: s.kind, title: s.title, domain: s.domain, license: s.license ?? null, status: 'failed', retrieved_at: new Date().toISOString(), urls: [], items: [], error: null };
  if (s.manual) {
    await doManual(s, L);
    if (prev?.status === L.status && prev?.error === L.error && L.status !== 'ok') return prev;
    log(`${s.id}: manual -> ${L.status}`);
    writeLock(L);
    return L;
  }
  log(`${s.id}: start ${s.kind}`);
  try {
    if (s.kind === 'git') await doGit(s, L);
    else if (s.kind === 'file') await doFile(s, L);
    else if (s.kind === 'index') await doIndex(s, L, prev);
    else if (s.kind === 'md-sitemap') await doSitemap(s, L, prev);
  } catch (e) { L.status = 'failed'; L.error = e.message; }
  L.retrieved_at = new Date().toISOString();
  writeLock(L);
  log(`${s.id}: ${L.status}${L.error ? ' - ' + L.error : ''}`);
  return L;
}

const mb = n => `${(n / 1048576).toFixed(1)} MB`;
const lockBytes = l => (l?.items || []).reduce((a, i) => a + (i.bytes || 0), 0);
function report(sources) {
  const rows = sources.map(s => ({ s, l: s.kind === 'link' ? null : readLock(s.id) }));
  const st = r => (r.s.kind === 'link' ? 'link' : r.l?.status || 'pending');
  const kinds = [...new Set(rows.map(r => r.s.kind))];
  console.log('== counts by kind/status');
  for (const k of kinds) {
    const c = {};
    for (const r of rows.filter(r => r.s.kind === k)) c[st(r)] = (c[st(r)] || 0) + 1;
    console.log(`${k.padEnd(11)} ${Object.entries(c).map(([a, b]) => `${a}=${b}`).join(' ')}`);
  }
  console.log('== size by kind');
  let tot = 0;
  for (const k of kinds) { const b = rows.filter(r => r.s.kind === k).reduce((a, r) => a + lockBytes(r.l), 0); tot += b; if (b) console.log(`${k.padEnd(11)} ${mb(b)}`); }
  console.log(`${'total'.padEnd(11)} ${mb(tot)}`);
  console.log('== 5 largest');
  for (const r of rows.filter(r => r.l).sort((a, b) => lockBytes(b.l) - lockBytes(a.l)).slice(0, 5)) console.log(`${r.s.id.padEnd(40)} ${mb(lockBytes(r.l))}`);
  const bad = rows.filter(r => ['failed', 'partial', 'pending'].includes(st(r)));
  console.log(`== failed/partial/pending (${bad.length})`);
  for (const r of bad) {
    console.log(`${r.s.id} [${st(r)}] ${r.l?.error || ''}`);
    for (const f of r.l?.failed_items || []) console.log(`    ${f.url}: ${f.error}`);
  }
  const man = rows.filter(r => r.s.manual);
  console.log(`== manual (${man.length})`);
  for (const r of man) console.log(`${r.s.id} [${st(r)}] ${arr(r.s.url)[0]} -> ${fileTarget(r.s).split(path.sep).join('/')}`);
  console.log('== item counts (index, md-sitemap)');
  for (const r of rows.filter(r => r.l && ['index', 'md-sitemap'].includes(r.s.kind)))
    console.log(`${r.s.id.padEnd(40)} ${r.l.item_count ?? 0} matched, ${Math.max(0, (r.l.items || []).length - (r.s.kind === 'index' ? 1 : 0))} saved${r.l.robots_disallowed?.length ? `, ${r.l.robots_disallowed.length} robots-disallowed` : ''}`);
  const rob = rows.flatMap(r => (r.l?.robots_disallowed || []).map(u => `${r.s.id}: ${u}`));
  if (rob.length) { console.log('== robots disallowed'); rob.forEach(x => console.log(x)); }
  console.log('== license_detected for git sources with null manifest license');
  for (const r of rows.filter(r => r.s.kind === 'git' && !r.s.license)) {
    const d = r.l?.license_detected;
    console.log(`${r.s.id} -> ${d ? `${d.file}: ${d.text.split('\n').map(x => x.trim()).find(Boolean) || ''}` : 'none'}`);
  }
  console.log(`== link-only: ${rows.filter(r => r.s.kind === 'link').length}`);
}

const sel = M.sources.filter(s => (!ONLY || ONLY.includes(s.id)) && (!KIND || KIND.includes(s.kind)));
if (REPORT) report(sel);
else if (DRY) {
  for (const s of sel) {
    const l = readLock(s.id);
    const act = s.kind === 'link' ? 'link (never fetched)' : s.manual ? 'manual check' : !UPDATE && isDone(s, l) ? 'skip (ok)' : UPDATE && l ? 'update' : 'fetch';
    const to = s.kind === 'git' ? `git/${s.id}/` : s.kind === 'file' ? fileTarget(s).split(path.sep).join('/') : s.kind === 'link' ? '' : `web/${s.id}/ (pattern ${s.pattern}${s.max_items ? `, max ${s.max_items}` : ''})`;
    console.log(`${s.kind.padEnd(10)} ${s.id.padEnd(40)} ${act.padEnd(20)} ${arr(s.url).join(' | ')}${to ? ' -> ' + to : ''}`);
  }
  console.log(`${sel.length} sources selected`);
} else {
  log(`run start: ${sel.length} sources${UPDATE ? ' (update)' : ''} args=${argv.join(' ')}`);
  const res = await Promise.all(sel.filter(s => s.kind !== 'link').map(run));
  const bad = res.filter(l => l && ['failed', 'partial'].includes(l.status));
  log(`run end: ${res.length} processed, ${bad.length} failed/partial${bad.length ? ': ' + bad.map(l => l.id).join(', ') : ''}`);
  process.exitCode = bad.length ? 1 : 0;
}
