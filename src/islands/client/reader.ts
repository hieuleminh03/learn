// Reader behaviour: done/bookmark/queue/offline/focus/card/notes keys, prev/next, position autosave,
// scrollspy, TOC filter, reading preferences (incl. warm paper), and reading-activity heartbeat.
import { getLang, L } from './i18n';
import { overlayOpen, plainKey } from './keys';
import { toast } from './toast';

const reader = document.getElementById('appReader') as HTMLElement | null;
if (reader) init(reader);

function init(el: HTMLElement) {
  const root = document.documentElement;
  const cfg = el.dataset;
  const sourceId = cfg.sourceId!;
  const docKey = cfg.docKey!;
  const sourceTitle = cfg.sourceTitle ?? sourceId;
  const docTitle = cfg.title ?? docKey;
  const json = { 'Content-Type': 'application/json' };
  let status = cfg.status ?? 'none';
  const isPdf = cfg.pdf !== undefined;
  let pdfPage: number | null = null;
  addEventListener('pdf:page', (e) => (pdfPage = (e as CustomEvent<{ page: number }>).detail.page));

  const tr = (en: string, vi: string) => L(getLang(), en, vi);

  function setDynamicAria(btn: HTMLElement, en: string, vi: string) {
    const active = tr(en, vi);
    btn.setAttribute('aria-label', active);
    btn.title = active;
    btn.dataset.ariaEn = en;
    btn.dataset.ariaVi = vi;
  }

  function setDynamicText(node: HTMLElement, en: string, vi: string) {
    node.textContent = tr(en, vi);
    node.dataset.en = en;
    node.dataset.vi = vi;
  }

  const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
    window.learnSync ? window.learnSync.apiFetch(input, init) : fetch(input, init);

  const post = (url: string, body: unknown, keepalive = false) =>
    apiFetch(url, { method: 'POST', headers: json, body: JSON.stringify(body), keepalive }).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<unknown>;
    });

  const haptic = (kind = 'tick') => {
    try {
      window.learnAndroid?.haptic?.(kind);
    } catch {}
  };

  // ---------- headings ----------

  const body = document.getElementById('appDocBody');
  let headings = body ? [...body.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id]')] : [];
  const offset = () => parseFloat(getComputedStyle(root).getPropertyValue('--topbar-h')) + 24;

  function currentHeading(): HTMLElement | null {
    let cur: HTMLElement | null = null;
    const top = offset();
    for (const h of headings) {
      if (h.getBoundingClientRect().top <= top) cur = h;
      else break;
    }
    return cur;
  }

  // ---------- Full-page technical Vietnamese translation toggle ----------

  const DOC_VI_PREF_KEY = 'learn:docViMap';
  const trDocBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="translate-doc"]')];
  const titleEl = document.querySelector<HTMLElement>('h1.doc-title');
  const barTitleEl = document.querySelector<HTMLElement>('.reader-bar .bar-title');
  const crumbCurEl = document.querySelector<HTMLElement>('.reader-bar .crumbs [aria-current="page"]');
  const onPageUl = document.querySelector<HTMLElement>('#appOnPage ul');
  const mobOnPageUl = document.querySelector<HTMLElement>('.toc-dropdown nav.onpage ul');

  const origTitle = titleEl?.textContent ?? docTitle;
  const origHtml = body?.innerHTML ?? '';
  const origOnPageHtml = onPageUl?.innerHTML ?? '';
  const origMobOnPageHtml = mobOnPageUl?.innerHTML ?? '';

  interface CachedDocVi {
    titleVi: string;
    htmlVi: string;
    headingsVi: { depth: number; text: string; id: string }[];
  }
  let cachedDocVi: CachedDocVi | null = null;
  let showingVi = false;
  let translatingDoc = false;

  function readDocViMap(): Record<string, 1> {
    try {
      const raw = localStorage.getItem(DOC_VI_PREF_KEY);
      return raw ? (JSON.parse(raw) as Record<string, 1>) : {};
    } catch {
      return {};
    }
  }

  function writeDocViPref(active: boolean) {
    try {
      const map = readDocViMap();
      if (active) map[docKey] = 1;
      else delete map[docKey];
      localStorage.setItem(DOC_VI_PREF_KEY, JSON.stringify(map));
    } catch {}
  }

  function paintTranslateDocBtn() {
    for (const btn of trDocBtns) {
      btn.setAttribute('aria-pressed', String(showingVi));
      if (translatingDoc) {
        btn.dataset.loading = '1';
        btn.setAttribute('aria-busy', 'true');
        setDynamicAria(btn, 'Translating page…', 'Đang dịch toàn trang…');
      } else {
        delete btn.dataset.loading;
        btn.removeAttribute('aria-busy');
        if (showingVi) {
          setDynamicAria(btn, 'Viewing Vietnamese (click for original)', 'Đang xem bản tiếng Việt (bấm để về bản gốc)');
        } else {
          setDynamicAria(btn, 'Translate page to Vietnamese', 'Dịch toàn trang sang tiếng Việt');
        }
      }
    }
  }
  paintTranslateDocBtn();

  const escAttr = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

  function applyDocLanguageDom(
    nextTitle: string,
    nextHtml: string,
    nextHeadings: { depth: number; text: string; id: string }[] | null,
  ) {
    if (!body) return;
    if (titleEl) titleEl.textContent = nextTitle;
    if (barTitleEl) barTitleEl.textContent = nextTitle;
    if (crumbCurEl) crumbCurEl.textContent = nextTitle;
    body.innerHTML = nextHtml;

    if (nextHeadings && nextHeadings.length > 0) {
      if (onPageUl) {
        onPageUl.innerHTML = nextHeadings
          .map((h) => `<li class="d${h.depth}"><a href="#${escAttr(h.id)}" data-id="${escAttr(h.id)}">${escAttr(h.text)}</a></li>`)
          .join('');
      }
      if (mobOnPageUl) {
        mobOnPageUl.innerHTML = nextHeadings
          .map((h) => `<li class="d${h.depth}"><a href="#${escAttr(h.id)}">${escAttr(h.text)}</a></li>`)
          .join('');
      }
    } else {
      if (onPageUl) onPageUl.innerHTML = origOnPageHtml;
      if (mobOnPageUl) mobOnPageUl.innerHTML = origMobOnPageHtml;
    }

    headings = [...body.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id]')];
    rebuildSpyLinks();
    spy();
    paintBar();
    window.dispatchEvent(new CustomEvent('learn:doc-dom-replaced', { detail: { docKey, showingVi } }));
  }

  async function toggleDocTranslation() {
    if (!body || isPdf || translatingDoc || root.dataset.guest === '1') return;
    haptic('tick');

    if (showingVi) {
      showingVi = false;
      writeDocViPref(false);
      applyDocLanguageDom(origTitle, origHtml, null);
      paintTranslateDocBtn();
      return;
    }

    if (cachedDocVi) {
      showingVi = true;
      writeDocViPref(true);
      applyDocLanguageDom(cachedDocVi.titleVi, cachedDocVi.htmlVi, cachedDocVi.headingsVi);
      paintTranslateDocBtn();
      return;
    }

    translatingDoc = true;
    paintTranslateDocBtn();
    try {
      const r = await fetch('/api/translate-doc', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ docKey }),
      });
      const data = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        titleVi?: string;
        htmlVi?: string;
        headingsVi?: { depth: number; text: string; id: string }[];
        error?: string;
      };
      if (!r.ok || !data.ok || !data.htmlVi) {
        throw new Error(data.error || `HTTP ${r.status}`);
      }
      cachedDocVi = {
        titleVi: data.titleVi || origTitle,
        htmlVi: data.htmlVi,
        headingsVi: data.headingsVi ?? [],
      };
      showingVi = true;
      writeDocViPref(true);
      applyDocLanguageDom(cachedDocVi.titleVi, cachedDocVi.htmlVi, cachedDocVi.headingsVi);
      haptic('confirm');
    } catch (err) {
      toast((err as Error)?.message || tr('Could not translate page', 'Không dịch được trang này'), 'error');
    } finally {
      translatingDoc = false;
      paintTranslateDocBtn();
    }
  }

  // ---------- mark done ----------

  const doneBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="done"]')];
  const navItem = document.querySelector<HTMLElement>('.reader-nav [aria-current="page"]');

  function paintDone() {
    const done = status === 'done';
    for (const btn of doneBtns) {
      btn.dataset.state = done ? 'done' : 'open';
      btn.setAttribute('aria-pressed', String(done));
      if (done) setDynamicAria(btn, 'Done (m to undo)', 'Đã xong (nhấn m để hoàn tác)');
      else setDynamicAria(btn, 'Mark done (m)', 'Đánh dấu xong (m)');
    }
    const tick = navItem?.querySelector('.tick') ?? navItem?.closest('li')?.querySelector(':scope > a .tick');
    if (tick) tick.className = `tick tick-${done ? 'done' : 'reading'}`;
    const only = document.querySelector<HTMLButtonElement>('[data-act="done-only"]');
    if (only) {
      if (done) setDynamicText(only, 'Done', 'Đã xong');
      else setDynamicText(only, 'Mark done', 'Đánh dấu xong');
    }
  }
  paintDone();

  function bumpCounts(delta: number) {
    if (!delta || !navItem) return;
    const counts: HTMLElement[] = [];
    const head = document.querySelector<HTMLElement>('.reader-nav-head .nav-prog');
    if (head) counts.push(head);
    for (let d = navItem.closest('details'); d; d = d.parentElement?.closest('details') ?? null) {
      const c = d.querySelector<HTMLElement>(':scope > summary .count');
      if (c) counts.push(c);
    }
    for (const box of counts) {
      const b = box.querySelector('b');
      const total = Number((box.querySelector('.count') ?? box).textContent?.split('/')[1] ?? 0);
      if (!b) continue;
      const n = Math.max(0, Math.min(total || Infinity, Number(b.textContent) + delta));
      b.textContent = String(n).padStart(2, '0');
      const bar = box.querySelector<HTMLElement>('.bar');
      if (bar && total) {
        bar.setAttribute('aria-valuenow', String(n));
        (bar.firstElementChild as HTMLElement).style.width = `${Math.round((n / total) * 1000) / 10}%`;
      }
    }
  }

  async function setDone(done: boolean, quiet = false) {
    const prev = status;
    status = done ? 'done' : 'reading';
    const delta = (status === 'done' ? 1 : 0) - (prev === 'done' ? 1 : 0);
    paintDone();
    bumpCounts(delta);
    haptic(done ? 'confirm' : 'tick');
    try {
      await post('/api/progress', { docKey, status });
      if (!quiet) toast(done ? tr('Marked done', 'Đã đánh dấu xong') : tr('Marked not done', 'Đã bỏ đánh dấu xong'));
    } catch {
      status = prev;
      paintDone();
      bumpCounts(-delta);
      toast(tr('Could not save', 'Không lưu được'), 'error');
      throw new Error('save failed');
    }
  }

  // ---------- bookmark (toggle) ----------

  const bmBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="bookmark"]')];
  let bookmarkId = bmBtns[0]?.dataset.bookmarkId ? Number(bmBtns[0].dataset.bookmarkId) : null;

  function paintBookmark() {
    const active = bookmarkId !== null;
    for (const btn of bmBtns) {
      btn.dataset.bookmarkId = bookmarkId ? String(bookmarkId) : '';
      btn.setAttribute('aria-pressed', String(active));
      if (active) setDynamicAria(btn, 'Remove bookmark (b)', 'Bỏ đánh dấu trang (b)');
      else setDynamicAria(btn, 'Bookmark (b)', 'Đánh dấu trang (b)');
    }
  }
  paintBookmark();

  async function bookmark() {
    haptic('tick');
    if (bookmarkId) {
      try {
        const r = await apiFetch(`/api/bookmarks?id=${bookmarkId}`, { method: 'DELETE' });
        if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
        bookmarkId = null;
        paintBookmark();
        toast(tr('Bookmark removed', 'Đã bỏ đánh dấu trang'));
      } catch {
        toast(tr('Could not remove bookmark', 'Không bỏ được đánh dấu trang'), 'error');
      }
      return;
    }
    const h = isPdf ? null : currentHeading();
    const label = h ? (h.textContent ?? '').replace(/^#\s*/, '').trim() : pdfPage ? `${docTitle} · ${tr('p.', 'tr.')} ${pdfPage}` : docTitle;
    try {
      const saved = (await post('/api/bookmarks', { docKey, heading: h?.id ?? null, page: isPdf ? pdfPage : null, label })) as { id?: number };
      if (typeof saved?.id === 'number') bookmarkId = saved.id;
      paintBookmark();
      toast(
        h
          ? tr(`Bookmarked: ${label}`, `Đã đánh dấu: ${label}`)
          : pdfPage
            ? tr(`Bookmarked page ${pdfPage}`, `Đã đánh dấu trang ${pdfPage}`)
            : tr('Bookmarked', 'Đã đánh dấu trang'),
      );
    } catch {
      toast(tr('Could not save bookmark', 'Không lưu được đánh dấu trang'), 'error');
    }
  }

  // ---------- Pin to Queue (`q`) ----------

  const queueBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="queue"]')];
  let queued = cfg.queued === '1';

  function paintQueue() {
    for (const btn of queueBtns) {
      btn.dataset.queued = queued ? 'true' : 'false';
      btn.setAttribute('aria-pressed', String(queued));
      if (queued) setDynamicAria(btn, 'Remove from Up Next queue (q)', 'Bỏ khỏi hàng đợi (q)');
      else setDynamicAria(btn, 'Pin to Up Next queue (q)', 'Ghim vào hàng đợi (q)');
    }
  }
  paintQueue();

  async function toggleQueue() {
    const prev = queued;
    queued = !prev;
    paintQueue();
    haptic('tick');
    try {
      if (queued) {
        await post('/api/queue', { docKey });
        toast(tr('Pinned to Up Next', 'Đã ghim vào hàng đợi'));
      } else {
        const r = await apiFetch(`/api/queue?docKey=${encodeURIComponent(docKey)}`, { method: 'DELETE' });
        if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
        toast(tr('Removed from queue', 'Đã bỏ khỏi hàng đợi'));
      }
    } catch {
      queued = prev;
      paintQueue();
      toast(tr('Could not update queue', 'Không cập nhật được hàng đợi'), 'error');
    }
  }

  // ---------- Save Offline (SW + learnSync) ----------

  const offlineBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="offline"]')];
  let offlineSaved = false;

  function paintOffline() {
    for (const btn of offlineBtns) {
      btn.dataset.offline = offlineSaved ? 'saved' : 'none';
      btn.setAttribute('aria-pressed', String(offlineSaved));
      if (offlineSaved) setDynamicAria(btn, 'Saved offline (click to remove)', 'Đã lưu offline (bấm để gỡ)');
      else setDynamicAria(btn, 'Save chapter offline', 'Lưu chương đọc offline');
    }
  }
  paintOffline();

  async function syncOfflineState() {
    try {
      offlineSaved = (await window.learnSync?.isOffline?.(docKey)) ?? false;
      paintOffline();
    } catch {}
  }
  void syncOfflineState();
  window.addEventListener('learn:offline-change', () => void syncOfflineState());

  async function toggleOffline() {
    const api = window.learnSync;
    if (!api?.saveOffline) {
      toast(tr('Offline cache unavailable in this browser', 'Trình duyệt không hỗ trợ lưu offline'), 'error');
      return;
    }
    haptic('tick');
    try {
      if (offlineSaved) {
        await api.removeOffline?.(docKey);
        offlineSaved = false;
        paintOffline();
        toast(tr('Removed offline copy', 'Đã gỡ bản lưu offline'));
      } else {
        toast(tr('Caching offline…', 'Đang lưu offline…'));
        await api.saveOffline({ docKey, title: `${sourceTitle} · ${docTitle}` });
        offlineSaved = true;
        paintOffline();
        haptic('confirm');
        toast(tr('Saved for offline reading', 'Đã lưu để đọc offline'));
      }
    } catch {
      toast(tr('Could not save offline', 'Không lưu được bản offline'), 'error');
    }
  }

  // ---------- Focus Mode (`f`) ----------

  const focusBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="focus"]')];
  function paintFocus() {
    const on = root.classList.contains('focus-mode');
    for (const btn of focusBtns) {
      btn.setAttribute('aria-pressed', String(on));
      if (on) setDynamicAria(btn, 'Exit focus mode (f)', 'Thoát chế độ tập trung (f)');
      else setDynamicAria(btn, 'Focus mode (f)', 'Chế độ tập trung (f)');
    }
  }
  function toggleFocus(force?: boolean) {
    const on = force ?? !root.classList.contains('focus-mode');
    root.classList.toggle('focus-mode', on);
    try {
      sessionStorage.setItem('focusMode', on ? '1' : '0');
    } catch {}
    paintFocus();
    haptic('tick');
  }
  paintFocus();
  window.addEventListener('reader:toggle-focus', () => toggleFocus());

  // ---------- Quick Flashcard (`c`) & Notes (`n`) static tooltips ----------

  const cardBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="card"]')];
  const notesBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="notes"]')];
  const prefsBtn = document.querySelector<HTMLButtonElement>('[data-prefs-toggle]');
  const prefsPop = document.getElementById('appReaderPrefs') as HTMLElement | null;

  function paintStaticReaderBtns() {
    for (const btn of cardBtns) setDynamicAria(btn, 'New flashcard (c)', 'Tạo thẻ flashcard (c)');
    for (const btn of notesBtns) setDynamicAria(btn, 'Notes (n)', 'Ghi chú (n)');
    if (prefsBtn) setDynamicAria(prefsBtn, 'Reading settings', 'Tùy chỉnh hiển thị');
  }
  paintStaticReaderBtns();

  function openCardComposer() {
    haptic('tick');
    window.dispatchEvent(
      new CustomEvent('card:compose', {
        detail: {
          docKey,
          docLabel: `${sourceTitle} · ${docTitle}`,
          front: '',
          back: '',
        },
      }),
    );
  }

  addEventListener('notes:saved', (e) => {
    const detail = (e as CustomEvent<{ docKey: string; hasNote: boolean }>).detail;
    if (detail?.docKey !== docKey) return;
    for (const btn of notesBtns) {
      if (detail.hasNote) btn.dataset.hasNote = 'true';
      else delete btn.dataset.hasNote;
    }
  });

  // ---------- reading preferences ----------

  function syncPrefs() {
    prefsPop?.querySelectorAll<HTMLButtonElement>('[data-pref][data-val]').forEach((b) => {
      b.setAttribute('aria-pressed', String(root.dataset[b.dataset.pref!] === b.dataset.val));
    });
  }
  function togglePrefs(force?: boolean) {
    if (!prefsBtn || !prefsPop) return;
    const open = force ?? prefsPop.hidden;
    prefsPop.hidden = !open;
    prefsBtn.setAttribute('aria-expanded', String(open));
    if (open) syncPrefs();
  }
  syncPrefs();

  // ---------- TOC toggles & instant filter ----------

  const wide = () => matchMedia('(min-width: 960px)').matches;
  const scrim = document.getElementById('appReaderScrim');
  const navToggleBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-nav-toggle]')];
  const navModeBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-nav-mode-btn]')];
  const navResizer = document.querySelector<HTMLElement>('[data-nav-resizer]');

  function setNavSidebar(mode: 'min' | 'normal' | 'max' | 'custom' | 'toggle', customPx?: number) {
    if (window.__setNavSidebar) {
      return window.__setNavSidebar(mode, customPx);
    }
    const isMin = mode === 'min' || (mode === 'toggle' && !root.classList.contains('nav-collapsed'));
    root.classList.toggle('nav-collapsed', isMin);
    root.dataset.navMode = isMin ? 'min' : mode === 'toggle' ? 'normal' : mode;
    return { mode: (isMin ? 'min' : 'normal') as 'min' | 'normal' | 'max' | 'custom', width: customPx ?? 268 };
  }

  function paintNavSidebarChrome() {
    const curMode = root.dataset.navMode || (root.classList.contains('nav-collapsed') ? 'min' : 'normal');
    const isCollapsed = curMode === 'min' || root.classList.contains('nav-collapsed');
    for (const b of navToggleBtns) {
      b.setAttribute('aria-pressed', String(!isCollapsed));
      if (isCollapsed) {
        setDynamicAria(b, 'Show contents sidebar (t)', 'Hiện thanh mục lục (t)');
      } else {
        setDynamicAria(b, 'Contents (t)', 'Mục lục (t)');
      }
    }
    for (const b of navModeBtns) {
      const m = b.dataset.navModeBtn;
      const active = m === curMode;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    }
  }
  paintNavSidebarChrome();
  window.addEventListener('learn:nav-sidebar', paintNavSidebarChrome);

  function toggleNav() {
    if (wide()) {
      setNavSidebar('toggle');
      paintNavSidebarChrome();
    } else {
      const open = root.classList.toggle('nav-open');
      scrim?.classList.toggle('is-open', open);
    }
  }

  if (navResizer) {
    let dragging = false;
    let lastPx = 268;
    let snappedMin = false;

    const onMove = (ev: PointerEvent) => {
      if (!dragging) return;
      const x = ev.clientX;
      if (x < 120) {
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
      const maxW = Math.min(600, Math.floor(window.innerWidth * 0.46));
      const clamped = Math.max(180, Math.min(maxW, Math.round(x)));
      lastPx = clamped;
      root.dataset.navMode = 'custom';
      root.style.setProperty('--nav-w', `${clamped}px`);
      if (clamped >= 360) root.dataset.navWrap = '1';
      else delete root.dataset.navWrap;
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      delete root.dataset.navResizing;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (snappedMin) {
        setNavSidebar('min');
      } else {
        setNavSidebar('custom', lastPx);
      }
      paintNavSidebarChrome();
    };

    navResizer.addEventListener('pointerdown', (ev: PointerEvent) => {
      if (ev.button !== 0 || !wide()) return;
      ev.preventDefault();
      dragging = true;
      snappedMin = false;
      const navEl = document.querySelector<HTMLElement>('.reader-nav');
      lastPx = Math.round(navEl?.getBoundingClientRect().width || 268);
      root.dataset.navResizing = '1';
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    navResizer.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      const cur = root.dataset.navMode || 'normal';
      const next = cur === 'normal' ? 'max' : 'normal';
      setNavSidebar(next);
      haptic('tick');
    });
  }
  function closeNavDrawer() {
    root.classList.remove('nav-open');
    if (!overlayOpen()) scrim?.classList.remove('is-open');
  }
  scrim?.addEventListener('click', closeNavDrawer);
  matchMedia('(min-width: 960px)').addEventListener('change', (e) => {
    if (e.matches) closeNavDrawer();
  });

  const navFilter = document.querySelector<HTMLInputElement>('[data-toc-filter]');
  const navTree = document.getElementById('appNavTree') as HTMLElement | null;
  const navSearch = document.getElementById('appNavSearch') as HTMLUListElement | null;
  let rerenderTocFilter: (() => void) | null = null;

  if (navFilter && navTree && navSearch) {
    type NavEntry = { title: string; href: string; search: string; current: boolean };
    let cache: NavEntry[] | null = null;
    let loading: Promise<NavEntry[]> | null = null;
    const hasLazy = () => !!navTree.querySelector('details[data-lazy]');
    const docUrl = (p: string) => `/read/${encodeURIComponent(sourceId)}/${p.split('/').map(encodeURIComponent).join('/')}`;

    async function loadEntries(): Promise<NavEntry[]> {
      if (cache) return cache;
      if (!hasLazy()) {
        cache = [...navTree!.querySelectorAll<HTMLAnchorElement>('a[data-path]')].map((a) => {
          const title = (a.querySelector('.tree-title')?.textContent ?? a.textContent ?? '').trim();
          const path = a.dataset.path ?? '';
          return { title, href: a.getAttribute('href')!, search: `${title} ${path}`.toLowerCase(), current: a.getAttribute('aria-current') === 'page' };
        });
        return cache;
      }
      loading ??= fetch(`/api/docs?source=${encodeURIComponent(sourceId)}&limit=5000`)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json() as Promise<{ docs: { path: string; title: string }[] }>;
        })
        .then((res) => {
          cache = res.docs.map((d) => {
            const href = docUrl(d.path);
            return { title: d.title, href, search: `${d.title} ${d.path}`.toLowerCase(), current: location.pathname === href };
          });
          return cache;
        })
        .catch(() => {
          loading = null;
          return [];
        });
      return loading;
    }

    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const runFilter = async () => {
      const q = navFilter.value.trim().toLowerCase();
      if (!q) {
        navSearch.hidden = true;
        navSearch.innerHTML = '';
        navTree.hidden = false;
        return;
      }
      const entries = await loadEntries();
      if (navFilter.value.trim().toLowerCase() !== q) return;
      const terms = q.split(/\s+/).filter(Boolean);
      const hits = entries.filter((e) => terms.every((t) => e.search.includes(t)));
      const shown = hits.slice(0, 120);
      navTree.hidden = true;
      navSearch.hidden = false;
      navSearch.innerHTML =
        shown.length === 0
          ? `<li><span class="tree-item faint">${esc(tr('No matching pages', 'Không tìm thấy mục nào'))}</span></li>`
          : shown
              .map(
                (e) =>
                  `<li><a class="tree-item" href="${esc(e.href)}" title="${esc(e.title)}"${e.current ? ' aria-current="page"' : ''}><span class="tree-title">${esc(e.title)}</span></a></li>`,
              )
              .join('') +
            (hits.length > shown.length
              ? `<li><span class="tree-item faint">${esc(tr(`${hits.length - shown.length} more matches…`, `Còn ${hits.length - shown.length} kết quả khác…`))}</span></li>`
              : '');
    };

    navFilter.addEventListener('input', () => void runFilter());
    rerenderTocFilter = () => {
      if (!navFilter.dataset.placeholderVi) {
        navFilter.dataset.placeholderEn = 'Filter contents…';
        navFilter.dataset.placeholderVi = 'Lọc mục lục…';
      }
      navFilter.placeholder = tr(navFilter.dataset.placeholderEn || 'Filter contents…', navFilter.dataset.placeholderVi || 'Lọc mục lục…');
      if (navFilter.value.trim()) void runFilter();
    };
    rerenderTocFilter();
  }

  function paintAllReaderChrome() {
    paintDone();
    paintBookmark();
    paintQueue();
    paintOffline();
    paintFocus();
    paintTranslateDocBtn();
    paintNavSidebarChrome();
    paintStaticReaderBtns();
    rerenderTocFilter?.();
  }
  window.addEventListener('learn:lang', paintAllReaderChrome);
  window.addEventListener('pageshow', paintAllReaderChrome);

  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    const prefBtn = t.closest<HTMLButtonElement>('#appReaderPrefs [data-pref][data-val]');
    if (prefBtn) {
      window.__setReader?.(prefBtn.dataset.pref!, prefBtn.dataset.val!);
      syncPrefs();
      haptic('tick');
      return;
    }
    if (t.closest('[data-prefs-toggle]')) {
      togglePrefs();
      return;
    }
    if (prefsPop && !prefsPop.hidden && !t.closest('.prefs-wrap, #appReaderPrefs')) togglePrefs(false);

    const navModeBtn = t.closest<HTMLButtonElement>('[data-nav-mode-btn]');
    if (navModeBtn) {
      const m = navModeBtn.dataset.navModeBtn;
      if (m === 'min' || m === 'normal' || m === 'max') {
        setNavSidebar(m);
        haptic('tick');
      }
      return;
    }

    if (act === 'done') void setDone(status !== 'done');
    else if (act === 'done-only') void setDone(true);
    else if (act === 'done-next') {
      void setDone(true, true).then(
        () => cfg.next && (location.href = cfg.next),
        () => {},
      );
    } else if (act === 'bookmark') void bookmark();
    else if (act === 'queue') void toggleQueue();
    else if (act === 'offline') void toggleOffline();
    else if (act === 'translate-doc') void toggleDocTranslation();
    else if (act === 'focus') toggleFocus();
    else if (act === 'card') openCardComposer();
    else if (act === 'notes') window.dispatchEvent(new CustomEvent('notes:toggle'));
    else if (t.closest('[data-nav-toggle]')) toggleNav();
    else if (t.closest('[data-aside-toggle]')) root.classList.toggle('aside-open');
    else if (root.classList.contains('aside-open') && !t.closest('.reader-aside')) root.classList.remove('aside-open');
    if (t.closest('.reader-aside a')) root.classList.remove('aside-open');
    if (t.closest('.toc-dropdown .onpage a')) t.closest('details')?.removeAttribute('open');
  });

  // ---------- keys ----------

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      togglePrefs(false);
      root.classList.remove('aside-open');
      closeNavDrawer();
      return;
    }
    if (!plainKey(e) || overlayOpen()) return;
    switch (e.key) {
      case 'm':
        void setDone(status !== 'done');
        break;
      case 'b':
        void bookmark();
        break;
      case 'q':
        void toggleQueue();
        break;
      case 'f':
        toggleFocus();
        break;
      case 'w':
        cycleWidth();
        break;
      case 'c':
        openCardComposer();
        break;
      case 'n':
        window.dispatchEvent(new CustomEvent('notes:toggle'));
        break;
      case 't':
        toggleNav();
        break;
      case '[':
      case 'k':
        if (cfg.prev) location.href = cfg.prev;
        break;
      case ']':
      case 'j':
        if (cfg.next) location.href = cfg.next;
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  const WIDTH_ORDER = ['normal', 'wide', 'full', 'narrow'] as const;
  const WIDTH_LABELS: Record<string, { en: string; vi: string }> = {
    narrow: { en: 'Narrow', vi: 'Hẹp' },
    normal: { en: 'Normal', vi: 'Chuẩn' },
    wide: { en: 'Wide', vi: 'Rộng' },
    full: { en: 'Full width', vi: 'Toàn màn hình' },
  };
  function cycleWidth() {
    const curW = root.dataset.readerWidth || 'normal';
    const idx = WIDTH_ORDER.indexOf(curW as (typeof WIDTH_ORDER)[number]);
    const next = WIDTH_ORDER[(idx + 1) % WIDTH_ORDER.length]!;
    (window as unknown as { __setReader?: (k: string, v: string) => void }).__setReader?.('readerWidth', next);
    document.querySelectorAll<HTMLButtonElement>('[data-pref="readerWidth"]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.val === next));
    });
    const w = WIDTH_LABELS[next] ?? { en: next, vi: next };
    toast(tr(`Width: ${w.en}`, `Độ rộng: ${w.vi}`));
  }

  const readBar = document.getElementById('appReadBar') as HTMLElement | null;
  const mobilePct = document.getElementById('appMobilePct') as HTMLElement | null;
  let spyLinks = new Map([...document.querySelectorAll<HTMLAnchorElement>('#appOnPage a[data-id]')].map((a) => [a.dataset.id!, a]));
  let active: HTMLAnchorElement | null = null;
  function rebuildSpyLinks() {
    spyLinks = new Map([...document.querySelectorAll<HTMLAnchorElement>('#appOnPage a[data-id]')].map((a) => [a.dataset.id!, a]));
    active = null;
  }

  // Auto-apply saved Vietnamese translation preference on load (instant hit from R2 / SW cache)
  if (!isPdf && body && trDocBtns.length > 0 && root.dataset.guest !== '1' && readDocViMap()[docKey] === 1) {
    const docPath = docKey.slice(sourceId.length + 1);
    void fetch(`/api/translate-doc?source=${encodeURIComponent(sourceId)}&path=${encodeURIComponent(docPath)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ ok?: boolean; titleVi?: string; htmlVi?: string; headingsVi?: { depth: number; text: string; id: string }[] }>) : null))
      .then((d) => {
        if (d?.ok && d.htmlVi && !showingVi) {
          cachedDocVi = { titleVi: d.titleVi || origTitle, htmlVi: d.htmlVi, headingsVi: d.headingsVi ?? [] };
          showingVi = true;
          applyDocLanguageDom(cachedDocVi.titleVi, cachedDocVi.htmlVi, cachedDocVi.headingsVi);
          paintTranslateDocBtn();
        }
      })
      .catch(() => {});
  }
  function spy() {
    const h = currentHeading();
    const a = (h && spyLinks.get(h.id)) ?? null;
    if (a !== active) {
      active?.classList.remove('is-active');
      a?.classList.add('is-active');
      active = a;
      if (a) {
        const box = a.closest('.reader-aside');
        if (box) {
          const r = a.getBoundingClientRect();
          const b = box.getBoundingClientRect();
          if (r.top < b.top + 40 || r.bottom > b.bottom - 40) box.scrollTop += r.top - b.top - b.height / 3;
        }
      }
    }
  }

  // ---------- position ----------

  const ratio = () => {
    const max = root.scrollHeight - innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
  };
  const paintBar = () => {
    const r = ratio();
    if (readBar) readBar.style.transform = `scaleX(${r})`;
    if (mobilePct) mobilePct.textContent = `${Math.round(r * 100)}%`;
  };
  let userScrolled = false;
  let restoring = false;

  function restore() {
    if (location.hash) return;
    const r = Number(cfg.scroll);
    const hid = cfg.heading;
    if (r > 0) {
      restoring = true;
      scrollTo({ top: r * (root.scrollHeight - innerHeight), behavior: 'instant' });
      requestAnimationFrame(() => {
        restoring = false;
        paintBar();
      });
    } else if (hid) {
      document.getElementById(hid)?.scrollIntoView({ block: 'start' });
    }
  }
  restore();
  addEventListener('load', () => {
    if (!userScrolled) restore();
    paintBar();
  });

  let saved = { scroll: -1, heading: '' };
  let interacted = false;
  async function savePosition(keepalive = false) {
    if (!interacted || isPdf) return;
    const pos = { scroll: Math.round(ratio() * 10000) / 10000, heading: currentHeading()?.id ?? '' };
    if (pos.scroll === saved.scroll && pos.heading === saved.heading) return;
    saved = pos;
    try {
      await post('/api/progress', { docKey, position: { scroll: pos.scroll, heading: pos.heading || null } }, keepalive);
      if (status === 'none') status = 'reading';
    } catch {
      saved = { scroll: -1, heading: '' };
    }
  }
  setInterval(() => document.visibilityState === 'visible' && void savePosition(), 4000);
  addEventListener('pagehide', () => void savePosition(true));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && void savePosition(true));

  let ticking = false;
  addEventListener(
    'scroll',
    () => {
      if (!restoring) userScrolled = true;
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        spy();
        paintBar();
      });
    },
    { passive: true },
  );
  spy();
  paintBar();

  const cur = document.querySelector<HTMLElement>('.reader-nav [aria-current="page"]');
  const nav = document.querySelector<HTMLElement>('.reader-nav');
  if (cur && nav) {
    const r = cur.getBoundingClientRect();
    const n = nav.getBoundingClientRect();
    if (r.bottom > n.bottom - 24 || r.top < n.top) nav.scrollTop += r.top - n.top - n.height / 3;
  }

  // ---------- activity heartbeat ----------

  const BEAT = 30;
  let lastInput = 0;
  for (const ev of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart'])
    addEventListener(
      ev,
      () => {
        lastInput = Date.now();
        if (!interacted) setTimeout(() => void savePosition(), 1000);
        interacted = true;
      },
      { passive: true, capture: true },
    );
  setInterval(() => {
    if (document.visibilityState !== 'visible' || Date.now() - lastInput > 60_000) return;
    void post('/api/activity', { seconds: BEAT }).catch(() => {});
  }, BEAT * 1000);
}
