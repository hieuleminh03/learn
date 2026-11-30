import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import { ServerManager } from './server-manager.mjs';
import { DesktopUpdater } from './updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_PORT = Number(process.env.LEARN_PORT) || 4321;
const LOCAL_URL_ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const CLOUD_URL_ORIGIN = process.env.LEARN_CLOUD_URL || 'https://lib.hieuleminh.com';
const ALLOWED_LOCAL_ORIGINS = new Set([
  `http://127.0.0.1:${APP_PORT}`,
  `http://localhost:${APP_PORT}`,
  CLOUD_URL_ORIGIN,
]);

const THEMES = {
  light: { color: '#fbfbfc', symbolColor: '#18181b' },
  dark: { color: '#0d0e10', symbolColor: '#f2f4f7' },
  sepia: { color: '#f6f1e7', symbolColor: '#2a241c' },
};

const TITLEBAR_HEIGHT = 48;
const ZOOM_MIN = 0.7;
const ZOOM_MAX = 1.6;
const ZOOM_STEP = 0.1;

const args = process.argv.slice(1);
const IS_SMOKE_TEST = args.includes('--smoke-test');
const FORCE_LOCAL = args.includes('--local') || IS_SMOKE_TEST;
const IS_DEV = args.includes('--dev') || (!app.isPackaged && !IS_SMOKE_TEST);
const SMOKE_OUT_ARG = args.find((a) => a.startsWith('--smoke-out='));
const SMOKE_OUT_PATH = SMOKE_OUT_ARG ? SMOKE_OUT_ARG.slice('--smoke-out='.length) : null;

const STATE_DIR = path.join(app.getPath('appData'), 'learn-desktop');
const STATE_PATH = path.join(STATE_DIR, 'window-state.json');

const ASSETS_DIR = path.join(__dirname, 'assets');
const SPLASH_PATH = path.join(__dirname, 'splash.html');
const PRELOAD_PATH = path.join(__dirname, 'preload.mjs');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let saveStateTimer = null;
let serverManager = null;
let updater = null;
let hasAutoCheckedUpdate = false;
let windowState = loadWindowState();
let pendingDeepLinkPath = extractDeepLinkPath(process.argv);

function defaultTheme() {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function resolveThemeName(theme) {
  if (theme === 'light' || theme === 'dark' || theme === 'sepia') return theme;
  return defaultTheme();
}

function clampZoom(z) {
  if (typeof z !== 'number' || Number.isNaN(z)) return 1;
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 100) / 100;
}

function activeOrigin() {
  if (FORCE_LOCAL) return LOCAL_URL_ORIGIN;
  return windowState.targetMode === 'local' ? LOCAL_URL_ORIGIN : CLOUD_URL_ORIGIN;
}

function isCloudMode() {
  return activeOrigin() === CLOUD_URL_ORIGIN;
}

function loadWindowState() {
  const fallback = {
    width: 1360,
    height: 880,
    x: undefined,
    y: undefined,
    isMaximized: false,
    theme: defaultTheme(),
    zoomFactor: 1,
    targetMode: 'cloud',
    dismissedUpdateVersion: null,
  };
  try {
    if (!fs.existsSync(STATE_PATH)) return fallback;
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return {
      width: typeof raw.width === 'number' && raw.width >= 600 ? Math.round(raw.width) : fallback.width,
      height: typeof raw.height === 'number' && raw.height >= 450 ? Math.round(raw.height) : fallback.height,
      x: typeof raw.x === 'number' ? Math.round(raw.x) : undefined,
      y: typeof raw.y === 'number' ? Math.round(raw.y) : undefined,
      isMaximized: Boolean(raw.isMaximized),
      theme: resolveThemeName(raw.theme),
      zoomFactor: clampZoom(raw.zoomFactor ?? 1),
      targetMode: raw.targetMode === 'local' ? 'local' : 'cloud',
      dismissedUpdateVersion: typeof raw.dismissedUpdateVersion === 'string' ? raw.dismissedUpdateVersion : null,
    };
  } catch {
    return fallback;
  }
}

function saveWindowStateImmediate() {
  if (IS_SMOKE_TEST) return;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_PATH, JSON.stringify(windowState, null, 2), 'utf8');
  } catch {
    // never fail app due to state persistence error
  }
}

function scheduleSaveWindowState() {
  if (IS_SMOKE_TEST) return;
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveStateTimer = null;
    saveWindowStateImmediate();
  }, 250);
}

function isBoundsVisible(bounds) {
  if (typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return false;
  const displays = screen.getAllDisplays();
  return displays.some((d) => {
    const wa = d.workArea;
    const overlapW = Math.min(bounds.x + bounds.width, wa.x + wa.width) - Math.max(bounds.x, wa.x);
    const overlapH = Math.min(bounds.y + bounds.height, wa.y + wa.height) - Math.max(bounds.y, wa.y);
    return overlapW >= 120 && overlapH >= 80;
  });
}

function parseDeepLink(raw) {
  if (typeof raw !== 'string' || (!raw.startsWith('lib://') && !raw.startsWith('kern://') && !raw.startsWith('learn://'))) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'lib:' && u.protocol !== 'kern:' && u.protocol !== 'learn:') return null;
    const hostPart = u.hostname ? `/${u.hostname}` : '';
    const pathPart = u.pathname && u.pathname !== '/' ? u.pathname : '';
    const combined = `${hostPart}${pathPart}` || '/';
    const normalized = combined.replace(/\/{2,}/g, '/');
    if (!normalized.startsWith('/')) return null;
    return `${normalized}${u.search || ''}${u.hash || ''}`;
  } catch {
    return null;
  }
}

function extractDeepLinkPath(argv) {
  for (const arg of argv) {
    if (typeof arg === 'string' && (arg.startsWith('lib://') || arg.startsWith('kern://') || arg.startsWith('learn://'))) {
      const parsed = parseDeepLink(arg);
      if (parsed) return parsed;
    }
  }
  return null;
}

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isLocalAppUrl(raw) {
  try {
    const u = new URL(raw);
    return ALLOWED_LOCAL_ORIGINS.has(u.origin);
  } catch {
    return false;
  }
}

function isTrustedIpcSender(event) {
  const url = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
  if (!url) return false;
  if (isLocalAppUrl(url)) return true;
  const splashFileUrl = pathToFileURL(SPLASH_PATH).href;
  return url.startsWith(splashFileUrl);
}

function sanitizeLocalPath(targetPath) {
  if (typeof targetPath !== 'string') return null;
  const trimmed = targetPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null;
  }
  try {
    const origin = activeOrigin();
    const resolved = new URL(trimmed, origin);
    if (resolved.origin !== origin) return null;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
}

function applyThemeToWindow(themeInput) {
  const theme = resolveThemeName(themeInput);
  const spec = THEMES[theme];
  windowState.theme = theme;
  saveWindowStateImmediate();

  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setBackgroundColor(spec.color);
    } catch {
      // ignore if unsupported
    }
    if (process.platform === 'win32') {
      try {
        mainWindow.setTitleBarOverlay({
          color: spec.color,
          symbolColor: spec.symbolColor,
          height: TITLEBAR_HEIGHT,
        });
      } catch {
        // ignore if unsupported
      }
    }
  }
}

function loadAssetImage(filename) {
  const p = path.join(ASSETS_DIR, filename);
  if (!fs.existsSync(p)) return nativeImage.createEmpty();
  return nativeImage.createFromPath(p);
}

function showAndFocusWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function navigateToPath(targetPath) {
  const clean = sanitizeLocalPath(targetPath) || '/';
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const targetUrl = `${activeOrigin()}${clean}`;
  mainWindow.loadURL(targetUrl).catch(() => {});
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const cloud = isCloudMode();
  const info = serverManager?.getInfo();
  const statusLabel = cloud
    ? `Source: Cloud (lib.hieuleminh.com)`
    : info?.healthy
      ? `Server: Local (${info.mode === 'managed' ? `managed · PID ${info.pid}` : 'external'})`
      : info?.mode === 'starting'
        ? 'Server: Starting…'
        : 'Server: Offline';

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Lib',
      click: () => showAndFocusWindow(),
    },
    {
      label: 'Sync & Pair Phone (/sync)',
      click: () => {
        showAndFocusWindow();
        navigateToPath('/sync');
      },
    },
    {
      label: 'Open in Browser',
      click: () => {
        shell.openExternal(activeOrigin()).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: statusLabel,
      enabled: false,
    },
    {
      label: cloud ? 'Switch to Local PC (127.0.0.1:4321)' : 'Switch to Cloud (lib.hieuleminh.com)',
      click: async () => {
        windowState.targetMode = cloud ? 'local' : 'cloud';
        saveWindowStateImmediate();
        updateTrayMenu();
        showAndFocusWindow();
        await bootAppContent('/');
      },
    },
    ...(!cloud
      ? [
          {
            label: info?.mode === 'managed' ? 'Restart Local Server' : 'Reconnect / Start Local Server',
            click: async () => {
              if (!serverManager) return;
              const res = await serverManager.restart();
              updateTrayMenu();
              if (res.healthy && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.reload();
              }
            },
          },
        ]
      : []),
    { type: 'separator' },
    (() => {
      const u = updater?.getState();
      if (u?.status === 'downloading') {
        const pct = Math.round((u.progress || 0) * 100);
        return { label: `Downloading v${u.latest?.version || ''} (${pct}%)…`, enabled: false };
      }
      if (u?.status === 'applying') {
        return { label: 'Installing update…', enabled: false };
      }
      if (u?.status === 'ready' && u.latest?.version) {
        return {
          label: `Restart to Apply Update (v${u.latest.version})`,
          click: () => {
            showAndFocusWindow();
            void updater?.downloadAndInstall(u.latest);
          },
        };
      }
      if (u?.status === 'available' && u.latest?.version) {
        return {
          label: `Update available: v${u.latest.version}`,
          click: () => {
            showAndFocusWindow();
            void updater?.downloadAndInstall(u.latest);
          },
        };
      }
      return {
        label: `Check for Updates (v${app.getVersion()})…`,
        click: () => {
          showAndFocusWindow();
          void updater?.check({ silent: false });
        },
      };
    })(),
    { type: 'separator' },
    {
      label: 'Quit Lib',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  if (IS_SMOKE_TEST) return;
  const icon = loadAssetImage('tray-32.png');
  const fallbackIcon = icon.isEmpty() ? loadAssetImage('learn.ico') : icon;
  tray = new Tray(fallbackIcon);
  tray.setToolTip('Lib — Personal Study Library');
  tray.on('click', () => showAndFocusWindow());
  tray.on('double-click', () => showAndFocusWindow());
  updateTrayMenu();
}

function applyZoom(deltaOrReset) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  const next =
    deltaOrReset === 0
      ? 1
      : clampZoom(wc.getZoomFactor() + deltaOrReset);
  wc.setZoomFactor(next);
  windowState.zoomFactor = next;
  scheduleSaveWindowState();
}

function attachContextMenu(win) {
  win.webContents.on('context-menu', (_event, params) => {
    const template = [];
    const wc = win.webContents;

    if (params.isEditable) {
      template.push(
        { role: 'undo', enabled: params.editFlags.canUndo },
        { role: 'redo', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
      );
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      template.push({ role: 'copy' });
    }

    if (params.linkURL && isSafeHttpUrl(params.linkURL)) {
      if (template.length > 0) template.push({ type: 'separator' });
      template.push(
        {
          label: 'Open Link in Default Browser',
          click: () => shell.openExternal(params.linkURL).catch(() => {}),
        },
        {
          label: 'Copy Link Address',
          click: () => clipboard.writeText(params.linkURL),
        },
      );
    }

    if (template.length > 0) template.push({ type: 'separator' });
    template.push(
      {
        label: 'Back',
        enabled: wc.navigationHistory.canGoBack(),
        click: () => wc.navigationHistory.goBack(),
      },
      {
        label: 'Forward',
        enabled: wc.navigationHistory.canGoForward(),
        click: () => wc.navigationHistory.goForward(),
      },
      {
        label: 'Reload',
        click: () => wc.reload(),
      },
    );

    if (IS_DEV) {
      template.push(
        { type: 'separator' },
        {
          label: 'Inspect Element',
          click: () => wc.inspectElement(params.x, params.y),
        },
      );
    }

    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: win });
  });
}

function createWindow() {
  const theme = resolveThemeName(windowState.theme);
  const spec = THEMES[theme];
  const validPos = isBoundsVisible(windowState);

  const winOptions = {
    title: 'Lib',
    width: windowState.width,
    height: windowState.height,
    minWidth: 520,
    minHeight: 420,
    show: false,
    paintWhenInitiallyHidden: IS_SMOKE_TEST,
    backgroundColor: spec.color,
    icon: path.join(ASSETS_DIR, 'learn.ico'),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: spec.color,
      symbolColor: spec.symbolColor,
      height: TITLEBAR_HEIGHT,
    },
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      backgroundThrottling: !IS_SMOKE_TEST,
      devTools: IS_DEV,
    },
  };

  if (validPos) {
    winOptions.x = windowState.x;
    winOptions.y = windowState.y;
  }

  mainWindow = new BrowserWindow(winOptions);
  mainWindow.setMenuBarVisibility(false);

  // Restore saved zoom factor on every navigation
  mainWindow.webContents.on('dom-ready', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.setZoomFactor(windowState.zoomFactor);
    }
  });

  // External link security & OS default browser delegation
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocalAppUrl(url)) {
      mainWindow.loadURL(url).catch(() => {});
      return { action: 'deny' };
    }
    if (isSafeHttpUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isLocalAppUrl(url)) return;
    const splashFileUrl = pathToFileURL(SPLASH_PATH).href;
    if (url.startsWith(splashFileUrl)) return;
    event.preventDefault();
    if (isSafeHttpUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
  });

  // Mouse Back/Forward buttons on Windows
  mainWindow.on('app-command', (_event, cmd) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const history = mainWindow.webContents.navigationHistory;
    if (cmd === 'browser-backward' && history.canGoBack()) {
      history.goBack();
    } else if (cmd === 'browser-forward' && history.canGoForward()) {
      history.goForward();
    }
  });

  // Keyboard navigation, reload, and zoom shortcuts
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const wc = mainWindow.webContents;
    const history = wc.navigationHistory;

    if (input.alt && !input.control && !input.meta && !input.shift) {
      if (input.key === 'ArrowLeft' && history.canGoBack()) {
        event.preventDefault();
        history.goBack();
        return;
      }
      if (input.key === 'ArrowRight' && history.canGoForward()) {
        event.preventDefault();
        history.goForward();
        return;
      }
    }

    if (input.key === 'F5' && !input.alt && !input.meta) {
      event.preventDefault();
      if (input.control || input.shift) wc.reloadIgnoringCache();
      else wc.reload();
      return;
    }

    if (input.control && !input.alt && !input.meta) {
      const k = input.key.toLowerCase();
      if (k === 'r') {
        event.preventDefault();
        if (input.shift) wc.reloadIgnoringCache();
        else wc.reload();
        return;
      }
      if (k === '=' || k === '+') {
        event.preventDefault();
        applyZoom(+ZOOM_STEP);
        return;
      }
      if (k === '-' || k === '_') {
        event.preventDefault();
        applyZoom(-ZOOM_STEP);
        return;
      }
      if (k === '0') {
        event.preventDefault();
        applyZoom(0);
        return;
      }
      if (IS_DEV && input.shift && k === 'i') {
        event.preventDefault();
        wc.toggleDevTools();
      }
    }
  });

  attachContextMenu(mainWindow);

  // Persist window bounds cleanly
  const recordBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const isMax = mainWindow.isMaximized();
    windowState.isMaximized = isMax;
    if (!isMax && !mainWindow.isMinimized()) {
      const b = mainWindow.getBounds();
      windowState.x = b.x;
      windowState.y = b.y;
      windowState.width = b.width;
      windowState.height = b.height;
    }
    scheduleSaveWindowState();
  };

  mainWindow.on('resize', recordBounds);
  mainWindow.on('move', recordBounds);
  mainWindow.on('maximize', recordBounds);
  mainWindow.on('unmaximize', recordBounds);

  // Hide to tray on close so local sync server keeps serving Samsung A14 5G
  mainWindow.on('close', (event) => {
    recordBounds();
    saveWindowStateImmediate();
    if (!isQuitting && !IS_SMOKE_TEST) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  // Zero-flash reveal
  let revealed = false;
  const revealWindow = () => {
    if (revealed || IS_SMOKE_TEST || !mainWindow || mainWindow.isDestroyed()) return;
    revealed = true;
    if (windowState.isMaximized) {
      mainWindow.maximize();
    }
    mainWindow.show();
  };

  mainWindow.once('ready-to-show', revealWindow);
  setTimeout(revealWindow, 700);

  return mainWindow;
}

function registerIpcHandlers() {
  ipcMain.on('learn:set-theme', (event, theme) => {
    if (!isTrustedIpcSender(event)) return;
    applyThemeToWindow(theme);
  });

  ipcMain.handle('learn:open-external', async (event, url) => {
    if (!isTrustedIpcSender(event)) {
      return { ok: false, error: 'Untrusted sender' };
    }
    if (!isSafeHttpUrl(url)) {
      return { ok: false, error: 'Only http(s) URLs are allowed' };
    }
    await shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle('learn:get-server-info', (event) => {
    if (!isTrustedIpcSender(event)) {
      return null;
    }
    return serverManager?.getInfo() ?? null;
  });

  ipcMain.handle('learn:navigate', async (event, targetPath) => {
    if (!isTrustedIpcSender(event)) {
      return { ok: false, error: 'Untrusted sender' };
    }
    const clean = sanitizeLocalPath(targetPath);
    if (!clean) {
      return { ok: false, error: 'Invalid local path' };
    }
    if (!isCloudMode() && serverManager && !serverManager.getInfo().healthy) {
      await serverManager.ensureRunning();
    }
    navigateToPath(clean);
    return { ok: true, path: clean };
  });

  ipcMain.handle('learn:get-version', (event) => {
    if (!isTrustedIpcSender(event)) return null;
    return {
      version: app.getVersion(),
      packaged: app.isPackaged,
      updateState: updater?.getState() ?? null,
    };
  });

  ipcMain.handle('learn:check-updates', async (event) => {
    if (!isTrustedIpcSender(event)) return { ok: false, error: 'Untrusted sender' };
    if (!updater) return { ok: false, error: 'Updater unavailable' };
    return await updater.check({ silent: false });
  });

  ipcMain.handle('learn:install-update', async (event) => {
    if (!isTrustedIpcSender(event)) return { ok: false, error: 'Untrusted sender' };
    if (!updater) return { ok: false, error: 'Updater unavailable' };
    return await updater.downloadAndInstall();
  });
}

async function bootAppContent(initialPath = '/') {
  const cleanInitial = sanitizeLocalPath(initialPath) || '/';

  if (isCloudMode()) {
    try {
      await mainWindow.loadURL(`${CLOUD_URL_ORIGIN}${cleanInitial}`);
      updateTrayMenu();
      return { url: CLOUD_URL_ORIGIN, mode: 'cloud', healthy: true, port: 443 };
    } catch {
      // Offline on desktop? Fall through cleanly to local server so study never stops!
    }
  }

  const startPromise = serverManager.ensureRunning();

  // Only show splash screen if server takes >300ms to respond
  const raceResult = await Promise.race([
    startPromise.then((info) => ({ type: 'ready', info })),
    new Promise((resolve) => setTimeout(() => resolve({ type: 'slow' }), 300)),
  ]);

  if (raceResult.type === 'ready' && raceResult.info.healthy) {
    await mainWindow.loadURL(`${LOCAL_URL_ORIGIN}${cleanInitial}`);
    return raceResult.info;
  }

  // Server still starting or errored: show zero-flash local splash screen
  const theme = resolveThemeName(windowState.theme);
  await mainWindow.loadFile(SPLASH_PATH, { query: { theme } });

  const finalInfo = await startPromise;
  if (finalInfo.healthy && mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`${LOCAL_URL_ORIGIN}${cleanInitial}`);
  }
  return finalInfo;
}

async function runSmokeTest() {
  const errors = [];
  const report = {
    ok: false,
    packaged: app.isPackaged,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    errors,
  };

  const writeReport = () => {
    const json = JSON.stringify(report, null, 2);
    console.log(json);
    if (SMOKE_OUT_PATH) {
      fs.mkdirSync(path.dirname(SMOKE_OUT_PATH), { recursive: true });
      fs.writeFileSync(SMOKE_OUT_PATH, json, 'utf8');
    }
  };

  try {
    const wc = mainWindow.webContents;
    wc.on('console-message', (ev, level, message) => {
      const msg = typeof ev?.message === 'string' ? ev.message : message;
      const isErr = ev?.level === 'error' || ev?.level === 3 || level >= 3;
      if (isErr && msg) errors.push(`console-error: ${msg}`);
    });
    wc.on('preload-error', (_e, preloadPath, err) => {
      errors.push(`preload-error (${preloadPath}): ${err?.message || String(err)}`);
    });
    wc.on('did-fail-load', (_e, code, desc, url) => {
      if (code !== -3) errors.push(`did-fail-load (${code} ${desc}): ${url}`);
    });

    const serverInfo = await bootAppContent('/');
    report.serverInfo = {
      url: serverInfo.url,
      mode: serverInfo.mode,
      healthy: serverInfo.healthy,
      port: serverInfo.port,
    };
    if (!serverInfo.healthy) {
      errors.push(`Server unhealthy: ${serverInfo.lastError || serverInfo.mode}`);
    }

    // Give preload DOMContentLoaded hook a beat to settle
    await new Promise((r) => setTimeout(r, 250));

    const checks = await wc.executeJavaScript(`
      (async () => {
        const api = window.learnDesktop;
        const hasApi = Boolean(api && typeof api === 'object');
        const info = hasApi ? await api.getServerInfo() : null;
        if (hasApi) {
          api.setTheme('light');
          api.setTheme('sepia');
          api.setTheme('dark');
        }
        return {
          title: document.title,
          url: location.href,
          hasApi,
          isDesktop: api?.isDesktop ?? null,
          platform: api?.platform ?? null,
          methods: hasApi ? Object.keys(api).sort() : [],
          desktopAppAttr: document.documentElement.dataset.desktopApp ?? null,
          docSpellcheck: document.documentElement.spellcheck,
          nodeIntegrationLeak: typeof window.require !== 'undefined' || typeof window.process !== 'undefined',
          ipcServerHealthy: Boolean(info?.healthy),
          ipcServerMode: info?.mode ?? null,
        };
      })()
    `);

    checks.sessionSpellcheckEnabled = wc.session.isSpellCheckerEnabled();
    report.checks = checks;
    if (!checks.hasApi) errors.push('window.learnDesktop is missing');
    if (checks.isDesktop !== true) errors.push('window.learnDesktop.isDesktop !== true');
    if (checks.nodeIntegrationLeak) errors.push('Security violation: Node globals leaked into renderer');
    if (!checks.ipcServerHealthy) errors.push('IPC getServerInfo() did not report healthy server');
    if (checks.desktopAppAttr !== '1') errors.push('html[data-desktop-app="1"] not set');
    if (checks.docSpellcheck !== false || checks.sessionSpellcheckEnabled !== false) {
      errors.push('Spellcheck was not disabled');
    }

    // Verify PDF rendering in Chromium 134 (catches pdfjs-dist ES2026 built-in regressions like Uint8Array.prototype.toHex)
    await wc.loadURL(`${LOCAL_URL_ORIGIN}/read/ostep/preface.pdf`);
    const pdfCheck = await wc.executeJavaScript(`
      (async () => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const errEl = document.querySelector('.pdfv-error');
          if (errEl) {
            return { ok: false, errorText: errEl.textContent?.trim() || 'pdfv-error' };
          }
          const canvas = document.querySelector('.pdfv canvas');
          const st = window.__learnPdfState;
          if (canvas && canvas.width > 0 && st && st.total > 0) {
            return { ok: true, pages: st.total, canvasWidth: canvas.width, canvasHeight: canvas.height };
          }
          await new Promise((r) => setTimeout(r, 150));
        }
        const errEl = document.querySelector('.pdfv-error');
        const pdfEl = document.querySelector('.pdfv');
        const canvas = document.querySelector('.pdfv canvas');
        return {
          ok: false,
          url: location.href,
          title: document.title,
          hasPdfEl: Boolean(pdfEl),
          dataTotal: pdfEl?.getAttribute('data-total') ?? null,
          canvasWidth: canvas ? canvas.width : null,
          hasLearnPdfState: Boolean(window.__learnPdfState),
          errorText: errEl ? errEl.textContent?.trim() : 'Timed out waiting for PDF canvas render',
        };
      })()
    `);
    report.pdfCheck = pdfCheck;
    if (!pdfCheck?.ok) {
      errors.push(`PDF viewer failed on /read/ostep/preface.pdf: ${pdfCheck?.errorText || 'unknown'}`);
    }

    const sidebarCheck = await wc.executeJavaScript(`
      (() => {
        const nav = document.querySelector('.reader-nav');
        if (!nav || typeof window.__setNavSidebar !== 'function') {
          return { ok: false, reason: 'missing .reader-nav or __setNavSidebar' };
        }
        window.__setNavSidebar('max');
        const maxW = Math.round(nav.getBoundingClientRect().width);
        const maxWrap = document.documentElement.dataset.navWrap || null;
        window.__setNavSidebar('custom', 380);
        const customW = Math.round(nav.getBoundingClientRect().width);
        window.__setNavSidebar('min');
        const minW = Math.round(nav.getBoundingClientRect().width);
        window.__setNavSidebar('normal');
        const normW = Math.round(nav.getBoundingClientRect().width);
        return {
          ok: maxW >= 420 && maxWrap === '1' && customW === 380 && minW === 0 && normW === 268,
          maxW,
          maxWrap,
          customW,
          minW,
          normW,
          hasResizer: Boolean(document.querySelector('[data-nav-resizer]')),
          modeButtons: document.querySelectorAll('.reader-nav [data-nav-mode-btn]').length,
        };
      })()
    `);
    report.sidebarCheck = sidebarCheck;
    if (!sidebarCheck?.ok) {
      errors.push(`Sidebar resize check failed: ${JSON.stringify(sidebarCheck)}`);
    }

    report.ok = errors.length === 0;
  } catch (err) {
    errors.push(`smoke-exception: ${err?.stack || err?.message || String(err)}`);
    report.ok = false;
  }

  writeReport();
  isQuitting = true;
  if (serverManager) {
    await serverManager.stopManaged();
  }
  app.exit(report.ok ? 0 : 1);
}

// Single-instance lock (skipped during isolated smoke tests)
if (!IS_SMOKE_TEST) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_event, argv) => {
      showAndFocusWindow();
      const dlPath = extractDeepLinkPath(argv);
      if (dlPath) {
        navigateToPath(dlPath);
      }
    });
  }
}

app.setAppUserModelId('com.hieule.learn.desktop');

app.whenReady().then(async () => {
  try {
    session.defaultSession.setSpellCheckerEnabled(false);
  } catch {
    // non-fatal
  }

  if (!IS_SMOKE_TEST && process.platform === 'win32') {
    try {
      app.setAsDefaultProtocolClient('lib');
      app.setAsDefaultProtocolClient('learn');
    } catch {
      // non-fatal
    }
  }

  Menu.setApplicationMenu(null);

  serverManager = new ServerManager({ port: APP_PORT, bindHost: '0.0.0.0', probeHost: '127.0.0.1' });
  serverManager.on('status', () => updateTrayMenu());

  updater = new DesktopUpdater({
    cloudOrigin: CLOUD_URL_ORIGIN,
    stateDir: STATE_DIR,
    getWindow: () => mainWindow,
    getDismissedVersion: () => windowState.dismissedUpdateVersion,
    setDismissedVersion: (v) => {
      windowState.dismissedUpdateVersion = v;
      saveWindowStateImmediate();
    },
    onStateChange: (st) => {
      updateTrayMenu();
      if (mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.webContents.send('learn:update-state', st);
        } catch {}
      }
    },
    quitForInstall: () => {
      isQuitting = true;
      app.quit();
    },
  });

  registerIpcHandlers();
  createWindow();
  createTray();

  if (IS_SMOKE_TEST) {
    await runSmokeTest();
    return;
  }

  // Re-check once right after signing in from /pair -> /
  mainWindow.webContents.on('did-navigate', (_e, url) => {
    if (hasAutoCheckedUpdate || !isCloudMode()) return;
    if (url.startsWith(CLOUD_URL_ORIGIN) && !url.includes('/pair')) {
      hasAutoCheckedUpdate = true;
      setTimeout(() => {
        void updater?.check({ silent: true });
      }, 4000);
    }
  });

  const initial = pendingDeepLinkPath || '/';
  pendingDeepLinkPath = null;
  await bootAppContent(initial);

  // Silent background check at startup if already signed in, plus every 2 hours while running in tray
  const runSilentUpdateCheck = () => {
    if (!isCloudMode() || !mainWindow || mainWindow.isDestroyed()) return;
    const cur = mainWindow.webContents.getURL();
    if (cur.startsWith(CLOUD_URL_ORIGIN) && !cur.includes('/pair')) {
      hasAutoCheckedUpdate = true;
      void updater?.check({ silent: true });
    }
  };
  setTimeout(() => {
    if (!hasAutoCheckedUpdate) runSilentUpdateCheck();
  }, 6000);
  setInterval(runSilentUpdateCheck, 2 * 60 * 60 * 1000).unref();
});

app.on('window-all-closed', () => {
  // Keep running in system tray on Windows unless explicitly quitting
  if (isQuitting || IS_SMOKE_TEST) {
    app.quit();
  }
});

let quitCleanupStarted = false;
app.on('before-quit', (event) => {
  isQuitting = true;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  if (!IS_SMOKE_TEST) {
    updater?.applyStagedOnQuit({ relaunch: false });
  }
  if (!quitCleanupStarted && serverManager?.getInfo()?.managed) {
    quitCleanupStarted = true;
    event.preventDefault();
    serverManager
      .stopManaged()
      .catch(() => {})
      .finally(() => app.exit(0));
  }
});
