// Pure synchronous, zero-dependency lexical syntax highlighter for C++20, Python 3, Java 21,
// JS/TS, Rust, Go, SQL, Shell, HTTP, and JSON.
// Invariant: stripping `<span ...>` tags and unescaping HTML entities ALWAYS equals `code` 1:1
// (exact spaces, tabs, and newlines preserved for pixel-aligned `<textarea>` editor overlays).

export const SYNTAX_HIGHLIGHT_CSS = `
.tok-kw  { color: #b4236c; font-weight: 550; }
.tok-ty  { color: #0f6cbd; }
.tok-fn  { color: #6f42c1; }
.tok-str { color: #197347; }
.tok-num { color: #b45309; }
.tok-cmt { color: #6e7781; font-style: italic; }
.tok-pp  { color: #9a3412; }
.tok-op  { color: #57606a; }

html[data-theme="dark"] .tok-kw,
[data-theme="dark"] .tok-kw  { color: #ff7ab2; font-weight: 500; }
html[data-theme="dark"] .tok-ty,
[data-theme="dark"] .tok-ty  { color: #6cb6ff; }
html[data-theme="dark"] .tok-fn,
[data-theme="dark"] .tok-fn  { color: #d2a8ff; }
html[data-theme="dark"] .tok-str,
[data-theme="dark"] .tok-str { color: #7ee787; }
html[data-theme="dark"] .tok-num,
[data-theme="dark"] .tok-num { color: #ffa657; }
html[data-theme="dark"] .tok-cmt,
[data-theme="dark"] .tok-cmt { color: #8b949e; font-style: italic; }
html[data-theme="dark"] .tok-pp,
[data-theme="dark"] .tok-pp  { color: #ffa198; }
html[data-theme="dark"] .tok-op,
[data-theme="dark"] .tok-op  { color: #9ca3af; }
`;

type LangFamily = 'cpp' | 'python' | 'java' | 'js' | 'rust' | 'go' | 'sql' | 'sh' | 'http' | 'json' | 'plain';

function normalizeLang(raw?: string): LangFamily {
  const s = (raw || '').trim().toLowerCase();
  if (!s) return 'plain';
  if (s === 'cpp' || s === 'c++' || s === 'cc' || s === 'cxx' || s === 'hpp' || s === 'c' || s === 'h') return 'cpp';
  if (s === 'python' || s === 'py' || s === 'python3' || s === 'py3') return 'python';
  if (s === 'java' || s === 'kotlin' || s === 'kt' || s === 'csharp' || s === 'cs') return 'java';
  if (s === 'js' || s === 'javascript' || s === 'jsx' || s === 'ts' || s === 'typescript' || s === 'tsx' || s === 'mjs') return 'js';
  if (s === 'rust' || s === 'rs') return 'rust';
  if (s === 'go' || s === 'golang') return 'go';
  if (s === 'sql' || s === 'postgres' || s === 'postgresql' || s === 'sqlite' || s === 'mysql') return 'sql';
  if (s === 'sh' || s === 'bash' || s === 'zsh' || s === 'shell' || s === 'yaml' || s === 'yml' || s === 'toml') return 'sh';
  if (s === 'http') return 'http';
  if (s === 'json' || s === 'jsonc') return 'json';
  return 'plain';
}

function escHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

function wrapToken(cls: string, raw: string): string {
  if (!raw) return '';
  if (!raw.includes('\n')) return `<span class="${cls}">${escHtml(raw)}</span>`;
  return raw
    .split('\n')
    .map((line) => (line ? `<span class="${cls}">${escHtml(line)}</span>` : ''))
    .join('\n');
}

const CPP_KW = new Set([
  'alignas', 'alignof', 'and', 'asm', 'break', 'case', 'catch', 'class', 'co_await', 'co_return', 'co_yield',
  'concept', 'const', 'consteval', 'constexpr', 'constinit', 'const_cast', 'continue', 'decltype', 'default',
  'delete', 'do', 'dynamic_cast', 'else', 'enum', 'explicit', 'export', 'extern', 'false', 'final', 'for',
  'friend', 'goto', 'if', 'inline', 'mutable', 'namespace', 'new', 'noexcept', 'not', 'nullptr', 'operator',
  'or', 'override', 'private', 'protected', 'public', 'reinterpret_cast', 'requires', 'return', 'sizeof',
  'static', 'static_assert', 'static_cast', 'struct', 'switch', 'template', 'this', 'throw', 'true', 'try',
  'typedef', 'typeid', 'typename', 'union', 'using', 'virtual', 'volatile', 'while',
]);

const CPP_TY = new Set([
  'auto', 'bool', 'char', 'char8_t', 'char16_t', 'char32_t', 'double', 'float', 'int', 'long', 'short',
  'signed', 'unsigned', 'void', 'wchar_t', 'size_t', 'ssize_t', 'ptrdiff_t', 'intptr_t', 'uintptr_t',
  'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', '__int128',
  'string', 'string_view', 'vector', 'array', 'deque', 'list', 'forward_list', 'set', 'multiset', 'map',
  'multimap', 'unordered_set', 'unordered_multiset', 'unordered_map', 'unordered_multimap', 'stack',
  'queue', 'priority_queue', 'pair', 'tuple', 'optional', 'variant', 'span', 'bitset', 'complex',
  'unique_ptr', 'shared_ptr', 'weak_ptr', 'function', 'mutex', 'atomic', 'std',
]);

const PY_KW = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def',
  'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is',
  'lambda', 'match', 'case', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
]);

const PY_TY = new Set([
  'int', 'float', 'str', 'bytes', 'bool', 'list', 'dict', 'set', 'frozenset', 'tuple', 'object', 'type',
  'Optional', 'List', 'Dict', 'Set', 'Tuple', 'Any', 'Callable', 'Iterable', 'Iterator', 'Sequence',
  'deque', 'defaultdict', 'Counter', 'Self',
]);

const JAVA_KW = new Set([
  'abstract', 'assert', 'break', 'case', 'catch', 'class', 'continue', 'default', 'do', 'else', 'enum',
  'extends', 'false', 'final', 'finally', 'for', 'if', 'implements', 'import', 'instanceof', 'interface',
  'native', 'new', 'null', 'package', 'permits', 'private', 'protected', 'public', 'record', 'return',
  'sealed', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws',
  'transient', 'true', 'try', 'volatile', 'while', 'yield',
]);

const JAVA_TY = new Set([
  'boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'var', 'void',
  'String', 'StringBuilder', 'StringBuffer', 'Object', 'Integer', 'Long', 'Double', 'Float', 'Boolean',
  'Character', 'Byte', 'Short', 'Math', 'System', 'Arrays', 'Collections', 'Comparator', 'Optional',
  'List', 'ArrayList', 'LinkedList', 'Map', 'HashMap', 'TreeMap', 'LinkedHashMap', 'Set', 'HashSet',
  'TreeSet', 'Queue', 'Deque', 'ArrayDeque', 'PriorityQueue', 'Stack', 'Scanner', 'BufferedReader',
  'InputStreamReader', 'PrintWriter', 'StringTokenizer', 'BigInteger', 'BigDecimal',
]);

const JS_KW = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
  'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'keyof', 'let', 'new', 'null', 'of',
  'private', 'protected', 'public', 'readonly', 'return', 'satisfies', 'static', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
]);

const JS_TY = new Set([
  'string', 'number', 'boolean', 'bigint', 'symbol', 'any', 'unknown', 'never', 'object', 'Record',
  'Partial', 'Required', 'Readonly', 'Pick', 'Omit', 'Promise', 'Array', 'Map', 'Set', 'WeakMap',
  'WeakSet', 'Date', 'RegExp', 'Error', 'Uint8Array', 'Int32Array', 'Float64Array', 'Buffer',
]);

const RUST_KW = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern',
  'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub',
  'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe',
  'use', 'where', 'while',
]);

const RUST_TY = new Set([
  'bool', 'char', 'str', 'i8', 'i16', 'i32', 'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128',
  'usize', 'f32', 'f64', 'String', 'Vec', 'VecDeque', 'HashMap', 'HashSet', 'BTreeMap', 'BTreeSet',
  'BinaryHeap', 'Option', 'Some', 'None', 'Result', 'Ok', 'Err', 'Box', 'Rc', 'Arc', 'Cell', 'RefCell', 'Mutex',
]);

const GO_KW = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for',
  'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select',
  'struct', 'switch', 'type', 'var', 'true', 'false', 'nil',
]);

const GO_TY = new Set([
  'any', 'bool', 'byte', 'comparable', 'complex64', 'complex128', 'error', 'float32', 'float64',
  'int', 'int8', 'int16', 'int32', 'int64', 'rune', 'string', 'uint', 'uint8', 'uint16', 'uint32',
  'uint64', 'uintptr', 'context', 'Context', 'WaitGroup', 'Mutex',
]);

const SQL_KW = new Set([
  'select', 'from', 'where', 'and', 'or', 'not', 'in', 'exists', 'between', 'like', 'ilike', 'is', 'null',
  'true', 'false', 'as', 'join', 'inner', 'left', 'right', 'full', 'outer', 'cross', 'on', 'using',
  'group', 'by', 'having', 'order', 'asc', 'desc', 'limit', 'offset', 'union', 'all', 'distinct',
  'insert', 'into', 'values', 'update', 'set', 'delete', 'returning', 'create', 'alter', 'drop',
  'table', 'index', 'unique', 'primary', 'key', 'foreign', 'references', 'default', 'check', 'with',
  'recursive', 'case', 'when', 'then', 'else', 'end', 'begin', 'commit', 'rollback', 'transaction',
  'for', 'over', 'partition', 'explain', 'analyze', 'vacuum',
]);

const SQL_TY = new Set([
  'int', 'integer', 'bigint', 'smallint', 'serial', 'bigserial', 'numeric', 'decimal', 'real',
  'double', 'float', 'boolean', 'bool', 'char', 'varchar', 'text', 'bytea', 'blob', 'date', 'time',
  'timestamp', 'timestamptz', 'interval', 'uuid', 'json', 'jsonb',
]);

const SH_KW = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case', 'esac',
  'function', 'return', 'exit', 'export', 'local', 'readonly', 'set', 'unset', 'true', 'false',
  'echo', 'cd', 'pwd', 'sudo', 'curl', 'git', 'npm', 'node', 'python', 'python3', 'cargo', 'go',
]);

const HTTP_KW = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE', 'HTTP']);

function isIdentStart(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95 || ch === 36;
}

function isIdentPart(ch: number): boolean {
  return isIdentStart(ch) || (ch >= 48 && ch <= 57);
}

function isDigit(ch: number): boolean {
  return ch >= 48 && ch <= 57;
}

function isHexDigit(ch: number): boolean {
  return isDigit(ch) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102);
}

function getLangTables(family: LangFamily): { kw: Set<string>; ty: Set<string>; caseInsensitive?: boolean } {
  switch (family) {
    case 'cpp': return { kw: CPP_KW, ty: CPP_TY };
    case 'python': return { kw: PY_KW, ty: PY_TY };
    case 'java': return { kw: JAVA_KW, ty: JAVA_TY };
    case 'js': return { kw: JS_KW, ty: JS_TY };
    case 'rust': return { kw: RUST_KW, ty: RUST_TY };
    case 'go': return { kw: GO_KW, ty: GO_TY };
    case 'sql': return { kw: SQL_KW, ty: SQL_TY, caseInsensitive: true };
    case 'sh': return { kw: SH_KW, ty: new Set() };
    case 'http': return { kw: HTTP_KW, ty: new Set() };
    case 'json': return { kw: new Set(['true', 'false', 'null']), ty: new Set() };
    default: return { kw: CPP_KW, ty: CPP_TY };
  }
}

export function highlightCodeHtml(code: string, lang?: string): string {
  if (!code) return '';
  try {
    const family = normalizeLang(lang);
    if (family === 'plain' && lang === 'text') return escHtml(code);

    const { kw, ty, caseInsensitive } = getLangTables(family);
    const n = code.length;
    let i = 0;
    let out = '';

    while (i < n) {
      const ch = code.charCodeAt(i);
      const c = code[i]!;
      const next = i + 1 < n ? code[i + 1]! : '';

      // 1. HTTP Headers (`Header-Name:` at start of line)
      if (family === 'http' && (i === 0 || code[i - 1] === '\n')) {
        const lineEnd = code.indexOf('\n', i);
        const end = lineEnd === -1 ? n : lineEnd;
        const colon = code.indexOf(':', i);
        if (colon > i && colon < end && /^[A-Za-z0-9-]+$/.test(code.slice(i, colon))) {
          out += wrapToken('tok-ty', code.slice(i, colon)) + wrapToken('tok-op', ':');
          i = colon + 1;
          continue;
        }
      }

      // 2. C/C++ Preprocessor directives (`#include <bits/stdc++.h>`, `#define`, `#pragma`)
      if (family === 'cpp' && c === '#') {
        let lineStart = i - 1;
        while (lineStart >= 0 && (code[lineStart] === ' ' || code[lineStart] === '\t')) lineStart--;
        if (lineStart < 0 || code[lineStart] === '\n') {
          let end = i + 1;
          while (end < n && code[end] !== '\n') {
            if (code[end] === '\\' && end + 1 < n && code[end + 1] === '\n') {
              end += 2;
            } else {
              end++;
            }
          }
          out += wrapToken('tok-pp', code.slice(i, end));
          i = end;
          continue;
        }
      }

      // 3. Comments (`//`, `/* */`, `#` for py/sh, `--` for sql)
      if (c === '/' && next === '/' && family !== 'python' && family !== 'sql' && family !== 'sh' && family !== 'http') {
        const nl = code.indexOf('\n', i + 2);
        const end = nl === -1 ? n : nl;
        out += wrapToken('tok-cmt', code.slice(i, end));
        i = end;
        continue;
      }
      if (c === '/' && next === '*' && family !== 'python' && family !== 'sh' && family !== 'http') {
        const close = code.indexOf('*/', i + 2);
        const end = close === -1 ? n : close + 2;
        out += wrapToken('tok-cmt', code.slice(i, end));
        i = end;
        continue;
      }
      if (c === '#' && (family === 'python' || family === 'sh')) {
        const nl = code.indexOf('\n', i + 1);
        const end = nl === -1 ? n : nl;
        out += wrapToken('tok-cmt', code.slice(i, end));
        i = end;
        continue;
      }
      if (c === '-' && next === '-' && family === 'sql') {
        const nl = code.indexOf('\n', i + 2);
        const end = nl === -1 ? n : nl;
        out += wrapToken('tok-cmt', code.slice(i, end));
        i = end;
        continue;
      }

      // 4. Decorators / Attributes (`@Override`, `@dataclass`, `#[derive(...)]`)
      if (c === '@' && i + 1 < n && isIdentStart(code.charCodeAt(i + 1)) && (family === 'java' || family === 'python' || family === 'js')) {
        let end = i + 2;
        while (end < n && (isIdentPart(code.charCodeAt(end)) || code[end] === '.')) end++;
        out += wrapToken('tok-pp', code.slice(i, end));
        i = end;
        continue;
      }
      if (family === 'rust' && c === '#' && (next === '[' || (next === '!' && code[i + 2] === '['))) {
        const close = code.indexOf(']', i + 2);
        if (close !== -1 && close - i < 160) {
          out += wrapToken('tok-pp', code.slice(i, close + 1));
          i = close + 1;
          continue;
        }
      }

      // 5. C++ Raw String Literals `R"delim(...)delim"`
      if (family === 'cpp' && c === 'R' && next === '"') {
        const paren = code.indexOf('(', i + 2);
        if (paren !== -1 && paren - (i + 2) <= 16 && !/[\s)\\]/.test(code.slice(i + 2, paren))) {
          const delim = code.slice(i + 2, paren);
          const closeSeq = `)${delim}"`;
          const closeIdx = code.indexOf(closeSeq, paren + 1);
          const end = closeIdx === -1 ? n : closeIdx + closeSeq.length;
          out += wrapToken('tok-str', code.slice(i, end));
          i = end;
          continue;
        }
      }

      // 6. Python prefixed strings (`f"..."`, `r'...'`, `b"""..."""`, `fr"..."`)
      if (
        family === 'python' &&
        (c === 'f' || c === 'r' || c === 'b' || c === 'u' || c === 'F' || c === 'R' || c === 'B')
      ) {
        let pEnd = i + 1;
        if (
          pEnd < n &&
          (code[pEnd] === 'f' || code[pEnd] === 'r' || code[pEnd] === 'b' || code[pEnd] === 'F' || code[pEnd] === 'R' || code[pEnd] === 'B')
        ) {
          pEnd++;
        }
        if (pEnd < n && (code[pEnd] === '"' || code[pEnd] === "'")) {
          const q = code[pEnd]!;
          if (code[pEnd + 1] === q && code[pEnd + 2] === q) {
            const triple = q + q + q;
            const closeIdx = code.indexOf(triple, pEnd + 3);
            const end = closeIdx === -1 ? n : closeIdx + 3;
            out += wrapToken('tok-str', code.slice(i, end));
            i = end;
            continue;
          }
          let end = pEnd + 1;
          while (end < n && code[end] !== '\n') {
            if (code[end] === '\\') {
              end = Math.min(n, end + 2);
            } else if (code[end] === q) {
              end++;
              break;
            } else {
              end++;
            }
          }
          out += wrapToken('tok-str', code.slice(i, end));
          i = end;
          continue;
        }
      }

      // 7. Triple-quoted strings (`"""..."""` in Python/Java 21 text blocks, `'''...'''` in Python)
      if ((c === '"' || c === "'") && next === c && code[i + 2] === c && (family === 'python' || (family === 'java' && c === '"'))) {
        const triple = c + c + c;
        const closeIdx = code.indexOf(triple, i + 3);
        const end = closeIdx === -1 ? n : closeIdx + 3;
        out += wrapToken('tok-str', code.slice(i, end));
        i = end;
        continue;
      }

      // 8. Standard Strings & Character Literals (`"..."`, `'...'`, `` `...` ``)
      // Avoid treating Rust lifetime `'a` as an unclosed string!
      if (c === '"' || c === "'" || (c === '`' && (family === 'js' || family === 'go' || family === 'sql' || family === 'sh'))) {
        if (family === 'rust' && c === "'" && i + 1 < n && isIdentStart(code.charCodeAt(i + 1)) && code[i + 2] !== "'") {
          let end = i + 2;
          while (end < n && isIdentPart(code.charCodeAt(end))) end++;
          out += wrapToken('tok-ty', code.slice(i, end));
          i = end;
          continue;
        }
        const allowMultiLine = c === '`';
        let end = i + 1;
        while (end < n) {
          const cur = code[end]!;
          if (cur === '\\' && !(family === 'go' && c === '`')) {
            end = Math.min(n, end + 2);
          } else if (cur === c) {
            end++;
            break;
          } else if (cur === '\n' && !allowMultiLine) {
            break;
          } else {
            end++;
          }
        }
        // In JSON, `"key":` before `:` highlights nicely as property type
        if (family === 'json' && c === '"') {
          let look = end;
          while (look < n && (code[look] === ' ' || code[look] === '\t')) look++;
          if (code[look] === ':') {
            out += wrapToken('tok-ty', code.slice(i, end));
            i = end;
            continue;
          }
        }
        out += wrapToken('tok-str', code.slice(i, end));
        i = end;
        continue;
      }

      // 9. Numeric Literals (`0xFF`, `0b1010`, `1_000_000`, `1'000'000`, `3.14e-9`, `100ULL`)
      if (isDigit(ch) || (c === '.' && i + 1 < n && isDigit(code.charCodeAt(i + 1)))) {
        let end = i;
        if (c === '0' && (next === 'x' || next === 'X' || next === 'b' || next === 'B' || next === 'o' || next === 'O')) {
          end += 2;
          while (end < n && (isHexDigit(code.charCodeAt(end)) || code[end] === '_' || (family === 'cpp' && code[end] === "'"))) {
            end++;
          }
        } else {
          while (end < n && (isDigit(code.charCodeAt(end)) || code[end] === '_' || (family === 'cpp' && code[end] === "'"))) {
            end++;
          }
          if (end < n && code[end] === '.' && code[end + 1] !== '.') {
            end++;
            while (end < n && (isDigit(code.charCodeAt(end)) || code[end] === '_')) end++;
          }
          if (end < n && (code[end] === 'e' || code[end] === 'E')) {
            let eEnd = end + 1;
            if (eEnd < n && (code[eEnd] === '+' || code[eEnd] === '-')) eEnd++;
            if (eEnd < n && isDigit(code.charCodeAt(eEnd))) {
              end = eEnd + 1;
              while (end < n && (isDigit(code.charCodeAt(end)) || code[end] === '_')) end++;
            }
          }
        }
        while (end < n && isIdentStart(code.charCodeAt(end))) end++;
        out += wrapToken('tok-num', code.slice(i, end));
        i = end;
        continue;
      }

      // 10. Identifiers: Keywords, Built-in Types, PascalCase Types, or Function Calls
      if (isIdentStart(ch)) {
        let end = i + 1;
        while (end < n && isIdentPart(code.charCodeAt(end))) end++;
        const word = code.slice(i, end);
        const lookup = caseInsensitive ? word.toLowerCase() : word;

        if (kw.has(lookup)) {
          out += wrapToken('tok-kw', word);
        } else if (ty.has(lookup)) {
          out += wrapToken('tok-ty', word);
        } else {
          let look = end;
          while (look < n && (code[look] === ' ' || code[look] === '\t')) look++;
          if (code[look] === '(') {
            out += wrapToken('tok-fn', word);
          } else if (
            (family === 'java' || family === 'js' || family === 'rust' || family === 'go') &&
            ch >= 65 &&
            ch <= 90 &&
            /[a-z]/.test(word)
          ) {
            out += wrapToken('tok-ty', word);
          } else {
            out += escHtml(word);
          }
        }
        i = end;
        continue;
      }

      // 11. Operators
      if ('+-*/%=<>!&|^~?:'.includes(c)) {
        let end = i + 1;
        while (end < n && '+-*/%=<>!&|^~?:'.includes(code[end]!)) end++;
        out += wrapToken('tok-op', code.slice(i, end));
        i = end;
        continue;
      }

      // 12. Whitespace & structural punctuation (preserved verbatim)
      let end = i + 1;
      while (
        end < n &&
        !isIdentStart(code.charCodeAt(end)) &&
        !isDigit(code.charCodeAt(end)) &&
        !'#/-\'"`@+-*%=<>!&|^~?:.'.includes(code[end]!)
      ) {
        end++;
      }
      out += escHtml(code.slice(i, end));
      i = end;
    }

    return out;
  } catch {
    return escHtml(code);
  }
}
