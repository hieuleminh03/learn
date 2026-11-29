import { DurableObject } from 'cloudflare:workers';
import {
  buildStudySystemPrompt,
  detectMessageLang,
  formatStudyContextBlock,
} from './ai-prompts';
import { isSupportedCodeLang, MAX_CODE_BYTES, MAX_STDIN_BYTES, runCode } from './code-runner';
import {
  appendAiMessage,
  createAiThread,
  deleteAiTaskFile,
  deleteAiThread,
  getAiThreadWithMessages,
  listAiTaskFiles,
  listAiThreads,
  updateAiThread,
  upsertAiTaskFile,
  type AiCitationItem,
  type AiTaskFile,
  type AiToolTraceEntry,
} from './d1';
import type { AuthContext, Env } from './env';
import { docHref, getCatalog, getSourceToc } from './r2';
import {
  extractAiKeywords,
  findSources,
  readDocSectionForAi,
  searchLibraryForAi,
  searchPersonalForAi,
  type CloudSearchKind,
} from './search';

/**
 * Lightweight US-West (`wnam`) relay so Vietnam edge traffic routed via `HKG`
 * never hits `400 User location is not supported` on `generativelanguage.googleapis.com`.
 */
export class GeminiRelay extends DurableObject<Env> {
  override async fetch(request: Request): Promise<Response> {
    const payload = (await request.json()) as {
      apiKey: string;
      body: Record<string, unknown>;
      stream?: boolean;
      timeoutMs?: number;
    };
    const endpoint =
      payload.stream === false
        ? 'https://generativelanguage.googleapis.com/v1beta/interactions'
        : 'https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse';
    const ac = new AbortController();
    const headerTimeoutMs = Math.min(60_000, Math.max(5_000, payload.timeoutMs ?? 18_000));
    const timer = setTimeout(() => ac.abort(), headerTimeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'x-goog-api-key': payload.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload.body),
        signal: ac.signal,
      });
      clearTimeout(timer);
      return res;
    } catch (err) {
      clearTimeout(timer);
      const isAbort = (err as Error)?.name === 'AbortError';
      return new Response(JSON.stringify({ error: isAbort ? 'Gemini upstream timeout' : (err as Error)?.message || 'Gemini fetch error' }), {
        status: 504,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }
}

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiChatContext {
  pageType?: 'reader' | 'pdf' | 'problem' | 'dsa' | 'ask' | 'general' | string;
  docKey?: string;
  sourceId?: string;
  title?: string;
  heading?: string;
  page?: number;
  pageTotal?: number;
  quote?: string;
  sectionText?: string;
  diagramSummary?: string;
  notes?: string;
  code?: string;
  codeLang?: string;
  verdictSummary?: string;
}

export interface AiChatRequest {
  threadId?: string | null;
  messages: AiChatMessage[];
  model?:
    | 'auto'
    | 'gemini-4-carbon'
    | 'gemini-4-argon'
    | 'gemini-4-hydrogen'
    | 'gemini-4-neon'
    | 'gemini-3.5-flash-lite'
    | 'gemini-3.8-flash'
    | 'workers-ai';
  effort?: 'low' | 'medium' | 'high';
  taskMode?: boolean;
  lang?: 'en' | 'vi';
  mode?:
    | 'chat'
    | 'explain'
    | 'compare'
    | 'quiz'
    | 'design-review'
    | 'summarize'
    | 'diagram'
    | 'canvas'
    | 'translate'
    | 'discuss';
  scope?: 'auto' | 'doc' | 'library' | 'personal';
  pinnedSources?: string[];
  webSearch?: boolean;
  context?: AiChatContext;
  /** Legacy flag kept for backward compatibility. */
  searchLibrary?: boolean;
}

const GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-3.5-flash-lite',
] as const;
const MODEL_ALIASES: Record<string, string> = {
  'gemini-3.8-flash': 'gemini-4-hydrogen',
};
const CF_PRIMARY_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const CF_FALLBACK_MODEL = '@cf/meta/llama-3.1-8b-instruct';
const MAX_TOOL_ROUNDS = 3;
const MAX_TASK_TOOL_ROUNDS = 5;
const MAX_TASK_FILE_BYTES = 120 * 1024;

function normalizeRequestedModel(raw?: string | null): string {
  const clean = (raw || 'auto').trim();
  if (!clean) return 'auto';
  return MODEL_ALIASES[clean] ?? clean;
}

async function resolveGeminiKey(env: Env): Promise<{ key: string; source: 'secret' | 'none' }> {
  const fromEnv = env.GEMINI_API_KEY?.trim();
  if (fromEnv) return { key: fromEnv, source: 'secret' };
  return { key: '', source: 'none' };
}

const aiJson = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export async function handleAiStatus(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (request.method !== 'GET') return aiJson({ error: 'method not allowed' }, 405);
  const [resolved, catalog] = await Promise.all([resolveGeminiKey(env), getCatalog(env, ctx)]);
  const sources = catalog.sources.map((s) => ({
    id: s.id,
    title: s.title,
    domain: s.domain,
    format: s.format,
  }));
  return aiJson({
    hasGeminiKey: Boolean(resolved.key),
    hasWorkersAi: Boolean(env.AI),
    defaultModel: resolved.key ? 'gemini-4-hydrogen' : 'workers-ai',
    models: [
      { id: 'auto', label: 'Auto · Gemini 4 Cascade + Fallback' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
      { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
      { id: 'workers-ai', label: 'Workers AI' },
    ],
    sources,
  });
}

export async function handleAiConfig(_request: Request, _env: Env, _auth: AuthContext): Promise<Response> {
  return aiJson({ error: 'API key configuration is managed server-side' }, 403);
}

// ---------- Fast Zero-Tool Contextual Translation (POST /api/ai/translate) ----------

const TRANSLATE_LRU_MAX = 200;
const translateCache = new Map<string, { translation: string; targetLang: 'vi' | 'en'; model: string }>();

function translateCacheGet(key: string) {
  const hit = translateCache.get(key);
  if (!hit) return null;
  translateCache.delete(key);
  translateCache.set(key, hit);
  return hit;
}

function translateCacheSet(key: string, val: { translation: string; targetLang: 'vi' | 'en'; model: string }) {
  translateCache.set(key, val);
  if (translateCache.size > TRANSLATE_LRU_MAX) {
    const oldest = translateCache.keys().next().value;
    if (oldest !== undefined) translateCache.delete(oldest);
  }
}

function extractTextFromInteractionJson(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const obj = data as Record<string, unknown>;
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) return obj.output_text.trim();
  const list = (obj.outputs ?? obj.steps) as unknown;
  if (!Array.isArray(list)) return '';
  const parts: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const st = item as Record<string, unknown>;
    if ((st.type === 'text' || st.type === 'model_output') && typeof st.text === 'string') {
      parts.push(st.text);
    } else if (Array.isArray(st.content)) {
      for (const c of st.content as Record<string, unknown>[]) {
        if (c?.type === 'text' && typeof c.text === 'string') parts.push(c.text);
      }
    }
  }
  return parts.join('').trim();
}

async function callGeminiNonStream(
  env: Env,
  apiKey: string,
  body: Record<string, unknown>,
  timeoutMs = 6500,
): Promise<{ ok: true; text: string } | { ok: false; status: number; detail: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs + 1500);
  try {
    let res: Response;
    if (env.GEMINI_RELAY) {
      const id = env.GEMINI_RELAY.idFromName('gemini-wnam-v1');
      const stub = env.GEMINI_RELAY.get(id, { locationHint: 'wnam' });
      res = await stub.fetch('https://gemini-relay.internal/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, body, stream: false, timeoutMs }),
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
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, status: res.status, detail: txt.slice(0, 240) || `HTTP ${res.status}` };
    }
    const parsed = (await res.json().catch(() => null)) as unknown;
    const text = extractTextFromInteractionJson(parsed);
    if (!text) return { ok: false, status: 502, detail: 'Empty translation response' };
    return { ok: true, text };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, status: 504, detail: (err as Error)?.message || 'Timeout' };
  }
}

export async function handleAiTranslate(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return aiJson({ error: 'method not allowed' }, 405);

  let body: { text?: unknown; targetLang?: unknown };
  try {
    body = (await request.json()) as { text?: unknown; targetLang?: unknown };
  } catch {
    return aiJson({ error: 'invalid JSON' }, 400);
  }

  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  if (!rawText) return aiJson({ error: 'text is required' }, 400);
  if (rawText.length > 4000) return aiJson({ error: 'text exceeds 4000 character limit' }, 400);

  let targetLang: 'vi' | 'en';
  if (body.targetLang === 'vi' || body.targetLang === 'en') {
    targetLang = body.targetLang;
  } else {
    const sourceLang = detectMessageLang(rawText, 'en');
    targetLang = sourceLang === 'vi' ? 'en' : 'vi';
  }

  const cacheKey = `${targetLang}:${rawText}`;
  const cached = translateCacheGet(cacheKey);
  if (cached) {
    return aiJson({ ok: true, ...cached, cached: true });
  }

  const systemInstruction =
    targetLang === 'vi'
      ? 'You are a precise technical translator for a software engineering and math study library. Translate the user text into clear, natural, concise Vietnamese. Keep standard CS, systems, ML, and math terminology (e.g. mutex, Raft, LSM-tree, Big-O, backpropagation, API, quorum, cache, thread), code identifiers, and LaTeX formulas intact in English. Return ONLY the translated text with zero preamble, notes, or surrounding quotes.'
      : 'You are a precise technical translator for a software engineering and math study library. Translate the user text into crisp, natural technical English. Preserve code identifiers and mathematical formulas verbatim. Return ONLY the translated text with zero preamble, notes, or surrounding quotes.';

  const { key: geminiKey } = await resolveGeminiKey(env);
  if (geminiKey) {
    const fastModel = 'gemini-3.5-flash-lite';
    let attempt = await callGeminiNonStream(
      env,
      geminiKey,
      {
        model: fastModel,
        store: false,
        system_instruction: systemInstruction,
        input: rawText,
        generation_config: { thinking_level: 'minimal' },
      },
      6500,
    );
    if (!attempt.ok && attempt.status === 400) {
      attempt = await callGeminiNonStream(
        env,
        geminiKey,
        {
          model: fastModel,
          store: false,
          system_instruction: systemInstruction,
          input: rawText,
          generation_config: { thinking_level: 'low' },
        },
        6500,
      );
    }
    if (!attempt.ok && attempt.status === 400) {
      attempt = await callGeminiNonStream(
        env,
        geminiKey,
        {
          model: fastModel,
          store: false,
          system_instruction: systemInstruction,
          input: rawText,
        },
        6500,
      );
    }
    if (attempt.ok) {
      const result = { translation: attempt.text, targetLang, model: fastModel };
      translateCacheSet(cacheKey, result);
      return aiJson({ ok: true, ...result });
    }
  }

  // Fallback to Cloudflare Workers AI
  if (env.AI) {
    for (const cfModel of [CF_PRIMARY_MODEL, CF_FALLBACK_MODEL]) {
      try {
        const out = await env.AI.run(cfModel, {
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: rawText },
          ],
          stream: false,
          max_tokens: 1024,
        });
        const text =
          out && typeof out === 'object' && 'response' in out && typeof (out as { response?: unknown }).response === 'string'
            ? (out as { response: string }).response.trim()
            : '';
        if (text) {
          const shortModel = cfModel.split('/').pop() || 'workers-ai';
          const result = { translation: text, targetLang, model: shortModel };
          translateCacheSet(cacheKey, result);
          return aiJson({ ok: true, ...result });
        }
      } catch {}
    }
  }

  return aiJson({ error: 'Translation service unavailable' }, 503);
}

// ---------- Persistent D1 Threads REST Handlers ----------

export async function handleAiThreads(request: Request, url: URL, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'GET') {
    const scopeKey = url.searchParams.get('scopeKey')?.trim() || undefined;
    const rawLim = Number(url.searchParams.get('limit'));
    const limit = Number.isInteger(rawLim) ? Math.min(100, Math.max(1, rawLim)) : 40;
    const threads = await listAiThreads(env, { scopeKey, limit });
    return aiJson({ threads });
  }
  if (method === 'POST') {
    let b: Record<string, unknown> = {};
    if (/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
      try {
        b = (await request.json()) as Record<string, unknown>;
      } catch {
        return aiJson({ error: 'invalid JSON' }, 400);
      }
    }
    const thread = await createAiThread(env, {
      title: typeof b.title === 'string' ? b.title : undefined,
      scopeType: typeof b.scopeType === 'string' ? b.scopeType : undefined,
      scopeKey: typeof b.scopeKey === 'string' ? b.scopeKey : null,
      model: typeof b.model === 'string' ? b.model : null,
    });
    return aiJson({ thread }, 201);
  }
  return aiJson({ error: 'method not allowed' }, 405);
}

export async function handleAiThreadById(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  const cleanId = id.trim();
  if (!cleanId || cleanId.length > 128) return aiJson({ error: 'invalid thread id' }, 400);

  if (method === 'GET') {
    const data = await getAiThreadWithMessages(env, cleanId);
    return data ? aiJson(data) : aiJson({ error: 'thread not found' }, 404);
  }
  if (method === 'PATCH' || method === 'PUT') {
    let b: Record<string, unknown>;
    try {
      b = (await request.json()) as Record<string, unknown>;
    } catch {
      return aiJson({ error: 'invalid JSON' }, 400);
    }
    const thread = await updateAiThread(env, cleanId, {
      title: typeof b.title === 'string' ? b.title : undefined,
      pinned: typeof b.pinned === 'boolean' ? b.pinned : undefined,
      model: typeof b.model === 'string' ? b.model : undefined,
    });
    return thread ? aiJson({ ok: true, thread }) : aiJson({ error: 'thread not found' }, 404);
  }
  if (method === 'DELETE') {
    const ok = await deleteAiThread(env, cleanId);
    return ok ? aiJson({ ok: true }) : aiJson({ error: 'thread not found' }, 404);
  }
  return aiJson({ error: 'method not allowed' }, 405);
}

export async function handleAiTaskFiles(request: Request, url: URL, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'GET') {
    const threadId = url.searchParams.get('threadId')?.trim() || '';
    if (!threadId) return aiJson({ error: 'threadId is required' }, 400);
    const files = await listAiTaskFiles(env, threadId);
    return aiJson({ files });
  }
  if (method === 'POST') {
    let b: Record<string, unknown>;
    try {
      b = (await request.json()) as Record<string, unknown>;
    } catch {
      return aiJson({ error: 'invalid JSON' }, 400);
    }
    const rawPath = typeof b.path === 'string' ? b.path.trim() : '';
    if (!rawPath) return aiJson({ error: 'path is required' }, 400);
    const content = typeof b.content === 'string' ? b.content : '';
    if (new TextEncoder().encode(content).byteLength > MAX_TASK_FILE_BYTES) {
      return aiJson({ error: 'file exceeds 120 KiB limit' }, 400);
    }
    const language = typeof b.language === 'string' && b.language.trim() ? b.language.trim().slice(0, 40) : undefined;
    let threadId = typeof b.threadId === 'string' ? b.threadId.trim() : '';
    if (!threadId) {
      const created = await createAiThread(env, { title: rawPath.slice(0, 72), scopeType: 'task' });
      threadId = created.id;
    } else {
      const existing = await getAiThreadWithMessages(env, threadId);
      if (!existing) {
        const created = await createAiThread(env, { id: threadId, title: rawPath.slice(0, 72), scopeType: 'task' });
        threadId = created.id;
      }
    }
    const file = await upsertAiTaskFile(env, {
      threadId,
      path: rawPath,
      language,
      content,
      source: 'user',
    });
    return aiJson({ ok: true, threadId, file }, 201);
  }
  if (method === 'DELETE') {
    const id = url.searchParams.get('id')?.trim() || '';
    if (!id) return aiJson({ error: 'id is required' }, 400);
    const ok = await deleteAiTaskFile(env, id);
    return ok ? aiJson({ ok: true }) : aiJson({ error: 'file not found' }, 404);
  }
  return aiJson({ error: 'method not allowed' }, 405);
}

// ---------- Canonical Citation Registry ----------

class CitationRegistry {
  private byHref = new Map<string, AiCitationItem>();
  private list: AiCitationItem[] = [];

  add(item: Omit<AiCitationItem, 'index'>): number {
    const key = item.href;
    const existing = this.byHref.get(key);
    if (existing) return existing.index;
    const index = this.list.length + 1;
    const entry: AiCitationItem = { index, ...item };
    this.byHref.set(key, entry);
    this.list.push(entry);
    return index;
  }

  all(): AiCitationItem[] {
    return this.list;
  }
}

// ---------- Autonomous Web Search Helper (Google Search Sub-call + Public APIs) ----------

interface WebSearchHit {
  title: string;
  url: string;
  source: string;
  snippet: string;
  priority: number;
}

function hostnameOf(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, '');
  } catch {
    return 'web';
  }
}

function collectGroundingUrls(node: unknown, out: WebSearchHit[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 8) return;
  if (Array.isArray(node)) {
    for (const child of node) collectGroundingUrls(child, out, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  const rawUrl = typeof obj.url === 'string' ? obj.url : typeof obj.uri === 'string' ? obj.uri : '';
  if (/^https?:\/\//i.test(rawUrl)) {
    const isRedirect = rawUrl.includes('vertexaisearch.cloud.google.com/grounding-api-redirect');
    const host = hostnameOf(rawUrl);
    const title =
      typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim()
        : typeof obj.domain === 'string' && obj.domain.trim()
          ? obj.domain.trim()
          : host;
    const snippet =
      typeof obj.snippet === 'string'
        ? obj.snippet.trim()
        : typeof obj.rendered_content === 'string'
          ? obj.rendered_content.trim().slice(0, 260)
          : '';
    out.push({
      title,
      url: rawUrl,
      source: host,
      snippet,
      priority: isRedirect ? 3 : 0,
    });
  }
  for (const key of [
    'web',
    'outputs',
    'steps',
    'results',
    'grounding_metadata',
    'grounding_chunks',
    'google_search_result',
    'web_search_results',
    'content',
    'candidates',
  ]) {
    const child = obj[key];
    if (child && typeof child === 'object') collectGroundingUrls(child, out, depth + 1);
  }
}

async function runGeminiGoogleSearchSubcall(
  env: Env,
  geminiKey: string,
  query: string,
): Promise<{ summary: string; hits: WebSearchHit[] }> {
  if (!geminiKey) return { summary: '', hits: [] };
  const timeoutMs = 14_000;
  const modelsToTry = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];

  for (const subModel of modelsToTry) {
    const body = {
      model: subModel,
      store: false,
      system_instruction:
        'Use Google Search to answer the query with accurate, up-to-date facts, dates, and figures. Return 3-5 concise bullet points citing exact source URLs.',
      input: query,
      tools: [{ type: 'google_search' }],
    };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs + 1_200);
    try {
      let res: Response;
      if (env.GEMINI_RELAY) {
        const id = env.GEMINI_RELAY.idFromName('gemini-wnam-v1');
        const stub = env.GEMINI_RELAY.get(id, { locationHint: 'wnam' });
        res = await stub.fetch('https://gemini-relay.internal/interactions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apiKey: geminiKey, body, stream: false, timeoutMs }),
          signal: ac.signal,
        });
      } else {
        res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
          method: 'POST',
          headers: { 'x-goog-api-key': geminiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ac.signal,
        });
      }
      clearTimeout(timer);
      if (!res.ok) continue;
      const parsed = (await res.json().catch(() => null)) as unknown;
      const summary = extractTextFromInteractionJson(parsed).slice(0, 2200);
      const hits: WebSearchHit[] = [];
      collectGroundingUrls(parsed, hits);

      // Harvest markdown links [title](https://...) from summary text as well
      const mdLinkRe = /\[([^\]]{2,120})\]\((https?:\/\/[^\s)]+)\)/g;
      for (const m of summary.matchAll(mdLinkRe)) {
        const url = m[2]!;
        hits.push({
          title: m[1]!.trim(),
          url,
          source: hostnameOf(url),
          snippet: '',
          priority: 1,
        });
      }
      if (summary || hits.length > 0) return { summary, hits };
    } catch {
      clearTimeout(timer);
    }
  }
  return { summary: '', hits: [] };
}

async function fetchPublicText(url: string, headers: Record<string, string> = {}, timeoutMs = 4500): Promise<string | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'learn-study-library/2.1 (+https://lib.hieuleminh.com)', ...headers },
      signal: ac.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

const TECH_RESEARCH_WEB_QUERY_RE =
  /\b(paper|arxiv|theorem|proof|neural|transformer|llm|gradient|github|repo|library|benchmark|compiler|kernel|rust|cpp|c\+\+|python|java|algorithm|database|sql|raft|paxos|distributed|ebpf|linux|wasm|gpu|cuda)\b/i;

function decodeWebXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function executeSearchWeb(
  env: Env,
  geminiKey: string,
  query: string,
  maxResults: number,
  citations: CitationRegistry,
  lang: 'en' | 'vi',
): Promise<{ output: Record<string, unknown>; count: number; summary: string }> {
  const q = query.trim().slice(0, 220);
  if (!q) {
    return {
      output: { error: 'query is required', results: [] },
      count: 0,
      summary: lang === 'vi' ? 'Thiếu từ khóa tìm kiếm' : 'Empty search query',
    };
  }
  const lim = Math.min(8, Math.max(1, maxResults || 5));
  const includeTechResearchSources = TECH_RESEARCH_WEB_QUERY_RE.test(q);

  const [geminiRes, gnewsRaw, wikiRaw, ddgRaw, hnRaw, arxivRaw, ghRaw] = await Promise.all([
    runGeminiGoogleSearchSubcall(env, geminiKey, q),
    fetchPublicText(
      `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`,
      { Accept: 'application/rss+xml,text/xml' },
    ),
    fetchPublicText(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&utf8=1&format=json&srlimit=4`,
      { Accept: 'application/json' },
    ),
    fetchPublicText(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`,
      { Accept: 'application/json' },
    ),
    fetchPublicText(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&hitsPerPage=3`, {
      Accept: 'application/json',
    }),
    includeTechResearchSources
      ? fetchPublicText(`https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q)}&max_results=3`, {
          Accept: 'application/atom+xml,text/xml',
        })
      : Promise.resolve(null),
    includeTechResearchSources
      ? fetchPublicText(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=3`, {
          Accept: 'application/vnd.github+json',
        })
      : Promise.resolve(null),
  ]);

  const rawHits: WebSearchHit[] = [...geminiRes.hits];

  // 1. Google News RSS (fresh real-world news, IPOs, company & industry coverage)
  if (gnewsRaw) {
    const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let gnCount = 0;
    for (const m of gnewsRaw.matchAll(itemRe)) {
      if (gnCount >= 4) break;
      const block = m[1] || '';
      const titleM = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
      const linkM = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
      const pubM = block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i);
      const srcM = block.match(/<source\b[^>]*>([\s\S]*?)<\/source>/i);
      const title = decodeWebXmlText(titleM?.[1] || '');
      const url = decodeWebXmlText(linkM?.[1] || '');
      const pubName = decodeWebXmlText(srcM?.[1] || '') || 'Google News';
      const pubDate = decodeWebXmlText(pubM?.[1] || '').slice(0, 16);
      if (title && /^https?:\/\//i.test(url)) {
        rawHits.push({
          title,
          url,
          source: pubName,
          snippet: `${pubName}${pubDate ? ` · ${pubDate}` : ''}`,
          priority: 1,
        });
        gnCount++;
      }
    }
  }

  // 2. Wikipedia Full-Text Search (action=query&list=search)
  if (wikiRaw) {
    try {
      const parsed = JSON.parse(wikiRaw) as {
        query?: { search?: { title?: string; snippet?: string }[] };
      };
      for (const hit of (parsed.query?.search ?? []).slice(0, 3)) {
        const title = (hit.title || '').trim();
        if (!title) continue;
        const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
        const snippet = decodeWebXmlText(hit.snippet || '').slice(0, 240);
        rawHits.push({
          title,
          url,
          source: 'en.wikipedia.org',
          snippet,
          priority: 1,
        });
      }
    } catch {}
  }

  // 3. DuckDuckGo Instant Answer
  if (ddgRaw) {
    try {
      const parsed = JSON.parse(ddgRaw) as {
        Heading?: string;
        AbstractText?: string;
        AbstractURL?: string;
        RelatedTopics?: { Text?: string; FirstURL?: string }[];
      };
      if (parsed.AbstractURL && /^https?:\/\//i.test(parsed.AbstractURL) && parsed.AbstractText) {
        rawHits.push({
          title: parsed.Heading || hostnameOf(parsed.AbstractURL),
          url: parsed.AbstractURL,
          source: hostnameOf(parsed.AbstractURL),
          snippet: parsed.AbstractText.slice(0, 260),
          priority: 1,
        });
      }
      for (const rt of (parsed.RelatedTopics ?? []).slice(0, 2)) {
        if (rt?.FirstURL && /^https?:\/\//i.test(rt.FirstURL) && rt.Text) {
          rawHits.push({
            title: rt.Text.split(' - ')[0]?.slice(0, 120) || hostnameOf(rt.FirstURL),
            url: rt.FirstURL,
            source: hostnameOf(rt.FirstURL),
            snippet: rt.Text.slice(0, 220),
            priority: 2,
          });
        }
      }
    } catch {}
  }

  // 4. Hacker News Algolia
  if (hnRaw) {
    try {
      const parsed = JSON.parse(hnRaw) as {
        hits?: { title?: string; url?: string; objectID?: string; points?: number; created_at?: string }[];
      };
      for (const h of (parsed.hits ?? []).slice(0, 3)) {
        const title = (h.title || '').trim();
        const url =
          h.url && /^https?:\/\//i.test(h.url)
            ? h.url
            : h.objectID
              ? `https://news.ycombinator.com/item?id=${h.objectID}`
              : '';
        if (title && url) {
          rawHits.push({
            title,
            url,
            source: hostnameOf(url),
            snippet: `HN (${h.points ?? 0} pts${h.created_at ? `, ${h.created_at.slice(0, 10)}` : ''})`,
            priority: 2,
          });
        }
      }
    } catch {}
  }

  // 5. arXiv (strictly gated to explicit research/ML/math/code queries!)
  if (arxivRaw) {
    const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
    for (const m of arxivRaw.matchAll(entryRe)) {
      const block = m[1] || '';
      const idM = block.match(/<id>\s*(https?:\/\/[^<\s]+)\s*<\/id>/i);
      const titleM = block.match(/<title>([\s\S]*?)<\/title>/i);
      const sumM = block.match(/<summary>([\s\S]*?)<\/summary>/i);
      const url = idM?.[1]?.trim() || '';
      const title = (titleM?.[1] || '').replace(/\s+/g, ' ').trim();
      const snippet = (sumM?.[1] || '').replace(/\s+/g, ' ').trim().slice(0, 260);
      if (url && title) {
        rawHits.push({ title, url, source: 'arxiv.org', snippet, priority: 2 });
      }
    }
  }

  // 6. GitHub (strictly gated to explicit research/ML/math/code queries!)
  if (ghRaw) {
    try {
      const parsed = JSON.parse(ghRaw) as {
        items?: { full_name?: string; html_url?: string; description?: string; stargazers_count?: number }[];
      };
      for (const repo of (parsed.items ?? []).slice(0, 3)) {
        if (repo.full_name && repo.html_url) {
          rawHits.push({
            title: repo.full_name,
            url: repo.html_url,
            source: 'github.com',
            snippet: `${repo.description || ''} (★${repo.stargazers_count ?? 0})`.trim().slice(0, 240),
            priority: 2,
          });
        }
      }
    } catch {}
  }

  // Deduplicate by URL and sort by priority (real non-redirect URLs first)
  rawHits.sort((a, b) => a.priority - b.priority);
  const seen = new Set<string>();
  const deduped: WebSearchHit[] = [];
  for (const h of rawHits) {
    const key = h.url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(h);
    if (deduped.length >= lim) break;
  }

  const results = deduped.map((h) => {
    const refIdx = citations.add({
      sourceId: 'web',
      sourceTitle: h.source,
      title: h.title,
      href: h.url,
      external: true,
    });
    return {
      ref: `[${refIdx}]`,
      title: h.title,
      url: h.url,
      source: h.source,
      ...(h.snippet ? { snippet: h.snippet } : {}),
    };
  });

  const hosts = [...new Set(results.map((r) => r.source))].slice(0, 3);
  const summary =
    results.length > 0
      ? lang === 'vi'
        ? `${results.length} nguồn web (${hosts.join(', ')})`
        : `${results.length} web results (${hosts.join(', ')})`
      : geminiRes.summary
        ? lang === 'vi'
          ? 'Đã tổng hợp từ web'
          : 'Web summary retrieved'
        : lang === 'vi'
          ? 'Không tìm thấy kết quả web'
          : '0 web results';

  return {
    output: {
      query: q,
      ...(geminiRes.summary ? { groundingSummary: geminiRes.summary } : {}),
      results,
    },
    count: results.length || (geminiRes.summary ? 1 : 0),
    summary,
  };
}

// ---------- Gemini 4 Interactions Tool Definitions & Local Execution ----------

interface BuildToolsOptions {
  allowWebSearch: boolean;
  taskMode: boolean;
  includeNativeGoogleSearch?: boolean;
  skipRetrievalTools?: boolean;
}

function buildToolDeclarations(opts: BuildToolsOptions): Record<string, unknown>[] {
  const tools: Record<string, unknown>[] = opts.skipRetrievalTools
    ? []
    : [
    {
      type: 'function',
      name: 'search_library',
      description:
        "Search the user's 244-source CS, Math, Systems, and ML textbook & paper library ONLY. Do NOT call this for live news, company/IPO/financial facts, or general world knowledge (call `search_web` instead). Always pass concise ENGLISH technical keywords (2-6 words).",
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Concise English technical keywords (e.g. "raft leader election term", "suffix automaton transitions", "lsm tree compaction").',
          },
          source: {
            type: 'string',
            description: 'Optional exact sourceId to restrict search to one book/paper (e.g. "paper-raft-2014", "mit-6-5840", "cp-algorithms").',
          },
          kind: {
            type: 'string',
            enum: ['all', 'docs', 'pdfs', 'papers', 'problems'],
            description: 'Optional filter by material kind.',
          },
          limit: {
            type: 'integer',
            description: 'Max chunks to return (1-8, default 6).',
          },
        },
        required: ['query'],
      },
    },
    {
      type: 'function',
      name: 'read_doc_section',
      description:
        'Read full chapter text, neighboring chunks around a chunkId, or a PDF page range (page - 1 .. page + 1) from the library. Use this after search_library when you need exact proofs, equations, algorithms, or code.',
      parameters: {
        type: 'object',
        properties: {
          sourceId: { type: 'string', description: 'Source ID (e.g. "cp-algorithms", "murphy-pml2", "paper-raft-2014").' },
          path: { type: 'string', description: 'Document path within the source (e.g. "src/string/suffix-automaton.md" or "book2.pdf").' },
          heading: { type: 'string', description: 'Optional heading title or anchor slug inside the document.' },
          page: { type: 'integer', description: 'Optional 1-based PDF page number (returns page-1 .. page+1).' },
          chunkId: { type: 'integer', description: 'Optional chunkId returned by search_library to expand surrounding chunks.' },
        },
        required: ['sourceId'],
      },
    },
    {
      type: 'function',
      name: 'list_catalog',
      description:
        'Discover books, papers, or repos in the 244-source library matching a query/topic, OR list the table of contents (chapters) of a specific sourceId.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Topic, book name, author, or acronym (e.g. "distributed", "raft", "murphy", "operating systems").' },
          sourceId: { type: 'string', description: 'If provided, returns chapter titles and paths for this source.' },
        },
      },
    },
    {
      type: 'function',
      name: 'search_personal',
      description: "Search the user's personal study notes, text highlights, bookmarks, and reading progress stored in their library.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keywords to search across personal notes, highlights, and bookmarks (empty returns latest).' },
          kind: {
            type: 'string',
            enum: ['all', 'notes', 'highlights', 'progress'],
            description: 'Optional filter for personal record type.',
          },
        },
      },
    },
  ];

  if (opts.allowWebSearch && !opts.skipRetrievalTools) {
    tools.push({
      type: 'function',
      name: 'search_web',
      description:
        'Search the live public web (Google Search grounding, Google News RSS, Wikipedia full-text, DuckDuckGo, Hacker News, plus arXiv/GitHub for technical queries). Call IMMEDIATELY on Turn 1 for current events, companies, IPOs, releases, pricing, news, or any real-world fact outside textbooks.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Focused web search query (3-10 words).' },
          maxResults: { type: 'integer', description: 'Max results to return (1-8, default 5).' },
        },
        required: ['query'],
      },
    });
    if (opts.includeNativeGoogleSearch) {
      tools.push({ type: 'google_search' });
    }
  }

  if (opts.taskMode) {
    tools.push(
      {
        type: 'function',
        name: 'update_task_plan',
        description:
          'Publish or update the live checklist of steps shown in the Task workspace. Call at the start of a multi-step task and as steps transition from pending -> in_progress -> done.',
        parameters: {
          type: 'object',
          properties: {
            steps: {
              type: 'array',
              description: 'Ordered checklist of 2-10 concise steps.',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string', description: 'Short imperative step title.' },
                  status: { type: 'string', enum: ['pending', 'in_progress', 'done'] },
                },
                required: ['title', 'status'],
              },
            },
          },
          required: ['steps'],
        },
      },
      {
        type: 'function',
        name: 'write_task_file',
        description:
          'Create or overwrite a persistent file artifact in this Task thread workspace (e.g. code files, markdown reports, test scripts, HTML demos). Max 120 KiB.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative workspace file path (e.g. "solution.py", "bench.cpp", "report.md").' },
            language: { type: 'string', description: 'Optional language identifier (python, cpp, java, markdown, html, json, etc.).' },
            content: { type: 'string', description: 'Full file contents to save.' },
          },
          required: ['path', 'content'],
        },
      },
      {
        type: 'function',
        name: 'run_sandbox_code',
        description:
          'Compile and execute C++20, Python 3, or Java 21 code in the isolated remote sandbox to verify algorithms, benchmarks, edge cases, or numerical derivations.',
        parameters: {
          type: 'object',
          properties: {
            language: { type: 'string', enum: ['python', 'cpp', 'java'], description: 'Target runtime language.' },
            code: { type: 'string', description: 'Complete runnable source code.' },
            stdin: { type: 'string', description: 'Optional standard input fed to the program.' },
          },
          required: ['language', 'code'],
        },
      },
    );
  }

  return tools;
}

function toolStartLabel(name: string, args: Record<string, unknown>, lang: 'en' | 'vi'): string {
  const q = typeof args.query === 'string' ? args.query.trim() : '';
  const src = typeof args.source === 'string' ? args.source.trim() : typeof args.sourceId === 'string' ? args.sourceId.trim() : '';
  const page = typeof args.page === 'number' ? args.page : null;

  if (name === 'search_library') {
    const scopePart = src ? ` @${src}` : '';
    return lang === 'vi' ? `Tra cứu thư viện${scopePart}: "${q}"` : `Searching library${scopePart}: "${q}"`;
  }
  if (name === 'read_doc_section') {
    const pPart = page ? ` p.${page}` : typeof args.heading === 'string' && args.heading ? ` §${args.heading}` : '';
    return lang === 'vi' ? `Đọc tài liệu: ${src}${pPart}` : `Reading ${src}${pPart}`;
  }
  if (name === 'list_catalog') {
    if (src) return lang === 'vi' ? `Xem mục lục: ${src}` : `Inspecting TOC: ${src}`;
    return lang === 'vi' ? `Tìm đầu sách: "${q}"` : `Browsing catalog: "${q}"`;
  }
  if (name === 'search_personal') {
    return lang === 'vi' ? `Tìm ghi chú & highlight${q ? `: "${q}"` : ''}` : `Searching personal notes${q ? `: "${q}"` : ''}`;
  }
  if (name === 'search_web') {
    return lang === 'vi' ? `Tìm kiếm web: "${q}"` : `Searching web: "${q}"`;
  }
  if (name === 'update_task_plan') {
    const n = Array.isArray(args.steps) ? args.steps.length : 0;
    return lang === 'vi' ? `Cập nhật kế hoạch (${n} bước)` : `Updating task plan (${n} steps)`;
  }
  if (name === 'write_task_file') {
    const p = typeof args.path === 'string' ? args.path.trim() : 'file';
    return lang === 'vi' ? `Ghi tệp: ${p}` : `Writing file: ${p}`;
  }
  if (name === 'run_sandbox_code') {
    const codeLang = typeof args.language === 'string' ? args.language : 'code';
    return lang === 'vi' ? `Chạy sandbox (${codeLang})` : `Running sandbox (${codeLang})`;
  }
  return `${name}(${q || src})`;
}

interface LocalToolExecCtx {
  env: Env;
  ctx: ExecutionContext | undefined;
  geminiKey: string;
  activeThreadId: string;
  citations: CitationRegistry;
  pinnedSources: string[];
  lang: 'en' | 'vi';
  send: (obj: Record<string, unknown>) => Promise<void>;
}

async function executeLocalTool(
  tctx: LocalToolExecCtx,
  name: string,
  args: Record<string, unknown>,
): Promise<{ output: Record<string, unknown>; count: number; summary: string }> {
  const { env, ctx, geminiKey, activeThreadId, citations, pinnedSources, lang, send } = tctx;

  if (name === 'search_library') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const source = typeof args.source === 'string' && args.source.trim() ? args.source.trim() : undefined;
    const kind = (typeof args.kind === 'string' ? args.kind : 'all') as CloudSearchKind;
    const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(8, Math.max(1, Math.round(args.limit))) : 6;

    const res = await searchLibraryForAi(env, ctx, {
      query,
      source,
      sources: !source && pinnedSources.length ? pinnedSources : undefined,
      kind,
      limit,
    });

    const items = res.hits.map((h) => {
      const refIdx = citations.add({
        sourceId: h.sourceId,
        sourceTitle: h.sourceTitle,
        title: h.title,
        ...(h.heading ? { heading: h.heading } : {}),
        ...(h.page ? { page: h.page } : {}),
        href: h.href,
      });
      return {
        ref: `[${refIdx}]`,
        chunkId: h.chunkId,
        sourceId: h.sourceId,
        sourceTitle: h.sourceTitle,
        path: h.path,
        title: h.title,
        ...(h.heading ? { heading: h.heading } : {}),
        ...(h.page ? { page: h.page } : {}),
        href: h.href,
        text: h.body,
      };
    });

    const uniqSrc = [...new Set(res.hits.map((h) => h.sourceId))].slice(0, 3);
    const summary =
      items.length > 0
        ? lang === 'vi'
          ? `${items.length} đoạn khớp (${uniqSrc.join(', ')})`
          : `${items.length} hits (${uniqSrc.join(', ')})`
        : lang === 'vi'
          ? 'Không tìm thấy đoạn khớp'
          : '0 matches';

    return {
      output: {
        query,
        termsUsed: res.terms,
        totalMatches: res.totalCandidates,
        hits: items,
        ...(items.length === 0
          ? {
              note:
                '0 matches in the internal 244-source library. If search_web is available and online knowledge can answer this, proactively call search_web and briefly mention that internal sources did not cover it; otherwise tell the user clearly that internal sources have no match.',
            }
          : {}),
      },
      count: items.length,
      summary,
    };
  }

  if (name === 'read_doc_section') {
    const sourceId = typeof args.sourceId === 'string' ? args.sourceId.trim() : '';
    const path = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
    const heading = typeof args.heading === 'string' && args.heading.trim() ? args.heading.trim() : undefined;
    const page = typeof args.page === 'number' && Number.isFinite(args.page) ? Math.floor(args.page) : undefined;
    const chunkId = typeof args.chunkId === 'number' && Number.isFinite(args.chunkId) ? Math.floor(args.chunkId) : undefined;

    const sec = await readDocSectionForAi(env, ctx, { sourceId, path, heading, page, chunkId, maxChars: 7500 });
    if (!sec) {
      return {
        output: { error: `Document not found for sourceId="${sourceId}" path="${path ?? ''}"` },
        count: 0,
        summary: lang === 'vi' ? 'Không tìm thấy tài liệu' : 'Document not found',
      };
    }

    const refIdx = citations.add({
      sourceId: sec.sourceId,
      sourceTitle: sec.sourceTitle,
      title: sec.title,
      ...(sec.heading ? { heading: sec.heading } : {}),
      ...(sec.page ? { page: sec.page } : {}),
      href: sec.href,
    });
    const summary = sec.page
      ? `${sec.sourceTitle} · p.${sec.page} (${Math.round(sec.text.length / 100) / 10}k chars)`
      : `${sec.sourceTitle} · ${sec.heading || sec.title} (${Math.round(sec.text.length / 100) / 10}k chars)`;

    return {
      output: {
        ref: `[${refIdx}]`,
        sourceId: sec.sourceId,
        sourceTitle: sec.sourceTitle,
        path: sec.path,
        title: sec.title,
        ...(sec.heading ? { heading: sec.heading } : {}),
        ...(sec.page ? { page: sec.page } : {}),
        href: sec.href,
        text: sec.text,
      },
      count: 1,
      summary,
    };
  }

  if (name === 'list_catalog') {
    const sourceId = typeof args.sourceId === 'string' ? args.sourceId.trim() : '';
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const catalog = await getCatalog(env, ctx);

    if (sourceId) {
      const src = catalog.sources.find((s) => s.id === sourceId);
      const toc = await getSourceToc(env, ctx, sourceId);
      if (!src || !toc) {
        return {
          output: { error: `Unknown sourceId "${sourceId}"` },
          count: 0,
          summary: 'Unknown source',
        };
      }
      const docs = toc.docs.slice(0, 80).map((d) => ({
        path: d.path,
        title: d.title,
        format: d.format,
        ...(d.pages ? { pages: d.pages } : {}),
      }));
      return {
        output: {
          sourceId: src.id,
          title: src.title,
          domain: src.domain,
          totalDocs: toc.docs.length,
          docs,
        },
        count: docs.length,
        summary: `${src.title} (${toc.docs.length} docs)`,
      };
    }

    const matches = findSources(catalog, query, 12);
    return {
      output: {
        totalLibrarySources: catalog.sources.length,
        matches: matches.map((s) => ({
          sourceId: s.id,
          title: s.title,
          author: s.author,
          domain: s.domain,
          format: s.format,
          docCount: s.docCount,
          pdfPages: s.pdfPages,
          firstDocPath: s.firstDocPath,
        })),
      },
      count: matches.length,
      summary: lang === 'vi' ? `${matches.length} đầu sách khớp` : `${matches.length} matching sources`,
    };
  }

  if (name === 'search_personal') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const rawKind = typeof args.kind === 'string' ? args.kind : 'all';
    const kind = (rawKind === 'notes' || rawKind === 'highlights' || rawKind === 'progress' ? rawKind : 'all') as
      | 'all'
      | 'notes'
      | 'highlights'
      | 'progress';
    const items = await searchPersonalForAi(env, ctx, { query, kind, limit: 8 });
    const formatted = items.map((it) => {
      const refIdx = citations.add({
        sourceId: it.sourceId ?? 'personal',
        sourceTitle: it.sourceTitle ?? 'My Library',
        title: it.title,
        ...(it.page ? { page: it.page } : {}),
        href: it.href,
      });
      return {
        ref: `[${refIdx}]`,
        kind: it.kind,
        title: it.title,
        docKey: it.docKey,
        ...(it.page ? { page: it.page } : {}),
        href: it.href,
        text: it.text,
        updatedAt: it.updatedAt,
      };
    });
    return {
      output: { query, kind, items: formatted },
      count: formatted.length,
      summary: lang === 'vi' ? `${formatted.length} mục cá nhân` : `${formatted.length} personal items`,
    };
  }

  if (name === 'search_web') {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const maxResults =
      typeof args.maxResults === 'number' && Number.isFinite(args.maxResults) ? Math.round(args.maxResults) : 5;
    return executeSearchWeb(env, geminiKey, query, maxResults, citations, lang);
  }

  if (name === 'update_task_plan') {
    const rawSteps = Array.isArray(args.steps) ? args.steps : [];
    const steps = rawSteps
      .slice(0, 12)
      .map((s) => {
        const obj = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
        const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 160) : '';
        const st = obj.status === 'done' || obj.status === 'in_progress' ? obj.status : 'pending';
        return { title, status: st as 'pending' | 'in_progress' | 'done' };
      })
      .filter((s) => s.title.length > 0);
    await send({ type: 'task_plan', steps });
    const doneCnt = steps.filter((s) => s.status === 'done').length;
    return {
      output: { ok: true, steps },
      count: steps.length,
      summary: lang === 'vi' ? `${doneCnt}/${steps.length} bước hoàn tất` : `${doneCnt}/${steps.length} steps done`,
    };
  }

  if (name === 'write_task_file') {
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const content = typeof args.content === 'string' ? args.content : '';
    const language = typeof args.language === 'string' && args.language.trim() ? args.language.trim().slice(0, 40) : undefined;
    if (!rawPath) {
      return { output: { error: 'path is required' }, count: 0, summary: 'Invalid path' };
    }
    const bytes = new TextEncoder().encode(content).byteLength;
    if (bytes > MAX_TASK_FILE_BYTES) {
      return { output: { error: 'file exceeds 120 KiB limit' }, count: 0, summary: 'File too large' };
    }
    let saved: AiTaskFile;
    if (activeThreadId) {
      saved = await upsertAiTaskFile(env, {
        threadId: activeThreadId,
        path: rawPath,
        language,
        content,
        source: 'agent',
      });
    } else {
      const now = new Date().toISOString();
      saved = {
        id: crypto.randomUUID(),
        threadId: '',
        path: rawPath,
        language: language || 'text',
        content,
        source: 'agent',
        createdAt: now,
        updatedAt: now,
      };
    }
    await send({
      type: 'task_file',
      file: {
        id: saved.id,
        path: saved.path,
        language: saved.language,
        content: saved.content,
        source: 'agent',
      },
    });
    return {
      output: { ok: true, id: saved.id, path: saved.path, language: saved.language, bytes },
      count: 1,
      summary: `${saved.path} (${Math.max(1, Math.round(bytes / 100) / 10)} KB)`,
    };
  }

  if (name === 'run_sandbox_code') {
    const rawLang = args.language;
    if (!isSupportedCodeLang(rawLang)) {
      return { output: { error: 'language must be python, cpp, or java' }, count: 0, summary: 'Unsupported language' };
    }
    const code = typeof args.code === 'string' ? args.code : '';
    const stdin = typeof args.stdin === 'string' ? args.stdin : '';
    const enc = new TextEncoder();
    if (!code.trim() || enc.encode(code).byteLength > MAX_CODE_BYTES) {
      return { output: { error: 'code must be non-empty and <= 64 KiB' }, count: 0, summary: 'Invalid code' };
    }
    if (enc.encode(stdin).byteLength > MAX_STDIN_BYTES) {
      return { output: { error: 'stdin exceeds 128 KiB limit' }, count: 0, summary: 'Stdin too large' };
    }
    const res = await runCode({ language: rawLang, code, stdin, timeoutMs: 12_000 });
    await send({
      type: 'sandbox_run',
      language: res.language,
      stdout: res.stdout,
      stderr: res.stderr,
      compileOutput: res.compileOutput,
      status: res.status,
      timeMs: res.runtimeMs,
    });
    const summary =
      res.status === 'ok'
        ? `${res.language} OK${res.runtimeMs !== null ? ` · ${res.runtimeMs}ms` : ''}`
        : `${res.language} · ${res.status}`;
    return {
      output: {
        ok: res.ok,
        engine: res.engine,
        status: res.status,
        stdout: res.stdout.slice(0, 6000),
        stderr: res.stderr.slice(0, 3000),
        compileOutput: res.compileOutput.slice(0, 3000),
        timeMs: res.runtimeMs,
        memoryKb: res.memoryKb,
        ...(res.error ? { error: res.error } : {}),
      },
      count: 1,
      summary,
    };
  }

  return { output: { error: `Unknown tool: ${name}` }, count: 0, summary: 'Unknown tool' };
}

// ---------- Gemini 4 Interactions API Streaming Transport ----------

interface ParsedFunctionCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

async function callGeminiInteractions(
  env: Env,
  apiKey: string,
  body: Record<string, unknown>,
  timeoutMs = 18_000,
): Promise<{ ok: true; response: Response } | { ok: false; status: number; detail: string }> {
  const ac = new AbortController();
  const outerTimer = setTimeout(() => ac.abort(), timeoutMs + 2_500);
  let res: Response;
  try {
    if (env.GEMINI_RELAY) {
      const id = env.GEMINI_RELAY.idFromName('gemini-wnam-v1');
      const stub = env.GEMINI_RELAY.get(id, { locationHint: 'wnam' });
      res = await stub.fetch('https://gemini-relay.internal/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, body, stream: true, timeoutMs }),
        signal: ac.signal,
      });
    } else {
      res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse', {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
    }
    clearTimeout(outerTimer);
  } catch (err) {
    clearTimeout(outerTimer);
    const isAbort = (err as Error)?.name === 'AbortError';
    return {
      ok: false,
      status: 504,
      detail: isAbort ? 'Gemini upstream timeout' : (err as Error)?.message || 'Gemini network error',
    };
  }

  if (!res.ok || !res.body) {
    const errTxt = await res.text().catch(() => '');
    return { ok: false, status: res.status, detail: errTxt.slice(0, 320) || `HTTP ${res.status}` };
  }
  return { ok: true, response: res };
}

function safeParseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const p = JSON.parse(raw);
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {}
  }
  return {};
}

interface GeminiRoundOutcome {
  interactionId: string | null;
  text: string;
  functionCalls: ParsedFunctionCall[];
  error?: string;
}

/**
 * Extracts a non-empty argument string fragment or non-empty argument object from a Gemini Interactions event/step/delta.
 * Crucially ignores empty `{}` placeholders emitted by `step.start` so streamed argument deltas are never shadowed!
 */
function extractArgPayload(obj: Record<string, unknown>): unknown {
  for (const key of ['partial_arguments', 'partial_json', 'arguments_delta', 'arguments', 'args', 'input', 'json']) {
    const val = obj[key];
    if (val === undefined || val === null) continue;
    if (typeof val === 'string' && val.length > 0) return val;
    if (typeof val === 'object' && !Array.isArray(val) && Object.keys(val as Record<string, unknown>).length > 0) {
      return val;
    }
  }
  return undefined;
}

/**
 * Consumes one Gemini Interactions SSE round:
 * - Enforces per-chunk idle timeout (16s) + total round deadline (32s) so stalled models fail over fast.
 * - Streams `text` deltas directly to the client as they arrive.
 * - Captures `interactionId` for `previous_interaction_id` chaining.
 * - Collects `function_call` steps across `step.start`/`content.start`, `step.delta`/`content.delta`
 *   (`arguments` / `partial_arguments` / `arguments_delta` / `function_call`), `step.stop`/`step.complete`,
 *   and `interaction.complete`/`interaction.completed` (`steps`/`outputs`), never letting empty `{}` discard streamed args.
 * - Captures any external `google_search` grounding URLs into the CitationRegistry.
 */
async function consumeGeminiRound(
  upstream: Response,
  send: (obj: Record<string, unknown>) => Promise<void>,
  citations: CitationRegistry,
  idleTimeoutMs = 16_000,
  totalTimeoutMs = 32_000,
): Promise<GeminiRoundOutcome> {
  const reader = upstream.body!.getReader();
  const dec = new TextDecoder();
  const roundDeadline = Date.now() + totalTimeoutMs;
  let buf = '';
  let interactionId: string | null = null;
  let streamedText = '';
  let roundError: string | undefined;

  // Track function calls by call id (and optional stream index for interleaved parallel calls).
  const callsById = new Map<string, { id: string; name: string; argsRaw: string; argsObj: Record<string, unknown> | null }>();
  const indexToCallId = new Map<number, string>();
  let activeCallId: string | null = null;

  const upsertCall = (id: string | undefined, name: string | undefined, args?: unknown, streamIndex?: number) => {
    const indexedId = typeof streamIndex === 'number' ? indexToCallId.get(streamIndex) : undefined;
    const cid = id || indexedId || activeCallId || `call-${callsById.size + 1}`;
    if (typeof streamIndex === 'number') indexToCallId.set(streamIndex, cid);
    let rec = callsById.get(cid);
    if (!rec) {
      rec = { id: cid, name: name || '', argsRaw: '', argsObj: null };
      callsById.set(cid, rec);
    }
    if (name && !rec.name) rec.name = name;
    if (typeof args === 'string' && args.length > 0) {
      rec.argsRaw += args;
    } else if (args && typeof args === 'object' && !Array.isArray(args)) {
      const obj = args as Record<string, unknown>;
      if (Object.keys(obj).length > 0) {
        rec.argsObj = { ...(rec.argsObj ?? {}), ...obj };
      }
    }
    activeCallId = cid;
  };

  const harvestWebGroundings = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (typeof obj.url === 'string' && /^https?:\/\//i.test(obj.url)) {
      let host = 'Web';
      try {
        host = new URL(obj.url).hostname.replace(/^www\./, '');
      } catch {}
      citations.add({
        sourceId: 'web',
        sourceTitle: host,
        title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : host,
        href: obj.url,
        external: true,
      });
    }
    for (const key of ['results', 'rendered_content', 'grounding_chunks', 'web_search_results', 'content']) {
      const child = obj[key];
      if (Array.isArray(child)) child.forEach(harvestWebGroundings);
    }
  };

  const inspectStepList = (steps: unknown) => {
    if (!Array.isArray(steps)) return;
    const hadStreamedCalls = callsById.size > 0;
    for (const rawStep of steps) {
      if (!rawStep || typeof rawStep !== 'object') continue;
      const st = rawStep as Record<string, unknown>;
      if (st.type === 'function_call') {
        const cid = String(st.call_id || st.id || `call-${callsById.size + 1}`);
        const cname = typeof st.name === 'string' ? st.name : '';
        const argPayload = extractArgPayload(st);
        if (hadStreamedCalls) {
          if (callsById.has(cid)) {
            upsertCall(cid, cname, argPayload);
          } else {
            // If step.start used a temporary/different id and left args empty, enrich the matching streamed call.
            const match = [...callsById.values()].find(
              (r) => (!cname || r.name === cname) && !r.argsRaw && (!r.argsObj || Object.keys(r.argsObj).length === 0),
            );
            if (match && argPayload !== undefined) {
              if (typeof st.call_id === 'string' || typeof st.id === 'string') {
                const newId = String(st.call_id || st.id);
                if (newId !== match.id && !callsById.has(newId)) {
                  callsById.delete(match.id);
                  match.id = newId;
                  callsById.set(newId, match);
                }
              }
              upsertCall(match.id, cname || match.name, argPayload);
            }
          }
          continue;
        }
        upsertCall(cid, cname, argPayload);
      } else if (st.type === 'google_search_result') {
        harvestWebGroundings(st);
      } else if ((st.type === 'model_output' || st.type === 'text') && !streamedText) {
        if (typeof st.text === 'string' && st.text) {
          streamedText += st.text;
        } else if (Array.isArray(st.content)) {
          for (const part of st.content as Record<string, unknown>[]) {
            if (part?.type === 'text' && typeof part.text === 'string') streamedText += part.text;
          }
        }
      }
    }
  };

  let emittedAnyDelta = false;

  const readWithTimeout = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    const remaining = roundDeadline - Date.now();
    if (remaining <= 0) throw new Error('Gemini round timeout');
    const waitMs = Math.min(idleTimeoutMs, remaining);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Gemini stream idle timeout')), waitMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  try {
    while (true) {
      const { value, done } = await readWithTimeout();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;

        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          continue;
        }

        const et = typeof ev.event_type === 'string' ? ev.event_type : '';
        const interactionObj = ev.interaction as Record<string, unknown> | undefined;
        if (typeof interactionObj?.id === 'string') interactionId = interactionObj.id;
        else if (typeof ev.interaction_id === 'string') interactionId = ev.interaction_id;
        else if ((et === 'interaction.start' || et === 'interaction.created') && typeof ev.id === 'string') {
          interactionId = ev.id;
        }

        const evIndex = typeof ev.index === 'number' ? ev.index : undefined;

        if (et === 'step.start' || et === 'content.start') {
          const st = (ev.step ?? ev.content) as Record<string, unknown> | undefined;
          if (st?.type === 'function_call') {
            upsertCall(
              typeof st.call_id === 'string' ? st.call_id : typeof st.id === 'string' ? st.id : undefined,
              typeof st.name === 'string' ? st.name : undefined,
              extractArgPayload(st),
              evIndex,
            );
          }
        } else if (et === 'step.delta' || et === 'content.delta') {
          const delta = ev.delta as Record<string, unknown> | undefined;
          if (!delta) continue;
          const dt = typeof delta.type === 'string' ? delta.type : '';
          if (dt === 'text' && typeof delta.text === 'string' && delta.text.length > 0) {
            streamedText += delta.text;
            emittedAnyDelta = true;
            await send({ type: 'delta', text: delta.text });
          } else if (dt === 'function_call') {
            upsertCall(
              typeof delta.call_id === 'string' ? delta.call_id : typeof delta.id === 'string' ? delta.id : undefined,
              typeof delta.name === 'string' ? delta.name : undefined,
              extractArgPayload(delta),
              evIndex,
            );
          } else if (
            dt === 'arguments' ||
            dt === 'arguments_delta' ||
            dt === 'function_call_arguments' ||
            dt === 'function_call_arguments_delta' ||
            dt === 'input_json_delta'
          ) {
            const frag = extractArgPayload(delta) ?? (typeof delta.text === 'string' && delta.text.length > 0 ? delta.text : undefined);
            if (frag !== undefined) {
              upsertCall(
                typeof ev.step_id === 'string'
                  ? ev.step_id
                  : typeof delta.call_id === 'string'
                    ? delta.call_id
                    : typeof delta.id === 'string'
                      ? delta.id
                      : undefined,
                typeof delta.name === 'string' ? delta.name : undefined,
                frag,
                evIndex,
              );
            }
          } else if (dt === 'google_search_result') {
            harvestWebGroundings(delta);
          } else if (dt !== 'thought' && dt !== 'thinking') {
            const extraFrag = extractArgPayload(delta);
            if (extraFrag !== undefined && (activeCallId || (typeof evIndex === 'number' && indexToCallId.has(evIndex)))) {
              upsertCall(
                typeof ev.step_id === 'string' ? ev.step_id : typeof delta.call_id === 'string' ? delta.call_id : undefined,
                typeof delta.name === 'string' ? delta.name : undefined,
                extraFrag,
                evIndex,
              );
            }
          }
        } else if (et === 'step.complete' || et === 'step.stop' || et === 'content.stop') {
          const st = (ev.step ?? ev.content) as Record<string, unknown> | undefined;
          if (st?.type === 'function_call') {
            upsertCall(
              typeof st.call_id === 'string' ? st.call_id : typeof st.id === 'string' ? st.id : undefined,
              typeof st.name === 'string' ? st.name : undefined,
              extractArgPayload(st),
              evIndex,
            );
          } else if (st?.type === 'google_search_result') {
            harvestWebGroundings(st);
          }
          activeCallId = null;
        } else if (et === 'interaction.complete' || et === 'interaction.completed') {
          inspectStepList(interactionObj?.steps ?? interactionObj?.outputs ?? ev.steps ?? ev.outputs);
          if (streamedText && !emittedAnyDelta) {
            emittedAnyDelta = true;
            await send({ type: 'delta', text: streamedText });
          }
        } else if (ev.error && typeof (ev.error as Record<string, unknown>).message === 'string') {
          roundError = String((ev.error as Record<string, unknown>).message);
        } else {
          // Fallback for non-standard complete payloads containing steps/outputs
          inspectStepList(interactionObj?.steps ?? interactionObj?.outputs ?? ev.steps ?? ev.outputs);
          if (streamedText && !emittedAnyDelta) {
            emittedAnyDelta = true;
            await send({ type: 'delta', text: streamedText });
          }
        }
      }
    }
  } catch (err) {
    roundError = (err as Error)?.message || 'Gemini stream error';
    try {
      await reader.cancel();
    } catch {}
  }

  const functionCalls: ParsedFunctionCall[] = [];
  for (const rec of callsById.values()) {
    if (!rec.name) continue;
    const parsedRaw = safeParseArgs(rec.argsRaw);
    const args =
      rec.argsObj && Object.keys(rec.argsObj).length > 0
        ? { ...parsedRaw, ...rec.argsObj }
        : parsedRaw;
    functionCalls.push({ id: rec.id, name: rec.name, args });
  }

  return { interactionId, text: streamedText, functionCalls, ...(roundError ? { error: roundError } : {}) };
}

// ---------- Workers AI Fallback (Grounded Parity with Tool Trace & Citations) ----------

async function runWorkersAiStream(
  env: Env,
  messages: { role: string; content: string }[],
  send: (obj: Record<string, unknown>) => Promise<void>,
): Promise<{ ok: boolean; modelUsed: string; text: string; error?: string }> {
  if (!env.AI) {
    return { ok: false, modelUsed: 'none', text: '', error: 'Workers AI binding unavailable and no GEMINI_API_KEY configured.' };
  }

  for (const cfModel of [CF_PRIMARY_MODEL, CF_FALLBACK_MODEL]) {
    let acc = '';
    try {
      const out = await env.AI.run(cfModel, {
        messages,
        stream: true,
        max_tokens: 2048,
      });

      if (out instanceof ReadableStream) {
        const shortName = cfModel.split('/').pop() || 'workers-ai';
        await send({ type: 'meta', provider: 'workers-ai', model: shortName });
        const reader = out.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (!raw || raw === '[DONE]') continue;
            try {
              const parsed = JSON.parse(raw) as { response?: string };
              if (typeof parsed.response === 'string' && parsed.response.length > 0) {
                acc += parsed.response;
                await send({ type: 'delta', text: parsed.response });
              }
            } catch {}
          }
        }
        return { ok: true, modelUsed: shortName, text: acc };
      }

      if (out && typeof out === 'object' && 'response' in out && typeof (out as { response?: unknown }).response === 'string') {
        const shortName = cfModel.split('/').pop() || 'workers-ai';
        acc = (out as { response: string }).response;
        await send({ type: 'meta', provider: 'workers-ai', model: shortName });
        await send({ type: 'delta', text: acc });
        return { ok: true, modelUsed: shortName, text: acc };
      }
    } catch {
      // try fallback CF model
    }
  }

  return { ok: false, modelUsed: CF_PRIMARY_MODEL, text: '', error: 'Workers AI request failed.' };
}

/** Runs grounded retrieval for Workers AI parity (or non-tool fallback), emitting live tool_start/tool_result SSE events. */
async function preRetrieveForFallback(
  tctx: LocalToolExecCtx,
  req: AiChatRequest,
  lastUserMsg: string,
  toolTrace: AiToolTraceEntry[],
): Promise<string> {
  const { lang: responseLang, send } = tctx;
  const scope = req.scope || 'auto';
  const pinned = (req.pinnedSources ?? []).map((s) => s.trim()).filter(Boolean);
  const blocks: string[] = [];

  if (scope === 'personal') {
    const tid = `fb-personal`;
    const label = toolStartLabel('search_personal', { query: lastUserMsg }, responseLang);
    await send({ type: 'tool_start', id: tid, name: 'search_personal', label, args: { query: lastUserMsg } });
    const res = await executeLocalTool(tctx, 'search_personal', { query: lastUserMsg, kind: 'all' });
    await send({ type: 'tool_result', id: tid, name: 'search_personal', count: res.count, summary: res.summary });
    toolTrace.push({ id: tid, name: 'search_personal', label, count: res.count, summary: res.summary });
    const items = (res.output.items as { ref: string; title: string; text: string }[] | undefined) ?? [];
    for (const it of items) blocks.push(`${it.ref} ${it.title}:\n${it.text}`);
    return blocks.join('\n\n');
  }

  // Extract concise keywords for clean tool trace & retrieval
  const { terms } = extractAiKeywords(lastUserMsg);
  const kwQuery = terms.join(' ') || lastUserMsg.slice(0, 120);

  if (pinned.length > 0) {
    await Promise.all(
      pinned.slice(0, 3).map(async (sid, idx) => {
        const tid = `fb-pin-${idx}`;
        const args = { query: kwQuery, source: sid, limit: 3 };
        const label = toolStartLabel('search_library', args, responseLang);
        await send({ type: 'tool_start', id: tid, name: 'search_library', label, args });
        const res = await executeLocalTool(tctx, 'search_library', args);
        await send({ type: 'tool_result', id: tid, name: 'search_library', count: res.count, summary: res.summary });
        toolTrace.push({ id: tid, name: 'search_library', label, count: res.count, summary: res.summary });
        const hits = (res.output.hits as { ref: string; sourceTitle: string; title: string; page?: number; heading?: string; text: string }[] | undefined) ?? [];
        for (const h of hits) {
          const loc = h.page ? `p. ${h.page}` : h.heading ? `§${h.heading}` : '';
          blocks.push(`${h.ref} ${h.sourceTitle} · ${h.title}${loc ? ` (${loc})` : ''}:\n${h.text}`);
        }
      }),
    );
    return blocks.join('\n\n');
  }

  if (scope !== 'doc') {
    const tid = 'fb-search';
    const args = { query: kwQuery, limit: 5 };
    const label = toolStartLabel('search_library', args, responseLang);
    await send({ type: 'tool_start', id: tid, name: 'search_library', label, args });
    const res = await executeLocalTool(tctx, 'search_library', args);
    await send({ type: 'tool_result', id: tid, name: 'search_library', count: res.count, summary: res.summary });
    toolTrace.push({ id: tid, name: 'search_library', label, count: res.count, summary: res.summary });
    const hits = (res.output.hits as { ref: string; sourceTitle: string; title: string; page?: number; heading?: string; text: string }[] | undefined) ?? [];
    for (const h of hits) {
      const loc = h.page ? `p. ${h.page}` : h.heading ? `§${h.heading}` : '';
      blocks.push(`${h.ref} ${h.sourceTitle} · ${h.title}${loc ? ` (${loc})` : ''}:\n${h.text}`);
    }
  }
  return blocks.join('\n\n');
}

// ---------- Main Streaming Chat Handler ----------

function deriveThreadTitle(msg: string, ctx?: AiChatContext): string {
  const clean = msg
    .replace(/^(?:>\s?.*\r?\n)+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean) return clean.slice(0, 72) + (clean.length > 72 ? '…' : '');
  if (ctx?.title) return ctx.title.slice(0, 72);
  return 'New conversation';
}

function summarizeToolOutput(name: string, output: Record<string, unknown>): string {
  if (name === 'search_library' && Array.isArray(output.hits)) {
    return (output.hits as { ref?: string; sourceTitle?: string; title?: string; page?: number; heading?: string; text?: string }[])
      .slice(0, 6)
      .map((h) => {
        const loc = h.page ? `p. ${h.page}` : h.heading ? `§${h.heading}` : '';
        return `${h.ref ?? ''} ${h.sourceTitle ?? ''} · ${h.title ?? ''}${loc ? ` (${loc})` : ''}:\n${String(h.text ?? '').slice(0, 1200)}`.trim();
      })
      .join('\n\n');
  }
  if (name === 'read_doc_section' && typeof output.text === 'string' && output.text.trim()) {
    const loc = output.page ? `p. ${output.page}` : output.heading ? `§${output.heading}` : '';
    return `${output.ref ?? ''} ${output.sourceTitle ?? ''} · ${output.title ?? ''}${loc ? ` (${loc})` : ''}:\n${output.text.slice(0, 3500)}`.trim();
  }
  if (name === 'search_personal' && Array.isArray(output.items)) {
    return (output.items as { ref?: string; title?: string; text?: string }[])
      .slice(0, 6)
      .map((it) => `${it.ref ?? ''} ${it.title ?? ''}:\n${String(it.text ?? '').slice(0, 800)}`.trim())
      .join('\n\n');
  }
  if (name === 'list_catalog' && Array.isArray(output.matches)) {
    return (output.matches as { sourceId?: string; title?: string; domain?: string }[])
      .slice(0, 10)
      .map((m) => `- ${m.sourceId}: ${m.title} (${m.domain ?? ''})`)
      .join('\n');
  }
  if (name === 'search_web') {
    const parts: string[] = [];
    if (typeof output.groundingSummary === 'string' && output.groundingSummary.trim()) {
      parts.push(output.groundingSummary.trim().slice(0, 1200));
    }
    if (Array.isArray(output.results)) {
      for (const r of (output.results as { ref?: string; title?: string; url?: string; snippet?: string }[]).slice(0, 5)) {
        parts.push(`${r.ref ?? ''} ${r.title ?? ''} (${r.url ?? ''})${r.snippet ? `: ${r.snippet}` : ''}`.trim());
      }
    }
    return parts.join('\n');
  }
  if (name === 'run_sandbox_code') {
    const out = typeof output.stdout === 'string' ? output.stdout.slice(0, 800) : '';
    const err = typeof output.stderr === 'string' ? output.stderr.slice(0, 400) : '';
    return `Sandbox (${output.status ?? 'unknown'}):\n${out}${err ? `\nstderr: ${err}` : ''}`.trim();
  }
  if (name === 'write_task_file' && typeof output.path === 'string') {
    return `Saved task file: ${output.path} (${output.language ?? 'text'})`;
  }
  return '';
}

function formatTaskFilesContextBlock(files: AiTaskFile[]): string {
  if (!files.length) return '';
  const parts: string[] = [];
  let budget = 16_000;
  for (const f of files.slice(0, 12)) {
    const header = `### ${f.path} (${f.language}, source=${f.source})`;
    const body = f.content.slice(0, Math.min(4000, Math.max(0, budget - header.length - 16)));
    const block = `${header}\n\`\`\`${f.language}\n${body}\n\`\`\``;
    parts.push(block);
    budget -= block.length;
    if (budget <= 200) break;
  }
  return `<task_files count="${files.length}">\n${parts.join('\n\n')}\n</task_files>`;
}

const EXPLICIT_WEB_QUERY_RE =
  /\b(search(\s+the)?\s+(web|online|internet|google|for)|look\s+up|check\s+online|search\s+online|latest|current|recent|today|news|valuation|ipo|funding|acquired|acquisition|stock|market\s+cap|share\s+price|ceo|release\s+date|released|announced|pricing|weather|2025|2026|2027|tìm\s+(kiếm\s+)?(trên\s+mạng|online|cho\s+tôi)|tra\s+mạng|mới\s+nhất|hiện\s+tại|hôm\s+nay|tin\s+tức|định\s+giá|niêm\s+yết|giá\s+cổ\s+phiếu)\b/i;

function isExplicitWebQuery(
  lastUserMsg: string,
  history: AiChatMessage[],
  explicitFlag: boolean,
  scope: string,
): boolean {
  if (scope === 'doc' || scope === 'personal') return false;
  if (explicitFlag) return true;
  if (EXPLICIT_WEB_QUERY_RE.test(lastUserMsg)) return true;
  // Short conversational follow-up right after a web-intent turn (e.g., "i mean anthropic" / "what about now?")
  if (lastUserMsg.trim().length <= 48 && history.length >= 3) {
    const prevUsers = history.filter((m) => m.role === 'user').slice(-3, -1);
    if (prevUsers.some((m) => EXPLICIT_WEB_QUERY_RE.test(m.content || ''))) {
      return true;
    }
  }
  return false;
}

function deriveProactiveWebQuery(lastUserMsg: string, history: AiChatMessage[]): string {
  const clean = lastUserMsg
    .replace(/^(?:>\s?.*\r?\n)+/g, '')
    .replace(/^\/[a-z]+\s*/i, '')
    .replace(/\b(please|can you|could you|cant u|can't you|search the web for|search online for|search for|look up|check online for|tìm kiếm trên mạng|tìm trên mạng|tìm cho tôi)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = clean.length >= 6 ? clean : lastUserMsg.trim();
  // If follow-up is short/pronoun-heavy ("did it ipo?", "what about valuation?"), anchor with prior user turn
  if (base.length < 40 && history.length >= 3) {
    const prevUser = [...history]
      .reverse()
      .filter((m) => m.role === 'user')
      .slice(1, 2)[0]?.content;
    if (prevUser) {
      const prevClean = prevUser
        .replace(/^(?:>\s?.*\r?\n)+/g, '')
        .replace(/^\/[a-z]+\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      if (prevClean) return `${prevClean} ${base}`.slice(0, 180);
    }
  }
  return base.slice(0, 180);
}

function buildConversationTranscript(history: AiChatMessage[], contextBlock: string): string {
  const recent = history.slice(-12);
  return recent
    .map((m, idx) => {
      const text = String(m.content || '').slice(0, 8000);
      if (idx === recent.length - 1 && m.role === 'user') {
        return contextBlock ? `User:\n${contextBlock}\n\n${text}` : `User:\n${text}`;
      }
      return `${m.role === 'assistant' ? 'Assistant' : 'User'}:\n${text}`;
    })
    .join('\n\n');
}

const TRIVIAL_CHAT_RE =
  /^(?:yo+|hi+|hey+|hello|hola|sup|alo+|chào(?:\s+(?:bạn|bro|anh|em|cậu|ad|ai))?|xin\s+chào|ê+|ơi|ok+|oke+|okay|kk|ừ|ừm|vâng|dạ|thanks?(?:\s+you)?|thank\s+you|tks|ty|cảm\s+ơn(?:\s+nhiều|\s+bạn)?|good\s+(?:morning|afternoon|evening|night)|bye|tạm\s+biệt|test|ping|haha+|hihi+|lol+|bạn\s+là\s+ai\??|who\s+are\s+you\??|what\s+can\s+you\s+do\??|bạn\s+làm\s+được\s+gì\??|help\??)[.!?\s👍👋🙏]*$/i;

const DOC_DEICTIC_RE =
  /\b(this\s+(?:chapter|page|doc|document|section|paper|problem|code|diagram)|current\s+(?:chapter|page|section)|chương\s+này|trang\s+này|bài\s+này|phần\s+này|mục\s+này|đoạn\s+này|tài\s+liệu\s+này|code\s+(?:trên|của\s+tôi|của\s+mình))\b/i;

const ASK_IF_LIBRARY_HAS_RE =
  /\b(trong\s+thư\s+viện|thư\s+viện\s+(?:mình|có)|có\s+sách\s+nào|does\s+the\s+library\s+have|in\s+(?:our|the|my)\s+library)\b/i;

type AgenticRoute = 'direct' | 'doc_only' | 'search_library' | 'search_web' | 'search_both' | 'personal';

interface AgenticDecision {
  route: AgenticRoute;
  libraryQuery: string;
  webQuery: string;
  onEmptyLibrary: 'search_web' | 'inform_user';
}

async function decideAgenticAction(opts: {
  env: Env;
  geminiKey: string;
  lastUserMsg: string;
  history: AiChatMessage[];
  scope: string;
  mode: string;
  taskMode: boolean;
  allowWebSearch: boolean;
  explicitWebFlag: boolean;
  pinnedSources: string[];
  hasActiveDoc: boolean;
  hasQuoteOrCode: boolean;
  activeTitle?: string;
}): Promise<AgenticDecision> {
  const {
    env,
    geminiKey,
    lastUserMsg,
    history,
    scope,
    mode,
    taskMode,
    allowWebSearch,
    explicitWebFlag,
    pinnedSources,
    hasActiveDoc,
    hasQuoteOrCode,
    activeTitle,
  } = opts;

  const cleanMsg = lastUserMsg
    .replace(/^(?:>\s?.*\r?\n)+/g, '')
    .replace(/^\/[a-z]+\s*/i, '')
    .trim();

  // 1. Instant 0ms conversational / greeting fast-path (e.g. "yo", "hi", "chào", "thanks")
  if (
    !pinnedSources.length &&
    !hasQuoteOrCode &&
    mode === 'chat' &&
    !taskMode &&
    (!cleanMsg || (cleanMsg.length <= 44 && TRIVIAL_CHAT_RE.test(cleanMsg)))
  ) {
    return { route: 'direct', libraryQuery: '', webQuery: '', onEmptyLibrary: 'inform_user' };
  }

  const { terms } = extractAiKeywords(cleanMsg || lastUserMsg);
  const kwQuery = terms.join(' ') || cleanMsg.slice(0, 100);
  const defaultEmptyPolicy: 'search_web' | 'inform_user' =
    ASK_IF_LIBRARY_HAS_RE.test(cleanMsg) || !allowWebSearch ? 'inform_user' : 'search_web';

  // 2. Explicit user scope / directive fast-paths
  if (scope === 'personal') {
    return { route: 'personal', libraryQuery: kwQuery, webQuery: '', onEmptyLibrary: 'inform_user' };
  }
  if (scope === 'doc' || mode === 'translate' || mode === 'discuss' || mode === 'design-review') {
    return { route: hasActiveDoc || hasQuoteOrCode ? 'doc_only' : 'direct', libraryQuery: '', webQuery: '', onEmptyLibrary: 'inform_user' };
  }
  if (pinnedSources.length > 0 || scope === 'library' || mode === 'compare') {
    return { route: 'search_library', libraryQuery: kwQuery, webQuery: '', onEmptyLibrary: defaultEmptyPolicy };
  }
  if (allowWebSearch && isExplicitWebQuery(cleanMsg, history, explicitWebFlag, scope)) {
    return {
      route: 'search_web',
      libraryQuery: '',
      webQuery: deriveProactiveWebQuery(cleanMsg, history),
      onEmptyLibrary: 'search_web',
    };
  }
  if ((hasActiveDoc || hasQuoteOrCode) && DOC_DEICTIC_RE.test(cleanMsg)) {
    return { route: 'doc_only', libraryQuery: '', webQuery: '', onEmptyLibrary: 'inform_user' };
  }

  // 3. Fast LLM Agentic Router (`gemini-3.5-flash-lite`, minimal thinking, 3.2s cap)
  if (geminiKey) {
    const recentSummary = history
      .slice(-4, -1)
      .map((m) => `${m.role === 'user' ? 'U' : 'A'}: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 160)}`)
      .join('\n');
    const routerSys = [
      'You are an Agentic RAG action router for a 244-book CS/Systems/Math/ML technical library.',
      'Decide the optimal retrieval action BEFORE answering. Output ONLY valid single-line JSON:',
      '{"route":"direct"|"doc_only"|"search_library"|"search_web"|"search_both","libraryQuery":"2-6 concise English technical terms","webQuery":"concise web search query","onEmptyLibrary":"search_web"|"inform_user"}',
      'Rules:',
      '- "direct": greetings, small talk, meta chat, pure self-contained code debugging/syntax, elementary math, or SVG/canvas drawing that needs zero external lookup.',
      '- "doc_only": questions about the currently open chapter/PDF/problem/quote (ONLY when hasActiveDoc=true).',
      '- "search_library": CS, distributed systems, OS, DBs, compilers, algorithms, ML theory, or math covered in books/papers.',
      '- "search_web": current events, companies, releases, pricing, live APIs/modern frameworks not in classic CS books (ONLY when allowWebSearch=true).',
      '- onEmptyLibrary: "search_web" if online lookup helps when internal books lack it; "inform_user" if the user specifically asked whether our internal library has it or web search is unhelpful.',
    ].join('\n');
    const routerInput = [
      `hasActiveDoc=${hasActiveDoc}${activeTitle ? ` (${activeTitle.slice(0, 80)})` : ''}, allowWebSearch=${allowWebSearch}`,
      recentSummary ? `Prior context:\n${recentSummary}` : '',
      `Latest user message: ${cleanMsg.slice(0, 600)}`,
    ]
      .filter(Boolean)
      .join('\n');

    const rAttempt = await callGeminiNonStream(
      env,
      geminiKey,
      {
        model: 'gemini-3.5-flash-lite',
        store: false,
        system_instruction: routerSys,
        input: routerInput,
        generation_config: { thinking_level: 'minimal' },
      },
      3200,
    );
    if (rAttempt.ok) {
      const m = rAttempt.text.match(/\{[\s\S]*\}/);
      if (m) {
        try {
          const parsed = JSON.parse(m[0]) as Partial<AgenticDecision>;
          let route: AgenticRoute =
            parsed.route === 'direct' ||
            parsed.route === 'doc_only' ||
            parsed.route === 'search_library' ||
            parsed.route === 'search_web' ||
            parsed.route === 'search_both'
              ? parsed.route
              : 'search_library';
          if ((route === 'search_web' || route === 'search_both') && !allowWebSearch) {
            route = route === 'search_both' ? 'search_library' : 'direct';
          }
          if (route === 'doc_only' && !hasActiveDoc && !hasQuoteOrCode) {
            route = 'direct';
          }
          return {
            route,
            libraryQuery: typeof parsed.libraryQuery === 'string' && parsed.libraryQuery.trim() ? parsed.libraryQuery.trim() : kwQuery,
            webQuery:
              typeof parsed.webQuery === 'string' && parsed.webQuery.trim()
                ? parsed.webQuery.trim()
                : deriveProactiveWebQuery(cleanMsg, history),
            onEmptyLibrary: parsed.onEmptyLibrary === 'inform_user' || !allowWebSearch ? 'inform_user' : 'search_web',
          };
        } catch {}
      }
    }
  }

  // Deterministic fallback when router is unavailable
  if (terms.length === 0 && cleanMsg.split(/\s+/).length <= 3) {
    return { route: 'direct', libraryQuery: '', webQuery: '', onEmptyLibrary: 'inform_user' };
  }
  return {
    route: 'search_library',
    libraryQuery: kwQuery,
    webQuery: deriveProactiveWebQuery(cleanMsg, history),
    onEmptyLibrary: defaultEmptyPolicy,
  };
}

export async function handleAiChat(request: Request, env: Env, ctx: ExecutionContext | undefined): Promise<Response> {
  if (request.method !== 'POST') return aiJson({ error: 'method not allowed' }, 405);

  let req: AiChatRequest;
  try {
    req = (await request.json()) as AiChatRequest;
  } catch {
    return aiJson({ error: 'invalid JSON' }, 400);
  }
  if (!Array.isArray(req.messages) || req.messages.length === 0) {
    return aiJson({ error: 'messages required' }, 400);
  }

  const lastUserMsg = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const responseLang = detectMessageLang(lastUserMsg, req.lang === 'vi' ? 'vi' : 'en');
  const pinnedSources = (req.pinnedSources ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 4);
  const scope = req.scope || (req.searchLibrary ? 'library' : 'auto');
  const mode = req.mode || 'chat';
  const requestedModel = normalizeRequestedModel(req.model);
  const effort: 'low' | 'medium' | 'high' =
    req.effort === 'high' || req.effort === 'medium' ? req.effort : 'low';
  const taskMode = Boolean(req.taskMode);
  const allowWebSearch = req.webSearch !== false && scope !== 'doc' && scope !== 'personal';

  const studyCtx: AiChatContext = { ...(req.context ?? {}) };
  const docKey = studyCtx.docKey?.trim() || '';
  const activeSourceId =
    studyCtx.sourceId?.trim() || (docKey.includes(':') ? docKey.slice(0, docKey.indexOf(':')) : '');
  const activeDocPath = docKey.includes(':') ? docKey.slice(docKey.indexOf(':') + 1) : '';

  // Ensure or create D1 persistent thread up front so we can stream its ID immediately.
  let activeThreadId = typeof req.threadId === 'string' && req.threadId.trim() ? req.threadId.trim() : '';
  let activeThreadTitle = deriveThreadTitle(lastUserMsg, studyCtx);
  let threadTaskFiles: AiTaskFile[] = [];
  try {
    if (activeThreadId) {
      const existing = await getAiThreadWithMessages(env, activeThreadId);
      if (existing) {
        activeThreadTitle = existing.thread.title;
        threadTaskFiles = existing.files;
      } else {
        const created = await createAiThread(env, {
          id: activeThreadId,
          title: activeThreadTitle,
          scopeType: taskMode ? 'task' : scope !== 'auto' ? scope : studyCtx.pageType || 'library',
          scopeKey: docKey || pinnedSources[0] || null,
          model: requestedModel === 'auto' ? null : requestedModel,
        });
        activeThreadId = created.id;
        activeThreadTitle = created.title;
      }
    } else {
      const created = await createAiThread(env, {
        title: activeThreadTitle,
        scopeType: taskMode ? 'task' : scope !== 'auto' ? scope : studyCtx.pageType || 'library',
        scopeKey: docKey || pinnedSources[0] || null,
        model: requestedModel === 'auto' ? null : requestedModel,
      });
      activeThreadId = created.id;
      activeThreadTitle = created.title;
    }

    // Persist the latest user turn in D1.
    if (lastUserMsg.trim()) {
      await appendAiMessage(env, {
        threadId: activeThreadId,
        role: 'user',
        content: lastUserMsg,
        mode: taskMode ? 'task' : mode,
      });
    }
  } catch {
    // Never block chat streaming if D1 thread write transiently fails.
  }

  const { key: geminiKey } = await resolveGeminiKey(env);
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = async (obj: Record<string, unknown>) => {
    await writer.write(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
  };

  const pump = (async () => {
    const citations = new CitationRegistry();
    const toolTrace: AiToolTraceEntry[] = [];
    let finalAssistantText = '';
    let usedModel = '';

    const toolExecCtx: LocalToolExecCtx = {
      env,
      ctx,
      geminiKey,
      activeThreadId,
      citations,
      pinnedSources,
      lang: responseLang,
      send,
    };

    try {
      if (activeThreadId) {
        await send({ type: 'thread', threadId: activeThreadId, title: activeThreadTitle });
      }

      // 1. Pre-Action Agentic RAG Decision Router:
      // Deliberately decides whether to answer directly ("yo", small talk, self-contained code/math),
      // read only the open doc, search the 244-source library, search live web, or fall back when internal search is empty.
      const isPdfContext =
        studyCtx.pageType === 'pdf' ||
        (Boolean(activeSourceId) && Boolean(activeDocPath) && typeof studyCtx.page === 'number' && studyCtx.page >= 1);
      const hasActiveDoc = Boolean(activeSourceId) && (isPdfContext || Boolean(activeDocPath) || Boolean(studyCtx.sectionText?.trim()));
      const hasQuoteOrCode = Boolean(studyCtx.quote?.trim() || studyCtx.code?.trim() || studyCtx.diagramSummary?.trim());

      const decision = await decideAgenticAction({
        env,
        geminiKey,
        lastUserMsg,
        history: req.messages,
        scope,
        mode,
        taskMode,
        allowWebSearch,
        explicitWebFlag: req.webSearch === true,
        pinnedSources,
        hasActiveDoc,
        hasQuoteOrCode,
        activeTitle: studyCtx.title,
      });

      const needsAutoHydration =
        decision.route !== 'direct' &&
        decision.route !== 'search_web' &&
        Boolean(activeSourceId) &&
        (isPdfContext || Boolean(activeDocPath)) &&
        (!studyCtx.sectionText || studyCtx.sectionText.trim().length < 250) &&
        (decision.route === 'doc_only' || scope === 'doc');

      if (needsAutoHydration) {
        const targetPage = isPdfContext
          ? typeof studyCtx.page === 'number' && studyCtx.page >= 1
            ? Math.floor(studyCtx.page)
            : 1
          : undefined;
        const tid = isPdfContext ? 'auto-pdf-page' : 'auto-doc-section';
        const label = isPdfContext
          ? responseLang === 'vi'
            ? `Đọc trang ${targetPage} (${studyCtx.title || activeSourceId})`
            : `Reading p.${targetPage} (${studyCtx.title || activeSourceId})`
          : responseLang === 'vi'
            ? `Đọc nội dung (${studyCtx.title || activeSourceId})`
            : `Reading section (${studyCtx.title || activeSourceId})`;
        const readArgs = {
          sourceId: activeSourceId,
          ...(activeDocPath ? { path: activeDocPath } : {}),
          ...(targetPage ? { page: targetPage } : {}),
          ...(studyCtx.heading ? { heading: studyCtx.heading.replace(/^#/, '') } : {}),
        };
        await send({ type: 'tool_start', id: tid, name: 'read_doc_section', label, args: readArgs });
        try {
          const sec = await readDocSectionForAi(env, ctx, { ...readArgs, maxChars: 8500 });
          if (sec && sec.text.trim()) {
            const refIdx = citations.add({
              sourceId: sec.sourceId,
              sourceTitle: sec.sourceTitle,
              title: sec.title,
              ...(sec.heading ? { heading: sec.heading } : {}),
              ...(sec.page ?? targetPage ? { page: sec.page ?? targetPage } : {}),
              href: sec.href,
            });
            studyCtx.sectionText = `[${refIdx}] ${sec.text}`;
            const summary = targetPage
              ? `${sec.sourceTitle} · p.${sec.page ?? targetPage} (±1)`
              : `${sec.sourceTitle} · ${sec.heading || sec.title}`;
            await send({ type: 'tool_result', id: tid, name: 'read_doc_section', count: 1, summary });
            toolTrace.push({ id: tid, name: 'read_doc_section', label, count: 1, summary });
          } else {
            await send({ type: 'tool_result', id: tid, name: 'read_doc_section', count: 0, summary: 'No extracted text' });
            toolTrace.push({ id: tid, name: 'read_doc_section', label, count: 0, summary: 'No extracted text' });
          }
        } catch {
          await send({ type: 'tool_result', id: tid, name: 'read_doc_section', count: 0, summary: 'Section lookup failed' });
        }
      } else if (
        decision.route === 'direct'
      ) {
        // Strip ambient background chapter text on trivial/direct messages so "yo" never triggers unasked doc summaries
        if (!studyCtx.quote?.trim()) {
          delete studyCtx.sectionText;
        }
      } else if (activeSourceId && activeDocPath && (studyCtx.sectionText?.trim() || studyCtx.quote?.trim())) {
        const catalog = await getCatalog(env, ctx);
        const src = catalog.sources.find((s) => s.id === activeSourceId);
        const href = studyCtx.page
          ? `${docHref(activeSourceId, activeDocPath)}?page=${studyCtx.page}`
          : docHref(activeSourceId, activeDocPath, studyCtx.heading?.replace(/^#/, '') || undefined);
        const refIdx = citations.add({
          sourceId: activeSourceId,
          sourceTitle: src?.title ?? activeSourceId,
          title: studyCtx.title || activeDocPath,
          ...(studyCtx.heading ? { heading: studyCtx.heading.replace(/^#/, '') } : {}),
          ...(studyCtx.page ? { page: studyCtx.page } : {}),
          href,
        });
        if (studyCtx.sectionText) {
          studyCtx.sectionText = `[${refIdx}] ${studyCtx.sectionText}`;
        }
      }

      // 1b. Execute routed retrieval + proactive fallback when internal library returns 0 matches
      const collectedToolContext: string[] = [];
      let liveWebContextBlock = '';
      let retrievalStatusBlock = '';

      if (decision.route === 'personal') {
        const tid = 'router-personal';
        const args = { query: decision.libraryQuery || lastUserMsg.slice(0, 120), kind: 'all' };
        const label = toolStartLabel('search_personal', args, responseLang);
        await send({ type: 'tool_start', id: tid, name: 'search_personal', label, args });
        const pRes = await executeLocalTool(toolExecCtx, 'search_personal', args);
        await send({ type: 'tool_result', id: tid, name: 'search_personal', count: pRes.count, summary: pRes.summary });
        toolTrace.push({ id: tid, name: 'search_personal', label, count: pRes.count, summary: pRes.summary });
        const pSnippet = summarizeToolOutput('search_personal', pRes.output);
        if (pSnippet) {
          collectedToolContext.push(pSnippet);
          studyCtx.sectionText = [studyCtx.sectionText, pSnippet].filter(Boolean).join('\n\n');
        }
      }

      let needWebLookup = decision.route === 'search_web' || decision.route === 'search_both';
      let webFallbackFromEmptyLib = false;

      if (decision.route === 'search_library' || decision.route === 'search_both') {
        const libQuery = decision.libraryQuery || lastUserMsg.slice(0, 100);
        if (pinnedSources.length > 0) {
          let totalPinnedHits = 0;
          await Promise.all(
            pinnedSources.slice(0, 4).map(async (sid, idx) => {
              const tid = `router-pin-${idx}`;
              const args = { query: libQuery, source: sid, limit: 4 };
              const label = toolStartLabel('search_library', args, responseLang);
              await send({ type: 'tool_start', id: tid, name: 'search_library', label, args });
              const lRes = await executeLocalTool(toolExecCtx, 'search_library', args);
              await send({ type: 'tool_result', id: tid, name: 'search_library', count: lRes.count, summary: lRes.summary });
              toolTrace.push({ id: tid, name: 'search_library', label, count: lRes.count, summary: lRes.summary });
              totalPinnedHits += lRes.count;
              const snip = summarizeToolOutput('search_library', lRes.output);
              if (snip) collectedToolContext.push(snip);
            }),
          );
          if (totalPinnedHits === 0) {
            retrievalStatusBlock = `<retrieval_status status="pinned_empty">Pinned source(s) (${pinnedSources.join(', ')}) returned 0 direct matches for "${libQuery}". Explicitly tell the user that the pinned source(s) did not contain matching passages.</retrieval_status>`;
          }
        } else {
          const tid = 'router-lib';
          const args = { query: libQuery, limit: 6 };
          const label = toolStartLabel('search_library', args, responseLang);
          await send({ type: 'tool_start', id: tid, name: 'search_library', label, args });
          const lRes = await executeLocalTool(toolExecCtx, 'search_library', args);
          await send({ type: 'tool_result', id: tid, name: 'search_library', count: lRes.count, summary: lRes.summary });
          toolTrace.push({ id: tid, name: 'search_library', label, count: lRes.count, summary: lRes.summary });
          const snip = summarizeToolOutput('search_library', lRes.output);
          if (snip) {
            collectedToolContext.push(snip);
          } else if (lRes.count === 0) {
            if (decision.onEmptyLibrary === 'search_web' && allowWebSearch) {
              needWebLookup = true;
              webFallbackFromEmptyLib = true;
            } else {
              retrievalStatusBlock = `<retrieval_status status="internal_empty">Internal 244-source library returned 0 matches for "${libQuery}". Clearly inform the user that our internal library does not cover this specific topic before offering concise general knowledge (or asking if they want to search online).</retrieval_status>`;
            }
          }
        }
      }

      const proactiveWeb = allowWebSearch && needWebLookup;
      if (proactiveWeb) {
        const webQuery = decision.webQuery || deriveProactiveWebQuery(lastUserMsg, req.messages);
        if (webQuery) {
          const tid = webFallbackFromEmptyLib ? 'router-web-fallback' : 'auto-web-search';
          const webArgs = { query: webQuery, maxResults: 6 };
          const label = webFallbackFromEmptyLib
            ? responseLang === 'vi'
              ? `Không có trong thư viện · Tìm web: "${webQuery}"`
              : `Not in library · Searching web: "${webQuery}"`
            : toolStartLabel('search_web', webArgs, responseLang);
          await send({ type: 'tool_start', id: tid, name: 'search_web', label, args: webArgs });
          try {
            const webRes = await executeSearchWeb(env, geminiKey, webQuery, 6, citations, responseLang);
            await send({ type: 'tool_result', id: tid, name: 'search_web', count: webRes.count, summary: webRes.summary });
            toolTrace.push({ id: tid, name: 'search_web', label, count: webRes.count, summary: webRes.summary });
            const webSnippet = summarizeToolOutput('search_web', webRes.output);
            if (webSnippet) {
              collectedToolContext.push(webSnippet);
              liveWebContextBlock = `<live_web_results query="${webQuery.replace(/"/g, "'")}">\n${webSnippet}\n</live_web_results>\n${
                webFallbackFromEmptyLib
                  ? 'Internal library had 0 matches, so live web search was run automatically. Briefly mention that internal library lacked this topic and answer using the web citations [n] above.'
                  : 'Use the live web results above as your primary factual source (citing [1], [2], etc. inline).'
              }`;
            } else if (webFallbackFromEmptyLib) {
              retrievalStatusBlock = `<retrieval_status status="both_empty">Neither internal library nor web search returned direct results for "${webQuery}". Tell the user transparently.</retrieval_status>`;
            }
          } catch {
            await send({ type: 'tool_result', id: tid, name: 'search_web', count: 0, summary: 'Web search failed' });
          }
        }
      }

      const systemPrompt = buildStudySystemPrompt({
        responseLang,
        mode,
        scope,
        pinnedSources,
        webSearch: allowWebSearch,
        taskMode,
      });

      const preFetchedLibBlock =
        collectedToolContext.length > 0 && !proactiveWeb
          ? `<pre_fetched_library_passages>\n${collectedToolContext.join('\n\n').slice(0, 10_000)}\n</pre_fetched_library_passages>`
          : '';
      const baseContextBlock = formatStudyContextBlock(studyCtx as Record<string, unknown>);
      const taskFilesBlock = formatTaskFilesContextBlock(threadTaskFiles);
      const contextBlock = [baseContextBlock, preFetchedLibBlock, taskFilesBlock, liveWebContextBlock, retrievalStatusBlock]
        .filter(Boolean)
        .join('\n\n');
      const transcript = buildConversationTranscript(req.messages, contextBlock);
      const skipRetrievalTools = decision.route === 'direct';
      const toolsWithNativeSearch = buildToolDeclarations({
        allowWebSearch,
        taskMode,
        includeNativeGoogleSearch: allowWebSearch && !skipRetrievalTools,
        skipRetrievalTools,
      });
      const toolsFunctionOnly = buildToolDeclarations({
        allowWebSearch,
        taskMode,
        includeNativeGoogleSearch: false,
        skipRetrievalTools,
      });

      // 2. Primary Agentic Path: Gemini 4 Interactions API with strict model truthfulness, effort thinking_level & multi-round tool loop
      let succeeded = false;
      let lastGeminiErr = '';
      const isPinnedModel = requestedModel !== 'auto' && requestedModel !== 'workers-ai';
      const maxRounds = taskMode ? MAX_TASK_TOOL_ROUNDS : MAX_TOOL_ROUNDS;
      const roundTimeoutMs =
        effort === 'high' ? 55_000 : effort === 'medium' ? 30_000 : requestedModel === 'auto' ? 12_000 : 20_000;
      const streamTotalTimeoutMs = effort === 'high' ? 65_000 : effort === 'medium' ? 40_000 : 32_000;
      const streamIdleTimeoutMs = effort === 'high' ? 50_000 : effort === 'medium' ? 28_000 : 18_000;

      if (geminiKey && requestedModel !== 'workers-ai') {
        const candidates: string[] = isPinnedModel ? [requestedModel] : [...GEMINI_MODELS];

        for (const model of candidates) {
          let activeTools = toolsWithNativeSearch;
          let useGenCfg = true;
          const genCfg = { thinking_level: effort };
          let roundBody: Record<string, unknown> = {
            model,
            system_instruction: systemPrompt,
            input: transcript,
            ...(activeTools.length > 0 ? { tools: activeTools } : {}),
            generation_config: genCfg,
            stream: true,
          };

          let attempt = await callGeminiInteractions(env, geminiKey, roundBody, roundTimeoutMs);
          if (!attempt.ok && attempt.status === 400 && allowWebSearch && !skipRetrievalTools) {
            activeTools = toolsFunctionOnly;
            roundBody = {
              model,
              system_instruction: systemPrompt,
              input: transcript,
              ...(activeTools.length > 0 ? { tools: activeTools } : {}),
              generation_config: genCfg,
              stream: true,
            };
            attempt = await callGeminiInteractions(env, geminiKey, roundBody, roundTimeoutMs);
          }
          if (!attempt.ok && attempt.status === 400) {
            useGenCfg = false;
            roundBody = {
              model,
              system_instruction: systemPrompt,
              input: transcript,
              ...(activeTools.length > 0 ? { tools: activeTools } : {}),
              stream: true,
            };
            attempt = await callGeminiInteractions(env, geminiKey, roundBody, roundTimeoutMs);
          }

          // When pinned to a specific model, retry transient 503/504/429 up to 2x (500ms, 1400ms) on that EXACT model.
          if (isPinnedModel && !attempt.ok && (attempt.status === 503 || attempt.status === 504 || attempt.status === 429)) {
            for (const delayMs of [500, 1400]) {
              await new Promise((r) => setTimeout(r, delayMs));
              attempt = await callGeminiInteractions(env, geminiKey, roundBody, roundTimeoutMs);
              if (attempt.ok || (attempt.status !== 503 && attempt.status !== 504 && attempt.status !== 429)) break;
            }
          }

          if (!attempt.ok) {
            lastGeminiErr = `${model}: HTTP ${attempt.status}${attempt.detail ? ` (${attempt.detail.slice(0, 120)})` : ''}`;
            if (isPinnedModel) break;
            if (
              attempt.status !== 429 &&
              attempt.status !== 503 &&
              attempt.status !== 504 &&
              attempt.status !== 404 &&
              attempt.status !== 500
            ) {
              break;
            }
            continue;
          }

          usedModel = model;
          await send({ type: 'meta', provider: 'gemini', model, effort });

          let outcome = await consumeGeminiRound(attempt.response, send, citations, streamIdleTimeoutMs, streamTotalTimeoutMs);
          finalAssistantText += outcome.text;

          // Agentic tool loop (up to 3 rounds in Ask mode, 5 rounds in Task mode)
          let round = 0;
          let didToolWork = false;
          while (outcome.functionCalls.length > 0 && outcome.interactionId && round < maxRounds) {
            round++;
            didToolWork = true;
            const calls = outcome.functionCalls.slice(0, 5);

            // Emit tool_start for all parallel tool calls
            for (const c of calls) {
              const label = toolStartLabel(c.name, c.args, responseLang);
              await send({ type: 'tool_start', id: c.id, name: c.name, label, args: c.args });
            }

            // Execute all calls in parallel
            const executed = await Promise.all(
              calls.map(async (c) => {
                const label = toolStartLabel(c.name, c.args, responseLang);
                const r = await executeLocalTool(toolExecCtx, c.name, c.args);
                await send({ type: 'tool_result', id: c.id, name: c.name, count: r.count, summary: r.summary });
                toolTrace.push({ id: c.id, name: c.name, label, count: r.count, summary: r.summary });
                const snippet = summarizeToolOutput(c.name, r.output);
                if (snippet) collectedToolContext.push(snippet);
                return { call: c, output: r.output };
              }),
            );

            // Feed function_result back via previous_interaction_id (keep tools declared for schema compatibility; retry array result on 400).
            roundBody = {
              model,
              previous_interaction_id: outcome.interactionId,
              tools: activeTools,
              ...(useGenCfg ? { generation_config: genCfg } : {}),
              stream: true,
              input: executed.map(({ call, output }) => ({
                type: 'function_result',
                name: call.name,
                call_id: call.id,
                result: {
                  content: [{ type: 'text', text: JSON.stringify(output) }],
                },
              })),
            };

            let nextAttempt = await callGeminiInteractions(env, geminiKey, roundBody, roundTimeoutMs);
            if (!nextAttempt.ok && nextAttempt.status === 400) {
              roundBody = {
                model,
                previous_interaction_id: outcome.interactionId,
                tools: activeTools,
                stream: true,
                input: executed.map(({ call, output }) => ({
                  type: 'function_result',
                  name: call.name,
                  call_id: call.id,
                  result: [{ type: 'text', text: JSON.stringify(output) }],
                })),
              };
              nextAttempt = await callGeminiInteractions(env, geminiKey, roundBody, roundTimeoutMs);
            }
            if (!nextAttempt.ok) {
              lastGeminiErr = `${model} round ${round + 1}: HTTP ${nextAttempt.status}`;
              break;
            }
            outcome = await consumeGeminiRound(nextAttempt.response, send, citations, streamIdleTimeoutMs, streamTotalTimeoutMs);
            finalAssistantText += outcome.text;
          }

          // If the tool loop hit `maxRounds` (or ended without final prose) after gathering real tool context,
          // run ONE tool-free synthesis round on the EXACT SAME model so grounded answers & citations always render!
          if (!finalAssistantText.trim() && didToolWork) {
            const gathered = collectedToolContext.join('\n\n').slice(0, 14_000);
            const synthInstruction =
              responseLang === 'vi'
                ? 'Bạn đã hoàn tất toàn bộ bước tra cứu công cụ ở trên. Hãy tổng hợp ngay câu trả lời hoàn chỉnh, rõ ràng và trích dẫn chính xác bằng [n] dựa trên dữ liệu đã thu thập. Không gọi thêm công cụ.'
                : 'You have finished all tool lookups above. Synthesize a complete, direct, well-cited final answer using the [n] sources gathered above. Do not attempt additional tool calls.';
            const synthInput = gathered
              ? `${transcript}\n\n<gathered_tool_results>\n${gathered}\n</gathered_tool_results>\n\n${synthInstruction}`
              : `${transcript}\n\n${synthInstruction}`;
            let synthBody: Record<string, unknown> = {
              model,
              store: false,
              system_instruction: systemPrompt,
              input: synthInput,
              ...(useGenCfg ? { generation_config: genCfg } : {}),
              stream: true,
            };
            let synthAttempt = await callGeminiInteractions(env, geminiKey, synthBody, roundTimeoutMs);
            if (!synthAttempt.ok && synthAttempt.status === 400 && useGenCfg) {
              synthBody = {
                model,
                store: false,
                system_instruction: systemPrompt,
                input: synthInput,
                stream: true,
              };
              synthAttempt = await callGeminiInteractions(env, geminiKey, synthBody, roundTimeoutMs);
            }
            if (synthAttempt.ok) {
              outcome = await consumeGeminiRound(synthAttempt.response, send, citations, streamIdleTimeoutMs, streamTotalTimeoutMs);
              finalAssistantText += outcome.text;
            } else {
              lastGeminiErr = `${model} synthesis: HTTP ${synthAttempt.status}`;
            }
          }

          if (finalAssistantText.trim()) {
            succeeded = true;
            break;
          }
          if (outcome.error) {
            lastGeminiErr = `${model}: ${outcome.error}`;
          }
          // NEVER cascade once tool work has already executed or when pinned!
          if (didToolWork || isPinnedModel) {
            break;
          }
        }
      } else if (isPinnedModel && !geminiKey) {
        lastGeminiErr = `Model ${requestedModel} requires a server-side GEMINI_API_KEY.`;
      }

      // If user explicitly pinned a Gemini model and it failed, return a clean error — NEVER silently downgrade to Workers AI!
      if (!succeeded && isPinnedModel) {
        await send({
          type: 'error',
          error:
            responseLang === 'vi'
              ? `Model ${requestedModel} tạm thời không phản hồi (${lastGeminiErr || 'lỗi kết nối'}). Hãy thử lại hoặc chuyển sang Auto.`
              : `Pinned model ${requestedModel} failed (${lastGeminiErr || 'upstream unavailable'}). Retry or switch to Auto.`,
        });
        return;
      }

      // 3. Workers AI Fallback Parity (ONLY when requestedModel === 'workers-ai' OR requestedModel === 'auto' failed all Gemini models)
      if (!succeeded) {
        const ragSnippets =
          collectedToolContext.length > 0
            ? collectedToolContext.join('\n\n').slice(0, 8000)
            : decision.route === 'direct' ||
                decision.route === 'doc_only' ||
                decision.route === 'search_library' ||
                decision.route === 'search_both' ||
                proactiveWeb
              ? ''
              : await preRetrieveForFallback(toolExecCtx, req, lastUserMsg, toolTrace);
        const cfCtxBlock = [
          formatStudyContextBlock({
            ...(studyCtx as Record<string, unknown>),
            ...(ragSnippets && !liveWebContextBlock ? { ragSnippets } : {}),
          }),
          liveWebContextBlock,
          retrievalStatusBlock,
          liveWebContextBlock && collectedToolContext.length > 1
            ? collectedToolContext.slice(1).join('\n\n').slice(0, 4000)
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        const history = req.messages.slice(-10);
        const cfMessages = [
          { role: 'system', content: systemPrompt },
          ...history.map((m, idx) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content:
              idx === history.length - 1 && m.role === 'user'
                ? `${cfCtxBlock ? `${cfCtxBlock}\n\n` : ''}${String(m.content || '').slice(0, 6000)}`
                : String(m.content || '').slice(0, 4000),
          })),
        ];

        const cfRes = await runWorkersAiStream(env, cfMessages, send);
        if (cfRes.ok) {
          usedModel = cfRes.modelUsed;
          finalAssistantText = cfRes.text;
          succeeded = true;
        } else {
          await send({
            type: 'error',
            error: lastGeminiErr || cfRes.error || 'No AI provider available.',
          });
          return;
        }
      }

      // 4. Emit verified citations, persist assistant turn in D1, and finish! (No auto follow-up suggestion chips.)
      const finalCitations = citations.all();
      if (finalCitations.length > 0) {
        await send({ type: 'citations', items: finalCitations });
      }

      let messageId = '';
      if (activeThreadId && finalAssistantText.trim()) {
        try {
          const saved = await appendAiMessage(env, {
            threadId: activeThreadId,
            role: 'assistant',
            content: finalAssistantText,
            model: usedModel || null,
            mode: taskMode ? 'task' : mode,
            toolTrace,
            citations: finalCitations,
          });
          messageId = saved.id;
        } catch {}
      }

      await send({ type: 'done', threadId: activeThreadId, messageId });
    } catch (err) {
      await send({ type: 'error', error: (err as Error)?.message || 'Stream interrupted' });
    } finally {
      try {
        await writer.close();
      } catch {}
    }
  })();

  if (ctx) ctx.waitUntil(pump);

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
