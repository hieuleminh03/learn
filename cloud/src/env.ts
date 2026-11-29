import type { DocRef, RenderedDoc, Source, SyncDevice, TocNode } from '../../src/lib/types';

export type ProblemCategory = 'system-design' | 'object-oriented-design' | 'low-level-design';

export interface PathStep {
  source: string;
  doc?: string;
  prefix?: string;
  title?: string;
}

export interface LearningPath {
  id: string;
  title: string;
  steps: PathStep[];
}

export interface CatalogSource extends Source {
  docCount: number;
  pdfPages: number | null;
  firstDocPath: string | null;
}

export interface PreRenderedProblem {
  id: string;
  title: string;
  category: ProblemCategory;
  sourceId: string;
  sourceTitle: string;
  docPath: string;
  promptHtml: string;
  sections: { heading: string; html: string }[];
}

export interface CatalogData {
  generatedAt: string;
  sources: CatalogSource[];
  paths: LearningPath[];
  problems: PreRenderedProblem[];
}

export interface SourceTocData {
  sourceId: string;
  toc: TocNode[];
  docs: DocRef[];
  /** Maps docPath -> R2 key ("packs/<id>/<n>.json") or pack index string ("0"). */
  docToPack: Record<string, string>;
}

export type DocPackData = Record<string, RenderedDoc>;

export interface SearchMeta {
  totalChunks: number;
  avgLen: number;
  blockSize: number;
  numBlocks: number;
  k1?: number;
  b?: number;
}

export interface SearchPostingList {
  df: number;
  /** [chunkId, titleTf, headingTf, bodyTf] */
  p: [number, number, number, number][];
}

export type SearchShard = Record<string, SearchPostingList>;

/** [sourceId, path, page, title, heading, kind, anchor, body] */
export type ChunkTuple = [string, string, number | null, string, string, string, string | null, string];

export interface Env {
  CONTENT: R2Bucket;
  USER_DB: D1Database;
  ASSETS: Fetcher;
  AI?: {
    run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
  };
  GEMINI_RELAY?: DurableObjectNamespace;
  CLOUD_MODE?: string;
  /** Set via `wrangler secret put LEARN_ADMIN_PASSCODE` for owner bootstrap login. */
  LEARN_ADMIN_PASSCODE?: string;
  /** Optional Google AI Studio API key (`gemini-4-hydrogen` Free Tier). Can also be set via UI in D1 `settings`. */
  GEMINI_API_KEY?: string;
  /** Optional Cloudflare Access Zero Trust team domain (e.g. `myteam.cloudflareaccess.com`). */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** Optional Cloudflare Access Application Audience (AUD) tag. */
  CF_ACCESS_AUD?: string;
}

export interface CloudSyncDevice extends SyncDevice {
  role: 'owner' | 'device';
}

export interface AuthContext {
  authenticated: boolean;
  isOwner: boolean;
  isGuest?: boolean;
  via: 'cf-access' | 'cookie' | 'bearer' | 'guest' | 'none';
  device: CloudSyncDevice | null;
  email: string | null;
}
