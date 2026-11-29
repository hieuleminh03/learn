// Bespoke One Piece "World Economy News Paper" (News Coo / Morgans) manga woodcut & ink SVG art for The Daily Bugle (/bugle).
// Pure zero-dependency TypeScript shared by Astro SSR, Cloudflare Worker SSR, and Preact islands.
// Visual discipline: bold black manga ink linework, Bayer/woodcut cross-hatching on warm newsprint tokens,
// ZERO gradients, ZERO blur/glow filters.

export type BugleCategoryId =
  | 'lead'
  | 'systems'
  | 'ai'
  | 'languages'
  | 'opensource'
  | 'community';

export type BugleDividerVariant =
  | 'double-diamond'
  | 'oxford'
  | 'column-fleuron'
  | 'end-mark';

export type BugleStampTone = 'ink' | 'accent' | 'warn' | 'ok';

export interface BugleCategoryMeta {
  id: BugleCategoryId;
  kickerEn: string;
  kickerVi: string;
  deckEn: string;
  deckVi: string;
  dotVar: string;
}

export const BUGLE_CATEGORIES: readonly BugleCategoryMeta[] = [
  {
    id: 'lead',
    kickerEn: 'Front Page',
    kickerVi: 'Trang nhất',
    deckEn: '',
    deckVi: '',
    dotVar: 'var(--accent)',
  },
  {
    id: 'systems',
    kickerEn: 'Systems & Infrastructure',
    kickerVi: 'Hệ thống & Hạ tầng',
    deckEn: '',
    deckVi: '',
    dotVar: 'var(--d2)',
  },
  {
    id: 'ai',
    kickerEn: 'AI & Research',
    kickerVi: 'AI & Nghiên cứu',
    deckEn: '',
    deckVi: '',
    dotVar: 'var(--d1)',
  },
  {
    id: 'languages',
    kickerEn: 'Languages & Security',
    kickerVi: 'Ngôn ngữ & Bảo mật',
    deckEn: '',
    deckVi: '',
    dotVar: 'var(--d3)',
  },
  {
    id: 'opensource',
    kickerEn: 'Open-Source Dispatch',
    kickerVi: 'Tin Mã nguồn mở',
    deckEn: '',
    deckVi: '',
    dotVar: 'var(--d4)',
  },
  {
    id: 'community',
    kickerEn: 'Engineering Chronicles',
    kickerVi: 'Diễn đàn Kỹ thuật',
    deckEn: '',
    deckVi: '',
    dotVar: 'var(--d5)',
  },
] as const;

const CATEGORY_ALIASES: Record<string, BugleCategoryId> = {
  lead: 'lead',
  'lead-dispatch': 'lead',
  'front-page': 'lead',
  front_page: 'lead',
  frontpage: 'lead',
  headline: 'lead',
  systems: 'systems',
  'systems-infra': 'systems',
  systems_infra: 'systems',
  infra: 'systems',
  ai: 'ai',
  'ai-research': 'ai',
  ai_research: 'ai',
  'ai-papers': 'ai',
  ai_papers: 'ai',
  papers: 'ai',
  research: 'ai',
  languages: 'languages',
  'languages-security': 'languages',
  languages_security: 'languages',
  security: 'languages',
  pl: 'languages',
  opensource: 'opensource',
  'open-source': 'opensource',
  open_source: 'opensource',
  'open-source-radar': 'opensource',
  radar: 'opensource',
  github: 'opensource',
  community: 'community',
  'community-debate': 'community',
  'community-debates': 'community',
  community_debates: 'community',
  debate: 'community',
  debates: 'community',
};

export function resolveBugleCategory(raw: string | undefined | null): BugleCategoryId {
  if (!raw) return 'lead';
  const key = raw.trim().toLowerCase();
  return CATEGORY_ALIASES[key] ?? 'lead';
}

export function getBugleCategoryMeta(raw: string | BugleCategoryId): BugleCategoryMeta {
  const id = resolveBugleCategory(raw);
  return BUGLE_CATEGORIES.find((c) => c.id === id) ?? BUGLE_CATEGORIES[0]!;
}

function escXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Hand-engraved monochrome manga pen-and-ink News Coo Seagull (`112×92` viewBox).
 * Sailor/newsboy cap, sharp alert beak, puffed feathered chest, and cross-body dispatch mailbag
 * stuffed with rolled broadsheets.
 */
export function bugleNewsCooSvg(opts?: { className?: string; uid?: string }): string {
  const cls = opts?.className ? ` ${escXml(opts.className)}` : '';
  const pid = `op-hatch-${escXml(opts?.uid ?? 'coo')}`;
  return `<svg class="op-newscoo${cls}" viewBox="0 0 112 92" fill="none" aria-hidden="true" focusable="false">` +
    `<defs>` +
      `<pattern id="${pid}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">` +
        `<line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" stroke-width="1" opacity="0.26"/>` +
      `</pattern>` +
    `</defs>` +
    /* Manga cloud & wind speedlines behind bird */
    `<path d="M6 26H24M10 32H21M86 24H106M90 30H103" stroke="currentColor" stroke-width="1.2" stroke-linecap="square" opacity="0.55"/>` +
    /* Outer engraved circular medallion frame */
    `<circle cx="56" cy="48" r="39" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="2.2"/>` +
    `<circle cx="56" cy="48" r="35" fill="url(#${pid})" stroke="currentColor" stroke-width="1"/>` +
    /* Rolled newspapers sticking out behind shoulder */
    `<g transform="rotate(-24 38 56)">` +
      `<rect x="24" y="42" width="14" height="26" rx="2" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.6"/>` +
      `<line x1="27" y1="47" x2="35" y2="47" stroke="currentColor" stroke-width="1.2"/>` +
      `<line x1="27" y1="51" x2="35" y2="51" stroke="currentColor" stroke-width="1.2"/>` +
      `<line x1="27" y1="55" x2="33" y2="55" stroke="currentColor" stroke-width="1.2"/>` +
      `<ellipse cx="31" cy="42" rx="7" ry="2.2" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="1.4"/>` +
    `</g>` +
    /* Spread left wing silhouette */
    `<path d="M35 55C23 50 18 40 22 33C26 39 33 41 40 44" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.8" stroke-linejoin="miter"/>` +
    `<path d="M23 41L34 46M25 47L35 50" stroke="currentColor" stroke-width="1.1"/>` +
    /* Seagull torso & puffed proud chest */
    `<path d="M38 78C36 62 39 46 47 38C54 31 66 32 71 42C76 52 75 68 70 80Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>` +
    /* Manga chest shading strokes */
    `<path d="M43 57C47 59 51 59 55 57M42 63C47 65 53 65 58 63" stroke="currentColor" stroke-width="1" opacity="0.45"/>` +
    /* Cross-body leather courier strap & mailbag */
    `<path d="M45 45L71 67L66 72L41 50Z" fill="currentColor"/>` +
    `<rect x="54" y="61" width="22" height="17" rx="2" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="1.8"/>` +
    `<path d="M54 66H76L73 71H57Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.4"/>` +
    `<rect x="63" y="69" width="4" height="4" fill="currentColor"/>` +
    /* Head & fierce manga eye */
    `<circle cx="57" cy="34" r="12.5" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
    /* Prominent seagull beak pointing right */
    `<path d="M68 31L89 35.5L86 39.5L68 39Z" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="1.8" stroke-linejoin="miter"/>` +
    `<line x1="69" y1="35.5" x2="84" y2="36.8" stroke="currentColor" stroke-width="1.2"/>` +
    `<path d="M84 35.5L88.5 36.2L86 39" stroke="currentColor" stroke-width="1.4"/>` +
    /* Expressive eye + determined brow */
    `<circle cx="61.5" cy="32" r="2.2" fill="currentColor"/>` +
    `<circle cx="62.2" cy="31.3" r="0.7" fill="var(--bugle-paper)"/>` +
    `<path d="M56 28.5L65 29.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"/>` +
    /* Iconic News Coo sailor / newsboy courier cap */
    `<path d="M44 26C46 16 58 13 68 18L71 25L44 26Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2" stroke-linejoin="miter"/>` +
    `<path d="M43 25.5L75 24.5L77 28L44 28.5Z" fill="currentColor"/>` +
    `<path d="M51 20.5H64" stroke="currentColor" stroke-width="1.6"/>` +
    `<circle cx="57.5" cy="14" r="2.3" fill="currentColor"/>` +
    /* Cap ribbon tails fluttering left */
    `<path d="M44 26L34 22L36 26L31 28L43 29" fill="currentColor"/>` +
  `</svg>`;
}

/** Grand Line compass rose & wave crest flanking the World Economy nameplate (`96×84` viewBox). */
export function bugleWorldBannerSvg(cls = ''): string {
  const extra = cls ? ` ${escXml(cls)}` : '';
  return `<svg class="op-compass${extra}" viewBox="0 0 96 84" fill="none" aria-hidden="true" focusable="false">` +
    `<circle cx="48" cy="42" r="32" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="2"/>` +
    `<circle cx="48" cy="42" r="27" stroke="currentColor" stroke-width="1" stroke-dasharray="2 2"/>` +
    /* Latitude / longitude globe arcs */
    `<ellipse cx="48" cy="42" rx="13" ry="27" stroke="currentColor" stroke-width="1" opacity="0.55"/>` +
    `<line x1="21" y1="42" x2="75" y2="42" stroke="currentColor" stroke-width="1.1"/>` +
    `<line x1="48" y1="15" x2="48" y2="69" stroke="currentColor" stroke-width="1.1"/>` +
    `<path d="M24 31C33 35 63 35 72 31M24 53C33 49 63 49 72 53" stroke="currentColor" stroke-width="0.95" opacity="0.55"/>` +
    /* 8-point nautical compass star */
    `<polygon points="48,6 53,36 82,42 53,48 48,78 43,48 14,42 43,36" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.7" stroke-linejoin="miter"/>` +
    `<polygon points="48,6 53,36 48,42" fill="currentColor"/>` +
    `<polygon points="82,42 53,48 48,42" fill="currentColor"/>` +
    `<polygon points="48,78 43,48 48,42" fill="currentColor"/>` +
    `<polygon points="14,42 43,36 48,42" fill="currentColor"/>` +
    `<circle cx="48" cy="42" r="3.5" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.5"/>` +
  `</svg>`;
}

/**
 * Bespoke monochrome manga woodcut editorial illustration (`320×180`, 16:9) used whenever a story
 * has no external photo or its remote image fails to load, ensuring every article has vivid newspaper art.
 */
export function bugleWoodcutFallbackSvg(category: BugleCategoryId | string, seed = 0): string {
  const cat = resolveBugleCategory(category);
  const pid = `op-wc-${cat}-${Math.abs(seed) % 997}`;
  const header =
    `<svg class="op-woodcut" viewBox="0 0 320 180" fill="none" aria-hidden="true" focusable="false">` +
    `<defs>` +
      `<pattern id="${pid}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-30)">` +
        `<line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" stroke-width="1" opacity="0.2"/>` +
      `</pattern>` +
    `</defs>` +
    `<rect x="0" y="0" width="320" height="180" fill="var(--bugle-paper-2)"/>` +
    `<rect x="6" y="6" width="308" height="168" fill="url(#${pid})" stroke="currentColor" stroke-width="1.4"/>`;

  let scene = '';
  switch (cat) {
    case 'systems':
      // Sea-fortress server citadel rising above stylized manga waves with telegraph masts
      scene =
        `<path d="M6 138Q46 122 86 138T166 138T246 138T314 138V174H6Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.8"/>` +
        `<path d="M24 152Q64 142 104 152T184 152T264 152T310 152" stroke="currentColor" stroke-width="1.2"/>` +
        `<rect x="116" y="42" width="88" height="92" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2.2"/>` +
        `<rect x="70" y="72" width="46" height="62" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.8"/>` +
        `<rect x="204" y="66" width="46" height="68" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.8"/>` +
        `<line x1="160" y1="16" x2="160" y2="42" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="160" cy="22" r="5" fill="currentColor"/>` +
        `<path d="M138 24C144 17 176 17 182 24M126 30C138 18 182 18 194 30" stroke="currentColor" stroke-width="1.3"/>` +
        `<rect x="130" y="56" width="60" height="10" fill="currentColor"/>` +
        `<rect x="130" y="74" width="60" height="10" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="1.5"/>` +
        `<rect x="130" y="92" width="60" height="10" fill="currentColor"/>` +
        `<rect x="130" y="110" width="60" height="10" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="1.5"/>` +
        `<line x1="80" y1="86" x2="106" y2="86" stroke="currentColor" stroke-width="2"/>` +
        `<line x1="80" y1="98" x2="106" y2="98" stroke="currentColor" stroke-width="2"/>` +
        `<line x1="214" y1="82" x2="240" y2="82" stroke="currentColor" stroke-width="2"/>` +
        `<line x1="214" y1="94" x2="240" y2="94" stroke="currentColor" stroke-width="2"/>`;
      break;
    case 'ai':
      // Celestial astrolabe & neural tensor constellation etched on blueprint sky
      scene =
        `<circle cx="160" cy="90" r="64" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="160" cy="90" r="46" stroke="currentColor" stroke-width="1.3" stroke-dasharray="4 3"/>` +
        `<circle cx="160" cy="90" r="26" stroke="currentColor" stroke-width="1.8"/>` +
        `<polygon points="160,26 215,90 160,154 105,90" stroke="currentColor" stroke-width="1.6"/>` +
        `<line x1="36" y1="90" x2="284" y2="90" stroke="currentColor" stroke-width="1.2"/>` +
        `<line x1="160" y1="14" x2="160" y2="166" stroke="currentColor" stroke-width="1.2"/>` +
        `<circle cx="160" cy="90" r="9" fill="currentColor"/>` +
        `<circle cx="160" cy="26" r="5" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="215" cy="90" r="5" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="160" cy="154" r="5" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="105" cy="90" r="5" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="62" cy="48" r="4" fill="currentColor"/><circle cx="258" cy="52" r="4" fill="currentColor"/>` +
        `<circle cx="68" cy="134" r="3" fill="currentColor"/><circle cx="254" cy="132" r="3" fill="currentColor"/>` +
        `<line x1="62" y1="48" x2="105" y2="90" stroke="currentColor" stroke-width="1.1"/>` +
        `<line x1="258" y1="52" x2="215" y2="90" stroke="currentColor" stroke-width="1.1"/>`;
      break;
    case 'languages':
      // Engraved iron shield with bold lambda rune & forged compiler gearwork
      scene =
        `<circle cx="92" cy="90" r="38" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.8" stroke-dasharray="8 4"/>` +
        `<circle cx="228" cy="90" r="38" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.8" stroke-dasharray="8 4"/>` +
        `<path d="M116 26H204V96C204 132 182 152 160 162C138 152 116 132 116 96V26Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2.4"/>` +
        `<path d="M126 36H194V94C194 124 176 141 160 150C144 141 126 124 126 94V36Z" stroke="currentColor" stroke-width="1.2"/>` +
        `<path d="M142 62H154L180 124M161 92L138 124" stroke="currentColor" stroke-width="5" stroke-linecap="square"/>` +
        `<rect x="174" y="54" width="10" height="10" fill="currentColor"/>`;
      break;
    case 'opensource':
      // Grand Line clipper ship sailing with unfurled square-rigged sails over git branch ocean
      scene =
        `<path d="M6 140Q46 126 86 140T166 140T246 140T314 140V174H6Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="1.8"/>` +
        `<path d="M88 122H232L216 144H104Z" fill="currentColor"/>` +
        `<line x1="160" y1="24" x2="160" y2="122" stroke="currentColor" stroke-width="3"/>` +
        `<path d="M110 42H210C200 72 200 92 210 112H110C120 92 120 72 110 42Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
        `<path d="M126 26H194C188 34 188 38 194 42H126C132 38 132 34 126 26Z" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="1.6"/>` +
        `<circle cx="160" cy="76" r="14" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="160" cy="76" r="4" fill="currentColor"/>` +
        `<line x1="146" y1="76" x2="174" y2="76" stroke="currentColor" stroke-width="1.8"/>` +
        `<path d="M160 24L184 18L160 14Z" fill="currentColor"/>`;
      break;
    case 'community':
    case 'lead':
    default:
      // Bustling printing press cylinder with broadsheet pages & flying News Coo silhouettes
      scene =
        `<rect x="44" y="102" width="232" height="44" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2.2"/>` +
        `<circle cx="96" cy="124" r="16" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="96" cy="124" r="5" fill="currentColor"/>` +
        `<circle cx="224" cy="124" r="16" fill="var(--bugle-paper-2)" stroke="currentColor" stroke-width="2"/>` +
        `<circle cx="224" cy="124" r="5" fill="currentColor"/>` +
        `<path d="M116 102L134 38H226L208 102Z" fill="var(--bugle-paper)" stroke="currentColor" stroke-width="2"/>` +
        `<rect x="144" y="48" width="66" height="8" fill="currentColor"/>` +
        `<line x1="140" y1="64" x2="206" y2="64" stroke="currentColor" stroke-width="1.5"/>` +
        `<line x1="138" y1="74" x2="202" y2="74" stroke="currentColor" stroke-width="1.5"/>` +
        `<line x1="135" y1="84" x2="196" y2="84" stroke="currentColor" stroke-width="1.5"/>` +
        /* Distant flying News Coo gull silhouettes */
        `<path d="M46 44C54 34 62 34 68 42C74 34 82 34 90 44" stroke="currentColor" stroke-width="2" stroke-linecap="square"/>` +
        `<path d="M244 48C250 40 256 40 260 46C264 40 270 40 276 48" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"/>` +
        `<path d="M74 68C79 62 84 62 88 67C92 62 97 62 102 68" stroke="currentColor" stroke-width="1.5" stroke-linecap="square"/>`;
      break;
  }

  return `${header}${scene}</svg>`;
}

// ---------- Legacy exports preserved for compatibility ----------

export function bugleMastheadCrestSvg(opts?: { className?: string; uid?: string }): string {
  return bugleNewsCooSvg(opts);
}

export function bugleMiniSealSvg(size = 20, cls = ''): string {
  const extra = cls ? ` ${escXml(cls)}` : '';
  return `<svg class="bugle-mini-seal${extra}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">` +
    `<circle cx="12" cy="12" r="9.5" fill="var(--surface)" stroke="currentColor" stroke-width="1.6"/>` +
    `<polygon points="12,4 14,10 20,12 14,14 12,20 10,14 4,12 10,10" fill="currentColor"/>` +
  `</svg>`;
}

export function bugleDividerSvg(variant: BugleDividerVariant = 'double-diamond', cls = ''): string {
  const extra = cls ? ` ${escXml(cls)}` : '';
  switch (variant) {
    case 'oxford':
      return `<svg class="bugle-divider bugle-divider--oxford${extra}" viewBox="0 0 320 10" preserveAspectRatio="none" fill="none" aria-hidden="true" focusable="false">` +
        `<line x1="0" y1="2.5" x2="320" y2="2.5" stroke="currentColor" stroke-width="2.6" vector-effect="non-scaling-stroke"/>` +
        `<line x1="0" y1="7.5" x2="320" y2="7.5" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke"/>` +
      `</svg>`;
    case 'column-fleuron':
      return `<svg class="bugle-divider bugle-divider--fleuron${extra}" viewBox="0 0 160 10" fill="none" aria-hidden="true" focusable="false">` +
        `<line x1="0" y1="5" x2="68" y2="5" stroke="currentColor" stroke-width="1.1" vector-effect="non-scaling-stroke"/>` +
        `<polygon points="80,1.5 83.5,5 80,8.5 76.5,5" fill="currentColor"/>` +
        `<line x1="92" y1="5" x2="160" y2="5" stroke="currentColor" stroke-width="1.1" vector-effect="non-scaling-stroke"/>` +
      `</svg>`;
    case 'end-mark':
      return `<svg class="bugle-divider bugle-divider--end${extra}" viewBox="0 0 96 14" fill="none" aria-hidden="true" focusable="false">` +
        `<line x1="8" y1="7" x2="33" y2="7" stroke="currentColor" stroke-width="1.2"/>` +
        `<rect x="37" y="4" width="6" height="6" fill="currentColor"/>` +
        `<polygon points="48,2 53,7 48,12 43,7" fill="var(--bugle-paper, var(--surface))" stroke="currentColor" stroke-width="1.5"/>` +
        `<rect x="53" y="4" width="6" height="6" fill="currentColor"/>` +
        `<line x1="63" y1="7" x2="88" y2="7" stroke="currentColor" stroke-width="1.2"/>` +
      `</svg>`;
    case 'double-diamond':
    default:
      return `<svg class="bugle-divider bugle-divider--diamond${extra}" viewBox="0 0 240 12" fill="none" aria-hidden="true" focusable="false">` +
        `<line x1="0" y1="4.5" x2="104" y2="4.5" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/>` +
        `<line x1="0" y1="8" x2="104" y2="8" stroke="currentColor" stroke-width="0.9" vector-effect="non-scaling-stroke"/>` +
        `<polygon points="120,1.5 125,6 120,10.5 115,6" fill="currentColor"/>` +
        `<line x1="136" y1="4.5" x2="240" y2="4.5" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/>` +
        `<line x1="136" y1="8" x2="240" y2="8" stroke="currentColor" stroke-width="0.9" vector-effect="non-scaling-stroke"/>` +
      `</svg>`;
  }
}

export function bugleEditionStampSvg(opts: {
  topLabel: string;
  mainLabel: string;
  tone?: BugleStampTone;
  className?: string;
}): string {
  const top = escXml(opts.topLabel.toUpperCase());
  const main = escXml(opts.mainLabel.toUpperCase());
  const cls = opts.className ? ` ${escXml(opts.className)}` : '';
  return `<svg class="bugle-stamp${cls}" viewBox="0 0 148 38" fill="none" role="img" aria-label="${top}: ${main}">` +
    `<rect x="1" y="1" width="146" height="36" fill="var(--surface)" stroke="currentColor" stroke-width="1.5"/>` +
    `<text x="74" y="15" text-anchor="middle" fill="var(--fg-2)" font-family="var(--font-mono)" font-size="7.5">${top}</text>` +
    `<text x="74" y="27" text-anchor="middle" fill="currentColor" font-family="var(--font-mono)" font-size="10.5" font-weight="600">${main}</text>` +
  `</svg>`;
}

export function bugleCategoryIconSvg(category: BugleCategoryId | string, size: 16 | 18 | 20 | 24 = 18, cls = ''): string {
  void category;
  return bugleMiniSealSvg(size, cls);
}
