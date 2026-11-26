# learn: design and architecture

A personal, local-only study library. It runs on 127.0.0.1 for one person. It reads only what `sources/` holds.

There are no accounts, analytics, marketing, pricing, upsell, social proof or "Pro" tiers. The UI never invents content. That rules out AI-written summaries or blurbs, difficulty ratings, fake metrics, and reading times that are not computed from the text. Provenance (`original URL`, `license`, `retrieved_at`, commit, SHA-256) is kept in `sources/lock/*.json` on disk; the reading UI strips trademarks, publisher/author branding, and provenance tables so the workspace stays focused on personal study. Every listed source is locally fetched (`0` link-only stubs).

## 1. Product

Purpose: **read** first, then **operate** (track progress, practice).

Primary tasks:
1. Resume exactly where I stopped: any doc and its scroll position, or any PDF and its page.
2. Find anything across all sources: full text, including PDF pages, with jumps to the hit.
3. Follow a path (an ordered list of sources) and see progress.
4. Practice design problems by writing my own answer before progressively revealing the source's solution, then schedule a review.
5. Keep notes attached to a doc or PDF page.

### Routes
| Route | Screen |
|---|---|
| `/` | Desk (home) |
| `/library` | All sources |
| `/s/[source]` | Source overview |
| `/read/[source]/[...path]` | Reader. Format-aware: md, mdx, qmd, ipynb, asciidoc, html, code, rst, pdf |
| `/paths`, `/paths/[id]` | Learning paths |
| `/problems`, `/problems/[id]` | Problem list, practice view |
| `/papers` | Papers timeline |
| `/notes` | Notes & bookmarks hub |
| `/search?q=` | Full search results (the palette is the fast path) |
| `/raw/[source]/[...path]` | Raw bytes (images, PDFs, notebooks), confined to `sources/` |
| `/api/*` | JSON: progress, notes, bookmarks, practice, search, activity |

### Desk `/`
- **Header summary:** mono counts for `docs done`, `solid problems`, and `papers read`.
- **First viewport, left (wide):** "Continue". The last 8 opened docs, each showing source, doc title, a progress bar, last-opened time, and a link that resumes the position.
- **First viewport, right:** stacked blocks:
  - "Review due": problems due today, with a count and direct links.
  - "Paths": each path with a mono count `07/31` and a thin bar.
  - "Paper of the day": a deterministic pick by date from unread papers. Title in serif, year and domain in mono, "Open PDF".
  - "Bookmarks": saved reader bookmarks with quick jump links and link to `/notes`.
- **Below:** an activity heatmap for the last 26 weeks (minutes read per day), drawn with a single-accent scale.
- **First run, no progress yet:** show the path list with "Start" actions and a link to the Library. No hero, no slogan.

### Library `/library`
- Dense rows, not cards. A row has:
  - mono index;
  - clean title (without trademark/publisher parentheticals);
  - format tag (`PDF`, `REPO`, `WEB`, `PAGES`, `PAPER`);
  - a domain dot with its label;
  - progress (`12/48`, `p. 120/734`, or `48 docs`) paired with an inline 2 px progress bar when started;
  - a status tick.
- Filters: domain, format, status. The title filter is instant and client-side. Unavailable items sort last.
- Group by domain, or show flat. Sort by default order, title, last opened, progress, or size.
- Manual sources that are not downloaded yet show "Not downloaded"; unavailable/failed sources show "Unavailable".

### Source overview `/s/[source]`
- Focused single-column layout (`max-width: 960px` container) with kicker `DOMAIN · FORMAT · N chapters/pages · ~N min read`, title, progress bar, and "Continue" / "Start" ("Open PDF" for PDFs) actions.
- Body: the TOC tree with mono chapter numbers `01 02 …`, per-chapter progress counts `3/7`, status ticks, an instant chapter filter input (supporting lazy trees via `/api/docs`), and "Expand all" / "Collapse all" toggles.
- PDF: the PDF outline (if any), the page count, and the resume page.

### Reader `/read/...`
- **Top edge:** 2 px scroll progress hairline pinned under the sticky bar.
- **Width ≥ 1200 px:** three columns:
  - left nav, 272 px: the source TOC tree with instant filter input (lazy-loads `/api/docs` when paginated), current item highlighted, and status ticks;
  - center: content with a 72ch measure (or wider measure via reading preferences);
  - right, 220 px: "On this page", with scrollspy.
- **960–1199 px:** the right TOC moves behind a button.
- **Under 960 px:** the left nav becomes a drawer, and the TOC becomes a dropdown under the title.
- **Sticky top bar (48 px):**
  - breadcrumbs `Library / Source / Chapter`;
  - actions: `Aa` reading preferences popover (Font: `Sans` / `Serif`, Size: `Compact` / `Default` / `Relaxed`, Width: `72ch` / `Wide`, persisted in `localStorage` via `public/theme-init.js`), Mark done `m`, toggleable Bookmark `b` (`aria-pressed`), Notes `n` (shows active dot when the doc has notes), and Prev/Next `[` `]` (also `k`/`j`).
- **Doc header:**
  - kicker `SOURCE · SECTION`;
  - H1;
  - a mono meta line: `~N min · M words · FORMAT`, where minutes = words / 230.
- **Footer:** `"Practice problem →"` button when the doc maps to a problem in `curation/problems.yaml`, plus Prev/Next and "Mark done & next".
- **Notes `/notes` & slide-over:** a right slide-over (380 px) with a markdown textarea per doc (autosaves and notifies the active dot), plus the `/notes` hub with `Notes` and `Bookmarks` tabs, instant text filter, and delete actions.
- **Position:** autosaved every few seconds (scroll ratio plus nearest heading id), restored on open.

### PDF reader (same route, `.pdf`)
- **Layout:** a full-height viewer. The left panel shows the PDF outline, or page thumbnails when there is no outline. The center shows continuous pages with a text layer (selectable text, find highlights).
- **Toolbar:**
  - page `n / N` (editable);
  - zoom − / +;
  - fit width;
  - find (`/` or ⌘F inside the viewer);
  - "dark pages" toggle (invert and hue-rotate);
  - Mark done, Bookmark (tracks active page), Notes.
- **State:** saves the current page and restores it. Notes are keyed by page.

### Problems `/problems`, `/problems/[id]`
- **List:** grouped by category (System design, Object-oriented design, Low-level design), with instant search input, status filter tabs (`All` / `New` / `Due` / `In progress` / `Solid`), `"Practice next due"` and `"Random unstarted"` actions, and clean trademark-free problem titles + review dates.
- **Practice view, ≥ 1200 px:** two panes.
  - **Left:** the problem statement (the source's prompt sections), followed by the solution sections revealed so far.
  - **Right:** "My answer", a markdown editor with `Write` and `Preview` tabs (server-rendered via `/api/preview` without HTML title stripping) that autosaves. Pre-filled once with empty scaffold headings: `Requirements`, `Core entities`, `API`, `High-level design`, `Deep dives`.
- **Reveal:** one source section at a time, with a button labelled with the next section's real heading ("Reveal: High-level design").
- **After the last reveal:** a self-grade (Again / Hard / Good / Easy) schedules the next review (SM-2-lite). An optional 45-min timer appears in mono.
- **Under 1200 px:** the panes become tabs (Problem, My answer).

### Papers `/papers`
- **Top:** "Paper of the day", plus instant client-side title/year filter and domain/unread filters.
- **Timeline:** grouped by year, with a mono year header and a sort toggle (newest/oldest first). Each row shows the title (serif), domain (Systems/ML/Graph theory), status, and "Open".

### Paths `/paths`, `/paths/[id]`
- **Index:** rows showing the path title, mono counts `N SOURCES`, a progress bar, and "Continue".
- **Detail:** numbered steps `01…`. Each step links to a source, or to a doc within a source, and shows its status tick and progress. The step list comes from `curation/paths.yaml`.

### Search
- **⌘K / Ctrl+K palette:**
  - when empty: shows `"Continue reading"` (recent docs) and saved `"Bookmarks"` for instant jump;
  - input and filter tabs: All · Docs · PDFs · Papers · Problems · Notes;
  - each result shows the title, `source / path`, and a snippet with the match highlighted;
  - keys: ↑↓ move, Enter opens, ⌘/Ctrl+Enter opens a new tab, Esc closes;
  - PDF hits open at their page.
- **`/search`:** the same results with filters and paging.

### Keyboard
`⌘K`/`Ctrl+K` or `/` search (find inside PDFs) · `[` `]` or `k` `j` prev/next doc · `m` mark done · `b` toggle bookmark · `n` notes · `t` toggle TOC · `?` shortcuts sheet · `g d` Desk · `g l` Library · `g r` Paths · `g x` Problems · `g p` Papers · `g n` Notes & bookmarks. None of these fire while typing in an input or textarea.

## 2. Visual system

Direction: clean editorial and typographic technical workspace (neutral greys, mono kickers, numbered rows, grotesk headings, serif paper titles and optional serif prose mode). Distinguished by typography, clarity, and real source content rather than chrome or decoration.

### Hard rules (anti-slop)
- **No promotion:** no marketing copy, slogans, hero sections, testimonials, pricing, PRO/NEW/HOT badges, social-proof toasts, "recently active", banners, upsells, emoji decoration or sparkles.
- **No decoration:** no gradients, glassmorphism, glows, blobs, stock, AI or 3D illustrations, or decorative charts.
- **No invented content:** no blurbs, invented metrics, difficulty ratings, or reading times not computed from the text.
- **No filler layouts:** no grids of icon-title-text cards. Index pages use rows, rules and tables with real data. Surfaces (cards, panels) appear only where grouping needs them: doc body, overlays, side panels.
- **One accent colour.** Semantic colours appear only for state (done, due, error).
- **Copy:** short, literal, sentence case. Labels describe actions ("Mark done", "Open PDF", "Reveal: API design"). Empty states say what is empty and what to do next.

### Typography
| Role | Face | Use |
|---|---|---|
| Sans (UI, headings, reading body) | Overused Grotesk (OFL, official repo), else Geist Variable (`@fontsource-variable/geist`), else system-ui | Everything by default |
| Mono | IBM Plex Mono (`@fontsource/ibm-plex-mono`) | Kickers, numbers, counts, meta, code, kbd |
| Serif | Source Serif 4 Variable (`@fontsource-variable/source-serif-4`) | Paper titles; optional "serif reading" setting for prose |
- **Pixel:** Departure Mono (`font`), or clean typographic wordmark.

Scale (px): 12 mono kicker (uppercase, tracking 0.08em) · 13 meta · 14 UI · 16 UI-large · 17 reading body · 20 h3 · 24 h2 · 32 h1 · 40 index page title. Reading line-height is 1.7, UI 1.45. Headings get tracking −0.02em and weight 600. Use tabular figures for all counts and numbers.

### Colour tokens (light / dark)
```
--bg            #f7f7f8 / #111213
--surface       #ffffff / #17181a
--surface-2     #f1f1f3 / #1e1f22   hover, chips, code bg
--border        #e4e4e7 / #2a2b2e
--border-strong #cfcfd5 / #3f4045
--fg            #18181b / #f2f4f7
--fg-2          #52525b / #a9b0ba
--fg-3          #85858e / #7a838f
--accent        #1062fe / #7fa9ff   links, focus, active nav, progress fill
--accent-weak   #e8efff / color-mix(in srgb, #1062fe 18%, #17181a)
--ok            #15803d / #4ade80
--warn          #b45309 / #fbbf24
--danger        #dc2626 / #f87171
```
Domain markers use 8 desaturated hues, shown only as 8 px dots next to a text label. They are never fills or backgrounds. Text contrast is at least 4.5:1, and colour is never the only signal (ticks also change shape).

### Shape, space, motion
- **Spacing:** 4 px base (4, 8, 12, 16, 24, 32, 48, 64).
- **Radius:** 6 px for controls, 10 px for panels, full only for dots and ticks.
- **Borders:** 1 px. Shadows appear only on overlays (palette, popovers, drawer): `0 12px 32px rgb(0 0 0 / .10)` in light mode; dark mode uses a border plus `--surface`.
- **Motion:** 150 ms ease-out for hover and press, 200 ms for panels and drawers, no page-load choreography. Respect `prefers-reduced-motion`.
- **Focus:** a 2 px `--accent` outline with 2 px offset, always visible on keyboard focus.
- **Icons:** Phosphor (regular weight), inline SVG, 16 px in dense rows and 18 px in toolbars. Every icon-only button has a label/tooltip.
- **Max widths:** content 1280 px on index pages, 72ch for prose.
- **Theme:** light, dark, or system (default). Switching never flashes, because the theme is set before paint.

### Components (one vocabulary)
AppShell (top bar: wordmark · Desk · Library · Paths · Problems · Papers · Notes · ⌘K field · theme) · Kicker · Breadcrumbs · NumberedRow · StatusTick (empty circle / half / check) · ProgressBar (2 px) · Count (`07/31` mono) · Tag (dot + label) · Button (primary: solid `--fg` on `--bg`; secondary: bordered; ghost) · IconButton · Kbd · Tabs · Drawer · Popover · CommandPalette · Callout (note/tip/warning/danger) · CodeBlock (Shiki dual theme, copy button, language label) · Table · Prose (rendered docs) · EmptyState · Toast (action feedback only: "Saved", "Marked done").

### Prose (rendered content)
- **Text:** 17/1.7 sans, measure 72ch. h1 32, h2 24 with 48 px top margin, h3 20. Headings carry hover anchors.
- **Code:** 14 px Plex Mono in `--surface-2` blocks with a 10 px radius.
- **Tables:** bordered rows; horizontally scrollable when wide.
- **Media and math:** images max-width 100%, centred, with captions from title or alt. KaTeX display math scrolls horizontally when wide.
- **Other elements:** footnotes; admonitions (GitHub `> [!NOTE]`, Docusaurus `:::tip`, HF `<Tip>`, Quarto callouts) all render as Callout.
- **Links:** external links show ↗; internal links resolve to reader routes.

## 3. Architecture

### Stack
- **Framework:** Astro (latest, 7.x) in SSR mode with `@astrojs/node` standalone, bound to host `127.0.0.1`, port 4321. TypeScript strict.
- **Islands:** Preact for the palette, PDF viewer, practice editor, notes, progress toggles and filters.
- **CSS:** no CSS framework. Custom properties plus scoped component CSS.
- **Storage:** `node:sqlite` (built into Node 24; FTS5 verified).
- **Content rendering:** unified (remark-parse, remark-gfm, remark-math, remark-frontmatter, remark-directive, remark-rehype, rehype-raw, rehype-sanitize, rehype-slug), Shiki through `@shikijs/rehype` (dual light/dark themes through CSS variables), KaTeX (rehype-katex).
- **Other formats:** pdfjs-dist (viewer in the browser, text extraction in Node), `@asciidoctor/core`, `yaml`.

### Data
- `sources/manifest.json` and `sources/lock/<id>.json` are the inputs. The app treats them as read-only; only `scripts/fetch-sources.mjs` writes them.
- `curation/paths.yaml` holds ordered steps only. It is hand-edited, and an edit takes effect on reload.
- `curation/problems.yaml` lists problems (source doc, prompt sections, reveal sections). It is generated by `npm run problems` and then hand-editable.
- `data/index.db` is derived: the document registry and the FTS5 search index. `npm run index` rebuilds it incrementally, skipping unchanged files by size and mtime.
- `data/user.db` holds personal state: progress, positions, notes, bookmarks, practice, activity. No script ever deletes or rebuilds it. Schema changes use additive migrations.

### Content model (`src/lib/types.ts`)
- `Source`: id, title, domain, kind (git|file|index|md-sitemap|link), format, license, urls, status (ok|partial|failed|manual|link), notes, provenance (retrieved_at, commit, final_url, sha256), sizeBytes.
- `DocRef`: sourceId, path (posix, relative to the source root; for a virtual doc, `file.md#slug`), title, format, order, parent, words, pages (PDF).
- `TocNode`: title, path?, children[], number? (mono chapter number).
- `RenderedDoc`: html, title, headings [{depth, text, id}], words, prev?, next?, meta (format, updated).
- `SearchHit`: sourceId, path, page?, title, heading?, snippet (with `<mark>`), score, kind.
- User data: `Progress` (docKey, status none|reading|done, position {scroll, heading?, page?}, updatedAt); `Note` (id, docKey, page?, body, timestamps); `Bookmark`; `Practice` (problemId, answer, revealed, grade history, nextReviewAt); `Activity` (date, seconds).

### Doc registry and TOC
- **Per-source adapters,** with a generic fallback. The fallback uses the README's link order to .md/.ipynb files, then natural path sort with README first. Specific adapters cover: mdBook `SUMMARY.md` (rust-book, including `{{#include}}` and `{{#rustdoc_include}}` resolution), d2l `index.md` toc blocks, HF course `chapters/en/_toctree.yml` (English only), Quarto `_quarto.yml`, Docusaurus sidebars when parseable, cp-algorithms `navigation.md`, AsciiDoc include order (pro-git), MkDocs `mkdocs.yml`, Fanout sitemap order grouped by section, index-crawled web books in `_index.html` link order (OSTEP by chapter number), and PDFs (one doc, outline from the PDF).
- **Virtual docs:** a single huge markdown book is split at H1 (or H2) into navigable docs. Examples: karan-system-design and the system-design-primer README.
- **Readable formats:** md, mdx, markdown, qmd, ipynb, asc/adoc, html (saved web pages and HTML-source books), rst (rendered as literal text with headings detected, unless a converter exists), common code and text files, pdf. Other files are listed but open raw.

### Rendering rules
- **Links:** relative links to readable files in the same source become `/read/...`; other files become `/raw/...`; anchors are preserved; external links get `rel="noopener"` and ↗.
- **Images:** relative images become `/raw/...`. Images missing from saved web pages fall back to the original absolute URL.
- **Sanitization:** all content HTML is sanitized (no scripts, inline handlers, iframes or forms). Content comes from third parties, and the app origin has write APIs.
- **Unknown MDX/JSX components:** these are unwrapped to their children. Known ones (`Tip`, `Youtube` → link, `FrameworkSwitchCourse` → dropped) get explicit mappings.
- **Notebooks:** markdown cells use the markdown pipeline and code cells use Shiki. Outputs: stream/text (pre), image/png|jpeg (img), text/html (sanitized), errors (pre, ANSI stripped).
- **Saved web pages:** main content is extracted with per-site selectors, and the site chrome is dropped.
- **Caching:** an in-memory LRU plus a disk cache `data/cache/` keyed by path, size, mtime and renderer version.

### Search
- FTS5 table `chunks(source_id, path, page, title, heading, body)`, tokenizer `unicode61 remove_diacritics 2`.
- Docs are chunked by heading section. PDFs are chunked by page.
- Ranking: bm25 with a title/heading boost. Snippets come from `snippet()`.
- The palette uses `/api/search?q=&kind=&limit=`.

### Security and privacy
The server binds to 127.0.0.1 only. `/raw` resolves real paths and refuses anything outside `sources/`. No external requests at runtime except images that are missing locally (the original URL) and links the user clicks. No telemetry.

## 4. Done means
- **Screenshots, inspected and fixed:** light and dark, at 1440×900 and 390×844, of:
  - `/`, `/library`;
  - a repo source overview and a PDF source overview;
  - the reader on a markdown doc with code, math, a table and an image;
  - the reader on a notebook, a web-book chapter and a Fanout page;
  - the PDF reader;
  - `/papers`, a path detail;
  - a practice view mid-reveal;
  - the ⌘K palette with results.
- **Smoke test:** every non-link source overview returns 200, and its first docs render non-empty, with failures listed by format.
- **No banned copy:** a grep over `src/` finds no pricing, upgrade, subscribe, trial, "Pro" or badge strings, nor third-party platform/publisher names or provenance metadata clutter in UI pages.
- **Clean checks:** no console errors on the main routes, and `astro check` passes.
