const { contextBridge, ipcRenderer } = require('electron');

const VALID_THEMES = new Set(['light', 'dark', 'sepia', 'system']);

function normalizeTheme(theme) {
  return typeof theme === 'string' && VALID_THEMES.has(theme) ? theme : null;
}

const learnDesktop = Object.freeze({
  isDesktop: true,
  platform: process.platform,
  setTheme(theme) {
    const clean = normalizeTheme(theme);
    if (!clean) return;
    ipcRenderer.send('learn:set-theme', clean);
  },
  openExternal(url) {
    if (typeof url !== 'string' || !url.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid URL' });
    }
    return ipcRenderer.invoke('learn:open-external', url);
  },
  getServerInfo() {
    return ipcRenderer.invoke('learn:get-server-info');
  },
  navigate(targetPath) {
    if (typeof targetPath !== 'string' || !targetPath.startsWith('/')) {
      return Promise.resolve({ ok: false, error: 'Path must start with /' });
    }
    return ipcRenderer.invoke('learn:navigate', targetPath);
  },
  getVersion() {
    return ipcRenderer.invoke('learn:get-version');
  },
  checkForUpdates() {
    return ipcRenderer.invoke('learn:check-updates');
  },
  installUpdate() {
    return ipcRenderer.invoke('learn:install-update');
  },
  onUpdateState(callback) {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('learn:update-state', handler);
    return () => ipcRenderer.removeListener('learn:update-state', handler);
  },
});

contextBridge.exposeInMainWorld('learnDesktop', learnDesktop);

// Mark document as desktop app and keep Win11 titlebar theme synced with `.topbar` (`data-theme`).
// Explicit `window.learnDesktop.setTheme('sepia')` remains supported if a caller opts into a sepia titlebar.
let lastSyncedTheme = null;
function syncThemeFromDom() {
  const root = document.documentElement;
  if (!root) return;
  if (root.dataset.desktopApp !== '1') {
    root.dataset.desktopApp = '1';
  }
  if (root.spellcheck !== false) {
    root.spellcheck = false;
  }
  const clean = normalizeTheme(root.dataset.theme);
  if (clean && clean !== lastSyncedTheme) {
    lastSyncedTheme = clean;
    ipcRenderer.send('learn:set-theme', clean);
  }
}

if (typeof document !== 'undefined') {
  const startObserver = () => {
    syncThemeFromDom();
    if (!document.documentElement) return;
    const observer = new MutationObserver(() => syncThemeFromDom());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    document.addEventListener(
      'focusin',
      (e) => {
        const el = e.target;
        if (el && typeof el === 'object' && 'spellcheck' in el && el.spellcheck !== false) {
          el.spellcheck = false;
        }
      },
      true,
    );
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  } else {
    startObserver();
  }
}
