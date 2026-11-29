// Client-side interactive behaviours for SSR index pages (mirrors Astro <script> blocks cleanly with zero inline JS).
import { applyDomI18n, getLang, L, t } from '../../src/islands/client/i18n';
import { toast } from '../../src/islands/client/toast';

const apiFetch = (input: RequestInfo | URL, init?: RequestInit) =>
  window.learnSync ? window.learnSync.apiFetch(input, init) : fetch(input, init);

export function initPages(): void {
  initDesk();
  initLibrary();
  initSourceOverview();
  initNotes();
  initPapers();
  initProblems();
  initBugle();
  initSearch();
}

function initDesk() {
  // Auto-scroll 52-week heatmap to rightmost (latest) week on narrow mobile screens
  const actScroll = document.getElementById('desk-act-scroll');
  if (actScroll) {
    const scrollLatest = () => {
      if (actScroll.scrollWidth > actScroll.clientWidth) {
        actScroll.scrollLeft = actScroll.scrollWidth;
      }
    };
    scrollLatest();
    requestAnimationFrame(scrollLatest);
  }

  const contList = document.getElementById('desk-cont-list');
  const contMore = document.getElementById('desk-cont-more') as HTMLButtonElement | null;
  if (contList && contMore) {
    contList.classList.add('desk-cont-collapsed');
    const paintContMore = () => {
      const collapsed = contList.classList.contains('desk-cont-collapsed');
      const total = contMore.dataset.total ?? '';
      const lang = getLang();
      contMore.textContent = collapsed
        ? L(lang, `Show all ${total} recent`, `Xem cả ${total} mục gần đây`)
        : L(lang, 'Show fewer', 'Thu gọn');
    };
    paintContMore();
    contMore.addEventListener('click', () => {
      contList.classList.toggle('desk-cont-collapsed');
      paintContMore();
    });
    window.addEventListener('learn:lang', paintContMore);
  }

  const goalBtn = document.getElementById('desk-goal-btn') as HTMLButtonElement | null;
  const goalPop = document.getElementById('desk-goal-pop') as HTMLFormElement | null;
  const goalInput = document.getElementById('desk-goal-input') as HTMLInputElement | null;
  const goalText = document.getElementById('desk-goal-text') as HTMLElement | null;
  const goalFill = document.getElementById('desk-goal-fill') as HTMLElement | null;

  function paintGoalText() {
    if (!goalBtn || !goalText) return;
    const todayMin = Number(goalBtn.dataset.today ?? 0);
    const val = Number(goalBtn.dataset.goal ?? 30);
    const en = `${todayMin}/${val}m`;
    const vi = `${todayMin}/${val}p`;
    goalText.dataset.en = en;
    goalText.dataset.vi = vi;
    goalText.textContent = L(getLang(), en, vi);
  }

  async function saveGoal(minutes: number) {
    const val = Math.max(5, Math.min(600, Math.round(minutes)));
    const lang = getLang();
    try {
      const r = await apiFetch('/api/goals', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyGoalMinutes: val }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const todayMin = Number(goalBtn?.dataset.today ?? 0);
      if (goalBtn) goalBtn.dataset.goal = String(val);
      if (goalInput) goalInput.value = String(val);
      paintGoalText();
      if (goalFill) goalFill.style.width = `${Math.min(100, Math.round((todayMin / val) * 100))}%`;
      const bar = goalFill?.parentElement;
      if (bar) bar.classList.toggle('is-ok', todayMin >= val);
      goalPop?.querySelectorAll<HTMLButtonElement>('[data-goal-preset]').forEach((b) => {
        b.setAttribute('aria-pressed', String(Number(b.dataset.goalPreset) === val));
      });
      if (goalPop) goalPop.hidden = true;
      goalBtn?.setAttribute('aria-expanded', 'false');
      toast(L(lang, `Daily goal set to ${val}m`, `Đã đặt mục tiêu ${val} phút/ngày`));
    } catch {
      toast(L(lang, 'Could not update goal', 'Không thể cập nhật mục tiêu'), 'error');
    }
  }

  if (goalBtn && goalPop) {
    window.addEventListener('learn:lang', paintGoalText);
    goalBtn.addEventListener('click', () => {
      const open = goalPop.hidden;
      goalPop.hidden = !open;
      goalBtn.setAttribute('aria-expanded', String(open));
    });
    goalPop.addEventListener('submit', (e) => {
      e.preventDefault();
      if (goalInput) void saveGoal(Number(goalInput.value));
    });
    goalPop.querySelectorAll<HTMLButtonElement>('[data-goal-preset]').forEach((b) =>
      b.addEventListener('click', () => void saveGoal(Number(b.dataset.goalPreset))),
    );
    document.addEventListener('click', (e) => {
      if (!goalPop.hidden && !(e.target as HTMLElement).closest('.act-goal-wrap, .tel-goal-wrap')) {
        goalPop.hidden = true;
        goalBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  if (document.getElementById('desk-queue-sec')) {
    document.addEventListener('click', async (e) => {
      const el = e.target as HTMLElement;
      const rem = el.closest<HTMLButtonElement>('[data-q-remove]');
      if (rem) {
        const docKey = rem.dataset.qRemove!;
        const lang = getLang();
        try {
          const r = await apiFetch(`/api/queue?docKey=${encodeURIComponent(docKey)}`, { method: 'DELETE' });
          if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
          rem.closest('li')?.remove();
          const list = document.getElementById('desk-queue-list');
          const left = list?.querySelectorAll('li').length ?? 0;
          const cnt = document.getElementById('desk-queue-count');
          if (cnt) cnt.textContent = String(left);
          if (left === 0) document.getElementById('desk-queue-sec')?.remove();
          toast(L(lang, 'Removed from queue', 'Đã gỡ khỏi hàng đợi'));
        } catch {
          toast(L(lang, 'Could not update queue', 'Không thể cập nhật hàng đợi'), 'error');
        }
        return;
      }

      const off = el.closest<HTMLButtonElement>('[data-q-offline]');
      if (off) {
        const docKey = off.dataset.qOffline!;
        const title = off.dataset.qTitle;
        const lang = getLang();
        if (!window.learnSync?.saveOffline) {
          toast(L(lang, 'Offline cache unavailable in this browser', 'Trình duyệt này không hỗ trợ lưu offline'), 'error');
          return;
        }
        toast(L(lang, 'Caching offline…', 'Đang lưu offline…'));
        try {
          await window.learnSync.saveOffline({ docKey, title });
          off.dataset.offline = 'saved';
          off.style.color = 'var(--ok)';
          toast(L(lang, 'Saved for offline reading', 'Đã lưu để đọc offline'));
        } catch {
          toast(L(lang, 'Could not save offline', 'Không thể lưu offline'), 'error');
        }
      }
    });
  }
}

function initLibrary() {
  const form = document.getElementById('lib-tools') as HTMLFormElement | null;
  const stage = document.getElementById('lib-stage');
  const detailPane = document.getElementById('lib-detail-pane');
  const list = document.getElementById('lib-rows');
  const countEl = document.getElementById('lib-count');
  const empty = document.getElementById('lib-empty');
  const hubsGrid = document.getElementById('lib-hubs-grid');
  const hubBar = document.getElementById('lib-hub-bar');
  const filterPanel = document.getElementById('lib-filter-panel');
  if (!form || !list || !countEl || !empty) return;

  const hubBackBtn = document.getElementById('lib-hub-back');
  const hubDotEl = document.getElementById('lib-hub-dot') as HTMLElement | null;
  const hubTitleEl = document.getElementById('lib-hub-title');
  const hubTotalEl = document.getElementById('lib-hub-total');
  const hubSubPills = document.getElementById('lib-sub-pills');
  const papersTimelineBtn = document.getElementById('lib-papers-timeline');
  const hubCards = [...document.querySelectorAll<HTMLButtonElement>('[data-open-hub]')];
  const modeBtns = [...form.querySelectorAll<HTMLButtonElement>('[data-lib-mode]')];
  const groupBtns = [...document.querySelectorAll<HTMLButtonElement>('#lib-filter-panel [data-group]')];

  const items = [...list.querySelectorAll<HTMLLIElement>('li.lib-item')];
  const heads = new Map([...list.querySelectorAll<HTMLLIElement>('li[data-group-head]')].map((h) => [h.dataset.groupHead!, h]));
  const domainOrder = [...heads.keys()];
  const FIELDS = ['q', 'domain', 'format', 'status', 'sort'] as const;

  let viewMode: 'hubs' | 'list' = 'hubs';
  let activeHub = '';
  let group = 'domain';
  let lastRenderedHub = '';

  const field = (n: string) =>
    (form.elements.namedItem(n) as HTMLInputElement | HTMLSelectElement | null) ??
    (document.querySelector<HTMLInputElement | HTMLSelectElement>(`#lib-filter-panel [name="${n}"]`)!);

  const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function captureHubRects(): Map<HTMLButtonElement, DOMRect> {
    const rects = new Map<HTMLButtonElement, DOMRect>();
    if (!hubsGrid || hubsGrid.hidden || prefersReducedMotion()) return rects;
    for (const card of hubCards) {
      rects.set(card, card.getBoundingClientRect());
    }
    return rects;
  }

  function playHubFlip(before: Map<HTMLButtonElement, DOMRect>) {
    if (before.size === 0 || !hubsGrid || hubsGrid.hidden || prefersReducedMotion()) return;
    for (const card of hubCards) {
      const first = before.get(card);
      if (!first || first.width === 0 || first.height === 0) continue;
      const last = card.getBoundingClientRect();
      if (last.width === 0 || last.height === 0) continue;
      const dx = first.left - last.left;
      const dy = first.top - last.top;
      const sx = first.width / last.width;
      const sy = first.height / last.height;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) continue;
      card.animate(
        [
          { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
          { transformOrigin: 'top left', transform: 'translate(0, 0) scale(1, 1)' },
        ],
        { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none' },
      );
    }
  }

  function readUrl() {
    const p = new URLSearchParams(location.search);
    for (const f of FIELDS) {
      const v = p.get(f);
      if (v !== null) field(f).value = v;
      else field(f).value = '';
    }
    activeHub = p.get('hub') || '';
    group = p.get('group') === 'flat' ? 'flat' : 'domain';
    if (p.get('mode') === 'list' || (!activeHub && (p.get('sort') || p.get('group') || p.get('domain') || p.get('status') || p.get('format')))) {
      viewMode = 'list';
    } else {
      viewMode = 'hubs';
    }
  }

  function writeUrl(push = false) {
    const p = new URLSearchParams();
    if (activeHub) p.set('hub', activeHub);
    else if (viewMode === 'list') p.set('mode', 'list');
    for (const f of FIELDS) {
      const v = field(f).value;
      if (v) p.set(f, v);
    }
    if (group === 'flat') p.set('group', 'flat');
    const qs = p.toString();
    const nextHref = qs ? `${location.pathname}?${qs}` : location.pathname;
    if (nextHref === `${location.pathname}${location.search}`) return;
    if (push) history.pushState(null, '', nextHref);
    else history.replaceState(null, '', nextHref);
  }

  function renderSubPills(hubCard: HTMLButtonElement | undefined) {
    if (!hubSubPills) return;
    hubSubPills.replaceChildren();
    if (!hubCard) return;
    let subs: { domain: string; label?: string; labelEn?: string; labelVi?: string; count: number }[] = [];
    try {
      subs = JSON.parse(hubCard.dataset.hubSubs || '[]');
    } catch {}
    if (subs.length <= 1) {
      hubSubPills.hidden = true;
      return;
    }
    hubSubPills.hidden = false;
    const curDomain = field('domain').value;
    const lang = getLang();

    const makePill = (domainVal: string, text: string, active: boolean) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hub-pill mono';
      b.setAttribute('aria-pressed', String(active));
      b.textContent = text;
      b.addEventListener('click', () => {
        field('domain').value = domainVal;
        apply(false, false);
      });
      return b;
    };

    hubSubPills.appendChild(makePill('', t('lib.allSubs', 'All'), curDomain === ''));
    for (const s of subs) {
      const lbl = lang === 'vi' ? (s.labelVi ?? s.label ?? s.domain) : (s.labelEn ?? s.label ?? s.domain);
      hubSubPills.appendChild(makePill(s.domain, `${lbl} (${s.count})`, curDomain === s.domain));
    }
  }

  function apply(pushHistory = false, animate = false) {
    const lang = getLang();
    const qInput = field('q') as HTMLInputElement;
    const q = qInput.value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const want = { domain: field('domain').value, format: field('format').value, status: field('status').value };
    const sort = field('sort').value;

    const activeCard = activeHub ? hubCards.find((c) => c.dataset.openHub === activeHub) : undefined;
    const isSplit = Boolean(activeCard) && viewMode === 'hubs';
    const showHubRoot = viewMode === 'hubs' && !activeCard && terms.length === 0 && !want.domain && !want.format && !want.status;
    const isFullList = !showHubRoot && !isSplit;

    const wasSplit = Boolean(stage?.classList.contains('is-split'));
    const shouldFlip = animate && (wasSplit !== isSplit) && !isFullList;
    const beforeRects = shouldFlip ? captureHubRects() : new Map<HTMLButtonElement, DOMRect>();

    modeBtns.forEach((b) => {
      const m = b.dataset.libMode;
      b.setAttribute('aria-pressed', String((m === 'hubs' && viewMode === 'hubs') || (m === 'list' && viewMode === 'list' && !activeCard)));
    });

    hubCards.forEach((c) => {
      c.setAttribute('aria-pressed', String(isSplit && c.dataset.openHub === activeHub));
    });

    if (stage) {
      stage.classList.toggle('is-split', isSplit);
      stage.classList.toggle('is-list', isFullList);
    }

    if (hubsGrid) hubsGrid.hidden = isFullList;
    if (detailPane) detailPane.hidden = showHubRoot;

    if (hubBar) {
      hubBar.hidden = !activeCard;
      if (activeCard) {
        if (hubDotEl) hubDotEl.style.background = activeCard.dataset.hubDot || 'var(--accent)';
        if (hubTitleEl) {
          const i18nKey = activeCard.dataset.hubI18n || '';
          hubTitleEl.dataset.i18n = i18nKey;
          hubTitleEl.textContent = t(i18nKey, activeCard.dataset.hubLabel || activeHub);
        }
        if (hubTotalEl) {
          const cnt = activeCard.dataset.hubCount || '';
          hubTotalEl.textContent = L(lang, `${cnt} sources`, `${cnt} nguồn`);
        }
        if (papersTimelineBtn) papersTimelineBtn.hidden = activeHub !== 'papers';
        renderSubPills(activeCard);
      }
    }

    qInput.dataset.i18nPlaceholder = activeCard ? 'lib.searchHub' : 'lib.searchAll';
    qInput.placeholder = t(activeCard ? 'lib.searchHub' : 'lib.searchAll');

    if (filterPanel) filterPanel.hidden = showHubRoot;

    if (shouldFlip) {
      playHubFlip(beforeRects);
    }

    if (showHubRoot) {
      list!.hidden = true;
      empty!.hidden = true;
      lastRenderedHub = '';
      writeUrl(pushHistory);
      return;
    }

    const pool = activeHub ? items.filter((li) => li.dataset.hub === activeHub) : items;
    const shown = pool.filter((li) => {
      const d = li.dataset;
      if (terms.some((term) => !d.title!.includes(term))) return false;
      if (want.domain && d.domain !== want.domain) return false;
      if (want.format && d.format !== want.format) return false;
      if (want.status && d.status !== want.status) return false;
      return true;
    });

    const by = (a: HTMLLIElement, b: HTMLLIElement) => {
      if (sort === 'title') return a.dataset.sortTitle!.localeCompare(b.dataset.sortTitle!);
      if (sort === 'last') return (b.dataset.last ?? '').localeCompare(a.dataset.last ?? '') || Number(a.dataset.i) - Number(b.dataset.i);
      if (sort === 'progress') return Number(b.dataset.progress) - Number(a.dataset.progress) || Number(a.dataset.i) - Number(b.dataset.i);
      if (sort === 'size') return Number(b.dataset.size) - Number(a.dataset.size);
      return Number(a.dataset.unavail) - Number(b.dataset.unavail) || Number(a.dataset.i) - Number(b.dataset.i);
    };
    shown.sort(by);

    const frag = document.createDocumentFragment();
    if (group === 'domain') {
      for (const d of domainOrder) {
        const inGroup = shown.filter((li) => li.dataset.domain === d);
        if (!inGroup.length) continue;
        const head = heads.get(d)!;
        head.querySelector('.count')!.textContent = String(inGroup.length);
        frag.append(head, ...inGroup);
      }
    } else {
      frag.append(...shown);
    }

    list!.replaceChildren(frag);
    list!.hidden = shown.length === 0;
    list!.classList.toggle('lib-flat', group === 'flat');
    countEl!.textContent = L(lang, `${shown.length} of ${pool.length}`, `${shown.length} / ${pool.length} nguồn`);
    empty!.hidden = shown.length > 0;
    groupBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.group === group)));

    // Subtle right-pane cross-fade when switching between two hubs while split rail stays docked
    if (animate && wasSplit && isSplit && lastRenderedHub && lastRenderedHub !== activeHub && !prefersReducedMotion()) {
      detailPane?.classList.remove('is-switching');
      void detailPane?.offsetWidth;
      detailPane?.classList.add('is-switching');
    }
    lastRenderedHub = activeHub;
    writeUrl(pushHistory);
  }

  hubCards.forEach((card) => {
    card.addEventListener('click', () => {
      const clicked = card.dataset.openHub || '';
      if (activeHub === clicked && viewMode === 'hubs') {
        // Clicking the currently active hub glides all 6 cards back out to the 3x2 grid
        activeHub = '';
        field('domain').value = '';
        apply(true, true);
        return;
      }
      activeHub = clicked;
      viewMode = 'hubs';
      field('domain').value = '';
      apply(true, true);
    });
  });

  hubBackBtn?.addEventListener('click', () => {
    activeHub = '';
    for (const f of FIELDS) field(f).value = '';
    viewMode = 'hubs';
    apply(true, true);
  });

  modeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const m = b.dataset.libMode === 'list' ? 'list' : 'hubs';
      viewMode = m;
      if (m === 'hubs') {
        activeHub = '';
        for (const f of FIELDS) field(f).value = '';
      } else {
        activeHub = '';
      }
      apply(true, true);
    });
  });

  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('input', () => apply(false, false));
  form.addEventListener('change', () => apply(false, false));
  filterPanel?.addEventListener('change', () => apply(false, false));
  groupBtns.forEach((b) =>
    b.addEventListener('click', () => {
      group = b.dataset.group!;
      apply(false, false);
    }),
  );
  document.getElementById('lib-clear')?.addEventListener('click', () => {
    activeHub = '';
    for (const f of FIELDS) field(f).value = '';
    apply(true, true);
  });

  window.addEventListener('popstate', () => {
    readUrl();
    apply(false, true);
  });
  window.addEventListener('learn:lang', () => {
    apply(false, false);
    applyDomI18n();
  });

  readUrl();
  apply(false, false);
}

function initSourceOverview() {
  const page = document.querySelector<HTMLElement>('.src-page');
  if (!page) return;

  const offBtn = document.getElementById('src-offline-btn') as HTMLButtonElement | null;
  if (offBtn) {
    const sid = offBtn.dataset.sourceId!;
    const stitle = offBtn.dataset.sourceTitle!;
    const offLbl = offBtn.querySelector<HTMLElement>('[data-src-offline-label]');
    const paintOffBtn = () => {
      const saved = offBtn.dataset.saved === '1';
      offBtn.style.color = saved ? 'var(--ok)' : '';
      if (offLbl) {
        const en = saved ? 'Saved offline' : 'Save offline';
        const vi = saved ? 'Đã lưu offline' : 'Lưu offline';
        offLbl.dataset.en = en;
        offLbl.dataset.vi = vi;
        offLbl.textContent = L(getLang(), en, vi);
      }
    };
    const syncBtn = async () => {
      const saved = (await window.learnSync?.isOffline?.(sid)) ?? false;
      offBtn.dataset.saved = saved ? '1' : '0';
      paintOffBtn();
    };
    void syncBtn();
    window.addEventListener('learn:lang', paintOffBtn);
    offBtn.addEventListener('click', async () => {
      const lang = getLang();
      const api = window.learnSync;
      if (!api?.saveOffline) return toast(L(lang, 'Offline cache unavailable', 'Không hỗ trợ lưu offline'), 'error');
      const saved = offBtn.dataset.saved === '1';
      try {
        if (saved) {
          await api.removeOffline(sid);
          toast(L(lang, 'Removed offline copy', 'Đã xoá bản lưu offline'));
        } else {
          toast(L(lang, 'Caching offline…', 'Đang lưu offline…'));
          await api.saveOffline({ source: sid, title: stitle });
          toast(L(lang, 'Saved for offline reading', 'Đã lưu để đọc offline'));
        }
        await syncBtn();
      } catch {
        toast(L(lang, 'Offline cache failed', 'Lưu offline thất bại'), 'error');
      }
    });
  }

  const sourceId = page.dataset.source;
  const filter = document.getElementById('src-filter') as HTMLInputElement | null;
  const expandBtn = document.getElementById('src-expand') as HTMLButtonElement | null;
  const tree = document.getElementById('src-tree') as HTMLElement | null;
  const searchList = document.getElementById('src-search') as HTMLUListElement | null;

  if (expandBtn && tree) {
    const details = [...tree.querySelectorAll('details')];
    if (!details.length) expandBtn.hidden = true;
    let expanded = details.every((d) => d.open);
    const paintExpand = () => {
      const en = expanded ? 'Collapse all' : 'Expand all';
      const vi = expanded ? 'Thu gọn hết' : 'Mở rộng hết';
      expandBtn.dataset.en = en;
      expandBtn.dataset.vi = vi;
      expandBtn.textContent = L(getLang(), en, vi);
    };
    paintExpand();
    window.addEventListener('learn:lang', paintExpand);
    expandBtn.addEventListener('click', () => {
      expanded = !expanded;
      for (const d of details) d.open = expanded;
      paintExpand();
    });
  }

  if (filter && tree && searchList && sourceId) {
    type Entry = { title: string; href: string; search: string };
    let cache: Entry[] | null = null;
    let loading: Promise<Entry[]> | null = null;
    const docUrl = (p: string) => `/read/${encodeURIComponent(sourceId)}/${p.split('/').map(encodeURIComponent).join('/')}`;
    const hasLazy = () => !!tree.querySelector('details[data-lazy]');

    async function entries(): Promise<Entry[]> {
      if (cache) return cache;
      if (!hasLazy()) {
        cache = [...tree!.querySelectorAll<HTMLAnchorElement>('a[data-path]')].map((a) => {
          const title = (a.querySelector('.tree-title')?.textContent ?? a.textContent ?? '').trim();
          const path = a.dataset.path ?? '';
          return { title, href: a.getAttribute('href')!, search: `${title} ${path}`.toLowerCase() };
        });
        return cache;
      }
      loading ??= fetch(`/api/docs?source=${encodeURIComponent(sourceId!)}&limit=5000`)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json() as Promise<{ docs: { path: string; title: string }[] }>;
        })
        .then((res) => (cache = res.docs.map((d) => ({ title: d.title, href: docUrl(d.path), search: `${d.title} ${d.path}`.toLowerCase() }))))
        .catch(() => {
          loading = null;
          return [];
        });
      return loading;
    }

    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const runFilter = async () => {
      const q = filter.value.trim().toLowerCase();
      if (!q) {
        searchList.hidden = true;
        searchList.innerHTML = '';
        tree.hidden = false;
        if (expandBtn) expandBtn.hidden = !tree.querySelector('details');
        return;
      }
      const list = await entries();
      if (filter.value.trim().toLowerCase() !== q) return;
      const terms = q.split(/\s+/).filter(Boolean);
      const hits = list.filter((e) => terms.every((t) => e.search.includes(t)));
      const shown = hits.slice(0, 150);
      const lang = getLang();
      tree.hidden = true;
      searchList.hidden = false;
      if (expandBtn) expandBtn.hidden = true;
      searchList.innerHTML =
        shown.length === 0
          ? `<li><span class="tree-item faint">${esc(L(lang, 'No chapters match this filter.', 'Không có chương nào khớp.'))}</span></li>`
          : shown
              .map((e, i) => `<li><a class="tree-item" href="${esc(e.href)}"><span class="num">${String(i + 1).padStart(2, '0')}</span><span class="tree-title">${esc(e.title)}</span></a></li>`)
              .join('') +
            (hits.length > shown.length
              ? `<li><span class="tree-item faint">${esc(L(lang, `${hits.length - shown.length} more matches…`, `Còn ${hits.length - shown.length} kết quả khác…`))}</span></li>`
              : '');
    };
    filter.addEventListener('input', () => void runFilter());
    window.addEventListener('learn:lang', () => {
      if (filter.value.trim()) void runFilter();
    });
  }
}

function initNotes() {
  const filter = document.getElementById('nb-filter') as HTMLInputElement | null;
  const emptyFilter = document.getElementById('nb-filter-empty');
  const notesPanel = document.getElementById('nb-panel-notes');
  if (!filter || !emptyFilter || !notesPanel) return;

  type TabId = 'notes' | 'highlights' | 'bookmarks';
  const TABS: TabId[] = ['notes', 'highlights', 'bookmarks'];
  const tabBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-nb-tab]')];
  const panels: Record<TabId, HTMLElement> = {
    notes: notesPanel,
    highlights: document.getElementById('nb-panel-highlights')!,
    bookmarks: document.getElementById('nb-panel-bookmarks')!,
  };
  const initialParam = new URLSearchParams(location.search).get('tab') as TabId | null;
  let active: TabId = initialParam && TABS.includes(initialParam) ? initialParam : 'notes';

  function applyFilter() {
    const q = filter!.value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const panel = panels[active];
    const items = [...panel.querySelectorAll<HTMLLIElement>('li[data-search]')];
    let visible = 0;
    for (const li of items) {
      const ok = !terms.length || terms.every((t) => li.dataset.search!.includes(t));
      li.hidden = !ok;
      if (ok) visible++;
    }
    emptyFilter!.hidden = !(q && items.length > 0 && visible === 0);
  }

  function setTab(next: TabId) {
    active = next;
    for (const b of tabBtns) b.setAttribute('aria-selected', String(b.dataset.nbTab === next));
    for (const id of TABS) panels[id].hidden = id !== next;
    const u = new URL(location.href);
    if (next !== 'notes') u.searchParams.set('tab', next);
    else u.searchParams.delete('tab');
    history.replaceState(null, '', u);
    applyFilter();
  }

  tabBtns.forEach((b) => b.addEventListener('click', () => setTab(b.dataset.nbTab as TabId)));
  filter.addEventListener('input', applyFilter);

  const ENDPOINT: Record<string, string> = { note: '/api/notes', highlight: '/api/highlights', bookmark: '/api/bookmarks' };
  const TAB_OF: Record<string, TabId> = { note: 'notes', highlight: 'highlights', bookmark: 'bookmarks' };
  const TOP_ID: Record<string, string> = { note: 'nb-note-count', highlight: 'nb-hl-count', bookmark: 'nb-bm-count' };

  document.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-del-kind][data-del-id]');
    if (!btn) return;
    const kind = btn.dataset.delKind!;
    const id = btn.dataset.delId!;
    const endpoint = ENDPOINT[kind];
    if (!endpoint) return;
    try {
      const r = await apiFetch(`${endpoint}?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
      btn.closest('li')?.remove();
      const tabId = TAB_OF[kind]!;
      const remaining = panels[tabId].querySelectorAll('li[data-id]').length;
      if (remaining === 0) {
        panels[tabId].querySelector('ol.rows')?.setAttribute('hidden', '');
        panels[tabId].querySelector(`[data-empty="${tabId}"]`)?.removeAttribute('hidden');
      }
      const badge = document.querySelector(`[data-count="${tabId}"]`);
      if (badge) badge.textContent = String(remaining);
      const top = document.getElementById(TOP_ID[kind]!);
      if (top) top.textContent = String(remaining);
      applyFilter();
      toast(L(getLang(), 'Deleted', 'Đã xoá'));
    } catch {
      toast(L(getLang(), 'Could not delete', 'Không thể xoá'), 'error');
    }
  });
}

function initPapers() {
  const input = document.getElementById('papers-filter') as HTMLInputElement | null;
  if (!input) return;
  const groups = [...document.querySelectorAll<HTMLElement>('[data-year-group]')];
  const empty = document.getElementById('papers-empty');

  function apply() {
    const q = (input?.value ?? '').trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const g of groups) {
      let gShown = 0;
      for (const li of g.querySelectorAll<HTMLLIElement>('li.paper-item')) {
        const ok = !terms.length || terms.every((t) => li.dataset.search!.includes(t));
        li.hidden = !ok;
        if (ok) {
          gShown++;
          shown++;
        }
      }
      g.hidden = gShown === 0;
    }
    if (empty) empty.hidden = shown > 0;
  }

  input.addEventListener('input', apply);
  document.getElementById('papers-clear')?.addEventListener('click', () => {
    input.value = '';
    apply();
  });
}

function initProblems() {
  const trackBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-prob-track]')];
  const dsaPanel = document.querySelector<HTMLElement>('[data-track-panel="dsa"], #prob-track-dsa');
  const designPanel = document.querySelector<HTMLElement>('[data-track-panel="design"], #prob-track-design');
  const filter = document.getElementById('prob-filter') as HTMLInputElement | null;
  if (!filter && trackBtns.length === 0) return;

  // --- Shared / Design track elements ---
  const statusBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-prob-status]')];
  const groups = [...document.querySelectorAll<HTMLElement>('.prob-group')];
  const countEl = document.getElementById('prob-count');
  const empty = document.getElementById('prob-empty');
  const designItemsAll = [...document.querySelectorAll<HTMLLIElement>('li.prob-item')];
  const designTotal = designItemsAll.length;
  let designStatus = '';

  // --- DSA track elements (present on 2-track /problems) ---
  const dsaFilter = (document.getElementById('prob-dsa-filter') as HTMLInputElement | null) ?? filter;
  const dsaDiffBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-prob-diff]')];
  const dsaStatusBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-dsa-status]')];
  const dsaTopicSelect = document.getElementById('prob-topic') as HTMLSelectElement | null;
  const dsaTopicBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-prob-topic]')];
  const dsaItems = [...document.querySelectorAll<HTMLLIElement>('li.dsa-item, li[data-dsa-id]')];
  const dsaCountEl = document.getElementById('prob-dsa-count');
  const dsaEmpty = document.getElementById('prob-dsa-empty');
  let dsaDiff = '';
  let dsaStatus = '';
  let dsaTopic = '';

  const hasTracks = trackBtns.length > 0 && Boolean(dsaPanel || designPanel);
  const urlTrack = new URLSearchParams(location.search).get('track');
  let activeTrack: 'dsa' | 'design' =
    urlTrack === 'design' ? 'design' : urlTrack === 'dsa' ? 'dsa' : dsaItems.length > 0 && hasTracks ? 'dsa' : 'design';

  function applyDesign() {
    const q = (filter?.value ?? '').trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const g of groups) {
      const items = [...g.querySelectorAll<HTMLLIElement>('li.prob-item')];
      let gShown = 0;
      for (const li of items) {
        const d = li.dataset;
        const hay = `${d.title ?? ''} ${d.search ?? ''}`.toLowerCase();
        const matchQ = !terms.length || terms.every((term) => hay.includes(term));
        const matchS = !designStatus || (designStatus === 'due' ? d.due === '1' : d.status === designStatus);
        const ok = matchQ && matchS;
        li.hidden = !ok;
        if (ok) {
          gShown++;
          shown++;
        }
      }
      g.hidden = gShown === 0;
      const c = g.querySelector('[data-cat-count]');
      if (c) c.textContent = String(gShown);
    }
    if (countEl && (!hasTracks || activeTrack === 'design')) {
      countEl.textContent = L(getLang(), `${shown} of ${designTotal}`, `${shown} / ${designTotal} bài`);
    }
    if (empty) empty.hidden = shown > 0;
    for (const b of statusBtns) b.setAttribute('aria-pressed', String((b.dataset.probStatus ?? '') === designStatus));
  }

  function applyDsa() {
    if (dsaItems.length === 0) return;
    const q = (dsaFilter?.value ?? '').trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const topicVal = dsaTopicSelect ? dsaTopicSelect.value.trim().toLowerCase() : dsaTopic;
    let shown = 0;
    for (const li of dsaItems) {
      const d = li.dataset;
      const hay = `${d.search ?? ''} ${d.title ?? ''} ${d.topic ?? ''} ${d.dsaId ?? ''}`.toLowerCase();
      const matchQ = !terms.length || terms.every((term) => hay.includes(term));
      const matchDiff = !dsaDiff || (d.diff ?? '').toLowerCase() === dsaDiff;
      const matchTopic = !topicVal || (d.topic ?? '').toLowerCase() === topicVal;
      const rowStatus = (d.status ?? 'todo').toLowerCase();
      const matchStatus = !dsaStatus || rowStatus === dsaStatus;
      const ok = matchQ && matchDiff && matchTopic && matchStatus;
      li.hidden = !ok;
      if (ok) shown++;
    }
    const targetCount = dsaCountEl ?? (hasTracks && activeTrack === 'dsa' ? countEl : null);
    if (targetCount) {
      targetCount.textContent = L(getLang(), `${shown} of ${dsaItems.length}`, `${shown} / ${dsaItems.length} bài`);
    }
    if (dsaEmpty) dsaEmpty.hidden = shown > 0;
    for (const b of dsaDiffBtns) b.setAttribute('aria-pressed', String((b.dataset.probDiff ?? '').toLowerCase() === dsaDiff));
    for (const b of dsaStatusBtns) b.setAttribute('aria-pressed', String((b.dataset.dsaStatus ?? '').toLowerCase() === dsaStatus));
    for (const b of dsaTopicBtns) b.setAttribute('aria-pressed', String((b.dataset.probTopic ?? '').toLowerCase() === dsaTopic));
  }

  function applyTrack(pushUrl = false) {
    if (!hasTracks) {
      applyDesign();
      return;
    }
    for (const b of trackBtns) {
      const isCur = b.dataset.probTrack === activeTrack;
      b.setAttribute('aria-selected', String(isCur));
      b.setAttribute('aria-pressed', String(isCur));
    }
    if (dsaPanel) dsaPanel.hidden = activeTrack !== 'dsa';
    if (designPanel) designPanel.hidden = activeTrack !== 'design';
    if (pushUrl) {
      const u = new URL(location.href);
      u.searchParams.set('track', activeTrack);
      history.replaceState(null, '', u);
    }
    if (activeTrack === 'dsa') applyDsa();
    else applyDesign();
  }

  trackBtns.forEach((b) =>
    b.addEventListener('click', () => {
      const next = b.dataset.probTrack === 'dsa' ? 'dsa' : 'design';
      activeTrack = next;
      applyTrack(true);
    }),
  );

  filter?.addEventListener('input', () => {
    applyDesign();
    if (dsaFilter === filter) applyDsa();
  });
  if (dsaFilter && dsaFilter !== filter) {
    dsaFilter.addEventListener('input', applyDsa);
  }
  statusBtns.forEach((b) =>
    b.addEventListener('click', () => {
      designStatus = b.dataset.probStatus ?? '';
      applyDesign();
    }),
  );
  dsaDiffBtns.forEach((b) =>
    b.addEventListener('click', () => {
      dsaDiff = (b.dataset.probDiff ?? '').toLowerCase();
      applyDsa();
    }),
  );
  dsaStatusBtns.forEach((b) =>
    b.addEventListener('click', () => {
      dsaStatus = (b.dataset.dsaStatus ?? '').toLowerCase();
      applyDsa();
    }),
  );
  dsaTopicSelect?.addEventListener('change', applyDsa);
  dsaTopicBtns.forEach((b) =>
    b.addEventListener('click', () => {
      dsaTopic = (b.dataset.probTopic ?? '').toLowerCase();
      applyDsa();
    }),
  );

  document.getElementById('prob-clear')?.addEventListener('click', () => {
    if (filter) filter.value = '';
    designStatus = '';
    applyDesign();
  });
  document.getElementById('prob-dsa-clear')?.addEventListener('click', () => {
    if (dsaFilter) dsaFilter.value = '';
    dsaDiff = '';
    dsaStatus = '';
    dsaTopic = '';
    if (dsaTopicSelect) dsaTopicSelect.value = '';
    applyDsa();
  });

  const randDsa = document.getElementById('prob-dsa-random') as HTMLButtonElement | null;
  randDsa?.addEventListener('click', () => {
    const visibleUnsolved = dsaItems.filter((li) => !li.hidden && (li.dataset.status ?? 'todo') !== 'solved');
    const pool = visibleUnsolved.length > 0 ? visibleUnsolved : dsaItems.filter((li) => !li.hidden);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const href = pick?.querySelector<HTMLAnchorElement>('a')?.getAttribute('href');
    if (href) location.href = href;
  });

  const rand = document.getElementById('prob-random') as HTMLButtonElement | null;
  rand?.addEventListener('click', () => {
    const ids = JSON.parse(rand.dataset.ids ?? '[]') as string[];
    if (ids.length) location.href = `/problems/${ids[Math.floor(Math.random() * ids.length)]}`;
  });

  window.addEventListener('learn:lang', () => applyTrack(false));
  applyTrack(false);
}

function initBugle() {
  const page = document.querySelector<HTMLElement>('.bugle-page');
  if (!page) return;

  // CSP-safe photo fallback: swap broken remote images to the sibling monochrome manga woodcut SVG
  page.querySelectorAll<HTMLImageElement>('.op-photo img').forEach((img) => {
    const swapToWoodcut = () => {
      img.hidden = true;
      const fb = img.parentElement?.querySelector<HTMLElement>('.op-photo-fallback');
      if (fb) fb.hidden = false;
    };
    if (img.complete && img.naturalWidth === 0) {
      swapToWoodcut();
    } else {
      img.addEventListener('error', swapToWoodcut, { once: true });
    }
  });

  const refreshBtns = [...page.querySelectorAll<HTMLButtonElement>('#bugle-refresh-btn, [data-bugle-refresh]')];
  let refreshing = false;

  const runRefresh = async () => {
    if (refreshing) return;
    refreshing = true;
    const lang = getLang();
    const originals = refreshBtns.map((b) => ({ btn: b, html: b.innerHTML }));
    for (const b of refreshBtns) {
      b.disabled = true;
      b.classList.add('is-loading');
      const lbl = b.querySelector<HTMLElement>('[data-en]');
      if (lbl) lbl.textContent = L(lang, 'Refreshing…', 'Đang cập nhật…');
    }
    try {
      const r = await apiFetch('/api/bugle/refresh', { method: 'POST' });
      if (!r.ok) {
        const err = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error || `HTTP ${r.status}`);
      }
      toast(L(lang, 'Fresh edition published', 'Đã cập nhật ấn bản mới'));
      location.href = '/bugle';
    } catch (e) {
      toast((e as Error)?.message || L(lang, 'Could not refresh edition', 'Không thể cập nhật ấn bản'), 'error');
      for (const { btn, html } of originals) {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        btn.innerHTML = html;
      }
      refreshing = false;
    }
  };

  for (const btn of refreshBtns) {
    btn.addEventListener('click', () => void runRefresh());
  }
}

function initSearch() {
  const source = document.querySelector<HTMLSelectElement>('.search-form select[name="source"]');
  source?.addEventListener('change', () => source.form?.submit());
}
