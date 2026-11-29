import { useEffect, useRef, useState } from 'preact/hooks';
import { iconBody } from '../components/icons';
import type { Note } from '../lib/types';
import { L, useLang } from './client/i18n';
import { createSaver, type Saver } from './client/saver';

interface Props {
  docKey: string;
  docTitle: string;
  sourceTitle: string;
  /** PDFs: one note per page, following the viewer's `pdf:page` events. */
  paged?: boolean;
  initialPage?: number;
}
type SaveState = 'loading' | 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

const LABEL: Record<SaveState, { en: string; vi: string }> = {
  loading: { en: 'Loading', vi: 'Đang tải' },
  idle: { en: 'No changes', vi: 'Chưa thay đổi' },
  dirty: { en: 'Unsaved', vi: 'Chưa lưu' },
  saving: { en: 'Saving', vi: 'Đang lưu' },
  saved: { en: 'Saved', vi: 'Đã lưu' },
  error: { en: 'Not saved', vi: 'Lỗi lưu' },
};

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Right slide-over with one plain-text note per doc (page null), or per page for PDFs. Autosaves. */
export default function NotesPanel({ docKey, docTitle, sourceTitle, paged = false, initialPage = 1 }: Props) {
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const [state, setState] = useState<SaveState>('loading');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState<number | null>(paged ? initialPage : null);
  const pageRef = useRef<number | null>(paged ? initialPage : null);
  const notes = useRef(new Map<number | null, Note>());
  /** Unsaved text per page; an entry stays until the save of that exact text is confirmed. */
  const drafts = useRef(new Map<number | null, string>());
  const savers = useRef(new Map<number | null, Saver<string>>());
  const loading = useRef<Promise<void> | null>(null);
  const loaded = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const show = (p: number | null, st: SaveState, err?: string) => {
    if (p !== pageRef.current) return;
    setState(st);
    if (err) setError(err);
  };

  function saverFor(p: number | null): Saver<string> {
    let sv = savers.current.get(p);
    if (sv) return sv;
    sv = createSaver<string>({
      delay: 700,
      before: ensureLoaded,
      request: (b) => {
        const n = notes.current.get(p);
        if (n) return { url: '/api/notes', method: 'PUT', data: { id: n.id, body: b } };
        // POST upserts on (docKey, page), so repeating it (retry, unload) never makes a second row.
        return { url: '/api/notes', method: 'POST', data: { docKey, body: b, ...(p !== null ? { page: p } : {}) } };
      },
      onSaved: (res, b) => {
        // A stale reply may carry the newer stored note, or nothing: keep the id only when there is one.
        const saved = res as Partial<Note> | null;
        if (typeof saved?.id === 'number') notes.current.set(p, saved as Note);
        if (drafts.current.get(p) === b) drafts.current.delete(p);
        if (p === pageRef.current && saved?.updatedAt) setSavedAt(saved.updatedAt);
        const hasAny = [...notes.current.values()].some((n) => n.body.trim().length > 0);
        window.dispatchEvent(new CustomEvent('notes:saved', { detail: { docKey, hasNote: hasAny } }));
      },
      onState: (st, err) => show(p, st, err),
    });
    savers.current.set(p, sv);
    return sv;
  }

  const openRef = useRef(false);
  openRef.current = open;
  const closeBtn = useRef<HTMLButtonElement>(null);

  /** Loads the doc's notes once; retried (not skipped) before any save after a failure. */
  function ensureLoaded(): Promise<void> {
    if (loaded.current) return Promise.resolve();
    loading.current ??= (async () => {
      try {
        const r = await fetch(`/api/notes?docKey=${encodeURIComponent(docKey)}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const list = (await r.json()) as Note[];
        notes.current = new Map(list.map((x) => [x.page, x]));
        loaded.current = true;
      } finally {
        loading.current = null;
      }
    })();
    return loading.current;
  }

  /** The one pending load retry; cleared on success and when the panel closes. */
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopRetry = () => {
    if (retry.current) clearTimeout(retry.current);
    retry.current = null;
  };

  async function load() {
    stopRetry();
    if (!drafts.current.has(pageRef.current)) setState('loading');
    try {
      await ensureLoaded();
      stopRetry();
      const p = pageRef.current;
      const n = notes.current.get(p) ?? null;
      setBody(drafts.current.get(p) ?? n?.body ?? '');
      setSavedAt(n?.updatedAt ?? null);
      setState(drafts.current.has(p) ? 'dirty' : 'idle');
      if (openRef.current) requestAnimationFrame(() => area.current?.focus());
    } catch (e) {
      setError((e as Error).message);
      setState('error');
      // Typing stays disabled until the existing note is known, so nothing can overwrite it.
      if (!retry.current) retry.current = setTimeout(() => void load(), 4000);
    }
  }

  useEffect(() => {
    if (!paged) return;
    const onPage = (e: Event) => {
      const p = (e as CustomEvent<{ page: number }>).detail.page;
      if (p === pageRef.current) return;
      void savers.current.get(pageRef.current)?.flush();
      pageRef.current = p;
      setPage(p);
      if (loaded.current) {
        const n = notes.current.get(p);
        setBody(drafts.current.get(p) ?? n?.body ?? '');
        setSavedAt(n?.updatedAt ?? null);
        setState(drafts.current.has(p) ? 'dirty' : 'idle');
      }
    };
    window.addEventListener('pdf:page', onPage);
    return () => window.removeEventListener('pdf:page', onPage);
  }, []);

  useEffect(() => {
    const toggle = () => setOpen((o) => !o);
    const closeOther = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== 'notes') setOpen(false);
    };
    const onPal = () => setOpen(false);
    window.addEventListener('notes:toggle', toggle);
    window.addEventListener('overlays:close', closeOther);
    window.addEventListener('palette:open', onPal);
    return () => {
      window.removeEventListener('notes:toggle', toggle);
      window.removeEventListener('overlays:close', closeOther);
      window.removeEventListener('palette:open', onPal);
      for (const sv of savers.current.values()) sv.dispose();
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const scrim = document.getElementById('appReaderScrim');
    const close = () => setOpen(false);
    const onWinKey = (e: KeyboardEvent) => {
      if (root.getAttribute('data-overlay') !== 'notes') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void savers.current.get(pageRef.current)?.flush();
      }
    };
    if (open) {
      window.dispatchEvent(new CustomEvent('overlays:close', { detail: 'notes' }));
      root.setAttribute('data-overlay', 'notes');
      scrim?.classList.add('is-open');
      scrim?.addEventListener('click', close);
      window.addEventListener('keydown', onWinKey, true);
      requestAnimationFrame(() => (loaded.current ? area.current?.focus() : closeBtn.current?.focus()));
      if (!loaded.current) void load();
    } else {
      if (!root.classList.contains('nav-open')) scrim?.classList.remove('is-open');
      if (root.getAttribute('data-overlay') === 'notes') root.removeAttribute('data-overlay');
      stopRetry();
      void savers.current.get(pageRef.current)?.flush();
    }
    return () => {
      scrim?.removeEventListener('click', close);
      window.removeEventListener('keydown', onWinKey, true);
    };
  }, [open]);

  const onInput = (v: string) => {
    setBody(v);
    drafts.current.set(pageRef.current, v);
    saverFor(pageRef.current).set(v);
  };

  return (
    <aside class={`notes overlay${open ? ' is-open' : ''}`} aria-label={L(lang, 'Notes', 'Ghi chú')} aria-hidden={!open}>
      <div class="notes-head">
        <h2>{L(lang, 'Notes', 'Ghi chú')}</h2>
        <button
          ref={closeBtn}
          type="button"
          class="icon-btn"
          aria-label={L(lang, 'Close notes (Esc)', 'Đóng ghi chú (Esc)')}
          title={L(lang, 'Close (Esc)', 'Đóng (Esc)')}
          onClick={() => setOpen(false)}
          tabIndex={open ? 0 : -1}
        >
          <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody('x') }} />
        </button>
      </div>
      <div class="notes-doc">
        <p class="kicker">{sourceTitle}</p>
        <div>
          {docTitle}
          {page !== null && <span class="mono faint"> · {L(lang, `p. ${page}`, `tr. ${page}`)}</span>}
        </div>
      </div>
      <textarea
        ref={area}
        value={body}
        onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
        placeholder={L(lang, 'Plain text notes · Saved automatically', 'Ghi chú văn bản thuần · Tự động lưu')}
        aria-label={page !== null ? L(lang, `Note for page ${page}`, `Ghi chú trang ${page}`) : L(lang, 'Note for this document', 'Ghi chú tài liệu này')}
        disabled={!loaded.current}
        tabIndex={open ? 0 : -1}
        spellcheck
      />
      <div class="notes-foot">
        <span class="save-state" data-state={state} title={state === 'error' ? error : undefined}>
          {LABEL[state][lang]}
          {state === 'error' && error ? `: ${error}` : ''}
        </span>
        <span>{savedAt ? L(lang, `Last saved ${time(savedAt)}`, `Lưu lúc ${time(savedAt)}`) : L(lang, 'Not saved yet', 'Chưa lưu lần nào')}</span>
      </div>
    </aside>
  );
}
