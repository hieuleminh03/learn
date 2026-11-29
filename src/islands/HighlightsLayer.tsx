import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import type { Highlight, HighlightColor } from '../lib/types';
import { getLang, L, useLang } from './client/i18n';
import { toast } from './client/toast';

interface Props {
  docKey: string;
  docTitle: string;
  sourceTitle: string;
}

interface SelectionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface SelectionDraft {
  quote: string;
  prefix: string;
  suffix: string;
  x: number;
  y: number;
  rect: SelectionRect;
  range: Range;
}

const COLORS: { id: HighlightColor; en: string; vi: string }[] = [
  { id: 'accent', en: 'Blue', vi: 'Xanh dương' },
  { id: 'yellow', en: 'Amber', vi: 'Vàng hổ phách' },
  { id: 'green', en: 'Green', vi: 'Xanh lá' },
  { id: 'rose', en: 'Rose', vi: 'Hồng' },
];

const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
  window.learnSync ? window.learnSync.apiFetch(input, init) : fetch(input, init);

/** Collects readable text nodes inside the prose container (skipping code headers & math internals). */
function textNodesOf(root: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      const el = node.parentElement;
      if (!el) return NodeFilter.FILTER_REJECT;
      if (el.closest('.codeblock-bar, .katex, script, style, .anchor')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let n: Node | null;
  while ((n = walker.nextNode())) out.push(n as Text);
  return out;
}

/** Removes all rendered `<mark class="hl">` wrappers cleanly before re-applying. */
function unwrapAll(root: HTMLElement) {
  const marks = root.querySelectorAll('mark.hl');
  marks.forEach((m) => {
    const parent = m.parentNode;
    if (!parent) return;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
    parent.normalize();
  });
}

/** Locates a highlight quote inside the prose text stream using prefix/suffix disambiguation. */
function applyHighlightToDom(root: HTMLElement, hl: Highlight) {
  if (!hl.quote || hl.quote.length < 2) return;
  const nodes = textNodesOf(root);
  if (!nodes.length) return;
  const offsets: { node: Text; start: number; end: number }[] = [];
  let full = '';
  for (const node of nodes) {
    const start = full.length;
    full += node.nodeValue ?? '';
    offsets.push({ node, start, end: full.length });
  }

  let matchIdx = -1;
  let searchFrom = 0;
  let bestScore = -1;
  while (true) {
    const at = full.indexOf(hl.quote, searchFrom);
    if (at === -1) break;
    let score = 0;
    if (hl.prefix) {
      const before = full.slice(Math.max(0, at - hl.prefix.length), at);
      if (before.endsWith(hl.prefix)) score += 2;
      else if (before.includes(hl.prefix.slice(-12))) score += 1;
    }
    if (hl.suffix) {
      const after = full.slice(at + hl.quote.length, at + hl.quote.length + hl.suffix.length);
      if (after.startsWith(hl.suffix)) score += 2;
      else if (after.includes(hl.suffix.slice(0, 12))) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      matchIdx = at;
    }
    searchFrom = at + Math.max(1, hl.quote.length);
  }
  if (matchIdx === -1) return;

  const endIdx = matchIdx + hl.quote.length;
  const targets = offsets.filter((o) => o.end > matchIdx && o.start < endIdx);
  for (let i = targets.length - 1; i >= 0; i--) {
    const seg = targets[i]!;
    if (seg.node.parentElement?.closest('mark.hl')) continue;
    const localStart = Math.max(0, matchIdx - seg.start);
    const localEnd = Math.min(seg.node.length, endIdx - seg.start);
    if (localEnd <= localStart) continue;
    const range = document.createRange();
    range.setStart(seg.node, localStart);
    range.setEnd(seg.node, localEnd);
    const mark = document.createElement('mark');
    mark.className = 'hl';
    mark.dataset.hlId = hl.id;
    mark.dataset.color = hl.color || 'accent';
    if (hl.note.trim()) mark.dataset.hasNote = '1';
    mark.title = hl.note.trim() ? hl.note.trim() : L(getLang(), 'Click to edit highlight', 'Bấm để sửa đánh dấu');
    try {
      range.surroundContents(mark);
    } catch {
      // Skip partial non-text boundary collisions safely
    }
  }
}

export default function HighlightsLayer({ docKey, docTitle, sourceTitle }: Props) {
  const lang = useLang();
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [selDraft, setSelDraft] = useState<SelectionDraft | null>(null);
  const [editing, setEditing] = useState<Highlight | null>(null);
  const [editNote, setEditNote] = useState('');
  const [editColor, setEditColor] = useState<HighlightColor>('accent');
  const [saving, setSaving] = useState(false);
  const listRef = useRef<Highlight[]>([]);
  listRef.current = highlights;

  const paintMarks = useCallback((list: Highlight[]) => {
    const body = document.getElementById('appDocBody');
    if (!body) return;
    unwrapAll(body);
    for (const hl of list) applyHighlightToDom(body, hl);
  }, []);

  useEffect(() => {
    const body = document.getElementById('appDocBody');
    if (!body) return;
    body.querySelectorAll<HTMLElement>('mark.hl:not([data-has-note])').forEach((m) => {
      m.title = L(lang, 'Click to edit highlight', 'Bấm để sửa đánh dấu');
    });
  }, [lang]);

  const loadHighlights = useCallback(async () => {
    try {
      const r = await apiFetch(`/api/highlights?docKey=${encodeURIComponent(docKey)}`);
      if (!r.ok) return;
      const raw = (await r.json()) as Highlight[] | { highlights?: Highlight[] };
      const list = Array.isArray(raw) ? raw : (raw.highlights ?? []);
      setHighlights(list);
      paintMarks(list);
    } catch {}
  }, [docKey, paintMarks]);

  useEffect(() => {
    void loadHighlights();
    const onRemote = (e: Event) => {
      const entity = (e as CustomEvent<{ entity?: string }>).detail?.entity;
      if (!entity || entity === 'highlights' || entity === 'all') void loadHighlights();
    };
    window.addEventListener('learn:sync-change', onRemote);
    return () => window.removeEventListener('learn:sync-change', onRemote);
  }, [loadHighlights]);

  // Detect text selection inside #appDocBody & clicks on existing `<mark class="hl">`.
  useEffect(() => {
    const body = document.getElementById('appDocBody');
    if (!body) return;

    const readSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelDraft(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!body.contains(range.commonAncestorContainer)) {
        setSelDraft(null);
        return;
      }
      const quote = sel.toString().replace(/\s+/g, ' ').trim();
      if (quote.length < 2 || quote.length > 2000) {
        setSelDraft(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        setSelDraft(null);
        return;
      }
      // Capture short prefix/suffix context from ancestor text for accurate re-anchoring
      const fullText = body.textContent ?? '';
      const rawQuote = sel.toString();
      const idx = fullText.indexOf(rawQuote);
      const prefix = idx >= 0 ? fullText.slice(Math.max(0, idx - 32), idx) : '';
      const suffix = idx >= 0 ? fullText.slice(idx + rawQuote.length, idx + rawQuote.length + 32) : '';

      const halfW = Math.min(196, Math.floor(window.innerWidth / 2) - 8);
      const x =
        window.innerWidth <= 440
          ? Math.round(window.innerWidth / 2)
          : Math.min(window.innerWidth - halfW, Math.max(halfW, rect.left + rect.width / 2));
      const y = rect.top > 72 ? rect.top - 46 : rect.bottom + 28;
      const clonedRange = range.cloneRange();
      setSelDraft({
        quote: rawQuote.trim(),
        prefix,
        suffix,
        x,
        y,
        rect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
        range: clonedRange,
      });
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRead = (delay = 20) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(readSelection, delay);
    };
    const onUp = () => scheduleRead(20);
    const onSelectionChange = () => {
      if (!window.matchMedia('(pointer: fine)').matches || window.learnAndroid) {
        scheduleRead(120);
      }
    };
    const onAndroidSel = () => scheduleRead(60);
    const onAndroidSelEnd = () => {
      if (timer) clearTimeout(timer);
      setSelDraft(null);
    };

    const onClick = (e: MouseEvent) => {
      const mark = (e.target as HTMLElement).closest<HTMLElement>('mark.hl[data-hl-id]');
      if (!mark) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const found = listRef.current.find((h) => h.id === mark.dataset.hlId);
      if (!found) return;
      e.preventDefault();
      setSelDraft(null);
      setEditing(found);
      setEditNote(found.note);
      setEditColor(found.color);
    };

    const onScroll = () => setSelDraft(null);

    body.addEventListener('mouseup', onUp);
    body.addEventListener('touchend', onUp);
    body.addEventListener('click', onClick);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('learn:android-selection', onAndroidSel);
    window.addEventListener('learn:android-selection-end', onAndroidSelEnd);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (timer) clearTimeout(timer);
      body.removeEventListener('mouseup', onUp);
      body.removeEventListener('touchend', onUp);
      body.removeEventListener('click', onClick);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('learn:android-selection', onAndroidSel);
      window.removeEventListener('learn:android-selection-end', onAndroidSelEnd);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (editing) {
      window.dispatchEvent(new CustomEvent('overlays:close', { detail: 'hl-modal' }));
      root.setAttribute('data-overlay', 'hl-modal');
    } else if (root.getAttribute('data-overlay') === 'hl-modal') {
      root.removeAttribute('data-overlay');
    }
  }, [editing]);

  async function createHl(color: HighlightColor, openNoteAfter = false) {
    if (!selDraft) return;
    const draft = selDraft;
    setSelDraft(null);
    window.getSelection()?.removeAllRanges();
    try {
      const r = await apiFetch('/api/highlights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docKey,
          quote: draft.quote,
          prefix: draft.prefix || null,
          suffix: draft.suffix || null,
          color,
          note: '',
        }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const created = (await r.json()) as Highlight;
      const next = [...listRef.current, created];
      setHighlights(next);
      paintMarks(next);
      window.learnAndroid?.haptic?.('tick');
      if (openNoteAfter) {
        setEditing(created);
        setEditNote('');
        setEditColor(created.color);
      } else {
        toast(L(lang, 'Highlighted', 'Đã đánh dấu'));
      }
    } catch {
      toast(L(lang, 'Could not save highlight', 'Không lưu được đánh dấu'), 'error');
    }
  }

  function translateSelection() {
    if (!selDraft) return;
    const { quote, rect, range } = selDraft;
    setSelDraft(null);
    window.getSelection()?.removeAllRanges();
    window.dispatchEvent(
      new CustomEvent('learn:translate', {
        detail: { text: quote, rect, range },
      }),
    );
  }

  function copySelection() {
    if (!selDraft) return;
    const quote = selDraft.quote;
    setSelDraft(null);
    navigator.clipboard.writeText(quote).then(
      () => toast(L(lang, 'Copied', 'Đã sao chép')),
      () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
    );
  }

  function askAiSelection() {
    if (!selDraft) return;
    const quote = selDraft.quote;
    setSelDraft(null);
    window.getSelection()?.removeAllRanges();
    window.dispatchEvent(
      new CustomEvent('ai:ask', {
        detail: {
          mode: 'explain',
          quote,
          docKey,
          docTitle: `${sourceTitle} · ${docTitle}`,
        },
      }),
    );
  }

  async function saveEdit() {
    if (!editing || saving) return;
    setSaving(true);
    try {
      const r = await apiFetch('/api/highlights', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editing.id, note: editNote, color: editColor }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const updated = (await r.json()) as Highlight;
      const next = listRef.current.map((h) => (h.id === updated.id ? updated : h));
      setHighlights(next);
      paintMarks(next);
      setEditing(null);
      toast(L(lang, 'Highlight updated', 'Đã cập nhật đánh dấu'));
    } catch {
      toast(L(lang, 'Could not update highlight', 'Không cập nhật được đánh dấu'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function deleteEdit() {
    if (!editing || saving) return;
    setSaving(true);
    try {
      const r = await apiFetch(`/api/highlights?id=${encodeURIComponent(editing.id)}`, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
      const next = listRef.current.filter((h) => h.id !== editing.id);
      setHighlights(next);
      paintMarks(next);
      setEditing(null);
      toast(L(lang, 'Highlight removed', 'Đã xóa đánh dấu'));
    } catch {
      toast(L(lang, 'Could not remove highlight', 'Không xóa được đánh dấu'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {selDraft && (
        <div
          class="hl-popover"
          role="toolbar"
          aria-label={L(lang, 'Selection actions', 'Thao tác đoạn bôi đen')}
          style={`left:${selDraft.x}px;top:${selDraft.y}px;transform:translateX(-50%)`}
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button type="button" onClick={() => void createHl('accent')} title={L(lang, 'Highlight', 'Đánh dấu')}>
            <span class="hl-swatch" data-c="accent" />
            {L(lang, 'Highlight', 'Đánh dấu')}
          </button>
          <button
            type="button"
            onClick={() => void createHl('yellow')}
            aria-label={L(lang, 'Amber highlight', 'Đánh dấu vàng')}
            title={L(lang, 'Amber highlight', 'Đánh dấu vàng')}
            style="padding:0 6px"
          >
            <span class="hl-swatch" data-c="yellow" />
          </button>
          <button
            type="button"
            onClick={() => void createHl('green')}
            aria-label={L(lang, 'Green highlight', 'Đánh dấu xanh lá')}
            title={L(lang, 'Green highlight', 'Đánh dấu xanh lá')}
            style="padding:0 6px"
          >
            <span class="hl-swatch" data-c="green" />
          </button>
          <span class="hl-sep" aria-hidden="true" />
          {document.documentElement.dataset.guest !== '1' && (
            <>
              <button type="button" onClick={translateSelection}>
                {L(lang, 'Translate', 'Dịch')}
              </button>
              <button type="button" onClick={askAiSelection} style="color:var(--accent);font-weight:500">
                {L(lang, 'Ask AI', 'Hỏi AI')}
              </button>
            </>
          )}
          <button type="button" onClick={() => void createHl('accent', true)}>
            {L(lang, 'Note', 'Ghi chú')}
          </button>
          <button type="button" onClick={copySelection}>
            {L(lang, 'Copy', 'Chép')}
          </button>
        </div>
      )}

      {editing && (
        <div class="modal-root" onMouseDown={(e) => e.target === e.currentTarget && setEditing(null)}>
          <div class="modal overlay" role="dialog" aria-modal="true" aria-labelledby="hlEditTitle">
            <div class="modal-head">
              <h2 id="hlEditTitle">{L(lang, 'Highlight', 'Đánh dấu')}</h2>
              <button type="button" class="icon-btn" onClick={() => setEditing(null)} aria-label={L(lang, 'Close', 'Đóng')}>
                <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
              </button>
            </div>
            <div class="modal-body">
              <blockquote style="margin:0;padding:10px 12px;border-left:2px solid var(--accent);background:var(--surface-2);border-radius:4px;font-size:13.5px;color:var(--fg)">
                {editing.quote}
              </blockquote>
              <div style="display:flex;align-items:center;gap:8px">
                <span class="label" style="margin:0">
                  {L(lang, 'Tint', 'Màu')}
                </span>
                {COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    class="icon-btn bordered"
                    aria-pressed={editColor === c.id}
                    aria-label={L(lang, c.en, c.vi)}
                    title={L(lang, c.en, c.vi)}
                    onClick={() => setEditColor(c.id)}
                    style={editColor === c.id ? 'border-color:var(--fg)' : undefined}
                  >
                    <span class="hl-swatch" data-c={c.id} />
                  </button>
                ))}
              </div>
              <label style="display:grid;gap:6px">
                <span class="label" style="margin:0">
                  {L(lang, 'Note', 'Ghi chú')}
                </span>
                <textarea
                  class="textarea mono"
                  rows={4}
                  value={editNote}
                  onInput={(e) => setEditNote((e.target as HTMLTextAreaElement).value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void saveEdit();
                    }
                  }}
                  placeholder={L(lang, 'Add a brief annotation…', 'Thêm ghi chú ngắn…')}
                />
              </label>
            </div>
            <div class="modal-foot">
              <button type="button" class="btn btn-danger btn-sm" style="margin-right:auto" disabled={saving} onClick={() => void deleteEdit()}>
                {L(lang, 'Delete', 'Xóa')}
              </button>
              <button type="button" class="btn btn-primary btn-sm" disabled={saving} onClick={() => void saveEdit()}>
                {saving ? L(lang, 'Saving…', 'Đang lưu…') : L(lang, 'Save', 'Lưu')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
