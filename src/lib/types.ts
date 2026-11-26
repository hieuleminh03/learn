// Content model (DESIGN.md §3).

export type SourceKind = 'git' | 'file' | 'index' | 'md-sitemap' | 'link';
export type SourceFormat = 'REPO' | 'PDF' | 'PAPER' | 'WEB' | 'PAGES' | 'LINK';
/** `pending`: no lock file yet (the fetch script has not finished this source). */
export type SourceStatus = 'ok' | 'partial' | 'failed' | 'manual' | 'link' | 'pending';

export interface Provenance {
  retrieved_at: string | null;
  commit: string | null;
  commit_date: string | null;
  final_url: string | null;
  sha256: string | null;
}

export interface Source {
  id: string;
  title: string;
  /** Text inside the manifest title's trailing parentheses, when present. */
  author: string | null;
  domain: string;
  kind: SourceKind;
  format: SourceFormat;
  /** Manifest license, else the first line of the repo's detected license file. */
  license: string | null;
  licenseSource: 'manifest' | 'detected' | null;
  /** Short SPDX-like label (`CC-BY-SA-4.0`, `MIT`, `All rights reserved`); `—` when unknown. */
  licenseLabel: string;
  /** Full license text available: the manifest value, else the start of the repo's license file. */
  licenseText: string | null;
  urls: string[];
  status: SourceStatus;
  notes: string | null;
  provenance: Provenance;
  sizeBytes: number;
  year: number | null;
  /** Manual sources: where the file must be saved, relative to `sources/`. */
  target: string | null;
  error: string | null;
}

export type DocFormat = 'md' | 'mdx' | 'qmd' | 'ipynb' | 'asciidoc' | 'html' | 'rst' | 'pdf' | 'code' | 'text';

export interface DocRef {
  sourceId: string;
  /** Posix path relative to the source root; a virtual doc is `file.md#slug`. */
  path: string;
  title: string;
  format: DocFormat;
  order: number;
  parent: string | null;
  words: number;
  pages: number | null;
}

export interface TocNode {
  title: string;
  path?: string;
  children: TocNode[];
  number?: string;
  /** Stable id: the doc path, or `g:<index path>` for a group. Used by `GET /api/toc?node=`. */
  key?: string;
  /** Docs in this subtree, the node itself included. */
  count?: number;
  /** Children omitted from this slice (expand with `/api/toc`). */
  collapsed?: boolean;
}

export interface Heading {
  depth: number;
  text: string;
  id: string;
}

export interface DocLink {
  path: string;
  title: string;
}

export interface RenderedDoc {
  html: string;
  title: string;
  headings: Heading[];
  words: number;
  prev?: DocLink;
  next?: DocLink;
  meta: {
    format: DocFormat;
    /** Commit date for git sources, else retrieval date (ISO). */
    updated: string | null;
    /** `unsupported`: no renderer for this format yet; `pdf`: shown in the PDF viewer; `error`: the file could not be parsed. */
    render: 'ok' | 'unsupported' | 'pdf' | 'error';
  };
}

export interface SearchHit {
  /** `doc` | `pdf` | `paper` | `problem` | `note`. */
  kind: string;
  sourceId: string;
  sourceTitle: string;
  /** Doc path; the problem id for problems. */
  path: string;
  page?: number;
  title: string;
  heading?: string;
  /** Escaped HTML with <mark> around matches. */
  snippet: string;
  /** Deep link: `#heading` for docs, `?page=N` for PDFs. */
  href: string;
  /** Higher is better. */
  score: number;
}

// User data

export type ProgressStatus = 'none' | 'reading' | 'done';

export interface Position {
  scroll: number;
  heading?: string;
  page?: number;
}

export interface Progress {
  docKey: string;
  status: ProgressStatus;
  position: Position;
  updatedAt: string;
}

export interface Note {
  id: number;
  docKey: string;
  page: number | null;
  body: string;
  createdAt: string;
  updatedAt: string;
  /** The client revision of the last body saved with one (see POST/PUT /api/notes). */
  rev: number | null;
}

export interface Bookmark {
  id: number;
  docKey: string;
  page: number | null;
  heading: string | null;
  label: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface Grade {
  grade: 'again' | 'hard' | 'good' | 'easy';
  at: string;
  /** Days until the next review, as scheduled by this grade. */
  interval?: number;
  ease?: number;
}

export interface Practice {
  problemId: string;
  answer: string;
  revealed: number;
  grades: Grade[];
  nextReviewAt: string | null;
  updatedAt: string;
  rev?: number | null;
}

export interface Activity {
  date: string;
  seconds: number;
  updatedAt?: string;
}

export interface GoalSetting {
  key: string;
  value: string;
  updatedAt: string;
}

export interface GoalsSummary {
  dailyGoalMinutes: number;
  todaySeconds: number;
  todayMinutes: number;
  goalMetToday: boolean;
  streakDays: number;
  longestStreak: number;
  settings: Record<string, string>;
  updatedAt: string | null;
}

export interface QueueItem {
  docKey: string;
  position: number;
  addedAt: string;
  updatedAt: string;
}

export type HighlightColor = 'accent' | 'yellow' | 'green' | 'rose';

export interface Highlight {
  id: string;
  docKey: string;
  page: number | null;
  quote: string;
  prefix: string | null;
  suffix: string | null;
  note: string;
  color: HighlightColor;
  createdAt: string;
  updatedAt: string;
}

export type CardGrade = 1 | 2 | 3 | 4;

export interface Card {
  id: string;
  docKey: string | null;
  front: string;
  back: string;
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  dueAt: string;
  lastReviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SyncDevice {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
}

export type SyncEntity =
  | 'progress'
  | 'notes'
  | 'bookmarks'
  | 'practice'
  | 'activity'
  | 'highlights'
  | 'cards'
  | 'queue'
  | 'goals';

export interface SyncTombstone {
  entity: SyncEntity;
  entityId: string;
  deletedAt: string;
}

export interface SyncStatus {
  localUrl: string;
  lanUrls: string[];
  tailscaleIpUrl: string | null;
  tailscaleHttpsUrl: string | null;
  tailscaleServeActive: boolean;
  remoteEnabled: boolean;
  isLoopback: boolean;
  pairedDevices: SyncDevice[];
  serverTime: string;
}

export interface SyncPullResponse {
  serverTime: string;
  since: string | null;
  progress: Progress[];
  notes: Note[];
  bookmarks: Bookmark[];
  practice: Practice[];
  activity: Activity[];
  highlights: Highlight[];
  cards: Card[];
  queue: QueueItem[];
  goals: GoalSetting[];
  tombstones: SyncTombstone[];
}

export interface SyncPushPayload {
  progress?: Progress[];
  notes?: Note[];
  bookmarks?: Bookmark[];
  practice?: Practice[];
  activity?: Activity[];
  highlights?: Highlight[];
  cards?: Card[];
  queue?: QueueItem[];
  goals?: GoalSetting[];
  tombstones?: SyncTombstone[];
}

export interface OfflinePack {
  id: string;
  kind: 'doc' | 'source';
  title: string;
  sourceId: string;
  docKey?: string;
  urls: string[];
  docCount: number;
  assetCount: number;
}
