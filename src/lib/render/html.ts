import type { Element, ElementContent, Root, RootContent, Text } from 'hast';
import { select, selectAll } from 'hast-util-select';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';
import type { HtmlSite } from '../docs/adapters';

const htmlParser = unified().use(rehypeParse);

/** Decodes saved HTML: declared charset, else UTF-8, else Windows-1252 (old pages without a charset). */
export function decodeHtml(buf: Buffer): string {
  const head = buf.subarray(0, 4096).toString('latin1');
  const declared = head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  if (declared) {
    try {
      return new TextDecoder(declared).decode(buf);
    } catch {}
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

const ALWAYS_DROP = ['script', 'style', 'noscript', 'template', 'form', 'iframe', 'link', 'meta', '.MathJax_Preview'];
const WRAPPERS = new Set(['section', 'chapter', 'subsection', 'subsubsection', 'article', 'main', 'd-article']);
const SECTIONING = new Set(['section', 'subsection', 'subsubsection']);
const CC_ICON = /(?:^|\/)(?:cc|by|sa|nc|nd)\.std\.svg$/i;

function removeNodes(node: Root | Element, drop: Set<unknown>): void {
  node.children = node.children.filter((c) => !drop.has(c)) as typeof node.children;
  for (const c of node.children) if (c.type === 'element') removeNodes(c, drop);
}

/**
 * MIT htmlbook: `<h1>` at every level; the number of enclosing sections gives the real depth. Titles of
 * examples and exercises (h1 inside a non-section block) become minor headings.
 */
function fixNestedH1(node: Root | Element, depth: number, inBlock: boolean): void {
  for (const c of node.children) {
    if (c.type !== 'element') continue;
    if (c.tagName === 'h1' && (depth > 0 || inBlock)) c.tagName = `h${Math.min(6, depth + (inBlock ? 3 : 1))}`;
    const section = SECTIONING.has(c.tagName);
    fixNestedH1(c, depth + (section ? 1 : 0), section ? false : inBlock || !['div', 'span', 'p'].includes(c.tagName));
  }
}

const TYPE_LEVEL: Record<string, number> = { chapter: 1, preface: 1, foreword: 1, appendix: 1, part: 1, afterword: 1, introduction: 1, sect1: 2, sect2: 3, sect3: 4, sect4: 5, sect5: 6 };

/** O'Reilly HTMLBook: `<section data-type="sect1">` etc. fix the level of the section's own heading. */
function fixDataTypeLevels(node: Root | Element): void {
  for (const c of node.children) {
    if (c.type !== 'element') continue;
    const dt = String(c.properties.dataType ?? '');
    const level = c.tagName === 'section' ? TYPE_LEVEL[dt] : dt === 'sidebar' ? 4 : undefined;
    const head = level ? c.children.find((h): h is Element => h.type === 'element' && /^h[1-6]$/.test(h.tagName)) : undefined;
    if (head) head.tagName = `h${level}`;
    fixDataTypeLevels(c);
  }
}

/** Section wrappers go so headings sit at the top level (titles and section chunks rely on it). */
function unwrap(nodes: (RootContent | ElementContent)[]): ElementContent[] {
  return nodes.flatMap((c) => {
    if (c.type !== 'element') return c.type === 'text' || c.type === 'comment' ? [c as ElementContent] : [];
    c.children = unwrap(c.children);
    return WRAPPERS.has(c.tagName) ? c.children : [c];
  });
}

const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$])\$(?=\S)((?:\\.|[^$\\])+?)(?<=\S)\$(?!\d)|(\\begin\{(equation|align|aligned|gather|eqnarray|multline)\*?\}[\s\S]+?\\end\{\6\*?\})/g;

/** KaTeX has no eqnarray, and MathJax-only \label/\nonumber/\bbox/\img would show as errors. */
const katexTex = (tex: string) => {
  let out = tex
    .replace(/\\begin\{eqnarray\*?\}/g, '\\begin{array}{rcl}')
    .replace(/\\end\{eqnarray\*?\}/g, '\\end{array}')
    .replace(/\\begin\{align\*?\}/g, '\\begin{aligned}')
    .replace(/\\end\{align\*?\}/g, '\\end{aligned}')
    .replace(/\\(label|tag)\{[^}]*\}|\\nonumber|\\notag/g, '')
    .replace(/\\img\{[^}]*\}\{[^}]*\}\{[^}]*\}\{[^}]*\}/g, '\\square');
  for (let i = 0; i < 3 && /\\bbox\[[^\]]*\]\{/.test(out); i++) {
    out = out.replace(/\\bbox\[[^\]]*\]\{([^{}]*)\}/g, '$1');
  }
  return out;
};

const mathEl = (tex: string, display: boolean): Element => ({
  type: 'element',
  tagName: 'code',
  properties: { className: ['language-math', display ? 'math-display' : 'math-inline'] },
  children: [{ type: 'text', value: katexTex(tex.trim()) }],
});

function nodeText(node: Element): string {
  let out = '';
  for (const c of node.children) {
    if (c.type === 'text') out += c.value;
    else if (c.type === 'element') out += nodeText(c);
  }
  return out;
}

/** Distill `<d-math>` / `<d-math block>` elements -> math code elements for rehype-katex. */
function convertDMath(node: Root | Element): void {
  node.children = node.children.map((c) => {
    if (c.type !== 'element') return c;
    if (c.tagName === 'd-math') return mathEl(nodeText(c), 'block' in c.properties);
    convertDMath(c);
    return c;
  }) as typeof node.children;
}

/** MathJax delimiters in text -> math elements that rehype-katex renders. */
function markMath(node: Root | Element): void {
  node.children = node.children.flatMap((c): (RootContent | ElementContent)[] => {
    if (c.type === 'element') {
      if (!['pre', 'code', 'script', 'style', 'textarea'].includes(c.tagName)) markMath(c);
      return [c];
    }
    if (c.type !== 'text' || !/[$\\]/.test(c.value)) return [c];
    const out: ElementContent[] = [];
    let last = 0;
    for (const m of c.value.matchAll(MATH)) {
      if (m.index > last) out.push({ type: 'text', value: c.value.slice(last, m.index) } as Text);
      const display = m[1] ?? m[2] ?? m[5];
      out.push(display !== undefined ? mathEl(display, true) : mathEl((m[3] ?? m[4])!, false));
      last = m.index + m[0].length;
    }
    if (last < c.value.length) out.push({ type: 'text', value: c.value.slice(last) } as Text);
    return out;
  }) as typeof node.children;
}

/** Converts `<script type="math/tex">` and `<object data="*.svg">` before scripts/objects are stripped. */
function convertEmbeds(node: Root | Element): void {
  node.children = node.children.flatMap((c): (RootContent | ElementContent)[] => {
    if (c.type !== 'element') return [c];
    if (c.tagName === 'script') {
      const mime = String(c.properties?.type ?? '');
      if (/^math\/tex\b/i.test(mime)) {
        const tex = nodeText(c).trim();
        if (!tex || /\\newcommand\b[\s\S]*\\img\b/.test(tex)) return [];
        return [mathEl(tex, /mode\s*=\s*display/i.test(mime))];
      }
      return [c];
    }
    if (c.tagName === 'object') {
      const data = typeof c.properties?.data === 'string' ? c.properties.data.trim() : '';
      const mime = String(c.properties?.type ?? '').toLowerCase();
      if (data && (mime === 'image/svg+xml' || /\.svg(?:$|[?#])/i.test(data))) {
        if (CC_ICON.test(data) || /\/fig\/icons\//.test(data)) return [];
        const fallback = nodeText(c).trim();
        return [{ type: 'element', tagName: 'img', properties: { src: data, alt: fallback === 'SVG' ? '' : fallback }, children: [] }];
      }
      return [c];
    }
    convertEmbeds(c);
    return [c];
  }) as typeof node.children;
}

/** Finds `<annotation encoding="application/x-tex">` inside a pre-rendered KaTeX span and restores TeX math. */
function findAnnotation(node: Element): string | null {
  if (node.tagName === 'annotation') {
    const enc = String(node.properties?.encoding ?? '');
    if (!enc || /tex/i.test(enc)) return nodeText(node).trim() || null;
  }
  for (const c of node.children) {
    if (c.type === 'element') {
      const hit = findAnnotation(c);
      if (hit) return hit;
    }
  }
  return null;
}

function recoverPreRenderedKatex(node: Root | Element): void {
  node.children = node.children.map((c) => {
    if (c.type !== 'element') return c;
    const cls = Array.isArray(c.properties?.className) ? c.properties.className.map(String) : [];
    if (c.tagName === 'span' && (cls.includes('katex-display') || cls.includes('katex'))) {
      const tex = findAnnotation(c);
      if (tex) return mathEl(tex, cls.includes('katex-display'));
    }
    recoverPreRenderedKatex(c);
    return c;
  }) as typeof node.children;
}

/** Ensures `<span class="secnum">1.1</span><span class="sectitle">` renders with a space between number and title. */
function padSecnums(node: Root | Element): void {
  for (let i = 0; i < node.children.length; i++) {
    const c = node.children[i]!;
    if (c.type !== 'element') continue;
    const cls = Array.isArray(c.properties?.className) ? c.properties.className.map(String) : [];
    if (c.tagName === 'span' && cls.includes('secnum')) {
      const txt = nodeText(c);
      if (txt && !/\s$/.test(txt)) c.children.push({ type: 'text', value: ' ' });
    } else padSecnums(c);
  }
}

/** Promotes the first heading to `<h1>` when a chapter file starts at `<h2>`/`<h3>` (e.g. SICP sections). */
function promoteHeading(root: Root): void {
  let hasH1 = false;
  let first: Element | null = null;
  const walk = (node: Root | Element) => {
    for (const c of node.children) {
      if (c.type !== 'element') continue;
      if (/^h[1-6]$/.test(c.tagName)) {
        if (c.tagName === 'h1') hasH1 = true;
        first ??= c;
      }
      walk(c);
    }
  };
  walk(root);
  if (!hasH1 && first) (first as Element).tagName = 'h1';
}

/** Drops comment nodes and merges adjacent text nodes so `<!-- ... -->` inside `\begin{gather}` never splits math. */
function mergeTextNodes(node: Root | Element): void {
  const merged: (RootContent | ElementContent)[] = [];
  for (const c of node.children) {
    if (c.type === 'comment') continue;
    if (c.type === 'text') {
      const prev = merged[merged.length - 1];
      if (prev?.type === 'text') {
        prev.value += c.value;
        continue;
      }
    } else if (c.type === 'element') {
      mergeTextNodes(c);
    }
    merged.push(c);
  }
  node.children = merged as typeof node.children;
}

/** Promotes `srcset` / `data-src` onto `src` for `<img>` elements without a `src` attribute (e.g. retina-only `srcset="... 2x"`). */
function promoteImgSrcset(node: Root | Element): void {
  for (const c of node.children) {
    if (c.type !== 'element') continue;
    if (c.tagName === 'img') {
      const cur = typeof c.properties?.src === 'string' ? c.properties.src.trim() : '';
      if (!cur) {
        const rawSet = c.properties?.srcSet ?? c.properties?.srcset ?? c.properties?.dataSrc ?? c.properties?.['data-src'];
        const str = Array.isArray(rawSet) ? rawSet.join(',') : typeof rawSet === 'string' ? rawSet : '';
        const first = str.split(',')[0]?.trim().split(/\s+/)[0] ?? '';
        if (first) c.properties = { ...c.properties, src: first };
      }
    } else promoteImgSrcset(c);
  }
}

/** Main content of a saved web page or HTML book chapter, chrome dropped, ready for the shared pipeline. */
export function htmlToHast(html: string, site: HtmlSite | undefined): Root {
  const cleanHtml = html.startsWith('---') ? html.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '') : html;
  const doc = htmlParser.parse(cleanHtml) as Root;
  const main = (site?.main ?? ['main', 'article', '[role=main]', '#content', 'body']).map((s) => select(s, doc)).find(Boolean) ?? null;
  const root: Root = { type: 'root', children: main ? main.children : doc.children };
  promoteImgSrcset(root);
  convertEmbeds(root);
  recoverPreRenderedKatex(root);
  const drop = new Set<unknown>([...ALWAYS_DROP, ...(site?.drop ?? []), 'nav'].flatMap((s) => selectAll(s, root)));
  removeNodes(root, drop);
  padSecnums(root);
  if (site?.nestedH1) fixNestedH1(root, 0, false);
  if (site?.dataTypeLevels) fixDataTypeLevels(root);
  if (site?.promoteFirstHeading) promoteHeading(root);
  convertDMath(root);
  mergeTextNodes(root);
  if (site?.math) markMath(root);
  root.children = unwrap(root.children) as RootContent[];
  return root;
}
