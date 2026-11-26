// Reader behaviour: done/bookmark/queue/offline/focus/card/notes keys, prev/next, position autosave,
// scrollspy, TOC filter, reading preferences (incl. warm paper), and reading-activity heartbeat.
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
  const headings = body ? [...body.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id]')] : [];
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

  // ---------- mark done ----------

  const doneBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="done"]')];
  const navItem = document.querySelector<HTMLElement>('.reader-nav [aria-current="page"]');

  function paintDone() {
    const done = status === 'done';
    for (const btn of doneBtns) {
      btn.dataset.state = done ? 'done' : 'open';
      btn.setAttribute('aria-pressed', String(done));
      const label = done ? 'Done (m to undo)' : 'Mark done (m)';
      btn.setAttribute('aria-label', label);
      btn.title = label;
    }
    const tick = navItem?.querySelector('.tick') ?? navItem?.closest('li')?.querySelector(':scope > a .tick');
    if (tick) tick.className = `tick tick-${done ? 'done' : 'reading'}`;
    const only = document.querySelector<HTMLButtonElement>('[data-act="done-only"]');
    if (only) only.textContent = done ? 'Done' : 'Mark done';
  }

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
      if (!quiet) toast(done ? 'Marked done' : 'Marked not done');
    } catch {
      status = prev;
      paintDone();
      bumpCounts(-delta);
      toast('Could not save', 'error');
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
      const lbl = active ? 'Remove bookmark (b)' : 'Bookmark (b)';
      btn.setAttribute('aria-label', lbl);
      btn.title = lbl;
    }
  }

  async function bookmark() {
    haptic('tick');
    if (bookmarkId) {
      try {
        const r = await apiFetch(`/api/bookmarks?id=${bookmarkId}`, { method: 'DELETE' });
        if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
        bookmarkId = null;
        paintBookmark();
        toast('Bookmark removed');
      } catch {
        toast('Could not remove bookmark', 'error');
      }
      return;
    }
    const h = isPdf ? null : currentHeading();
    const label = h ? (h.textContent ?? '').replace(/^#\s*/, '').trim() : pdfPage ? `${docTitle} · p. ${pdfPage}` : docTitle;
    try {
      const saved = (await post('/api/bookmarks', { docKey, heading: h?.id ?? null, page: isPdf ? pdfPage : null, label })) as { id?: number };
      if (typeof saved?.id === 'number') bookmarkId = saved.id;
      paintBookmark();
      toast(h ? `Bookmarked: ${label}` : pdfPage ? `Bookmarked page ${pdfPage}` : 'Bookmarked');
    } catch {
      toast('Could not save bookmark', 'error');
    }
  }

  // ---------- Pin to Queue (`q`) ----------

  const queueBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="queue"]')];
  let queued = cfg.queued === '1';

  function paintQueue() {
    for (const btn of queueBtns) {
      btn.dataset.queued = queued ? 'true' : 'false';
      btn.setAttribute('aria-pressed', String(queued));
      const lbl = queued ? 'Remove from Up Next queue (q)' : 'Pin to Up Next queue (q)';
      btn.setAttribute('aria-label', lbl);
      btn.title = lbl;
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
        toast('Pinned to Up Next');
      } else {
        const r = await apiFetch(`/api/queue?docKey=${encodeURIComponent(docKey)}`, { method: 'DELETE' });
        if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
        toast('Removed from queue');
      }
    } catch {
      queued = prev;
      paintQueue();
      toast('Could not update queue', 'error');
    }
  }

  // ---------- Save Offline (SW + learnSync) ----------

  const offlineBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="offline"]')];
  let offlineSaved = false;

  function paintOffline() {
    for (const btn of offlineBtns) {
      btn.dataset.offline = offlineSaved ? 'saved' : 'none';
      btn.setAttribute('aria-pressed', String(offlineSaved));
      const lbl = offlineSaved ? 'Saved offline (click to remove)' : 'Save chapter offline';
      btn.setAttribute('aria-label', lbl);
      btn.title = lbl;
    }
  }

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
      toast('Offline cache unavailable in this browser', 'error');
      return;
    }
    haptic('tick');
    try {
      if (offlineSaved) {
        await api.removeOffline?.(docKey);
        offlineSaved = false;
        paintOffline();
        toast('Removed offline copy');
      } else {
        toast('Caching offline…');
        await api.saveOffline({ docKey, title: `${sourceTitle} · ${docTitle}` });
        offlineSaved = true;
        paintOffline();
        haptic('confirm');
        toast('Saved for offline reading');
      }
    } catch {
      toast('Could not save offline', 'error');
    }
  }

  // ---------- Focus Mode (`f`) ----------

  const focusBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="focus"]')];
  function paintFocus() {
    const on = root.classList.contains('focus-mode');
    for (const btn of focusBtns) {
      btn.setAttribute('aria-pressed', String(on));
      const lbl = on ? 'Exit focus mode (f)' : 'Focus mode (f)';
      btn.setAttribute('aria-label', lbl);
      btn.title = lbl;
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

  // ---------- Quick Flashcard (`c`) ----------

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

  // ---------- notes active indicator ----------

  const notesBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-act="notes"]')];
  addEventListener('notes:saved', (e) => {
    const detail = (e as CustomEvent<{ docKey: string; hasNote: boolean }>).detail;
    if (detail?.docKey !== docKey) return;
    for (const btn of notesBtns) {
      if (detail.hasNote) btn.dataset.hasNote = 'true';
      else delete btn.dataset.hasNote;
    }
  });

  // ---------- reading preferences ----------

  const prefsBtn = document.querySelector<HTMLButtonElement>('[data-prefs-toggle]');
  const prefsPop = document.getElementById('appReaderPrefs') as HTMLElement | null;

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
  function toggleNav() {
    if (wide()) {
      const c = root.classList.toggle('nav-collapsed');
      try {
        localStorage.setItem('navCollapsed', c ? '1' : '0');
      } catch {}
    } else {
      const open = root.classList.toggle('nav-open');
      scrim?.classList.toggle('is-open', open);
    }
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
    navFilter.addEventListener('input', async () => {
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
          ? '<li><span class="tree-item faint">No matching pages</span></li>'
          : shown
              .map(
                (e) =>
                  `<li><a class="tree-item" href="${esc(e.href)}"${e.current ? ' aria-current="page"' : ''}><span class="tree-title">${esc(e.title)}</span></a></li>`,
              )
              .join('') +
            (hits.length > shown.length ? `<li><span class="tree-item faint">${hits.length - shown.length} more matches…</span></li>` : '');
    });
  }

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

  // ---------- scrollspy & scroll progress ----------

  const readBar = document.getElementById('appReadBar') as HTMLElement | null;
  const mobilePct = document.getElementById('appMobilePct') as HTMLElement | null;
  const spyLinks = new Map([...document.querySelectorAll<HTMLAnchorElement>('#appOnPage a[data-id]')].map((a) => [a.dataset.id!, a]));
  let active: HTMLAnchorElement | null = null;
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
