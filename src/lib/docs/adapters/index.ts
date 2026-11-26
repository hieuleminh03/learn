import type { Source } from '../../types';
import { bookAdapters } from './books';
import type { Adapter } from './util';
import { webAdapters } from './web';

export type { Adapter, AnchorTarget, HtmlSite, PreprocessInfo, TocSpec } from './util';

const ALL: Record<string, Adapter> = { ...bookAdapters, ...webAdapters };

/** Source-specific TOC order and markup fixes; `{}` means the generic adapter. */
export function adapterFor(src: Source): Adapter {
  return ALL[src.id] ?? {};
}
