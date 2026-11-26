import fs from 'node:fs';
import path from 'node:path';
import type { Element, ElementContent, Root, RootContent } from 'hast';
import { realFileWithin } from '../docs/contain';
import { toString as hastToString } from 'hast-util-to-string';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';

const fragmentParser = unified().use(rehypeParse, { fragment: true });

const cls = (e: Element) => (Array.isArray(e.properties.className) ? e.properties.className.map(String) : []);
const ADMONITION = /^(note|tip|important|warning|caution)$/;

/**
 * Asciidoctor HTML -> plain structure: section wrappers removed so headings are top level, and
 * admonition tables turned into callouts. Everything else is left for the shared sanitizer.
 */
function simplify(nodes: (RootContent | ElementContent)[]): ElementContent[] {
  return nodes.flatMap((n): ElementContent[] => {
    if (n.type !== 'element') return n.type === 'text' ? [n] : [];
    const c = cls(n);
    if (c.includes('admonitionblock')) {
      const kind = c.find((x) => ADMONITION.test(x)) ?? 'note';
      const content = findClass(n, 'content');
      const label = findClass(n, 'title');
      return [
        {
          type: 'element',
          tagName: 'div',
          properties: { className: ['callout', `callout-${kind}`] },
          children: [
            { type: 'element', tagName: 'p', properties: { className: ['callout-title'] }, children: [{ type: 'text', value: label ? hastToString(label).trim() : kind[0]!.toUpperCase() + kind.slice(1) }] },
            ...simplify(content?.children ?? []),
          ],
        },
      ];
    }
    n.children = simplify(n.children);
    if (n.tagName === 'div' && c.some((x) => /^sect\d$|^sectionbody$/.test(x))) return n.children;
    return [n];
  });
}

function findClass(n: Element, c: string): Element | null {
  for (const child of n.children) {
    if (child.type !== 'element') continue;
    if (cls(child).includes(c)) return child;
    const hit = findClass(child, c);
    if (hit) return hit;
  }
  return null;
}

const MAX_INCLUDE_DEPTH = 8;

/**
 * `tag=a`, `tags=a;b` or `lines=1..5;9;12..-1` of an include, applied to the included text. As in
 * Asciidoctor, `lines` wins when both are given, and a selected tag keeps everything inside it, including
 * other tagged regions (only the tag marker lines themselves are dropped).
 */
function selectLines(text: string, attrlist: string): string | null {
  const attrs = new Map([...attrlist.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|([^,]*))/g)].map((m) => [m[1]!, (m[2] ?? m[3] ?? '').trim()]));
  const lines = text.split(/\r?\n/);
  const spec = attrs.get('lines');
  if (spec) {
    const picked: string[] = [];
    for (const part of spec.split(/[;,]/).filter(Boolean)) {
      const m = part.trim().match(/^(\d+)(?:\.\.(-1|\d+))?$/);
      if (!m) return null;
      const from = Number(m[1]);
      const to = m[2] === undefined ? from : m[2] === '-1' ? lines.length : Number(m[2]);
      picked.push(...lines.slice(from - 1, to));
    }
    return picked.join('\n');
  }
  const tags = attrs.get('tags') ?? attrs.get('tag');
  if (!tags) return lines.join('\n');
  const names = tags.split(/[;,]/).filter(Boolean);
  if (names.some((n) => !/^[\w-]+$/.test(n))) return null;
  // Selected tags currently open, innermost last.
  const open: string[] = [];
  return lines
    .filter((l) => {
      const m = l.match(/\b(tag|end)::([\w-]+)\[\]/);
      if (!m) return open.length > 0;
      if (names.includes(m[2]!)) {
        if (m[1] === 'tag') open.push(m[2]!);
        else if (open.lastIndexOf(m[2]!) !== -1) open.splice(open.lastIndexOf(m[2]!), 1);
      }
      return false;
    })
    .join('\n');
}

/**
 * Expands `include::file[]` lines ourselves, relative to the including file, accepting only targets whose
 * real path (symlinks resolved) stays inside the source. Document attributes (`:name: value`) are
 * substituted in targets; `tag(s)=` and `lines=` select part of the file. Cycles and deep nesting are cut
 * off; every include left out is logged.
 */
export function expandIncludes(text: string, dir: string, root: string, seen: string[] = [], attrs = new Map<string, string>()): string {
  const sub = (s: string) => s.replace(/\{([\w-]+)\}/g, (all, name: string) => attrs.get(name) ?? all);
  return text
    .split(/\r?\n/)
    .map((line) => {
      const def = line.match(/^:(!?)([\w-]+)(!?):(?:[ \t]+(.*))?$/);
      if (def) {
        if (def[1] || def[3]) attrs.delete(def[2]!);
        else attrs.set(def[2]!, sub((def[4] ?? '').trim()));
        return line;
      }
      const inc = line.match(/^include::([^[]+)\[([^\]]*)\][ \t]*$/);
      if (!inc) return line;
      const target = sub(inc[1]!.trim());
      const skip = (why: string) => {
        console.warn(`asciidoc: include::${target}[] in ${seen.at(-1) ?? dir} left out (${why})`);
        return '';
      };
      if (seen.length >= MAX_INCLUDE_DEPTH) return skip('nested too deep');
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return skip('remote include');
      const real = realFileWithin(root, path.resolve(dir, target));
      if (!real) return skip('missing, or outside the source');
      if (seen.includes(real)) return skip('includes itself');
      const part = selectLines(fs.readFileSync(real, 'utf8'), inc[2]!);
      if (part === null) return skip(`unsupported selection [${inc[2]}]`);
      return expandIncludes(part, path.dirname(real), root, [...seen, real], attrs);
    })
    .join('\n');
}

/**
 * Renders AsciiDoc. Includes are expanded first (expandIncludes); Asciidoctor then runs in secure mode,
 * so it reads no files of its own.
 */
export async function asciidocToHast(text: string, file: string, root: string): Promise<Root> {
  const { convert } = await import('@asciidoctor/core');
  const source = expandIncludes(text, path.dirname(file), root, [file]);
  const html = String(await convert(source, { safe: 'secure', base_dir: path.dirname(file), attributes: { showtitle: '', 'source-highlighter': null } }));
  const tree = fragmentParser.parse(html) as Root;
  tree.children = simplify(tree.children) as RootContent[];
  return tree;
}
