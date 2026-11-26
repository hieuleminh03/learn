import type { APIRoute } from 'astro';
import { json } from '../../../lib/api';
import { pullSyncData } from '../../../lib/sync';

/** `?since=ISO` returns all user learning changes & tombstones strictly after `since` (or full state). */
export const GET: APIRoute = ({ url }) => json(pullSyncData(url.searchParams.get('since')));
