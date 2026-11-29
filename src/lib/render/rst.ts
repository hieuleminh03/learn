/**
 * A small reStructuredText -> markdown converter, good enough for Sphinx books: section titles, paragraphs,
 * lists, literal and code blocks, math, figures, admonitions, links and the common roles. Unknown
 * directives keep their content; Sphinx-only ones (toctree, autodoc, raw, contents) are dropped.
 */

const ADORN = /^([=\-~^"'`#*+:.])\1{2,}\s*$/;
const ADMONITIONS: Record<string, string> = {
  note: 'NOTE',
  hint: 'TIP',
  tip: 'TIP',
  important: 'IMPORTANT',
  attention: 'WARNING',
  warning: 'WARNING',
  caution: 'CAUTION',
  danger: 'CAUTION',
  error: 'CAUTION',
  seealso: 'NOTE',
};
const DROP = new Set(['toctree', 'contents', 'raw', 'autofunction', 'autoclass', 'automodule', 'automethod', 'index', 'highlight', 'include', 'only', 'bibliography', 'tabularcolumns', 'literalinclude', 'meta', 'sectnum']);
const CODE = new Set(['code-block', 'code', 'sourcecode', 'parsed-literal']);

const indentOf = (l: string) => l.length - l.trimStart().length;

function dedent(lines: string[]): string[] {
  const ind = Math.min(...lines.filter((l) => l.trim()).map(indentOf));
  return Number.isFinite(ind) ? lines.map((l) => l.slice(ind)) : lines;
}

function latexAlgorithmToMd(rawLines: string[], pad: string): string[] {
  let caption = '';
  const body: string[] = [];
  let inEq = false;
  let eqKind = '';
  let eqLines: string[] = [];
  let depth = 0;

  const indent = () => '  '.repeat(depth);
  for (const line of rawLines) {
    const t = line.trim();
    if (!t || /^\\(?:begin|end)\{algorithm(?:ic)?\}/.test(t) || /^\\label\{/.test(t)) continue;
    const cap = t.match(/^\\caption\{(.+)\}$/);
    if (cap) {
      caption = cap[1]!;
      continue;
    }
    if (inEq) {
      if (t === `\\end{${eqKind}}`) {
        const inner = eqKind.startsWith('align') ? ['\\begin{aligned}', ...eqLines, '\\end{aligned}'] : eqLines;
        body.push(`${indent()}  $$`, ...inner.map((el) => `${indent()}  ${el}`), `${indent()}  $$`);
        inEq = false;
        eqLines = [];
      } else {
        eqLines.push(t);
      }
      continue;
    }
    const eqOpen = t.match(/^\\begin\{(align\*?|equation\*?|gather\*?)\}$/);
    if (eqOpen) {
      inEq = true;
      eqKind = eqOpen[1]!;
      eqLines = [];
      continue;
    }
    if (/^\\STATE\b/.test(t)) {
      body.push(`${indent()}- ${t.replace(/^\\STATE\s*/, '')}`);
      continue;
    }
    if (/^\\(?:ENDIF|ENDFOR|ENDWHILE)\b/.test(t)) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (/^\\ELSE\b/.test(t)) {
      depth = Math.max(0, depth - 1);
      body.push(`${indent()}- **else**`);
      depth++;
      continue;
    }
    const ctrl = t.match(/^\\(REPEAT|UNTIL|IF|ELSIF|FOR|WHILE|RETURN)(?:\{(.+)\})?\s*$/);
    if (ctrl) {
      const cmd = ctrl[1]!;
      const cond = (ctrl[2] ?? '').trim();
      if (cmd === 'UNTIL') {
        depth = Math.max(0, depth - 1);
        body.push(`${indent()}- **until** ${cond}`);
      } else if (cmd === 'ELSIF') {
        depth = Math.max(0, depth - 1);
        body.push(`${indent()}- **else if** ${cond} **then**`);
        depth++;
      } else if (cmd === 'REPEAT') {
        body.push(`${indent()}- **repeat**`);
        depth++;
      } else if (cmd === 'IF') {
        body.push(`${indent()}- **if** ${cond} **then**`);
        depth++;
      } else if (cmd === 'FOR') {
        body.push(`${indent()}- **for** ${cond} **do**`);
        depth++;
      } else if (cmd === 'WHILE') {
        body.push(`${indent()}- **while** ${cond} **do**`);
        depth++;
      } else if (cmd === 'RETURN') {
        body.push(`${indent()}- **return** ${cond}`);
      }
      continue;
    }
    body.push(`${indent()}  ${t}`);
  }
  const heading = caption ? `**Algorithm: ${caption}**\n\n` : '';
  return (heading + body.join('\n')).split('\n').map((l) => (l ? `${pad}> ${l}` : `${pad}>`));
}

interface Ctx {
  levels: string[];
  targets: Map<string, string>;
}

function inline(text: string, ctx: Ctx): string {
  const code: string[] = [];
  const keep = (s: string) => `\u0000${code.push(s) - 1}\u0000`;
  return text
    .replace(/``([^`]+)``/g, (_, c: string) => keep(`\`${c}\``))
    .replace(/:math:`([^`]+)`/g, (_, m: string) => keep(`$${m}$`))
    .replace(/:(sup|sub):`([^`]+)`/g, (_, t: string, c: string) => `<${t}>${c}</${t}>`)
    .replace(/:(?:code|file|command|program|kbd|samp):`([^`]+)`/g, (_, c: string) => keep(`\`${c}\``))
    .replace(/:doc:`(?:([^`<]*?)\s*<([^>]+)>|([^`]+))`/g, (_, t: string | undefined, p: string | undefined, bare: string | undefined) => {
      const target = (p ?? bare)!.trim();
      return `[${(t ?? target).trim()}](${target.replace(/\.rst$/, '')}.rst)`;
    })
    .replace(/:(?:ref|numref|eq):`(?:([^`<]*?)\s*<([^>]+)>|([^`]+))`/g, (_, t: string | undefined, l: string | undefined, bare: string | undefined) => {
      const label = (l ?? bare)!.trim();
      const rawText = (t ?? label).replace(/\s*%s\b/g, '').trim();
      const anchorId = label.replace(/^_/, '').replace(/\s+/g, '-').toLowerCase();
      return `[${rawText || label}](#${anchorId})`;
    })
    .replace(/:[\w-]+:`([^`]+)`/g, '$1')
    .replace(/`([^`<]+?)\s*<([^>]+)>`__?/g, (_, t: string, u: string) => `[${t.trim()}](${u.trim()})`)
    .replace(/`([^`]+)`__?/g, (_all, t: string) => {
      const url = ctx.targets.get(t.trim().toLowerCase());
      return url ? `[${t}](${url})` : `*${t}*`;
    })
    .replace(/\u0000(\d+)\u0000/g, (_, n: string) => code[Number(n)]!);
}

function convert(lines: string[], ctx: Ctx): string {
  const out: string[] = [];
  let i = 0;
  let listContent = -1;
  /** Lines after `start` that are blank or indented deeper than `base`. */
  const block = (start: number, base: number) => {
    let j = start;
    while (j < lines.length && (!lines[j]!.trim() || indentOf(lines[j]!) > base)) j++;
    let end = j;
    while (end > start && !lines[end - 1]!.trim()) end--;
    return { next: j, body: lines.slice(start, end) };
  };
  const fence = (body: string[], lang: string, pad: string) => [`${pad}\`\`\`${lang}`, ...dedent(body).map((l) => pad + l), `${pad}\`\`\``].join('\n');

  while (i < lines.length) {
    const line = lines[i]!;
    const next = lines[i + 1] ?? '';
    const trimmed = line.trim();
    if (!trimmed) {
      out.push('');
      i++;
      continue;
    }
    const ind = indentOf(line);
    const pad = ' '.repeat(ind);

    // Section titles: overline + title + underline, or title + underline.
    if (ind === 0 && ADORN.test(line) && next.trim() && ADORN.test(lines[i + 2] ?? '') && lines[i + 2]![0] === line[0]) {
      const key = `o${line[0]}`;
      if (!ctx.levels.includes(key)) ctx.levels.push(key);
      out.push(`${'#'.repeat(Math.min(6, ctx.levels.indexOf(key) + 1))} ${inline(next.trim(), ctx)}`);
      i += 3;
      continue;
    }
    if (ind === 0 && !ADORN.test(line) && ADORN.test(next) && next.trim().length >= Math.min(trimmed.length, 3)) {
      const key = next[0]!;
      if (!ctx.levels.includes(key)) ctx.levels.push(key);
      out.push(`${'#'.repeat(Math.min(6, ctx.levels.indexOf(key) + 1))} ${inline(trimmed, ctx)}`);
      i += 2;
      continue;
    }
    if (ind === 0 && ADORN.test(line)) {
      out.push('---');
      i++;
      continue;
    }

    // Explicit markup: directives, targets, comments.
    const dir = trimmed.match(/^\.\.\s+([\w:-]+)::\s*(.*)$/);
    if (dir) {
      const name = dir[1]!.toLowerCase();
      const arg = dir[2]!.trim();
      const { next: after, body } = block(i + 1, ind);
      const opts: Record<string, string> = {};
      let k = 0;
      while (k < body.length && /^\s*:[\w-]+:/.test(body[k]!)) {
        const o = body[k]!.trim().match(/^:([\w-]+):\s*(.*)$/)!;
        opts[o[1]!] = o[2]!;
        k++;
      }
      const content = body.slice(k);
      const inner = () => convert(dedent(content), ctx);
      i = after;
      if (DROP.has(name)) continue;
      if (CODE.has(name)) out.push(fence(content, name === 'parsed-literal' ? '' : arg, pad));
      else if (name === 'math') {
        const raw = dedent([arg, ...content]);
        if (raw.some((l) => /\\begin\{algorithm\}/.test(l))) {
          out.push(...latexAlgorithmToMd(raw, pad));
          continue;
        }
        const groups: string[][] = [];
        let cur: string[] = [];
        for (const l of raw) {
          if (l.trim()) cur.push(l);
          else if (cur.length) {
            groups.push(cur);
            cur = [];
          }
        }
        if (cur.length) groups.push(cur);
        for (let g = 0; g < groups.length; g++) {
          const bodyLines = groups[g]!;
          const aligned = bodyLines.some((l) => /(?:^|[^\\])&/.test(l)) && !/^\s*\\begin\{/.test(bodyLines[0]!);
          const innerLines = aligned ? ['\\begin{aligned}', ...bodyLines, '\\end{aligned}'] : bodyLines;
          if (g > 0) out.push('');
          out.push(`${pad}$$`, ...innerLines.map((l) => pad + l), `${pad}$$`);
        }
      }
      else if (name === 'image' || name === 'figure') {
        const caption = convert(dedent(content), ctx).trim();
        out.push('', `${pad}![${(opts.alt ?? caption.split('\n')[0] ?? '').replace(/[[\]]/g, '')}](${arg})`, '');
        if (caption) out.push(...caption.split('\n').map((l) => pad + l), '');
      } else if (ADMONITIONS[name]) out.push(...`[!${ADMONITIONS[name]}]\n${[arg, inner()].filter(Boolean).join('\n\n')}`.split('\n').map((l) => `${pad}> ${l}`.trimEnd()));
      else if (name === 'admonition') out.push(`${pad}:::note[${inline(arg, ctx)}]`, inner(), `${pad}:::`);
      else if (name === 'option') out.push(...(arg ? [`${pad}- \`${arg}\``, ''] : []), ...inner().split('\n').map((l) => (l ? `${pad}  ${l}` : '')));
      else if (name === 'sidebar' || name === 'topic' || name === 'rubric') out.push(...(arg ? [`${pad}**${inline(arg, ctx)}**`, ''] : []), inner());
      else out.push(inner());
      continue;
    }
    const target = trimmed.match(/^\.\.\s+_([^:]+):\s*(\S*)\s*$/);
    if (target) {
      if (!target[2]) out.push('', `${pad}<a id="${target[1]!.trim().replace(/\s+/g, '-').toLowerCase()}"></a>`, '');
      i++;
      continue;
    }
    if (trimmed.startsWith('..')) {
      i = block(i + 1, ind).next; // comment or substitution definition
      continue;
    }

    // Line blocks (`| text`); a bare `|` is a spacer.
    if (/^\|(\s|$)/.test(trimmed)) {
      if (trimmed.length > 1) out.push(`${pad}${inline(trimmed.slice(2), ctx)}  `);
      i++;
      continue;
    }

    // Tables stay preformatted.
    if (/^(\+[-=+]+\+|=+(\s+=+)+)\s*$/.test(trimmed)) {
      const { next: after, body } = block(i + 1, ind - 1);
      out.push(fence([line, ...body], 'text', pad));
      i = after;
      continue;
    }

    // Lists.
    const item = line.match(/^(\s*)([-*+•]|\d+[.)]|#\.|[a-zA-Z][.)]|\(\d+\))\s+/);
    if (item) {
      listContent = item[0].length;
      out.push(inline(line.replace(/^(\s*)#\./, '$11.'), ctx));
      i++;
      continue;
    }

    // Indented text outside a list item is a block quote (markdown would read it as code).
    if (ind > 0 && (listContent < 0 || ind < listContent) && out[out.length - 1] === '') {
      const { next: after, body } = block(i, ind - 1);
      out.push(...convert(dedent(body), ctx).split('\n').map((l) => `> ${l}`.trimEnd()));
      i = after;
      continue;
    }
    if (ind === 0) listContent = -1;

    // Field list entry.
    const field = trimmed.match(/^:([\w\s-]+):\s*(.*)$/);
    if (ind === 0 && field) {
      out.push(`**${field[1]}:** ${inline(field[2]!, ctx)}`, '');
      i++;
      continue;
    }

    // Paragraph; a trailing `::` introduces a literal block.
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !(para.length && /^\s*\.\.\s/.test(lines[i]!))) para.push(lines[i++]!);
    let text = para.join('\n');
    const literal = /::\s*$/.test(text);
    // `text::` -> `text:`, `text ::` -> `text`, a lone `::` disappears.
    if (literal) text = text.trim() === '::' ? '' : text.replace(/(\s?)::\s*$/, (_, sp: string) => (sp ? '' : ':'));
    if (text.trim()) out.push(inline(text, ctx));
    if (literal) {
      let j = i;
      while (j < lines.length && !lines[j]!.trim()) j++;
      if (j < lines.length && indentOf(lines[j]!) > ind) {
        const { next: after, body } = block(j, ind);
        out.push('', fence(body, 'text', pad));
        i = after;
      }
    }
  }
  return out.join('\n');
}

export function rstToMarkdown(src: string): string {
  const text = src.replace(/\r\n?/g, '\n').replace(/\t/g, '        ');
  const targets = new Map<string, string>();
  for (const m of text.matchAll(/^\s*\.\.\s+_([^:]+):\s+(\S+)\s*$/gm)) targets.set(m[1]!.trim().toLowerCase(), m[2]!);
  return convert(text.split('\n'), { levels: [], targets });
}
