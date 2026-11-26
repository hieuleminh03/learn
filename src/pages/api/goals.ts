import type { APIRoute } from 'astro';
import { fail, isInt, json, readJson } from '../../lib/api';
import { notifySyncChange } from '../../lib/sync';
import { DAILY_GOAL_KEY, getGoalsSummary, setSetting, setSettings } from '../../lib/userdb';

/** Returns daily goal, today's reading time, streak counts, and synced settings. */
export const GET: APIRoute = () => json(getGoalsSummary());

const update: APIRoute = async ({ request }) => {
  const b = await readJson(request);
  if (b instanceof Response) return b;

  const updates: Record<string, string> = {};
  if (b.dailyGoalMinutes !== undefined) {
    if (!isInt(b.dailyGoalMinutes) || b.dailyGoalMinutes < 5 || b.dailyGoalMinutes > 600) {
      return fail(400, 'dailyGoalMinutes must be an integer from 5 to 600');
    }
    updates[DAILY_GOAL_KEY] = String(b.dailyGoalMinutes);
  }
  if (b.key !== undefined) {
    if (typeof b.key !== 'string' || !b.key.trim() || b.key.length > 128) return fail(400, 'invalid key');
    if (typeof b.value !== 'string' || b.value.length > 4096) return fail(400, 'value must be a string');
    updates[b.key.trim()] = b.value;
  }
  if (b.settings !== undefined) {
    if (!b.settings || typeof b.settings !== 'object' || Array.isArray(b.settings)) return fail(400, 'settings must be an object');
    for (const [k, v] of Object.entries(b.settings as Record<string, unknown>)) {
      if (!k.trim() || k.length > 128 || typeof v !== 'string' || v.length > 4096) return fail(400, `invalid setting ${k}`);
      updates[k.trim()] = v;
    }
  }

  const keys = Object.keys(updates);
  if (!keys.length) return fail(400, 'no updates provided');
  if (keys.length === 1) setSetting(keys[0]!, updates[keys[0]!]!);
  else setSettings(updates);

  notifySyncChange('goals', 'upsert', keys.length === 1 ? keys[0] : undefined);
  return json(getGoalsSummary());
};

export const PUT = update;
export const POST = update;
export const PATCH = update;
