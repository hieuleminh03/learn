/**
 * MDX parsed as plain markdown: JSX tags with `{expression}` attributes or `/>` are not HTML to a
 * CommonMark parser, so they are rewritten into plain HTML tags first. The sanitizer later unwraps
 * every component that has no explicit mapping.
 */

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\s+/g, ' ');

/** Index of the `}` closing the `{` at `k` (quotes respected), or the last index. */
function closeBrace(s: string, k: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = k; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === quote && s[i - 1] !== '\\') quote = null;
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return s.length - 1;
}

/** JSX attributes -> HTML attributes: `a={x}` becomes `a="x"`, bare `{...spread}` is dropped. */
function htmlAttrs(s: string): string {
  let out = '';
  let k = 0;
  const skipWs = () => {
    while (k < s.length && /\s/.test(s[k]!)) k++;
  };
  while (k < s.length) {
    skipWs();
    if (k >= s.length) break;
    if (s[k] === '{') {
      k = closeBrace(s, k) + 1;
      continue;
    }
    const name = /^[\w:.-]+/.exec(s.slice(k))?.[0];
    if (!name) {
      k++;
      continue;
    }
    k += name.length;
    skipWs();
    if (s[k] !== '=') {
      out += ` ${name}`;
      continue;
    }
    k++;
    skipWs();
    const q = s[k];
    if (q === '"' || q === "'") {
      const end = s.indexOf(q, k + 1);
      const stop = end === -1 ? s.length : end;
      out += ` ${name}="${esc(s.slice(k + 1, stop))}"`;
      k = stop + 1;
    } else if (q === '{') {
      const end = closeBrace(s, k);
      out += ` ${name}="${esc(s.slice(k + 1, end).trim())}"`;
      k = end + 1;
    } else {
      const v = /^\S+/.exec(s.slice(k))?.[0] ?? '';
      out += ` ${name}="${esc(v)}"`;
      k += v.length;
    }
  }
  return out;
}

/** Rewrites component tags that a markdown parser would not see as HTML; leaves other text alone. */
function fixJsxTags(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, lt);
    const m = /^<([A-Z][\w.]*)/.exec(text.slice(lt, lt + 80));
    if (!m) {
      out += '<';
      i = lt + 1;
      continue;
    }
    let j = lt + m[0].length;
    let quote: string | null = null;
    for (; j < text.length; j++) {
      const c = text[j]!;
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '{') j = closeBrace(text, j);
      else if (c === '>') break;
    }
    if (j >= text.length) {
      out += text.slice(lt);
      break;
    }
    const tag = text.slice(lt, j + 1);
    const selfClosing = /\/\s*>$/.test(tag);
    if (!selfClosing && !tag.includes('{')) out += tag;
    else {
      const attrs = tag.slice(m[0].length, selfClosing ? tag.lastIndexOf('/') : -1);
      out += `<${m[1]}${htmlAttrs(attrs)}>${selfClosing ? `</${m[1]}>` : ''}`;
    }
    i = j + 1;
  }
  return out;
}

/** Splits markdown into alternating prose / fenced-code chunks so prose rewrites skip code. */
function mapProse(text: string, fn: (prose: string) => string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let buf: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (buf.length) out.push(fn(buf.join('\n')));
    buf = [];
  };
  for (const line of lines) {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (!fence && f) {
      flush();
      fence = f[1]!;
      out.push(line);
    } else if (fence) {
      out.push(line);
      if (f && f[1]![0] === fence[0] && f[1]!.length >= fence.length && line.trim() === f[1]) fence = null;
    } else buf.push(line);
  }
  flush();
  return out.join('\n');
}

/**
 * MDX -> markdown with HTML tags: drops import/export lines and JSX comments, keeps the PyTorch branch of
 * Hugging Face `{#if fw === 'pt'}` blocks, and turns component tags into HTML.
 */
export function prepareMdx(text: string): string {
  const pt = text
    .replace(/^\{#if fw === ['"]pt['"]\}[ \t]*\r?\n([\s\S]*?)^\{:else\}[ \t]*\r?\n[\s\S]*?^\{\/if\}[ \t]*$/gm, '$1')
    .replace(/^\{#if fw === ['"]tf['"]\}[ \t]*\r?\n[\s\S]*?^\{:else\}[ \t]*\r?\n([\s\S]*?)^\{\/if\}[ \t]*$/gm, '$1');
  return mapProse(pt, (prose) =>
    fixJsxTags(
      prose
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
        .replace(/^(import|export)\s.*$/gm, '')
        .replace(/^\{[#:/](if|else)\b[^}\n]*\}[ \t]*$/gm, ''),
    ),
  );
}
