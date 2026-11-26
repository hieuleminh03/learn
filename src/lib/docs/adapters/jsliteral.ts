/**
 * Parses the object/array literal assigned in a config file such as Docusaurus `sidebars.js`
 * (`module.exports = {…}`), without running it: third-party code is never executed.
 * Supports objects, arrays, strings, numbers, booleans, null, comments and trailing commas.
 * Returns null on anything else (calls, spreads, variables).
 */
export function parseJsLiteral(src: string): unknown {
  const start = src.search(/[{[]/);
  if (start === -1) return null;
  let i = start;
  const fail = (): never => {
    throw new Error('unsupported');
  };
  const ws = () => {
    for (;;) {
      while (i < src.length && /\s/.test(src[i]!)) i++;
      if (src.startsWith('//', i)) i = src.indexOf('\n', i) === -1 ? src.length : src.indexOf('\n', i);
      else if (src.startsWith('/*', i)) i = src.indexOf('*/', i) === -1 ? src.length : src.indexOf('*/', i) + 2;
      else return;
    }
  };
  const str = (): string => {
    const q = src[i++]!;
    let out = '';
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') {
        const c = src[i + 1]!;
        out += c === 'n' ? '\n' : c === 't' ? '\t' : c;
        i += 2;
      } else {
        if (q === '`' && src.startsWith('${', i)) fail();
        out += src[i++];
      }
    }
    i++;
    return out;
  };
  const value = (): unknown => {
    ws();
    const c = src[i];
    if (c === '{') {
      i++;
      const obj: Record<string, unknown> = {};
      for (;;) {
        ws();
        if (src[i] === '}') {
          i++;
          return obj;
        }
        let key: string;
        if (src[i] === '"' || src[i] === "'" || src[i] === '`') key = str();
        else {
          const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
          if (!m) fail();
          key = m![0];
          i += key.length;
        }
        ws();
        if (src[i++] !== ':') fail();
        obj[key] = value();
        ws();
        if (src[i] === ',') i++;
      }
    }
    if (c === '[') {
      i++;
      const arr: unknown[] = [];
      for (;;) {
        ws();
        if (src[i] === ']') {
          i++;
          return arr;
        }
        arr.push(value());
        ws();
        if (src[i] === ',') i++;
      }
    }
    if (c === '"' || c === "'" || c === '`') return str();
    const lit = /^(true|false|null|-?\d+(\.\d+)?)/.exec(src.slice(i));
    if (!lit) fail();
    i += lit![0].length;
    return lit![0] === 'true' ? true : lit![0] === 'false' ? false : lit![0] === 'null' ? null : Number(lit![0]);
  };
  try {
    return value();
  } catch {
    return null;
  }
}
