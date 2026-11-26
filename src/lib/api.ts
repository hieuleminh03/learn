/** Small helpers shared by the `/api/*` endpoints. */

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export const fail = (status: number, error: string) => json({ error }, status);

/**
 * Parses a JSON object body. Requiring `application/json` keeps cross-site form posts out: those use
 * other content types, and Astro's origin check rejects them.
 */
export async function readJson(request: Request): Promise<Record<string, unknown> | Response> {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return fail(415, 'expected application/json');
  try {
    const body: unknown = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : fail(400, 'expected a JSON object');
  } catch {
    return fail(400, 'invalid JSON');
  }
}

/** `${sourceId}:${path}`. */
export const isDocKey = (v: unknown): v is string => typeof v === 'string' && v.length < 4096 && /^[\w.-]+:.+/.test(v);

export const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

export function intParam(v: string | null, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return v !== null && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
