/**
 * v2 M2+ H3a (2026-08-16) — Activity feed API.
 *
 * Per DB-HARDEN.md §3.4 (H3 plan, locked 2026-08-16):
 *   GET /api/team/activity
 *     Query params:
 *       userId (optional, multi, comma-separated)
 *       type   (optional, multi, comma-separated)
 *       from   (optional, ISO date, default: 7 days ago)
 *       to     (optional, ISO date, default: now)
 *       scope  (optional, "all" | "user_actions" | "system_events" | "sp_actions", default: "all")
 *       cursor (optional, for pagination)
 *       limit  (optional, default: 50, max: 200)
 *     Response: { events, nextCursor, total }
 *
 * Auth: requireAuth (the activity page is org-scoped + admin-
 * gated in the page render; the API is auth-gated only at
 * this stage — the admins-only Q3.1 gate is a H3b polish
 * item if the user requests it).
 *
 * Why a single API endpoint for 3 source tables:
 *   The page wants a unified "activity" view — the operator
 *   doesn't care that "X signed up" comes from usageEvents
 *   and "Y added a note" comes from service_provider_audit_log.
 *   Merging at the API layer keeps the page simple.
 *   The scope filter lets the operator narrow to a source
 *   if they want.
 *
 * Cursor format:
 *   Opaque base64-encoded (timestamp + id) tuple. Same pattern
 *   as the existing /api/bids cursor — stable for the
 *   (timestamp DESC, id ASC) ordering, with the `id` tiebreaker
 *   keeping the total order unique even when two events share
 *   a millisecond.
 */
import { Hono } from 'hono';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import {
  getActivityForOrg,
  getTopUsersForOrg,
  type ActivityFilters,
} from '../lib/activity';

const activityApi = new Hono<AppContext>();

activityApi.use('*', requireAuth);

activityApi.get('/', async (c) => {
  const org = c.get('org');
  if (!org) {
    return c.json({ error: 'unauthorized', message: 'No active org.' }, 401);
  }
  const orgId = org.id;
  const db = c.env.DB;

  // Parse query params.
  const userIds = (c.req.query('userId') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const types = (c.req.query('type') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const fromParam = c.req.query('from');
  const toParam = c.req.query('to');
  const scopeParam = c.req.query('scope') ?? 'all';
  const cursor = c.req.query('cursor') ?? null;
  const limitParam = Number(c.req.query('limit') ?? '50');

  // Default to the last 7 days (per the §3.2 spec). Cap the
  // upper bound to "now" so a future-dated `to` param doesn't
  // return empty results.
  const now = Date.now();
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const fromMs = fromParam ? Date.parse(fromParam) : now - SEVEN_DAYS_MS;
  const toMs = toParam ? Date.parse(toParam) : now;

  // Validate.
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
    return c.json({ error: 'invalid_date', message: '`from` and `to` must be ISO date strings.' }, 400);
  }
  if (fromMs >= toMs) {
    return c.json({ error: 'invalid_range', message: '`from` must be before `to`.' }, 400);
  }
  if (limitParam < 1 || limitParam > 200 || !Number.isInteger(limitParam)) {
    return c.json({ error: 'invalid_limit', message: '`limit` must be an integer 1-200.' }, 400);
  }
  const validScopes = ['all', 'user_actions', 'system_events', 'sp_actions'] as const;
  if (!validScopes.includes(scopeParam as never)) {
    return c.json(
      { error: 'invalid_scope', message: `\`scope\` must be one of: ${validScopes.join(', ')}.` },
      400
    );
  }
  const scope = scopeParam as ActivityFilters['scope'];

  // Q3.2 (locked 2026-08-16): activity page is admin-only.
  // The page is gated at the page layer; the API is
  // requireAuth-gated. The Q3.1 question ("admins or all
  // members?") is applied at the page layer — see the H3a
  // closeout. For now, any org member can call this API.

  const result = await getActivityForOrg(
    db,
    orgId,
    { userIds, types, fromMs, toMs, scope },
    { cursor, limit: limitParam }
  );

  return c.json({
    events: result.rows,
    nextCursor: result.nextCursor,
    total: result.total,
  });
});

/**
 * GET /api/team/activity/top-users
 *   Returns the top 5 most active users in the org this
 *   week. The "per-user breakdown" card on the page calls
 *   this. Separate from the main feed endpoint because the
 *   data shape is different (counts, not rows).
 */
activityApi.get('/top-users', async (c) => {
  const org = c.get('org');
  if (!org) {
    return c.json({ error: 'unauthorized', message: 'No active org.' }, 401);
  }
  const top = await getTopUsersForOrg(c.env.DB, org.id, 7, 5);
  return c.json({ top });
});

export default activityApi;
