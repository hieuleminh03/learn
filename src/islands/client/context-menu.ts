// Global Apple-squircle right-click Context Menu (desktop fine pointer) + Floating Translation Popover
// with seamless inline DOM `Replace` and right-click / tap `Show original` restoration.
import { getLang, L, setLang, type Lang } from './i18n';
import { toast } from './toast';

interface TranslateEventDetail {
  text?: string;
  rect?: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null;
  targetLang?: Lang;
  range?: Range | null;
}

interface MenuItem {
  id: string;
  label: string;
  kbd?: string;
  icon: string;
  sepBefore?: boolean;
  run: () => void;
}

const ICON = {
  undo:
    '<path d="M224,128a96,96,0,0,1-94.71,96H128A95.38,95.38,0,0,1,62.1,197.8a8,8,0,0,1,11-11.63A80,80,0,1,0,71.43,71.39a3.07,3.07,0,0,1-.26.25L44.59,96H72a8,8,0,0,1,0,16H24a8,8,0,0,1-8-8V56a8,8,0,0,1,16,0V85.8L60.25,59A96,96,0,0,1,224,128Z"/>',
  translate:
    '<path d="M247.15,212.42l-56-112a8,8,0,0,0-14.31,0l-21.71,43.43A88,88,0,0,1,108,126.93,103.65,103.65,0,0,0,135.69,64H160a8,8,0,0,0,0-16H104V32a8,8,0,0,0-16,0V48H32a8,8,0,0,0,0,16h87.63A87.76,87.76,0,0,1,96,116.35a87.74,87.74,0,0,1-19-31,8,8,0,1,0-15.08,5.34A103.63,103.63,0,0,0,84,127a87.55,87.55,0,0,1-52,17,8,8,0,0,0,0,16,103.46,103.46,0,0,0,64-22.08,104.18,104.18,0,0,0,51.44,21.31l-26.6,53.19a8,8,0,0,0,14.31,7.16L148.94,192h70.11l13.79,27.58A8,8,0,0,0,240,224a8,8,0,0,0,7.15-11.58ZM156.94,176,184,121.89,211.05,176Z"/>',
  chat: '<path d="M168,112a8,8,0,0,1-8,8H96a8,8,0,0,1,0-16h64A8,8,0,0,1,168,112Zm-8,24H96a8,8,0,0,0,0,16h64a8,8,0,0,0,0-16Zm72-8A104,104,0,0,1,79.12,219.82L45.07,231.17a16,16,0,0,1-20.24-20.24l11.35-34.05A104,104,0,1,1,232,128Zm-16,0A88,88,0,1,0,51.81,172.06a8,8,0,0,1,.66,6.54L40,216,77.4,203.53a7.85,7.85,0,0,1,2.53-.42,8,8,0,0,1,4,1.08A88,88,0,0,0,216,128Z"/>',
  highlighter:
    '<path d="M253.66,106.34a8,8,0,0,0-11.32,0L192,156.69,107.31,72l50.35-50.34a8,8,0,1,0-11.32-11.32L96,60.69A16,16,0,0,0,93.18,79.5L72,100.69a16,16,0,0,0,0,22.62L76.69,128,18.34,186.34a8,8,0,0,0,3.13,13.25l72,24A7.88,7.88,0,0,0,96,224a8,8,0,0,0,5.66-2.34L136,187.31l4.69,4.69a16,16,0,0,0,22.62,0l21.19-21.18A16,16,0,0,0,203.31,168l50.35-50.34A8,8,0,0,0,253.66,106.34ZM93.84,206.85l-55-18.35L88,139.31,124.69,176ZM152,180.69,83.31,112,104,91.31,172.69,160Z"/>',
  note: '<path d="M229.66,58.34l-32-32a8,8,0,0,0-11.32,0l-96,96A8,8,0,0,0,88,128v32a8,8,0,0,0,8,8h32a8,8,0,0,0,5.66-2.34l96-96A8,8,0,0,0,229.66,58.34ZM124.69,152H104V131.31l64-64L188.69,88ZM200,76.69,179.31,56,192,43.31,212.69,64ZM224,128v80a16,16,0,0,1-16,16H48a16,16,0,0,1-16-16V48A16,16,0,0,1,48,32h80a8,8,0,0,1,0,16H48V208H208V128a8,8,0,0,1,16,0Z"/>',
  search:
    '<path d="M229.66,218.34l-50.07-50.06a88.11,88.11,0,1,0-11.31,11.31l50.06,50.07a8,8,0,0,0,11.32-11.32ZM40,112a72,72,0,1,1,72,72A72.08,72.08,0,0,1,40,112Z"/>',
  copy: '<path d="M216,32H88a8,8,0,0,0-8,8V80H40a8,8,0,0,0-8,8V216a8,8,0,0,0,8,8H168a8,8,0,0,0,8-8V176h40a8,8,0,0,0,8-8V40A8,8,0,0,0,216,32ZM160,208H48V96H160Zm48-48H176V88a8,8,0,0,0-8-8H96V48H208Z"/>',
  bookmark:
    '<path d="M184,32H72A16,16,0,0,0,56,48V224a8,8,0,0,0,12.24,6.78L128,193.43l59.77,37.35A8,8,0,0,0,200,224V48A16,16,0,0,0,184,32Zm0,177.57-51.77-32.35a8,8,0,0,0-8.48,0L72,209.57V48H184Z"/>',
  sun: '<path d="M120,40V16a8,8,0,0,1,16,0V40a8,8,0,0,1-16,0Zm72,88a64,64,0,1,1-64-64A64.07,64.07,0,0,1,192,128Zm-16,0a48,48,0,1,0-48,48A48.05,48.05,0,0,0,176,128ZM58.34,69.66A8,8,0,0,0,69.66,58.34l-16-16A8,8,0,0,0,42.34,53.66Zm0,116.68-16,16a8,8,0,0,0,11.32,11.32l16-16a8,8,0,0,0-11.32-11.32ZM192,72a8,8,0,0,0,5.66-2.34l16-16a8,8,0,0,0-11.32-11.32l-16,16A8,8,0,0,0,192,72Zm5.66,114.34a8,8,0,0,0-11.32,11.32l16,16a8,8,0,0,0,11.32-11.32ZM48,128a8,8,0,0,0-8-8H16a8,8,0,0,0,0,16H40A8,8,0,0,0,48,128Zm80,80a8,8,0,0,0-8,8v24a8,8,0,0,0,16,0V216A8,8,0,0,0,128,208Zm112-88H216a8,8,0,0,0,0,16h24a8,8,0,0,0,0-16Z"/>',
  link: '<path d="M165.66,90.34a8,8,0,0,1,0,11.32l-64,64a8,8,0,0,1-11.32-11.32l64-64A8,8,0,0,1,165.66,90.34ZM215.6,40.4a56,56,0,0,0-79.2,0L106.34,70.45a8,8,0,0,0,11.32,11.32l30.06-30a40,40,0,0,1,56.57,56.56l-30.07,30.06a8,8,0,0,0,11.31,11.32L215.6,119.6a56,56,0,0,0,0-79.2ZM138.34,174.22l-30.06,30.06a40,40,0,1,1-56.56-56.57l30.05-30.05a8,8,0,0,0-11.32-11.32L40.4,136.4a56,56,0,0,0,79.2,79.2l30.06-30.07a8,8,0,0,0-11.32-11.31Z"/>',
  x: '<path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z"/>',
};

const INLINE_TR_CSS = `
.lib-tr-replaced {
  background: color-mix(in srgb, var(--accent, #2563eb) 9%, transparent);
  text-decoration: underline dotted color-mix(in srgb, var(--accent, #2563eb) 55%, currentColor);
  text-underline-offset: 3px;
  border-radius: 3px;
  padding: 0 2px;
  cursor: pointer;
}
.lib-tr-orig-pill {
  position: fixed;
  z-index: 95;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: var(--r-pill, 999px);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--fg);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
}
.lib-tr-orig-pill .icon {
  width: 15px;
  height: 15px;
}
`;

const REPLACEABLE_SCOPE_SEL =
  '.doc-panel, .prose, .page, .ai-assistant-box, .ai-preview-body, .ai-preview-prose, .bugle-sheet, .bugle-page, .dsa-left-body';

const REPLACEABLE_FORBIDDEN_SEL =
  'input, textarea, select, button, [contenteditable="true"], [contenteditable=""], nav, .topbar, .bottom-nav, .ctx-menu, .tr-pop, .hl-popover, .dsa-editor-wrap, .excalidraw-frame, iframe, script, style';

const VI_DIACRITICS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
  window.learnSync ? window.learnSync.apiFetch(input, init) : fetch(input, init);

// In-memory registry of replaced DOM fragments (`data-tr-id -> original DocumentFragment`)
const replacedFragments = new Map<string, DocumentFragment>();
let trReplaceSeq = 0;
let origPillEl: HTMLElement | null = null;

function ensureInlineTranslateStyles(): void {
  if (typeof document === 'undefined' || document.getElementById('lib-tr-inline-css')) return;
  const st = document.createElement('style');
  st.id = 'lib-tr-inline-css';
  st.textContent = INLINE_TR_CSS;
  document.head.append(st);
}

function closeOrigPill(): void {
  if (origPillEl) {
    origPillEl.remove();
    origPillEl = null;
  }
}

function elementOfNode(node: Node | null): Element | null {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

function isRangeReplaceable(range: Range | null | undefined): range is Range {
  if (!range || range.collapsed) return false;
  const commonEl = elementOfNode(range.commonAncestorContainer);
  const startEl = elementOfNode(range.startContainer);
  const endEl = elementOfNode(range.endContainer);
  if (!commonEl || !startEl || !endEl) return false;
  if (!commonEl.isConnected || !startEl.isConnected || !endEl.isConnected) return false;
  if (!commonEl.closest(REPLACEABLE_SCOPE_SEL)) return false;
  if (
    commonEl.closest(REPLACEABLE_FORBIDDEN_SEL) ||
    startEl.closest(REPLACEABLE_FORBIDDEN_SEL) ||
    endEl.closest(REPLACEABLE_FORBIDDEN_SEL)
  ) {
    return false;
  }
  return true;
}

export function captureReplaceableSelectionRange(explicit?: Range | null): Range | null {
  if (explicit && isRangeReplaceable(explicit)) {
    return explicit.cloneRange();
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  return isRangeReplaceable(r) ? r.cloneRange() : null;
}

function applyInlineReplacement(range: Range, translatedText: string): boolean {
  if (!isRangeReplaceable(range) || !translatedText.trim()) return false;
  try {
    ensureInlineTranslateStyles();
    const id = `tr-${++trReplaceSeq}-${Date.now().toString(36)}`;
    const frag = range.extractContents();
    replacedFragments.set(id, frag);

    const lang = getLang();
    const span = document.createElement('span');
    span.className = 'lib-tr-replaced';
    span.dataset.trId = id;
    span.title = L(
      lang,
      'Translated · Right-click to show original',
      'Đã dịch · Chuột phải để xem bản gốc',
    );
    span.textContent = translatedText;

    range.insertNode(span);
    window.getSelection()?.removeAllRanges();
    return true;
  } catch {
    return false;
  }
}

function restoreReplacedSpan(span: HTMLElement): boolean {
  const id = span.dataset.trId;
  if (!id || !span.isConnected) return false;
  const saved = replacedFragments.get(id);
  if (!saved) return false;
  try {
    const parent = span.parentNode;
    const restored = saved.cloneNode(true) as DocumentFragment;
    span.replaceWith(restored);
    replacedFragments.delete(id);
    parent?.normalize();
    closeOrigPill();
    toast(L(getLang(), 'Restored original text', 'Đã hiện bản gốc'));
    return true;
  } catch {
    return false;
  }
}

function openOrigPill(span: HTMLElement): void {
  closeOrigPill();
  const id = span.dataset.trId;
  if (!id || !replacedFragments.has(id)) return;
  ensureInlineTranslateStyles();

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'lib-tr-orig-pill overlay';
  btn.dataset.ctxAction = 'show-original-pill';
  btn.append(svgEl(ICON.undo));
  const lbl = document.createElement('span');
  lbl.textContent = L(getLang(), 'Show original', 'Hiện bản gốc');
  btn.append(lbl);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    restoreReplacedSpan(span);
  });

  document.body.append(btn);
  origPillEl = btn;

  const r = span.getBoundingClientRect();
  const bRect = btn.getBoundingClientRect();
  const w = bRect.width || 140;
  const h = bRect.height || 36;
  const desiredY = r.top > h + 16 ? r.top - h - 8 : r.bottom + 8;
  const pos = clampPosition(r.left + r.width / 2 - w / 2, desiredY, w, h, 8);
  btn.style.left = `${pos.left}px`;
  btn.style.top = `${pos.top}px`;
}

function isVietnameseText(text: string): boolean {
  const matches = text.match(new RegExp(VI_DIACRITICS.source, 'gi'));
  if (!matches) return false;
  return matches.length >= 2 || matches.length / Math.max(1, text.length) > 0.04;
}

function defaultTargetLang(text: string): Lang {
  return isVietnameseText(text) ? 'en' : 'vi';
}

function getCurrentDocKey(): string | null {
  const reader = document.getElementById('appReader');
  if (reader?.dataset.docKey) return reader.dataset.docKey;
  const article = document.querySelector<HTMLElement>('[data-doc-key]');
  return article?.dataset.docKey ?? null;
}

function svgEl(pathHtml: string): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'icon');
  s.setAttribute('viewBox', '0 0 256 256');
  s.setAttribute('fill', 'currentColor');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = pathHtml;
  return s;
}

function shouldBypassContextMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], .excalidraw-frame, .cm-editor, iframe, .ctx-menu, .tr-pop, .lib-tr-orig-pill',
    ),
  );
}

function clampPosition(x: number, y: number, w: number, h: number, pad = 8): { left: number; top: number } {
  const maxX = Math.max(pad, window.innerWidth - w - pad);
  const maxY = Math.max(pad, window.innerHeight - h - pad);
  return {
    left: Math.min(Math.max(pad, x), maxX),
    top: Math.min(Math.max(pad, y), maxY),
  };
}

function getSelectionRect(): DOMRect | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  return r;
}

async function appendPlainNote(docKey: string, text: string): Promise<void> {
  const lang = getLang();
  try {
    const r = await apiFetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docKey, body: text, append: true }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    window.dispatchEvent(new CustomEvent('learn:note-updated', { detail: { docKey } }));
    const noteBtn = document.querySelector<HTMLElement>('.reader-actions [data-act="notes"]');
    if (noteBtn) noteBtn.dataset.hasNote = 'true';
    toast(L(lang, 'Appended to notes', 'Đã thêm vào ghi chú'));
  } catch {
    toast(L(lang, 'Could not save note', 'Không thể lưu ghi chú'), 'error');
  }
}

async function quickHighlight(docKey: string, quote: string): Promise<void> {
  const lang = getLang();
  try {
    const r = await apiFetch('/api/highlights', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docKey, quote: quote.slice(0, 2000), color: 'accent', note: '' }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    window.dispatchEvent(new CustomEvent('learn:highlights-changed', { detail: { docKey } }));
    toast(L(lang, 'Highlighted', 'Đã tô sáng'));
  } catch {
    toast(L(lang, 'Could not save highlight', 'Không thể lưu tô sáng'), 'error');
  }
}

function openLibrarySearch(query: string): void {
  const clean = query.replace(/\s+/g, ' ').trim().slice(0, 80);
  window.dispatchEvent(new CustomEvent('palette:open', { detail: { query: clean } }));
  if (!clean) return;
  let tries = 0;
  const fill = () => {
    const inp = document.querySelector<HTMLInputElement>('.palette-input input');
    if (inp) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(inp, clean);
      else inp.value = clean;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.focus();
      inp.setSelectionRange(clean.length, clean.length);
      return;
    }
    if (++tries < 8) requestAnimationFrame(fill);
  };
  requestAnimationFrame(fill);
}

// ---------- Floating Translation Popover ----------

let trPop: HTMLElement | null = null;
let trAbort: AbortController | null = null;
let trCurrentText = '';
let trCurrentTarget: Lang = 'vi';
let trCurrentResult = '';
let trCurrentRange: Range | null = null;
let trAnchor: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;

function closeTranslatePopover(): void {
  trAbort?.abort();
  trAbort = null;
  trCurrentRange = null;
  if (trPop) {
    trPop.remove();
    trPop = null;
  }
}

function positionTranslatePopover(): void {
  if (!trPop) return;
  const rect = trPop.getBoundingClientRect();
  const w = rect.width || 340;
  const h = rect.height || 170;
  const pad = 10;

  if (window.innerWidth <= 520) {
    trPop.style.left = `${pad}px`;
    trPop.style.width = `${Math.max(240, window.innerWidth - pad * 2)}px`;
    const belowTop = trAnchor ? trAnchor.bottom + 10 : Math.round(window.innerHeight * 0.2);
    const fitsBelow = belowTop + h + pad <= window.innerHeight;
    const top = fitsBelow
      ? Math.max(pad, belowTop)
      : Math.max(pad, Math.min(window.innerHeight - h - pad, trAnchor ? trAnchor.top - h - 10 : pad));
    trPop.style.top = `${top}px`;
    return;
  }

  const desiredX = trAnchor ? trAnchor.left : Math.round((window.innerWidth - w) / 2);
  let desiredY = trAnchor ? trAnchor.bottom + 10 : Math.round(window.innerHeight * 0.25);
  if (trAnchor && desiredY + h + pad > window.innerHeight && trAnchor.top - h - 10 >= pad) {
    desiredY = trAnchor.top - h - 10;
  }
  const pos = clampPosition(desiredX, desiredY, w, h, pad);
  trPop.style.left = `${pos.left}px`;
  trPop.style.top = `${pos.top}px`;
}

async function runTranslate(
  text: string,
  targetLang: Lang,
  bodyEl: HTMLElement,
  statusEl: HTMLElement,
  copyBtn: HTMLButtonElement,
  replaceBtn: HTMLButtonElement | null,
): Promise<void> {
  trAbort?.abort();
  const ac = new AbortController();
  trAbort = ac;
  const uiLang = getLang();

  trCurrentResult = '';
  copyBtn.disabled = true;
  if (replaceBtn) replaceBtn.disabled = true;
  bodyEl.textContent = '';
  bodyEl.classList.add('is-loading');
  statusEl.textContent = L(uiLang, 'Translating…', 'Đang dịch…');

  try {
    const r = await apiFetch('/api/ai/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.slice(0, 3000), targetLang }),
      signal: ac.signal,
    });
    const data = (await r.json().catch(() => ({}))) as { ok?: boolean; translation?: string; error?: string; targetLang?: Lang };
    if (ac.signal.aborted) return;
    if (!r.ok || !data.ok || !data.translation) {
      throw new Error(data.error || `HTTP ${r.status}`);
    }
    trCurrentResult = data.translation.trim();
    bodyEl.classList.remove('is-loading');
    bodyEl.textContent = trCurrentResult;
    statusEl.textContent = targetLang === 'vi' ? L(uiLang, 'Vietnamese', 'Tiếng Việt') : L(uiLang, 'English', 'Tiếng Anh');
    copyBtn.disabled = false;
    if (replaceBtn && isRangeReplaceable(trCurrentRange)) replaceBtn.disabled = false;
    positionTranslatePopover();
  } catch (err) {
    if (ac.signal.aborted) return;
    bodyEl.classList.remove('is-loading');
    const msg = err instanceof Error && err.message ? err.message : L(uiLang, 'Translation failed', 'Không thể dịch');
    bodyEl.textContent = msg;
    statusEl.textContent = L(uiLang, 'Error', 'Lỗi');
    positionTranslatePopover();
  }
}

export function openTranslatePopover(
  rawText: string,
  anchorRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null,
  overrideTarget?: Lang,
  explicitRange?: Range | null,
): void {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return;

  const capturedRange = captureReplaceableSelectionRange(explicitRange);
  closeTranslatePopover();
  closeOrigPill();
  ensureInlineTranslateStyles();

  const uiLang = getLang();
  trCurrentText = text;
  trCurrentTarget = overrideTarget ?? defaultTargetLang(text);
  trAnchor = anchorRect ?? null;
  trCurrentRange = capturedRange;

  const pop = document.createElement('section');
  pop.className = 'tr-pop overlay';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', L(uiLang, 'Translation', 'Bản dịch'));

  const head = document.createElement('div');
  head.className = 'tr-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'tr-title-wrap';
  titleWrap.append(svgEl(ICON.translate));
  const statusEl = document.createElement('span');
  statusEl.className = 'tr-status mono';
  statusEl.textContent = L(uiLang, 'Translating…', 'Đang dịch…');
  titleWrap.append(statusEl);

  const headActs = document.createElement('div');
  headActs.className = 'tr-head-acts';

  const langBtn = document.createElement('button');
  langBtn.type = 'button';
  langBtn.className = 'tr-lang-btn mono';
  const paintLangBtn = () => {
    langBtn.textContent = trCurrentTarget === 'vi' ? '→ VI' : '→ EN';
    langBtn.title = L(getLang(), 'Switch target language', 'Đổi ngôn ngữ đích');
  };
  paintLangBtn();

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'icon-btn tr-close';
  closeBtn.setAttribute('aria-label', L(uiLang, 'Close', 'Đóng'));
  closeBtn.append(svgEl(ICON.x));
  closeBtn.addEventListener('click', closeTranslatePopover);

  headActs.append(langBtn, closeBtn);
  head.append(titleWrap, headActs);

  const srcEl = document.createElement('p');
  srcEl.className = 'tr-source';
  srcEl.textContent = text.length > 160 ? `${text.slice(0, 160)}…` : text;

  const bodyEl = document.createElement('div');
  bodyEl.className = 'tr-body is-loading';

  const foot = document.createElement('div');
  foot.className = 'tr-foot';

  let replaceBtn: HTMLButtonElement | null = null;
  if (trCurrentRange) {
    replaceBtn = document.createElement('button');
    replaceBtn.type = 'button';
    replaceBtn.className = 'btn btn-sm btn-primary tr-replace-btn';
    replaceBtn.dataset.trAct = 'replace';
    replaceBtn.disabled = true;
    replaceBtn.textContent = L(uiLang, 'Replace', 'Thay thế');
    replaceBtn.addEventListener('click', () => {
      if (!trCurrentResult || !trCurrentRange) return;
      const ok = applyInlineReplacement(trCurrentRange, trCurrentResult);
      closeTranslatePopover();
      if (!ok) toast(L(getLang(), 'Could not replace inline text', 'Không thể thay thế đoạn văn'), 'error');
    });
    foot.append(replaceBtn);
  }

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-sm';
  copyBtn.disabled = true;
  copyBtn.textContent = L(uiLang, 'Copy', 'Chép');
  copyBtn.addEventListener('click', () => {
    if (!trCurrentResult) return;
    navigator.clipboard.writeText(trCurrentResult).then(
      () => toast(L(getLang(), 'Copied translation', 'Đã chép bản dịch')),
      () => toast(L(getLang(), 'Copy failed', 'Không thể chép'), 'error'),
    );
  });
  foot.append(copyBtn);

  const docKey = getCurrentDocKey();
  if (docKey) {
    const noteBtn = document.createElement('button');
    noteBtn.type = 'button';
    noteBtn.className = 'btn btn-sm btn-ghost';
    noteBtn.textContent = L(uiLang, '+ Note', '+ Ghi chú');
    noteBtn.addEventListener('click', () => {
      if (!trCurrentResult) return;
      void appendPlainNote(docKey, `${text}\n→ ${trCurrentResult}`);
    });
    foot.append(noteBtn);
  }

  const aiBtn = document.createElement('button');
  aiBtn.type = 'button';
  aiBtn.className = 'btn btn-sm btn-ghost';
  aiBtn.textContent = L(uiLang, 'Ask AI', 'Hỏi AI');
  aiBtn.addEventListener('click', () => {
    closeTranslatePopover();
    window.dispatchEvent(new CustomEvent('ai:ask', { detail: { mode: 'explain', quote: text } }));
  });
  foot.append(aiBtn);

  langBtn.addEventListener('click', () => {
    trCurrentTarget = trCurrentTarget === 'vi' ? 'en' : 'vi';
    paintLangBtn();
    void runTranslate(trCurrentText, trCurrentTarget, bodyEl, statusEl, copyBtn, replaceBtn);
  });

  pop.append(head, srcEl, bodyEl, foot);
  document.body.append(pop);
  trPop = pop;
  positionTranslatePopover();

  void runTranslate(text, trCurrentTarget, bodyEl, statusEl, copyBtn, replaceBtn);
}

// ---------- Desktop Context Menu ----------

let menuEl: HTMLElement | null = null;

function closeContextMenu(): void {
  if (menuEl) {
    menuEl.remove();
    menuEl = null;
  }
}

function buildMenuItems(
  selectedText: string,
  selRect: DOMRect | null,
  clickX: number,
  clickY: number,
  contextTarget: Element | null,
  capturedSelRange: Range | null,
): MenuItem[] {
  const lang = getLang();
  const docKey = getCurrentDocKey();
  const inReader = Boolean(document.getElementById('appReader'));
  const isGuest = document.documentElement.dataset.guest === '1';
  const anchorRect =
    selRect ?? ({ left: clickX, top: clickY, right: clickX, bottom: clickY, width: 0, height: 0 } as DOMRect);

  const replacedSpan = contextTarget?.closest<HTMLElement>('.lib-tr-replaced[data-tr-id]') ?? null;
  const hasShowOriginal = Boolean(replacedSpan?.dataset.trId && replacedFragments.has(replacedSpan.dataset.trId));

  if (selectedText) {
    const target = defaultTargetLang(selectedText);
    const items: MenuItem[] = [];

    if (hasShowOriginal && replacedSpan) {
      items.push({
        id: 'show-original',
        label: L(lang, 'Show original', 'Hiện bản gốc'),
        icon: ICON.undo,
        run: () => void restoreReplacedSpan(replacedSpan),
      });
    }

    if (!isGuest) {
      items.push(
        {
          id: 'translate',
          label:
            target === 'vi'
              ? L(lang, 'Translate to Vietnamese', 'Dịch sang tiếng Việt')
              : L(lang, 'Translate to English', 'Dịch sang tiếng Anh'),
          icon: ICON.translate,
          sepBefore: hasShowOriginal,
          run: () => openTranslatePopover(selectedText, anchorRect, target, capturedSelRange),
        },
        {
          id: 'explain',
          label: L(lang, 'Explain with AI', 'Giải thích với AI'),
          icon: ICON.chat,
          run: () => window.dispatchEvent(new CustomEvent('ai:ask', { detail: { mode: 'explain', quote: selectedText } })),
        },
      );
    }

    if (inReader && docKey && document.getElementById('appDocBody')) {
      items.push({
        id: 'highlight',
        label: L(lang, 'Highlight', 'Tô sáng'),
        icon: ICON.highlighter,
        run: () => void quickHighlight(docKey, selectedText),
      });
    }

    if (docKey) {
      items.push({
        id: 'note',
        label: L(lang, 'Append to note', 'Thêm vào ghi chú'),
        icon: ICON.note,
        run: () => void appendPlainNote(docKey, selectedText),
      });
    }

    items.push(
      {
        id: 'search',
        label: L(lang, 'Search in library', 'Tìm trong thư viện'),
        icon: ICON.search,
        sepBefore: true,
        run: () => openLibrarySearch(selectedText),
      },
      {
        id: 'copy',
        label: L(lang, 'Copy', 'Sao chép'),
        kbd: 'Ctrl C',
        icon: ICON.copy,
        run: () => {
          navigator.clipboard.writeText(selectedText).then(
            () => toast(L(getLang(), 'Copied', 'Đã chép')),
            () => toast(L(getLang(), 'Copy failed', 'Không thể chép'), 'error'),
          );
        },
      },
    );
    return items;
  }

  const items: MenuItem[] = [];
  if (hasShowOriginal && replacedSpan) {
    items.push({
      id: 'show-original',
      label: L(lang, 'Show original', 'Hiện bản gốc'),
      icon: ICON.undo,
      run: () => void restoreReplacedSpan(replacedSpan),
    });
  }

  if (!isGuest) {
    items.push({
      id: 'ask',
      label: L(lang, 'Ask AI', 'Hỏi đáp AI'),
      kbd: 'a',
      icon: ICON.chat,
      sepBefore: hasShowOriginal,
      run: () => window.dispatchEvent(new CustomEvent('ai:toggle')),
    });
  }
  items.push({
    id: 'search',
    label: L(lang, 'Search & commands', 'Tìm kiếm & lệnh'),
    kbd: 'Ctrl K',
    icon: ICON.search,
    sepBefore: isGuest && hasShowOriginal,
    run: () => window.dispatchEvent(new CustomEvent('palette:open')),
  });

  if (inReader) {
    items.push(
      {
        id: 'notes',
        label: L(lang, 'Notes', 'Ghi chú'),
        kbd: 'n',
        icon: ICON.note,
        run: () => document.querySelector<HTMLButtonElement>('.reader-actions [data-act="notes"]')?.click(),
      },
      {
        id: 'bookmark',
        label: L(lang, 'Toggle bookmark', 'Đánh dấu trang'),
        kbd: 'b',
        icon: ICON.bookmark,
        run: () => document.querySelector<HTMLButtonElement>('.reader-actions [data-act="bookmark"]')?.click(),
      },
    );
  }

  items.push(
    {
      id: 'lang',
      label: lang === 'vi' ? 'Switch to English (EN)' : 'Chuyển sang Tiếng Việt (VI)',
      icon: ICON.translate,
      sepBefore: true,
      run: () => {
        const next: Lang = getLang() === 'vi' ? 'en' : 'vi';
        setLang(next);
        toast(next === 'vi' ? 'Ngôn ngữ: Tiếng Việt' : 'Language: English');
      },
    },
    {
      id: 'theme',
      label: L(lang, 'Switch theme', 'Đổi giao diện'),
      icon: ICON.sun,
      run: () => document.querySelector<HTMLButtonElement>('[data-theme-toggle]')?.click(),
    },
    {
      id: 'copy-url',
      label: L(lang, 'Copy page link', 'Chép liên kết trang'),
      icon: ICON.link,
      run: () => {
        navigator.clipboard.writeText(location.href).then(
          () => toast(L(getLang(), 'Link copied', 'Đã chép liên kết')),
          () => toast(L(getLang(), 'Copy failed', 'Không thể chép'), 'error'),
        );
      },
    },
  );

  return items;
}

function openContextMenu(
  x: number,
  y: number,
  selectedText: string,
  selRect: DOMRect | null,
  contextTarget: Element | null,
  capturedSelRange: Range | null,
): void {
  closeContextMenu();
  closeOrigPill();
  const items = buildMenuItems(selectedText, selRect, x, y, contextTarget, capturedSelRange);

  const menu = document.createElement('div');
  menu.className = 'ctx-menu overlay';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', L(getLang(), 'Actions', 'Thao tác'));

  const buttons: HTMLButtonElement[] = [];

  for (const it of items) {
    if (it.sepBefore) {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      sep.setAttribute('role', 'separator');
      menu.append(sep);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ctx-item';
    btn.setAttribute('role', 'menuitem');
    btn.dataset.ctxAction = it.id;

    const left = document.createElement('span');
    left.className = 'ctx-item-main';
    left.append(svgEl(it.icon));
    const lbl = document.createElement('span');
    lbl.textContent = it.label;
    left.append(lbl);
    btn.append(left);

    if (it.kbd && window.matchMedia('(pointer: fine)').matches) {
      const k = document.createElement('kbd');
      k.className = 'kbd';
      k.textContent = it.kbd;
      btn.append(k);
    }

    btn.addEventListener('pointerdown', (ev) => {
      // Prevent touch tap from collapsing text selection before `click` runs.
      ev.preventDefault();
    });
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeContextMenu();
      it.run();
    });
    buttons.push(btn);
    menu.append(btn);
  }

  menu.addEventListener('keydown', (e) => {
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      buttons[(idx + 1 + buttons.length) % buttons.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeContextMenu();
    }
  });

  document.body.append(menu);
  menuEl = menu;

  const rect = menu.getBoundingClientRect();
  const w = rect.width || 228;
  const h = rect.height || 220;
  let desiredX = x;
  let desiredY = y;
  if (selRect && (!window.matchMedia('(pointer: fine)').matches || window.learnAndroid)) {
    desiredX = selRect.left + selRect.width / 2 - w / 2;
    desiredY = selRect.top > h + 16 ? selRect.top - h - 10 : selRect.bottom + 28;
  }
  const pos = clampPosition(desiredX, desiredY, w, h, 8);
  menu.style.left = `${pos.left}px`;
  menu.style.top = `${pos.top}px`;
  if (window.matchMedia('(pointer: fine)').matches) {
    buttons[0]?.focus({ preventScroll: true });
  }
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(
    el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .cm-editor, .dsa-editor-wrap'),
  );
}

let initialized = false;

export function initContextMenu(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  ensureInlineTranslateStyles();

  // Keep native Android WebView informed when an input/editor has focus so native Cut/Copy/Paste still appears there.
  const syncEditable = (target: EventTarget | null) => {
    if (!window.learnAndroid?.setEditableFocus) return;
    const el = target instanceof Element ? target : document.activeElement;
    window.learnAndroid.setEditableFocus(isEditableElement(el));
  };
  document.addEventListener('focusin', (e) => syncEditable(e.target), true);
  document.addEventListener('focusout', () => {
    setTimeout(() => syncEditable(document.activeElement), 0);
  }, true);
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.target instanceof Element) syncEditable(e.target);
    },
    { passive: true, capture: true },
  );

  // Desktop custom right-click menu (fine pointer)
  document.addEventListener('contextmenu', (e) => {
    if (e.shiftKey || e.defaultPrevented) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (shouldBypassContextMenu(e.target)) return;

    const selectedText = window.getSelection()?.toString().trim() ?? '';
    const selRect = selectedText ? getSelectionRect() : null;
    const capturedSelRange = selectedText ? captureReplaceableSelectionRange() : null;
    const contextTarget = e.target instanceof Element ? e.target : null;
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, selectedText, selRect, contextTarget, capturedSelRange);
  });

  // Android native WebView hold-and-select menu (replaces Samsung's default Copy/Share/Web Search bar everywhere)
  let androidSelTimer: ReturnType<typeof setTimeout> | null = null;
  let openedForAndroidSelection = false;

  const syncAndroidSelectionMenu = () => {
    if (!window.learnAndroid) return;
    if (trPop) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (openedForAndroidSelection) {
        openedForAndroidSelection = false;
        closeContextMenu();
      }
      return;
    }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (text.length < 2) {
      if (openedForAndroidSelection) {
        openedForAndroidSelection = false;
        closeContextMenu();
      }
      return;
    }
    const range = sel.getRangeAt(0);
    const anchorEl = elementOfNode(range.commonAncestorContainer);
    if (!anchorEl || shouldBypassContextMenu(anchorEl) || isEditableElement(anchorEl)) {
      return;
    }
    // Inside `/read/...` prose, HighlightsLayer renders its dedicated 4-swatch `.hl-popover` toolbar.
    const docBody = document.getElementById('appDocBody');
    if (docBody && docBody.contains(anchorEl) && document.querySelector('[data-island="HighlightsLayer"]')) {
      if (openedForAndroidSelection) {
        openedForAndroidSelection = false;
        closeContextMenu();
      }
      return;
    }
    const selRect = getSelectionRect();
    if (!selRect) return;
    const capturedSelRange = captureReplaceableSelectionRange(range);
    openedForAndroidSelection = true;
    openContextMenu(selRect.left + selRect.width / 2, selRect.bottom, text, selRect, anchorEl, capturedSelRange);
  };

  const scheduleAndroidSelection = (delay = 140) => {
    if (!window.learnAndroid) return;
    if (androidSelTimer) clearTimeout(androidSelTimer);
    androidSelTimer = setTimeout(syncAndroidSelectionMenu, delay);
  };

  document.addEventListener('selectionchange', () => scheduleAndroidSelection(150));
  window.addEventListener('learn:android-selection', () => scheduleAndroidSelection(70));
  window.addEventListener('learn:android-selection-end', () => {
    if (androidSelTimer) clearTimeout(androidSelTimer);
    if (openedForAndroidSelection) {
      openedForAndroidSelection = false;
      closeContextMenu();
    }
  });

  // Touch / click on inline-replaced spans opens a compact "Show original" pill
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const span = target?.closest<HTMLElement>('.lib-tr-replaced[data-tr-id]');
    if (!span) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    if (!window.matchMedia('(pointer: fine)').matches || !menuEl) {
      openOrigPill(span);
    }
  });

  // Global translate event (used by HighlightsLayer, PdfViewer & Android selection toolbars)
  window.addEventListener('learn:translate', (e) => {
    const detail = (e as CustomEvent<TranslateEventDetail>).detail;
    if (!detail?.text) return;
    closeContextMenu();
    openTranslatePopover(detail.text, detail.rect ?? getSelectionRect(), detail.targetLang, detail.range);
  });

  document.addEventListener('pointerdown', (e) => {
    const target = e.target as Element | null;
    if (menuEl && !target?.closest('.ctx-menu')) closeContextMenu();
    if (trPop && !target?.closest('.tr-pop') && !target?.closest('.ctx-menu')) closeTranslatePopover();
    if (origPillEl && !target?.closest('.lib-tr-orig-pill') && !target?.closest('.lib-tr-replaced')) closeOrigPill();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeContextMenu();
      closeTranslatePopover();
      closeOrigPill();
    }
  });

  window.addEventListener(
    'scroll',
    () => {
      closeContextMenu();
      closeOrigPill();
    },
    { passive: true, capture: true },
  );
  window.addEventListener('resize', () => {
    closeContextMenu();
    closeOrigPill();
    if (trPop) positionTranslatePopover();
  });
  window.addEventListener('overlays:close', () => {
    closeContextMenu();
    closeOrigPill();
  });
}
