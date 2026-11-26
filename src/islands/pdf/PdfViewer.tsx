import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { overlayOpen } from '../client/keys';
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
    const raf = requestAnimationFrame(() => {
      const keepMoved = userMoved.current;
      scrollToPage(anchor.current);
      userMoved.current = keepMoved;
      restored.current = true;
      update();
    });
    return () => cancelAnimationFrame(raf);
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

  useEffect(() => {
    if (!total) return;
    setPageInput(String(page));
    window.dispatchEvent(new CustomEvent<PdfPageEvent>('pdf:page', { detail: { page, total } }));
    if (!unsaved.current) return;
    const t = setTimeout(() => flush(false), SAVE_DELAY);
    return () => clearTimeout(t);
  }, [page, total, flush]);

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

  // ---------- find ----------
  const pageText = useCallback(
    async (n: number) => {
      let t = texts.current.get(n);
      if (!t && doc) {
        const content = await (await doc.getPage(n)).getTextContent();
        t = content.items.flatMap((it) => ('str' in it ? [it.str] : []));
        texts.current.set(n, t);
      }
      return t ?? [];
    },
    [doc],
  );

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

  const renderOutline = (nodes: OutlineNode[]) => (
    <ul class="pdfv-outline-list">
      {nodes.map((o) => (
        <li class="pdfv-outline-item">
          <button type="button" class="pdfv-outline-link" onClick={() => void openDest(o.dest)}>
            {o.title}
          </button>
          {o.items?.length > 0 && renderOutline(o.items)}
        </li>
      ))}
    </ul>
  );

  if (error) return <p class="pdfv-error">Could not open this PDF: {error}</p>;

  return (
    <div class={`pdfv${dark ? ' pdfv-dark' : ''}`} data-page={page} data-total={total}>
      <div class="pdfv-toolbar" role="toolbar" aria-label={`${title}: PDF controls`}>
        <form
          class="pdfv-pagenav"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(pageInputEl.current?.value ?? pageInput);
            if (Number.isInteger(n) && n >= 1 && n <= total) scrollToPage(n);
            else setPageInput(String(page));
          }}
        >
          <input ref={pageInputEl} class="pdfv-page-input" aria-label="Page" inputMode="numeric" value={pageInput} onInput={(e) => setPageInput(e.currentTarget.value)} />
          <span class="pdfv-page-total">/ {total || '…'}</span>
        </form>
        <button type="button" class="pdfv-zoom-out" aria-label="Zoom out" onClick={() => zoom(-1)}>
          −
        </button>
        <span class="pdfv-zoom-level">{Math.round(scale * 100)}%</span>
        <button type="button" class="pdfv-zoom-in" aria-label="Zoom in" onClick={() => zoom(1)}>
          +
        </button>
        <button type="button" class="pdfv-fit" aria-pressed={fit} onClick={() => setFit(true)}>
          Fit width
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
          <input ref={findInput} class="pdfv-find-input" type="search" aria-label="Find in document" placeholder="Find" />
          <span class="pdfv-find-count" aria-live="polite">
            {query.trim().length >= 2 ? `${matches.length ? current + 1 : 0} / ${matches.length}${scanning ? '+' : ''}` : ''}
          </span>
          <button type="button" class="pdfv-find-prev" aria-label="Previous match" onClick={() => step(-1)}>
            ↑
          </button>
          <button type="button" class="pdfv-find-next" aria-label="Next match" onClick={() => step(1)}>
            ↓
          </button>
        </form>
        <button type="button" class="pdfv-dark-toggle" aria-pressed={dark} onClick={() => setDark((d) => !d)}>
          Dark pages
        </button>
      </div>
      <div class="pdfv-body">
        <nav class="pdfv-side" aria-label={outline ? 'Outline' : 'Pages'}>
          {outline ? (
            renderOutline(outline)
          ) : (
            <ol class="pdfv-pagelist">
              {pages.map((n) => (
                <li>
                  <button type="button" class="pdfv-pagelist-link" aria-current={n === page ? 'page' : undefined} onClick={() => scrollToPage(n)}>
                    Page {n}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </nav>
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
    </div>
  );
}
