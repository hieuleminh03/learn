import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { markdownTitle, stripFrontmatter, stripTags } from '../meta';
import { scanHeadings } from '../split';
import { parseJsLiteral } from './jsliteral';
import { type Adapter, type AnchorTarget, type PreprocessInfo, type TocSpec, fileIn, firstFile, frontmatter, listFiles, mapProse, prettyName, readIn } from './util';

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/**
 * Nested markdown list -> TOC. `- [Title](file.md)` is a doc, `- Name` a group; nesting follows indentation.
 * Unbulleted `[Title](file.md)` lines (mdBook prefix chapters) are top-level docs.
 */
function listToc(text: string, base: string): TocSpec[] {
  const top: TocSpec[] = [];
  const stack: { indent: number; node: TocSpec }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(\s*)(?:([-*+])\s+)?(?:\[([^\]]+)\]\(([^)]*)\)|(\S.*?))\s*$/);
    if (!m || (!m[2] && !m[3])) continue;
    const target = m[4]?.trim().replace(/#.*$/, '');
    const node: TocSpec = { title: (m[3] ?? m[5] ?? '').trim(), children: [] };
    if (target) {
      let rel = target;
      try {
        rel = decodeURIComponent(target);
      } catch {}
      node.path = path.posix.normalize(path.posix.join(base, rel));
    }
    if (!m[2]) {
      // Unbulleted prefix/suffix chapter: top level, never a parent.
      stack.length = 0;
      top.push(node);
      continue;
    }
    const indent = m[1]!.replace(/\t/g, '    ').length;
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    (stack.length ? stack[stack.length - 1]!.node.children! : top).push(node);
    stack.push({ indent, node });
  }
  return top;
}

// ---------- rust-book (mdBook) ----------

function anchorLines(lines: string[], name: string): string[] {
  const start = lines.findIndex((l) => new RegExp(`ANCHOR:\\s*${name}\\b`).test(l));
  if (start === -1) return [];
  const end = lines.findIndex((l, i) => i > start && new RegExp(`ANCHOR_END:\\s*${name}\\b`).test(l));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/** `{{#include file:anchor}}`, `{{#include file:2:10}}` and `{{#rustdoc_include …}}`, kept inside the source. */
function mdbookIncludes(text: string, info: PreprocessInfo): string {
  const dir = path.posix.dirname(info.file);
  return text.replace(/\{\{#(include|rustdoc_include)\s+([^}\s]+)\s*\}\}/g, (_all, _kind: string, spec: string) => {
    const [file, ...sel] = spec.split(':');
    const rel = path.posix.normalize(path.posix.join(dir, file!));
    const content = rel.startsWith('..') ? null : readIn(info.root, rel);
    if (content === null) return '';
    let lines = content.split(/\r?\n/);
    if (sel.length === 1 && sel[0] && !/^\d+$/.test(sel[0])) lines = anchorLines(lines, sel[0]);
    else if (sel.length && (sel[0] || sel[1])) {
      const a = sel[0] ? Number(sel[0]) : 1;
      const b = sel.length === 1 ? a : sel[1] ? Number(sel[1]) : lines.length;
      lines = lines.slice(a - 1, b);
    }
    return lines
      .filter((l) => !/\bANCHOR(_END)?:\s*\w+/.test(l))
      .join('\n')
      .replace(/\n+$/, '');
  });
}

/** mdBook hides `# ` lines in Rust code blocks; `##` stands for a literal `#`. */
function hideRustLines(block: string, info: string): string {
  if (!/^rust\b/.test(info)) return block;
  const lines = block.split('\n');
  const body = lines.slice(1, -1).flatMap((l) => (/^\s*#(\s|$)/.test(l) ? [] : [l.replace(/^(\s*)##/, '$1#')]));
  return [lines[0], ...body, lines[lines.length - 1]].join('\n');
}

function mdBook(siteBase: string, skip?: Set<string>): Adapter {
  return {
    siteBase,
    toc: (_src, root) => {
      const text = readIn(root, 'src/SUMMARY.md');
      if (!text) return null;
      const specs = listToc(text.replace(/^#.*$/m, ''), 'src');
      return skip ? filterSpecs(specs, skip) : specs;
    },
    preprocess: (text, info) => mapProse(mdbookIncludes(text, info), (p) => p, hideRustLines),
  };
}

// ---------- d2l ----------

const tocBlocks = (text: string) =>
  [...text.matchAll(/^```toc\r?\n([\s\S]*?)^```/gm)].flatMap((m) =>
    m[1]!
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith(':')),
  );

const D2L_SKIP = new Set(['chapter_references/zreferences.md', 'chapter_appendix-tools-for-deep-learning/contributing.md']);

function d2lToc(root: string): TocSpec[] | null {
  const index = readIn(root, 'index.md');
  if (!index) return null;
  const top: TocSpec[] = [{ title: 'Table of Contents', path: 'index.md' }];
  for (const entry of tocBlocks(index)) {
    const rel = `${entry.replace(/\.md$/, '')}.md`;
    if (D2L_SKIP.has(rel)) continue;
    const text = readIn(root, rel);
    if (text === null) continue;
    const dir = path.posix.dirname(rel);
    const children = tocBlocks(text)
      .map((e) => path.posix.join(dir === '.' ? '' : dir, `${e.replace(/\.md$/, '')}.md`))
      .filter((p) => !D2L_SKIP.has(p))
      .map((p) => ({ path: p }));
    top.push({ path: rel, children });
  }
  return top;
}

const flatPaths = (specs: TocSpec[]): string[] => specs.flatMap((s) => [...(s.path ? [s.path] : []), ...flatPaths(s.children ?? [])]);

/** `:label:` targets: the heading or figure right above each label. */
function d2lAnchors(root: string): Map<string, AnchorTarget> {
  const out = new Map<string, AnchorTarget>();
  for (const rel of flatPaths(d2lToc(root) ?? [])) {
    const lines = (readIn(root, rel) ?? '').split(/\r?\n/);
    lines.forEach((line, i) => {
      const m = line.match(/^:(label|eqlabel):`([^`]+)`/);
      if (!m) return;
      let j = i - 1;
      while (j >= 0 && !lines[j]!.trim()) j--;
      const prev = lines[j] ?? '';
      const title = m[1] === 'eqlabel' ? m[2]! : (prev.match(/^#+\s+(.*)$/)?.[1] ?? prev.match(/^!\[([^\]]*)\]/)?.[1] ?? m[2]!);
      out.set(m[2]!, { path: rel, id: m[2]!, title: title.trim().replace(/\.$/, '') });
    });
  }
  return out;
}

const D2L_TAB = /\b(pytorch|all)\b/i;

function renderD2lToc(blockBody: string[], info: PreprocessInfo): string | null {
  const depthMatch = blockBody.join('\n').match(/^:maxdepth:\s*(\d+)/m);
  const maxdepth = depthMatch ? Number(depthMatch[1]) : 1;
  const dir = path.posix.dirname(info.file);
  const bullets: string[] = [];
  for (const raw of blockBody) {
    const entry = raw.trim();
    if (!entry || entry.startsWith(':')) continue;
    const rel = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, `${entry.replace(/\.md$/, '')}.md`));
    if (D2L_SKIP.has(rel)) continue;
    const targetText = readIn(info.root, rel);
    if (targetText === null) continue;
    const title = markdownTitle(targetText) ?? path.posix.basename(rel, '.md');
    bullets.push(`- [${title}](/${rel})`);
    if (maxdepth >= 2) {
      const subDir = path.posix.dirname(rel);
      for (const child of tocBlocks(targetText)) {
        const subRel = path.posix.normalize(path.posix.join(subDir === '.' ? '' : subDir, `${child.replace(/\.md$/, '')}.md`));
        if (D2L_SKIP.has(subRel)) continue;
        const subText = readIn(info.root, subRel);
        if (subText === null) continue;
        const subTitle = markdownTitle(subText) ?? path.posix.basename(subRel, '.md');
        bullets.push(`  - [${subTitle}](/${subRel})`);
      }
    }
  }
  return bullets.length ? bullets.join('\n') : null;
}

/** Keeps PyTorch suites inside `if tab.selected(...)` / `elif tab.selected(...)` and drops other frameworks. */
function filterTabSelected(codeLines: string[]): string[] {
  const indentOf = (s: string) => s.replace(/\t/g, '    ').match(/^\s*/)![0].length;
  const out: string[] = [];
  let i = 0;
  while (i < codeLines.length) {
    const line = codeLines[i]!;
    const cond = line.match(/^([ \t]*)(?:el)?if\s+(?=[^\n]*\btab\.selected\()([^\n]+):\s*$/);
    if (!cond) {
      out.push(line);
      i++;
      continue;
    }
    const baseIndent = indentOf(cond[1]!);
    const selected = [...cond[2]!.matchAll(/tab\.selected\(([^)]+)\)/g)].map((m) => m[1]!).join(' ');
    const keep = D2L_TAB.test(selected);
    let j = i + 1;
    while (j < codeLines.length && (!codeLines[j]!.trim() || indentOf(codeLines[j]!) > baseIndent)) j++;
    let end = j;
    while (end > i + 1 && !codeLines[end - 1]!.trim()) end--;
    if (keep && end > i + 1) {
      const body = codeLines.slice(i + 1, end);
      const minBody = Math.min(...body.filter((l) => l.trim()).map(indentOf));
      const shift = Math.max(0, minBody - baseIndent);
      for (const b of body) out.push(b.trim() ? b.replace(/\t/g, '    ').slice(shift) : '');
    }
    i = j;
  }
  return out;
}

function d2lPreprocess(text: string, info: PreprocessInfo, anchors: Map<string, AnchorTarget>): string {
  // Framework tabs: keep PyTorch (and "all"), drop the rest. Tabs can contain code, so this runs on raw lines.
  const kept: string[] = [];
  let drop = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const begin = line.match(/^:begin_tab:`([^`]*)`/);
    if (begin) drop = !D2L_TAB.test(begin[1]!);
    else if (/^:end_tab:/.test(line)) drop = false;
    else if (!drop) kept.push(line);
  }
  const ref = (label: string, text?: string) => {
    const t = anchors.get(label);
    return t ? `[${text ?? t.title}](/${t.path}#${label})` : (text ?? label);
  };
  const out = mapProse(
    kept.join('\n'),
    (p) =>
      p
        // `[**text**]` / `(**text**)` are d2l slide markers (often spanning wrapped lines): keep the text, drop brackets.
        .replace(/^(#+\s+)\[(.*)\][ \t]*$/gm, '$1$2')
        .replace(/\[\*\*((?:(?!\n\s*\n)[\s\S])+?)\*\*\](?![(:[])|\(\*\*((?:(?!\n\s*\n)[\s\S])+?)\*\*\)/g, (_, a: string | undefined, b: string | undefined) => `**${(a ?? b!).replace(/\s+/g, ' ').trim()}**`)
        .replace(/\[\*\*|\*\*\](?![(:[])|\(\*\*|\*\*\)/g, '**')
        .replace(/^:(?:label|eqlabel):`([^`]+)`[ \t]*$/gm, '<a id="$1"></a>')
        .replace(/^:(?:width|bibliography):`[^`]*`[ \t]*$/gm, '')
        .replace(/:(?:numref|ref):`([^`]+)`/g, (_, r: string) => {
          const m = r.match(/^(.*?)\s*<([^>]+)>$/);
          return m ? ref(m[2]!, m[1]) : ref(r);
        })
        .replace(/:eqref:`([^`]+)`/g, (_, l: string) => (anchors.has(l) ? `[(${l})](/${anchors.get(l)!.path}#${l})` : `(${l})`))
        .replace(/:citet?:`([^`]+)`/g, (_, c: string) => `(${c.split(',').join(', ')})`),
    (block, fenceInfo) => {
      const lines = block.split('\n');
      const body = lines.slice(1, -1);
      if (fenceInfo === 'toc') return renderD2lToc(body, info);
      if (/^eval_rst\b/.test(fenceInfo)) {
        const items = [...body.join('\n').matchAll(/^\.\.\s+(?:autoclass|autofunction|automethod)::\s*(\S+)/gm)].map((m) => `- \`${m[1]}\``);
        return items.length ? items.join('\n') : null;
      }
      if (body.some((l) => l.includes('%load_ext d2lbook.tab'))) return null;
      const tab = body[0]?.match(/^%%tab\s+(.+)$/);
      let codeLines = body;
      let open = lines[0]!;
      if (tab && /\.input|python/.test(fenceInfo)) {
        if (!D2L_TAB.test(tab[1]!)) return null;
        codeLines = body.slice(1);
      }
      if (/\.input|python/.test(fenceInfo)) {
        codeLines = filterTabSelected(codeLines)
          .filter((l) => !/^\s*%matplotlib\s+inline\s*$/.test(l))
          .map((l) => l.replace(/[ \t]*#@save\b[^\n]*$/, ''));
        open = open.replace(/\{\.python\b[^}]*\}/, 'python');
        while (codeLines.length && !codeLines[0]!.trim()) codeLines.shift();
        while (codeLines.length && !codeLines[codeLines.length - 1]!.trim()) codeLines.pop();
        if (!codeLines.length) return null;
      }
      return [open, ...codeLines, lines[lines.length - 1]].join('\n');
    },
  );
  if (info.file === 'chapter_references/zreferences.md' && !out.trim()) {
    return '# References\n\nBibliography entries are omitted in the local reader.\n';
  }
  return out;
}

const d2lAnchorCache = new Map<string, Map<string, AnchorTarget>>();
const d2l: Adapter = {
  toc: (_src, root) => d2lToc(root),
  anchors: (_src, root) => d2lAnchors(root),
  preprocess: (text, info) => {
    let anchors = d2lAnchorCache.get(info.root);
    if (!anchors) d2lAnchorCache.set(info.root, (anchors = d2lAnchors(info.root)));
    return d2lPreprocess(text, info, anchors);
  },
};

// ---------- Hugging Face courses ----------

interface HfItem {
  title?: string;
  local?: string;
  sections?: HfItem[];
}

function hfCourse(dir: string, prefixes: string[]): Adapter {
  const local = (root: string, p: string) =>
    firstFile(root, [`${dir}/${p}.mdx`, `${dir}/${p}.md`, `${dir}/${p}/1.mdx`, `${dir}/${p}/introduction.mdx`, `${dir}/${p}/introduction.md`, `${dir}/${p}/index.mdx`]);
  return {
    siteBase: 'https://huggingface.co/',
    toc: (_src, root) => {
      const text = readIn(root, `${dir}/_toctree.yml`);
      if (!text) return null;
      const conv = (items: HfItem[]): TocSpec[] =>
        items.map((i) => ({ title: i.title, ...(i.local ? { path: local(root, i.local) ?? `${dir}/${i.local}.mdx` } : {}), children: conv(i.sections ?? []) }));
      return conv((YAML.parse(text) as HfItem[] | null) ?? []);
    },
    // `/course/chapter1/2` and `https://huggingface.co/learn/<course>/en/unit1/x` -> the English source file.
    urlToPath: (u, root) => {
      if (u.hostname !== 'huggingface.co') return null;
      const p = prefixes.find((x) => u.pathname.startsWith(x));
      const rest = p === undefined ? '' : u.pathname.slice(p.length).replace(/^en\//, '').replace(/\/$/, '');
      return rest ? local(root, rest) : null;
    },
  };
}

// ---------- mlsysbook (Quarto) ----------

interface QuartoItem {
  href?: string;
  text?: string;
  section?: string;
  contents?: (QuartoItem | string)[];
}

const MLSYS_SKIP = new Set(['books/vol1/backmatter/references.qmd', 'books/vol1/backmatter/studysheets.qmd', 'books/vol1/frontmatter/ai_use.qmd']);

function quartoToc(root: string): TocSpec[] | null {
  const vols: TocSpec[] = [];
  for (const v of [1, 2, 3, 4]) {
    const text = readIn(root, `books/config/_quarto-html-vol${v}.yml`);
    if (!text) continue;
    const y = YAML.parse(text) as { website?: { title?: string; sidebar?: { title?: string; contents?: (QuartoItem | string)[] }[] } };
    const sidebar = y.website?.sidebar?.find((s) => s.contents);
    if (!sidebar) continue;
    const conv = (items: (QuartoItem | string)[]): TocSpec[] =>
      items.flatMap((it): TocSpec[] => {
        if (typeof it === 'string') {
          const p = `books/${it}`;
          return MLSYS_SKIP.has(p) || /\/(?:references|studysheets|ai_use)\.qmd$/i.test(p) ? [] : [{ path: p }];
        }
        if (it.contents) {
          const hp = it.href ? `books/${it.href}` : undefined;
          return [{ title: it.section ?? it.text, ...(hp && !MLSYS_SKIP.has(hp) ? { path: hp } : {}), children: conv(it.contents) }];
        }
        if (it.href) {
          const p = `books/${it.href}`;
          return MLSYS_SKIP.has(p) || /\/(?:references|studysheets|ai_use)\.qmd$/i.test(p) ? [] : [{ title: it.text === '---' ? undefined : it.text, path: p }];
        }
        return [];
      });
    vols.push({ title: [sidebar.title, y.website?.title].filter(Boolean).join(': '), children: conv(sidebar.contents!) });
  }
  return vols.length ? vols : null;
}

/** `{#sec-…}` heading ids across the book, for turning `@sec-…` into the section title. */
function quartoAnchors(root: string): Map<string, AnchorTarget> {
  const out = new Map<string, AnchorTarget>();
  for (const rel of flatPaths(quartoToc(root) ?? [])) {
    const text = readIn(root, rel);
    if (!text) continue;
    for (const h of scanHeadings(text.split(/\r?\n/))) if (h.explicitId) out.set(h.explicitId, { path: rel, id: h.explicitId, title: h.text });
  }
  return out;
}

interface MacroTable {
  re: RegExp;
  map: Map<string, string>;
}
const mlsysMacroCache = new Map<string, MacroTable | null>();

function mlsysMacros(root: string): MacroTable | null {
  if (mlsysMacroCache.has(root)) return mlsysMacroCache.get(root)!;
  const map = new Map<string, string>();
  for (const file of ['agentic.yaml', 'distributed.yaml', 'learning.yaml', 'performance.yaml', 'physical.yaml']) {
    const raw = readIn(root, `mlsysim/mlsysim/notation/data/${file}`);
    if (!raw) continue;
    try {
      const parsed = YAML.parse(raw, { logLevel: 'silent' }) as { symbols?: { macro?: unknown; latex?: unknown }[] } | null;
      for (const s of parsed?.symbols ?? []) {
        if (typeof s.macro === 'string' && typeof s.latex === 'string' && s.macro.startsWith('\\') && s.latex.trim()) {
          map.set(s.macro.trim(), s.latex.trim());
        }
      }
    } catch {}
  }
  if (!map.size) {
    mlsysMacroCache.set(root, null);
    return null;
  }
  const keys = [...map.keys()].sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const table: MacroTable = { re: new RegExp(`(?:${keys.join('|')})(?![A-Za-z])`, 'g'), map };
  mlsysMacroCache.set(root, table);
  return table;
}

const mlsysbook: Adapter = {
  toc: (_src, root) => quartoToc(root),
  anchors: (_src, root) => quartoAnchors(root),
  preprocess: (text, info) => {
    const table = mlsysMacros(info.root);
    return mapProse(
      text.replace(/(\bsrc\s*=\s*["']|\]\(\s*)\/?(vol[1-4]\/)/g, '$1/books/$2'),
      (prose) => {
        let out = prose.replace(/\\chapterminitoc\b/g, '');
        if (table) out = out.replace(table.re, (m) => table.map.get(m) ?? m);
        return out;
      },
    );
  },
};

// ---------- cp-algorithms ----------

const CP_SKIP = new Set(['src/index.md', 'src/tags.md', 'src/contrib.md', 'src/code_of_conduct.md', 'src/preview.md']);

const filterSpecs = (specs: TocSpec[], skip: Set<string>): TocSpec[] =>
  specs.flatMap((s): TocSpec[] => {
    if (s.path && skip.has(s.path)) return [];
    const children = s.children ? filterSpecs(s.children, skip) : undefined;
    if (!s.path && (!children || !children.length)) return [];
    return [{ ...s, ...(children ? { children } : {}) }];
  });

const cpAlgorithms: Adapter = {
  toc: (_src, root) => {
    const text = readIn(root, 'src/navigation.md');
    return text ? filterSpecs(listToc(text.replace(/^---\r?\n[\s\S]*?\r?\n---/, ''), 'src'), CP_SKIP) : null;
  },
};

// ---------- pro-git (AsciiDoc) ----------

const PROGIT_SKIP = new Set(['book/license.asc', 'book/dedication.asc', 'book/contributors.asc']);

const includes = (text: string) =>
  [...text.matchAll(/^include::([^[\]]+)\[[^\]]*\]\s*$/gm)].map((m) => m[1]!);

const proGit: Adapter = {
  toc: (_src, root) => {
    const text = readIn(root, 'progit.asc');
    return text ? includes(text).filter((p) => !PROGIT_SKIP.has(p)).map((p) => ({ path: p })) : null;
  },
  // Section ids live in included files; xrefs to them from other chapters go to the chapter that includes them.
  anchors: (_src, root) => {
    const out = new Map<string, AnchorTarget>();
    for (const top of includes(readIn(root, 'progit.asc') ?? '')) {
      const visit = (rel: string, depth: number) => {
        const text = readIn(root, rel);
        if (!text || depth > 4) return;
        for (const m of text.matchAll(/^\[(?:\[([\w-]+)[^\]]*\]|#([\w-]+)[^\]]*)\]\s*$/gm)) {
          const id = m[1] ?? m[2]!;
          if (!out.has(id)) out.set(id, { path: top, id, title: '' });
        }
        for (const inc of includes(text)) visit(path.posix.normalize(path.posix.join(path.posix.dirname(rel), inc)), depth + 1);
      };
      visit(top, 0);
    }
    return out;
  },
};

// ---------- tech-interview-handbook (Docusaurus) ----------

type SidebarItem = string | { type?: string; label?: string; id?: string; items?: SidebarItem[]; [k: string]: unknown };

const docusaurus: Adapter = {
  toc: (_src, root) => {
    const base = 'apps/website';
    const parsed = parseJsLiteral(readIn(root, `${base}/sidebars.js`) ?? '') as Record<string, SidebarItem[]> | null;
    if (!parsed) return null;
    const ids = new Map<string, string>();
    for (const rel of listFiles(root, `${base}/contents`, /\.mdx?$/)) {
      const inner = rel.slice(`${base}/contents/`.length);
      const dir = path.posix.dirname(inner);
      const fm = frontmatter(readIn(root, rel) ?? '');
      const id = fm.id ?? path.posix.basename(inner).replace(/\.mdx?$/, '');
      ids.set(dir === '.' ? id : `${dir}/${id}`, rel);
    }
    const conv = (items: SidebarItem[]): TocSpec[] =>
      items.flatMap((it): TocSpec[] => {
        if (typeof it === 'string') return ids.has(it) ? [{ path: ids.get(it)! }] : [];
        if (it.type === 'category' || Array.isArray(it.items)) return [{ title: it.label, children: conv(it.items ?? []) }];
        if (it.type === 'doc' && it.id) return ids.has(it.id) ? [{ title: it.label, path: ids.get(it.id)! }] : [];
        // Shorthand category: { 'Label': [ids…] }
        const [label, list] = Object.entries(it).find(([, v]) => Array.isArray(v)) ?? [];
        return label ? [{ title: label, children: conv(list as SidebarItem[]) }] : [];
      });
    return conv(Object.values(parsed)[0] ?? []);
  },
  preprocess: (text) => {
    const staticImports = new Map<string, string>();
    for (const m of text.matchAll(/^import\s+([A-Za-z_$][\w$]*)\s+from\s+['"]@site\/static\/([^'"]+)['"];?\s*$/gm)) {
      staticImports.set(m[1]!, `/apps/website/static/${m[2]!}`);
    }
    let out = text
      .replace(/<InDocAd\b[^>]*\/?>/g, '')
      .replace(/src=\{require\(['"]@site\/static\/([^'"]+)['"]\)\.default\}/g, 'src="/apps/website/static/$1"')
      .replace(/(\]\(\s*)\{?require\(['"]@site\/static\/([^'"]+)['"]\)\.default\}?(\s*\))/g, '$1/apps/website/static/$2$3')
      .replace(/(\bsrc\s*=\s*["']|\]\(\s*)\/img\//g, '$1/apps/website/static/img/');
    for (const [ident, target] of staticImports) {
      out = out.replace(new RegExp(`src=\\{\\s*${ident}\\s*\\}`, 'g'), `src="${target}"`);
    }
    return out;
  },
};

// ---------- missing-semester (Jekyll) ----------

const missingSemester: Adapter = {
  siteBase: 'https://missing.csail.mit.edu/',
  toc: (_src, root) => {
    const top: TocSpec[] = [{ path: 'index.md' }, { path: 'about.md' }];
    // Course years (`_2026`, `_2020`, …), newest first.
    const dirs = fs
      .readdirSync(root)
      .filter((d) => /^_\d{4}$/.test(d))
      .sort()
      .reverse();
    for (const d of dirs) {
      const lectures = listFiles(root, d, /\.md$/)
        .map((rel) => ({ rel, fm: frontmatter(readIn(root, rel) ?? '') }))
        .filter((l) => l.fm.phony !== 'true' && l.fm.ready !== 'false')
        .sort((a, b) => collator.compare(`${a.fm.date ?? ''} ${(a.fm.order ?? '').padStart(3, '0')}`, `${b.fm.date ?? ''} ${(b.fm.order ?? '').padStart(3, '0')}`));
      const yearTitle = frontmatter(readIn(root, `${d}/index.md`) ?? '').title ?? `${d.slice(1)} lectures`;
      top.push({ title: yearTitle, children: lectures.map((l) => ({ title: l.fm.title, path: l.rel })) });
    }
    return top;
  },
  // Jekyll/Liquid template tags are not content; `/2019/files/...` lives under `/_2019/files/...` in the repo.
  preprocess: (text) =>
    text
      .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '')
      .replace(/\{%-?[\s\S]*?-?%\}/g, '')
      .replace(/\{\{[^}\n]*\}\}/g, '')
      .replace(/(\bsrc\s*=\s*["']|\]\(\s*)\/?(\d{4})\/files\//g, '$1/_$2/files/'),
  urlToPath: (u) => {
    if (u.hostname !== 'missing.csail.mit.edu') return null;
    const p = u.pathname.replace(/\/$/, '');
    if (!p) return 'index.md';
    const y = p.match(/^\/(\d{4})\/([\w-]+)$/);
    if (y) return `_${y[1]}/${y[2]}.md`;
    if (/^\/(\d{4})$/.test(p)) return null;
    return `${p.slice(1)}.md`;
  },
};

// ---------- developer-roadmap ----------

const developerRoadmap: Adapter = {
  toc: (_src, root) => roadmapToc(root),
  // `[@article@Title](url)` resource links: drop the type marker; fix upstream mojibake dashes.
  preprocess: (text) =>
    text
      .replace(/\[@[\w-]+@([^\]]*)\]\(/g, '[$1](')
      .replace(/â€“/g, '–')
      .replace(/â€”/g, '—')
      .replace(/â€™/g, '’'),
};

function roadmapToc(root: string): TocSpec[] {
  const dirs = listFiles(root, 'roadmaps', /\.md$/)
    .filter((p) => {
      if (!/^roadmaps\/[^/]+\/content\//.test(p)) return false;
      const raw = readIn(root, p) ?? '';
      const body = stripFrontmatter(raw).replace(/^#+\s+.*$/gm, '').trim();
      return (body.match(/[A-Za-z0-9]+/g) ?? []).length >= 5;
    })
    .reduce((m, p) => m.set(p.split('/')[1]!, [...(m.get(p.split('/')[1]!) ?? []), p]), new Map<string, string[]>());
  return [...dirs.keys()]
    .sort(collator.compare)
    .map((name) => ({ title: prettyName(name), children: dirs.get(name)!.sort(collator.compare).map((p) => ({ path: p })) }));
}

// ---------- Sphinx (rST) ----------

const SPHINX_SKIP = new Set(['README.rst', 'latest.rst', 'foreword_1e.rst']);

function sphinxToc(root: string, index: string): TocSpec[] | null {
  const seen = new Set<string>();
  const entries = (rel: string, depth: number): TocSpec[] => {
    const text = readIn(root, rel);
    if (!text || depth > 4) return [];
    const dir = path.posix.dirname(rel);
    const out: TocSpec[] = [];
    for (const m of text.matchAll(/^\.\. toctree::[^\n]*\n((?:[ \t]+[^\n]*\n|[ \t]*\n)*)/gm)) {
      let caption: string | undefined;
      const specs: TocSpec[] = [];
      for (const raw of m[1]!.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const opt = line.match(/^:(\w+):\s*(.*)$/);
        if (opt) {
          if (opt[1] === 'caption') caption = opt[2];
          continue;
        }
        const e = line.match(/^(.*?)\s*<([^>]+)>$/);
        const target = (e ? e[2]! : line).replace(/\.rst$/, '');
        if (/^https?:/.test(target) || target.includes('*')) continue;
        const p = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, `${target}.rst`));
        if (SPHINX_SKIP.has(p) || seen.has(p) || !fileIn(root, p)) continue;
        seen.add(p);
        specs.push({ title: e?.[1] || undefined, path: p, children: entries(p, depth + 1) });
      }
      if (caption) out.push({ title: caption, children: specs });
      else out.push(...specs);
    }
    return out;
  };
  if (!fileIn(root, index)) return null;
  seen.add(index);
  const idxText = (readIn(root, index) ?? '').replace(/^\.\.\s+toctree::[\s\S]*/m, '').replace(/^\.\.[^\n]*(?:\n[ \t]+[^\n]*)*/gm, '');
  const idxWords = (idxText.match(/[A-Za-z0-9]+/g) ?? []).length;
  const kids = entries(index, 0);
  return idxWords >= 30 ? [{ path: index }, ...kids] : kids;
}

/** Collects `.. _label:` and `:name:` targets across rST files so cross-chapter refs resolve cleanly. */
function sphinxAnchors(root: string, index: string): Map<string, AnchorTarget> {
  const out = new Map<string, AnchorTarget>();
  for (const rel of flatPaths(sphinxToc(root, index) ?? [])) {
    const text = readIn(root, rel) ?? '';
    for (const m of text.matchAll(/^\s*\.\.\s+_([^:]+):\s*$/gm)) {
      const id = m[1]!.trim().replace(/\s+/g, '-').toLowerCase();
      if (!out.has(id)) out.set(id, { path: rel, id, title: m[1]!.trim() });
    }
    for (const m of text.matchAll(/^\s*:name:\s*(\S+)\s*$/gm)) {
      const id = m[1]!.trim().toLowerCase();
      if (!out.has(id)) out.set(id, { path: rel, id, title: m[1]!.trim() });
    }
  }
  return out;
}

// ---------- htmlbook (underactuated, manipulation) ----------

function htmlbook(host: string): Adapter {
  return {
    toc: (_src, root) => {
      const text = readIn(root, 'book/chapters.json');
      if (!text) return null;
      const cfg = JSON.parse(text) as { chapter_ids?: string[]; parts?: Record<string, string> };
      const top: TocSpec[] = [];
      let group: TocSpec | null = null;
      for (const id of cfg.chapter_ids ?? []) {
        if (cfg.parts?.[id]) top.push((group = { title: cfg.parts[id], children: [] }));
        // Every page's first <h1> is the book title; the chapter's own title opens <chapter>.
        const h1 = readIn(root, `book/${id}.html`)?.match(/<chapter\b[^>]*>\s*<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
        (group ? group.children! : top).push({ path: `book/${id}.html`, ...(h1 ? { title: stripTags(h1) } : {}) });
      }
      return top;
    },
    html: { main: ['chapter', 'body'], drop: ['div[data-type=titlepage]', 'table:has(.previous_chapter)', '.notebook_link', '#debug_window', 'nav'], math: true, nestedH1: true },
    urlToPath: (u) => (u.hostname === host ? `book${u.pathname.replace(/\/$/, '/index.html')}` : null),
    assetUrl: (src) => (/^(?:data|figures)\//.test(src) ? `https://${host}/${src}` : null),
  };
}

// ---------- linux-insides ----------

const linuxInsides: Adapter = {
  toc: (_src, root) => {
    const text = readIn(root, 'SUMMARY.md');
    return text ? listToc(text.replace(/^#.*$/m, ''), '') : null;
  },
};

// ---------- bytebytego-system-design-101 ----------

function parseYamlFrontmatter(text: string): Record<string, unknown> {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  try {
    return (YAML.parse(m[1]!, { logLevel: 'silent' }) as Record<string, unknown> | null) ?? {};
  } catch {
    return {};
  }
}

const bytebytego: Adapter = {
  toc: (_src, root) => {
    const catFiles = listFiles(root, 'data/categories', /\.md$/);
    const guideFiles = listFiles(root, 'data/guides', /\.md$/);
    if (!catFiles.length || !guideFiles.length) return null;

    const cats = new Map<string, { slug: string; title: string; path: string; sort: number; children: TocSpec[] }>();
    for (const rel of catFiles) {
      const slug = path.posix.basename(rel, '.md');
      const fm = parseYamlFrontmatter(readIn(root, rel) ?? '');
      const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : prettyName(slug);
      const sort = Number(fm.sort ?? 999);
      cats.set(slug, { slug, title, path: rel, sort: Number.isFinite(sort) ? sort : 999, children: [] });
    }

    const other: TocSpec[] = [];
    for (const rel of guideFiles.sort(collator.compare)) {
      const fm = parseYamlFrontmatter(readIn(root, rel) ?? '');
      if (fm.draft === true) continue;
      const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : undefined;
      const arr = Array.isArray(fm.categories) ? fm.categories : typeof fm.categories === 'string' ? [fm.categories] : [];
      const catSlug = typeof arr[0] === 'string' ? arr[0].trim() : '';
      const spec: TocSpec = { path: rel, ...(title ? { title } : {}) };
      const cat = catSlug ? cats.get(catSlug) : undefined;
      if (cat) cat.children.push(spec);
      else other.push(spec);
    }

    const specs: TocSpec[] = [...cats.values()]
      .filter((c) => c.children.length > 0)
      .sort((a, b) => a.sort - b.sort || collator.compare(a.title, b.title))
      .map((c) => ({ title: c.title, path: c.path, children: c.children }));
    if (other.length) specs.push({ title: 'Additional Guides', children: other });
    return specs;
  },
  urlToPath: (u, root) => {
    if (u.hostname.replace(/^www\./, '') !== 'bytebytego.com') return null;
    const m = u.pathname.match(/^\/guides\/([^/]+)\/?$/);
    return m ? firstFile(root, [`data/guides/${m[1]}.md`]) : null;
  },
};

// ---------- algorithmica (Hugo) ----------

const algoImgCache = new Map<string, Map<string, string>>();

function algoImages(root: string): Map<string, string> {
  let map = algoImgCache.get(root);
  if (!map) {
    map = new Map<string, string>();
    for (const rel of listFiles(root, 'content/english/hpc', /\.(png|jpe?g|gif|svg|webp)$/i)) {
      const base = path.posix.basename(rel);
      if (!map.has(base)) map.set(base, rel);
    }
    algoImgCache.set(root, map);
  }
  return map;
}

const algorithmica: Adapter = {
  toc: (_src, root) => {
    const base = 'content/english';
    const files = listFiles(root, base, /\.md$/);
    if (!files.length) return null;

    interface Node {
      slug: string;
      weight: number;
      title?: string;
      path?: string;
      dirs: Map<string, Node>;
      leaves: { weight: number; title?: string; path: string }[];
    }
    const rootNode: Node = { slug: '', weight: 0, dirs: new Map(), leaves: [] };

    for (const rel of files) {
      const inner = rel.slice(`${base}/`.length);
      const parts = inner.split('/');
      const name = parts.pop()!;
      let cur = rootNode;
      for (const d of parts) {
        let next = cur.dirs.get(d);
        if (!next) cur.dirs.set(d, (next = { slug: d, weight: 9999, dirs: new Map(), leaves: [] }));
        cur = next;
      }
      const raw = readIn(root, rel) ?? '';
      const fm = parseYamlFrontmatter(raw);
      const weight = Number(fm.weight ?? 9999);
      const w = Number.isFinite(weight) ? weight : 9999;
      const title = typeof fm.title === 'string' && fm.title.trim() ? fm.title.trim() : undefined;
      const proseWords = (stripFrontmatter(raw).replace(/\{\{[<%]\/?[\s\S]*?[>%]\}\}/g, '').match(/[A-Za-z0-9]+/g) ?? []).length;
      if (name === '_index.md') {
        if (cur !== rootNode) {
          if (proseWords >= 12) cur.path = rel;
          if (title) cur.title = title;
          cur.weight = w;
        }
      } else if (proseWords >= 15) {
        cur.leaves.push({ weight: w, title, path: rel });
      }
    }

    const toSpecs = (n: Node): TocSpec[] => {
      const items: { weight: number; label: string; spec: TocSpec }[] = [];
      for (const sub of n.dirs.values()) {
        const children = toSpecs(sub);
        if (!sub.path && !children.length) continue;
        const label = sub.title ?? prettyName(sub.slug);
        items.push({ weight: sub.weight, label, spec: { title: label, ...(sub.path ? { path: sub.path } : {}), children } });
      }
      for (const leaf of n.leaves) {
        const label = leaf.title ?? path.posix.basename(leaf.path, '.md');
        items.push({ weight: leaf.weight, label, spec: { ...(leaf.title ? { title: leaf.title } : {}), path: leaf.path } });
      }
      items.sort((a, b) => a.weight - b.weight || collator.compare(a.label, b.label));
      return items.map((x) => x.spec);
    };

    const specs = toSpecs(rootNode);
    const rootIdx = `${base}/_index.md`;
    if (fileIn(root, rootIdx) && (readIn(root, rootIdx)?.replace(/^---\r?\n[\s\S]*?\r?\n---/, '').trim() ?? '')) {
      specs.unshift({ path: rootIdx });
    }
    return specs;
  },
  preprocess: (text, info) => {
    const stripped = text.replace(/\{\{[<%]\/?[\s\S]*?[>%]\}\}/g, '').replace(/\n{3,}/g, '\n\n');
    const sub = info.file.startsWith('content/english/') ? info.file.slice('content/english'.length) : '';
    const hugoBase = path.posix.basename(info.file) === '_index.md' ? path.posix.dirname(sub) : sub.replace(/\.md$/i, '');
    const resolveAlgo = (raw: string): string | null => {
      if (!raw || /^(?:https?:|mailto:|tel:|data:|#)/i.test(raw)) return null;
      const hashAt = raw.indexOf('#');
      const hash = hashAt === -1 ? '' : raw.slice(hashAt);
      const clean = (hashAt === -1 ? raw : raw.slice(0, hashAt)).replace(/\?.*$/, '');
      if (!clean) return null;
      const cands: string[] = [];
      try {
        const u = new URL(clean, `https://en.algorithmica.org${hugoBase.replace(/\/?$/, '/')}`).pathname.replace(/^\/+|\/+$/g, '');
        if (u) cands.push(`content/english/${u}`, `content/english/${u}.md`, `content/english/${u}/_index.md`, `static/${u}`);
      } catch {}
      const up = clean.replace(/^(?:\.\.\/)+/, '').replace(/^\/+|\/+$/g, '');
      if (up) cands.push(`content/english/${up}`, `content/english/${up}.md`, `content/english/${up}/_index.md`, `static/${up}`);
      let hit = firstFile(info.root, cands);
      if (!hit && /\.(png|jpe?g|gif|svg|webp)$/i.test(clean)) hit = algoImages(info.root).get(path.posix.basename(clean)) ?? null;
      return hit ? `/${hit}${hash}` : null;
    };
    return mapProse(stripped, (prose) =>
      prose.replace(/(!?\[[^\]]*\]\()([^)\s]+)([ \t][^)]*)?\)/g, (all, pre: string, url: string, tail = '') => {
        const mapped = resolveAlgo(url);
        return mapped ? `${pre}${mapped}${tail})` : all;
      }),
    );
  },
};

// ---------- db-tutorial ----------

const dbTutorial: Adapter = {
  toc: (_src, root) => {
    const parts = listFiles(root, '_parts', /\.md$/)
      .filter((p) => !/\/part15\.md$/i.test(p))
      .sort(collator.compare);
    return parts.length ? parts.map((p) => ({ path: p })) : null;
  },
  preprocess: (text) =>
    mapProse(text, (prose) =>
      prose
        .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '')
        .replace(/\{%-?\s*include\s+image\.html\s+([^%]*?)-?%\}/g, (_, attrs: string) => {
          const url = attrs.match(/url="([^"]+)"/)?.[1];
          const desc = attrs.match(/description="([^"]*)"/)?.[1] ?? '';
          return url ? `![${desc}](/${url.replace(/^\/+/, '')})` : '';
        })
        .replace(/\{\{\s*site\.url\s*\}\}\{\{\s*site\.baseurl\s*\}\}\//g, '/')
        .replace(/\{%-?[\s\S]*?-?%\}/g, '')
        .replace(/\{\{-?[\s\S]*?-?\}\}/g, ''),
    ),
};

// ---------- go-perfbook ----------

const goPerfbook: Adapter = {
  toc: (_src, root) => (fileIn(root, 'performance.md') ? [{ path: 'performance.md' }] : null),
};

// ---------- Beej's Guides ----------

const beejAdapter: Adapter = {
  toc: (_src, root) => {
    const files = listFiles(root, 'src', /_part_\d+.*\.md$/)
      .filter((p) => !/0000|attic/i.test(p))
      .sort(collator.compare);
    return files.length ? files.map((p) => ({ path: p })) : null;
  },
  preprocess: (text, info) => {
    const dir = path.posix.dirname(info.file);
    return mapProse(text, (prose) =>
      prose
        .replace(/\[nh\[([^\]\n]+)\]\]/g, '$1')
        .replace(/\[i\[[^\]]*\](?:[^\]\n]*)?\][ \t]*/g, '')
        .replace(/\[fl(?:x|m|bg)\[([^|\]]+)\|[^\]]*\]\]/g, '$1')
        .replace(/\[flw\[([^|\]]+)\|([^\]]+)\]\]/g, (_, label: string, page: string) => `[${label}](https://en.wikipedia.org/wiki/${encodeURIComponent(page.replace(/ /g, '_'))})`)
        .replace(/\[flrfc\[([^|\]]+)\|(\d+)\]\]/g, '[$1](https://datatracker.ietf.org/doc/html/rfc$2)')
        .replace(/\[fl\[([^|\]]+)\|([^\]]+)\]\]/g, '[$1]($2)')
        .replace(/(!\[[^\]]*\]\()([^)\s]+\.pdf)([^)]*\))/gi, (all, pre: string, img: string, rest: string) => {
          const svg = img.replace(/\.pdf$/i, '.svg');
          const candidate = dir === '.' ? svg : `${dir}/${svg}`;
          return fileIn(info.root, candidate) ? `${pre}${svg}${rest}` : all;
        }),
    );
  },
};

// ---------- Eloquent JavaScript ----------

function eloquentChapters(root: string): Map<string, { file: string; num: string }> {
  const out = new Map<string, { file: string; num: string }>();
  for (const rel of listFiles(root, '', /^\d{2}_\w+\.md$/)) {
    const m = rel.match(/^(\d{2})_(\w+)\.md$/);
    if (m) out.set(m[2]!, { file: rel, num: String(Number(m[1])) });
  }
  return out;
}

function ejFilterBlocks(text: string): string {
  const out: string[] = [];
  const stack: boolean[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const open = line.match(/^\{\{if\s+([\w-]+)\s*$/);
    if (open) {
      stack.push(/^(?:book|html)$/i.test(open[1]!));
      continue;
    }
    if (/^\s*if\}\}\s*$/.test(line)) {
      if (stack.length) stack.pop();
      else out.push(line);
      continue;
    }
    if (stack.every(Boolean)) out.push(line);
  }
  return out.join('\n');
}

function ejTables(prose: string): string {
  const lines = prose.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\|[^\n]*\|/.test(lines[i]!)) {
      out.push(lines[i]!);
      continue;
    }
    const rows: string[] = [];
    while (i < lines.length && /^\|/.test(lines[i]!)) rows.push(lines[i++]!);
    i--;
    const isGfm = rows.length >= 2 && /^\|(?:\s*:?-+:?\s*\|)+\s*$/.test(rows[1]!);
    if (isGfm) {
      out.push(...rows);
      continue;
    }
    const cols = Math.max(1, rows[0]!.replace(/^\|/, '').replace(/\|$/, '').split('|').length);
    out.push(`|${'  |'.repeat(cols)}`, `|${' --- |'.repeat(cols)}`, ...rows);
  }
  return out.join('\n');
}

const ejChapCache = new Map<string, Map<string, { file: string; num: string }>>();
const eloquentJs: Adapter = {
  toc: (_src, root) => {
    const files = listFiles(root, '', /^\d{2}_\w+\.md$/).sort(collator.compare);
    return files.length ? files.map((p) => ({ path: p })) : null;
  },
  preprocess: (text, info) => {
    let chaps = ejChapCache.get(info.root);
    if (!chaps) ejChapCache.set(info.root, (chaps = eloquentChapters(info.root)));
    const filtered = ejFilterBlocks(text)
      .replace(/^\{\{hint[ \t]*$/gm, '<details>\n<summary>Display hints</summary>\n')
      .replace(/^[ \t]*hint\}\}[ \t]*$/gm, '\n</details>');
    const body = mapProse(
      filtered,
      (prose) => {
        let p = prose
          .replace(/\{\{meta\s+\{[\s\S]*?\}\}\}/g, '')
          .replace(/\{\{(?:index|indexsee|table)\s+[^\n]*\}\}/g, '')
          .replace(/\{\{id\s+([\w-]+)\}\}/g, '<a id="$1"></a>')
          .replace(/\{\{figure\s+\{([^}]*)\}\}\}/g, (_, attrs: string) => {
            const url = attrs.match(/url:\s*["']([^"']+)["']/)?.[1] ?? '';
            const alt = attrs.match(/alt:\s*["']([^"']*)["']/)?.[1] ?? '';
            return url ? `![${alt}](/${url.replace(/^\/+/, '')})` : '';
          })
          .replace(/\{\{quote(?:\s+\{([^}]*)\})?\s*\n([\s\S]*?)\nquote\}\}/g, (_, attrs: string | undefined, q: string) => {
            const author = attrs?.match(/author:\s*["']([^"']+)["']/)?.[1];
            const title = attrs?.match(/title:\s*["']([^"']+)["']/)?.[1];
            const quoted = q
              .trim()
              .split('\n')
              .map((l) => `> ${l}`)
              .join('\n');
            const attr = author ? `\n>\n> — ${author}${title ? `, *${title}*` : ''}` : '';
            return `${quoted}${attr}`;
          })
          .replace(/\{\{hint\s*\n([\s\S]*?)\nhint\}\}/g, (_, h: string) => `<details>\n<summary>Display hints</summary>\n\n${h.trim()}\n\n</details>`)
          .replace(/\(\(([^)\n]+)\)\)/g, '$1')
          .replace(/\[([^\]\n]+)\]\{keyname\}/g, '<kbd>$1</kbd>')
          .replace(/\[([^\]\n]+)\]\{[^}\n]+\}/g, '$1')
          .replace(/\[([^\]]+)\]\(([a-z_]+)(#[^)]*)?\)/g, (all, label: string, slug: string, hash = '') => {
            const target = chaps!.get(slug);
            if (!target) return all;
            return `[${label.replace(/\?/g, target.num)}](/${target.file}${hash})`;
          });
        return ejTables(p);
      },
      (block, fenceInfo) => {
        if (!fenceInfo.startsWith('{')) return block;
        if (/hidden:\s*true\b/.test(fenceInfo)) return null;
        const langM = fenceInfo.match(/lang:\s*(null|"[^"]+"|'[^']+'|[\w-]+)/);
        const rawLang = langM?.[1]?.replace(/^["']|["']$/g, '');
        const lang = rawLang === 'null' ? 'text' : (rawLang ?? 'javascript');
        const lines = block.split('\n');
        return [`\`\`\`${lang}`, ...lines.slice(1, -1), lines[lines.length - 1]].join('\n');
      },
    );
    return body;
  },
};

// ---------- Crafting Interpreters (built HTML site/) ----------

const craftingInterpreters: Adapter = {
  toc: (_src, root) => {
    const html = readIn(root, 'site/contents.html');
    const box = html?.match(/<div class="chapters">([\s\S]*?)<\/article>/i)?.[1];
    if (!box) return null;
    const out: TocSpec[] = [];
    const seen = new Set<string>();
    let curGroup: TocSpec | null = null;
    for (const m of box.matchAll(/<(h2|li)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      const tag = m[1]!.toLowerCase();
      const clsAttr = m[2]!;
      const inner = m[3]!;
      if (tag === 'h2') {
        const a = inner.match(/<a\b[^>]*href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/i);
        const cleanTitle = stripTags(inner.replace(/<span class="num">[\s\S]*?<\/span>/gi, ''));
        const rel = a && !seen.has(a[1]!) ? `site/${a[1]!}` : undefined;
        if (a && rel && fileIn(root, rel)) seen.add(a[1]!);
        curGroup = { title: cleanTitle, ...(rel && fileIn(root, rel) ? { path: rel } : {}), children: [] };
        out.push(curGroup);
      } else if (!/\bdesign-note\b/.test(clsAttr)) {
        const a = inner.match(/<a\b[^>]*href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/i);
        if (!a || seen.has(a[1]!)) continue;
        const rel = `site/${a[1]!}`;
        if (!fileIn(root, rel)) continue;
        seen.add(a[1]!);
        const spec: TocSpec = { title: stripTags(a[2]!), path: rel };
        if (curGroup) curGroup.children!.push(spec);
        else out.push(spec);
      }
    }
    return out.length ? out : null;
  },
  html: { main: ['article', 'body'], drop: ['nav', 'header', 'footer', '.prev-next', '.sign-up', '#expand-nav', '.scrim'] },
};

// ---------- SICP (Texinfo XHTML) ----------

const SICP_SKIP = new Set(['UTF.xhtml', 'Colophon.xhtml', 'Term-Index.xhtml', 'Dedication.xhtml', 'Acknowledgments.xhtml', 'Exercises.xhtml', 'Figures.xhtml']);

const sicp: Adapter = {
  toc: (_src, root) => {
    const html = readIn(root, 'html/index.xhtml');
    const sec = html?.match(/id="SEC_Contents"[\s\S]*?<div class="contents">\s*([\s\S]*?)<\/div>/i)?.[1];
    if (!sec) return null;
    const seen = new Set<string>();
    const convUl = (ulHtml: string): TocSpec[] => {
      const items: TocSpec[] = [];
      let i = 0;
      while (i < ulHtml.length) {
        const start = ulHtml.indexOf('<li', i);
        if (start === -1) break;
        let depth = 0;
        let pos = start;
        let close = -1;
        while (pos < ulHtml.length) {
          const nextOpen = ulHtml.indexOf('<li', pos + 3);
          const nextClose = ulHtml.indexOf('</li>', pos);
          if (nextClose === -1) break;
          if (nextOpen !== -1 && nextOpen < nextClose) {
            depth++;
            pos = nextOpen + 3;
          } else {
            if (depth === 0) {
              close = nextClose;
              break;
            }
            depth--;
            pos = nextClose + 5;
          }
        }
        if (close === -1) break;
        const inner = ulHtml.slice(start, close);
        i = close + 5;
        const a = inner.match(/<a\b[^>]*href="([^"#]+)(?:#[^"]*)?"[^>]*>([\s\S]*?)<\/a>/i);
        const subAt = inner.indexOf('<ul');
        const kids = subAt !== -1 ? convUl(inner.slice(subAt)) : [];
        if (!a || SICP_SKIP.has(a[1]!) || seen.has(a[1]!)) continue;
        const rel = `html/${a[1]!}`;
        if (!fileIn(root, rel)) continue;
        seen.add(a[1]!);
        items.push({ title: stripTags(a[2]!), path: rel, ...(kids.length ? { children: kids } : {}) });
      }
      return items;
    };
    const top = convUl(sec);
    return top.length ? top : null;
  },
  html: { main: ['section', 'body'], drop: ['nav', '.jump', '.shortcontents', '.contents'], math: true, promoteFirstHeading: true },
};

// ---------- How to Scale Your Model (scaling-book) ----------

const scalingBook: Adapter = {
  toc: (_src, root) => {
    const raw = readIn(root, 'dropdown.md');
    const fm = raw?.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
    if (!fm) return null;
    try {
      const y = YAML.parse(fm, { logLevel: 'silent' }) as { children?: { title?: string; permalink?: string }[] } | null;
      const out: TocSpec[] = [];
      for (const c of y?.children ?? []) {
        const link = c.permalink?.replace(/^\/+|\/+$/g, '') ?? '';
        if (!link) continue;
        const rel = `${link === 'index' ? 'index' : link}.md`;
        if (fileIn(root, rel)) out.push({ ...(c.title ? { title: c.title } : {}), path: rel });
      }
      return out.length ? out : null;
    } catch {
      return null;
    }
  },
  preprocess: (text) => {
    const pre = text
      .replace(/\{%-?\s*(?:raw|endraw)\s*-?%\}/g, '')
      .replace(/\{%\s*details\s+(.*?)\s*%\}/g, '\n\n<details><summary>$1</summary>\n\n')
      .replace(/\{%\s*enddetails\s*%\}/g, '\n\n</details>\n\n');
    return mapProse(pre, (prose) =>
      prose
        .replace(/\{%\s*include\s+figure\.liquid\s+([\s\S]*?)%\}/g, (_, attrStr: string) => {
          const attrs: Record<string, string> = {};
          for (const m of attrStr.matchAll(/(\w+)\s*=\s*(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)')/g)) {
            attrs[m[1]!] = (m[2] ?? m[3] ?? '').replace(/\\(["'])/g, '$1');
          }
          const src = (attrs.path ?? '').replace(/^\/+/, '');
          if (!src) return '';
          const alt = (attrs.alt ?? '').replace(/"/g, '&quot;');
          const cap = attrs.caption ? `\n\n<figcaption>\n\n${attrs.caption}\n\n</figcaption>\n\n` : '';
          return `\n\n<figure>\n\n<img src="/${src}" alt="${alt}" />${cap}</figure>\n\n`;
        })
        .replace(/<d-cite[^>]*key\s*=\s*["']([^"']+)["'][^>]*>\s*<\/d-cite>/gi, '[$1]')
        .replace(/\{%\s*cite\s+([^%]+?)\s*%\}/g, '[$1]')
        .replace(/\{%[\s\S]*?%\}/g, ''),
    );
  },
};

// ---------- Annotated Paper Implementations (literate labml_nn/*.py) ----------

function docToPyPath(file: string): string | null {
  if (!file.startsWith('docs/') || !file.endsWith('.html')) return null;
  const sub = file.slice('docs/'.length);
  return 'labml_nn/' + (sub === 'index.html' ? '__init__.py' : sub.endsWith('/index.html') ? sub.replace(/\/index\.html$/, '/__init__.py') : sub.replace(/\.html$/, '.py'));
}

function pyToMarkdown(pyText: string): string {
  const lines = pyText.replace(/\r\n?/g, '\n').split('\n');
  const sections: string[] = [];
  let codeBuf: string[] = [];
  let fmBlock = '';

  const flushCode = () => {
    while (codeBuf.length && !codeBuf[0]!.trim()) codeBuf.shift();
    while (codeBuf.length && !codeBuf[codeBuf.length - 1]!.trim()) codeBuf.pop();
    if (codeBuf.length) sections.push(`\`\`\`python\n${codeBuf.join('\n')}\n\`\`\``);
    codeBuf = [];
  };
  const dedent = (ls: string[]) => {
    const ind = Math.min(...ls.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
    return Number.isFinite(ind) ? ls.map((l) => l.slice(ind)) : ls;
  };
  const cleanDoc = (rawDoc: string, isFirst: boolean): string => {
    let d = rawDoc;
    if (isFirst) {
      const fm = d.match(/^\s*---\n([\s\S]*?)\n---\s*(?:\n|$)/);
      if (fm) {
        fmBlock = `---\n${fm[1]}\n---\n\n`;
        d = d.slice(fm[0].length);
      }
      d = d.replace(/\n## Translations\n[\s\S]*?(?=\n## )/, '\n');
    }
    return d.trim();
  };

  let i = 0;
  let firstDoc = true;
  while (i < lines.length) {
    const line = lines[i]!;
    const open = line.match(/^[ \t]*r?("""|''')/);
    if (open) {
      const q = open[1]!;
      const rest = line.slice(open[0].length);
      const sameEnd = rest.indexOf(q);
      flushCode();
      if (sameEnd !== -1) {
        const body = cleanDoc(rest.slice(0, sameEnd), firstDoc);
        firstDoc = false;
        if (body) sections.push(body);
        i++;
        continue;
      }
      const docLines = [rest];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        const endAt = cur.indexOf(q);
        if (endAt !== -1) {
          docLines.push(cur.slice(0, endAt));
          i++;
          break;
        }
        docLines.push(cur);
        i++;
      }
      const body = cleanDoc(dedent(docLines).join('\n'), firstDoc);
      firstDoc = false;
      if (body) sections.push(body);
      continue;
    }
    if (/^[ \t]*#(?!\s*(?:type:|noqa|pylint|pragma|!))/.test(line)) {
      const comments: string[] = [];
      while (i < lines.length && /^[ \t]*#(?!\s*(?:type:|noqa|pylint|pragma))/.test(lines[i]!)) {
        comments.push(lines[i]!.replace(/^[ \t]*#[ \t]?/, ''));
        i++;
      }
      const text = comments.join('\n').trim();
      if (text) {
        flushCode();
        sections.push(text);
      }
      continue;
    }
    codeBuf.push(line);
    i++;
  }
  flushCode();
  return fmBlock + sections.join('\n\n') + '\n';
}

const annotatedPaperImplementations: Adapter = {
  toc: (_src, root) => {
    const pyInit = readIn(root, 'labml_nn/__init__.py');
    const m = pyInit?.match(/"""([\s\S]*?)"""/);
    if (!m) return null;
    const tocBody = m[1]!.replace(/^[\s\S]*?\n## Paper Implementations\b/, '');
    const out: TocSpec[] = [];
    const seen = new Set<string>();
    let curGroup: TocSpec | null = null;
    for (const line of tocBody.split(/\r?\n/)) {
      const h = line.match(/^#{2,4}\s+(?:\S+\s+)?\[([^\]]+)\]\(([^)]+\.html)\)/);
      if (h) {
        const title = h[1]!.replace(/\*\*/g, '').trim();
        const rel = `docs/${h[2]!}`;
        const pyRel = docToPyPath(rel);
        const pyContent = pyRel ? readIn(root, pyRel) : null;
        const pyProse = pyContent ? stripFrontmatter(pyToMarkdown(pyContent)).replace(/^#+\s+.*$/gm, '').trim() : '';
        const valid = !!(pyRel && pyContent && (pyProse.match(/[A-Za-z0-9]+/g) ?? []).length >= 12 && fileIn(root, rel) && !seen.has(rel));
        if (valid) seen.add(rel);
        curGroup = { title, ...(valid ? { path: rel } : {}), children: [] };
        out.push(curGroup);
        continue;
      }
      const l = line.match(/^(\s*)[*-]\s+\[([^\]]+)\]\(([^)]+\.html)\)/);
      if (l) {
        const title = l[2]!.trim();
        const rel = `docs/${l[3]!}`;
        const pyRel = docToPyPath(rel);
        if (!pyRel || !fileIn(root, pyRel) || !fileIn(root, rel) || seen.has(rel)) continue;
        seen.add(rel);
        const node: TocSpec = { title, path: rel };
        if (curGroup) curGroup.children!.push(node);
        else out.push(node);
      }
    }
    return out.filter((g) => g.path || g.children?.length);
  },
  loadMarkdown: (_src, file, root) => {
    const pyRel = docToPyPath(file);
    const py = pyRel ? readIn(root, pyRel) : null;
    return py ? pyToMarkdown(py) : null;
  },
  preprocess: (text) =>
    text.replace(/(\]\()([^)\s#?]+\.html)(#[^)]*)?\)/g, (all, pre: string, href: string, hash = '') => (href.startsWith('http') || href.startsWith('/') ? all : `${pre}${href}${hash})`)),
};

// ---------- AOSA: 500 Lines or Less ----------

const AOSA_CHAPTERS = [
  'blockcode',
  'ci',
  'cluster',
  'contingent',
  'crawler',
  'dagoba',
  'data-store',
  'event-web-framework',
  'flow-shop',
  'functionalDB',
  'image-filters',
  'interpreter',
  'modeller',
  'objmodel',
  'ocr',
  'pedometer',
  'same-origin-policy',
  'sampler',
  'spreadsheet',
  'static-analysis',
  'template-engine',
  'web-server',
];

const aosa500Lines: Adapter = {
  toc: (_src, root) => {
    const specs: TocSpec[] = [];
    if (fileIn(root, 'minutiae/html/introduction.md')) specs.push({ title: 'Introduction', path: 'minutiae/html/introduction.md' });
    for (const d of AOSA_CHAPTERS) {
      const rel = `${d}/${d}.markdown`;
      const text = readIn(root, rel);
      if (!text) continue;
      const title = text.match(/^title:\s*(.+)$/m)?.[1]?.trim() ?? prettyName(d);
      specs.push({ title, path: rel });
    }
    return specs.length ? specs : null;
  },
  preprocess: (text, info) => {
    let out = text
      .replace(/^(?:title|author):[^\n]*\r?\n/gim, '')
      .replace(/<latex>[\s\S]*?<\/latex>/gi, '')
      .replace(/<\/?markdown>/gi, '');
    if (info.file === 'minutiae/html/introduction.md') out = out.replace(/\n+## Contributors[\s\S]*$/i, '');
    return mapProse(out, (prose) =>
      prose
        .replace(/\\aosafigure(?:\[[^\]]*\])?\{([^}]*)\}\{([^}]*)\}\{([^}]*)\}/g, (_, src: string, cap: string, id: string) => `<a id="${id}"></a>\n\n![${cap}](${src} "${cap.replace(/"/g, '&quot;')}")`)
        .replace(/\\aosafigref\{([^}]*)\}/g, '[Figure](#$1)')
        .replace(/\\aosasecref\{([^}]*)\}/g, '[Section](#$1)')
        .replace(/\\aosachapref\{([^}]*)\}/g, 'that chapter')
        .replace(/\\aosatblref\{([^}]*)\}/g, 'Table')
        .replace(/\\label\{([^}]*)\}/g, '<a id="$1"></a>')
        .replace(/\\cite\{([^}]*)\}/g, '[$1]'),
    );
  },
};

// ---------- distsysbook ----------

const DIST_MAP: Record<string, string> = {
  intro: '/input/1_intro.md',
  abstractions: '/input/2_abstractions.md',
  time: '/input/3_time.md',
  replication: '/input/4_replication.md',
  eventual: '/input/5_eventual.md',
  appendix: '/input/6_appendix.md',
};

const distsysbook: Adapter = {
  toc: (_src, root) => {
    const files = listFiles(root, 'input', /^\d+_.*\.md$/).sort(collator.compare);
    return files.length
      ? files.map((p) => {
          const n = p.match(/\/(\d+)_/)?.[1] ?? '';
          const rawTitle = (readIn(root, p) ?? '').replace(/%chapter_number%/g, n);
          const title = markdownTitle(rawTitle) ?? undefined;
          return { path: p, ...(title ? { title } : {}) };
        })
      : null;
  },
  preprocess: (text, info) => {
    const n = info.file.match(/\/(\d+)_/)?.[1] ?? '';
    return mapProse(text, (prose) =>
      prose
        .replace(/%chapter_number%/g, n)
        .replace(/I hope you like it! If you want to say thanks[\s\S]*?(?=\n---|\n#)/i, '')
        .replace(/(\]\()(?:\.\/)?images\//g, '$1/output/images/')
        .replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])(?:\.\/)?images\//gi, '$1/output/images/')
        .replace(/(\]\()(intro|abstractions|time|replication|eventual|appendix)\.html(#[^)]*)?\)/g, (_, pre: string, slug: string, hash = '') => `${pre}${DIST_MAP[slug]}${hash})`),
    );
  },
};

// ---------- GitBook SUMMARY.md helper ----------

function gitbookToc(root: string, skip: Set<string>): TocSpec[] | null {
  const text = readIn(root, 'SUMMARY.md');
  if (!text) return null;
  const top: TocSpec[] = [];
  let section: TocSpec | null = null;
  const stack: { indent: number; node: TocSpec }[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const h = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (h) {
      stack.length = 0;
      section = { title: h[1]!.trim(), children: [] };
      top.push(section);
      continue;
    }
    const m = line.match(/^(\s*)[*-]\s+\[([^\]]+)\]\(([^)]+)\)\s*$/);
    if (!m) continue;
    const rel = m[3]!.trim().replace(/^\/+/, '').replace(/#.*$/, '');
    if (skip.has(rel) || !fileIn(root, rel)) continue;
    const raw = readIn(root, rel) ?? '';
    const words = (stripFrontmatter(raw).replace(/```[\s\S]*?```/g, '').match(/[A-Za-z0-9]+/g) ?? []).length;
    const indent = m[1]!.replace(/\t/g, '    ').length;
    while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
    const node: TocSpec = { title: m[2]!.trim(), ...(words >= 15 ? { path: rel } : {}), children: [] };
    if (stack.length) stack[stack.length - 1]!.node.children!.push(node);
    else if (section) section.children!.push(node);
    else top.push(node);
    stack.push({ indent, node });
  }
  const prune = (nodes: TocSpec[]): TocSpec[] =>
    nodes.flatMap((n): TocSpec[] => {
      const children = n.children?.length ? prune(n.children) : [];
      if (!n.path && !children.length) return [];
      return [{ ...(n.title ? { title: n.title } : {}), ...(n.path ? { path: n.path } : {}), ...(children.length ? { children } : {}) }];
    });
  const cleaned = prune(top);
  return cleaned.length ? cleaned : null;
}

// ---------- made-with-ml & udlbook-notebooks & cs231n-notes ----------

const madeWithMl: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'README.md')) out.push({ path: 'README.md', title: 'Overview' });
    if (fileIn(root, 'notebooks/madewithml.ipynb')) out.push({ path: 'notebooks/madewithml.ipynb', title: 'End-to-End MLOps Notebook' });
    return out.length ? out : null;
  },
};

const udlbookNotebooks: Adapter = {
  toc: (_src, root) => {
    const nbs = listFiles(root, 'Notebooks', /\.ipynb$/).sort(collator.compare);
    const byChap = new Map<string, TocSpec[]>();
    for (const p of nbs) {
      const chap = p.match(/\/(Chap\d+)\//)?.[1] ?? 'Other';
      const num = chap.match(/\d+/)?.[0];
      const label = num ? `Chapter ${Number(num)}` : chap;
      byChap.set(label, [...(byChap.get(label) ?? []), { path: p }]);
    }
    const specs: TocSpec[] = [...byChap.entries()].map(([title, children]) => ({ title, children }));
    const blogs = listFiles(root, 'Blogs', /\.ipynb$/).sort(collator.compare);
    if (blogs.length) specs.push({ title: 'Additional Notebooks', children: blogs.map((p) => ({ path: p })) });
    return specs.length ? specs : null;
  },
};

const cs231nNotes: Adapter = {
  toc: (_src, root) => {
    const html = (readIn(root, 'index.html') ?? '').replace(/<!--[\s\S]*?-->/g, '');
    const specs: TocSpec[] = [];
    const seen = new Set<string>(['Readme.md']);
    let curGroup: TocSpec | null = null;
    for (const m of html.matchAll(/<div class="module-header">([\s\S]*?)<\/div>|<a\s+href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      if (m[1] !== undefined) {
        const label = stripTags(m[1]);
        if (/Assignments/i.test(label)) {
          curGroup = null;
          continue;
        }
        curGroup = { title: label, children: [] };
        specs.push(curGroup);
      } else if (curGroup) {
        const slug = m[2]!.replace(/^\/+|\/+$/g, '');
        if (!slug || /^(?:https?:|assignments)/i.test(slug)) continue;
        const cand = slug === 'setup-instructions' ? 'setup.md' : `${slug}.md`;
        if (!fileIn(root, cand) || seen.has(cand)) continue;
        seen.add(cand);
        curGroup.children!.push({ title: stripTags(m[3]!), path: cand });
      }
    }
    const rest = listFiles(root, '', /\.md$/)
      .filter((p) => !p.includes('/') && !seen.has(p) && !/^poster/i.test(p))
      .sort(collator.compare);
    if (rest.length) specs.push({ title: 'Additional Topics', children: rest.map((p) => ({ path: p })) });
    const cleaned = specs.filter((g) => g.children?.length);
    return cleaned.length ? cleaned : null;
  },
  preprocess: (text) => text.replace(/\{\{\s*site\.baseurl\s*\}\}/g, ''),
};

// ---------- awesome-low-level-design ----------

const awesomeLld: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'README.md')) out.push({ title: 'Overview & Study Guide', path: 'README.md' });
    const oop = listFiles(root, 'oop/java', /\.md$/i).sort(collator.compare);
    if (oop.length) {
      out.push({
        title: 'OOP Fundamentals',
        children: oop.map((p) => ({ title: prettyName(path.posix.basename(path.posix.dirname(p))), path: p })),
      });
    }
    const problems = listFiles(root, 'problems', /\.md$/).sort(collator.compare);
    if (problems.length) {
      out.push({ title: 'Low-Level Design Problems', children: problems.map((p) => ({ path: p })) });
    }
    return out.length ? out : null;
  },
  preprocess: (text) =>
    text
      .replace(/<p align="center">\s*<a href="https?:\/\/blog\.algomaster\.io\/?">Join Free Newsletter<\/a>\s*<\/p>/gi, '')
      .replace(/\/uml-diagrams\/class-diagrams\//g, '/class-diagrams/')
      .replace(/\btrafficsignalsystem-class-diagram\.png\b/g, 'trafficcontrolsystem-class-diagram.png')
      .replace(/\batmSystem-class-diagram\.png\b/g, 'atm-class-diagram.png'),
};

// ---------- karan-system-design & system-design-primer ----------

const karanSystemDesign: Adapter = {
  urlToPath: (u) => {
    if (u.hostname.replace(/^www\./, '') !== 'karanpratapsingh.com') return null;
    const m = u.pathname.match(/^\/courses\/system-design\/([\w-]+)\/?$/);
    return m ? `README.md#${m[1]}` : null;
  },
  preprocess: (text) =>
    text
      .replace(/^_This course is also available on my \[website\][^\r\n]*\r?\n+/m, '')
      .replace(/\[https?:\/\/karanpratapsingh\.com\/courses\/system-design\/url-shortener\]\([^)]*\)/g, '`https://example.com/system-design/url-shortener`')
      .replace(/\[https?:\/\/bit\.ly\/3I71d3o\]\([^)]*\)/g, '`https://sho.rt/3I71d3o`'),
};

const systemDesignPrimer: Adapter = {
  preprocess: (text) =>
    text
      .replace(/^\*\[English\]\(README\.md\)\s*∙[^\r\n]*\r?\n+/m, '')
      .replace(/^\*\*Help \[translate\]\(TRANSLATIONS\.md\) this guide!\*\*\r?\n+/m, ''),
};

// ---------- You Don't Know JS Yet ----------

const YDKJS_BOOKS: [string, string][] = [
  ['get-started', 'Book 1: Get Started'],
  ['scope-closures', 'Book 2: Scope & Closures'],
  ['objects-classes', 'Book 3: Objects & Classes'],
  ['types-grammar', 'Book 4: Types & Grammar'],
];

const ydkjs: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'preface.md')) out.push({ title: 'Series Preface', path: 'preface.md' });
    for (const [dir, label] of YDKJS_BOOKS) {
      const files = listFiles(root, dir, /\.md$/)
        .filter((f) => !/\/(?:README|toc)\.md$/i.test(f))
        .sort((a, b) => {
          const rank = (x: string) => {
            const n = path.posix.basename(x, '.md');
            if (n === 'foreword') return '00';
            if (n === 'preface') return '01';
            const ch = n.match(/^ch(\d+)$/);
            if (ch) return `1${ch[1]!.padStart(2, '0')}`;
            const ap = n.match(/^ap([A-Z])$/i);
            if (ap) return `2${ap[1]!.toUpperCase()}`;
            return `9_${n}`;
          };
          return collator.compare(rank(a), rank(b));
        });
      if (files.length) {
        out.push({
          title: label,
          children: files.map((f) => {
            const raw = (readIn(root, f) ?? '').replace(/^#\s+You Don't Know JS Yet[^\r\n]*\r?\n+/i, '');
            const t = markdownTitle(raw);
            return { path: f, ...(t ? { title: t } : {}) };
          }),
        });
      }
    }
    return out.length ? out : null;
  },
  preprocess: (text) => text.replace(/^#\s+You Don't Know JS Yet[^\r\n]*\r?\n+(?=#\s)/i, ''),
};

// ---------- Jupyter Book & Notebook Courses (Think Stats, Think Bayes, Think Complexity, etc.) ----------

interface JbTocPart {
  caption?: string;
  chapters?: { file?: string; title?: string }[];
}

function jbBook(dirs: string[]): Adapter {
  const findEntry = (root: string, stem: string) =>
    firstFile(
      root,
      dirs.flatMap((d) => (d ? [`${d}/${stem}.ipynb`, `${d}/${stem}.md`] : [`${stem}.ipynb`, `${stem}.md`])),
    );
  return {
    toc: (_src, root) => {
      const raw = readIn(root, 'jb/_toc.yml');
      if (!raw) return null;
      const parsed = YAML.parse(raw, { logLevel: 'silent' }) as { root?: string; parts?: JbTocPart[] } | null;
      const out: TocSpec[] = [];
      if (parsed?.root) {
        const idx = findEntry(root, parsed.root);
        if (idx) out.push({ title: 'Overview', path: idx });
      }
      for (const part of parsed?.parts ?? []) {
        const kids: TocSpec[] = [];
        for (const ch of part.chapters ?? []) {
          if (!ch.file) continue;
          const p = findEntry(root, ch.file);
          if (p) kids.push({ ...(ch.title ? { title: ch.title } : {}), path: p });
        }
        if (kids.length) out.push(part.caption ? { title: part.caption, children: kids } : { children: kids });
      }
      return out.length ? out : null;
    },
  };
}

const thinkComplexity: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    const chaps = listFiles(root, 'soln', /^chap\d+\.ipynb$/).sort(collator.compare);
    if (fileIn(root, 'soln/appAsoln.ipynb')) chaps.push('soln/appAsoln.ipynb');
    if (chaps.length) out.push({ title: 'Chapters', children: chaps.map((p) => ({ path: p })) });
    const exAll = listFiles(root, 'examples', /\.ipynb$/).sort(collator.compare);
    const exSet = new Set(exAll);
    const ex = exAll.filter((p) => !(!p.endsWith('_soln.ipynb') && exSet.has(p.replace(/\.ipynb$/, '_soln.ipynb'))));
    if (ex.length) out.push({ title: 'Case Studies & Examples', children: ex.map((p) => ({ path: p })) });
    return out.length ? out : null;
  },
};

const annotatedTransformer: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'AnnotatedTransformer.ipynb')) out.push({ title: 'The Annotated Transformer', path: 'AnnotatedTransformer.ipynb' });
    if (fileIn(root, 'README.md')) out.push({ title: 'Setup & Dependencies', path: 'README.md' });
    return out.length ? out : null;
  },
};

const islpLabs: Adapter = {
  toc: (_src, root) => {
    const labs = listFiles(root, '', /^Ch\d+-.*\.ipynb$/i)
      .filter((p) => !p.includes('/'))
      .sort(collator.compare);
    const out: TocSpec[] = labs.map((p) => {
      const ch = p.match(/^Ch(\d+)/i)?.[1];
      return { path: p, ...(ch ? { number: ch.padStart(2, '0') } : {}) };
    });
    if (fileIn(root, 'README.md')) out.push({ title: 'Setup & Overview', path: 'README.md' });
    return out.length ? out : null;
  },
};

const NNZ2H_TITLES: Record<string, string> = {
  'lectures/micrograd/micrograd_lecture_first_half_roughly.ipynb': 'Micrograd (Part 1): Autograd Engine',
  'lectures/micrograd/micrograd_lecture_second_half_roughly.ipynb': 'Micrograd (Part 2): Neural Net Training',
  'lectures/makemore/makemore_part1_bigrams.ipynb': 'Makemore (Part 1): Bigram Language Model',
  'lectures/makemore/makemore_part2_mlp.ipynb': 'Makemore (Part 2): MLP Language Model',
  'lectures/makemore/makemore_part3_bn.ipynb': 'Makemore (Part 3): Activations, Gradients & BatchNorm',
  'lectures/makemore/makemore_part4_backprop.ipynb': 'Makemore (Part 4): Manual Backpropagation',
  'lectures/makemore/makemore_part5_cnn1.ipynb': 'Makemore (Part 5): WaveNet Hierarchical Architecture',
};

const nnZeroToHero: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'README.md')) out.push({ title: 'Course Overview', path: 'README.md' });
    for (const [rel, title] of Object.entries(NNZ2H_TITLES)) {
      if (fileIn(root, rel)) out.push({ title, path: rel });
    }
    return out.length ? out : null;
  },
};

const nanogpt: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'README.md')) out.push({ title: 'Minimal GPT Implementation', path: 'README.md' });
    if (fileIn(root, 'scaling_laws.ipynb')) out.push({ title: 'Chinchilla Scaling Laws Analysis', path: 'scaling_laws.ipynb' });
    if (fileIn(root, 'transformer_sizing.ipynb')) out.push({ title: 'Transformer Parameter & FLOPs Sizing', path: 'transformer_sizing.ipynb' });
    return out.length ? out : null;
  },
};

const llmCourseMlabonne: Adapter = {
  toc: (_src, root) => (fileIn(root, 'README.md') ? [{ title: 'LLM Engineering Course', path: 'README.md' }] : null),
  preprocess: (text) =>
    text
      .replace(/<div align="center">[\s\S]*?<\/div>\s*(?:<br\s*\/?>\s*)*/i, '')
      .replace(/<a href="https?:\/\/a\.co\/[^"]*"><img[^>]*><\/a>/gi, '')
      .replace(/^> \[!NOTE\]\r?\n> Based on this course, I co-wrote[^\r\n]*(?:\r?\n)+/m, ''),
};

const llmsFromScratch: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'README.md')) out.push({ title: 'Course Overview', path: 'README.md' });
    if (fileIn(root, 'setup/README.md')) out.push({ title: 'Environment Setup', path: 'setup/README.md' });
    const dirs = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^(?:ch\d+|appendix-[a-z])$/i.test(d.name))
      .map((d) => d.name)
      .sort(collator.compare);
    for (const dir of dirs) {
      const files = listFiles(root, dir, /\.(?:ipynb|md)$/i)
        .filter((f) => {
          if (f.endsWith('.ipynb')) return true;
          const raw = readIn(root, f) ?? '';
          return (stripFrontmatter(raw).replace(/^#+\s+.*$/gm, '').match(/[A-Za-z0-9]+/g) ?? []).length >= 15;
        })
        .sort((a, b) => {
          const ia = a === `${dir}/README.md` ? 0 : a.includes('/01_main-chapter-code/') ? 1 : 2;
          const ib = b === `${dir}/README.md` ? 0 : b.includes('/01_main-chapter-code/') ? 1 : 2;
          return ia - ib || collator.compare(a, b);
        });
      if (!files.length) continue;
      const chapLabel = /^ch(\d+)$/i.test(dir) ? `Chapter ${Number(dir.slice(2))}` : `Appendix ${dir.split('-')[1]!.toUpperCase()}`;
      out.push({ title: chapLabel, children: files.map((f) => ({ path: f })) });
    }
    return out.length ? out : null;
  },
  preprocess: (text, info) =>
    info.file === 'README.md'
      ? text
          .replace(/<a href="https?:\/\/(?:amzn\.to|mng\.bz)[^"]*"><img[^>]*><\/a>/gi, '')
          .replace(/^\s*-\s*\[?Link to the book[^\r\n]*\r?\n/gim, '')
          .replace(/^\s*-\s*ISBN\s+[\d-]+\r?\n/gim, '')
      : text,
};

const owaspCheatsheets: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    if (fileIn(root, 'Index.md')) out.push({ title: 'Alphabetical Index', path: 'Index.md' });
    const sheets = listFiles(root, 'cheatsheets', /\.md$/)
      .filter((p) => {
        const raw = readIn(root, p) ?? '';
        const t = markdownTitle(raw) ?? '';
        return !/^DEPRECATED:/i.test(t) && (stripFrontmatter(raw).match(/[A-Za-z0-9]+/g) ?? []).length >= 30;
      })
      .sort(collator.compare);
    for (const p of sheets) out.push({ path: p });
    return out.length ? out : null;
  },
};

const FPB_DOCS: [string, string][] = [
  ['README.md', 'Overview'],
  ['books/free-programming-books-langs.md', 'Books by Programming Language'],
  ['books/free-programming-books-subjects.md', 'Books by Subject'],
  ['courses/free-courses-en.md', 'Free Online Courses'],
  ['more/free-programming-interactive-tutorials-en.md', 'Interactive Tutorials'],
  ['more/problem-sets-competitive-programming.md', 'Problem Sets & Competitive Programming'],
  ['casts/free-podcasts-screencasts-en.md', 'Podcasts & Screencasts'],
];

const freeProgrammingBooks: Adapter = {
  toc: (_src, root) => {
    const out: TocSpec[] = [];
    for (const [rel, title] of FPB_DOCS) {
      if (fileIn(root, rel)) out.push({ title, path: rel });
    }
    return out.length ? out : null;
  },
};

const mlEngineering: Adapter = {
  toc: (_src, root) => {
    const files = listFiles(root, '', /\.(?:md|ipynb)$/i).filter((f) => {
      if (/^(?:build|skills|translations)\//i.test(f) || /^(?:LICENSE|CONTRIBUTING|todo\.md)/i.test(f)) return false;
      const raw = readIn(root, f) ?? '';
      return (stripFrontmatter(raw).replace(/^#+\s+.*$/gm, '').match(/[A-Za-z0-9]+/g) ?? []).length >= 10;
    });
    if (!files.length) return null;
    const rest = files.filter((f) => f !== 'README.md').sort(collator.compare);
    return [...(files.includes('README.md') ? [{ title: 'Overview', path: 'README.md' }] : []), ...rest.map((p) => ({ path: p }))];
  },
};

function readBalancedArg(s: string, pos: number): { arg: string; next: number } | null {
  while (pos < s.length && /\s/.test(s[pos]!)) pos++;
  if (s[pos] !== '{') return null;
  let depth = 1;
  let i = pos + 1;
  while (i < s.length && depth > 0) {
    if (s[i] === '\\' && i + 1 < s.length) i += 2;
    else if (s[i] === '{') { depth++; i++; }
    else if (s[i] === '}') { depth--; i++; }
    else i++;
  }
  return depth === 0 ? { arg: s.slice(pos + 1, i - 1), next: i } : null;
}

function expandLatexMacro(s: string, name: string, arity: number, render: (...args: string[]) => string): string {
  const needle = `\\${name}`;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const idx = s.indexOf(needle, i);
    if (idx === -1) return out + s.slice(i);
    const after = idx + needle.length;
    if (/[A-Za-z]/.test(s[after] ?? '')) {
      out += s.slice(i, after);
      i = after;
      continue;
    }
    const args: string[] = [];
    let cur = after;
    let ok = true;
    for (let k = 0; k < arity; k++) {
      const a = readBalancedArg(s, cur);
      if (!a) { ok = false; break; }
      args.push(a.arg);
      cur = a.next;
    }
    if (!ok) {
      out += s.slice(i, after);
      i = after;
      continue;
    }
    out += s.slice(i, idx) + render(...args);
    i = cur;
  }
  return out;
}

const spinningup: Adapter = {
  toc: (_s, root) => sphinxToc(root, 'docs/index.rst'),
  anchors: (_s, root) => sphinxAnchors(root, 'docs/index.rst'),
  preprocess: (text) =>
    mapProse(text, (prose) => {
      let out = expandLatexMacro(prose, 'underE', 2, (sub, body) => `\\underset{\\begin{subarray}{c}${sub}\\end{subarray}}{\\mathrm{E}}\\left[ ${body} \\right]`);
      out = expandLatexMacro(out, 'Epi', 1, (body) => `\\underset{\\tau \\sim \\pi}{\\mathrm{E}}\\left[ ${body} \\right]`);
      return out.replace(/\\E(?![A-Za-z])/g, '\\mathrm{E}');
    }),
};

// ---------- OceanBase documentation & internals ----------

function dedentBlock(s: string): string {
  const lines = s.replace(/\r\n?/g, '\n').split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => l.replace(/\t/g, '  ').match(/^[ ]*/)![0].length);
  const min = indents.length ? Math.min(...indents) : 0;
  return lines
    .map((l) => (l.trim() ? l.replace(/\t/g, '  ').slice(min) : ''))
    .join('\n')
    .trim();
}

function prettyOceanBaseSeg(seg: string): string {
  return prettyName(seg.replace(/^\d+\./, '').replace(/\.(?:md|mdx)$/i, ''));
}

function oceanbasePreprocess(text: string): string {
  // 1. Strip OceanBase leading metadata table (`|description|...| \n |---|---| ...`).
  let cur = text.replace(/^\s*\|[ \t]*(?:description|keywords|dir-name|dir-name-en|tenant-type|machine-translation|slug)\b[^\n]*\r?\n(?:\|[^\n]*\r?\n)+/i, '');

  // 2. Unwrap Docusaurus `<TabItem>` blocks before `mapProse` so indented code fences inside tabs are dedented to column 0.
  if (cur.includes('<TabItem')) {
    cur = cur.replace(/<TabItem\b([^>]*)>([\s\S]*?)<\/TabItem>/gi, (_all, attrs: string, body: string) => {
      const label = attrs.match(/\blabel\s*=\s*["']([^"']+)["']/i)?.[1] ?? attrs.match(/\bvalue\s*=\s*["']([^"']+)["']/i)?.[1] ?? 'Option';
      return `\n\n#### ${label.trim()}\n\n${dedentBlock(body)}\n\n`;
    });
  }

  return mapProse(cur, (prose) =>
    prose
      .replace(/^import[ \t]+(?:\{[^}]{0,500}\}|[^\n;]+?)[ \t]+from[ \t]+['"][^'"\n]+['"];?[ \t]*$/gm, '')
      .replace(/<\/?Tabs\b[^>]*>/gi, '')
      .replace(/<\/?DocsCards\b[^>]*>/gi, '')
      .replace(/<DocsCard\b([^>]*)>([\s\S]*?)<\/DocsCard>/gi, (_all, attrs: string, inner: string) => {
        const header = attrs.match(/\bheader\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() ?? 'Guide';
        const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() ?? '';
        const desc = stripTags(inner);
        const link = href ? `[${header}](${href})` : header;
        return `\n- **${link}**${desc ? ` — ${desc}` : ''}\n`;
      })
      .replace(/^[ \t]*<main\b([^>]*)>([\s\S]*?)<\/main>/gim, (_all, attrs: string, inner: string) => {
        const rawType = attrs.match(/\btype\s*=\s*['"]?([a-zA-Z]+)['"]?/i)?.[1]?.toLowerCase() ?? '';
        let body = inner;
        let label = '';
        const h4 = body.match(/^\s*<h4\b[^>]*>([\s\S]*?)<\/h4>\s*/i);
        if (h4) {
          label = stripTags(h4[1]!);
          body = body.slice(h4[0].length);
        }
        const kind =
          rawType === 'alert' || /^warning|caution|danger$/i.test(label)
            ? 'warning'
            : rawType === 'notice' || /^notice|important$/i.test(label)
              ? 'important'
              : 'note';
        const finalLabel = label || (kind === 'warning' ? 'Warning' : kind === 'important' ? 'Notice' : 'Note');
        const safeLabel = finalLabel.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `\n\n<div class="callout callout-${kind}">\n<p class="callout-title">${safeLabel}</p>\n\n${dedentBlock(body)}\n\n</div>\n\n`;
      }),
    // Trim 65,535-column VARCHAR2 padding in MySQL CLI sample outputs (e.g. ASH_REPORT).
    (fence) =>
      fence.length > 10_000
        ? fence
            .replace(/^(\+-{120})-+(\+\r?)$/gm, '$1$2')
            .replace(/^(\|[^\n]{0,160}?)[ ]{80,}(\|\r?)$/gm, '$1 $2')
        : fence,
  );
}

function oceanbaseDoc(menuCandidates: string[]): Adapter {
  return {
    toc: (_src, root) => {
      const enRoot = path.join(root, 'en-US');
      if (!fs.existsSync(enRoot)) return null;
      const byDirName = new Map<string, string>();
      const menuRank = new Map<string, number>();
      const menuRel = firstFile(root, menuCandidates);
      if (menuRel) {
        let rank = 0;
        for (const line of (readIn(root, menuRel) ?? '').split(/\r?\n/)) {
          const m = line.match(/^\s*([^=\s]+)\s*=\s*(.+?)\s*$/);
          if (!m) continue;
          rank++;
          if (!byDirName.has(m[1]!)) byDirName.set(m[1]!, m[2]!);
          if (!menuRank.has(m[1]!)) menuRank.set(m[1]!, rank);
        }
      }
      const sortKey = (name: string): [number, number, number] => {
        if (/^(?:\d+\.)?(?:bp-version-change-record|product-updates|release-notes?)\b/i.test(name)) {
          return [2, Number(name.match(/^(\d+)\./)?.[1] ?? 9000), menuRank.get(name) ?? 9000];
        }
        const num = name.match(/^(\d+)\./)?.[1];
        if (num !== undefined) return [0, Number(num), menuRank.get(name) ?? 0];
        return [1, menuRank.get(name) ?? 5000, 0];
      };
      const walkDir = (absDir: string, relDir: string): TocSpec[] => {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(absDir, { withFileTypes: true });
        } catch {
          return [];
        }
        const visible = entries
          .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || (e.isFile() && /\.(?:md|mdx)$/i.test(e.name))))
          .sort((a, b) => {
            const [ga, na, ma] = sortKey(a.name);
            const [gb, nb, mb] = sortKey(b.name);
            if (ga !== gb) return ga - gb;
            if (na !== nb) return na - nb;
            if (ma !== mb) return ma - mb;
            return collator.compare(a.name, b.name);
          });
        const specs: TocSpec[] = [];
        for (const e of visible) {
          const childRel = `${relDir}/${e.name}`;
          if (e.isDirectory()) {
            const children = walkDir(path.join(absDir, e.name), childRel);
            if (children.length) {
              specs.push({ title: byDirName.get(e.name) ?? prettyOceanBaseSeg(e.name), children });
            }
          } else {
            specs.push({ path: childRel });
          }
        }
        return specs;
      };
      return walkDir(enRoot, 'en-US');
    },
    preprocess: oceanbasePreprocess,
  };
}

const oceanbaseKernelDocs: Adapter = {
  siteBase: 'https://oceanbase.github.io/oceanbase/',
  toc: (_src, root) => {
    const base = 'docs/docs/en';
    const preferred = [
      'README.md',
      'architecture.md',
      'memory.md',
      'logging.md',
      'toolchain.md',
      'build-and-run.md',
      'container.md',
      'ide-settings.md',
      'coding-convention.md',
      'coding_standard.md',
      'unittest.md',
      'mysqltest.md',
      'debug.md',
      'contributing.md',
    ];
    const all = listFiles(root, base, /\.mdx?$/i);
    if (!all.length) return null;
    const set = new Set(all);
    const ordered = [
      ...preferred.map((f) => `${base}/${f}`).filter((p) => set.has(p)),
      ...all.filter((p) => !preferred.includes(p.slice(base.length + 1))).sort(collator.compare),
    ];
    return ordered.map((p) => (p === `${base}/README.md` ? { title: 'Overview', path: p } : { path: p }));
  },
};

const oceanbaseFormalVerification: Adapter = {
  toc: (_src, root) => {
    const top: TocSpec[] = [];
    if (fileIn(root, 'README.md')) top.push({ title: 'Overview', path: 'README.md' });
    const protoRoot = path.join(root, 'protocols');
    if (fs.existsSync(protoRoot)) {
      const dirs = fs
        .readdirSync(protoRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort(collator.compare);
      for (const d of dirs) {
        const prefix = `protocols/${d}`;
        const kids: TocSpec[] = [];
        if (fileIn(root, `${prefix}/README.md`)) kids.push({ title: `${prettyName(d)} Overview`, path: `${prefix}/README.md` });
        for (const pdf of listFiles(root, `${prefix}/proof`, /\.pdf$/i).filter((p) => !p.includes('/figures/'))) {
          kids.push({ title: `${prettyName(d)} Safety & Liveness Proof (PDF)`, path: pdf });
        }
        if (fileIn(root, `${prefix}/tla/README.md`)) kids.push({ title: 'TLA+ Specification & Model Checking', path: `${prefix}/tla/README.md` });
        if (fileIn(root, `${prefix}/tla/results.md`)) kids.push({ title: 'TLC Model Checking Results', path: `${prefix}/tla/results.md` });
        if (kids.length) top.push({ title: `${prettyName(d)} Protocol`, children: kids });
      }
    }
    return top.length ? top : null;
  },
};

export const bookAdapters: Record<string, Adapter> = {
  'rust-book': mdBook('https://doc.rust-lang.org/book/'),
  'rust-nomicon': mdBook('https://doc.rust-lang.org/nomicon/'),
  'rust-async-book': mdBook('https://rust-lang.github.io/async-book/', new Set(['src/navigation/index.md'])),
  'rust-patterns': mdBook('https://rust-unofficial.github.io/patterns/'),
  'linux-insides': linuxInsides,
  'karan-system-design': karanSystemDesign,
  'system-design-primer': systemDesignPrimer,
  'bytebytego-system-design-101': bytebytego,
  algorithmica,
  'db-tutorial': dbTutorial,
  'go-perfbook': goPerfbook,
  'beej-network-programming': beejAdapter,
  'beej-c-programming': beejAdapter,
  'beej-ipc': beejAdapter,
  'd2l-en': d2l,
  'eloquent-javascript': eloquentJs,
  'you-dont-know-js': ydkjs,
  'crafting-interpreters': craftingInterpreters,
  sicp,
  'scaling-book': scalingBook,
  'annotated-paper-implementations': annotatedPaperImplementations,
  'annotated-transformer': annotatedTransformer,
  'aosa-500lines': aosa500Lines,
  distsysbook,
  'learn-go-with-tests': { toc: (_s, root) => gitbookToc(root, new Set(['pdf-cover.md'])) },
  'ml-interviews-book': { toc: (_s, root) => gitbookToc(root, new Set(['contents/0-acknowledgments.md', 'contents/0-about-the-author.md', 'contents/appendix.md'])) },
  'made-with-ml': madeWithMl,
  'udlbook-notebooks': udlbookNotebooks,
  'cs231n-notes': cs231nNotes,
  'awesome-low-level-design': awesomeLld,
  'islp-labs': islpLabs,
  'nn-zero-to-hero': nnZeroToHero,
  nanogpt,
  'llm-course-mlabonne': llmCourseMlabonne,
  'llms-from-scratch': llmsFromScratch,
  'ml-engineering': mlEngineering,
  'owasp-cheatsheets': owaspCheatsheets,
  'free-programming-books': freeProgrammingBooks,
  'build-your-own-x': { toc: (_s, root) => (fileIn(root, 'README.md') ? [{ title: 'Build Your Own X', path: 'README.md' }] : null) },
  'think-stats': jbBook(['soln', 'jb', 'examples', 'nb', '']),
  'think-bayes': jbBook(['soln', 'jb', 'examples', 'notebooks', '']),
  'think-complexity': thinkComplexity,
  'hf-llm-course': hfCourse('chapters/en', ['/course/', '/learn/nlp-course/', '/learn/llm-course/']),
  'hf-smol-course': hfCourse('units/en', ['/learn/smol-course/']),
  'hf-agents-course': hfCourse('units/en', ['/learn/agents-course/']),
  'hf-deep-rl-class': hfCourse('units/en', ['/learn/deep-rl-course/']),
  mlsysbook,
  'cp-algorithms': cpAlgorithms,
  'pro-git': proGit,
  'tech-interview-handbook': docusaurus,
  'missing-semester': missingSemester,
  'developer-roadmap': developerRoadmap,
  'computer-networks-systems-approach': { toc: (_s, root) => sphinxToc(root, 'index.rst'), anchors: (_s, root) => sphinxAnchors(root, 'index.rst') },
  spinningup,
  underactuated: htmlbook('underactuated.csail.mit.edu'),
  manipulation: htmlbook('manipulation.csail.mit.edu'),
  'oceanbase-doc': oceanbaseDoc(['.menu_en.yml', '.menu_map_en-US.yml', '.menu_map_en.yml']),
  'oceanbase-proxy-doc': oceanbaseDoc(['.menu_map_en.yml', '.menu_map_en-US.yml', '.menu_en.yml']),
  'oceanbase-tutorials': oceanbaseDoc(['.menu_en.yml', '.menu_map_en.yml']),
  'oceanbase-obdiag-doc': oceanbaseDoc(['.menu_map_en-US.yml', '.menu_map_en.yml', '.menu_en.yml']),
  'oceanbase-seekdb-doc': oceanbaseDoc(['.menu_map_en-US.yml', '.menu_map_en.yml', '.menu_en.yml']),
  'oceanbase-kernel-docs': oceanbaseKernelDocs,
  'oceanbase-formal-verification': oceanbaseFormalVerification,
};
