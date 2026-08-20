/**
 * /api/recurring-rules — recurring-series management endpoints (v2 M3.5
 * §12.3, Task #12 — shipped 2026-08-20).
 *
 * Three endpoints:
 *   GET /api/recurring-rules        — list all active series for the org
 *   GET /api/recurring-rules/:ruleId — detail view (metadata + upcoming entries)
 *   POST /api/recurring-rules/:ruleId/extend — extend the materialization
 *     horizon by N more weeks (the operator's "materialize the next
 *     month" button)
 *
 * Tier gate: Business+ (same gate as `/api/schedule` — recurring
 * schedule is part of the field-ops layer). Tier-down below Business
 * returns 402.
 *
 * Auth: requires `c.get('user')` (set by requireAuth). Read
 * endpoints don't enforce the org role — any member of the org can
 * list the rules (the page is on the schedule surface).
 *
 * Response shape (200 list):
 *   { series: [{ ruleId, buildingId, crewUserId, entryCount, ... }] }
 *
 * Response shape (200 detail):
 *   { ruleId, buildingId, crewUserId, entryCount, activeEntryCount,
 *     firstStartAt, lastStartAt, nextStartAt, daysOfWeek,
 *     upcomingEntries: [...], recentEntries: [...] }
 *
 * See also:
 *   - docs/M3.5-FIELD-OPS.md §12.3 (the spec)
 *   - app/src/lib/schedule.ts (the materializeRecurring / extendSeries
 *     / listRecurringSeries / getRecurringSeriesDetail helpers)
 *   - app/src/routes/schedule.ts (POST /entries with `recurrence`
 *     body + DELETE /series/:ruleId for cancel)
 */
import { Hono } from 'hono';
import { getDb } from '../db/client';
import {
  requireAuth,
  requireTier,
  type AppContext,
} from '../lib/auth-middleware';
import {
  listRecurringSeries,
  getRecurringSeriesDetail,
  extendSeries,
} from '../lib/schedule';

const apiRecurringRules = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: AppContext['Variables']['user']; org: AppContext['Variables']['org'] };
}>();

/**
 * Tier gate: Business+. Matches the schedule page + the
 * /api/schedule routes.
 */
apiRecurringRules.use('*', requireAuth, requireTier('business'));

/**
 * GET /api/recurring-rules
 *
 * Lists all active recurring series for the org. Returns an array
 * sorted by `lastStartAt DESC` (most recently materialized first).
 *
 * The list excludes one-off entries (recurringRuleId = null) by
 * construction — `listRecurringSeries` filters them.
 */
apiRecurringRules.get('/', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);
  const db = getDb(c.env.DB);
  const series = await listRecurringSeries(db, org.id);
  return c.json({ series, count: series.length }, 200);
});

/**
 * GET /api/recurring-rules/:ruleId
 *
 * Returns the series detail (metadata + upcoming entries + recent
 * entries). 404 if the ruleId isn't in this org (or doesn't exist).
 *
 * The page at /app/team/recurring/:ruleId renders this. Operators
 * see the upcoming entries as a calendar preview + the recent
 * entries for context (which weeks are cancelled / completed).
 */
apiRecurringRules.get('/:ruleId', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);
  const ruleId = c.req.param('ruleId');
  if (!ruleId) return c.json({ error: 'missing_rule_id' }, 400);

  const horizonQuery = c.req.query('horizonMs');
  const horizonMs = horizonQuery ? Number(horizonQuery) : undefined;
  if (horizonMs !== undefined && (!Number.isFinite(horizonMs) || horizonMs <= 0)) {
    return c.json({ error: 'invalid_horizon', message: 'horizonMs must be a positive number' }, 400);
  }

  const db = getDb(c.env.DB);
  const detail = await getRecurringSeriesDetail(db, org.id, ruleId, {
    horizonMs,
  });
  if (!detail) return c.json({ error: 'not_found' }, 404);
  return c.json(detail, 200);
});

/**
 * POST /api/recurring-rules/:ruleId/extend
 *
 * Body: { weeks: number }
 * Extends the materialization horizon by N more weeks. The new
 * entries inherit the building + crew + notes + duration from
 * the latest existing entry (the cron does the same thing; this
 * endpoint is the manual UI equivalent — "Materialize the next 4
 * weeks" button).
 *
 * 200: { ok: true, ruleId, entryIds, count }
 * 400: missing/invalid body
 * 401: not signed in
 * 402: tier below business
 * 404: ruleId not in this org
 */
apiRecurringRules.post('/:ruleId/extend', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);
  const ruleId = c.req.param('ruleId');
  if (!ruleId) return c.json({ error: 'missing_rule_id' }, 400);

  // Parse the body. Allow empty body (defaults to weeks=2).
  let weeks = 2;
  try {
    const text = await c.req.text();
    if (text.length > 0) {
      const body = JSON.parse(text);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        if (body.weeks !== undefined) {
          if (typeof body.weeks !== 'number' || !Number.isFinite(body.weeks)) {
            return c.json({ error: 'invalid_weeks', message: 'weeks must be a positive number' }, 400);
          }
          if (body.weeks < 1 || body.weeks > 8) {
            return c.json({ error: 'weeks_out_of_range', message: 'weeks must be 1–8' }, 400);
          }
          weeks = body.weeks;
        }
      }
    }
  } catch (err) {
    return c.json(
      { error: 'invalid_json', message: err instanceof Error ? err.message : String(err) },
      400
    );
  }

  const db = getDb(c.env.DB);
  // The extendSeries helper throws if the ruleId isn't in this
  // org (the SELECT WHERE org_id + rule_id returns 0 rows). We
  // catch the throw + return 404 to keep the API contract clean.
  let entryIds: string[];
  try {
    entryIds = await extendSeries(db, org.id, ruleId, weeks);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('No entries found')) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json({ error: 'extend_failed', message: msg }, 500);
  }
  return c.json({ ok: true, ruleId, entryIds, count: entryIds.length, weeks }, 200);
});

export default apiRecurringRules;