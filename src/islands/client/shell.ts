// Global behaviour: theme & native Electron/Android bridges, sync-client indicator, route bar, nav, shortcuts.
import { overlayOpen, plainKey } from './keys';
import { learnSync, type LearnSyncClient, type SyncClientStatus } from './sync-client';
import { toast } from './toast';

type Pref = 'system' | 'light' | 'dark';

export interface LearnDesktopBridge {
  isDesktop?: boolean;
  platform?: string;
  setTheme?: (theme: 'light' | 'dark' | 'sepia') => void;
  openExternal?: (url: string) => void;
  getServerInfo?: () => Promise<unknown>;
  navigate?: (path: string) => void;
}

export interface LearnAndroidBridge {
  isAndroidApp?: () => boolean;
  setStatusBar?: (isDark: boolean, bgHex: string) => void;
  haptic?: (kind?: string) => void;
  openServerSettings?: () => void;
  getActiveEndpoint?: () => string;
  isOfflineMode?: () => boolean;
  getBearerToken?: () => string;
  reconnect?: () => void;
}

declare global {
  interface Window {
    __setTheme?: (p: Pref) => void;
    __setReader?: (k: string, v: string) => void;
    learnDesktop?: LearnDesktopBridge;
    learnAndroid?: LearnAndroidBridge;
    learnSync?: LearnSyncClient;
  }
}

const root = document.documentElement;
const NEXT: Record<Pref, Pref> = { system: 'light', light: 'dark', dark: 'system' };
const LABEL: Record<Pref, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };

export function haptic(kind: 'tick' | 'medium' | 'confirm' | 'reject' | 'heavy' = 'tick'): void {
  try {
    window.learnAndroid?.haptic?.(kind);
  } catch {}
}

// ---------- Native Desktop & Android Shell Bridges ----------

function syncNativeChrome() {
  const resolved = root.dataset.theme === 'dark' ? 'dark' : 'light';
  const bgHex = resolved === 'dark' ? '#0d0e10' : '#fbfbfc';

  if (window.learnDesktop) {
    root.dataset.desktopApp = '1';
    try {
      window.learnDesktop.setTheme?.(resolved);
    } catch {}
  }
  if (window.learnAndroid) {
    root.dataset.androidApp = '1';
    try {
      window.learnAndroid.setStatusBar?.(resolved === 'dark', bgHex);
    } catch {}
  }
}

function syncThemeButton() {
  const pref = (root.dataset.themePref as Pref) ?? 'system';
  document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]').forEach((b) => {
    b.setAttribute('aria-label', `${LABEL[pref]} (click to change)`);
    b.title = LABEL[pref];
  });
  syncNativeChrome();
}

syncThemeButton();
window.addEventListener('learn:theme', syncNativeChrome);

// ---------- Sync status dot + live due badge ----------

function paintSyncStatus(st: SyncClientStatus) {
  const normalized = !st.online ? 'offline' : st.state;
  document.querySelectorAll<HTMLElement>('[data-sync-dot]').forEach((dot) => {
    dot.dataset.sync = normalized;
  });
  const label = document.querySelector<HTMLElement>('[data-sync-label]');
  if (label) {
    if (normalized === 'offline') label.textContent = 'Offline';
    else if (normalized === 'syncing') label.textContent = 'Syncing';
    else if (st.pendingCount > 0) label.textContent = `${st.pendingCount} queued`;
    else if (normalized === 'error') label.textContent = 'Sync err';
    else label.textContent = 'Sync';
  }
  document.querySelectorAll<HTMLElement>('[data-sync-link]').forEach((a) => {
    a.title =
      normalized === 'offline'
        ? 'Offline — local cache active (g s)'
        : `Sync: ${normalized}${st.pendingCount ? ` (${st.pendingCount} pending)` : ''}${st.error ? ` — ${st.error}` : ''} (g s)`;
  });
}

learnSync.subscribe(paintSyncStatus);

// Update due badge dynamically when cards change locally or via SSE sync
async function refreshDueBadge() {
  try {
    const r = await learnSync.apiFetch('/api/cards?due=1');
    if (!r.ok) return;
    const data = (await r.json()) as unknown;
    const cardsDue = Array.isArray(data) ? data.length : 0;
    document.querySelectorAll<HTMLElement>('[data-due-badge]').forEach((el) => {
      const base = Number(el.dataset.baseProblems ?? 0) || 0;
      const total = base + cardsDue;
      el.hidden = total <= 0;
      if (total > 0) el.textContent = el.classList.contains('mobile-nav-badge') && total > 99 ? '99+' : String(total);
    });
  } catch {}
}
window.addEventListener('learn:cards-changed', () => void refreshDueBadge());
window.addEventListener('learn:sync-change', (e) => {
  const entity = (e as CustomEvent<{ entity?: string }>).detail?.entity;
  if (entity === 'cards' || entity === 'practice' || entity === 'all') void refreshDueBadge();
});

// ---------- Top route-loading hairline indicator ----------

const routeBar = document.getElementById('appRouteBar');
function startRouteBar() {
  if (!routeBar) return;
  routeBar.classList.remove('is-done');
  routeBar.classList.add('is-loading');
}
function stopRouteBar() {
  if (!routeBar) return;
  routeBar.classList.remove('is-loading');
  routeBar.classList.remove('is-done');
}
window.addEventListener('pageshow', stopRouteBar);

// ---------- Global click handlers ----------

document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('[data-theme-toggle]')) {
    haptic('tick');
    window.__setTheme?.(NEXT[(root.dataset.themePref as Pref) ?? 'system']);
    syncThemeButton();
    return;
  }
  if (t.closest('[data-palette-open]')) {
    haptic('tick');
    window.dispatchEvent(new CustomEvent('palette:open'));
    return;
  }
  if (t.closest('[data-menu-toggle]')) {
    haptic('tick');
    root.classList.toggle('nav-open');
    return;
  }
  if (t.closest('[data-sheet-close]')) {
    toggleSheet(false);
    return;
  }
  if (root.classList.contains('nav-open') && !t.closest('.mainnav, .reader-nav, [data-nav-toggle], [data-menu-toggle]')) {
    root.classList.remove('nav-open');
  }

  const copy = t.closest<HTMLButtonElement>('[data-copy]');
  if (copy) {
    const code = copy.closest('.codeblock')?.querySelector('pre')?.innerText ?? '';
    navigator.clipboard.writeText(code).then(
      () => {
        haptic('tick');
        copy.dataset.copied = '';
        const span = copy.querySelector('span');
        if (span) span.textContent = 'Copied';
        setTimeout(() => {
          delete copy.dataset.copied;
          if (span) span.textContent = 'Copy';
        }, 1500);
      },
      () => toast('Copy failed', 'error'),
    );
    return;
  }

  // Trigger route bar on normal same-origin link navigation
  if (!e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
    const a = t.closest<HTMLAnchorElement>('a[href]');
    if (a && !a.target && !a.hasAttribute('download')) {
      try {
        const u = new URL(a.href, location.href);
        if (u.origin === location.origin && (u.pathname !== location.pathname || u.search !== location.search)) {
          startRouteBar();
        }
      } catch {}
    }
  }
});

// ---------- Shortcuts sheet ----------

const sheet = document.getElementById('appShortcuts');
const sheetScrim = document.getElementById('appShortcutsScrim');
function toggleSheet(force?: boolean) {
  if (!sheet || !sheetScrim) return;
  const open = force ?? sheet.hidden === true;
  sheet.hidden = !open;
  sheetScrim.classList.toggle('is-open', open);
  if (open) {
    window.dispatchEvent(new CustomEvent('overlays:close', { detail: 'sheet' }));
    root.setAttribute('data-overlay', 'sheet');
    sheet.querySelector<HTMLElement>('button')?.focus();
  } else if (root.getAttribute('data-overlay') === 'sheet') {
    root.removeAttribute('data-overlay');
  }
}
sheetScrim?.addEventListener('click', () => toggleSheet(false));
window.addEventListener('palette:open', () => toggleSheet(false));
window.addEventListener('notes:toggle', () => toggleSheet(false));
window.addEventListener('overlays:close', (e) => {
  if ((e as CustomEvent<string>).detail !== 'sheet') toggleSheet(false);
});

// ---------- Keys ----------

const GO: Record<string, string> = {
  d: '/',
  l: '/library',
  v: '/review',
  r: '/paths',
  x: '/problems',
  p: '/papers',
  n: '/notes',
  s: '/sync',
};
let gAt = 0;

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('palette:open'));
    return;
  }
  if (e.key === 'Escape') {
    if (sheet && !sheet.hidden) toggleSheet(false);
    root.classList.remove('nav-open');
    return;
  }
  if (!plainKey(e) || e.defaultPrevented) return;
  if (overlayOpen() && root.getAttribute('data-overlay') !== 'sheet') return;
  if (e.key === '/' && !document.querySelector('.pdfv')) {
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('palette:open'));
  } else if (e.key === '?') {
    e.preventDefault();
    toggleSheet();
  } else if (e.key === 'g') {
    gAt = Date.now();
  } else if (gAt && Date.now() - gAt < 1200 && GO[e.key]) {
    gAt = 0;
    startRouteBar();
    location.href = GO[e.key]!;
  } else {
    gAt = 0;
  }
});
