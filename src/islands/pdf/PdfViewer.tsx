import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { L, useLang } from '../client/i18n';
import { overlayOpen } from '../client/keys';
import { toast } from '../client/toast';
import './pdf-viewer.css';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfViewerProps {
  /** URL of the PDF (a `/raw/...` route; must answer Range requests). */
  src: string;
  /** `${sourceId}:${path}`; the current page is saved to /api/progress under it. */
  docKey: string;
  title: string;
  initialPage?: number;
}

/** Detail of the `pdf:page` window event. */
export interface PdfPageEvent {
  page: number;
  total: number;
  pageText?: string;
}

export interface LearnPdfState {
  docKey: string;
  page: number;
  total: number;
  pageText: string;
}

declare global {
  interface Window {
    __learnPdfState?: LearnPdfState;
  }
}

interface PdfSelectionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface PdfSelectionDraft {
  quote: string;
  page: number;
  x: number;
  y: number;
  rect: PdfSelectionRect;
}

interface OutlineNode {
  title: string;
  dest: unknown;
  items: OutlineNode[];
}

interface Match {
  page: number;
  item: number;
  start: number;
  end: number;
}

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const BUFFER = 2;
const SAVE_DELAY = 1500;
const GAP = 12;

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export default function PdfViewer({ src, docKey, title, initialPage = 1 }: PdfViewerProps) {
  const lang = useLang();
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [base, setBase] = useState<{ w: number; h: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [fit, setFit] = useState(true);
  const [page, setPage] = useState(Math.max(1, initialPage));
  const [pageInput, setPageInput] = useState(String(Math.max(1, initialPage)));
  const [dark, setDark] = useState(false);
  const [outline, setOutline] = useState<OutlineNode[] | null>(null);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Match[]>([]);
  const [current, setCurrent] = useState(-1);
  const [scanning, setScanning] = useState(false);
  const [selDraft, setSelDraft] = useState<PdfSelectionDraft | null>(null);

  const pdfRootRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pageEls = useRef<HTMLDivElement[]>([]);
  const findInput = useRef<HTMLInputElement>(null);
  const pageInputEl = useRef<HTMLInputElement>(null);
  const rendered = useRef(new Map<number, { scale: number; task: RenderTask | null; text: pdfjs.TextLayer | null }>());
  const texts = useRef(new Map<number, string[]>());
  const sizes = useRef(new Map<number, { w: number; h: number }>());
  const matchesRef = useRef<Match[]>([]);
  const currentRef = useRef(-1);
  const restored = useRef(false);
  /**
   * The page the view is anchored to: the restored/`?page=`/jumped-to page, or (once the user scrolls) the
   * page under the upper third. Zoom, fit-width and late page-size changes keep this page in place.
   */
  const anchor = useRef(Math.max(1, initialPage));
  /** True once the user scrolls by hand; until then the current page is exactly the anchor. */
  const userMoved = useRef(false);
  const total = doc?.numPages ?? 0;

  // ---------- load ----------
  useEffect(() => {
    let cancelled = false;
    // CMaps, standard fonts and decoders come from the installed pdfjs-dist (src/pages/pdfjs/[...path].ts).
    const assets = new URL(`/pdfjs/${pdfjs.version}/`, location.origin).href;
    const task = pdfjs.getDocument({
      url: src,
      disableAutoFetch: true,
      rangeChunkSize: 262144,
      cMapUrl: `${assets}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${assets}standard_fonts/`,
      // Non-embedded standard fonts use pdf.js's bundled fonts, not whatever the OS has.
      useSystemFonts: false,
      wasmUrl: `${assets}wasm/`,
      iccUrl: `${assets}iccs/`,
    });
    task.promise.then(
      async (d) => {
        if (cancelled) return;
        const first = await d.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        setBase({ w: vp.width, h: vp.height });
        setDoc(d);
        d.getOutline().then((o) => !cancelled && setOutline((o as OutlineNode[] | null)?.length ? (o as OutlineNode[]) : null));
      },
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [src]);

  // ---------- layout ----------
  const fitScale = useCallback(() => {
    const el = scroller.current;
    return el && base ? Math.max(0.25, (el.clientWidth - 2 * GAP) / base.w) : 1;
  }, [base]);

  useEffect(() => {
    if (!fit || !base) return;
    const apply = () => setScale(fitScale());
    apply();
    const ro = new ResizeObserver(apply);
    if (scroller.current) ro.observe(scroller.current);
    return () => ro.disconnect();
  }, [fit, base, fitScale]);

  const sizeOf = (n: number) => {
    const s = sizes.current.get(n) ?? base ?? { w: 612, h: 792 };
    return { w: s.w * scale, h: s.h * scale };
  };

  const scrollerScrolls = () => {
    const s = scroller.current;
    return !!s && s.scrollHeight > s.clientHeight + 1;
  };

  /** Scrolls by dy pixels in whichever element scrolls (the viewer's scroller or the window). */
  const shift = (dy: number) => {
    if (scrollerScrolls()) scroller.current!.scrollBy({ top: dy });
    else window.scrollBy({ top: dy });
  };

  /** Anchors the view on page n and brings its top to the top of the visible area (measured from rects). */
  const scrollToPage = useCallback((n: number, behavior: ScrollBehavior = 'auto') => {
    const el = pageEls.current[n - 1];
    const s = scroller.current;
    if (!el || !s) return;
    anchor.current = n;
    userMoved.current = false;
    if (scrollerScrolls()) s.scrollBy({ top: el.getBoundingClientRect().top - s.getBoundingClientRect().top - GAP, behavior });
    else el.scrollIntoView({ block: 'start', behavior });
  }, []);

  // ---------- rendering (visible pages ± BUFFER) ----------
  const unrender = (n: number) => {
    const r = rendered.current.get(n);
    r?.task?.cancel();
    r?.text?.cancel();
    rendered.current.delete(n);
    pageEls.current[n - 1]?.replaceChildren();
  };

  const highlight = useCallback((n: number) => {
    const r = rendered.current.get(n);
    const layer = r?.text;
    if (!layer) return;
    const divs = layer.textDivs as HTMLElement[];
    const strs = layer.textContentItemsStr as string[];
    const all = matchesRef.current;
    divs.forEach((div, i) => {
      const hits = all.map((m, idx) => ({ m, idx })).filter(({ m }) => m.page === n && m.item === i);
      const str = strs[i] ?? '';
      if (!hits.length) {
        if (div.childElementCount) div.textContent = str;
        return;
      }
      div.replaceChildren();
      let at = 0;
      for (const { m, idx } of hits) {
        if (m.start > at) div.append(str.slice(at, m.start));
        const mark = document.createElement('span');
        mark.className = idx === currentRef.current ? 'pdfv-hit pdfv-hit-current' : 'pdfv-hit';
        mark.textContent = str.slice(m.start, m.end);
        div.append(mark);
        at = m.end;
      }
      if (at < str.length) div.append(str.slice(at));
    });
  }, []);

  const renderPage = useCallback(
    async (n: number) => {
      if (!doc) return;
      const prev = rendered.current.get(n);
      if (prev && prev.scale === scale) return;
      if (prev) unrender(n);
      const entry = { scale, task: null as RenderTask | null, text: null as pdfjs.TextLayer | null };
      rendered.current.set(n, entry);
      let pg: PDFPageProxy;
      try {
        pg = await doc.getPage(n);
      } catch {
        return;
      }
      if (rendered.current.get(n) !== entry) return;
      const raw = pg.getViewport({ scale: 1 });
      if (!sizes.current.has(n)) sizes.current.set(n, { w: raw.width, h: raw.height });
      const vp = pg.getViewport({ scale });
      const el = pageEls.current[n - 1];
      if (!el) return;
      const oldHeight = el.offsetHeight;
      el.style.width = `${vp.width}px`;
      el.style.height = `${vp.height}px`;
      // A page above the anchor turned out taller or shorter than its placeholder: keep the anchor in place.
      const dh = el.offsetHeight - oldHeight;
      if (dh && n < anchor.current) {
        if (userMoved.current) shift(dh);
        else scrollToPage(anchor.current);
      }
      el.style.setProperty('--total-scale-factor', String(scale));
      const ratio = window.devicePixelRatio || 1;
      const canvas = document.createElement('canvas');
      canvas.className = 'pdfv-canvas';
      canvas.width = Math.floor(vp.width * ratio);
      canvas.height = Math.floor(vp.height * ratio);
      canvas.style.width = `${vp.width}px`;
      canvas.style.height = `${vp.height}px`;
      const textDiv = document.createElement('div');
      textDiv.className = 'pdfv-text';
      el.replaceChildren(canvas, textDiv);
      entry.task = pg.render({ canvas, viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined } as Parameters<PDFPageProxy['render']>[0]);
      try {
        await entry.task.promise;
        if (rendered.current.get(n) !== entry) return;
        entry.text = new pdfjs.TextLayer({ textContentSource: pg.streamTextContent(), container: textDiv, viewport: vp });
        await entry.text.render();
        if (Array.isArray(entry.text.textContentItemsStr) && !texts.current.has(n)) {
          texts.current.set(n, entry.text.textContentItemsStr as string[]);
        }
        if (rendered.current.get(n) === entry) highlight(n);
      } catch {
        // cancelled
      }
    },
    [doc, scale, highlight, scrollToPage],
  );

  /**
   * The part of the viewport where pages are visible. Measured from rects, so it works whether the
   * viewer's own scroller scrolls (fixed-height layout) or the page grows and the window scrolls.
   */
  const visibleBand = useCallback(() => {
    const r = scroller.current?.getBoundingClientRect();
    const top = Math.max(0, r?.top ?? 0);
    const bottom = Math.min(window.innerHeight, r?.bottom ?? window.innerHeight);
    return { top, bottom: Math.max(top + 1, bottom) };
  }, []);

  /** Page under the upper third of the visible band. */
  const pageAtScroll = useCallback(() => {
    const els = pageEls.current;
    if (!els.length) return 1;
    const band = visibleBand();
    const y = band.top + (band.bottom - band.top) / 3;
    let lo = 0;
    let hi = Math.min(els.length, total || els.length) - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (els[mid]!.getBoundingClientRect().top <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }, [visibleBand, total]);

  const update = useCallback(() => {
    if (!scroller.current || !total) return;
    const band = visibleBand();
    const first = pageAtScroll();
    let last = first;
    while (last < total && pageEls.current[last]!.getBoundingClientRect().top < band.bottom) last++;
    const from = Math.max(1, first - BUFFER);
    const to = Math.min(total, last + BUFFER);
    for (const n of [...rendered.current.keys()]) if (n < from - BUFFER || n > to + BUFFER) unrender(n);
    for (let n = from; n <= to; n++) void renderPage(n);
    // Until the user scrolls, the current page is the anchor (a page near the end may not reach the top).
    if (userMoved.current) anchor.current = first;
    setPage(userMoved.current ? first : anchor.current);
  }, [total, visibleBand, pageAtScroll, renderPage]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    // Hand scrolling (wheel, touch, scrollbar, scroll keys) moves the anchor with the view.
    const moved = () => {
      userMoved.current = true;
    };
    const movedByKey = (e: KeyboardEvent) => {
      if (!isTyping(e.target) && ['ArrowUp', 'ArrowDown', ' ', 'Home', 'End'].includes(e.key)) moved();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    window.addEventListener('wheel', moved, { passive: true });
    window.addEventListener('touchmove', moved, { passive: true });
    window.addEventListener('keydown', movedByKey);
    el.addEventListener('pointerdown', moved);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('wheel', moved);
      window.removeEventListener('touchmove', moved);
      window.removeEventListener('keydown', movedByKey);
      el.removeEventListener('pointerdown', moved);
      cancelAnimationFrame(raf);
    };
  }, [update]);

  // Layout (first load, zoom, fit-width): bring the anchor page back to the top and render around it.
  useEffect(() => {
    if (!doc || !base) return;
    if (!restored.current) anchor.current = Math.min(Math.max(1, initialPage), doc.numPages);
    let ran = false;
    const run = () => {
      if (ran) return;
      ran = true;
      const keepMoved = userMoved.current;
      scrollToPage(anchor.current);
      userMoved.current = keepMoved;
      restored.current = true;
      update();
    };
    const raf = requestAnimationFrame(run);
    const timer = window.setTimeout(run, 50);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, base, scale]);

  // ---------- page change: event + saved position ----------
  /** Latest page not yet saved; flushed after SAVE_DELAY, or at once when the page goes away. */
  const unsaved = useRef<{ page: number; total: number } | null>(null);
  const flush = useCallback(
    (keepalive: boolean) => {
      const p = unsaved.current;
      if (!p) return;
      unsaved.current = null;
      void fetch('/api/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docKey, position: { page: p.page, scroll: p.total > 1 ? (p.page - 1) / (p.total - 1) : 0 } }),
        keepalive,
      }).catch(() => {});
    },
    [docKey],
  );
  // Recorded while rendering, not in the effect below: effects run after paint (not at all in a hidden
  // tab until a timer fallback), and a page change made just before leaving would be lost.
  const shown = useRef(page);
  if (page !== shown.current) {
    shown.current = page;
    if (restored.current && total) unsaved.current = { page, total };
  }

  const joinPageItems = (items?: string[]) => (items ? items.join(' ').replace(/\s+/g, ' ').trim() : '');

  // ---------- find & page text ----------
  const pageText = useCallback(
    async (n: number) => {
      let t = texts.current.get(n);
      if (!t && doc && n >= 1 && n <= doc.numPages) {
        try {
          const content = await (await doc.getPage(n)).getTextContent();
          t = content.items.flatMap((it) => ('str' in it ? [it.str] : []));
          texts.current.set(n, t);
        } catch {
          return [];
        }
      }
      return t ?? [];
    },
    [doc],
  );

  useEffect(() => {
    if (!total) return;
    setPageInput(String(page));

    const publishState = (extracted: string) => {
      const st: LearnPdfState = { docKey, page, total, pageText: extracted };
      window.__learnPdfState = st;
      window.dispatchEvent(new CustomEvent<PdfPageEvent>('pdf:page', { detail: { page, total, pageText: extracted } }));
    };

    const cached = joinPageItems(texts.current.get(page));
    publishState(cached);

    let cancelled = false;
    if (doc) {
      void (async () => {
        const curItems = await pageText(page);
        if (cancelled || shown.current !== page) return;
        // Pre-warm adjacent pages silently for fast context & smooth scrolling
        if (page > 1 && !texts.current.has(page - 1)) void pageText(page - 1);
        if (page < total && !texts.current.has(page + 1)) void pageText(page + 1);
        const fresh = joinPageItems(curItems);
        if (fresh && fresh !== cached) publishState(fresh);
      })();
    }

    if (!unsaved.current) return () => void (cancelled = true);
    const t = setTimeout(() => flush(false), SAVE_DELAY);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [page, total, doc, docKey, flush, pageText]);

  useEffect(
    () => () => {
      if (window.__learnPdfState?.docKey === docKey) delete window.__learnPdfState;
    },
    [docKey],
  );

  // Smooth in-place jump when clicking a same-document `?page=N` citation in AI Buddy.
  useEffect(() => {
    const onJump = (e: Event) => {
      const detail = (e as CustomEvent<{ page?: number; docKey?: string }>).detail;
      if (!detail) return;
      if (detail.docKey && detail.docKey !== docKey) return;
      const rawTarget = Math.round(Number(detail.page));
      if (!Number.isFinite(rawTarget) || rawTarget < 1) return;
      const target = total ? Math.min(total, rawTarget) : rawTarget;
      scrollToPage(target, 'smooth');
      setPage(target);
      setPageInput(String(target));
      try {
        const u = new URL(window.location.href);
        u.searchParams.set('page', String(target));
        window.history.replaceState(null, '', `${u.pathname}${u.search}${u.hash}`);
      } catch {}
    };
    window.addEventListener('pdf:jump', onJump);
    return () => window.removeEventListener('pdf:jump', onJump);
  }, [docKey, total, scrollToPage]);

  // Floating "Ask AI" toolbar when selecting text inside `.pdfv-text`.
  useEffect(() => {
    let timer = 0;
    const inspectSelection = () => {
      const root = scroller.current;
      const sel = window.getSelection();
      if (!root || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelDraft(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const container = range.commonAncestorContainer;
      const el = container instanceof Element ? container : container.parentElement;
      if (!el || !root.contains(el) || !el.closest('.pdfv-text')) {
        setSelDraft(null);
        return;
      }
      const quote = sel.toString().replace(/\s+/g, ' ').trim();
      if (quote.length < 3 || quote.length > 4000) {
        setSelDraft(null);
        return;
      }
      const pageEl = el.closest<HTMLElement>('.pdfv-page');
      const selPage = Number(pageEl?.dataset.page) || shown.current || 1;
      const rect = range.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) {
        setSelDraft(null);
        return;
      }
      const x = Math.min(window.innerWidth - 110, Math.max(110, Math.round(rect.left + rect.width / 2)));
      const y = rect.top > 56 ? Math.round(rect.top - 40) : Math.min(window.innerHeight - 48, Math.round(rect.bottom + 8));
      setSelDraft({
        quote,
        page: selPage,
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
      });
    };

    const scheduleCheck = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(inspectSelection, 25);
    };
    const clearDraft = () => setSelDraft(null);

    const sc = scroller.current;
    document.addEventListener('mouseup', scheduleCheck);
    document.addEventListener('touchend', scheduleCheck, { passive: true });
    document.addEventListener('keyup', scheduleCheck);
    sc?.addEventListener('scroll', clearDraft, { passive: true });
    window.addEventListener('scroll', clearDraft, { passive: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mouseup', scheduleCheck);
      document.removeEventListener('touchend', scheduleCheck);
      document.removeEventListener('keyup', scheduleCheck);
      sc?.removeEventListener('scroll', clearDraft);
      window.removeEventListener('scroll', clearDraft);
    };
  }, [total]);

  // Leaving quickly (navigation, closing the tab, switching away) must not lose the last page.
  useEffect(() => {
    const onHide = () => flush(true);
    const onVisibility = () => document.visibilityState === 'hidden' && flush(true);
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      flush(true);
    };
  }, [flush]);

  const goToMatch = useCallback(
    (idx: number) => {
      const m = matchesRef.current[idx];
      if (!m) return;
      currentRef.current = idx;
      setCurrent(idx);
      scrollToPage(m.page);
      requestAnimationFrame(() => {
        for (const n of rendered.current.keys()) highlight(n);
        setTimeout(() => scroller.current?.querySelector('.pdfv-hit-current')?.scrollIntoView({ block: 'center' }), 300);
      });
    },
    [scrollToPage, highlight],
  );

  // Scans every page in the background, starting at the current page and wrapping around; the first match
  // is shown as soon as it is found, and the list (kept in page order) fills in as the scan goes on.
  useEffect(() => {
    const q = query.trim().toLowerCase();
    matchesRef.current = [];
    currentRef.current = -1;
    setMatches([]);
    setCurrent(-1);
    for (const n of rendered.current.keys()) highlight(n);
    if (!doc || q.length < 2) return;
    let stop = false;
    const startPage = page;
    setScanning(true);
    (async () => {
      const found: Match[] = [];
      const order = Array.from({ length: doc.numPages }, (_, i) => ((startPage - 1 + i) % doc.numPages) + 1);
      const publish = () => {
        const cur = matchesRef.current[currentRef.current];
        matchesRef.current = [...found].sort((a, b) => a.page - b.page || a.item - b.item || a.start - b.start);
        currentRef.current = cur ? matchesRef.current.indexOf(cur) : currentRef.current;
        setMatches(matchesRef.current);
        setCurrent(currentRef.current);
      };
      let jumped = false;
      for (let k = 0; k < order.length && !stop; k++) {
        const n = order[k]!;
        const items = await pageText(n);
        const before = found.length;
        items.forEach((s, item) => {
          const low = s.toLowerCase();
          for (let at = low.indexOf(q); at !== -1; at = low.indexOf(q, at + q.length)) found.push({ page: n, item, start: at, end: at + q.length });
        });
        if (!jumped && found.length > before) {
          jumped = true;
          const first = found[before]!;
          publish();
          goToMatch(matchesRef.current.indexOf(first));
        }
        if (k % 25 === 24 || k === order.length - 1) {
          publish();
          await new Promise((r) => setTimeout(r));
        }
      }
      if (!stop) {
        publish();
        for (const n of rendered.current.keys()) highlight(n);
        setScanning(false);
      }
    })();
    return () => {
      stop = true;
      setScanning(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, doc]);

  const step = (d: number) => {
    const n = matchesRef.current.length;
    if (n) goToMatch((currentRef.current + d + n) % n);
  };

  // ---------- outline ----------
  const openDest = useCallback(
    async (dest: unknown) => {
      if (!doc) return;
      const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : (dest as unknown[] | null);
      const ref = explicit?.[0];
      if (ref == null) return;
      const index = typeof ref === 'number' ? ref : await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      scrollToPage(index + 1);
    },
    [doc, scrollToPage],
  );

  // ---------- zoom & keys ----------
  const zoom = (dir: 1 | -1) => {
    setFit(false);
    setScale((s) => (dir > 0 ? (ZOOMS.find((z) => z > s + 0.001) ?? s) : ([...ZOOMS].reverse().find((z) => z < s - 0.001) ?? s)));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (overlayOpen()) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        findInput.current?.focus();
        findInput.current?.select();
        return;
      }
      if (isTyping(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === '/') {
        e.preventDefault();
        findInput.current?.focus();
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        scrollToPage(Math.min(total, (userMoved.current ? pageAtScroll() : anchor.current) + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        scrollToPage(Math.max(1, (userMoved.current ? pageAtScroll() : anchor.current) - 1));
      } else if (e.key === '+' || e.key === '=') zoom(1);
      else if (e.key === '-') zoom(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [total, scrollToPage, pageAtScroll]);

  const pages = useMemo(() => Array.from({ length: total }, (_, i) => i + 1), [total]);

  const onSideResizeStart = useCallback((ev: PointerEvent) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const root = document.documentElement;
    const isSolo = Boolean(document.getElementById('appReader')?.classList.contains('reader-solo'));
    const startLeft = sideRef.current?.getBoundingClientRect().left ?? 0;
    let lastPx = Math.round(sideRef.current?.getBoundingClientRect().width || (isSolo ? 268 : 208));
    let snappedMin = false;
    root.dataset.navResizing = '1';

    const onMove = (e: PointerEvent) => {
      const w = e.clientX - startLeft;
      if (isSolo && w < 120) {
        if (!snappedMin) {
          snappedMin = true;
          root.classList.add('nav-collapsed');
          root.dataset.navMode = 'min';
        }
        return;
      }
      if (snappedMin) {
        snappedMin = false;
        root.classList.remove('nav-collapsed');
      }
      if (isSolo) {
        const maxW = Math.min(560, Math.floor(window.innerWidth * 0.44));
        const clamped = Math.max(180, Math.min(maxW, Math.round(w)));
        lastPx = clamped;
        root.dataset.navMode = 'custom';
        root.style.setProperty('--nav-w', `${clamped}px`);
        if (clamped >= 360) root.dataset.navWrap = '1';
        else delete root.dataset.navWrap;
      } else {
        const maxW = Math.min(520, Math.floor(window.innerWidth * 0.42));
        const clamped = Math.max(160, Math.min(maxW, Math.round(w)));
        lastPx = clamped;
        pdfRootRef.current?.style.setProperty('--pdf-side-w', `${clamped}px`);
      }
    };

    const onUp = () => {
      delete root.dataset.navResizing;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (isSolo) {
        if (snappedMin) window.__setNavSidebar?.('min');
        else window.__setNavSidebar?.('custom', lastPx);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);

  const onSideResizeDblClick = useCallback((ev: MouseEvent) => {
    ev.preventDefault();
    const isSolo = Boolean(document.getElementById('appReader')?.classList.contains('reader-solo'));
    if (isSolo) {
      const cur = document.documentElement.dataset.navMode || 'normal';
      window.__setNavSidebar?.(cur === 'normal' ? 'max' : 'normal');
    } else {
      const curW = sideRef.current?.getBoundingClientRect().width || 208;
      pdfRootRef.current?.style.setProperty('--pdf-side-w', curW < 300 ? '360px' : '208px');
    }
  }, []);

  const renderOutline = (nodes: OutlineNode[]) => (
    <ul class="pdfv-outline-list">
      {nodes.map((o) => (
        <li class="pdfv-outline-item">
          <button type="button" class="pdfv-outline-link" title={o.title} onClick={() => void openDest(o.dest)}>
            {o.title}
          </button>
          {o.items?.length > 0 && renderOutline(o.items)}
        </li>
      ))}
    </ul>
  );

  if (error) return <p class="pdfv-error">{L(lang, `Could not open this PDF: ${error}`, `Không mở được tệp PDF này: ${error}`)}</p>;

  return (
    <div ref={pdfRootRef} class={`pdfv${dark ? ' pdfv-dark' : ''}`} data-page={page} data-total={total}>
      <div class="pdfv-toolbar" role="toolbar" aria-label={L(lang, `${title}: PDF controls`, `${title}: Thanh công cụ PDF`)}>
        <form
          class="pdfv-pagenav"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(pageInputEl.current?.value ?? pageInput);
            if (Number.isInteger(n) && n >= 1 && n <= total) scrollToPage(n);
            else setPageInput(String(page));
          }}
        >
          <input
            ref={pageInputEl}
            class="pdfv-page-input"
            aria-label={L(lang, 'Page', 'Số trang')}
            inputMode="numeric"
            value={pageInput}
            onInput={(e) => setPageInput(e.currentTarget.value)}
          />
          <span class="pdfv-page-total">/ {total || '…'}</span>
        </form>
        <button
          type="button"
          class="pdfv-zoom-out"
          aria-label={L(lang, 'Zoom out', 'Thu nhỏ')}
          title={L(lang, 'Zoom out (−)', 'Thu nhỏ (−)')}
          onClick={() => zoom(-1)}
        >
          −
        </button>
        <span class="pdfv-zoom-level">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          class="pdfv-zoom-in"
          aria-label={L(lang, 'Zoom in', 'Phóng to')}
          title={L(lang, 'Zoom in (+)', 'Phóng to (+)')}
          onClick={() => zoom(1)}
        >
          +
        </button>
        <button type="button" class="pdfv-fit" aria-pressed={fit} onClick={() => setFit(true)}>
          {L(lang, 'Fit width', 'Vừa khung')}
        </button>
        <form
          class="pdfv-find"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            const q = findInput.current?.value ?? '';
            if (q.trim().toLowerCase() === query.trim().toLowerCase()) step(1);
            else setQuery(q);
          }}
        >
          <input
            ref={findInput}
            class="pdfv-find-input"
            type="search"
            aria-label={L(lang, 'Find in document', 'Tìm trong tài liệu')}
            placeholder={L(lang, 'Find', 'Tìm')}
          />
          <span class="pdfv-find-count" aria-live="polite">
            {query.trim().length >= 2 ? `${matches.length ? current + 1 : 0} / ${matches.length}${scanning ? '+' : ''}` : ''}
          </span>
          <button
            type="button"
            class="pdfv-find-prev"
            aria-label={L(lang, 'Previous match', 'Kết quả trước')}
            title={L(lang, 'Previous match', 'Kết quả trước')}
            onClick={() => step(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            class="pdfv-find-next"
            aria-label={L(lang, 'Next match', 'Kết quả tiếp')}
            title={L(lang, 'Next match', 'Kết quả tiếp')}
            onClick={() => step(1)}
          >
            ↓
          </button>
        </form>
        <button type="button" class="pdfv-dark-toggle" aria-pressed={dark} onClick={() => setDark((d) => !d)}>
          {L(lang, 'Dark pages', 'Nền tối')}
        </button>
      </div>
      <div class="pdfv-body">
        <nav ref={sideRef} class="pdfv-side" aria-label={outline ? L(lang, 'Outline', 'Mục lục') : L(lang, 'Pages', 'Danh sách trang')}>
          <div class="pdfv-side-head">
            <span class="label">{outline ? L(lang, 'Outline', 'Mục lục') : L(lang, 'Pages', 'Danh sách trang')}</span>
            <div class="nav-mode-seg mono" role="group" aria-label={L(lang, 'Sidebar width', 'Độ rộng mục lục')}>
              <button type="button" class="nav-mode-btn" data-nav-mode-btn="min" title={L(lang, 'Minimize sidebar (t)', 'Thu gọn mục lục (t)')}>
                {L(lang, 'Min', 'Thu')}
              </button>
              <button type="button" class="nav-mode-btn" data-nav-mode-btn="normal" title={L(lang, 'Normal sidebar width', 'Độ rộng mặc định')}>
                {L(lang, 'Norm', 'Vừa')}
              </button>
              <button type="button" class="nav-mode-btn" data-nav-mode-btn="max" title={L(lang, 'Maximize sidebar & show full titles', 'Mở rộng & hiện trọn tiêu đề')}>
                {L(lang, 'Max', 'Rộng')}
              </button>
            </div>
          </div>
          {outline ? (
            renderOutline(outline)
          ) : (
            <ol class="pdfv-pagelist">
              {pages.map((n) => (
                <li>
                  <button type="button" class="pdfv-pagelist-link" aria-current={n === page ? 'page' : undefined} onClick={() => scrollToPage(n)}>
                    {L(lang, `Page ${n}`, `Trang ${n}`)}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </nav>
        <div
          class="pdfv-side-resizer"
          role="separator"
          aria-orientation="vertical"
          title={L(lang, 'Drag to resize outline · Double-click to toggle wide', 'Kéo để chỉnh độ rộng · Nhấp đúp để mở rộng')}
          onPointerDown={onSideResizeStart}
          onDblClick={onSideResizeDblClick}
        />
        <div class="pdfv-scroller" ref={scroller} tabIndex={0}>
          {pages.map((n) => {
            const s = sizeOf(n);
            return (
              <div
                class="pdfv-page"
                data-page={n}
                ref={(el) => {
                  if (el) pageEls.current[n - 1] = el;
                }}
                style={{ width: `${s.w}px`, height: `${s.h}px` }}
              />
            );
          })}
        </div>
      </div>
      {selDraft && (
        <div
          class="hl-popover"
          role="toolbar"
          aria-label={L(lang, 'PDF selection actions', 'Thao tác đoạn chọn PDF')}
          style={`left:${selDraft.x}px;top:${selDraft.y}px;transform:translateX(-50%)`}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            onClick={() => {
              const draft = selDraft;
              setSelDraft(null);
              window.getSelection()?.removeAllRanges();
              window.dispatchEvent(
                new CustomEvent('learn:translate', {
                  detail: {
                    text: draft.quote,
                    rect: draft.rect,
                  },
                }),
              );
            }}
          >
            {L(lang, 'Translate', 'Dịch')}
          </button>
          <button
            type="button"
            style="color:var(--accent);font-weight:500"
            onClick={() => {
              const draft = selDraft;
              setSelDraft(null);
              window.getSelection()?.removeAllRanges();
              window.dispatchEvent(
                new CustomEvent('ai:ask', {
                  detail: {
                    quote: draft.quote,
                    docKey,
                    docTitle: title,
                    page: draft.page,
                  },
                }),
              );
            }}
          >
            {L(lang, 'Ask AI', 'Hỏi AI')}
          </button>
          <button
            type="button"
            onClick={() => {
              const quote = selDraft.quote;
              setSelDraft(null);
              window.getSelection()?.removeAllRanges();
              void navigator.clipboard?.writeText(quote).then(
                () => toast(L(lang, 'Copied', 'Đã sao chép')),
                () => toast(L(lang, 'Copy failed', 'Không sao chép được'), 'error'),
              );
            }}
          >
            {L(lang, 'Copy', 'Chép')}
          </button>
        </div>
      )}
    </div>
  );
}
