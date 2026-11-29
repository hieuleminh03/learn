// Strict-CSP, XSS-safe technical Markdown + KaTeX renderer, interactive widget parser, syntax highlighter, and SVG sanitizer for Ask / Task workspace.
import katex from 'katex';
import { highlightCodeHtml } from './code-highlight';

export interface AiCitation {
  index: number;
  sourceId: string;
  sourceTitle: string;
  title: string;
  heading?: string;
  page?: number;
  href: string;
  external?: boolean;
}

export interface QuestionWidgetData {
  question: string;
  options: string[];
  allowCustom: boolean;
}

export type WidgetKind = 'question' | 'diagram' | 'canvas';

export type AiSegment =
  | { type: 'markdown'; text: string }
  | { type: 'question'; data: QuestionWidgetData }
  | { type: 'diagram'; svg: string; rawSvg: string }
  | { type: 'canvas'; html: string; title?: string }
  | { type: 'widget-loading'; kind: WidgetKind };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Allow only safe relative paths (/..., #...) or http(s) URLs; reject javascript:, data:, vbscript:, //. */
export function safeHref(raw: string): { href: string; external: boolean } | null {
  const cleaned = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
    return { href: cleaned, external: false };
  }
  if (cleaned.startsWith('#')) {
    return { href: cleaned, external: false };
  }
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const u = new URL(cleaned);
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        return { href: u.href, external: true };
      }
    } catch {
      return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Strict allowlist-based SVG sanitizer (zero-dep, works in browser & Node)
// ---------------------------------------------------------------------------

const ALLOWED_SVG_TAGS: Record<string, string> = {
  svg: 'svg',
  g: 'g',
  defs: 'defs',
  title: 'title',
  desc: 'desc',
  marker: 'marker',
  clippath: 'clipPath',
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  stop: 'stop',
  path: 'path',
  rect: 'rect',
  circle: 'circle',
  ellipse: 'ellipse',
  line: 'line',
  polyline: 'polyline',
  polygon: 'polygon',
  text: 'text',
  tspan: 'tspan',
  textpath: 'textPath',
  use: 'use',
  pattern: 'pattern',
};

const DROP_SUBTREE_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'style',
  'audio',
  'video',
  'image',
  'feimage',
  'a',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
  'listener',
  'meta',
  'link',
]);

const ALLOWED_SVG_ATTRS: Record<string, string> = {
  viewbox: 'viewBox',
  preserveaspectratio: 'preserveAspectRatio',
  xmlns: 'xmlns',
  width: 'width',
  height: 'height',
  x: 'x',
  y: 'y',
  x1: 'x1',
  y1: 'y1',
  x2: 'x2',
  y2: 'y2',
  cx: 'cx',
  cy: 'cy',
  r: 'r',
  rx: 'rx',
  ry: 'ry',
  d: 'd',
  points: 'points',
  fill: 'fill',
  'fill-opacity': 'fill-opacity',
  'fill-rule': 'fill-rule',
  stroke: 'stroke',
  'stroke-width': 'stroke-width',
  'stroke-linecap': 'stroke-linecap',
  'stroke-linejoin': 'stroke-linejoin',
  'stroke-dasharray': 'stroke-dasharray',
  'stroke-dashoffset': 'stroke-dashoffset',
  'stroke-opacity': 'stroke-opacity',
  opacity: 'opacity',
  transform: 'transform',
  id: 'id',
  class: 'class',
  'font-family': 'font-family',
  'font-size': 'font-size',
  'font-weight': 'font-weight',
  'font-style': 'font-style',
  'text-anchor': 'text-anchor',
  'dominant-baseline': 'dominant-baseline',
  'alignment-baseline': 'alignment-baseline',
  'letter-spacing': 'letter-spacing',
  dx: 'dx',
  dy: 'dy',
  rotate: 'rotate',
  textlength: 'textLength',
  'marker-end': 'marker-end',
  'marker-start': 'marker-start',
  'marker-mid': 'marker-mid',
  markerwidth: 'markerWidth',
  markerheight: 'markerHeight',
  markerunits: 'markerUnits',
  refx: 'refX',
  refy: 'refY',
  orient: 'orient',
  offset: 'offset',
  'stop-color': 'stop-color',
  'stop-opacity': 'stop-opacity',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
  'clip-path': 'clip-path',
  patternunits: 'patternUnits',
  role: 'role',
  'aria-label': 'aria-label',
  href: 'href',
  'xlink:href': 'href',
};

const URL_REF_ATTRS = new Set(['fill', 'stroke', 'clip-path', 'marker-start', 'marker-mid', 'marker-end']);
const DANGEROUS_VAL_RE = /(?:javascript|vbscript|data)\s*:|expression\s*\(|<\s*script/i;
const LOCAL_URL_RE = /^url\(\s*#[A-Za-z0-9_.:-]+\s*\)$/;
const LOCAL_ID_HREF_RE = /^#[A-Za-z0-9_.:-]+$/;

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function sanitizeSvgAttrValue(canonicalAttr: string, rawVal: string): string | null {
  const cleaned = decodeBasicEntities(rawVal).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned) return '';
  if (DANGEROUS_VAL_RE.test(cleaned)) return null;

  if (canonicalAttr === 'href') {
    return LOCAL_ID_HREF_RE.test(cleaned) ? cleaned : null;
  }
  if (canonicalAttr === 'xmlns') {
    return cleaned === 'http://www.w3.org/2000/svg' ? cleaned : null;
  }
  if (URL_REF_ATTRS.has(canonicalAttr) && /url\s*\(/i.test(cleaned)) {
    return LOCAL_URL_RE.test(cleaned) ? cleaned : null;
  }
  if (/url\s*\(/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Strictly sanitizes standalone SVG markup for inline diagram rendering.
 * Strips `<script>`, `<foreignObject>`, `<iframe>`, `<style>`, `on*` handlers,
 * `javascript:`/`data:` URLs, and external `<use>`/`url(...)` references.
 */
export function sanitizeDiagramSvg(rawSvg: string): string {
  if (!rawSvg) return '';
  const startIdx = rawSvg.search(/<svg\b/i);
  if (startIdx === -1) return '';
  const endMatch = /<\/svg\s*>/i.exec(rawSvg.slice(startIdx));
  let src = endMatch ? rawSvg.slice(startIdx, startIdx + endMatch.index + endMatch[0].length) : rawSvg.slice(startIdx);

  // Extract simple class/tag presentation rules from any <style> block before stripping <style>
  // so LLM SVGs that styled `.box` or `.arrow` via CSS never collapse to solid-black SVG defaults.
  const styleClassRules = new Map<string, Map<string, string>>();
  const styleMatchRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleMatchRe.exec(src)) !== null) {
    const cssText = (sm[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
    let rm: RegExpExecArray | null;
    while ((rm = ruleRe.exec(cssText)) !== null) {
      const selectors = rm[1]!.split(',').map((s) => s.trim());
      const decls = rm[2]!.split(';').map((d) => d.trim()).filter(Boolean);
      for (const sel of selectors) {
        if (!/^(\.[A-Za-z0-9_-]+|[a-z]+)$/i.test(sel)) continue;
        const key = sel.toLowerCase();
        const propMap = styleClassRules.get(key) ?? new Map<string, string>();
        for (const decl of decls) {
          const colon = decl.indexOf(':');
          if (colon <= 0) continue;
          const pName = decl.slice(0, colon).trim().toLowerCase();
          const pVal = decl.slice(colon + 1).replace(/!important/gi, '').trim();
          const canon = ALLOWED_SVG_ATTRS[pName];
          if (canon && pVal && !/var\s*\(/i.test(pVal)) {
            const safeV = sanitizeSvgAttrValue(canon, pVal);
            if (safeV !== null) propMap.set(canon, safeV);
          }
        }
        if (propMap.size > 0) styleClassRules.set(key, propMap);
      }
    }
  }

  // Strip comments, processing instructions, DOCTYPE, and CDATA
  src = src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');

  const out: string[] = [];
  const openStack: string[] = [];
  let dropDepth = 0;
  let dropTag = '';
  let rootSeen = false;

  const tokenRe = /<(\/?)([A-Za-z][A-Za-z0-9:_-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(src)) !== null) {
    const [, closingSlash, rawTagName, rawAttrStr, selfSlash, textChunk] = m;

    if (textChunk !== undefined) {
      if (dropDepth === 0 && openStack.length > 0) {
        out.push(escapeHtml(decodeBasicEntities(textChunk)));
      }
      continue;
    }

    const lowerTag = (rawTagName ?? '').toLowerCase();
    const isClosing = closingSlash === '/';
    const isSelfClosing = selfSlash === '/';

    if (dropDepth > 0) {
      if (!isClosing && !isSelfClosing && lowerTag === dropTag) {
        dropDepth++;
      } else if (isClosing && lowerTag === dropTag) {
        dropDepth--;
        if (dropDepth === 0) dropTag = '';
      }
      continue;
    }

    if (DROP_SUBTREE_TAGS.has(lowerTag)) {
      if (!isClosing && !isSelfClosing) {
        dropDepth = 1;
        dropTag = lowerTag;
      }
      continue;
    }

    const canonicalTag = ALLOWED_SVG_TAGS[lowerTag];
    if (!canonicalTag) continue;

    if (isClosing) {
      const idx = openStack.lastIndexOf(canonicalTag);
      if (idx !== -1) {
        while (openStack.length > idx) {
          out.push(`</${openStack.pop()!}>`);
        }
      }
      continue;
    }

    if (canonicalTag === 'svg' && rootSeen) {
      continue;
    }

    const attrs = new Map<string, string>();
    const tagStyle = styleClassRules.get(lowerTag);
    if (tagStyle) {
      for (const [k, v] of tagStyle) attrs.set(k, v);
    }

    let inlineStyleRaw = '';
    const attrRe = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(rawAttrStr ?? '')) !== null) {
      const attrLower = am[1]!.toLowerCase();
      if (attrLower.startsWith('on')) continue;
      const rawVal = am[2] ?? am[3] ?? am[4] ?? '';
      if (attrLower === 'style') {
        inlineStyleRaw = rawVal;
        continue;
      }
      const canonicalAttr = ALLOWED_SVG_ATTRS[attrLower];
      if (!canonicalAttr) continue;
      const safeVal = sanitizeSvgAttrValue(canonicalAttr, rawVal);
      if (safeVal === null) continue;
      attrs.set(canonicalAttr, safeVal);
    }

    const clsAttr = attrs.get('class');
    if (clsAttr) {
      for (const clsName of clsAttr.split(/\s+/).filter(Boolean)) {
        const clsStyle = styleClassRules.get(`.${clsName.toLowerCase()}`);
        if (clsStyle) {
          for (const [k, v] of clsStyle) {
            if (!attrs.has(k)) attrs.set(k, v);
          }
        }
      }
    }

    if (inlineStyleRaw) {
      for (const decl of inlineStyleRaw.split(';')) {
        const colon = decl.indexOf(':');
        if (colon <= 0) continue;
        const pName = decl.slice(0, colon).trim().toLowerCase();
        const pVal = decl.slice(colon + 1).replace(/!important/gi, '').trim();
        const canon = ALLOWED_SVG_ATTRS[pName];
        if (canon && pVal && !/var\s*\(/i.test(pVal)) {
          const safeV = sanitizeSvgAttrValue(canon, pVal);
          if (safeV !== null && !attrs.has(canon)) attrs.set(canon, safeV);
        }
      }
    }

    const insideMarker = openStack.includes('marker');

    if ((canonicalTag === 'path' || canonicalTag === 'polyline') && !insideMarker && !attrs.has('fill')) {
      if (attrs.has('stroke') || attrs.has('marker-end') || attrs.has('marker-start')) {
        attrs.set('fill', 'none');
      }
    }

    if ((canonicalTag === 'text' || canonicalTag === 'tspan') && !insideMarker) {
      const f = (attrs.get('fill') || '').toLowerCase();
      if (
        !f ||
        f === '#000' ||
        f === '#000000' ||
        f === 'black' ||
        f === '#fff' ||
        f === '#ffffff' ||
        f === 'white' ||
        f === '#111' ||
        f === '#111827' ||
        f === '#1e293b' ||
        f === '#0f172a' ||
        f === '#f8fafc' ||
        f === '#f1f5f9' ||
        f === '#e2e8f0'
      ) {
        attrs.set('fill', 'currentColor');
      }
      if (!attrs.has('font-family')) {
        attrs.set('font-family', 'system-ui, -apple-system, sans-serif');
      }
    }

    if (
      canonicalTag === 'rect' &&
      openStack.length === 1 &&
      (attrs.get('x') === '0' || !attrs.has('x')) &&
      (attrs.get('y') === '0' || !attrs.has('y'))
    ) {
      const rw = attrs.get('width') || '';
      const rh = attrs.get('height') || '';
      const f = (attrs.get('fill') || '').toLowerCase();
      if (
        (rw === '100%' || Number(rw) >= 500) &&
        (rh === '100%' || Number(rh) >= 220) &&
        (f.startsWith('#f') || f.startsWith('#0') || f.startsWith('#1') || f === 'white' || f === 'black')
      ) {
        attrs.set('fill', 'none');
      }
    }

    if (canonicalTag === 'svg') {
      rootSeen = true;
      attrs.set('xmlns', 'http://www.w3.org/2000/svg');
      if (!attrs.has('viewBox')) {
        const w = Number.parseFloat(attrs.get('width') ?? '');
        const h = Number.parseFloat(attrs.get('height') ?? '');
        const vw = Number.isFinite(w) && w > 0 ? Math.round(w) : 640;
        const vh = Number.isFinite(h) && h > 0 ? Math.round(h) : 360;
        attrs.set('viewBox', `0 0 ${vw} ${vh}`);
      }
      attrs.delete('width');
      attrs.delete('height');
      if (!attrs.has('role')) attrs.set('role', 'img');
    }

    const serializedAttrs = [...attrs.entries()].map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join('');
    out.push(`<${canonicalTag}${serializedAttrs}${isSelfClosing ? ' />' : '>'}`);
    if (!isSelfClosing) openStack.push(canonicalTag);
  }

  while (openStack.length > 0) {
    out.push(`</${openStack.pop()!}>`);
  }

  const result = out.join('').trim();
  return rootSeen && result.startsWith('<svg') ? result : '';
}

// ---------------------------------------------------------------------------
// Shared Line-by-Line Code Fence Scanner (handles arbitrary indentation & lists)
// ---------------------------------------------------------------------------

interface FenceOpen {
  indent: string;
  indentWidth: number;
  char: '`' | '~';
  len: number;
  info: string;
  lang: string;
}

function measureIndentWidth(ws: string): number {
  let w = 0;
  for (let i = 0; i < ws.length; i++) {
    w += ws[i] === '\t' ? 4 : 1;
  }
  return w;
}

/** Strips up to `maxCols` columns of leading whitespace without mangling deeper indentation. */
function dedentLine(line: string, maxCols: number): string {
  if (maxCols <= 0 || !line) return line;
  let cols = 0;
  let idx = 0;
  while (idx < line.length && cols < maxCols) {
    const ch = line[idx];
    if (ch === ' ') {
      cols += 1;
      idx += 1;
    } else if (ch === '\t') {
      cols += 4;
      idx += 1;
    } else {
      break;
    }
  }
  return line.slice(idx);
}

/**
 * Recognizes a fenced code opener at any leading indentation (`   ```http`, `    ~~~python`, ` ``` `).
 * Per CommonMark, backtick openers CANNOT have another backtick in the info string — that protects
 * single-line inline multi-backtick spans like ```` ```GET /api``` ```` so they stay inline code.
 */
function matchFenceOpen(line: string): FenceOpen | null {
  const m = line.match(/^([ \t]*)(`{3,}|~{3,})([^\n]*)$/);
  if (!m) return null;
  const indent = m[1]!;
  const marker = m[2]!;
  const char = marker[0] as '`' | '~';
  const rest = m[3]!;
  if (char === '`' && rest.includes('`')) return null;
  const info = rest.trim();
  const lang = (info.split(/\s+/)[0] ?? '').trim();
  return {
    indent,
    indentWidth: measureIndentWidth(indent),
    char,
    len: marker.length,
    info,
    lang,
  };
}

function isFenceClose(line: string, open: FenceOpen): boolean {
  const m = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  const marker = m[1]!;
  return marker[0] === open.char && marker.length >= open.len;
}

function dedentFenceBody(rawLines: string[], openIndentWidth: number): string {
  if (openIndentWidth <= 0) return rawLines.join('\n');
  return rawLines.map((ln) => dedentLine(ln, openIndentWidth)).join('\n');
}

// ---------------------------------------------------------------------------
// Interactive widget segment parser (streaming-safe)
// ---------------------------------------------------------------------------

function extractHtmlTitle(html: string): string | undefined {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return undefined;
  const clean = decodeBasicEntities(m[1]!.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, 80) : undefined;
}

function isFullHtmlCanvasDoc(body: string): boolean {
  const t = body.trimStart();
  return /^<!doctype\s+html/i.test(t) || /^<html[\s>]/i.test(t);
}

function isPartialHtmlCanvasPrefix(body: string): boolean {
  const t = body.trimStart().toLowerCase();
  if (!t) return false;
  if (t.startsWith('<!doctype html') || t.startsWith('<html')) return true;
  if ('<!doctype html'.startsWith(t) && t.length >= 2) return true;
  if ('<html'.startsWith(t) && t.length >= 3) return true;
  return false;
}

function parseQuestionWidgetJson(raw: string): QuestionWidgetData | null {
  try {
    const parsed = JSON.parse(raw.trim()) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const question = typeof parsed.question === 'string' ? parsed.question.trim() : '';
    const rawOpts = Array.isArray(parsed.options) ? parsed.options : [];
    const options = rawOpts
      .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
      .map((o) => o.trim())
      .slice(0, 8);
    if (!question || options.length === 0) return null;
    return {
      question,
      options,
      allowCustom: parsed.allowCustom !== false,
    };
  } catch {
    return null;
  }
}

/**
 * Splits an AI markdown response into ordered prose & interactive widget segments:
 * - `widget:question` -> clickable option poll
 * - `widget:diagram` -> allowlist-sanitized inline SVG diagram
 * - `widget:canvas` (and full `<!doctype html>` / `<html>` fences) -> sandboxed HTML/JS canvas
 * Unclosed trailing widget fences during streaming emit `widget-loading` skeletons instead of broken raw code.
 */
export function parseAiMessageSegments(md: string): AiSegment[] {
  if (!md) return [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const segments: AiSegment[] = [];
  let mdBuf: string[] = [];

  const flushMarkdown = () => {
    if (mdBuf.length === 0) return;
    const text = mdBuf.join('\n').trim();
    mdBuf = [];
    if (text) segments.push({ type: 'markdown', text });
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const open = matchFenceOpen(line);
    if (!open) {
      mdBuf.push(line);
      i++;
      continue;
    }

    const infoLower = open.lang.toLowerCase();
    const isWidgetQuestion = infoLower === 'widget:question';
    const isWidgetDiagram = infoLower === 'widget:diagram';
    const isWidgetCanvas = infoLower === 'widget:canvas';
    const isHtmlFence = infoLower === 'html';

    let closeIdx = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (isFenceClose(lines[j]!, open)) {
        closeIdx = j;
        break;
      }
    }

    const isExplicitWidget = isWidgetQuestion || isWidgetDiagram || isWidgetCanvas;

    if (closeIdx === -1) {
      const partialBody = dedentFenceBody(lines.slice(i + 1), open.indentWidth);
      if (isExplicitWidget) {
        flushMarkdown();
        const kind: WidgetKind = isWidgetQuestion ? 'question' : isWidgetDiagram ? 'diagram' : 'canvas';
        segments.push({ type: 'widget-loading', kind });
        break;
      }
      if (isHtmlFence && isPartialHtmlCanvasPrefix(partialBody)) {
        flushMarkdown();
        segments.push({ type: 'widget-loading', kind: 'canvas' });
        break;
      }
      for (let k = i; k < lines.length; k++) mdBuf.push(lines[k]!);
      break;
    }

    const body = dedentFenceBody(lines.slice(i + 1, closeIdx), open.indentWidth);

    if (isWidgetQuestion) {
      const data = parseQuestionWidgetJson(body);
      if (data) {
        flushMarkdown();
        segments.push({ type: 'question', data });
        i = closeIdx + 1;
        continue;
      }
    } else if (isWidgetDiagram) {
      const sanitized = sanitizeDiagramSvg(body);
      if (sanitized) {
        flushMarkdown();
        segments.push({ type: 'diagram', svg: sanitized, rawSvg: body.trim() });
        i = closeIdx + 1;
        continue;
      }
    } else if (isWidgetCanvas || (isHtmlFence && isFullHtmlCanvasDoc(body))) {
      const trimmed = body.trim();
      if (trimmed) {
        flushMarkdown();
        segments.push({ type: 'canvas', html: trimmed, title: extractHtmlTitle(trimmed) });
        i = closeIdx + 1;
        continue;
      }
    }

    for (let k = i; k <= closeIdx; k++) mdBuf.push(lines[k]!);
    i = closeIdx + 1;
  }

  flushMarkdown();
  return segments;
}

// ---------------------------------------------------------------------------
// Technical Markdown + KaTeX + Syntax Highlighting + GFM renderer
// ---------------------------------------------------------------------------

const HIGHLIGHTABLE_LANGS = new Set([
  'cpp', 'c++', 'cc', 'cxx', 'hpp', 'c', 'h',
  'python', 'py', 'python3', 'py3',
  'java', 'kotlin', 'kt', 'csharp', 'cs',
  'js', 'javascript', 'jsx', 'ts', 'typescript', 'tsx', 'mjs',
  'rust', 'rs',
  'go', 'golang',
  'sql', 'postgres', 'postgresql', 'sqlite', 'mysql',
  'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml',
  'http',
  'json', 'jsonc',
]);

function renderKatex(tex: string, displayMode: boolean): string {
  const src = tex.trim();
  if (!src) return '';
  try {
    return katex.renderToString(src, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
    });
  } catch {
    return displayMode ? `<pre class="ai-math-fallback"><code>${escapeHtml(src)}</code></pre>` : `<code>${escapeHtml(src)}</code>`;
  }
}

function renderCodeBlock(lang: string, code: string): string {
  const safeLang = lang.replace(/[^a-zA-Z0-9_+.#-]/g, '').slice(0, 24);
  const body = code.replace(/\n$/, '');
  const langLower = safeLang.toLowerCase();
  let highlighted: string;
  if (HIGHLIGHTABLE_LANGS.has(langLower)) {
    try {
      highlighted = highlightCodeHtml(body, langLower);
    } catch {
      highlighted = escapeHtml(body);
    }
  } else {
    highlighted = escapeHtml(body);
  }
  return `<div class="ai-code"><div class="ai-code-head"><span class="ai-code-lang mono">${escapeHtml(safeLang || 'text')}</span><button type="button" class="ai-code-copy mono" data-ai-copy aria-label="Copy code">Copy</button></div><pre><code>${highlighted}</code></pre></div>`;
}

/** CommonMark-compliant single/multi-backtick inline code span extractor (`foo`, ``a ` b``, ```inline```). */
function extractInlineCodeSpans(raw: string, stash: (html: string) => string): string {
  if (!raw.includes('`')) return raw;
  let out = '';
  let i = 0;
  const n = raw.length;
  while (i < n) {
    if (raw[i] !== '`') {
      out += raw[i]!;
      i++;
      continue;
    }
    let tickLen = 0;
    while (i + tickLen < n && raw[i + tickLen] === '`') tickLen++;

    let j = i + tickLen;
    let found = -1;
    while (j < n) {
      if (raw[j] === '`') {
        let run = 0;
        while (j + run < n && raw[j + run] === '`') run++;
        if (run === tickLen) {
          found = j;
          break;
        }
        j += run;
      } else {
        j++;
      }
    }

    if (found !== -1) {
      let inner = raw.slice(i + tickLen, found);
      if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && /[^ ]/.test(inner)) {
        inner = inner.slice(1, -1);
      }
      out += stash(`<code>${escapeHtml(inner)}</code>`);
      i = found + tickLen;
    } else {
      out += raw.slice(i, i + tickLen);
      i += tickLen;
    }
  }
  return out;
}

function renderInline(raw: string, citeByIdx: Map<number, AiCitation>): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const id = tokens.length;
    tokens.push(html);
    return `\u0000INL${id}\u0000`;
  };

  // 1. Inline code first (single & multi-backtick spans) so backtick contents never trigger math/markdown
  let s = extractInlineCodeSpans(raw, stash);

  // 2. Inline LaTeX: \( ... \)
  s = s.replace(/\\\((.+?)\\\)/g, (_m, tex: string) => stash(renderKatex(tex, false)));

  // 3. Inline LaTeX: $...$ (avoid matching currency like "$10 and $20" or empty "$$")
  s = s.replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (full, pre: string, tex: string) => {
    if (/^\d[\d,._]*\s+[a-zA-Z]{2,}/.test(tex) && !/[\\^_{}=<>+\-*/()]/.test(tex)) {
      return full;
    }
    return `${pre}${stash(renderKatex(tex, false))}`;
  });

  // 4. Markdown links [label](url) BEFORE escaping so URLs (incl. balanced parens) parse cleanly
  s = s.replace(/\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_m, label: string, url: string) => {
    const safe = safeHref(url);
    if (!safe) return escapeHtml(label);
    const extAttrs = safe.external ? ' target="_blank" rel="noopener noreferrer" class="ai-link ai-link-ext"' : ' class="ai-link" data-ai-link="1"';
    return stash(`<a href="${escapeHtml(safe.href)}"${extAttrs}>${escapeHtml(label)}</a>`);
  });

  // 5. Escape all remaining raw HTML so <script>, <img>, on*= are impossible
  s = escapeHtml(s);

  // 6. Inline numeric citations [1], [2], [1, 2] linked to verified citation objects
  if (citeByIdx.size > 0) {
    s = s.replace(/\[(\d{1,2}(?:\s*,\s*\d{1,2})*)\]/g, (full, inner: string) => {
      const nums = inner
        .split(',')
        .map((n) => Number.parseInt(n.trim(), 10))
        .filter((n) => Number.isInteger(n));
      if (!nums.length || !nums.every((n) => citeByIdx.has(n))) return full;
      return nums
        .map((n) => {
          const c = citeByIdx.get(n)!;
          const safe = safeHref(c.href);
          const loc = [c.sourceTitle, c.title, c.page ? `p. ${c.page}` : c.heading || ''].filter(Boolean).join(' · ');
          if (!safe) return `<span class="ai-cite mono" title="${escapeHtml(loc)}">${n}</span>`;
          const extAttrs = safe.external ? ' target="_blank" rel="noopener noreferrer"' : ' data-ai-link="1"';
          return stash(
            `<a class="ai-cite mono" href="${escapeHtml(safe.href)}" data-ai-cite="${n}" title="${escapeHtml(loc)}"${extAttrs}>${n}</a>`,
          );
        })
        .join('');
    });
  }

  // 7. Bold, italic, strikethrough
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

  // Restore stashed inline tokens
  return s.replace(/\u0000INL(\d+)\u0000/g, (_m, idx: string) => tokens[Number(idx)] ?? '');
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '`') inCode = !inCode;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!t.includes('-')) return false;
  if (!/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(t)) return false;
  return splitTableRow(t).every((c) => /^:?-{2,}:?$/.test(c));
}

function parseAlignments(line: string): ('left' | 'center' | 'right' | '')[] {
  return splitTableRow(line).map((c) => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return '';
  });
}

function lineIndentWidth(line: string): number {
  const m = line.match(/^([ \t]*)/);
  return m ? measureIndentWidth(m[1]!) : 0;
}

const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d+[.)])\s+(.+)$/;

function renderBlockLines(lines: string[], blocks: string[], citeByIdx: Map<number, AiCitation>): string {
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const blkMatch = trimmed.match(/^\u0000BLK(\d+)\u0000$/);
    if (blkMatch) {
      out.push(blocks[Number(blkMatch[1])] ?? '');
      i++;
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr class="ai-hr" />');
      i++;
      continue;
    }

    const hMatch = line.match(/^[ \t]{0,3}(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const lvl = hMatch[1]!.length;
      out.push(`<p class="ai-h ai-h${lvl}">${renderInline(hMatch[2]!.trim(), citeByIdx)}</p>`);
      i++;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headerCells = splitTableRow(line);
      const aligns = parseAlignments(lines[i + 1]!);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|') && !/^\u0000BLK\d+\u0000$/.test(lines[i]!.trim())) {
        bodyRows.push(splitTableRow(lines[i]!));
        i++;
      }
      const ths = headerCells
        .map((c, idx) => {
          const al = aligns[idx];
          return `<th${al ? ` style="text-align:${al}"` : ''}>${renderInline(c, citeByIdx)}</th>`;
        })
        .join('');
      const trs = bodyRows
        .map((row) => {
          const cols = Math.max(headerCells.length, row.length);
          const tds: string[] = [];
          for (let c = 0; c < cols; c++) {
            const al = aligns[c];
            tds.push(`<td${al ? ` style="text-align:${al}"` : ''}>${renderInline(row[c] ?? '', citeByIdx)}</td>`);
          }
          return `<tr>${tds.join('')}</tr>`;
        })
        .join('');
      out.push(`<div class="table-scroll"><table class="ai-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        qLines.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote class="ai-quote">${renderBlockLines(qLines, blocks, citeByIdx)}</blockquote>`);
      continue;
    }

    const listMatch = line.match(LIST_ITEM_RE);
    if (listMatch) {
      const baseIndent = measureIndentWidth(listMatch[1]!);
      const ordered = /^\d/.test(listMatch[2]!);
      const startNum = ordered ? Number.parseInt(listMatch[2]!, 10) : 1;
      const tag = ordered ? 'ol' : 'ul';
      const items: string[] = [];

      while (i < lines.length) {
        const cur = lines[i]!;

        // Allow blank lines between list items or before indented continuation blocks (e.g. code blocks inside items)
        if (!cur.trim()) {
          let next = i + 1;
          while (next < lines.length && !lines[next]!.trim()) next++;
          if (next >= lines.length) break;
          const peek = lines[next]!;
          const pm = peek.match(LIST_ITEM_RE);
          const peekIndent = lineIndentWidth(peek);
          const sameListContinuation = Boolean(
            pm &&
              measureIndentWidth(pm[1]!) >= baseIndent &&
              (measureIndentWidth(pm[1]!) > baseIndent || /^\d/.test(pm[2]!) === ordered),
          );
          const indentedContinuation = items.length > 0 && peekIndent > baseIndent;
          if (sameListContinuation || indentedContinuation) {
            i = next;
            continue;
          }
          break;
        }

        const m = cur.match(LIST_ITEM_RE);
        if (m) {
          const ind = measureIndentWidth(m[1]!);
          const curOrdered = /^\d/.test(m[2]!);
          if (ind < baseIndent) break;
          if (ind === baseIndent && curOrdered !== ordered) break;

          if (ind > baseIndent && items.length > 0) {
            const subLines: string[] = [];
            while (i < lines.length) {
              const sub = lines[i]!;
              if (!sub.trim()) {
                let next = i + 1;
                while (next < lines.length && !lines[next]!.trim()) next++;
                if (next < lines.length && lineIndentWidth(lines[next]!) > baseIndent) {
                  subLines.push('');
                  i++;
                  continue;
                }
                break;
              }
              if (lineIndentWidth(sub) <= baseIndent) break;
              subLines.push(sub);
              i++;
            }
            if (subLines.length > 0) {
              const subHtml = renderBlockLines(subLines, blocks, citeByIdx);
              items[items.length - 1] = items[items.length - 1]!.replace(/<\/li>$/, `${subHtml}</li>`);
              continue;
            }
            break;
          }

          items.push(`<li>${renderInline(m[3]!, citeByIdx)}</li>`);
          i++;
          continue;
        }

        // Indented continuation blocks belonging to the current list item (fenced code blocks, math, quotes, paragraphs)
        const curInd = lineIndentWidth(cur);
        if (curInd > baseIndent && items.length > 0) {
          const contLines: string[] = [];
          while (i < lines.length) {
            const cl = lines[i]!;
            if (!cl.trim()) {
              let next = i + 1;
              while (next < lines.length && !lines[next]!.trim()) next++;
              if (next < lines.length) {
                const pLine = lines[next]!;
                if (lineIndentWidth(pLine) > baseIndent && !LIST_ITEM_RE.test(pLine)) {
                  contLines.push('');
                  i++;
                  continue;
                }
              }
              break;
            }
            const clInd = lineIndentWidth(cl);
            if (clInd <= baseIndent || LIST_ITEM_RE.test(cl)) break;
            const trimmedCl = cl.trim();
            contLines.push(/^\u0000BLK\d+\u0000$/.test(trimmedCl) ? trimmedCl : dedentLine(cl, Math.min(clInd, baseIndent + 4)));
            i++;
          }
          if (contLines.length > 0) {
            const contHtml = renderBlockLines(contLines, blocks, citeByIdx);
            items[items.length - 1] = items[items.length - 1]!.replace(/<\/li>$/, `${contHtml}</li>`);
            continue;
          }
        }

        break;
      }

      const startAttr = ordered && Number.isInteger(startNum) && startNum > 1 ? ` start="${startNum}"` : '';
      out.push(`<${tag}${startAttr}>${items.join('')}</${tag}>`);
      continue;
    }

    const pLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      const t = cur.trim();
      if (
        !t ||
        /^\u0000BLK\d+\u0000$/.test(t) ||
        /^[ \t]{0,3}#{1,4}\s+/.test(cur) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(t) ||
        /^\s*>\s?/.test(cur) ||
        LIST_ITEM_RE.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      pLines.push(renderInline(cur, citeByIdx));
      i++;
    }
    if (pLines.length) out.push(`<p>${pLines.join('<br />')}</p>`);
  }

  return out.join('');
}

/** Renders technical Markdown + KaTeX + syntax-highlighted code + GFM tables + inline citations safely for innerHTML (strict CSP). */
export function renderAiMarkdown(md: string, citations: AiCitation[] = []): string {
  if (!md) return '';
  const citeByIdx = new Map<number, AiCitation>();
  for (const c of citations) citeByIdx.set(c.index, c);

  const blocks: string[] = [];
  const stashBlock = (html: string, indent = '') => {
    const id = blocks.length;
    blocks.push(html);
    return `${indent}\u0000BLK${id}\u0000`;
  };

  // 1. Line-by-line fenced code extraction (handles any indentation inside lists, ~~~, and unclosed streaming fences)
  const rawLines = md.replace(/\r\n/g, '\n').split('\n');
  const postFenceLines: string[] = [];
  let li = 0;
  while (li < rawLines.length) {
    const line = rawLines[li]!;
    const open = matchFenceOpen(line);
    if (!open) {
      postFenceLines.push(line);
      li++;
      continue;
    }

    let closeIdx = -1;
    for (let j = li + 1; j < rawLines.length; j++) {
      if (isFenceClose(rawLines[j]!, open)) {
        closeIdx = j;
        break;
      }
    }

    const bodyLines = closeIdx === -1 ? rawLines.slice(li + 1) : rawLines.slice(li + 1, closeIdx);
    const body = dedentFenceBody(bodyLines, open.indentWidth);
    postFenceLines.push(stashBlock(renderCodeBlock(open.lang, body), open.indent));
    li = closeIdx === -1 ? rawLines.length : closeIdx + 1;
  }

  let src = postFenceLines.join('\n');

  // 2. Extract display math blocks: $$ ... $$ (multi-line or standalone line)
  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) =>
    `\n${stashBlock(`<div class="math-display ai-math-display">${renderKatex(tex, true)}</div>`)}\n`,
  );

  // 3. Extract display math blocks: \[ ... \]
  src = src.replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) =>
    `\n${stashBlock(`<div class="math-display ai-math-display">${renderKatex(tex, true)}</div>`)}\n`,
  );

  const html = renderBlockLines(src.split('\n'), blocks, citeByIdx);
  return html.replace(/\u0000BLK(\d+)\u0000/g, (_m, id: string) => blocks[Number(id)] ?? '');
}
