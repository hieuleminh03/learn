import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { app, dialog } from 'electron';

const execFileAsync = promisify(execFile);

/**
 * Strict MAJOR.MINOR.PATCH semver comparator. Returns >0 if a > b, <0 if a < b, 0 otherwise.
 */
export function compareSemver(a, b) {
  const parse = (v) => {
    if (typeof v !== 'string') return null;
    const m = v.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function fmtSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export class DesktopUpdater {
  constructor({ cloudOrigin, stateDir, getWindow, getDismissedVersion, setDismissedVersion, onStateChange, quitForInstall }) {
    this.cloudOrigin = cloudOrigin.replace(/\/+$/, '');
    this.stageRoot = path.join(stateDir || path.join(app.getPath('appData'), 'learn-desktop'), 'staged-update');
    this.getWindow = getWindow;
    this.getDismissedVersion = getDismissedVersion;
    this.setDismissedVersion = setDismissedVersion;
    this.onStateChange = onStateChange;
    this.quitForInstall = quitForInstall;
    this.spawnedApply = false;

    const staged = this._readValidStaged();
    this.state = {
      status: staged ? 'ready' : 'idle', // idle | checking | available | downloading | ready | applying | up-to-date | error
      currentVersion: app.getVersion(),
      latest: staged ? staged.info : null,
      progress: staged ? 1 : 0,
      error: null,
    };
    this.busy = false;
  }

  getState() {
    return { ...this.state };
  }

  _emit(patch) {
    this.state = { ...this.state, ...patch };
    try {
      this.onStateChange?.(this.getState());
    } catch {
      // ignore listener error
    }
  }

  _getSession() {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return null;
    return win.webContents.session;
  }

  _stagedMetaPath() {
    return path.join(this.stageRoot, 'staged.json');
  }

  _clearStaged() {
    try {
      fs.rmSync(this.stageRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }

  _readValidStaged() {
    try {
      const metaPath = this._stagedMetaPath();
      if (!fs.existsSync(metaPath)) return null;
      const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (!raw || typeof raw.version !== 'string' || compareSemver(raw.version, app.getVersion()) <= 0) {
        this._clearStaged();
        return null;
      }
      if (raw.kind === 'app') {
        if (!raw.payloadDir || !fs.existsSync(path.join(raw.payloadDir, 'main.mjs'))) {
          this._clearStaged();
          return null;
        }
      } else if (raw.kind === 'setup') {
        if (!raw.setupExe || !fs.existsSync(raw.setupExe)) {
          this._clearStaged();
          return null;
        }
      } else if (raw.kind === 'full') {
        if (!raw.payloadDir || !fs.existsSync(path.join(raw.payloadDir, 'Lib.exe'))) {
          this._clearStaged();
          return null;
        }
      } else {
        this._clearStaged();
        return null;
      }
      return raw;
    } catch {
      this._clearStaged();
      return null;
    }
  }

  _canUseAppDelta(info) {
    if (!info?.appDownloadUrl || !info?.appSha256) return false;
    if (!info.appDownloadUrl.startsWith('/api/releases/download/')) return false;
    if (info.electronVersion && info.electronVersion !== process.versions.electron) return false;
    const appDir = path.join(process.resourcesPath, 'app');
    return fs.existsSync(path.join(appDir, 'package.json'));
  }

  async check({ silent = false } = {}) {
    if (this.busy) {
      return { ok: false, busy: true, state: this.getState() };
    }
    const session = this._getSession();
    if (!session) {
      return { ok: false, error: 'Window unavailable' };
    }

    this.busy = true;
    this._emit({ status: 'checking', error: null });

    try {
      const res = await session.fetch(`${this.cloudOrigin}/api/releases/latest`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });

      if (res.status === 401 || res.status === 403) {
        const staged = this._readValidStaged();
        this._emit({ status: staged ? 'ready' : 'idle', error: null });
        if (!silent) {
          await this._showInfo('Sign in first', 'Sign in to lib.hieuleminh.com before checking for updates.');
        }
        return { ok: false, unauthenticated: true, state: this.getState() };
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      const desktop = data?.available ? data.desktop : null;
      const current = app.getVersion();

      if (
        !desktop ||
        typeof desktop.version !== 'string' ||
        typeof desktop.asset !== 'string' ||
        typeof desktop.sha256 !== 'string' ||
        typeof desktop.downloadUrl !== 'string' ||
        !desktop.downloadUrl.startsWith('/api/releases/download/')
      ) {
        this._emit({ status: 'up-to-date', currentVersion: current, latest: null, error: null });
        if (!silent) {
          await this._showInfo('Up to date', `Lib v${current} is up to date.`);
        }
        return { ok: true, updateAvailable: false, currentVersion: current };
      }

      const isNewer = compareSemver(desktop.version, current) > 0;
      const latestInfo = {
        version: desktop.version,
        electronVersion: typeof desktop.electronVersion === 'string' ? desktop.electronVersion : null,
        asset: desktop.asset,
        size: Number(desktop.size) || 0,
        sha256: desktop.sha256.toLowerCase(),
        downloadUrl: desktop.downloadUrl,
        appAsset: typeof desktop.appAsset === 'string' ? desktop.appAsset : null,
        appSize: Number(desktop.appSize) || 0,
        appSha256: typeof desktop.appSha256 === 'string' ? desktop.appSha256.toLowerCase() : null,
        appDownloadUrl: typeof desktop.appDownloadUrl === 'string' ? desktop.appDownloadUrl : null,
        releasedAt: data.releasedAt || null,
        notes: typeof data.notes === 'string' ? data.notes.trim() : '',
      };

      if (!isNewer) {
        this._clearStaged();
        this._emit({ status: 'up-to-date', currentVersion: current, latest: latestInfo, progress: 0, error: null });
        if (!silent) {
          await this._showInfo('Up to date', `Lib v${current} is the latest version.`);
        }
        return { ok: true, updateAvailable: false, currentVersion: current, latest: latestInfo };
      }

      // Already downloaded & staged for this exact version?
      const existingStaged = this._readValidStaged();
      if (existingStaged && existingStaged.version === latestInfo.version) {
        this._emit({ status: 'ready', currentVersion: current, latest: latestInfo, progress: 1, error: null });
        if (!silent) {
          this.busy = false;
          const choice = await this._promptUpdate(latestInfo, current, true);
          if (choice === 'install') {
            return await this.downloadAndInstall(latestInfo);
          }
        }
        return { ok: true, updateAvailable: true, staged: true, currentVersion: current, latest: latestInfo };
      }

      // Silent background auto-staging: download & verify without interrupting the user; applies automatically on quit/restart!
      if (silent && app.isPackaged) {
        this.busy = false;
        return await this._stageUpdate(latestInfo, { silent: true });
      }

      this._emit({ status: 'available', currentVersion: current, latest: latestInfo, error: null });

      if (silent) {
        return { ok: true, updateAvailable: true, currentVersion: current, latest: latestInfo };
      }

      this.busy = false;
      const choice = await this._promptUpdate(latestInfo, current, false);
      if (choice === 'install') {
        return await this.downloadAndInstall(latestInfo);
      }
      if (choice === 'later') {
        this.setDismissedVersion?.(latestInfo.version);
      }
      return { ok: true, updateAvailable: true, currentVersion: current, latest: latestInfo };
    } catch (err) {
      const msg = err?.message || String(err);
      this._emit({ status: 'error', error: msg });
      if (!silent) {
        await this._showError('Update check failed', msg);
      }
      return { ok: false, error: msg, state: this.getState() };
    } finally {
      this.busy = false;
    }
  }

  async _stageUpdate(info, { silent = true } = {}) {
    if (this.busy) return { ok: false, busy: true };
    if (!app.isPackaged) return { ok: false, devMode: true };

    const installDir = path.dirname(process.execPath);
    if (!fs.existsSync(path.join(installDir, 'Lib.exe'))) {
      return { ok: false, error: 'Install directory check failed' };
    }

    const session = this._getSession();
    if (!session) return { ok: false, error: 'Window unavailable' };

    this.busy = true;
    const win = this.getWindow();
    const useDelta = this._canUseAppDelta(info);
    const dlPath = useDelta ? info.appDownloadUrl : info.downloadUrl;
    const expectedSha = (useDelta ? info.appSha256 : info.sha256).toLowerCase();
    const expectedSize = (useDelta ? info.appSize : info.size) || 0;

    const workDir = `${this.stageRoot}-tmp-${Date.now()}`;
    const zipPath = path.join(workDir, 'update.zip');
    const extractDir = path.join(workDir, 'extracted');

    this._emit({ status: 'downloading', latest: info, progress: 0, error: null });
    if (!silent && win && !win.isDestroyed()) win.setProgressBar(0.02);

    try {
      fs.mkdirSync(extractDir, { recursive: true });

      const res = await session.fetch(`${this.cloudOrigin}${dlPath}`, { method: 'GET', cache: 'no-store' });
      if (!res.ok || !res.body) {
        throw new Error(`Download failed (HTTP ${res.status})`);
      }

      const total = Number(res.headers.get('content-length')) || expectedSize;
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(zipPath);
      let received = 0;
      let lastReport = 0;

      const nodeStream = Readable.fromWeb(res.body);
      await new Promise((resolve, reject) => {
        nodeStream.on('data', (chunk) => {
          hash.update(chunk);
          received += chunk.length;
          const now = Date.now();
          if (total > 0 && now - lastReport >= 120) {
            lastReport = now;
            const pct = Math.min(0.99, received / total);
            this._emit({ status: 'downloading', progress: pct });
            if (!silent && win && !win.isDestroyed()) win.setProgressBar(pct);
          }
        });
        nodeStream.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        nodeStream.pipe(out);
      });

      const actualSha = hash.digest('hex').toLowerCase();
      if (actualSha !== expectedSha) {
        throw new Error(`Checksum mismatch (expected ${expectedSha.slice(0, 12)}, got ${actualSha.slice(0, 12)})`);
      }

      await this._extractZip(zipPath, extractDir);
      fs.rmSync(zipPath, { force: true });

      this._clearStaged();
      fs.mkdirSync(path.dirname(this.stageRoot), { recursive: true });
      fs.renameSync(workDir, this.stageRoot);

      const finalExtracted = path.join(this.stageRoot, 'extracted');
      let meta;
      if (useDelta) {
        const appPayload = this._locateAppBundleDir(finalExtracted);
        if (!appPayload) throw new Error('App update bundle missing main.mjs');
        meta = { version: info.version, kind: 'app', payloadDir: appPayload, info };
      } else {
        const setupExe = this._locateSetupExe(finalExtracted);
        if (setupExe) {
          meta = { version: info.version, kind: 'setup', setupExe, info };
        } else {
          const fullPayload = this._locatePayloadDir(finalExtracted);
          if (!fullPayload) throw new Error('Update archive does not contain Lib Setup.exe or Lib.exe');
          meta = { version: info.version, kind: 'full', payloadDir: fullPayload, info };
        }
      }

      fs.writeFileSync(this._stagedMetaPath(), JSON.stringify(meta, null, 2), 'utf8');
      if (!silent && win && !win.isDestroyed()) win.setProgressBar(-1);
      this._emit({ status: 'ready', latest: info, progress: 1, error: null });
      return { ok: true, staged: true, version: info.version };
    } catch (err) {
      const msg = err?.message || String(err);
      if (!silent && win && !win.isDestroyed()) win.setProgressBar(-1);
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {}
      this._emit({ status: silent ? 'available' : 'error', progress: 0, error: silent ? null : msg });
      if (!silent) {
        await this._showError('Update failed', msg);
      }
      return { ok: false, error: msg };
    } finally {
      this.busy = false;
    }
  }

  async downloadAndInstall(targetInfo = null) {
    const info = targetInfo || this.state.latest;
    if (!info) {
      return await this.check({ silent: false });
    }
    if (!app.isPackaged) {
      await this._showInfo(
        'Development build',
        `Update v${info.version} is available. Run "npm run desktop:build" to rebuild Lib.exe locally.`,
      );
      return { ok: false, devMode: true };
    }

    let staged = this._readValidStaged();
    if (!staged || staged.version !== info.version) {
      const res = await this._stageUpdate(info, { silent: false });
      if (!res.ok) return res;
      staged = this._readValidStaged();
    }
    if (!staged) {
      return { ok: false, error: 'Staged update unavailable' };
    }

    this._emit({ status: 'applying', progress: 1 });
    const ok = this.applyStagedOnQuit({ relaunch: true });
    if (!ok) {
      this._emit({ status: 'error', error: 'Could not launch updater helper' });
      return { ok: false, error: 'Could not launch updater helper' };
    }

    this.setDismissedVersion?.(null);
    this.quitForInstall?.();
    return { ok: true, installing: true, version: info.version };
  }

  /**
   * Spawns a detached helper to apply any verified staged update as soon as this process exits.
   * Called automatically on normal app quit (`relaunch: false`) or on explicit Update & Restart (`relaunch: true`).
   */
  applyStagedOnQuit({ relaunch = false } = {}) {
    if (this.spawnedApply || !app.isPackaged) return false;
    const staged = this._readValidStaged();
    if (!staged) return false;

    const installDir = path.dirname(process.execPath);
    if (!fs.existsSync(path.join(installDir, 'Lib.exe'))) return false;

    try {
      if (staged.kind === 'setup' && staged.setupExe && fs.existsSync(staged.setupExe)) {
        const setupArgs = [
          '--silent',
          `--wait-pid=${process.pid}`,
          `--install-dir=${installDir}`,
          `--cleanup-dir=${this.stageRoot}`,
          ...(relaunch ? ['--relaunch'] : []),
        ];
        const child = spawn(staged.setupExe, setupArgs, {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
        this.spawnedApply = true;
        return true;
      }

      const targetCopyDir = staged.kind === 'app' ? path.join(installDir, 'resources', 'app') : installDir;
      const psScriptPath = path.join(this.stageRoot, 'apply-update.ps1');
      const psScript = [
        'param(',
        '  [int]$ParentPid,',
        '  [string]$SourceDir,',
        '  [string]$TargetDir,',
        '  [string]$InstallDir,',
        '  [string]$StageDir,',
        '  [int]$Relaunch',
        ')',
        "$ErrorActionPreference = 'SilentlyContinue'",
        'for ($i = 0; $i -lt 120; $i++) {',
        '  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }',
        '  Start-Sleep -Milliseconds 200',
        '}',
        'Start-Sleep -Milliseconds 250',
        '$null = & robocopy.exe $SourceDir $TargetDir /MIR /R:10 /W:1 /NFL /NDL /NJH /NJS /NP',
        'if ($LASTEXITCODE -lt 8 -and $Relaunch -eq 1) {',
        "  $exe = Join-Path $InstallDir 'Lib.exe'",
        '  if (Test-Path $exe) {',
        '    Start-Process -FilePath $exe -WorkingDirectory $InstallDir',
        '  }',
        '}',
        'Start-Sleep -Seconds 2',
        'Remove-Item -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue',
        '',
      ].join('\r\n');
      fs.writeFileSync(psScriptPath, psScript, 'utf8');

      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          psScriptPath,
          '-ParentPid',
          String(process.pid),
          '-SourceDir',
          staged.payloadDir,
          '-TargetDir',
          targetCopyDir,
          '-InstallDir',
          installDir,
          '-StageDir',
          this.stageRoot,
          '-Relaunch',
          relaunch ? '1' : '0',
        ],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        },
      );
      child.unref();
      this.spawnedApply = true;
      return true;
    } catch {
      return false;
    }
  }

  async _extractZip(zipPath, destDir) {
    try {
      await execFileAsync('tar.exe', ['-xf', zipPath, '-C', destDir], { windowsHide: true });
    } catch {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Expand-Archive -LiteralPath $env:LIB_UPDATE_ZIP -DestinationPath $env:LIB_UPDATE_DEST -Force',
        ],
        {
          windowsHide: true,
          env: { ...process.env, LIB_UPDATE_ZIP: zipPath, LIB_UPDATE_DEST: destDir },
        },
      );
    }
  }

  _locateAppBundleDir(extractDir) {
    if (fs.existsSync(path.join(extractDir, 'main.mjs')) && fs.existsSync(path.join(extractDir, 'package.json'))) {
      return extractDir;
    }
    for (const ent of fs.readdirSync(extractDir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        const sub = path.join(extractDir, ent.name);
        if (fs.existsSync(path.join(sub, 'main.mjs')) && fs.existsSync(path.join(sub, 'package.json'))) {
          return sub;
        }
      }
    }
    return null;
  }

  _locateSetupExe(extractDir) {
    for (const name of ['Lib Setup.exe', 'Lib-Setup.exe']) {
      const p = path.join(extractDir, name);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  _locatePayloadDir(extractDir) {
    if (fs.existsSync(path.join(extractDir, 'Lib.exe'))) return extractDir;
    const entries = fs.readdirSync(extractDir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory()) {
        const sub = path.join(extractDir, ent.name);
        if (fs.existsSync(path.join(sub, 'Lib.exe'))) return sub;
      }
    }
    return null;
  }

  async _promptUpdate(info, currentVersion, alreadyReady = false) {
    const win = this.getWindow();
    const useDelta = this._canUseAppDelta(info);
    const sizeStr = alreadyReady ? 'downloaded & ready' : fmtSize(useDelta ? info.appSize : info.size);
    const detailLines = [`Installed: v${currentVersion}`, `Available: v${info.version}${sizeStr ? ` (${sizeStr})` : ''}`];
    if (info.notes) detailLines.push('', info.notes);
    const opts = {
      type: 'info',
      buttons: [alreadyReady ? 'Restart Now' : 'Update & Restart', alreadyReady ? 'On Next Launch' : 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Lib Update',
      message: alreadyReady ? `Lib v${info.version} is ready to apply` : `Lib v${info.version} is available`,
      detail: detailLines.join('\n'),
      noLink: true,
    };
    const res = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return res.response === 0 ? 'install' : 'later';
  }

  async _showInfo(title, message) {
    const win = this.getWindow();
    const opts = { type: 'info', buttons: ['OK'], title, message, noLink: true };
    if (win && !win.isDestroyed()) await dialog.showMessageBox(win, opts);
    else await dialog.showMessageBox(opts);
  }

  async _showError(title, detail) {
    const win = this.getWindow();
    const opts = { type: 'error', buttons: ['OK'], title, message: title, detail, noLink: true };
    if (win && !win.isDestroyed()) await dialog.showMessageBox(win, opts);
    else await dialog.showMessageBox(opts);
  }
}
