// Client-side interactive behaviours for SSR index pages (mirrors Astro <script> blocks cleanly with zero inline JS).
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
  initSearch();
}

function initDesk() {
  const contList = document.getElementById('desk-cont-list');
  const contMore = document.getElementById('desk-cont-more') as HTMLButtonElement | null;
  if (contList && contMore) {
    contList.classList.add('desk-cont-collapsed');
    contMore.addEventListener('click', () => {
      const collapsed = contList.classList.toggle('desk-cont-collapsed');
      contMore.textContent = collapsed ? `Show all ${contMore.dataset.total} recent` : 'Show fewer';
    });
  }

  const goalBtn = document.getElementById('desk-goal-btn') as HTMLButtonElement | null;
  const goalPop = document.getElementById('desk-goal-pop') as HTMLFormElement | null;
  const goalInput = document.getElementById('desk-goal-input') as HTMLInputElement | null;
  const goalText = document.getElementById('desk-goal-text');
  const goalFill = document.getElementById('desk-goal-fill') as HTMLElement | null;

  async function saveGoal(minutes: number) {
    const val = Math.max(5, Math.min(600, Math.round(minutes)));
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
      if (goalText) goalText.textContent = `${todayMin}/${val}m`;
      if (goalFill) goalFill.style.width = `${Math.min(100, Math.round((todayMin / val) * 100))}%`;
      goalPop?.querySelectorAll<HTMLButtonElement>('[data-goal-preset]').forEach((b) => {
        b.setAttribute('aria-pressed', String(Number(b.dataset.goalPreset) === val));
      });
      if (goalPop) goalPop.hidden = true;
      goalBtn?.setAttribute('aria-expanded', 'false');
      toast(`Daily goal set to ${val}m`);
    } catch {
      toast('Could not update goal', 'error');
    }
  }

  if (goalBtn && goalPop) {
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
      if (!goalPop.hidden && !(e.target as HTMLElement).closest('.tel-goal-wrap')) {
        goalPop.hidden = true;
        goalBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  if (document.getElementById('desk-queue-sec')) {
    document.addEventListener('click', async (e) => {
      const t = e.target as HTMLElement;
      const rem = t.closest<HTMLButtonElement>('[data-q-remove]');
      if (rem) {
        const docKey = rem.dataset.qRemove!;
        try {
          const r = await apiFetch(`/api/queue?docKey=${encodeURIComponent(docKey)}`, { method: 'DELETE' });
          if (!r.ok && r.status !== 404) throw new Error(`HTTP ${r.status}`);
          rem.closest('li')?.remove();
          const list = document.getElementById('desk-queue-list');
          const left = list?.querySelectorAll('li').length ?? 0;
          const cnt = document.getElementById('desk-queue-count');
          if (cnt) cnt.textContent = `${left} queued`;
          if (left === 0) document.getElementById('desk-queue-sec')?.remove();
          toast('Removed from queue');
        } catch {
          toast('Could not update queue', 'error');
        }
        return;
      }

      const off = t.closest<HTMLButtonElement>('[data-q-offline]');
      if (off) {
        const docKey = off.dataset.qOffline!;
        const title = off.dataset.qTitle;
        if (!window.learnSync?.saveOffline) {
          toast('Offline cache unavailable in this browser', 'error');
          return;
        }
        toast('Caching offline…');
        try {
          await window.learnSync.saveOffline({ docKey, title });
          off.dataset.offline = 'saved';
          off.style.color = 'var(--ok)';
          toast('Saved for offline reading');
        } catch {
          toast('Could not save offline', 'error');
        }
      }
    });
  }
}

function initLibrary() {
  const form = document.getElementById('lib-tools') as HTMLFormElement | null;
  const list = document.getElementById('lib-rows');
  const countEl = document.getElementById('lib-count');
  const empty = document.getElementById('lib-empty');
  if (!form || !list || !countEl || !empty) return;

  const filterToggle = document.getElementById('lib-filter-toggle') as HTMLButtonElement | null;
  const filterPanel = document.getElementById('lib-filter-panel');
  const filterBadge = document.getElementById('lib-filter-badge');
  const items = [...list.querySelectorAll<HTMLLIElement>('li.lib-item')];
  const heads = new Map([...list.querySelectorAll<HTMLLIElement>('li[data-group-head]')].map((h) => [h.dataset.groupHead!, h]));
  const domainOrder = [...heads.keys()];
  const FIELDS = ['q', 'domain', 'format', 'status', 'sort'] as const;
  let group = 'domain';

  const field = (n: string) => form.elements.namedItem(n) as HTMLInputElement | HTMLSelectElement;

  filterToggle?.addEventListener('click', () => {
    const open = filterPanel?.classList.toggle('is-open') ?? false;
    filterToggle.setAttribute('aria-expanded', String(open));
  });

  function readUrl() {
    const p = new URLSearchParams(location.search);
    for (const f of FIELDS) {
      const v = p.get(f);
      if (v !== null) field(f).value = v;
    }
    if (p.get('group') === 'flat') group = 'flat';
  }

  function writeUrl() {
    const p = new URLSearchParams(location.search);
    for (const f of FIELDS) {
      const v = field(f).value;
      if (v) p.set(f, v);
      else p.delete(f);
    }
    if (group === 'flat') p.set('group', 'flat');
    else p.delete('group');
    const qs = p.toString();
    history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
  }

  function apply() {
    const q = field('q').value.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const want = { domain: field('domain').value, format: field('format').value, status: field('status').value };
    const sort = field('sort').value;
    const activeFilters = [want.domain, want.format, want.status, sort, group === 'flat' ? '1' : ''].filter(Boolean).length;
    if (filterBadge) {
      filterBadge.hidden = activeFilters === 0;
      filterBadge.textContent = String(activeFilters);
    }

    const shown = items.filter((li) => {
      const d = li.dataset;
      if (terms.some((t) => !d.title!.includes(t))) return false;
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
    } else frag.append(...shown);
    list!.replaceChildren(frag);
    list!.classList.toggle('lib-flat', group === 'flat');
    countEl!.textContent = `${shown.length} of ${items.length}`;
    empty!.hidden = shown.length > 0;
    form!.querySelectorAll<HTMLButtonElement>('[data-group]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.group === group)));
    writeUrl();
  }

  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('input', apply);
  form.addEventListener('change', apply);
  form.querySelectorAll<HTMLButtonElement>('[data-group]').forEach((b) =>
    b.addEventListener('click', () => {
      group = b.dataset.group!;
      apply();
    }),
  );
  document.getElementById('lib-clear')?.addEventListener('click', () => {
    for (const f of FIELDS) field(f).value = '';
    apply();
  });
  readUrl();
  if (location.search) apply();
}

function initSourceOverview() {
  const page = document.querySelector<HTMLElement>('.src-page');
  if (!page) return;

  const offBtn = document.getElementById('src-offline-btn') as HTMLButtonElement | null;
  if (offBtn) {
    const sid = offBtn.dataset.sourceId!;
    const stitle = offBtn.dataset.sourceTitle!;
    const syncBtn = async () => {
      const saved = (await window.learnSync?.isOffline?.(sid)) ?? false;
      offBtn.dataset.saved = saved ? '1' : '0';
      offBtn.style.color = saved ? 'var(--ok)' : '';
    };
    void syncBtn();
    offBtn.addEventListener('click', async () => {
      const api = window.learnSync;
      if (!api?.saveOffline) return toast('Offline cache unavailable', 'error');
      const saved = offBtn.dataset.saved === '1';
      try {
        if (saved) {
          await api.removeOffline(sid);
          toast('Removed offline copy');
        } else {
          toast('Caching offline…');
          await api.saveOffline({ source: sid, title: stitle });
          toast('Saved for offline reading');
        }
        await syncBtn();
      } catch {
        toast('Offline cache failed', 'error');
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
    expandBtn.textContent = expanded ? 'Collapse all' : 'Expand all';
    expandBtn.addEventListener('click', () => {
      expanded = !expanded;
      for (const d of details) d.open = expanded;
      expandBtn.textContent = expanded ? 'Collapse all' : 'Expand all';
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
    filter.addEventListener('input', async () => {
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
      tree.hidden = true;
      searchList.hidden = false;
      if (expandBtn) expandBtn.hidden = true;
      searchList.innerHTML =
        shown.length === 0
          ? '<li><span class="tree-item faint">No chapters match this filter.</span></li>'
          : shown
              .map((e, i) => `<li><a class="tree-item" href="${esc(e.href)}"><span class="num">${String(i + 1).padStart(2, '0')}</span><span class="tree-title">${esc(e.title)}</span></a></li>`)
              .join('') +
            (hits.length > shown.length ? `<li><span class="tree-item faint">${hits.length - shown.length} more matches…</span></li>` : '');
    });
  }
}

function initNotes() {
  const filter = document.getElementById('nb-filter') as HTMLInputElement | null;
  const emptyFilter = document.getElementById('nb-filter-empty');
  const notesPanel = document.getElementById('nb-panel-notes');
  if (!filter || !emptyFilter || !notesPanel) return;

  type TabId = 'notes' | 'highlights' | 'bookmarks' | 'cards';
  const TABS: TabId[] = ['notes', 'highlights', 'bookmarks', 'cards'];
  const tabBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-nb-tab]')];
  const panels: Record<TabId, HTMLElement> = {
    notes: notesPanel,
    highlights: document.getElementById('nb-panel-highlights')!,
    bookmarks: document.getElementById('nb-panel-bookmarks')!,
    cards: document.getElementById('nb-panel-cards')!,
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

  const ENDPOINT: Record<string, string> = { note: '/api/notes', highlight: '/api/highlights', bookmark: '/api/bookmarks', card: '/api/cards' };
  const TAB_OF: Record<string, TabId> = { note: 'notes', highlight: 'highlights', bookmark: 'bookmarks', card: 'cards' };
  const TOP_ID: Record<string, string> = { note: 'nb-note-count', highlight: 'nb-hl-count', bookmark: 'nb-bm-count', card: 'nb-card-count' };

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
      toast('Deleted');
    } catch {
      toast('Could not delete', 'error');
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
  const filter = document.getElementById('prob-filter') as HTMLInputElement | null;
  if (!filter) return;
  const statusBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-prob-status]')];
  const groups = [...document.querySelectorAll<HTMLElement>('.prob-group')];
  const countEl = document.getElementById('prob-count');
  const empty = document.getElementById('prob-empty');
  const total = document.querySelectorAll('li.prob-item').length;
  let status = '';

  function apply() {
    const q = (filter?.value ?? '').trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const g of groups) {
      const items = [...g.querySelectorAll<HTMLLIElement>('li.prob-item')];
      let gShown = 0;
      for (const li of items) {
        const d = li.dataset;
        const matchQ = !terms.length || terms.every((t) => d.title!.includes(t));
        const matchS = !status || (status === 'due' ? d.due === '1' : d.status === status);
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
    if (countEl) countEl.textContent = `${shown} of ${total}`;
    if (empty) empty.hidden = shown > 0;
    for (const b of statusBtns) b.setAttribute('aria-pressed', String(b.dataset.probStatus === status));
  }

  filter.addEventListener('input', apply);
  statusBtns.forEach((b) =>
    b.addEventListener('click', () => {
      status = b.dataset.probStatus!;
      apply();
    }),
  );
  document.getElementById('prob-clear')?.addEventListener('click', () => {
    filter.value = '';
    status = '';
    apply();
  });
  const rand = document.getElementById('prob-random') as HTMLButtonElement | null;
  rand?.addEventListener('click', () => {
    const ids = JSON.parse(rand.dataset.ids ?? '[]') as string[];
    if (ids.length) location.href = `/problems/${ids[Math.floor(Math.random() * ids.length)]}`;
  });
}

function initSearch() {
  const source = document.querySelector<HTMLSelectElement>('.search-form select[name="source"]');
  source?.addEventListener('change', () => source.form?.submit());
}
