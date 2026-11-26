import type { APIRoute } from 'astro';
import { json } from '../../../lib/api';

const APP_VERSION = '0.1.0';

/** Lightweight health probe used by Desktop, Android EndpointManager, and PWA sync client. */
export const GET: APIRoute = () =>
  json({
    ok: true,
    app: 'learn',
    version: APP_VERSION,
    serverTime: new Date().toISOString(),
  });
