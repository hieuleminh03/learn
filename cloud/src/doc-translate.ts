// Full-document & batch chapter technical Vietnamese translation pipeline with permanent R2 cache.
// Masks all <pre>, <code>, KaTeX math, <svg>, <img>, and HTML tag attributes before translation
// so code, formulas, anchors (`id`), and links (`href`) remain 100% bit-for-bit intact.
import { sha256Hex } from './auth';
import type { AuthContext, Env } from './env';
import { getRenderedDoc, getSourceById, getSourceToc } from './r2';

export interface TranslatedHeading {
  depth: number;
  text: string;
  id: string;
}

export interface StoredDocTranslation {
  version: 1;
  sourceId: string;
  docPath: string;
  sourceHash: string;
  titleVi: string;
  htmlVi: string;
  headingsVi: TranslatedHeading[];
  model: string;
  createdAt: string;
}

export interface SourceTranslationIndex {
  version: 1;
  sourceId: string;
  updatedAt: string;
  docs: Record<string, { sourceHash: string; updatedAt: string }>;
}

const TRANSLATION_VERSION = 1;
const GEMINI_CASCADE = ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.5-flash-lite'] as const;
const CF_FALLBACK_MODELS = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct'] as const;
const CHUNK_TARGET_CHARS = 6200;
const CHUNK_CONCURRENCY = 3;

const trJson = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

async function docTranslationR2Key(sourceId: string, docPath: string): Promise<string> {
  const pathHash = await sha256Hex(docPath);
  return `translations/vi/${sourceId}/${pathHash}.json`;
}

function sourceIndexR2Key(sourceId: string): string {
  return `translations/vi/${sourceId}/_index.json`;
}

async function computeSourceHash(title: string, html: string): Promise<string> {
  const digest = await sha256Hex(`v${TRANSLATION_VERSION}\n${title}\n${html}`);
  return digest.slice(0, 24);
}

// ---------- Balanced HTML Subtree & Attribute Masking ----------

const ATOMIC_TAGS = new Set(['pre', 'code', 'svg', 'math', 'script', 'style', 'kbd', 'samp', 'var']);
const ATOMIC_CLASS_RE = /\b(?:katex|katex-display|math-display|math-inline|codeblock|mermaid)\b/i;

function findBalancedEnd(html: string, openTagStart: number, tagName: string): number {
  const openTagEnd = html.indexOf('>', openTagStart);
  if (openTagEnd === -1) return -1;
  if (html[openTagEnd - 1] === '/') return openTagEnd + 1;

  const tagRe = new RegExp(`<(\\/)?${tagName}(?:\\s[^>]*)?>`, 'gi');
  tagRe.lastIndex = openTagEnd + 1;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const full = m[0];
    const isClosing = Boolean(m[1]);
    const isSelfClosing = !isClosing && full.endsWith('/>');
    if (isClosing) {
      depth--;
      if (depth === 0) return m.index + full.length;
    } else if (!isSelfClosing) {
      depth++;
    }
  }
  return -1;
}

export function maskHtmlForTranslation(html: string): {
  masked: string;
  keepList: string[];
  attrList: string[];
} {
  const keepList: string[] = [];
  const attrList: string[] = [];
  const stashKeep = (raw: string) => {
    const idx = keepList.length;
    keepList.push(raw);
    return `[[K_${idx}]]`;
  };
  const stashAttr = (raw: string) => {
    const idx = attrList.length;
    attrList.push(raw);
    return `[[A_${idx}]]`;
  };

  // Pass 1: Mask balanced atomic subtrees (<pre>, <code>, <svg>, <math>, .katex, .codeblock, etc.) and <img ...>
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);

    // HTML comment
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      if (endComment !== -1) {
        out += stashKeep(html.slice(lt, endComment + 3));
        i = endComment + 3;
        continue;
      }
    }

    const openMatch = html.slice(lt, lt + 240).match(/^<([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*)?>/);
    if (!openMatch) {
      out += '<';
      i = lt + 1;
      continue;
    }

    const fullOpen = openMatch[0];
    const tag = openMatch[1]!.toLowerCase();
    const attrs = openMatch[2] ?? '';

    if (tag === 'img' || tag === 'source' || tag === 'iframe' || tag === 'embed') {
      out += stashKeep(fullOpen);
      i = lt + fullOpen.length;
      continue;
    }

    if (ATOMIC_TAGS.has(tag) || ((tag === 'span' || tag === 'div') && ATOMIC_CLASS_RE.test(attrs))) {
      const endIdx = findBalancedEnd(html, lt, tag);
      if (endIdx !== -1) {
        out += stashKeep(html.slice(lt, endIdx));
        i = endIdx;
        continue;
      }
    }

    out += fullOpen;
    i = lt + fullOpen.length;
  }

  // Pass 2: Mask tag attributes (`id="..."`, `href="..."`, `class="..."`, etc.) so anchors & links never mutate
  const masked = out.replace(/<([a-zA-Z][a-zA-Z0-9:-]*)(\s+[^<>]+?)(\/?)>/g, (_full, tag: string, attrs: string, selfClose: string) => {
    const trimmed = attrs.trim();
    if (!trimmed) return `<${tag}${selfClose}>`;
    return `<${tag} ${stashAttr(trimmed)}${selfClose ? ' /' : ''}>`;
  });

  return { masked, keepList, attrList };
}

export function unmaskTranslatedHtml(
  translated: string,
  keepList: string[],
  attrList: string[],
): string {
  // Restore tag attributes first, then atomic subtrees
  let restored = translated.replace(/\[\[\s*A_(\d+)\s*\]\]/g, (_m, idxStr: string) => {
    const idx = Number(idxStr);
    return attrList[idx] ?? '';
  });
  restored = restored.replace(/\[\[\s*K_(\d+)\s*\]\]/g, (_m, idxStr: string) => {
    const idx = Number(idxStr);
    return keepList[idx] ?? '';
  });
  return restored;
}

function splitMaskedHtmlIntoChunks(masked: string, targetChars = CHUNK_TARGET_CHARS): string[] {
  if (masked.length <= targetChars) return [masked];

  // Split at top-level block tag boundaries
  const parts = masked.split(/(?=<(?:h[1-6]|p|ul|ol|table|blockquote|div|section|article|hr|details|figure)\b)/i);
  const chunks: string[] = [];
  let buf = '';

  for (const part of parts) {
    if (buf && buf.length + part.length > targetChars) {
      chunks.push(buf);
      buf = part;
    } else {
      buf += part;
    }
  }
  if (buf) chunks.push(buf);

  // If any single block was still huge, split on `</li>` or `</p>` or `\n`
  const finalChunks: string[] = [];
  for (const c of chunks) {
    if (c.length <= targetChars * 1.6) {
      finalChunks.push(c);
      continue;
    }
    const subParts = c.split(/(?<=<\/(?:li|p|tr|div)>\s*)/i);
    let subBuf = '';
    for (const sp of subParts) {
      if (subBuf && subBuf.length + sp.length > targetChars) {
        finalChunks.push(subBuf);
        subBuf = sp;
      } else {
        subBuf += sp;
      }
    }
    if (subBuf) finalChunks.push(subBuf);
  }

  return finalChunks;
}

function stripTagsToText(rawHtml: string): string {
  return rawHtml
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTranslatedHeadings(htmlVi: string, origHeadings: TranslatedHeading[]): TranslatedHeading[] {
  if (!origHeadings.length) return [];
  const byId = new Map<string, string>();
  const hRe = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = hRe.exec(htmlVi)) !== null) {
    const attrs = m[2] ?? '';
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
    if (!idMatch?.[1]) continue;
    const text = stripTagsToText(m[3] ?? '').replace(/^#\s*/, '').trim();
    if (text) byId.set(idMatch[1], text);
  }
  return origHeadings.map((h) => ({
    depth: h.depth,
    id: h.id,
    text: byId.get(h.id) || h.text,
  }));
}

// ---------- Gemini 4 Relay + Workers AI Translation Caller ----------

const DOC_TRANSLATE_SYSTEM_PROMPT = [
  'Bạn là kỹ sư hệ thống & dịch giả kỹ thuật cấp Staff dịch tài liệu Khoa học Máy tính, Hệ thống phân tán, AI/ML và Toán sang tiếng Việt.',
  'YÊU CẦU NGHIÊM NGẶT:',
  '1. Dịch sang tiếng Việt tự nhiên, sắc gọn, chuẩn văn phong kỹ sư thực chiến (tuyệt đối tránh giọng dịch máy cứng nhắc như "một cách hiệu quả", "việc thực hiện", "được sử dụng để").',
  '2. GIỮ NGUYÊN bằng tiếng Anh các thuật ngữ chuyên ngành chuẩn (ví dụ: thread, mutex, semaphore, deadlock, cache, page table, WAL, LSM-tree, B-tree, Raft, Paxos, quorum, consensus, idempotent, throughput, latency, tail latency, backpressure, syscall, pointer, slice, trait, borrow checker, gradient, backpropagation, attention, token, embedding, Big-O, hash table, heap, stack). Khi cần có thể dịch ý tự nhiên nhưng không Việt hoá ngô nghê các thuật ngữ gốc.',
  '3. BẢO TOÀN TUYỆT ĐỐI 100% cấu trúc thẻ HTML (<p>, <h2>, <ul>, <li>, <a>, <strong>, <em>, <table>, <doc-title>...) và TẤT CẢ các token giữ chỗ dạng [[K_0]], [[K_1]], [[A_0]], [[A_1]] đúng y nguyên vị trí ngữ pháp. Không xoá, không sửa số thứ tự, không dịch bất kỳ token [[K_...]] hay [[A_...]] nào.',
  '4. CHỈ trả về đúng đoạn HTML đã dịch — tuyệt đối KHÔNG bọc trong ```html, KHÔNG thêm lời mở đầu hay giải thích.',
].join('\n');

function extractInteractionText(data: unknown): string {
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

function cleanModelHtmlOutput(raw: string): string {
  let s = raw.trim();
  const fence = s.match(/^```(?:html|xml)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
  if (fence?.[1]) s = fence[1].trim();
  return s;
}

async function callGeminiChunk(
  env: Env,
  apiKey: string,
  model: string,
  chunkHtml: string,
  timeoutMs = 28_000,
): Promise<{ ok: true; text: string; model: string } | { ok: false; status: number }> {
  const bodies: Record<string, unknown>[] = [
    {
      model,
      store: false,
      system_instruction: DOC_TRANSLATE_SYSTEM_PROMPT,
      input: chunkHtml,
      generation_config: { thinking_level: 'minimal' },
    },
    {
      model,
      store: false,
      system_instruction: DOC_TRANSLATE_SYSTEM_PROMPT,
      input: chunkHtml,
    },
  ];

  for (const body of bodies) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs + 2000);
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
        if (res.status === 400) continue;
        return { ok: false, status: res.status };
      }
      const parsed = (await res.json().catch(() => null)) as unknown;
      const text = cleanModelHtmlOutput(extractInteractionText(parsed));
      if (text) return { ok: true, text, model };
    } catch {
      clearTimeout(timer);
      return { ok: false, status: 504 };
    }
  }
  return { ok: false, status: 400 };
}

async function translateHtmlChunk(env: Env, chunkHtml: string): Promise<{ text: string; model: string }> {
  const geminiKey = env.GEMINI_API_KEY?.trim() || '';
  if (geminiKey) {
    for (const model of GEMINI_CASCADE) {
      const res = await callGeminiChunk(env, geminiKey, model, chunkHtml, 28_000);
      if (res.ok) return { text: res.text, model: res.model };
    }
  }

  if (env.AI) {
    for (const cfModel of CF_FALLBACK_MODELS) {
      try {
        const out = (await env.AI.run(cfModel, {
          messages: [
            { role: 'system', content: DOC_TRANSLATE_SYSTEM_PROMPT },
            { role: 'user', content: chunkHtml },
          ],
          temperature: 0.15,
          max_tokens: 4096,
        })) as { response?: string };
        const text = cleanModelHtmlOutput(String(out?.response || ''));
        if (text) return { text, model: cfModel };
      } catch {}
    }
  }

  throw new Error('Translation service temporarily unavailable');
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(runners);
  return results;
}

// ---------- R2 Read / Write Helpers ----------

async function readCachedDocTranslation(
  env: Env,
  sourceId: string,
  docPath: string,
  expectedHash: string,
): Promise<StoredDocTranslation | null> {
  try {
    const key = await docTranslationR2Key(sourceId, docPath);
    const obj = await env.CONTENT.get(key);
    if (!obj) return null;
    const data = (await obj.json()) as StoredDocTranslation;
    if (data?.version === TRANSLATION_VERSION && data.sourceHash === expectedHash && data.htmlVi) {
      return data;
    }
  } catch {}
  return null;
}

async function readSourceIndex(env: Env, sourceId: string): Promise<SourceTranslationIndex> {
  try {
    const obj = await env.CONTENT.get(sourceIndexR2Key(sourceId));
    if (obj) {
      const parsed = (await obj.json()) as SourceTranslationIndex;
      if (parsed && typeof parsed.docs === 'object') return parsed;
    }
  } catch {}
  return { version: 1, sourceId, updatedAt: new Date().toISOString(), docs: {} };
}

async function updateSourceIndex(env: Env, sourceId: string, docPath: string, sourceHash: string): Promise<void> {
  try {
    const idx = await readSourceIndex(env, sourceId);
    const now = new Date().toISOString();
    idx.updatedAt = now;
    idx.docs[docPath] = { sourceHash, updatedAt: now };
    await env.CONTENT.put(sourceIndexR2Key(sourceId), JSON.stringify(idx), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
  } catch {}
}

// ---------- Public HTTP Handlers ----------

export async function handleDocTranslateStatus(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method !== 'GET') return trJson({ error: 'method not allowed' }, 405);
  const sourceId = url.searchParams.get('source')?.trim() ?? '';
  if (!sourceId) return trJson({ error: 'source is required' }, 400);
  const idx = await readSourceIndex(env, sourceId);
  return trJson({
    ok: true,
    sourceId,
    translatedPaths: Object.keys(idx.docs),
    count: Object.keys(idx.docs).length,
    updatedAt: idx.updatedAt,
  });
}

export async function handleDocTranslate(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext | undefined,
  auth: AuthContext,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'POST') return trJson({ error: 'method not allowed' }, 405);

  let sourceId = '';
  let docPath = '';
  let force = false;

  if (method === 'GET') {
    sourceId = url.searchParams.get('source')?.trim() ?? '';
    docPath = url.searchParams.get('path')?.trim() ?? '';
  } else {
    if (auth.isGuest) return trJson({ error: 'sign-in required for document translation' }, 403);
    let body: { source?: unknown; path?: unknown; docKey?: unknown; force?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return trJson({ error: 'invalid JSON' }, 400);
    }
    if (typeof body.docKey === 'string' && body.docKey.includes(':')) {
      const colon = body.docKey.indexOf(':');
      sourceId = body.docKey.slice(0, colon).trim();
      docPath = body.docKey.slice(colon + 1).trim();
    } else {
      sourceId = typeof body.source === 'string' ? body.source.trim() : '';
      docPath = typeof body.path === 'string' ? body.path.trim() : '';
    }
    force = body.force === true;
  }

  if (!sourceId || !docPath) return trJson({ error: 'source and path (or docKey) are required' }, 400);

  const [src, doc] = await Promise.all([
    getSourceById(env, ctx, sourceId),
    getRenderedDoc(env, ctx, sourceId, docPath),
  ]);
  if (!src || !doc) return trJson({ error: 'document not found' }, 404);
  if (doc.meta.render !== 'ok' || doc.meta.format === 'pdf') {
    return trJson({ error: 'only rendered HTML/Markdown chapters support full-page translation' }, 400);
  }

  const sourceHash = await computeSourceHash(doc.title, doc.html);

  if (!force) {
    const cached = await readCachedDocTranslation(env, sourceId, docPath, sourceHash);
    if (cached) {
      return trJson({ ok: true, cached: true, ...cached });
    }
  }

  if (method === 'GET') {
    return trJson({ ok: false, cached: false }, 404);
  }

  // Mask protected code/math/SVG/attributes and split into parallelizable chunks
  const escTitle = doc.title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const combinedHtml = `<doc-title>${escTitle}</doc-title>\n${doc.html}`;
  const { masked, keepList, attrList } = maskHtmlForTranslation(combinedHtml);
  const chunks = splitMaskedHtmlIntoChunks(masked, CHUNK_TARGET_CHARS);

  try {
    const translatedChunks = await mapWithConcurrency(chunks, CHUNK_CONCURRENCY, (chunk) => translateHtmlChunk(env, chunk));
    const usedModel = translatedChunks[0]?.model ?? 'gemini-4-hydrogen';
    const joinedMasked = translatedChunks.map((c) => c.text).join('\n');
    let unmasked = unmaskTranslatedHtml(joinedMasked, keepList, attrList);

    let titleVi = doc.title;
    const titleMatch = unmasked.match(/^\s*<doc-title>([\s\S]*?)<\/doc-title>\s*/i);
    if (titleMatch) {
      const parsedTitle = stripTagsToText(titleMatch[1] ?? '');
      if (parsedTitle) titleVi = parsedTitle;
      unmasked = unmasked.slice(titleMatch[0].length);
    }

    const origHeadings = (doc.headings ?? []).filter((h) => h.depth >= 2 && h.depth <= 4);
    const headingsVi = extractTranslatedHeadings(unmasked, origHeadings);

    const record: StoredDocTranslation = {
      version: TRANSLATION_VERSION,
      sourceId,
      docPath,
      sourceHash,
      titleVi,
      htmlVi: unmasked,
      headingsVi,
      model: usedModel,
      createdAt: new Date().toISOString(),
    };

    const r2Key = await docTranslationR2Key(sourceId, docPath);
    const persistPromise = Promise.all([
      env.CONTENT.put(r2Key, JSON.stringify(record), {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      }),
      updateSourceIndex(env, sourceId, docPath, sourceHash),
    ]).catch(() => {});

    if (ctx) ctx.waitUntil(persistPromise);
    else await persistPromise;

    // Ensure toc cache warm if needed
    void getSourceToc(env, ctx, sourceId).catch(() => {});

    return trJson({ ok: true, cached: false, ...record });
  } catch (err) {
    return trJson({ error: (err as Error)?.message || 'Translation failed' }, 502);
  }
}
