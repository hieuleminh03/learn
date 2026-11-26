# Learn Desktop (Native Windows App)

Electron-based native Windows desktop shell for `learn` (same native engine as VS Code and Antigravity IDE).

## Features
- Frameless Windows 11 titlebar (`titleBarStyle: 'hidden'` + dynamic `titleBarOverlay` height `48px`) synced with `light`, `dark`, and `sepia` themes — zero white flash on launch.
- Managed local server lifecycle (`server-manager.mjs`): attaches to an already-running `127.0.0.1:4321` server, or spawns `node ../dist/server/entry.mjs` with `HOST=0.0.0.0`, `PORT=4321`, `LEARN_ALLOW_REMOTE=1` so mobile devices can sync over LAN/Tailscale. Logs to `../data/desktop-server.log`.
- Strict renderer security: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, narrow `window.learnDesktop` preload bridge (`preload.mjs`).
- Windows System Tray (closing the window keeps the local sync server alive in tray), single-instance lock, `learn://` deep links, persisted window bounds & zoom in `%APPDATA%\learn-desktop\window-state.json`.

## Build & Run
```powershell
cd desktop
npm install
# If npm allow-scripts skipped electron postinstall:
node node_modules/electron/install.js

# Run in dev mode
npm run dev

# Run automated smoke test
npm run smoke

# Package standalone native Windows executable (desktop/dist/win-unpacked/Learn.exe)
npm run build
```

> Note: `desktop/node_modules/` and `desktop/dist/` are excluded from Git via `.gitignore`.
