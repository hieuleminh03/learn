import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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

function fmtMb(bytes) {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export class DesktopUpdater {
  constructor({ cloudOrigin, getWindow, getDismissedVersion, setDismissedVersion, onStateChange, quitForInstall }) {
    this.cloudOrigin = cloudOrigin.replace(/\/+$/, '');
    this.getWindow = getWindow;
    this.getDismissedVersion = getDismissedVersion;
    this.setDismissedVersion = setDismissedVersion;
    this.onStateChange = onStateChange;
    this.quitForInstall = quitForInstall;

    this.state = {
      status: 'idle', // idle | checking | available | downloading | applying | up-to-date | error
      currentVersion: app.getVersion(),
      latest: null,
      progress: 0,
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
        this._emit({ status: 'idle', error: null });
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
        asset: desktop.asset,
        size: Number(desktop.size) || 0,
        sha256: desktop.sha256.toLowerCase(),
        downloadUrl: desktop.downloadUrl,
        releasedAt: data.releasedAt || null,
        notes: typeof data.notes === 'string' ? data.notes.trim() : '',
      };

      if (!isNewer) {
        this._emit({ status: 'up-to-date', currentVersion: current, latest: latestInfo, error: null });
        if (!silent) {
          await this._showInfo('Up to date', `Lib v${current} is the latest version.`);
        }
        return { ok: true, updateAvailable: false, currentVersion: current, latest: latestInfo };
      }

      this._emit({ status: 'available', currentVersion: current, latest: latestInfo, error: null });

      if (silent && this.getDismissedVersion?.() === latestInfo.version) {
        return { ok: true, updateAvailable: true, dismissed: true, currentVersion: current, latest: latestInfo };
      }

      this.busy = false;
      const choice = await this._promptUpdate(latestInfo, current);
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

  async downloadAndInstall(targetInfo = null) {
    const info = targetInfo || this.state.latest;
    if (!info) {
      return await this.check({ silent: false });
    }
    if (this.busy) {
      return { ok: false, busy: true };
    }
    if (!app.isPackaged) {
      await this._showInfo(
        'Development build',
        `Update v${info.version} is available. Run "npm run desktop:build" to rebuild Lib.exe locally.`,
      );
      return { ok: false, devMode: true };
    }

    const installDir = path.dirname(process.execPath);
    if (!fs.existsSync(path.join(installDir, 'Lib.exe'))) {
      await this._showError('Update aborted', `Lib.exe was not found in ${installDir}.`);
      return { ok: false, error: 'Install directory check failed' };
    }

    const session = this._getSession();
    if (!session) {
      return { ok: false, error: 'Window unavailable' };
    }

    this.busy = true;
    const win = this.getWindow();
    const safeVer = info.version.replace(/[^0-9A-Za-z._-]/g, '');
    const stageDir = path.join(os.tmpdir(), `lib-update-${safeVer}-${Date.now()}`);
    const zipPath = path.join(stageDir, 'update.zip');
    const extractDir = path.join(stageDir, 'extracted');

    this._emit({ status: 'downloading', progress: 0, error: null });
    if (win && !win.isDestroyed()) win.setProgressBar(0.02);

    try {
      fs.mkdirSync(extractDir, { recursive: true });

      const downloadUrl = `${this.cloudOrigin}${info.downloadUrl}`;
      const res = await session.fetch(downloadUrl, { method: 'GET', cache: 'no-store' });
      if (!res.ok || !res.body) {
        throw new Error(`Download failed (HTTP ${res.status})`);
      }

      const total = Number(res.headers.get('content-length')) || info.size || 0;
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
            if (win && !win.isDestroyed()) win.setProgressBar(pct);
          }
        });
        nodeStream.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        nodeStream.pipe(out);
      });

      const actualSha = hash.digest('hex').toLowerCase();
      if (actualSha !== info.sha256.toLowerCase()) {
        throw new Error(`Checksum mismatch (expected ${info.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)})`);
      }

      this._emit({ status: 'applying', progress: 1 });
      if (win && !win.isDestroyed()) win.setProgressBar(2); // indeterminate during extract

      await this._extractZip(zipPath, extractDir);

      const payloadDir = this._locatePayloadDir(extractDir);
      if (!payloadDir) {
        throw new Error('Update archive does not contain Lib.exe');
      }

      const psScriptPath = path.join(stageDir, 'apply-update.ps1');
      const psScript = [
        'param(',
        '  [int]$ParentPid,',
        '  [string]$SourceDir,',
        '  [string]$TargetDir,',
        '  [string]$StageDir',
        ')',
        "$ErrorActionPreference = 'SilentlyContinue'",
        'for ($i = 0; $i -lt 120; $i++) {',
        '  if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }',
        '  Start-Sleep -Milliseconds 250',
        '}',
        'Start-Sleep -Milliseconds 350',
        '$null = & robocopy.exe $SourceDir $TargetDir /MIR /R:10 /W:1 /NFL /NDL /NJH /NJS /NP',
        'if ($LASTEXITCODE -lt 8) {',
        "  $exe = Join-Path $TargetDir 'Lib.exe'",
        '  if (Test-Path $exe) {',
        '    Start-Process -FilePath $exe -WorkingDirectory $TargetDir',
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
          payloadDir,
          '-TargetDir',
          installDir,
          '-StageDir',
          stageDir,
        ],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        },
      );
      child.unref();

      if (win && !win.isDestroyed()) win.setProgressBar(-1);
      this.setDismissedVersion?.(null);
      this.quitForInstall?.();
      return { ok: true, installing: true, version: info.version };
    } catch (err) {
      const msg = err?.message || String(err);
      if (win && !win.isDestroyed()) win.setProgressBar(-1);
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
      this._emit({ status: 'error', progress: 0, error: msg });
      await this._showError('Update failed', msg);
      return { ok: false, error: msg };
    } finally {
      this.busy = false;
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

  async _promptUpdate(info, currentVersion) {
    const win = this.getWindow();
    const sizeStr = fmtMb(info.size);
    const detailLines = [`Installed: v${currentVersion}`, `Available: v${info.version}${sizeStr ? ` (${sizeStr})` : ''}`];
    if (info.notes) detailLines.push('', info.notes);
    const opts = {
      type: 'info',
      buttons: ['Update & Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Lib Update',
      message: `Lib v${info.version} is available`,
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
