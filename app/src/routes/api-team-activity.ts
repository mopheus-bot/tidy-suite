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
 *   Opaque base64-encoded (source + timestamp + id) tuple. The
 *   `source` discriminator is load-bearing: the `id` is unique
 *   per-table (usageEvents uses a cuid, auditLog uses an
 *   integer, serviceProviderAuditLog uses a cuid), so without
 *   `source` the cross-table tiebreaker at the same timestamp
 *   is meaningless and pages could skip or duplicate rows.
 *   See `parseActivityParams` + the cursor comment in
 *   `lib/activity.ts` for the full rule.
 */
import { Hono } from 'hono';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import {
  getActivityForOrg,
  getTopUsersForOrg,
  parseActivityParams,
} from '../lib/activity';

const activityApi = new Hono<AppContext>();

activityApi.use('*', requireAuth);

activityApi.get('/', async (c) => {
  const org = c.get('org');
  if (!org) {
    return c.json({ error: 'unauthorized', message: 'No active org.' }, 401);
  }
  const parsed = parseActivityParams(c);
  if (!parsed.ok) {
    return c.json({ error: parsed.error, message: parsed.message }, 400);
  }

  // Q3.2 (locked 2026-08-16): activity page is admin-only.
  // The page is gated at the page layer; the API is
  // requireAuth-gated. The Q3.1 question ("admins or all
  // members?") is applied at the page layer — see the H3a
  // closeout. For now, any org member can call this API.

  const result = await getActivityForOrg(
    c.env.DB,
    org.id,
    parsed.filters,
    { cursor: parsed.cursor, limit: parsed.limit }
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
