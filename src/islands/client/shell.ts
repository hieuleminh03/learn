// Global behaviour: theme, language & native bridges, sync-client indicator, BFCache re-sync, route bar, nav, shortcuts, context menu.
import { initContextMenu } from './context-menu';
import { applyDomI18n, getLang, L, setLang } from './i18n';
import { overlayOpen, plainKey } from './keys';
import { learnSync, type LearnSyncClient, type SyncClientStatus } from './sync-client';
import { toast } from './toast';

type Pref = 'system' | 'light' | 'dark';

export interface LearnDesktopUpdateState {
  status?: string;
  currentVersion?: string;
  latest?: { version?: string } | null;
  progress?: number;
  error?: string | null;
}

export interface LearnDesktopBridge {
  isDesktop?: boolean;
  platform?: string;
  setTheme?: (theme: 'light' | 'dark' | 'sepia') => void;
  openExternal?: (url: string) => void;
  getServerInfo?: () => Promise<unknown>;
  navigate?: (path: string) => void;
  getVersion?: () => Promise<{ version?: string; packaged?: boolean; updateState?: LearnDesktopUpdateState | null } | null>;
  checkForUpdates?: () => Promise<{ ok?: boolean; updateAvailable?: boolean; currentVersion?: string; error?: string }>;
  installUpdate?: () => Promise<{ ok?: boolean; error?: string }>;
  onUpdateState?: (cb: (state: LearnDesktopUpdateState) => void) => () => void;
}

export interface LearnAndroidBridge {
  isAndroidApp?: () => boolean;
  setStatusBar?: (isDark: boolean, bgHex: string) => void;
  setEditableFocus?: (editable: boolean) => void;
  haptic?: (kind?: string) => void;
  openServerSettings?: () => void;
  getActiveEndpoint?: () => string;
  isOfflineMode?: () => boolean;
  getBearerToken?: () => string;
  getAppVersion?: () => string;
  checkForUpdates?: () => void;
  reconnect?: () => void;
}

declare global {
  interface Window {
    __setTheme?: (p: Pref) => void;
    __setReader?: (k: string, v: string) => void;
    __setNavSidebar?: (
      mode: 'min' | 'normal' | 'max' | 'custom' | 'toggle',
      customPx?: number,
    ) => { mode: 'min' | 'normal' | 'max' | 'custom'; width: number };
    __setLang?: (l: 'en' | 'vi') => void;
    learnDesktop?: LearnDesktopBridge;
    learnAndroid?: LearnAndroidBridge;
    learnSync?: LearnSyncClient;
  }
}

const root = document.documentElement;
const NEXT: Record<Pref, Pref> = { system: 'light', light: 'dark', dark: 'system' };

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

function themeLabel(pref: Pref): string {
  const lang = getLang();
  if (pref === 'light') return L(lang, 'Theme: Light', 'Giao diện: Sáng');
  if (pref === 'dark') return L(lang, 'Theme: Dark', 'Giao diện: Tối');
  return L(lang, 'Theme: System', 'Giao diện: Hệ thống');
}

function syncThemeButton() {
  const lang = getLang();
  const pref = (root.dataset.themePref as Pref) ?? 'system';
  const label = themeLabel(pref);
  const aria = `${label} (${L(lang, 'click to change', 'nhấn để đổi')})`;
  document.querySelectorAll<HTMLButtonElement>('[data-theme-toggle]').forEach((b) => {
    b.setAttribute('aria-label', aria);
    b.title = label;
  });
  syncNativeChrome();
}

function syncLangButton() {
  const lang = getLang();
  const label = L(lang, 'Language: English (switch to Vietnamese)', 'Ngôn ngữ: Tiếng Việt (chuyển sang Tiếng Anh)');
  document.querySelectorAll<HTMLButtonElement>('[data-lang-toggle]').forEach((b) => {
    b.setAttribute('aria-label', label);
    b.title = label;
    b.dataset.activeLang = lang;
  });
}

// ---------- Sync status dot + live due badge ----------

function paintSyncStatus(st: SyncClientStatus) {
  const lang = getLang();
  const normalized = !st.online ? 'offline' : st.state;
  document.querySelectorAll<HTMLElement>('[data-sync-dot]').forEach((dot) => {
    dot.dataset.sync = normalized;
  });
  const label = document.querySelector<HTMLElement>('[data-sync-label]');
  if (label) {
    // Own live status text directly so generic `applyDomI18n` never clobbers offline/pending/error states.
    if (label.hasAttribute('data-i18n')) label.removeAttribute('data-i18n');
    if (normalized === 'offline') label.textContent = L(lang, 'Offline', 'Ngoại tuyến');
    else if (normalized === 'syncing') label.textContent = L(lang, 'Syncing', 'Đang đồng bộ');
    else if (st.pendingCount > 0) label.textContent = L(lang, `${st.pendingCount} queued`, `${st.pendingCount} chờ gửi`);
    else if (normalized === 'error') label.textContent = L(lang, 'Retry', 'Thử lại');
    else label.textContent = L(lang, 'Sync', 'Đồng bộ');
  }
  const titleText =
    normalized === 'offline'
      ? L(lang, 'Offline — local cache active (g s)', 'Ngoại tuyến — đang dùng bộ nhớ đệm (g s)')
      : normalized === 'syncing'
        ? L(lang, 'Syncing changes… (g s)', 'Đang đồng bộ dữ liệu… (g s)')
        : normalized === 'error'
          ? st.errorCode === 'auth'
            ? L(lang, 'Device needs sign-in — open Sync (g s)', 'Cần đăng nhập lại thiết bị — mở Đồng bộ (g s)')
            : L(lang, 'Sync issue — click to retry (g s)', 'Lỗi đồng bộ — nhấn để thử lại (g s)')
          : st.pendingCount > 0
            ? L(lang, `${st.pendingCount} pending changes (g s)`, `${st.pendingCount} thay đổi chờ gửi (g s)`)
            : L(lang, 'Synced — Sync & offline (g s)', 'Đã đồng bộ — Đồng bộ & ngoại tuyến (g s)');

  document.querySelectorAll<HTMLElement>('[data-sync-link]').forEach((a) => {
    a.title = titleText;
    a.setAttribute('aria-label', titleText);
    a.dataset.syncState = normalized;
  });
}

function syncAllChrome() {
  getLang();
  applyDomI18n();
  syncThemeButton();
  syncLangButton();
  paintSyncStatus(learnSync.getStatus());
}

syncAllChrome();
window.addEventListener('learn:theme', syncNativeChrome);
window.addEventListener('learn:lang', syncAllChrome);
window.addEventListener('storage', (e) => {
  if (e.key === 'lang') {
    const cur = getLang();
    syncAllChrome();
    window.dispatchEvent(new CustomEvent('learn:lang', { detail: { lang: cur } }));
  }
});

learnSync.subscribe(paintSyncStatus);
initContextMenu();

// ---------- Instant touch/hover link warm-up + BFCache language reconciliation ----------

const prefetchedUrls = new Map<string, number>();
const PREFETCH_COOLDOWN_MS = 16_000;

function warmRouteUrl(rawHref: string) {
  try {
    const u = new URL(rawHref, location.href);
    if (u.origin !== location.origin) return;
    if (u.pathname === location.pathname && u.search === location.search) return;
    if (
      u.pathname.startsWith('/api/') ||
      u.pathname.startsWith('/raw/') ||
      u.pathname === '/pair' ||
      u.pathname === '/sync'
    ) {
      return;
    }
    const key = u.href;
    const prev = prefetchedUrls.get(key) ?? 0;
    const now = Date.now();
    if (now - prev < PREFETCH_COOLDOWN_MS) return;
    prefetchedUrls.set(key, now);
    if (prefetchedUrls.size > 24) {
      const oldest = prefetchedUrls.keys().next().value;
      if (oldest) prefetchedUrls.delete(oldest);
    }
    navigator.serviceWorker?.controller?.postMessage({ type: 'WARM_PAGE', url: key });
  } catch {}
}

function maybeWarmFromEventTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return;
  const a = target.closest<HTMLAnchorElement>('a[href]');
  if (!a || a.target || a.hasAttribute('download') || a.hasAttribute('data-direct-ext') || a.hasAttribute('data-bugle-preview')) {
    return;
  }
  warmRouteUrl(a.href);
}

document.addEventListener('touchstart', (e) => maybeWarmFromEventTarget(e.target), { passive: true });
document.addEventListener('pointerdown', (e) => {
  if (e.button === 0) maybeWarmFromEventTarget(e.target);
}, { passive: true });

let hoverWarmTimer: ReturnType<typeof setTimeout> | null = null;
document.addEventListener(
  'mouseover',
  (e) => {
    if (!(e.target instanceof Element)) return;
    const a = e.target.closest<HTMLAnchorElement>('a[href]');
    if (!a || a.target || a.hasAttribute('download')) return;
    if (hoverWarmTimer) clearTimeout(hoverWarmTimer);
    hoverWarmTimer = setTimeout(() => warmRouteUrl(a.href), 65);
  },
  { passive: true },
);

window.addEventListener('pageshow', (ev) => {
  const prev = root.dataset.lang;
  const cur = getLang();
  syncAllChrome();
  if (ev.persisted || prev !== cur) {
    window.dispatchEvent(new CustomEvent('learn:lang', { detail: { lang: cur } }));
  }
});

// ---------- Global click handlers ----------

document.addEventListener('click', (e) => {
  const tEl = e.target as HTMLElement;
  if (tEl.closest('[data-theme-toggle]')) {
    haptic('tick');
    window.__setTheme?.(NEXT[(root.dataset.themePref as Pref) ?? 'system']);
    syncThemeButton();
    return;
  }
  if (tEl.closest('[data-lang-toggle]')) {
    haptic('tick');
    const next = getLang() === 'vi' ? 'en' : 'vi';
    setLang(next);
    toast(next === 'vi' ? 'Ngôn ngữ: Tiếng Việt' : 'Language: English');
    return;
  }
  if (tEl.closest('[data-ai-toggle]')) {
    haptic('tick');
    window.dispatchEvent(new CustomEvent('ai:toggle'));
    return;
  }
  if (tEl.closest('[data-palette-open]')) {
    haptic('tick');
    window.dispatchEvent(new CustomEvent('palette:open'));
    return;
  }
  if (tEl.closest('[data-menu-toggle]')) {
    haptic('tick');
    root.classList.toggle('nav-open');
    return;
  }
  if (tEl.closest('[data-sheet-close]')) {
    toggleSheet(false);
    return;
  }
  if (root.classList.contains('nav-open') && !tEl.closest('.mainnav, .reader-nav, [data-nav-toggle], [data-menu-toggle]')) {
    root.classList.remove('nav-open');
  }

  const copy = tEl.closest<HTMLButtonElement>('[data-copy]');
  if (copy) {
    const code = copy.closest('.codeblock')?.querySelector('pre')?.innerText ?? '';
    navigator.clipboard.writeText(code).then(
      () => {
        const lang = getLang();
        haptic('tick');
        copy.dataset.copied = '';
        const span = copy.querySelector('span');
        if (span) span.textContent = L(lang, 'Copied', 'Đã chép');
        setTimeout(() => {
          delete copy.dataset.copied;
          if (span) span.textContent = L(getLang(), 'Copy', 'Chép');
        }, 1500);
      },
      () => toast(L(getLang(), 'Copy failed', 'Không thể chép'), 'error'),
    );
    return;
  }

  // Intercept Bugle stories & external links inside reading surfaces to open in the Right Split-Pane Preview Drawer
  if (!e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
    const a = tEl.closest<HTMLAnchorElement>('a[href]');
    if (a && !a.hasAttribute('download') && !a.hasAttribute('data-direct-ext') && !a.closest('.ai-preview-head')) {
      try {
        const u = new URL(a.href, location.href);
        const isHttp = u.protocol === 'https:' || u.protocol === 'http:';
        const isBuglePreview = a.hasAttribute('data-bugle-preview');
        const isContentExternal =
          isHttp &&
          u.origin !== location.origin &&
          Boolean(a.closest('.doc-panel, .prose, .src-page, .pod, .hit, .nb-panel, .bugle-page, .ai-prose, .ai-sources'));
        if (isHttp && (isBuglePreview || isContentExternal)) {
          e.preventDefault();
          haptic('tick');
          window.dispatchEvent(
            new CustomEvent('preview:open', {
              detail: {
                url: u.href,
                title: a.dataset.previewTitle || a.textContent?.trim() || '',
                sourceName: a.dataset.previewSource || u.hostname.replace(/^www\./, ''),
                image: a.dataset.previewImage || '',
              },
            }),
          );
          return;
        }
        // Same-origin links use SW warm prefetch for instant native navigation (zero blur/transition lag).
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
  b: '/bugle',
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
  } else if (e.key === 'a') {
    if (root.dataset.guest === '1') return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('ai:toggle'));
  } else if (e.key === 'g') {
    gAt = Date.now();
  } else if (gAt && Date.now() - gAt < 1200 && GO[e.key]) {
    if (e.key === 's' && root.dataset.guest === '1') {
      gAt = 0;
      return;
    }
    gAt = 0;
    location.href = GO[e.key]!;
  } else {
    gAt = 0;
  }
});
