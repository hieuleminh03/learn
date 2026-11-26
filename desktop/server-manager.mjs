import { EventEmitter } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASHES_IN_WINDOW = 3;

/**
 * Walk upward from a starting directory to find the Learn repo root
 * containing `dist/server/entry.mjs` (or `package.json` with name "learn").
 */
export function resolveRepoRoot(explicitRoot) {
  const candidates = [];
  if (explicitRoot) candidates.push(path.resolve(explicitRoot));
  if (process.env.LEARN_ROOT) candidates.push(path.resolve(process.env.LEARN_ROOT));

  const rootsToWalk = [
    __dirname,
    path.dirname(process.execPath),
    process.cwd(),
  ];

  for (const start of rootsToWalk) {
    let cur = path.resolve(start);
    for (let i = 0; i < 8; i++) {
      candidates.push(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  const seen = new Set();
  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    if (fs.existsSync(path.join(dir, 'dist', 'server', 'entry.mjs'))) {
      return dir;
    }
  }

  // Fallback: look for root package.json named "learn"
  for (const dir of seen) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg?.name === 'learn') return dir;
      } catch {
        // ignore invalid json
      }
    }
  }

  return path.resolve(__dirname, '..');
}

/**
 * Resolve system Node.js (>=24) binary path cleanly even when launched from GUI Learn.exe.
 */
function resolveNodeBinary() {
  if (process.env.LEARN_NODE_BIN && fs.existsSync(process.env.LEARN_NODE_BIN)) {
    return process.env.LEARN_NODE_BIN;
  }

  if (process.platform === 'win32') {
    try {
      const out = execFileSync('where.exe', ['node.exe'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });
      const first = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((p) => p && fs.existsSync(p));
      if (first) return first;
    } catch {
      // fall through to standard paths
    }

    const common = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs', 'node.exe'),
    ];
    for (const p of common) {
      if (p && fs.existsSync(p)) return p;
    }
    return 'node.exe';
  }

  return 'node';
}

function httpProbe(url, timeoutMs = 1200) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      done({ status: res.statusCode || 0 });
    });

    req.on('timeout', () => {
      req.destroy();
      done({ status: 0, error: 'timeout' });
    });

    req.on('error', (err) => {
      done({ status: 0, error: err.code || err.message });
    });
  });
}

function getLanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      urls.push(`http://${addr.address}:${port}`);
    }
  }
  return urls;
}

export class ServerManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.port = options.port ?? 4321;
    this.bindHost = options.bindHost ?? '0.0.0.0';
    this.probeHost = options.probeHost ?? '127.0.0.1';
    this.repoRoot = resolveRepoRoot(options.repoRoot);
    this.entryPath = path.join(this.repoRoot, 'dist', 'server', 'entry.mjs');
    this.logPath = path.join(this.repoRoot, 'data', 'desktop-server.log');
    this.baseUrl = `http://${this.probeHost}:${this.port}`;

    this.child = null;
    this.managedPid = null;
    this.mode = 'stopped'; // 'stopped' | 'starting' | 'managed' | 'external' | 'error'
    this.healthy = false;
    this.lastError = null;
    this.stopping = false;
    this.crashTimestamps = [];
    this.restartTimer = null;
    this.startPromise = null;
    this.logStream = null;
  }

  _ensureLogStream() {
    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
      if (fs.existsSync(this.logPath)) {
        const st = fs.statSync(this.logPath);
        if (st.size > MAX_LOG_BYTES) {
          const prev = `${this.logPath}.1`;
          try {
            if (fs.existsSync(prev)) fs.unlinkSync(prev);
            fs.renameSync(this.logPath, prev);
          } catch {
            // ignore rotation error
          }
        }
      }
      if (!this.logStream || this.logStream.destroyed) {
        this.logStream = fs.createWriteStream(this.logPath, { flags: 'a' });
      }
    } catch {
      this.logStream = null;
    }
  }

  _log(line) {
    const entry = `[${new Date().toISOString()}] ${line}\n`;
    try {
      this._ensureLogStream();
      if (this.logStream && !this.logStream.destroyed) {
        this.logStream.write(entry);
      }
    } catch {
      // never crash app over logging
    }
  }

  _emitStatus() {
    this.emit('status', this.getInfo());
  }

  getInfo() {
    return {
      url: this.baseUrl,
      host: this.bindHost,
      port: this.port,
      mode: this.mode,
      managed: this.mode === 'managed',
      pid: this.managedPid,
      healthy: this.healthy,
      repoRoot: this.repoRoot,
      logPath: this.logPath,
      lanUrls: getLanUrls(this.port),
      lastError: this.lastError,
    };
  }

  async probeHealth(timeoutMs = 1200) {
    const syncProbe = await httpProbe(`${this.baseUrl}/api/sync/health`, timeoutMs);
    if (syncProbe.status >= 200 && syncProbe.status < 300) {
      return { ok: true, endpoint: '/api/sync/health', status: syncProbe.status };
    }
    // Fallback to '/' if /api/sync/health isn't present yet (404) or returns another route status
    if (syncProbe.status === 404 || syncProbe.status === 0) {
      const rootProbe = await httpProbe(`${this.baseUrl}/`, timeoutMs);
      if (rootProbe.status >= 200 && rootProbe.status < 400) {
        return { ok: true, endpoint: '/', status: rootProbe.status };
      }
      return { ok: false, reason: rootProbe.error || `HTTP ${rootProbe.status}` };
    }
    return { ok: false, reason: `HTTP ${syncProbe.status}` };
  }

  async ensureRunning() {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this._ensureRunningImpl().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async _ensureRunningImpl() {
    this.stopping = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const existing = await this.probeHealth(1000);
    if (existing.ok) {
      this.healthy = true;
      this.lastError = null;
      this.mode = this.child && !this.child.killed ? 'managed' : 'external';
      this._log(`Attached to running server (${this.mode}) via ${existing.endpoint}`);
      this._emitStatus();
      return this.getInfo();
    }

    if (!fs.existsSync(this.entryPath)) {
      this.healthy = false;
      this.mode = 'error';
      this.lastError = `Server build not found at ${this.entryPath}. Run "npm run build" in ${this.repoRoot}.`;
      this._log(`ERROR: ${this.lastError}`);
      this._emitStatus();
      return this.getInfo();
    }

    return this._spawnAndWait();
  }

  async _spawnAndWait() {
    const nodeBin = resolveNodeBinary();
    this.mode = 'starting';
    this.healthy = false;
    this.lastError = null;
    this._emitStatus();
    this._log(`Spawning Learn server: "${nodeBin}" "${this.entryPath}" (HOST=${this.bindHost}, PORT=${this.port}, LEARN_ALLOW_REMOTE=1)`);

    let child;
    try {
      child = spawn(nodeBin, [this.entryPath], {
        cwd: this.repoRoot,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          HOST: this.bindHost,
          PORT: String(this.port),
          LEARN_ALLOW_REMOTE: '1',
          NODE_ENV: 'production',
        },
      });
    } catch (err) {
      this.mode = 'error';
      this.healthy = false;
      this.lastError = `Failed to spawn Node server: ${err.message}`;
      this._log(`ERROR: ${this.lastError}`);
      this._emitStatus();
      return this.getInfo();
    }

    this.child = child;
    this.managedPid = child.pid ?? null;
    this._log(`Spawned managed server PID ${this.managedPid}`);

    const pipeOutput = (stream, tag) => {
      if (!stream) return;
      stream.on('data', (chunk) => {
        const text = chunk.toString('utf8').replace(/\r?\n$/, '');
        if (!text) return;
        for (const line of text.split(/\r?\n/)) {
          this._log(`[${tag}] ${line}`);
        }
      });
    };
    pipeOutput(child.stdout, 'stdout');
    pipeOutput(child.stderr, 'stderr');

    child.on('error', (err) => {
      this._log(`Child process error: ${err.message}`);
      this.lastError = `Server process error: ${err.message}`;
      this.healthy = false;
      this.mode = 'error';
      this._emitStatus();
    });

    child.on('exit', (code, signal) => {
      const wasOurChild = this.child === child;
      const pid = child.pid;
      this._log(`Managed server PID ${pid} exited (code=${code}, signal=${signal})`);
      if (!wasOurChild) return;

      this.child = null;
      this.managedPid = null;
      this.healthy = false;

      if (this.stopping) {
        this.mode = 'stopped';
        this._emitStatus();
        return;
      }

      this.mode = 'error';
      this.lastError = `Server exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'}). See ${this.logPath}`;
      this._emitStatus();
      this._scheduleRecovery();
    });

    // Wait up to 15s for server to become healthy
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (this.stopping) {
        return this.getInfo();
      }
      if (!this.child || this.child !== child) {
        // Exited during startup
        return this.getInfo();
      }
      const res = await this.probeHealth(800);
      if (res.ok) {
        this.healthy = true;
        this.mode = 'managed';
        this.lastError = null;
        this._log(`Managed server healthy via ${res.endpoint}`);
        this._emitStatus();
        return this.getInfo();
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    this.healthy = false;
    this.mode = 'error';
    this.lastError = `Server timed out waiting for ${this.baseUrl} to respond. Check ${this.logPath}`;
    this._log(`ERROR: ${this.lastError}`);
    this._emitStatus();
    return this.getInfo();
  }

  _scheduleRecovery() {
    if (this.stopping) return;
    const now = Date.now();
    this.crashTimestamps = this.crashTimestamps.filter((t) => now - t < CRASH_WINDOW_MS);
    this.crashTimestamps.push(now);

    if (this.crashTimestamps.length > MAX_CRASHES_IN_WINDOW) {
      this._log(`Crash recovery paused: exceeded ${MAX_CRASHES_IN_WINDOW} restarts in ${CRASH_WINDOW_MS / 1000}s`);
      return;
    }

    const attempt = this.crashTimestamps.length;
    const delayMs = attempt === 1 ? 1000 : attempt === 2 ? 2500 : 5000;
    this._log(`Scheduling crash recovery attempt #${attempt} in ${delayMs}ms`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopping) {
        this.ensureRunning().catch((err) => {
          this._log(`Recovery attempt failed: ${err.message}`);
        });
      }
    }, delayMs);
  }

  /**
   * Stops ONLY a child server process spawned by this ServerManager instance.
   * Never touches external server PIDs.
   */
  async stopManaged() {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const child = this.child;
    if (!child) {
      if (this.mode === 'managed' || this.mode === 'starting') {
        this.mode = 'stopped';
        this.healthy = false;
      }
      this._closeLogStream();
      this._emitStatus();
      return;
    }

    const pid = child.pid;
    this._log(`Stopping managed server PID ${pid}`);

    await new Promise((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(killTimer);
        resolve();
      };

      child.once('exit', done);

      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
        done();
      }, 2500);

      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
    });

    if (this.child === child) {
      this.child = null;
      this.managedPid = null;
    }
    this.healthy = false;
    this.mode = 'stopped';
    this._closeLogStream();
    this._emitStatus();
  }

  async restart() {
    this.crashTimestamps = [];
    if (this.child) {
      await this.stopManaged();
      return this.ensureRunning();
    }
    // External mode: re-probe; if external server is gone, spawn our own managed server.
    return this.ensureRunning();
  }

  _closeLogStream() {
    if (this.logStream && !this.logStream.destroyed) {
      try {
        this.logStream.end();
      } catch {
        // ignore
      }
    }
    this.logStream = null;
  }
}
