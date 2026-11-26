import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { iconBody, type IconName } from '../components/icons';
import { toast } from './client/toast';

type Kind = 'all' | 'docs' | 'pdfs' | 'papers' | 'problems' | 'notes' | 'highlights' | 'cards';
const KINDS: { id: Kind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'docs', label: 'Docs' },
  { id: 'pdfs', label: 'PDFs' },
  { id: 'papers', label: 'Papers' },
  { id: 'problems', label: 'Problems' },
  { id: 'notes', label: 'Notes' },
  { id: 'highlights', label: 'Highlights' },
  { id: 'cards', label: 'Cards' },
];

interface Hit {
  kind: string;
  sourceId: string;
  sourceTitle?: string;
  path: string;
  page?: number;
  title: string;
  heading?: string;
  snippet: string;
  href: string;
  score: number;
}
interface SearchResponse {
  q: string;
  total: number;
  hits: Hit[];
}
interface QuickResponse {
  recent: { docKey: string; sourceTitle: string; title: string; href: string; position: { page?: number }; progress: number }[];
  bookmarks: { id: number; sourceTitle: string; docTitle: string; label: string | null; page: number | null; href: string }[];
}
type Status = 'idle' | 'loading' | 'ok' | 'missing' | 'error';

interface Item {
  key: string;
  href: string;
  title: string;
  path: string;
  icon: IconName;
  snippet?: string;
  variant?: 'more' | 'sub' | 'action';
  group?: string;
  run?: () => void;
}

const PAGES: Item[] = [
  { key: 'p:desk', href: '/', title: 'Go to Desk', path: 'g d', icon: 'house' },
  { key: 'p:review', href: '/review', title: 'Go to Review', path: 'g v', icon: 'cards' },
  { key: 'p:sync', href: '/sync', title: 'Go to Sync & offline', path: 'g s', icon: 'arrows-clockwise' },
  { key: 'p:library', href: '/library', title: 'Go to Library', path: 'g l', icon: 'books' },
  { key: 'p:paths', href: '/paths', title: 'Go to Paths', path: 'g r', icon: 'path' },
  { key: 'p:problems', href: '/problems', title: 'Go to Problems', path: 'g x', icon: 'graduation-cap' },
  { key: 'p:papers', href: '/papers', title: 'Go to Papers', path: 'g p', icon: 'scroll' },
  { key: 'p:notes', href: '/notes', title: 'Go to Notes & highlights', path: 'g n', icon: 'note-pencil' },
];

const KIND_ICON: Record<string, IconName> = {
  docs: 'file-text',
  doc: 'file-text',
  pdfs: 'file-pdf',
  pdf: 'file-pdf',
  papers: 'scroll',
  paper: 'scroll',
  problems: 'graduation-cap',
  problem: 'graduation-cap',
  notes: 'note-pencil',
  note: 'note-pencil',
  highlights: 'highlighter',
  highlight: 'highlighter',
  cards: 'cards',
  card: 'cards',
};

const Icon = ({ name }: { name: IconName }) => (
  <svg class="icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconBody(name) }} />
);

let decoder: HTMLTextAreaElement | null = null;
function decode(s: string): string {
  decoder ??= document.implementation.createHTMLDocument('').createElement('textarea');
  decoder.innerHTML = s;
  return decoder.value;
}

function snippetNodes(html: string): (string | JSX.Element)[] {
  const out: (string | JSX.Element)[] = [];
  let marked = false;
  html.split(/(<mark>|<\/mark>)/i).forEach((part, i) => {
    if (/^<mark>$/i.test(part)) return void (marked = true);
    if (/^<\/mark>$/i.test(part)) return void (marked = false);
    const text = decode(part);
    if (text) out.push(marked ? <mark key={i}>{text}</mark> : text);
  });
  return out;
}

export default function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const [res, setRes] = useState<SearchResponse | null>(null);
  const [quick, setQuick] = useState<QuickResponse | null>(null);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  const wasOpen = useRef(false);
  useEffect(() => {
    const onOpen = () => {
      returnFocus.current = document.activeElement as HTMLElement | null;
      setOpen(true);
    };
    const closeOther = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== 'palette') setOpen(false);
    };
    const onNotes = () => setOpen(false);
    window.addEventListener('palette:open', onOpen);
    window.addEventListener('overlays:close', closeOther);
    window.addEventListener('notes:toggle', onNotes);
    return () => {
      window.removeEventListener('palette:open', onOpen);
      window.removeEventListener('overlays:close', closeOther);
      window.removeEventListener('notes:toggle', onNotes);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (open) {
      wasOpen.current = true;
      window.dispatchEvent(new CustomEvent('overlays:close', { detail: 'palette' }));
      root.setAttribute('data-overlay', 'palette');
      requestAnimationFrame(() => input.current?.select());
      fetch('/api/quick')
        .then((r) => (r.ok ? (r.json() as Promise<QuickResponse>) : null))
        .then((d) => d && setQuick(d))
        .catch(() => {});
    } else if (wasOpen.current) {
      wasOpen.current = false;
      if (root.getAttribute('data-overlay') === 'palette') {
        root.removeAttribute('data-overlay');
        returnFocus.current?.focus?.();
      }
    }
  }, [open]);

  useEffect(() => {
    const term = q.trim();
    if (!open || !term) {
      setStatus('idle');
      setRes(null);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setStatus('loading');
      try {
        const r = await fetch(`/api/search?q=${encodeURIComponent(term)}&kind=${kind}&limit=40`, { signal: ctl.signal });
        if (r.status === 404) return setStatus('missing');
        if (!r.ok) {
          const body = (await r.json().catch(() => null)) as { error?: string } | null;
          setError(body?.error ?? `HTTP ${r.status}`);
          return setStatus('error');
        }
        setRes((await r.json()) as SearchResponse);
        setStatus('ok');
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
        setError((e as Error).message);
        setStatus('error');
      }
    }, 110);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, kind, open]);

  const term = q.trim().toLowerCase();
  const isReader = typeof document !== 'undefined' && document.body.classList.contains('is-reader');

  const actions: Item[] = useMemo(() => {
    if (kind !== 'all') return [];
    const base: Item[] = [
      ...(isReader
        ? [
            {
              key: 'a:focus',
              href: '',
              title: 'Toggle Focus Mode',
              path: 'f',
              icon: 'corners-out' as IconName,
              variant: 'action' as const,
              run: () => window.dispatchEvent(new CustomEvent('reader:toggle-focus')),
            },
          ]
        : []),
      {
        key: 'a:new-card',
        href: '',
        title: 'New Flashcard',
        path: isReader ? 'c' : 'review',
        icon: 'plus',
        variant: 'action',
        run: () => {
          const hasComposer = document.body.classList.contains('is-reader') || location.pathname === '/review';
          if (hasComposer) window.dispatchEvent(new CustomEvent('card:compose', { detail: {} }));
          else location.href = '/review?new=1';
        },
      },
      {
        key: 'a:theme',
        href: '',
        title: 'Toggle Theme (System / Light / Dark)',
        path: 'appearance',
        icon: 'moon',
        variant: 'action',
        run: () => {
          const cur = (document.documentElement.dataset.themePref || 'system') as 'system' | 'light' | 'dark';
          const next = cur === 'system' ? 'light' : cur === 'light' ? 'dark' : 'system';
          window.__setTheme?.(next);
          toast(`Theme: ${next}`);
        },
      },
      {
        key: 'a:sync',
        href: '',
        title: 'Sync Now',
        path: 'sync',
        icon: 'arrows-clockwise',
        variant: 'action',
        run: () => {
          if (window.learnSync?.syncNow) {
            void window.learnSync.syncNow().then(
              () => toast('Synced'),
              () => toast('Sync failed', 'error'),
            );
          } else {
            location.href = '/sync';
          }
        },
      },
    ];
    return term ? base.filter((a) => `${a.title} ${a.path}`.toLowerCase().includes(term)) : base;
  }, [term, kind, isReader]);

  const pages = useMemo(() => (kind === 'all' ? PAGES.filter((p) => !term || `${p.title} ${p.path}`.toLowerCase().includes(term)) : []), [term, kind]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  useEffect(() => setExpanded(new Set()), [res]);

  const recentItems: Item[] = useMemo(() => {
    if (term || kind !== 'all' || !quick?.recent.length) return [];
    return quick.recent.slice(0, 5).map((r) => ({
      key: `q:r:${r.docKey}`,
      href: r.href,
      title: r.title,
      path: `${r.sourceTitle}${r.position.page ? ` · p. ${r.position.page}` : ` · ${Math.round(r.progress * 100)}%`}`,
      icon: r.position.page ? 'file-pdf' : 'book-open',
    }));
  }, [term, kind, quick]);

  const bookmarkItems: Item[] = useMemo(() => {
    if (term || kind !== 'all' || !quick?.bookmarks.length) return [];
    return quick.bookmarks.slice(0, 4).map((b) => ({
      key: `q:b:${b.id}`,
      href: b.href,
      title: b.label || b.docTitle,
      path: `${b.sourceTitle}${b.page ? ` · p. ${b.page}` : ''}`,
      icon: 'bookmark',
    }));
  }, [term, kind, quick]);

  const hits: Item[] = useMemo(() => {
    const groups = new Map<string, Hit[]>();
    for (const h of res?.hits ?? []) {
      const k = `${h.kind === 'note' || h.kind === 'highlight' || h.kind === 'card' ? h.kind : h.sourceId}:${h.path}:${h.kind === 'card' || h.kind === 'highlight' ? h.title : ''}`;
      groups.set(k, [...(groups.get(k) ?? []), h]);
    }
    const out: Item[] = [];
    for (const [g, [h, ...all]] of groups) {
      const seen = new Set([h!.href]);
      const rest = all.filter((r) => !seen.has(r.href) && !!seen.add(r.href));
      out.push({
        key: `h:${g}`,
        href: h!.href,
        title: h!.heading && h!.heading !== h!.title ? `${h!.title} · ${h!.heading}` : h!.title,
        path:
          h!.kind === 'problem'
            ? `${h!.sourceTitle ?? h!.sourceId} · problem`
            : h!.kind === 'card'
              ? `${h!.sourceTitle || 'Flashcard'} · card`
              : h!.kind === 'highlight'
                ? `${h!.sourceTitle || h!.sourceId} · highlight`
                : `${h!.sourceTitle && h!.sourceTitle !== h!.title ? `${h!.sourceTitle} / ` : ''}${h!.path}${h!.page ? ` · p. ${h!.page}` : ''}`,
        icon: KIND_ICON[h!.kind] ?? 'file-text',
        snippet: h!.snippet,
      });
      if (!rest.length) continue;
      const openGroup = expanded.has(g);
      out.push({ key: `m:${g}`, href: '', title: openGroup ? `Hide ${rest.length} more` : `+${rest.length} more in this doc`, path: '', icon: 'caret-down', variant: 'more', group: g });
      if (openGroup)
        rest.forEach((r, i) =>
          out.push({
            key: `s:${g}:${i}`,
            href: r.href,
            title: r.page ? `p. ${r.page}` : (r.heading ?? r.title),
            path: '',
            icon: 'arrow-right',
            snippet: r.snippet,
            variant: 'sub',
            group: g,
          }),
        );
    }
    return out;
  }, [res, expanded]);

  const items = [...hits, ...actions, ...recentItems, ...bookmarkItems, ...pages];

  useEffect(() => setSel(0), [res, term, kind, quick]);
  const toggle = (g: string) =>
    setExpanded((cur) => {
      const n = new Set(cur);
      if (n.has(g)) n.delete(g);
      else n.add(g);
      return n;
    });
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    if (!open) return;
    const onWin = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', onWin, true);
    return () => window.removeEventListener('keydown', onWin, true);
  }, [open]);

  if (!open) return null;

  const close = () => setOpen(false);
  const go = (it: Item | undefined, newTab: boolean) => {
    if (!it) return;
    if (it.variant === 'more') return toggle(it.group!);
    if (it.variant === 'action' && it.run) {
      close();
      it.run();
      return;
    }
    if (newTab) window.open(it.href, '_blank', 'noopener');
    else location.href = it.href;
  };
  keyRef.current = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(items.length - 1, s + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    } else if (e.key === 'Enter') {
      if (e.target instanceof HTMLElement && e.target.closest('.palette-tabs button, a.palette-more')) return;
      e.preventDefault();
      go(items[sel], e.metaKey || e.ctrlKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const i = KINDS.findIndex((k) => k.id === kind);
      setKind(KINDS[(i + (e.shiftKey ? KINDS.length - 1 : 1)) % KINDS.length]!.id);
    }
  };

  const row = (it: Item, i: number) =>
    it.variant === 'more' ? (
      <li
        key={it.key}
        id={`appPal${i}`}
        role="option"
        class="palette-more-toggle"
        aria-selected={i === sel}
        aria-expanded={expanded.has(it.group!)}
        onMouseMove={() => i !== sel && setSel(i)}
        onClick={() => toggle(it.group!)}
      >
        {it.title}
      </li>
    ) : (
      <li
        key={it.key}
        id={`appPal${i}`}
        role="option"
        class={`palette-hit${it.variant === 'sub' ? ' palette-sub' : ''}`}
        aria-selected={i === sel}
        onMouseMove={() => i !== sel && setSel(i)}
        onClick={(e) => go(it, e.metaKey || e.ctrlKey)}
      >
        <Icon name={it.icon} />
        <div style="min-width:0">
          <div class="palette-hit-title">{it.title}</div>
          {it.path && <div class="palette-hit-path">{it.path}</div>}
        </div>
        {it.snippet && <div class="palette-hit-snippet">{snippetNodes(it.snippet)}</div>}
      </li>
    );

  let idx = 0;

  return (
    <div class="palette-root" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="palette overlay" role="dialog" aria-modal="true" aria-label="Command palette and search">
        <div class="palette-input">
          <Icon name="search" />
          <input
            ref={input}
            value={q}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            placeholder="Search docs, PDFs, papers, notes, highlights, cards, or actions…"
            aria-label="Search"
            role="combobox"
            aria-expanded={items.length > 0}
            aria-controls="appPaletteList"
            aria-activedescendant={items.length ? `appPal${sel}` : undefined}
            autocomplete="off"
            spellcheck={false}
          />
          {status === 'loading' && <span class="count">searching</span>}
          {status === 'ok' && res && <span class="count">{res.total.toLocaleString('en')} results</span>}
        </div>
        <div class="palette-tabs" role="tablist" aria-label="Filter">
          {KINDS.map((k) => (
            <button key={k.id} type="button" role="tab" aria-selected={k.id === kind} onClick={() => (setKind(k.id), input.current?.focus())}>
              {k.label}
            </button>
          ))}
        </div>
        <div class="palette-body" ref={list}>
          {status === 'missing' && (
            <div class="palette-state">
              <strong>Full-text search is not available yet.</strong>
              Page shortcuts below still work.
            </div>
          )}
          {status === 'error' && (
            <div class="palette-state">
              <strong>Search failed.</strong>
              {error}
            </div>
          )}
          {status === 'ok' && hits.length === 0 && actions.length === 0 && pages.length === 0 && (
            <div class="palette-state">
              <strong>No results for “{q.trim()}”.</strong>
              {kind === 'all' ? 'Try fewer or different words.' : 'Try another filter, or All.'}
            </div>
          )}
          <ul class="palette-list" id="appPaletteList" role="listbox" aria-label="Results">
            {hits.map((it) => row(it, idx++))}
            {actions.length > 0 && <li role="presentation" class="label palette-group">Actions</li>}
            {actions.map((it) => row(it, idx++))}
            {recentItems.length > 0 && <li role="presentation" class="label palette-group">Continue reading</li>}
            {recentItems.map((it) => row(it, idx++))}
            {bookmarkItems.length > 0 && <li role="presentation" class="label palette-group">Bookmarks</li>}
            {bookmarkItems.map((it) => row(it, idx++))}
            {pages.length > 0 && <li role="presentation" class="label palette-group">Navigate</li>}
            {pages.map((it) => row(it, idx++))}
          </ul>
          {status === 'ok' && res && res.total > hits.length && (
            <a class="palette-more" href={`/search?q=${encodeURIComponent(q.trim())}${kind !== 'all' ? `&kind=${kind}` : ''}`}>
              All {res.total.toLocaleString('en')} results on the search page →
            </a>
          )}
        </div>
        <div class="palette-foot" aria-hidden="true">
          <span>
            <kbd class="kbd">↑</kbd>
            <kbd class="kbd">↓</kbd> move
          </span>
          <span>
            <kbd class="kbd">↵</kbd> run / open
          </span>
          <span>
            <kbd class="kbd">Ctrl</kbd>
            <kbd class="kbd">↵</kbd> new tab
          </span>
          <span>
            <kbd class="kbd">Tab</kbd> filter
          </span>
          <span>
            <kbd class="kbd">Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
