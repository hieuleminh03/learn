import type { APIRoute } from 'astro';
import { exportSnapshot } from '../../../lib/sync';
import { today } from '../../../lib/userdb';

/** Downloads a complete portable JSON snapshot of personal learning state (excludes auth tokens). */
export const GET: APIRoute = () => {
  const snap = exportSnapshot();
  return new Response(JSON.stringify(snap, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="learn-backup-${today()}.json"`,
    },
  });
};
