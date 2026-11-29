// Triple-redundant isolated code execution engine for C++20, Python 3, and Java 21:
// Primary: Judge0 CE (~1.0s) -> Secondary: Godbolt Compiler Explorer (~1.1-2.2s) -> Tertiary: Wandbox (~9s fallback).
// Zero untrusted execution inside the Cloudflare Worker isolate.

export type CodeLang = 'cpp' | 'python' | 'java';

export interface CodeRunRequest {
  language: CodeLang;
  code: string;
  stdin?: string;
  timeoutMs?: number;
}

export interface CodeRunResult {
  ok: boolean;
  engine: 'judge0' | 'godbolt' | 'wandbox' | 'none';
  language: CodeLang;
  status: 'ok' | 'compile_error' | 'runtime_error' | 'timeout' | 'engine_error';
  stdout: string;
  stderr: string;
  compileOutput: string;
  exitCode: number | null;
  runtimeMs: number | null;
  memoryKb: number | null;
  error?: string;
}

export interface DsaBatchRequest {
  language: CodeLang;
  driverCode: string;
  stdin?: string;
  caseCount: number;
  nonce: string;
  timeoutMs?: number;
}

export interface DsaBatchCaseOutput {
  index: number;
  stdout: string;
  runtimeMs: number | null;
  error?: string;
}

export interface DsaBatchResult {
  ok: boolean;
  engine: CodeRunResult['engine'];
  status: CodeRunResult['status'];
  cases: DsaBatchCaseOutput[];
  stdout: string;
  stderr: string;
  compileOutput: string;
  runtimeMs: number | null;
  memoryKb: number | null;
  error?: string;
}

export const MAX_CODE_BYTES = 64 * 1024;
export const MAX_STDIN_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 64 * 1024;

function clip(s: string | null | undefined): string {
  if (!s) return '';
  return s.length > MAX_OUTPUT_CHARS ? `${s.slice(0, MAX_OUTPUT_CHARS)}\n… [truncated]` : s;
}

/**
 * Godbolt (`example.java`) and Wandbox (`prog.java`) fail to compile `public class Main`
 * because the filename isn't `Main.java`. Strip top-level `public ` before `class` safely.
 */
export function normalizeJavaForNonMainFile(code: string): string {
  return code.replace(/\bpublic\s+(?=(?:(?:final|abstract)\s+)*class\s+)/g, '');
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    clearTimeout(timer);
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, status: res.status, error: text.slice(0, 240) || `HTTP ${res.status}` };
    }
    try {
      return { ok: true, status: res.status, data: JSON.parse(text) as T };
    } catch {
      return { ok: false, status: res.status, error: 'Invalid JSON response from execution engine' };
    }
  } catch (err) {
    clearTimeout(timer);
    const isAbort = (err as Error)?.name === 'AbortError';
    return { ok: false, status: 504, error: isAbort ? 'Execution engine timed out' : (err as Error)?.message || 'Network error' };
  }
}

// ---------- Engine 1: Judge0 CE (~1s, exact CPU time & memory KB) ----------

const JUDGE0_LANG: Record<CodeLang, { id: number; compilerOptions?: string }> = {
  cpp: { id: 105, compilerOptions: '-O2 -std=c++20' }, // C++ (GCC 14.1.0)
  python: { id: 100 }, // Python (3.12.5)
  java: { id: 91 }, // Java (JDK 17.0.6)
};

interface Judge0Response {
  stdout?: string | null;
  stderr?: string | null;
  compile_output?: string | null;
  message?: string | null;
  time?: string | null;
  memory?: number | null;
  exit_code?: number | null;
  status?: { id?: number; description?: string };
}

async function runViaJudge0(req: CodeRunRequest, timeoutMs: number): Promise<CodeRunResult | null> {
  const spec = JUDGE0_LANG[req.language];
  const payload: Record<string, unknown> = {
    language_id: spec.id,
    source_code: req.code,
    stdin: req.stdin ?? '',
    cpu_time_limit: 5,
    wall_time_limit: 10,
    ...(spec.compilerOptions ? { compiler_options: spec.compilerOptions } : {}),
  };

  let res = await fetchJsonWithTimeout<Judge0Response>(
    'https://ce.judge0.com/submissions?base64_encoded=false&wait=true',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    },
    Math.min(12_000, Math.max(5_000, timeoutMs)),
  );

  // Retry once without compiler_options if Judge0 rejects custom flags on a language image.
  if (!res.ok && res.status === 422 && spec.compilerOptions) {
    delete payload.compiler_options;
    res = await fetchJsonWithTimeout<Judge0Response>(
      'https://ce.judge0.com/submissions?base64_encoded=false&wait=true',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      Math.min(12_000, Math.max(5_000, timeoutMs)),
    );
  }

  if (!res.ok) return null;

  const d = res.data;
  const sid = d.status?.id ?? 0;
  // Status 13 = Internal Error, 14 = Exec Format Error -> treat as engine error and fail over.
  if (sid === 0 || sid === 1 || sid === 2 || sid === 13 || sid === 14) return null;

  const runtimeMs = d.time !== null && d.time !== undefined && Number.isFinite(Number(d.time)) ? Math.round(Number(d.time) * 1000) : null;
  const memoryKb = typeof d.memory === 'number' && Number.isFinite(d.memory) ? Math.round(d.memory) : null;

  let status: CodeRunResult['status'] = 'ok';
  if (sid === 6) status = 'compile_error';
  else if (sid === 5) status = 'timeout';
  else if (sid !== 3) status = 'runtime_error';

  return {
    ok: status === 'ok',
    engine: 'judge0',
    language: req.language,
    status,
    stdout: clip(d.stdout),
    stderr: clip(d.stderr || d.message),
    compileOutput: clip(d.compile_output),
    exitCode: typeof d.exit_code === 'number' ? d.exit_code : status === 'ok' ? 0 : 1,
    runtimeMs,
    memoryKb,
    ...(status !== 'ok' && d.status?.description ? { error: d.status.description } : {}),
  };
}

// ---------- Engine 2: Godbolt Compiler Explorer (~1.1-2.2s, C++20 GCC 14.1 / Python 3.12 / Java 21) ----------

const GODBOLT_LANG: Record<CodeLang, { compilerId: string; userArguments: string }> = {
  cpp: { compilerId: 'g141', userArguments: '-O2 -std=c++20' },
  python: { compilerId: 'python312', userArguments: '' },
  java: { compilerId: 'java2100', userArguments: '' },
};

interface GodboltLine {
  text?: string;
}

interface GodboltResponse {
  code?: number;
  didExecute?: boolean;
  stdout?: GodboltLine[];
  stderr?: GodboltLine[];
  execTime?: number | string;
  timedOut?: boolean;
  buildResult?: {
    code?: number;
    stdout?: GodboltLine[];
    stderr?: GodboltLine[];
  };
}

function joinGodboltLines(lines?: GodboltLine[]): string {
  if (!Array.isArray(lines) || !lines.length) return '';
  return lines.map((l) => l?.text ?? '').join('\n');
}

async function runViaGodbolt(req: CodeRunRequest, timeoutMs: number): Promise<CodeRunResult | null> {
  const spec = GODBOLT_LANG[req.language];
  const source = req.language === 'java' ? normalizeJavaForNonMainFile(req.code) : req.code;

  const res = await fetchJsonWithTimeout<GodboltResponse>(
    `https://godbolt.org/api/compiler/${spec.compilerId}/compile`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        source,
        options: {
          userArguments: spec.userArguments,
          compilerOptions: { executorRequest: true },
          filters: { execute: true },
          executeParameters: { args: [], stdin: req.stdin ?? '' },
        },
      }),
    },
    Math.min(13_000, Math.max(6_000, timeoutMs)),
  );

  if (!res.ok) return null;
  const d = res.data;

  const buildCode = d.buildResult?.code ?? 0;
  const compileOut = clip(
    [joinGodboltLines(d.buildResult?.stderr), joinGodboltLines(d.buildResult?.stdout)].filter(Boolean).join('\n'),
  );
  if (buildCode !== 0 && !d.didExecute) {
    return {
      ok: false,
      engine: 'godbolt',
      language: req.language,
      status: 'compile_error',
      stdout: '',
      stderr: '',
      compileOutput: compileOut || clip(joinGodboltLines(d.stderr)),
      exitCode: buildCode,
      runtimeMs: null,
      memoryKb: null,
      error: 'Compilation Error',
    };
  }

  if (!d.didExecute && !d.timedOut) return null;

  const stdout = clip(joinGodboltLines(d.stdout));
  const stderr = clip(joinGodboltLines(d.stderr));
  const execTime = d.execTime !== undefined && Number.isFinite(Number(d.execTime)) ? Math.round(Number(d.execTime)) : null;
  const exitCode = typeof d.code === 'number' ? d.code : 0;

  let status: CodeRunResult['status'] = 'ok';
  if (d.timedOut) status = 'timeout';
  else if (exitCode !== 0) status = 'runtime_error';

  return {
    ok: status === 'ok',
    engine: 'godbolt',
    language: req.language,
    status,
    stdout,
    stderr,
    compileOutput: compileOut,
    exitCode,
    runtimeMs: execTime,
    memoryKb: null,
    ...(status === 'timeout' ? { error: 'Time Limit Exceeded' } : status === 'runtime_error' ? { error: `Exited with code ${exitCode}` } : {}),
  };
}

// ---------- Engine 3: Wandbox (GCC 13.2.0 C++20 / CPython 3 / OpenJDK 21-22 Fallback) ----------

const WANDBOX_LANG: Record<CodeLang, { compilers: string[]; rawOpts?: string }> = {
  cpp: { compilers: ['gcc-13.2.0'], rawOpts: '-O2\n-std=c++20' },
  python: { compilers: ['cpython-3.15.2', 'cpython-3.14.0', 'cpython-3.12.7'] },
  java: { compilers: ['openjdk-jdk-21+35', 'openjdk-jdk-22+36'] },
};

interface WandboxResponse {
  status?: string;
  signal?: string;
  compiler_output?: string;
  compiler_error?: string;
  compiler_message?: string;
  program_output?: string;
  program_error?: string;
  program_message?: string;
}

async function runViaWandbox(req: CodeRunRequest, timeoutMs: number): Promise<CodeRunResult | null> {
  const spec = WANDBOX_LANG[req.language];
  const code = req.language === 'java' ? normalizeJavaForNonMainFile(req.code) : req.code;

  for (const compiler of spec.compilers) {
    const t0 = Date.now();
    const res = await fetchJsonWithTimeout<WandboxResponse>(
      'https://wandbox.org/api/compile.json',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          compiler,
          code,
          stdin: req.stdin ?? '',
          ...(spec.rawOpts ? { 'compiler-option-raw': spec.rawOpts } : {}),
        }),
      },
      Math.min(18_000, Math.max(10_000, timeoutMs)),
    );
    if (!res.ok) continue;

    const d = res.data;
    const compileOut = clip(d.compiler_message || [d.compiler_error, d.compiler_output].filter(Boolean).join('\n'));
    const stdout = clip(d.program_output ?? '');
    const stderr = clip(d.program_error ?? '');
    const exitCode = d.status !== undefined && /^\d+$/.test(d.status) ? Number(d.status) : null;
    const hasRunOut = Boolean(d.program_output !== undefined || d.program_error !== undefined || d.program_message !== undefined);

    let status: CodeRunResult['status'] = 'ok';
    if (d.signal === 'Killed' || d.signal === 'SIGKILL' || d.signal === 'SIGXCPU') {
      status = 'timeout';
    } else if (!hasRunOut && compileOut && (exitCode === null || exitCode !== 0)) {
      status = 'compile_error';
    } else if ((exitCode !== null && exitCode !== 0) || Boolean(d.signal)) {
      status = 'runtime_error';
    }

    return {
      ok: status === 'ok',
      engine: 'wandbox',
      language: req.language,
      status,
      stdout,
      stderr,
      compileOutput: compileOut,
      exitCode,
      runtimeMs: Date.now() - t0,
      memoryKb: null,
      ...(status === 'timeout'
        ? { error: `Time Limit Exceeded (${d.signal})` }
        : status === 'compile_error'
          ? { error: 'Compilation Error' }
          : status === 'runtime_error'
            ? { error: d.signal ? `Signal ${d.signal}` : `Exited with code ${exitCode}` }
            : {}),
    };
  }

  return null;
}

// ---------- Public Unified API ----------

export function isSupportedCodeLang(v: unknown): v is CodeLang {
  return v === 'cpp' || v === 'python' || v === 'java';
}

export async function runCode(opts: CodeRunRequest): Promise<CodeRunResult> {
  const timeoutMs = opts.timeoutMs ?? 12_000;

  if (!isSupportedCodeLang(opts.language)) {
    return {
      ok: false,
      engine: 'none',
      language: 'python',
      status: 'engine_error',
      stdout: '',
      stderr: '',
      compileOutput: '',
      exitCode: null,
      runtimeMs: null,
      memoryKb: null,
      error: 'Unsupported language (allowed: cpp, python, java)',
    };
  }

  const encoder = new TextEncoder();
  if (encoder.encode(opts.code).byteLength > MAX_CODE_BYTES) {
    return {
      ok: false,
      engine: 'none',
      language: opts.language,
      status: 'engine_error',
      stdout: '',
      stderr: '',
      compileOutput: '',
      exitCode: null,
      runtimeMs: null,
      memoryKb: null,
      error: 'Code exceeds 64 KiB limit',
    };
  }
  if (opts.stdin && encoder.encode(opts.stdin).byteLength > MAX_STDIN_BYTES) {
    return {
      ok: false,
      engine: 'none',
      language: opts.language,
      status: 'engine_error',
      stdout: '',
      stderr: '',
      compileOutput: '',
      exitCode: null,
      runtimeMs: null,
      memoryKb: null,
      error: 'Stdin exceeds 128 KiB limit',
    };
  }

  // Primary: Judge0 CE -> Secondary: Godbolt -> Tertiary: Wandbox
  const j0 = await runViaJudge0(opts, timeoutMs);
  if (j0) return j0;

  const gb = await runViaGodbolt(opts, timeoutMs);
  if (gb) return gb;

  const wb = await runViaWandbox(opts, Math.max(15_000, timeoutMs));
  if (wb) return wb;

  return {
    ok: false,
    engine: 'none',
    language: opts.language,
    status: 'engine_error',
    stdout: '',
    stderr: '',
    compileOutput: '',
    exitCode: null,
    runtimeMs: null,
    memoryKb: null,
    error: 'All code execution backends (Judge0 CE, Godbolt, Wandbox) are currently unavailable.',
  };
}

/**
 * Executes a single-compile multi-testcase DSA batch harness and parses per-case outputs framed by `nonce`:
 *   <<<CASE_${nonce}_${i}_START>>>
 *   <case stdout>
 *   <<<CASE_${nonce}_${i}_END>>> (or <<<CASE_${nonce}_${i}_END_MS=12.4>>>)
 * Optional per-case runtime error frame:
 *   <<<CASE_${nonce}_${i}_ERR>>>
 *   <error message>
 *   <<<CASE_${nonce}_${i}_END>>>
 */
export async function runDsaBatch(opts: DsaBatchRequest): Promise<DsaBatchResult> {
  const res = await runCode({
    language: opts.language,
    code: opts.driverCode,
    stdin: opts.stdin,
    timeoutMs: opts.timeoutMs ?? 14_000,
  });

  const cases: DsaBatchCaseOutput[] = [];
  const safeNonce = opts.nonce.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const count = Math.max(0, Math.min(200, Math.floor(opts.caseCount)));

  for (let i = 0; i < count; i++) {
    const okRe = new RegExp(
      `<<<CASE_${safeNonce}_${i}_START>>>\\r?\\n?([\\s\\S]*?)\\r?\\n?<<<CASE_${safeNonce}_${i}_END(?:_MS=(\\d+(?:\\.\\d+)?))?>>>`,
    );
    const okMatch = res.stdout.match(okRe);
    if (okMatch) {
      cases.push({
        index: i,
        stdout: okMatch[1] ?? '',
        runtimeMs: okMatch[2] ? Math.round(Number(okMatch[2])) : null,
      });
      continue;
    }

    const errRe = new RegExp(
      `<<<CASE_${safeNonce}_${i}_ERR>>>\\r?\\n?([\\s\\S]*?)\\r?\\n?<<<CASE_${safeNonce}_${i}_END(?:_MS=(\\d+(?:\\.\\d+)?))?>>>`,
    );
    const errMatch = res.stdout.match(errRe);
    if (errMatch) {
      cases.push({
        index: i,
        stdout: '',
        runtimeMs: errMatch[2] ? Math.round(Number(errMatch[2])) : null,
        error: (errMatch[1] ?? 'Runtime error').trim(),
      });
    }
  }

  return {
    ok: res.ok,
    engine: res.engine,
    status: res.status,
    cases,
    stdout: res.stdout,
    stderr: res.stderr,
    compileOutput: res.compileOutput,
    runtimeMs: res.runtimeMs,
    memoryKb: res.memoryKb,
    ...(res.error ? { error: res.error } : {}),
  };
}
