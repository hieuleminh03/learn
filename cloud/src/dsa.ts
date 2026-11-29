// Wave 2: DSA Arena R2 Loader, Single-Compile Multi-Testcase Batch Judge (C++20 / Python 3 / Java 21),
// and Strict Blind Rubric Grader (POST/GET /api/problems/grade — ZERO library search tools).
import { detectMessageLang } from './ai-prompts';
import {
  isSupportedCodeLang,
  MAX_CODE_BYTES,
  MAX_STDIN_BYTES,
  runCode,
  runDsaBatch,
  type CodeLang,
} from './code-runner';
import {
  getLatestDsaCodeByLang,
  getLatestProblemGrade,
  listDsaProgress,
  listDsaSubmissions,
  recordDsaSubmission,
  saveProblemGrade,
} from './d1';
import type { Env } from './env';
import { getCatalog, getR2Json, getRenderedDoc } from './r2';

export interface DsaIndexItem {
  id: string;
  number: number;
  slug: string;
  title: string;
  titleVi: string;
  difficulty: 'Easy' | 'Medium' | 'Hard' | string;
  topic: string;
  topicVi: string;
  topicId: string;
  tags: string[];
  timeLimitMs: number;
  memoryLimitMb: number;
  targetComplexity?: { time?: string; space?: string };
  sourceRef?: { sourceId: string; path: string };
}

export interface DsaExample {
  input: string;
  output: string;
  explanationEn?: string;
  explanationVi?: string;
}

export interface DsaProblem extends DsaIndexItem {
  statementEn: string;
  statementVi: string;
  inputFormatEn: string;
  inputFormatVi: string;
  outputFormatEn: string;
  outputFormatVi: string;
  constraints: string;
  examples: DsaExample[];
  hintsEn?: string[];
  hintsVi?: string[];
  starterCode: { cpp: string; python: string; java: string };
}

interface DsaIndexPack {
  version: number;
  total: number;
  counts: Record<string, number>;
  topics: { id: string; name: string; nameVi: string; count?: number }[];
  problems: DsaIndexItem[];
}

interface DsaProblemsPack {
  version: number;
  total: number;
  problems: DsaProblem[] | Record<string, DsaProblem>;
}

interface DsaTestsPack {
  version: number;
  total: number;
  totalHiddenCases?: number;
  tests: Record<string, { input: string; output: string }[]>;
}

const dsaJson = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

// ---------- R2 Loaders (Edge + Isolate LRU Cached) ----------

export async function getDsaIndex(env: Env, ctx?: ExecutionContext): Promise<DsaIndexPack | null> {
  return getR2Json<DsaIndexPack>(env, ctx, 'dsa/index.json', 3600);
}

export async function getDsaProblemById(env: Env, ctx: ExecutionContext | undefined, idOrSlug: string): Promise<DsaProblem | null> {
  const pack = await getR2Json<DsaProblemsPack>(env, ctx, 'dsa/problems-pack.json', 3600);
  if (!pack?.problems) return null;
  const key = idOrSlug.trim();
  if (Array.isArray(pack.problems)) {
    return pack.problems.find((p) => p.id === key || p.slug === key) ?? null;
  }
  if (pack.problems[key]) return pack.problems[key]!;
  return Object.values(pack.problems).find((p) => p.slug === key || p.id === key) ?? null;
}

async function getDsaHiddenTests(
  env: Env,
  ctx: ExecutionContext | undefined,
  problemId: string,
): Promise<{ input: string; output: string }[]> {
  const pack = await getR2Json<DsaTestsPack>(env, ctx, 'dsa/tests-pack.json', 3600);
  const list = pack?.tests?.[problemId];
  return Array.isArray(list) ? list : [];
}

// ---------- Output Normalization & Comparison ----------

function normalizeOutput(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();
}

function outputsMatch(expectedRaw: string, actualRaw: string): boolean {
  const exp = normalizeOutput(expectedRaw);
  const act = normalizeOutput(actualRaw);
  if (exp === act) return true;

  // Token-level comparison with float tolerance (1e-5) for numeric geometry/probability problems.
  const eToks = exp.split(/\s+/).filter(Boolean);
  const aToks = act.split(/\s+/).filter(Boolean);
  if (eToks.length !== aToks.length || eToks.length === 0) return false;
  for (let i = 0; i < eToks.length; i++) {
    const e = eToks[i]!;
    const a = aToks[i]!;
    if (e === a) continue;
    const en = Number(e);
    const an = Number(a);
    if (Number.isFinite(en) && Number.isFinite(an) && (e.includes('.') || a.includes('.'))) {
      const diff = Math.abs(en - an);
      if (diff <= 1e-5 || diff <= 1e-5 * Math.max(1, Math.abs(en))) continue;
    }
    return false;
  }
  return true;
}

// ---------- Single-Compile Batch Harness Builders (C++20 / Python 3 / Java 21) ----------

function toBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function buildPythonBatchDriver(userCode: string, inputs: string[], nonce: string): string {
  const codeB64 = toBase64Utf8(userCode);
  const inputsB64 = toBase64Utf8(JSON.stringify(inputs));
  return `import base64, io, json, sys, time
__USER_SRC = base64.b64decode(${JSON.stringify(codeB64)}).decode('utf-8')
__CASES = json.loads(base64.b64decode(${JSON.stringify(inputsB64)}).decode('utf-8'))
__CODE_OBJ = compile(__USER_SRC, '<solution>', 'exec')
__ORIG_IN = sys.stdin
__ORIG_OUT = sys.stdout
for __i, __inp in enumerate(__CASES):
    __in_raw = io.BytesIO(__inp.encode('utf-8'))
    __out_raw = io.BytesIO()
    __out_txt = io.TextIOWrapper(__out_raw, encoding='utf-8', write_through=True)
    sys.stdin = io.TextIOWrapper(__in_raw, encoding='utf-8')
    sys.stdout = __out_txt
    __t0 = time.perf_counter()
    __err = None
    try:
        exec(__CODE_OBJ, {'__name__': '__main__'})
        __out_txt.flush()
    except SystemExit as __se:
        __out_txt.flush()
        if __se.code not in (None, 0):
            __err = f'Exited with code {__se.code}'
    except Exception as __ex:
        __err = f'{type(__ex).__name__}: {__ex}'
    finally:
        __ms = (time.perf_counter() - __t0) * 1000.0
        sys.stdin = __ORIG_IN
        sys.stdout = __ORIG_OUT
    if __err is not None:
        __ORIG_OUT.write(f'<<<CASE_${nonce}_{__i}_ERR>>>\\n{__err}\\n<<<CASE_${nonce}_{__i}_END_MS={__ms:.2f}>>>\\n')
    else:
        __ORIG_OUT.write(f'<<<CASE_${nonce}_{__i}_START>>>\\n{__out_raw.getvalue().decode("utf-8", "replace")}\\n<<<CASE_${nonce}_{__i}_END_MS={__ms:.2f}>>>\\n')
    __ORIG_OUT.flush()
`;
}

/** Renames top-level `int main(` or `signed main(` in C++ user code safely outside strings & comments. */
function renameCppMain(code: string): string {
  // Strip nothing; scan tokens to locate `int main(` or `signed main(` outside comments/string literals.
  const re = /\b(?:int|signed)\s+main\s*\(/g;
  // Build mask of comment/string ranges
  const skip: [number, number][] = [];
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < n && code[i] !== '\n') i++;
      skip.push([start, i]);
    } else if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i += 2;
      skip.push([start, i]);
    } else if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i++;
      while (i < n && code[i] !== quote) {
        if (code[i] === '\\') i++;
        i++;
      }
      i++;
      skip.push([start, i]);
    } else {
      i++;
    }
  }
  const inSkip = (pos: number) => skip.some(([s, e]) => pos >= s && pos < e);

  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    if (inSkip(m.index)) continue;
    out += code.slice(last, m.index) + m[0].replace(/\bmain\b/, '__lib_user_main');
    last = m.index + m[0].length;
  }
  out += code.slice(last);
  return out;
}

function buildCppBatchDriver(userCode: string, inputs: string[], nonce: string): string {
  const renamed = renameCppMain(userCode);
  const rawDelim = `LIB_${nonce}`;
  const inputLiterals = inputs.map((inp) => `R"${rawDelim}(${inp})${rawDelim}"`).join(',\n    ');
  return `#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>
#include <unistd.h>
#include <sys/wait.h>
${renamed}

int main() {
  const std::vector<std::string> __cases = {
    ${inputLiterals}
  };
  for (size_t __i = 0; __i < __cases.size(); ++__i) {
    int __in_fd[2], __out_fd[2];
    auto __t0 = std::chrono::steady_clock::now();
    if (pipe(__in_fd) == 0 && pipe(__out_fd) == 0) {
      std::fflush(stdout);
      std::fflush(stderr);
      pid_t __pid = fork();
      if (__pid == 0) {
        dup2(__in_fd[0], STDIN_FILENO);
        dup2(__out_fd[1], STDOUT_FILENO);
        close(__in_fd[0]); close(__in_fd[1]);
        close(__out_fd[0]); close(__out_fd[1]);
        int __rc = __lib_user_main();
        std::cout.flush();
        std::fflush(stdout);
        _exit(__rc);
      } else if (__pid > 0) {
        close(__in_fd[0]);
        close(__out_fd[1]);
        const std::string& __in = __cases[__i];
        size_t __written = 0;
        while (__written < __in.size()) {
          ssize_t __w = write(__in_fd[1], __in.data() + __written, __in.size() - __written);
          if (__w <= 0) break;
          __written += static_cast<size_t>(__w);
        }
        close(__in_fd[1]);
        std::string __out;
        char __buf[4096];
        ssize_t __r;
        while ((__r = read(__out_fd[0], __buf, sizeof(__buf))) > 0) {
          if (__out.size() < 65536) __out.append(__buf, static_cast<size_t>(__r));
        }
        close(__out_fd[0]);
        int __st = 0;
        waitpid(__pid, &__st, 0);
        double __ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - __t0).count();
        if (WIFEXITED(__st) && WEXITSTATUS(__st) == 0) {
          std::printf("<<<CASE_${nonce}_%zu_START>>>\\n%s\\n<<<CASE_${nonce}_%zu_END_MS=%.2f>>>\\n", __i, __out.c_str(), __i, __ms);
        } else {
          int __sig = WIFSIGNALED(__st) ? WTERMSIG(__st) : WEXITSTATUS(__st);
          std::printf("<<<CASE_${nonce}_%zu_ERR>>>\\nRuntime error (code/signal %d)\\n<<<CASE_${nonce}_%zu_END_MS=%.2f>>>\\n", __i, __sig, __i, __ms);
        }
        std::fflush(stdout);
        continue;
      } else {
        close(__in_fd[0]); close(__in_fd[1]); close(__out_fd[0]); close(__out_fd[1]);
      }
    }
    // Fallback if fork() is restricted: in-process streambuf redirection
    std::istringstream __iss(__cases[__i]);
    std::ostringstream __oss;
    auto* __old_in = std::cin.rdbuf(__iss.rdbuf());
    auto* __old_out = std::cout.rdbuf(__oss.rdbuf());
    std::cin.clear();
    __lib_user_main();
    std::cout.flush();
    std::cin.rdbuf(__old_in);
    std::cout.rdbuf(__old_out);
    double __ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - __t0).count();
    std::printf("<<<CASE_${nonce}_%zu_START>>>\\n%s\\n<<<CASE_${nonce}_%zu_END_MS=%.2f>>>\\n", __i, __oss.str().c_str(), __i, __ms);
    std::fflush(stdout);
  }
  return 0;
}
`;
}

function buildJavaBatchDriver(userCode: string, inputs: string[], nonce: string): string {
  // Pull import statements to the top of the single compilation unit, rename user's Main class -> __LibUserMain
  const importLines: string[] = [];
  const bodyLines: string[] = [];
  for (const line of userCode.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*import\s+/.test(line)) importLines.push(line);
    else if (/^\s*package\s+/.test(line)) continue;
    else bodyLines.push(line);
  }
  let userBody = bodyLines.join('\n').replace(/\bpublic\s+(?=(?:(?:final|abstract)\s+)*class\s+)/g, '');
  let targetClass = '__LibUserMain';
  if (/\bclass\s+Main\b/.test(userBody)) {
    userBody = userBody.replace(/\bMain\b/g, '__LibUserMain');
  } else {
    const m = userBody.match(/\bclass\s+([A-Za-z_]\w*)/);
    if (m?.[1]) targetClass = m[1];
  }

  const encodedCases = inputs.map((inp) => JSON.stringify(toBase64Utf8(inp))).join(', ');
  return `${importLines.join('\n')}
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

${userBody}

public class Main {
  public static void main(String[] args) {
    String[] __cases = new String[] { ${encodedCases} };
    InputStream __origIn = System.in;
    PrintStream __origOut = System.out;
    for (int __i = 0; __i < __cases.length; __i++) {
      byte[] __bytes = Base64.getDecoder().decode(__cases[__i]);
      ByteArrayOutputStream __baos = new ByteArrayOutputStream();
      System.setIn(new ByteArrayInputStream(__bytes));
      System.setOut(new PrintStream(__baos, true, StandardCharsets.UTF_8));
      long __t0 = System.nanoTime();
      String __err = null;
      try {
        ${targetClass}.main(new String[0]);
        System.out.flush();
      } catch (Throwable __ex) {
        __err = __ex.getClass().getSimpleName() + ": " + String.valueOf(__ex.getMessage());
      } finally {
        System.setIn(__origIn);
        System.setOut(__origOut);
      }
      double __ms = (System.nanoTime() - __t0) / 1_000_000.0;
      if (__err != null) {
        __origOut.printf("<<<CASE_${nonce}_%d_ERR>>>%n%s%n<<<CASE_${nonce}_%d_END_MS=%.2f>>>%n", __i, __err, __i, __ms);
      } else {
        __origOut.printf("<<<CASE_${nonce}_%d_START>>>%n%s%n<<<CASE_${nonce}_%d_END_MS=%.2f>>>%n", __i, __baos.toString(StandardCharsets.UTF_8), __i, __ms);
      }
      __origOut.flush();
    }
  }
}
`;
}

async function executeTestBatch(
  language: CodeLang,
  code: string,
  cases: { input: string; output?: string }[],
): Promise<{
  engine: string;
  status: string;
  compileOutput: string;
  stderr: string;
  runtimeMs: number | null;
  memoryKb: number | null;
  error?: string;
  results: { index: number; actual: string; runtimeMs: number | null; error?: string }[];
}> {
  if (cases.length === 1) {
    const r = await runCode({ language, code, stdin: cases[0]!.input, timeoutMs: 12_000 });
    return {
      engine: r.engine,
      status: r.status,
      compileOutput: r.compileOutput,
      stderr: r.stderr,
      runtimeMs: r.runtimeMs,
      memoryKb: r.memoryKb,
      error: r.error,
      results: [
        {
          index: 0,
          actual: r.stdout,
          runtimeMs: r.runtimeMs,
          ...(r.status !== 'ok' ? { error: r.error || r.stderr || r.compileOutput || r.status } : {}),
        },
      ],
    };
  }

  const nonce = crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
  const inputs = cases.map((c) => c.input);
  const driverCode =
    language === 'python'
      ? buildPythonBatchDriver(code, inputs, nonce)
      : language === 'cpp'
        ? buildCppBatchDriver(code, inputs, nonce)
        : buildJavaBatchDriver(code, inputs, nonce);

  const batch = await runDsaBatch({
    language,
    driverCode,
    caseCount: cases.length,
    nonce,
    timeoutMs: 14_000,
  });

  const byIdx = new Map(batch.cases.map((c) => [c.index, c]));
  const results = cases.map((_, idx) => {
    const hit = byIdx.get(idx);
    if (hit) {
      return {
        index: idx,
        actual: hit.stdout,
        runtimeMs: hit.runtimeMs,
        ...(hit.error ? { error: hit.error } : {}),
      };
    }
    return {
      index: idx,
      actual: '',
      runtimeMs: null,
      error: batch.status === 'timeout' ? 'Time Limit Exceeded' : batch.error || batch.stderr || 'No output produced',
    };
  });

  return {
    engine: batch.engine,
    status: batch.status,
    compileOutput: batch.compileOutput,
    stderr: batch.stderr,
    runtimeMs: batch.runtimeMs,
    memoryKb: batch.memoryKb,
    error: batch.error,
    results,
  };
}

// ---------- REST Handlers: /api/dsa/* ----------

export async function handleDsaProblems(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (request.method !== 'GET') return dsaJson({ error: 'method not allowed' }, 405);
  const [index, progMap] = await Promise.all([getDsaIndex(env, ctx), listDsaProgress(env)]);
  if (!index) return dsaJson({ error: 'DSA problem bank not found in R2' }, 503);

  let solvedCount = 0;
  let attemptedCount = 0;
  const problems = index.problems.map((p) => {
    const st = progMap.get(p.id);
    const status = st?.status === 'solved' ? 'solved' : st?.status === 'attempted' ? 'attempted' : 'none';
    if (status === 'solved') solvedCount++;
    else if (status === 'attempted') attemptedCount++;
    return {
      ...p,
      status,
      ...(st?.bestLang ? { bestLang: st.bestLang } : {}),
      ...(st?.bestRuntimeMs !== null && st?.bestRuntimeMs !== undefined ? { bestRuntimeMs: st.bestRuntimeMs } : {}),
      ...(st?.bestMemoryKb !== null && st?.bestMemoryKb !== undefined ? { bestMemoryKb: st.bestMemoryKb } : {}),
      ...(st?.solvedAt ? { solvedAt: st.solvedAt } : {}),
    };
  });

  return dsaJson({
    total: index.total,
    solvedCount,
    attemptedCount,
    counts: index.counts,
    topics: index.topics,
    problems,
  });
}

export async function handleDsaProblem(request: Request, url: URL, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (request.method !== 'GET') return dsaJson({ error: 'method not allowed' }, 405);
  const id = url.searchParams.get('id')?.trim() || '';
  if (!id) return dsaJson({ error: 'id is required' }, 400);

  const problem = await getDsaProblemById(env, ctx, id);
  if (!problem) return dsaJson({ error: 'DSA problem not found' }, 404);

  const [progMap, latestCode, submissions, latestGrade] = await Promise.all([
    listDsaProgress(env),
    getLatestDsaCodeByLang(env, problem.id),
    listDsaSubmissions(env, problem.id, 12),
    getLatestProblemGrade(env, problem.id, 'dsa'),
  ]);

  return dsaJson({
    problem,
    progress: progMap.get(problem.id) ?? null,
    latestCode,
    submissions,
    latestGrade,
  });
}

export async function handleDsaRun(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (request.method !== 'POST') return dsaJson({ error: 'method not allowed' }, 405);
  let body: { problemId?: unknown; language?: unknown; code?: unknown; customStdin?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return dsaJson({ error: 'invalid JSON' }, 400);
  }

  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : '';
  if (!problemId) return dsaJson({ error: 'problemId is required' }, 400);
  if (!isSupportedCodeLang(body.language)) return dsaJson({ error: 'language must be cpp, python, or java' }, 400);
  const code = typeof body.code === 'string' ? body.code : '';
  if (!code.trim()) return dsaJson({ error: 'code is required' }, 400);
  const enc = new TextEncoder();
  if (enc.encode(code).byteLength > MAX_CODE_BYTES) return dsaJson({ error: 'code exceeds 64 KiB limit' }, 400);

  const problem = await getDsaProblemById(env, ctx, problemId);
  if (!problem) return dsaJson({ error: 'DSA problem not found' }, 404);

  if (typeof body.customStdin === 'string' && body.customStdin.length > 0) {
    if (enc.encode(body.customStdin).byteLength > MAX_STDIN_BYTES) {
      return dsaJson({ error: 'customStdin exceeds 128 KiB limit' }, 400);
    }
    const r = await runCode({ language: body.language, code, stdin: body.customStdin, timeoutMs: 12_000 });
    return dsaJson({
      ok: r.ok,
      custom: true,
      engine: r.engine,
      status: r.status,
      compileOutput: r.compileOutput,
      stderr: r.stderr,
      runtimeMs: r.runtimeMs,
      memoryKb: r.memoryKb,
      cases: [
        {
          index: 0,
          input: body.customStdin,
          actual: r.stdout,
          passed: r.ok,
          status: r.status,
          timeMs: r.runtimeMs,
          ...(r.compileOutput ? { compileOutput: r.compileOutput } : {}),
          ...(r.error ? { error: r.error } : {}),
        },
      ],
    });
  }

  const examples = problem.examples ?? [];
  if (!examples.length) return dsaJson({ error: 'problem has no sample cases' }, 400);

  const batch = await executeTestBatch(body.language, code, examples);
  if (batch.status === 'compile_error' || batch.status === 'engine_error') {
    return dsaJson({
      ok: false,
      engine: batch.engine,
      status: batch.status,
      compileOutput: batch.compileOutput,
      stderr: batch.stderr,
      runtimeMs: batch.runtimeMs,
      memoryKb: batch.memoryKb,
      error: batch.error,
      passedCount: 0,
      totalCount: examples.length,
      cases: examples.map((ex, i) => ({
        index: i,
        input: ex.input,
        expected: ex.output,
        actual: '',
        passed: false,
        status: batch.status,
        timeMs: null,
        compileOutput: batch.compileOutput,
      })),
    });
  }

  const cases = examples.map((ex, i) => {
    const res = batch.results[i];
    const hasErr = Boolean(res?.error);
    const passed = !hasErr && outputsMatch(ex.output, res?.actual ?? '');
    return {
      index: i,
      input: ex.input,
      expected: ex.output,
      actual: normalizeOutput(res?.actual ?? ''),
      passed,
      status: hasErr ? (res?.error?.includes('Time Limit') ? 'timeout' : 'runtime_error') : passed ? 'accepted' : 'wrong_answer',
      timeMs: res?.runtimeMs ?? null,
      ...(res?.error ? { error: res.error } : {}),
    };
  });
  const passedCount = cases.filter((c) => c.passed).length;

  return dsaJson({
    ok: passedCount === cases.length,
    engine: batch.engine,
    status: passedCount === cases.length ? 'ok' : batch.status,
    compileOutput: batch.compileOutput,
    stderr: batch.stderr,
    runtimeMs: batch.runtimeMs,
    memoryKb: batch.memoryKb,
    passedCount,
    totalCount: cases.length,
    cases,
  });
}

export async function handleDsaSubmit(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
  opts?: { guest?: boolean },
): Promise<Response> {
  if (request.method !== 'POST') return dsaJson({ error: 'method not allowed' }, 405);
  let body: { problemId?: unknown; language?: unknown; code?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return dsaJson({ error: 'invalid JSON' }, 400);
  }

  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : '';
  if (!problemId) return dsaJson({ error: 'problemId is required' }, 400);
  if (!isSupportedCodeLang(body.language)) return dsaJson({ error: 'language must be cpp, python, or java' }, 400);
  const code = typeof body.code === 'string' ? body.code : '';
  if (!code.trim()) return dsaJson({ error: 'code is required' }, 400);
  if (new TextEncoder().encode(code).byteLength > MAX_CODE_BYTES) return dsaJson({ error: 'code exceeds 64 KiB limit' }, 400);

  const problem = await getDsaProblemById(env, ctx, problemId);
  if (!problem) return dsaJson({ error: 'DSA problem not found' }, 404);

  const hidden = await getDsaHiddenTests(env, ctx, problem.id);
  const allCases = [
    ...(problem.examples ?? []).map((ex) => ({ input: ex.input, output: ex.output, isHidden: false })),
    ...hidden.map((t) => ({ input: t.input, output: t.output, isHidden: true })),
  ];
  if (!allCases.length) return dsaJson({ error: 'no testcases configured for this problem' }, 500);

  // Run in chunks of <= 15 cases (typically 1 single compile-and-run for all ~12 cases!)
  const CHUNK_SIZE = 15;
  let passedCount = 0;
  let maxRuntimeMs: number | null = null;
  let maxMemoryKb: number | null = null;
  let lastEngine = 'none';
  let compileOutput = '';
  let stderr = '';
  let verdict = 'Accepted';
  let failedCase:
    | { index: number; isHidden: boolean; inputPreview: string; expectedPreview: string; actualPreview: string; error?: string }
    | undefined;

  for (let offset = 0; offset < allCases.length; offset += CHUNK_SIZE) {
    const chunk = allCases.slice(offset, offset + CHUNK_SIZE);
    const batch = await executeTestBatch(body.language, code, chunk);
    lastEngine = batch.engine;
    if (batch.compileOutput) compileOutput = batch.compileOutput;
    if (batch.stderr) stderr = batch.stderr;
    if (batch.runtimeMs !== null) maxRuntimeMs = maxRuntimeMs === null ? batch.runtimeMs : Math.max(maxRuntimeMs, batch.runtimeMs);
    if (batch.memoryKb !== null) maxMemoryKb = maxMemoryKb === null ? batch.memoryKb : Math.max(maxMemoryKb, batch.memoryKb);

    if (batch.status === 'compile_error') {
      verdict = 'Compilation Error';
      break;
    }
    if (batch.status === 'engine_error') {
      verdict = 'Judge Error';
      break;
    }

    for (let i = 0; i < chunk.length; i++) {
      const tc = chunk[i]!;
      const res = batch.results[i];
      if (res?.runtimeMs !== null && res?.runtimeMs !== undefined) {
        maxRuntimeMs = maxRuntimeMs === null ? res.runtimeMs : Math.max(maxRuntimeMs, res.runtimeMs);
      }
      const hasErr = Boolean(res?.error);
      const ok = !hasErr && outputsMatch(tc.output, res?.actual ?? '');
      if (ok) {
        passedCount++;
      } else if (!failedCase) {
        verdict = hasErr ? (res?.error?.includes('Time Limit') ? 'Time Limit Exceeded' : 'Runtime Error') : 'Wrong Answer';
        failedCase = {
          index: offset + i + 1,
          isHidden: tc.isHidden,
          inputPreview: tc.input.slice(0, 400),
          expectedPreview: normalizeOutput(tc.output).slice(0, 400),
          actualPreview: normalizeOutput(res?.actual ?? '').slice(0, 400),
          ...(res?.error ? { error: res.error } : {}),
        };
      }
    }
    if (verdict !== 'Accepted') break;
  }

  if (opts?.guest) {
    const now = new Date().toISOString();
    const accepted = verdict === 'Accepted';
    return dsaJson({
      ok: accepted,
      verdict,
      passedCount,
      totalCount: allCases.length,
      runtimeMs: maxRuntimeMs,
      memoryKb: maxMemoryKb,
      engine: lastEngine,
      ...(compileOutput ? { compileOutput } : {}),
      ...(stderr ? { stderr } : {}),
      ...(failedCase ? { failedCase } : {}),
      submission: {
        id: crypto.randomUUID(),
        problemId: problem.id,
        language: body.language,
        code,
        verdict,
        passedCount,
        totalCount: allCases.length,
        runtimeMs: maxRuntimeMs,
        memoryKb: maxMemoryKb,
        createdAt: now,
      },
      progress: {
        problemId: problem.id,
        status: accepted ? 'solved' : 'attempted',
        bestLang: accepted ? body.language : null,
        bestRuntimeMs: accepted ? maxRuntimeMs : null,
        bestMemoryKb: accepted ? maxMemoryKb : null,
        solvedAt: accepted ? now : null,
        updatedAt: now,
      },
    });
  }

  const saved = await recordDsaSubmission(env, {
    problemId: problem.id,
    language: body.language,
    code,
    verdict,
    passedCount,
    totalCount: allCases.length,
    runtimeMs: maxRuntimeMs,
    memoryKb: maxMemoryKb,
  });

  return dsaJson({
    ok: verdict === 'Accepted',
    verdict,
    passedCount,
    totalCount: allCases.length,
    runtimeMs: maxRuntimeMs,
    memoryKb: maxMemoryKb,
    engine: lastEngine,
    ...(compileOutput ? { compileOutput } : {}),
    ...(stderr ? { stderr } : {}),
    ...(failedCase ? { failedCase } : {}),
    submission: saved.submission,
    progress: saved.progress,
  });
}

// ---------- Strict Blind Rubric Grader (GET/POST /api/problems/grade — ZERO TOOLS!) ----------

export interface RubricDimension {
  name: string;
  score: number;
  maxScore: number;
  feedback: string;
}

export interface ProblemGradeReport {
  totalScore: number;
  verdict: string;
  summary: string;
  dimensions: RubricDimension[];
  strengths: string[];
  flaws: string[];
  fixes: string[];
  model?: string;
}

const DESIGN_SCAFFOLD_LINES = [
  'REQUIREMENTS & CONSTRAINTS',
  'CAPACITY & BACK-OF-ENVELOPE',
  'ESTIMATES & SCALE',
  'CORE APIS & DATA MODEL',
  'ARCHITECTURE & DATA MODEL',
  'HIGH-LEVEL ARCHITECTURE',
  'DATA MODEL & STORAGE',
  'BOTTLENECKS & TRADE-OFFS',
  'BOTTLENECKS & TRADEOFFS',
  'FAILURE MODES & TRADE-OFFS',
  'FAILURE MODES & TRADEOFFS',
  'SCALING, BOTTLENECKS & FAILURE MODES',
  'YÊU CẦU & RÀNG BUỘC',
  'ƯỚC LƯỢNG TẢI & DUNG LƯỢNG',
  'KIẾN TRÚC TỔNG THỂ',
  'MÔ HÌNH DỮ LIỆU & LƯU TRỮ',
  'MỞ RỘNG, ĐIỂM NGHẼN & XỬ LÝ LỖI',
  'Functional requirements',
  'Non-functional requirements',
  'QPS / Storage / Bandwidth',
  'API & Core components',
  'Bottlenecks & Failure modes',
];

function stripDesignScaffold(rawNotes: string): string {
  const lines = rawNotes
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^[\s#*\-•]+/, '').trim())
    .filter((l) => {
      if (!l) return false;
      const upper = l.replace(/[:.\s]+$/, '').toUpperCase();
      return !DESIGN_SCAFFOLD_LINES.some((s) => upper === s.toUpperCase() || l.toLowerCase() === s.toLowerCase());
    });
  return lines.join('\n').trim();
}

function hasRealDiagram(diagramSummary: string): boolean {
  const s = diagramSummary.trim();
  if (!s || s.length < 12) return false;
  if (/^\(?\s*(empty|no components|none|0 elements|canvas empty|chưa có)/i.test(s)) return false;
  return true;
}

function stripCodeCommentsAndSpace(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/#[^\n]*/g, '')
    .replace(/\s+/g, '');
}

function makeEmptyGradeReport(kind: 'design' | 'dsa', lang: 'en' | 'vi'): ProblemGradeReport {
  const vi = lang === 'vi';
  const dims =
    kind === 'design'
      ? [
          {
            name: vi ? 'Yêu cầu & Ước lượng tải' : 'Requirements & Capacity Math',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Chưa có phân tích yêu cầu hoặc ước lượng QPS/lưu trữ.' : 'No requirements breakdown or capacity math submitted.',
          },
          {
            name: vi ? 'Kiến trúc & Luồng dữ liệu' : 'Architecture & Data Flow',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Chưa có sơ đồ thành phần hoặc mô tả luồng đọc/ghi.' : 'No architecture diagram or read/write path submitted.',
          },
          {
            name: vi ? 'Mô hình dữ liệu & Mở rộng' : 'Data Model & Scaling',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Chưa nêu lược đồ dữ liệu, chỉ mục hoặc chiến lược phân mảnh.' : 'No schema, indexing, or sharding design submitted.',
          },
          {
            name: vi ? 'Độ tin cậy & Đánh đổi' : 'Reliability & Trade-offs',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Chưa phân tích SPOF, lỗi mạng hoặc các đánh đổi kỹ thuật.' : 'No failure modes, SPOF analysis, or trade-offs submitted.',
          },
        ]
      : [
          {
            name: vi ? 'Tính đúng & Trường hợp biên' : 'Correctness & Edge Cases',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Chưa có lời giải thực tế (mã nguồn trống hoặc còn nguyên khung mẫu).' : 'No implementation submitted (empty or untouched starter code).',
          },
          {
            name: vi ? 'Độ phức tạp Thời gian & Bộ nhớ' : 'Time & Space Complexity',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Không thể đánh giá độ phức tạp khi chưa có thuật toán.' : 'Cannot evaluate complexity without an implemented algorithm.',
          },
          {
            name: vi ? 'Cấu trúc & Chất lượng mã' : 'Code Clarity & Structure',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Chưa có mã xử lý I/O và thuật toán.' : 'No logic implemented inside starter template.',
          },
          {
            name: vi ? 'Ràng buộc & An toàn biên' : 'Constraints & Robustness',
            score: 0,
            maxScore: 25,
            feedback: vi ? 'Chưa xử lý ràng buộc đầu vào hoặc tràn số.' : 'Constraints and boundary conditions not addressed.',
          },
        ];

  return {
    totalScore: 0,
    verdict: vi ? 'Chưa làm bài' : 'Not Attempted',
    summary:
      kind === 'design'
        ? vi
          ? 'Bài nộp chưa có sơ đồ kiến trúc hay ghi chú thiết kế thực tế. Hãy vẽ các thành phần chính trên bảng vẽ và ghi rõ luồng đọc/ghi, ước lượng tải rồi chấm lại.'
          : 'No real architecture diagram or design notes were submitted. Sketch the core components on the canvas and write your read/write path and capacity estimates before grading.'
        : vi
          ? 'Mã nguồn đang trống hoặc giống hệt khung mẫu ban đầu. Hãy cài đặt thuật toán và chạy thử trước khi chấm điểm.'
          : 'Submitted code is empty or identical to the starter template. Implement your algorithm and run sample tests before grading.',
    dimensions: dims,
    strengths: [],
    flaws: [
      kind === 'design'
        ? vi
          ? 'Chưa có sơ đồ thành phần và chưa có ghi chú kỹ thuật nào ngoài khung gợi ý.'
          : 'No architecture topology or substantive design notes provided.'
        : vi
          ? 'Chưa viết thuật toán nào ngoài mã khung ban đầu.'
          : 'No algorithm implemented beyond the starter template.',
    ],
    fixes: [
      kind === 'design'
        ? vi
          ? 'Vẽ luồng Client -> API Gateway -> Service -> Cache/DB và ghi cụ thể QPS, schema, và cách xử lý điểm nghẽn.'
          : 'Draw the Client -> Gateway -> Service -> Cache/DB topology and specify QPS math, data schema, and bottleneck mitigations.'
        : vi
          ? 'Đọc đầu vào chuẩn, cài đặt thuật toán mục tiêu, nhấn Run kiểm tra ví dụ rồi chấm lại.'
          : 'Parse stdin, implement the target algorithm, verify on sample cases with Run, then re-grade.',
    ],
    model: 'deterministic-guard',
  };
}

function stripHtmlBrief(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const p = JSON.parse(cleaned);
    if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
  } catch {}
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      const p = JSON.parse(cleaned.slice(first, last + 1));
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {}
  }
  return null;
}

async function callBlindGraderLlm(
  env: Env,
  systemInstruction: string,
  userPrompt: string,
): Promise<{ report: Record<string, unknown>; model: string } | null> {
  const apiKey = env.GEMINI_API_KEY?.trim() || '';
  if (apiKey) {
    // Strictly ZERO tools passed — completely isolated blind rubric evaluation!
    for (const model of ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen']) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 24_000);
      try {
        const body = {
          model,
          store: false,
          system_instruction: systemInstruction,
          input: userPrompt,
          generation_config: { thinking_level: 'low' },
        };
        let res: Response;
        if (env.GEMINI_RELAY) {
          const id = env.GEMINI_RELAY.idFromName('gemini-wnam-v1');
          const stub = env.GEMINI_RELAY.get(id, { locationHint: 'wnam' });
          res = await stub.fetch('https://gemini-relay.internal/interactions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ apiKey, body, stream: false, timeoutMs: 22_000 }),
            signal: ac.signal,
          });
        } else {
          res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
            method: 'POST',
            headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: ac.signal,
          });
        }
        clearTimeout(timer);
        if (!res.ok) continue;
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        let text = '';
        if (typeof data?.output_text === 'string') text = data.output_text;
        else {
          const steps = (data?.outputs ?? data?.steps) as Record<string, unknown>[] | undefined;
          if (Array.isArray(steps)) {
            for (const st of steps) {
              if ((st.type === 'text' || st.type === 'model_output') && typeof st.text === 'string') text += st.text;
              else if (Array.isArray(st.content)) {
                for (const p of st.content as Record<string, unknown>[]) {
                  if (p?.type === 'text' && typeof p.text === 'string') text += p.text;
                }
              }
            }
          }
        }
        const parsed = extractJsonObject(text);
        if (parsed) return { report: parsed, model };
      } catch {
        clearTimeout(timer);
      }
    }
  }

  if (env.AI) {
    try {
      const out = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userPrompt },
        ],
        stream: false,
        max_tokens: 1800,
      });
      const text =
        out && typeof out === 'object' && 'response' in out && typeof (out as { response?: unknown }).response === 'string'
          ? (out as { response: string }).response
          : '';
      const parsed = extractJsonObject(text);
      if (parsed) return { report: parsed, model: 'llama-3.3-70b-instruct-fp8-fast' };
    } catch {}
  }

  return null;
}

function normalizeGradeReport(raw: Record<string, unknown>, kind: 'design' | 'dsa', lang: 'en' | 'vi', model: string): ProblemGradeReport {
  const fallbackNames =
    kind === 'design'
      ? lang === 'vi'
        ? ['Yêu cầu & Ước lượng tải', 'Kiến trúc & Luồng dữ liệu', 'Mô hình dữ liệu & Mở rộng', 'Độ tin cậy & Đánh đổi']
        : ['Requirements & Capacity Math', 'Architecture & Data Flow', 'Data Model & Scaling', 'Reliability & Trade-offs']
      : lang === 'vi'
        ? ['Tính đúng & Trường hợp biên', 'Độ phức tạp Thời gian & Bộ nhớ', 'Cấu trúc & Chất lượng mã', 'Ràng buộc & An toàn biên']
        : ['Correctness & Edge Cases', 'Time & Space Complexity', 'Code Clarity & Structure', 'Constraints & Robustness'];

  const rawDims = Array.isArray(raw.dimensions) ? (raw.dimensions as Record<string, unknown>[]) : [];
  const dimensions: RubricDimension[] = fallbackNames.map((defName, i) => {
    const d = rawDims[i] ?? {};
    const maxScore = typeof d.maxScore === 'number' && d.maxScore > 0 ? Math.round(d.maxScore) : 25;
    const score = typeof d.score === 'number' && Number.isFinite(d.score) ? Math.max(0, Math.min(maxScore, Math.round(d.score))) : 0;
    return {
      name: typeof d.name === 'string' && d.name.trim() ? d.name.trim() : defName,
      score,
      maxScore,
      feedback: typeof d.feedback === 'string' ? d.feedback.trim() : '',
    };
  });

  const sumScore = dimensions.reduce((acc, d) => acc + d.score, 0);
  const rawTotal = typeof raw.totalScore === 'number' && Number.isFinite(raw.totalScore) ? Math.round(raw.totalScore) : sumScore;
  const totalScore = Math.max(0, Math.min(100, rawDims.length === 4 ? sumScore : rawTotal));

  const toStrArr = (v: unknown) =>
    Array.isArray(v)
      ? v
          .map((x) => String(x || '').trim())
          .filter(Boolean)
          .slice(0, 6)
      : [];

  const defaultVerdict =
    totalScore >= 85
      ? lang === 'vi'
        ? 'Xuất sắc'
        : 'Strong Hire / Optimal'
      : totalScore >= 65
        ? lang === 'vi'
          ? 'Đạt yêu cầu'
          : 'Solid / Pass'
        : totalScore >= 40
          ? lang === 'vi'
            ? 'Cần bổ sung'
            : 'Needs Work'
          : lang === 'vi'
            ? 'Chưa đạt'
            : 'Insufficient';

  return {
    totalScore,
    verdict: typeof raw.verdict === 'string' && raw.verdict.trim() ? raw.verdict.trim() : defaultVerdict,
    summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
    dimensions,
    strengths: toStrArr(raw.strengths),
    flaws: toStrArr(raw.flaws ?? raw.missing),
    fixes: toStrArr(raw.fixes ?? raw.concreteFixes),
    model,
  };
}

export async function handleProblemsGrade(
  request: Request,
  url: URL,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const method = request.method.toUpperCase();

  if (method === 'GET') {
    const problemId = url.searchParams.get('problemId')?.trim() || '';
    const kind = url.searchParams.get('kind')?.trim() || undefined;
    if (!problemId) return dsaJson({ error: 'problemId is required' }, 400);
    const grade = await getLatestProblemGrade(env, problemId, kind);
    return dsaJson({ grade });
  }

  if (method !== 'POST') return dsaJson({ error: 'method not allowed' }, 405);

  let body: {
    kind?: unknown;
    problemId?: unknown;
    diagramSummary?: unknown;
    notes?: unknown;
    code?: unknown;
    language?: unknown;
    verdictSummary?: unknown;
    lang?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return dsaJson({ error: 'invalid JSON' }, 400);
  }

  const kind = body.kind === 'dsa' ? 'dsa' : body.kind === 'design' ? 'design' : null;
  if (!kind) return dsaJson({ error: 'kind must be "design" or "dsa"' }, 400);
  const problemId = typeof body.problemId === 'string' ? body.problemId.trim() : '';
  if (!problemId) return dsaJson({ error: 'problemId is required' }, 400);

  const diagramSummary = typeof body.diagramSummary === 'string' ? body.diagramSummary.trim() : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  const code = typeof body.code === 'string' ? body.code : '';
  const language = isSupportedCodeLang(body.language) ? body.language : 'cpp';
  const verdictSummary = typeof body.verdictSummary === 'string' ? body.verdictSummary.trim() : '';
  const uiLang: 'en' | 'vi' =
    body.lang === 'vi' || body.lang === 'en' ? body.lang : detectMessageLang(notes || diagramSummary, 'en');

  let problemSpec = '';
  if (kind === 'design') {
    const meaningfulNotes = stripDesignScaffold(notes);
    if (!hasRealDiagram(diagramSummary) && meaningfulNotes.length < 25) {
      const emptyReport = makeEmptyGradeReport('design', uiLang);
      const saved = await saveProblemGrade(env, {
        problemId,
        kind: 'design',
        score: 0,
        report: emptyReport as unknown as Record<string, unknown>,
      });
      return dsaJson({ ok: true, score: 0, grade: saved, ...emptyReport });
    }

    const catalog = await getCatalog(env, ctx);
    const prob = catalog.problems.find((p) => p.id === problemId);
    if (!prob) return dsaJson({ error: 'unknown design problem' }, 404);
    let brief = prob.promptHtml ? stripHtmlBrief(prob.promptHtml).slice(0, 2600) : '';
    if (!brief && prob.docPath) {
      const rendered = await getRenderedDoc(env, ctx, prob.sourceId, prob.docPath);
      brief = rendered?.html ? stripHtmlBrief(rendered.html).slice(0, 2600) : '';
    }
    problemSpec = `Design Problem: ${prob.title} (${prob.category})\nPrompt summary:\n${brief || prob.title}`;
  } else {
    const prob = await getDsaProblemById(env, ctx, problemId);
    if (!prob) return dsaJson({ error: 'unknown DSA problem' }, 404);
    const starter = prob.starterCode?.[language] ?? '';
    const normCode = stripCodeCommentsAndSpace(code);
    const normStarter = stripCodeCommentsAndSpace(starter);
    const isEmptyStarterStub =
      !normCode ||
      normCode === normStarter ||
      normCode.length < 20 ||
      /voidsolve\(\)\{\}/.test(normCode) ||
      /ifnotdata:returnif__name__/.test(normCode) ||
      /StringBuilderout=newStringBuilder\(\);System\.out\.print\(out\.toString\(\)\);/.test(normCode);
    if (isEmptyStarterStub) {
      const emptyReport = makeEmptyGradeReport('dsa', uiLang);
      const saved = await saveProblemGrade(env, {
        problemId: prob.id,
        kind: 'dsa',
        score: 0,
        report: emptyReport as unknown as Record<string, unknown>,
      });
      return dsaJson({ ok: true, score: 0, grade: saved, ...emptyReport });
    }

    problemSpec = [
      `DSA Problem #${prob.number}: ${prob.title} (${prob.difficulty}, ${prob.topic})`,
      `Statement: ${prob.statementEn}`,
      `Input: ${prob.inputFormatEn}`,
      `Output: ${prob.outputFormatEn}`,
      `Constraints: ${prob.constraints}`,
      `Target Optimal Complexity: Time ${prob.targetComplexity?.time ?? 'optimal'}, Space ${prob.targetComplexity?.space ?? 'optimal'}`,
    ].join('\n');
  }

  const systemInstruction = [
    'You are a strict, blind Staff-level engineering rubric grader. You have ZERO access to external books or solutions.',
    'Grade ONLY the candidate submission provided below against the problem requirements and engineering rigor.',
    'Be honest and rigorous: never inflate scores for vague buzzwords, missing math, unhandled edge cases, or suboptimal complexity.',
    uiLang === 'vi'
      ? 'Write all feedback, verdict, summary, strengths, flaws, and fixes in crisp, natural Vietnamese (keeping CS/Systems/Algorithm technical terms like QPS, SPOF, B-Tree, O(n log n), hash table in English).'
      : 'Write all feedback, verdict, summary, strengths, flaws, and fixes in crisp, direct technical English.',
    'Return ONLY a single valid JSON object (no markdown fences, no commentary) matching this exact schema:',
    '{"totalScore":0,"verdict":"...","summary":"2 sentences max","dimensions":[{"name":"...","score":0,"maxScore":25,"feedback":"1-2 concrete sentences"},{"name":"...","score":0,"maxScore":25,"feedback":"..."},{"name":"...","score":0,"maxScore":25,"feedback":"..."},{"name":"...","score":0,"maxScore":25,"feedback":"..."}],"strengths":["..."],"flaws":["..."],"fixes":["..."]}',
    kind === 'design'
      ? 'The 4 dimensions MUST cover (25 pts each): (1) Requirements & Capacity Math, (2) Architecture & Data Flow, (3) Data Model & Scaling, (4) Reliability & Trade-offs.'
      : 'The 4 dimensions MUST cover (25 pts each): (1) Correctness & Edge Cases, (2) Time & Space Complexity vs target, (3) Code Clarity & Structure, (4) Constraints & Robustness.',
  ].join('\n');

  const userPrompt =
    kind === 'design'
      ? `${problemSpec}\n\n--- CANDIDATE SUBMISSION ---\nExcalidraw Diagram Topology:\n${diagramSummary || '(none drawn)'}\n\nCandidate Plain-Text Notes:\n${notes.slice(0, 8000) || '(none)'}`
      : `${problemSpec}\n\n--- CANDIDATE SUBMISSION ---\nLanguage: ${language}\nJudge Verdict Context: ${verdictSummary || 'Not yet judged'}\n\nCode:\n${code.slice(0, 12000)}`;

  const llm = await callBlindGraderLlm(env, systemInstruction, userPrompt);
  if (!llm) {
    return dsaJson({ error: 'Grader service temporarily unavailable' }, 503);
  }

  const report = normalizeGradeReport(llm.report, kind, uiLang, llm.model);
  const saved = await saveProblemGrade(env, {
    problemId,
    kind,
    score: report.totalScore,
    report: report as unknown as Record<string, unknown>,
  });

  return dsaJson({ ok: true, score: report.totalScore, grade: saved, ...report });
}
