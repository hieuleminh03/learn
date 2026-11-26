import { getLock } from '../../registry';
import { decodeEntities, stripTags } from '../meta';
import { type Adapter, type HtmlSite, type TocSpec, frontmatter, prettyName, readIn } from './util';

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

// ---------- OSTEP: chapters laid out as a table, one column per part ----------

interface Cell {
  href: string | null;
  num: string | null;
  text: string;
}

function ostepToc(root: string): TocSpec[] | null {
  const html = readIn(root, '_index.html');
  const table = html?.match(/<table(?:(?!<table)[\s\S])*?dedication\.pdf[\s\S]*?<\/table>/i)?.[0];
  if (!table) return null;
  const grid: Cell[][] = table
    .split(/<tr\b[^>]*>/i)
    .slice(1)
    .map((row) =>
      row
        .split(/<td\b[^>]*>/i)
        .slice(1)
        .map((cell) => {
          const a = cell.match(/<a\s+href=["']?([^"'\s>]+\.pdf)["']?[^>]*>([\s\S]*?)<\/a>/i);
          return { href: a ? decodeEntities(a[1]!) : null, num: cell.match(/<small>\s*(\d+)\s*<\/small>/i)?.[1] ?? null, text: stripTags(a ? a[2]! : cell) };
        }),
    );
  const headerAt = grid.findIndex((r) => r.length >= 3 && r.every((c) => !c.href) && r.filter((c) => c.text).length >= 3);
  if (headerAt === -1) return null;
  const header = grid[headerAt]!;
  const groups: TocSpec[] = [];
  let last = '';
  for (let col = 0; col < header.length; col++) {
    let name = header[col]!.text || last;
    last = name;
    // Columns of the same part (Virtualization spans two) share one group.
    let group = groups.length && groups[groups.length - 1]!.title === name ? groups[groups.length - 1]! : null;
    for (const row of grid.slice(headerAt + 1)) {
      const cell = row[col];
      if (!cell) continue;
      if (!cell.href) {
        // A text cell inside a column starts a new part (e.g. "Appendices").
        if (cell.text && cell.text.length < 40) (name = cell.text), (group = null);
        continue;
      }
      if (!group) groups.push((group = { title: name, children: [] }));
      group.children!.push({ title: cell.text, path: cell.href.split('/').pop()!, ...(cell.num ? { number: cell.num } : {}) });
    }
  }
  return groups;
}

// ---------- Fanout: sitemap order, grouped by first path segment ----------

const FANOUT_SKIP_ROOT = new Set([
  'ai.md',
  'blog.md',
  'companies.md',
  'courses.md',
  'daily.md',
  'ideas.md',
  'index.md',
  'inference-eng.md',
  'knowledge-graph.md',
  'labs.md',
  'math-decoder.md',
  'newsletter.md',
  'open-robotics.md',
  'papers.md',
  'privacy.md',
  'refunds.md',
  'roadmap.md',
  'roadmaps.md',
  'students.md',
  'terms.md',
  'tools.md',
  'updates.md',
]);

function fanoutToc(id: string, root: string): TocSpec[] | null {
  const lock = getLock(id);
  if (!lock) return null;
  const prefix = `web/${id}/`;
  const hasContent = (rel: string) => {
    if (rel.startsWith('roadmaps/') || rel.endsWith('/courses.md') || rel.endsWith('/jobs.md')) return false;
    const raw = readIn(root, rel);
    if (!raw) return false;
    const cleaned = fanoutPreprocess(raw)
      .replace(/^---\r?\n[\s\S]*?\r?\n---/, '')
      .replace(/^\s*#\s+[^\r\n]*/m, '');
    const headings = [...cleaned.matchAll(/^#{2,4}\s+(.+)$/gm)].map((m) => m[1]!.trim());
    const prose = cleaned.replace(/^#{1,6}\s+.*$/gm, '');
    const words = (prose.match(/[A-Za-z0-9]+/g) ?? []).length;
    if (!rel.startsWith('labs/math-decoder/symbol/') && headings.length === 1 && /^Public overview$/i.test(headings[0]!) && words < 120) {
      return false;
    }
    return words >= 25;
  };
  const rels = lock.items
    .map((i) => i.path)
    .filter((p) => p.startsWith(prefix) && p.endsWith('.md'))
    .map((p) => p.slice(prefix.length))
    .filter((rel) => (rel.includes('/') ? true : !FANOUT_SKIP_ROOT.has(rel)) && hasContent(rel));
  const dirs = new Set(rels.filter((r) => r.includes('/')).map((r) => r.split('/')[0]!));
  const top: TocSpec[] = [];
  const groups = new Map<string, TocSpec>();
  const group = (seg: string) => {
    let g = groups.get(seg);
    if (!g) groups.set(seg, (g = { title: prettyName(seg), children: [] })), top.push(g);
    return g;
  };
  for (const rel of rels) {
    const seg = rel.split('/')[0]!;
    if (rel.includes('/')) group(seg).children!.push({ path: rel });
    else if (dirs.has(seg.replace(/\.md$/, ''))) {
      // `system.md` is the landing page of `system/…`; its own title replaces the folder name.
      const g = group(seg.replace(/\.md$/, ''));
      g.path = rel;
      delete g.title;
    } else top.push({ path: rel });
  }
  return top;
}

/**
 * Removes duplicate lead description paragraph, Fanout/Pro metadata, custom widget fences, and trailing Pro/sitemap footer.
 */
function fanoutPreprocess(text: string): string {
  const desc = frontmatter(text).description?.replace(/\\"/g, '"').replace(/…$/, '').trim();
  let out = text;
  if (desc) {
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    const head = text.slice(0, text.length - body.length);
    const lines = body.split('\n');
    const title = lines.findIndex((l) => /^#\s/.test(l));
    const lead = lines.findIndex((l, i) => i > title && l.trim() !== '');
    const leadTrim = lead !== -1 ? lines[lead]!.trim() : '';
    if (title !== -1 && lead !== -1 && (leadTrim === desc || (desc.length >= 40 && leadTrim.startsWith(desc.slice(0, 40))))) {
      lines.splice(lead, 1);
      out = head + lines.join('\n');
    }
  }
  return (
    out
      .replace(/^[ \t]*-\s*(?:Author|Access):\s*[^\r\n]*(?:\r?\n)+/gim, '')
      .replace(/^[ \t]*Video:\s*https?:\/\/fanout\.sh\/\S+[ \t]*(?:\r?\n)+/gim, '')
      .replace(/^```math[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gm, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
      .replace(/^```experiment\r?\n[\s\S]*?^```[ \t]*(?:\r?\n)*/gm, '')
      .replace(/^```answer\r?\n([\s\S]*?)^```[ \t]*$/gm, (_, ans: string) => `<details>\n<summary>Reveal answer</summary>\n\n${ans.trim()}\n\n</details>`)
      .replace(/\n+## Continue (?:reading|learning|exploring)[\s\S]*$/i, '')
      .replace(/\n+## Read (?:two Fanout lessons|the first two modules free)[\s\S]*$/i, '')
      .replace(/\n+## (?:Try|Start|Unlock|Join) Fanout[\s\S]*$/i, '')
      .replace(/\n+[^\r\n]*\bFanout Pro\b[^\r\n]*$/gim, '')
      .replace(/\n+---\r?\nThis representation contains public Fanout content only[\s\S]*$/i, '')
      .replace(/\n+Browse the public content map:.*$/gim, '')
      .trimEnd() + '\n'
  );
}

// ---------- JVM Anatomy Quarks ----------

function quarksToc(id: string): TocSpec[] | null {
  const lock = getLock(id);
  if (!lock) return null;
  const prefix = `web/${id}/`;
  const rels = lock.items
    .map((i) => i.path)
    .filter((p) => p.startsWith(prefix))
    .map((p) => p.slice(prefix.length))
    .filter((r) => r !== '_index.html');
  rels.sort((a, b) => {
    const na = Number(a.match(/\/(\d+)-/)?.[1] ?? 9999);
    const nb = Number(b.match(/\/(\d+)-/)?.[1] ?? 9999);
    return na - nb || collator.compare(a, b);
  });
  return rels.map((rel) => ({ path: rel }));
}

// ---------- Internals of PostgreSQL ----------

function postgresToc(id: string): TocSpec[] | null {
  const lock = getLock(id);
  if (!lock) return null;
  const prefix = `web/${id}/`;
  const rels = lock.items
    .map((i) => i.path)
    .filter((p) => p.startsWith(prefix))
    .map((p) => p.slice(prefix.length))
    .filter((r) => r !== '_index.html');
  const groups = new Map<string, string[]>();
  for (const rel of rels) {
    const ch = rel.match(/(pgsql\d+)/)?.[1] ?? 'other';
    groups.set(ch, [...(groups.get(ch) ?? []), rel]);
  }
  const chapters = [...groups.keys()].sort(collator.compare);
  return chapters.map((ch) => {
    const files = groups.get(ch)!.sort((a, b) => {
      const ia = /\/index\.html$/i.test(a) ? 0 : 1;
      const ib = /\/index\.html$/i.test(b) ? 0 : 1;
      return ia - ib || collator.compare(a, b);
    });
    const root = files.find((f) => /\/index\.html$/i.test(f));
    const rest = files.filter((f) => f !== root);
    return { ...(root ? { path: root } : { title: prettyName(ch) }), children: rest.map((f) => ({ path: f })) };
  });
}

// ---------- Database Systems Internals Notes (cmu-15-445) ----------

function cmu15445Toc(id: string, root: string): TocSpec[] | null {
  const lock = getLock(id);
  const html = readIn(root, '_index.html');
  if (!lock || !html) return null;
  const prefix = `files/${id}/`;
  const byFile = new Map<string, string>();
  for (const it of lock.items) {
    if (!it.path.startsWith(prefix)) continue;
    const rel = it.path.slice(prefix.length);
    if (rel.endsWith('.pdf')) byFile.set(rel.split('/').pop()!, rel);
  }
  const out: TocSpec[] = [];
  const seen = new Set<string>();
  for (const row of html.split(/<tr\b[^>]*>/i).slice(1)) {
    const noteHref = row.match(/href=["']([^"']*\/notes\/([^"'/?#]+\.pdf))["']/i)?.[2];
    if (!noteHref) continue;
    const rel = byFile.get(noteHref);
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const rawTitle = row.match(/<span class="lecture-title">([\s\S]*?)<\/span>\s*(?:<span|<dl|<\/td>)/i)?.[1] ?? row.match(/#(\d+):\s*([^<]+)/)?.[0] ?? '';
    const cleaned = stripTags(rawTitle).replace(/^Lecture\s*#\d+:\s*/i, '').replace(/^#\d+:\s*/, '').trim();
    const num = noteHref.match(/^(\d+)-/)?.[1];
    out.push({ path: rel, ...(cleaned ? { title: cleaned } : {}), ...(num ? { number: num.padStart(2, '0') } : {}) });
  }
  for (const [name, rel] of [...byFile.entries()].sort((a, b) => collator.compare(a[0], b[0]))) {
    if (!seen.has(rel)) out.push({ path: rel, title: prettyName(name.replace(/^\d+-|\.pdf$/gi, '')) });
  }
  return out.length ? out : null;
}

// ---------- Distributed Systems Engineering Notes (6.824) ----------

function mitNotesToc(id: string, root: string): TocSpec[] | null {
  const lock = getLock(id);
  const html = readIn(root, '_index.html');
  if (!lock || !html) return null;
  const prefix = `web/${id}/`;
  const byFile = new Map<string, string>();
  for (const it of lock.items) {
    if (!it.path.startsWith(prefix)) continue;
    const rel = it.path.slice(prefix.length);
    if (rel.endsWith('.txt')) byFile.set(rel.split('/').pop()!, rel);
  }
  const out: TocSpec[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1] ?? m[2] ?? m[3] ?? '';
    const name = href.split('/').pop()?.replace(/[?#].*$/, '') ?? '';
    const rel = byFile.get(name);
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const label = stripTags(m[4]!);
    out.push({ path: rel, ...(label && label.toLowerCase() !== 'notes' ? { title: label } : {}) });
  }
  for (const [name, rel] of [...byFile.entries()].sort((a, b) => collator.compare(a[0], b[0]))) {
    if (!seen.has(rel)) out.push({ path: rel, title: name.replace(/\.txt$/i, '') });
  }
  return out;
}

function atomicsToc(root: string): TocSpec[] | null {
  const html = readIn(root, '_index.html');
  const toc = html?.match(/<section id="toc">([\s\S]*?)<\/section>/i)?.[1];
  if (!toc) return null;
  const out: TocSpec[] = [];
  const seen = new Set<string>();
  for (const m of toc.matchAll(/<li[^>]*>\s*<a\b[^>]*href="([^"#?]+\.html)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const name = decodeEntities(m[1]!).split('/').pop() ?? '';
    if (!name || name === 'book-index.html' || seen.has(name)) continue;
    seen.add(name);
    const title = stripTags(m[2]!.replace(/<span class="by">[\s\S]*?<\/span>/gi, ''));
    out.push({ path: `atomics/${name}`, ...(title ? { title } : {}) });
  }
  return out.length ? out : null;
}

// ---------- Distill & SWE Books & Google SRE TOC helpers ----------

function distillToc(id: string, root: string): TocSpec[] | null {
  const lock = getLock(id);
  if (!lock) return null;
  const prefix = `web/${id}/`;
  const out: TocSpec[] = [];
  for (const it of lock.items) {
    if (!it.path.startsWith(prefix)) continue;
    const rel = it.path.slice(prefix.length);
    if (rel === '_index.html' || rel === '2021/multimodal-neurons/index.html' || !rel.endsWith('.html')) continue;
    const html = readIn(root, rel);
    const title = html?.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    out.push({ path: rel, ...(title ? { title: stripTags(title).replace(/\s*[—–|-]\s*Distill.*$/i, '').trim() } : {}) });
  }
  return out.length ? out : null;
}

function sweGoogleToc(id: string, root: string): TocSpec[] | null {
  const lock = getLock(id);
  const index = readIn(root, '_index.html');
  if (!lock || !index) return null;
  const nav = index.match(/<nav data-type="toc">([\s\S]*?)<\/nav>/i)?.[1];
  if (!nav) return null;
  const prefix = `web/${id}/`;
  const byFile = new Map<string, string>();
  for (const it of lock.items) {
    if (!it.path.startsWith(prefix)) continue;
    const rel = it.path.slice(prefix.length);
    if (rel.endsWith('.html') && rel !== '_index.html') byFile.set(rel.split('/').pop()!, rel);
  }
  const top: TocSpec[] = [];
  let part: TocSpec | null = null;
  const seen = new Set<string>();
  for (const m of nav.matchAll(/<li\s+data-type="(foreword|preface|part|chapter|appendix|afterword|glossary|index)"[^>]*>\s*<a\s+href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const kind = m[1]!.toLowerCase();
    const file = m[2]!.split('/').pop()!;
    const title = stripTags(m[3]!);
    if (kind === 'index' || file === 'ix.html') continue;
    if (kind === 'part') {
      top.push((part = { title, children: [] }));
      continue;
    }
    const rel = byFile.get(file);
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const node: TocSpec = { title, path: rel };
    if (part) part.children!.push(node);
    else top.push(node);
  }
  return top.length ? top : null;
}

const SRE_SKIP = /\/(?:table-of-contents|index|colophon|editors)\/index\.html$/i;

function sreToc(id: string, root: string): TocSpec[] | null {
  const lock = getLock(id);
  const index = readIn(root, '_index.html');
  if (!lock || !index) return null;
  const prefix = `web/${id}/`;
  const byPath = new Map<string, string>();
  for (const it of lock.items) {
    if (!it.path.startsWith(prefix)) continue;
    const rel = it.path.slice(prefix.length);
    if (!rel.endsWith('.html') || rel === '_index.html') continue;
    for (const u of [it.url, it.final_url]) {
      if (!u) continue;
      try {
        byPath.set(new URL(u).pathname.replace(/\/+$/, ''), rel);
      } catch {}
    }
  }
  const top: TocSpec[] = [];
  let group: TocSpec | null = null;
  const seen = new Set<string>();
  for (const m of index.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const p = m[1]!.replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '');
    const rel = byPath.get(p);
    const title = stripTags(m[2]!);
    if (!rel || !title || seen.has(rel) || SRE_SKIP.test(rel)) continue;
    seen.add(rel);
    if (/\/part-/i.test(rel)) {
      top.push((group = { title, path: rel, children: [] }));
      continue;
    }
    const spec: TocSpec = { title, path: rel };
    if (group && !/^\/?(?:sre-book|workbook)\/(?:bibliography|appendix)/i.test(p)) group.children!.push(spec);
    else {
      if (/appendix|bibliography/i.test(p)) group = null;
      top.push(spec);
    }
  }
  return top.length ? top : null;
}

// ---------- saved web books: main-content selectors ----------

const sre: HtmlSite = { main: ['#content', '[role=main]'], drop: ['.footer', '.maia-aux', '.previous', '.next', '#overlay-element'], dataTypeLevels: true };

const site = (html: HtmlSite): Adapter => ({ html });

export const webAdapters: Record<string, Adapter> = {
  ostep: { toc: (_src, root) => ostepToc(root) },
  'fanout-public': { toc: (src, root) => fanoutToc(src.id, root), preprocess: fanoutPreprocess },
  'google-sre-book': { toc: (src, root) => sreToc(src.id, root), html: sre },
  'google-sre-workbook': { toc: (src, root) => sreToc(src.id, root), html: sre },
  'software-engineering-at-google': {
    toc: (src, root) => sweGoogleToc(src.id, root),
    html: { main: ['body'], drop: ['nav', 'header', 'footer', 'section:has(a[href*="creativecommons.org"])'], dataTypeLevels: true, math: true },
  },
  aosa: site({ main: ['body'], drop: ['.titlebox', '.banner', 'nav', '.footer', '#footer'] }),
  'nielsen-nndl': site({ main: ['div.section', 'body'], drop: ['#toc', '.header', '.footer', '.sidebar', '#sidebar'], math: true }),
  'fowler-distributed-patterns': site({
    main: ['.paperBody', 'main', 'body'],
    drop: ['header', 'footer', '#page-footer', '.tw-logo', '.banner', '.author-box', '.herobanner', '.contents-box', '.oreilly', '.side-panel', '.author'],
  }),
  'lilian-weng-blog': site({
    main: ['div.post-content', 'article.post-single', 'main'],
    drop: ['.toc', '.post-meta', '.post-footer', '.paginav', '.share-buttons', 'header', 'footer'],
    math: true,
  }),
  distill: {
    toc: (src, root) => distillToc(src.id, root),
    html: {
      main: ['d-article', 'article', 'body'],
      drop: ['d-front-matter', 'd-title', 'd-byline', 'd-appendix', 'd-citation-list', 'd-bibliography', 'dt-byline', 'dt-appendix', '.d-byline', '.d-appendix', 'header', 'footer'],
      math: true,
    },
  },
  'visual-deep-learning': site({
    main: ['#content .col-md-8', '#content', 'body'],
    drop: ['.info', '#disqus_thread', '.navbar', '#footer'],
    math: true,
  }),
  'jvm-anatomy-quarks': {
    toc: (src) => quarksToc(src.id),
    html: { main: ['#content', 'body'], drop: ['#header', '#footer', '.details', '.sect1:has(#_about_disclaimers_contacts)'] },
  },
  'postgres-internals': {
    toc: (src) => postgresToc(src.id),
    html: {
      main: ['article.default', 'main#body-inner', 'main'],
      drop: ['header.headline', 'footer.footline', '#topbar', '#sidebar', '#breadcrumbs'],
      math: true,
    },
  },
  'high-performance-networking': site({
    main: ['article', 'body'],
    drop: ['header', 'footer', '#toast', '.drawer', '#book-title'],
    dataTypeLevels: true,
  }),
  'rust-atomics-and-locks': {
    toc: (_src, root) => atomicsToc(root),
    html: {
      main: ['article', 'main', 'body'],
      drop: ['nav', 'header', 'footer', '.chapters', '#contact-information', '#acknowledgments', '#code-examples', '.byline', '#print', '.bookstores', '.report-issue'],
    },
  },
  'distributed-systems-essays': site({
    main: ['#post', 'div.content', 'body'],
    drop: ['.title', '.about', '#related', '.footer', '.logos', 'header', 'footer', 'nav'],
    math: true,
  }),
  'cmu-15-445': {
    toc: (src, root) => cmu15445Toc(src.id, root),
  },
  'mit-6-5840': {
    toc: (src, root) => mitNotesToc(src.id, root),
  },
};
