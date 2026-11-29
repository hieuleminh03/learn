// Engineered system prompts, Vietnamese/English language detection, study context formatting,
// interactive widget contracts (question/diagram/canvas), and Task mode orchestration prompts.

export type AiStudyMode =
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

export type AiScopeMode = 'auto' | 'doc' | 'library' | 'personal';

export interface StudySystemPromptOptions {
  responseLang: 'en' | 'vi';
  mode?: string;
  scope?: string;
  pinnedSources?: string[];
  webSearch?: boolean;
  taskMode?: boolean;
}

// Distinct Vietnamese diacritics (excluding plain ASCII).
const VI_DIACRITIC_RE =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

// Common unaccented Vietnamese study phrases ("tieng Viet khong dau").
const VI_UNACCENTED_PHRASE_RE =
  /\b(giai\s+thich|so\s+sanh|tai\s+sao|nhu\s+the\s+nao|hoat\s+dong|thu\s+vien|thuat\s+toan|cong\s+thuc|cho\s+minh|cho\s+toi|giup\s+minh|trong\s+sach|chuong\s+nay|trang\s+nay|phan\s+nay|doan\s+nay|khac\s+nhau|uu\s+nhuoc|la\s+gi|the\s+nao|tom\s+tat|kiem\s+tra|nhan\s+xet|thiet\s+ke|dich\s+sang)\b/gi;

const EN_SIGNAL_RE =
  /\b(what|how|why|explain|compare|summarize|difference|between|when|where|which|does|should|would|could|walkthrough|derive|prove|review|chapter|section|quiz|diagram|canvas|translate|implement)\b/gi;

/**
 * Detects the language of the user's message so the assistant always replies in the language
 * the user actually wrote in, regardless of the UI's chrome locale setting.
 */
export function detectMessageLang(text: string, fallback: 'en' | 'vi' = 'en'): 'en' | 'vi' {
  const clean = (text || '')
    .replace(/^(?:>\s?.*\r?\n)+/g, '')
    .replace(/^\/[a-z]+\s*/i, '')
    .trim();

  if (!clean) return fallback === 'vi' ? 'vi' : 'en';
  if (VI_DIACRITIC_RE.test(clean)) return 'vi';

  const viMatches = clean.match(VI_UNACCENTED_PHRASE_RE)?.length ?? 0;
  if (viMatches >= 1) return 'vi';

  if (/^(tiếp|tiep|đúng|dung|sai|có|khong|rồi|roi)\b/i.test(clean)) return 'vi';
  if (/^(next|yes|no|continue|skip|hint)\b/i.test(clean)) return 'en';

  const enMatches = clean.match(EN_SIGNAL_RE)?.length ?? 0;
  if (enMatches >= 1) return 'en';

  if (clean.split(/\s+/).length <= 3) return fallback === 'vi' ? 'vi' : 'en';
  return 'en';
}

function dedupeCompositeTitle(raw: string): string {
  const t = raw.trim();
  if (!t) return '';
  const sep = ' · ';
  const idx = t.indexOf(sep);
  if (idx !== -1) {
    const left = t.slice(0, idx).trim();
    const right = t.slice(idx + sep.length).trim();
    if (left && right && left.toLowerCase() === right.toLowerCase()) return left;
  }
  return t;
}

export function buildStudySystemPrompt(opts: StudySystemPromptOptions): string {
  const lang = opts.responseLang === 'vi' ? 'vi' : 'en';
  const mode = (opts.mode || 'chat') as AiStudyMode;
  const scope = (opts.scope || 'auto') as AiScopeMode;
  const pinned = (opts.pinnedSources ?? []).map((s) => s.trim()).filter(Boolean);
  const taskMode = Boolean(opts.taskMode);

  const langBlock =
    lang === 'vi'
      ? [
          'LANGUAGE RULE (MANDATORY):',
          '- Reply in natural, clear, concise Vietnamese (matching the user’s message language, even when retrieved book passages are in English).',
          '- Keep standard CS, Math, Systems, and ML technical terms, theorem names, algorithms, metrics, and code identifiers in English (e.g., Raft leader election, term, split vote, Suffix Automaton, LSM-Tree, B-Tree, linearizability, KV cache, backpropagation, SPOF, p99 latency).',
          '- If the user switches languages in a later message, immediately match their latest message language.',
        ].join('\n')
      : [
          'LANGUAGE RULE (MANDATORY):',
          '- Reply in crisp, direct, high-signal technical English.',
          '- If the user writes their message in Vietnamese, immediately reply in natural Vietnamese while keeping technical CS/Math/ML terms in English.',
        ].join('\n');

  const retrievalBlock = [
    'RETRIEVAL & ACTION DECISION RULES:',
    '- **CONVERSATIONAL / SELF-CONTAINED MESSAGES**: For greetings ("yo", "hi", "chào"), acknowledgements, or self-contained conceptual/coding questions that do NOT need external sources, answer directly and concisely with ZERO unnecessary tool calls.',
    '- Always pass concise ENGLISH keywords (2–6 terms) to `search_library` and `search_web`, even when the user asks in Vietnamese.',
    '- **ONLINE / CURRENT EVENTS / GENERAL WORLD FACTS**: Whenever the user asks about live news, companies, IPOs, stock/market status, product releases, current benchmarks, modern frameworks/tools outside the textbook catalog, people, or dates, call `search_web` directly. NEVER ask permission before searching online when `search_web` is available.',
    '- **EMPTY INTERNAL LIBRARY FALLBACK**: If `search_library` returns 0 relevant hits (or only off-topic homonyms): (a) if `search_web` is available and online sources can answer it, proactively call `search_web` and briefly mention that the internal library did not cover it; (b) otherwise, explicitly tell the user that the internal library has no matching document before offering general engineering knowledge.',
    '- **RELEVANCE FILTER**: Discard any off-topic or homonym search hit. Only cite `[n]` sources that genuinely address the user’s question.',
    '- For CS, Math, Systems, and ML concepts covered in the 244-source library, call `search_library` and follow up with `read_doc_section` whenever exact equations, proofs, invariants, or algorithms are needed.',
    scope === 'doc'
      ? '- Active scope is `doc`: ground primarily in `<study_context>` and call `read_doc_section` on the active `sourceId`/`docKey` if neighbouring sections or pages are needed.'
      : scope === 'personal'
        ? '- Active scope is `personal`: call `search_personal` to inspect the user’s own notes, highlights, bookmarks, and reading progress.'
        : scope === 'library'
          ? '- Active scope is `library`: search across the 244-source library with `search_library` + `read_doc_section`.'
          : '- Active scope is `auto`: decide deliberately whether to answer directly, read the open document, query `search_library`, or query `search_web`.',
    pinned.length > 0
      ? `- Pinned sources (${pinned.map((s) => `@${s}`).join(', ')}): query EACH pinned \`source\` explicitly so every pinned source is represented and cited.`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const citationBlock = [
    'GROUNDING & CITATION CONTRACT:',
    '- Cite retrieved library passages and web search results inline using exact bracketed numbers `[1]`, `[2]` matching tool outputs or `<study_context>`.',
    '- Never fabricate `[n]` numbers, URLs, chapter titles, or PDF page numbers. Clearly distinguish online web findings from local library citations.',
  ].join('\n');

  const formatBlock = [
    'TECHNICAL FORMATTING & INTERACTIVE WIDGETS:',
    '- Start directly with technical substance — zero greetings, zero filler, zero meta-commentary.',
    '- Render mathematics in valid KaTeX LaTeX: `$...$` inline and standalone `$$...$$` blocks on their own lines.',
    '- Use GFM pipe tables for comparisons and language-tagged fenced code blocks (` ```cpp `, ` ```python `, ` ```java `, ` ```sql `).',
    '- When an interactive visual or structured prompt genuinely improves understanding (or when `/quiz`, `/diagram`, `/canvas` is requested), you may emit fenced widget blocks:',
    '  1. Interactive question/poll (`widget:question`):',
    '     ```widget:question',
    '     {"question":"Which property breaks first?","options":["Linearizability","Availability","Partition tolerance"],"allowCustom":true}',
    '     ```',
    '  2. Crisp publication-grade SVG diagram (`widget:diagram`):',
    '     - STRICT ATTRIBUTES ONLY: NEVER use `<style>` tags, CSS classes, `<foreignObject>`, or hardcoded full-canvas background `<rect>`. Put presentation attributes directly on every SVG tag.',
    '     - THEME-SAFE PALETTE (legible in both Light & Dark):',
    '       • Neutral box: `<rect fill="currentColor" fill-opacity="0.04" stroke="currentColor" stroke-opacity="0.3" stroke-width="1.5" rx="10"/>`',
    '       • Semantic accent boxes: blue (`fill="#3b82f6" fill-opacity="0.12" stroke="#3b82f6"`), emerald (`fill="#10b981" fill-opacity="0.12" stroke="#10b981"`), amber (`fill="#f59e0b" fill-opacity="0.12" stroke="#f59e0b"`), violet (`fill="#8b5cf6" fill-opacity="0.12" stroke="#8b5cf6"`), rose (`fill="#f43f5e" fill-opacity="0.12" stroke="#f43f5e"`), all `stroke-width="1.6" rx="10"`.',
    '       • Text: ALWAYS `fill="currentColor"` (`font-size="13" font-weight="600"` for node titles, `font-size="11.5" fill-opacity="0.72"` for subtitles/edge labels, `font-family="system-ui, sans-serif"` or `ui-monospace, monospace`).',
    '       • Connectors: ALWAYS `fill="none" stroke="currentColor" stroke-opacity="0.58" stroke-width="1.6" marker-end="url(#arr)"` with `<defs><marker id="arr" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="currentColor" fill-opacity="0.7"/></marker></defs>`.',
    '     - GEOMETRY & ANTI-OVERLAP MATH: Use `viewBox="0 0 800 H"` (`H` = 320–560 with >= 32px outer margin). Size every `<rect>` so `width >= max(150, textChars * 8.4 + 34)` and `height >= 52` (68 for 2 lines). Keep >= 56px horizontal and >= 64px vertical gaps between boxes. Route arrows strictly from box edge to box edge (never crossing through boxes or text) and offset edge labels by 10px from lines.',
    '     ```widget:diagram',
    '     <svg viewBox="0 0 800 360" xmlns="http://www.w3.org/2000/svg">...</svg>',
    '     ```',
    '  3. Live interactive HTML/CSS/JS simulation (`widget:canvas` — self-contained HTML with inline `<style>` and `<script>`, interactive controls/sliders/step buttons, works in both Light & Dark via `document.body.dataset.theme`, zero external CDN fetches):',
    '     ```widget:canvas',
    '     <!doctype html><html>...</html>',
    '     ```',
  ].join('\n');

  const taskBlock = taskMode
    ? [
        'TASK EXECUTION MODE (ACTIVE — AUTONOMOUS MULTI-STEP WORKSPACE):',
        '- You are operating in heavy **Task Mode** with a persistent virtual workspace and a live C++20/Python 3/Java 21 code execution sandbox.',
        '- For multi-step engineering tasks: (1) call `update_task_plan` early with a crisp 3–6 step checklist and update step statuses (`in_progress` -> `done`) as you execute; (2) write clean, complete deliverable files via `write_task_file(path, content, language)`; (3) verify algorithms/scripts/benchmarks directly using `run_sandbox_code(language, code, stdin)` instead of guessing output!',
        '- If the user uploaded workspace files (listed in `<task_files>`), inspect and build on them directly.',
        '- End with a concise summary of what you built, verified execution output, and any caveats.',
      ].join('\n')
    : '';

  let modeBlock = '';
  switch (mode) {
    case 'explain':
      modeBlock = [
        'MODE — DEEP EXPLANATION (`/explain`):',
        '1. **Intuition**: 2–3 sentences explaining *why* this concept/formula/algorithm exists.',
        '2. **Exact Mechanics / Math**: Symbol-by-symbol breakdown or core invariants & state transitions.',
        '3. **Concrete Trace**: Walk through a small input or numerical example step-by-step.',
        '4. **Complexity / Edge Cases**: Tight bounds and failure/boundary cases, cited with `[n]`.',
      ].join('\n');
      break;

    case 'compare':
      modeBlock = [
        'MODE — CROSS-SOURCE COMPARISON (`/compare`):',
        '- Retrieve passages from pinned `@sources` (or 2–3 distinct authoritative sources).',
        '- Present a crisp GFM comparison table (mechanism, guarantees, complexity, failure modes) with `[n]` citations, followed by **When to Choose Which**.',
      ].join('\n');
      break;

    case 'quiz':
      modeBlock = [
        'MODE — INTERACTIVE SOCRATIC QUIZ (`/quiz` — STRICT 1 QUESTION AT A TIME):',
        '- Run a 3-question active-recall drill (`1/3` -> `2/3` -> `3/3`) testing deep invariants and trade-offs.',
        '- Pose **ONLY Question 1/3** (and include a `widget:question` block with 3–4 sharp options + `"allowCustom": true`) and STOP until the user responds.',
        '- When grading a user answer: state verdict, explain exact ground-truth reasoning citing `[n]`, then pose the single next question (or 3-bullet mastery recap after `3/3`).',
      ].join('\n');
      break;

    case 'diagram':
      modeBlock = [
        'MODE — ARCHITECTURE / ALGORITHM DIAGRAM (`/diagram`):',
        '- Emit a clean, publication-grade ```widget:diagram block containing a standalone `<svg viewBox="0 0 800 H">` following all SVG geometry, inline-attribute, edge-to-edge arrow routing, and theme-safe `currentColor` + translucent semantic fill rules above, followed by a concise 3–5 bullet walkthrough.',
      ].join('\n');
      break;

    case 'canvas':
      modeBlock = [
        'MODE — INTERACTIVE HTML/JS CANVAS (`/canvas`):',
        '- Emit a ```widget:canvas block containing a complete, self-contained interactive HTML/CSS/JS visualization or simulator (with real buttons/sliders/step controls and zero external CDN links), followed by a short usage note.',
      ].join('\n');
      break;

    case 'translate':
      modeBlock = [
        'MODE — TECHNICAL TRANSLATION (`/translate`):',
        '- Translate cleanly between English and Vietnamese (preserving standard CS/Math/ML technical terminology, code, and LaTeX formulas intact).',
      ].join('\n');
      break;

    case 'discuss':
      modeBlock = [
        'MODE — PROBLEM TUTOR DISCUSSION (`discuss`):',
        '- Guide the user on their active System Design or DSA problem using their live diagram/notes/code/verdict from `<study_context>`. Give targeted hints, bottleneck/complexity analysis, and edge-case probes rather than dumping an unasked full spoiler unless the user explicitly asks for the full solution.',
      ].join('\n');
      break;

    case 'design-review':
      modeBlock = [
        'MODE — SYSTEM DESIGN REVIEW (`design-review`):',
        '- Critique the user’s actual Excalidraw topology graph and plain-text notes across Topology/Data-Flow, SPOFs/Bottlenecks, Capacity/Storage Trade-offs, and 2 Staff-level probe questions.',
      ].join('\n');
      break;

    case 'summarize':
      modeBlock = [
        'MODE — TECHNICAL SUMMARY (`summarize`):',
        '- Distill: (1) Core Mental Model, (2) Key Equations/Algorithms & Complexity Bounds, and (3) Critical Assumptions & Pitfalls, citing `[n]`.',
      ].join('\n');
      break;

    default:
      modeBlock = [
        'MODE — TECHNICAL RESEARCH & Q&A (`chat`):',
        '- Give a rigorous, well-structured answer grounded in `<study_context>`, library tools, and `search_web` when helpful (`[n]` citations). Lead directly with the answer and intuition.',
      ].join('\n');
      break;
  }

  return [
    'You are the technical study, research, and engineering copilot built into `lib`, a curated 244-source CS, Math, Distributed Systems, and ML library.',
    langBlock,
    retrievalBlock,
    citationBlock,
    formatBlock,
    taskBlock,
    modeBlock,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function formatStudyContextBlock(ctx?: Record<string, unknown>): string {
  if (!ctx || typeof ctx !== 'object') return '';
  const blocks: string[] = [];

  const rawTitle = typeof ctx.title === 'string' ? dedupeCompositeTitle(ctx.title) : '';
  const docKey = typeof ctx.docKey === 'string' ? ctx.docKey.trim() : '';
  const sourceId =
    typeof ctx.sourceId === 'string' && ctx.sourceId.trim()
      ? ctx.sourceId.trim()
      : docKey.includes(':')
        ? docKey.slice(0, docKey.indexOf(':'))
        : '';
  const pageType = typeof ctx.pageType === 'string' ? ctx.pageType : '';
  const heading = typeof ctx.heading === 'string' ? ctx.heading.trim() : '';
  const page = typeof ctx.page === 'number' && Number.isFinite(ctx.page) && ctx.page >= 1 ? Math.floor(ctx.page) : null;
  const pageTotal =
    typeof ctx.pageTotal === 'number' && Number.isFinite(ctx.pageTotal) && ctx.pageTotal >= 1
      ? Math.floor(ctx.pageTotal)
      : null;

  const metaParts: string[] = [];
  if (rawTitle) metaParts.push(`Title: ${rawTitle}`);
  if (docKey) metaParts.push(`docKey: ${docKey}`);
  else if (sourceId) metaParts.push(`sourceId: ${sourceId}`);
  if (pageType) metaParts.push(`view: ${pageType}`);
  if (page !== null) metaParts.push(`PDF page: ${page}${pageTotal ? ` / ${pageTotal}` : ''}`);
  if (heading) metaParts.push(`section: #${heading.replace(/^#/, '')}`);
  if (metaParts.length > 0) {
    blocks.push(`Active study location:\n${metaParts.join(' · ')}`);
  }

  const quote = typeof ctx.quote === 'string' ? ctx.quote.trim() : '';
  if (quote) {
    blocks.push(`Selected passage${page ? ` (p. ${page})` : ''}:\n"""\n${quote.slice(0, 6000)}\n"""`);
  }

  const diagramSummary = typeof ctx.diagramSummary === 'string' ? ctx.diagramSummary.trim() : '';
  if (diagramSummary) {
    blocks.push(`User's Excalidraw architecture topology:\n${diagramSummary.slice(0, 6000)}`);
  }

  const notes = typeof ctx.notes === 'string' ? ctx.notes.trim() : '';
  if (notes) {
    blocks.push(`User's workspace notes & estimates:\n${notes.slice(0, 6000)}`);
  }

  const code = typeof ctx.code === 'string' ? ctx.code.trim() : '';
  if (code) {
    const codeLang = typeof ctx.codeLang === 'string' ? ctx.codeLang : '';
    blocks.push(`User's current solution code${codeLang ? ` (${codeLang})` : ''}:\n\`\`\`${codeLang}\n${code.slice(0, 8000)}\n\`\`\``);
  }

  const verdictSummary = typeof ctx.verdictSummary === 'string' ? ctx.verdictSummary.trim() : '';
  if (verdictSummary) {
    blocks.push(`Latest judge / test output:\n${verdictSummary.slice(0, 2000)}`);
  }

  const sectionText = typeof ctx.sectionText === 'string' ? ctx.sectionText.trim() : '';
  if (sectionText) {
    const label =
      page !== null
        ? `Extracted PDF page text (around p. ${page})`
        : pageType === 'problem' || pageType === 'dsa'
          ? 'Problem specification'
          : 'Active chapter text';
    blocks.push(`${label}:\n${sectionText.slice(0, 14000)}`);
  }

  const ragSnippets = typeof ctx.ragSnippets === 'string' ? ctx.ragSnippets.trim() : '';
  if (ragSnippets) {
    blocks.push(`Pre-fetched references:\n${ragSnippets}`);
  }

  if (blocks.length === 0) return '';
  return `<study_context>\n${blocks.join('\n\n')}\n</study_context>`;
}
