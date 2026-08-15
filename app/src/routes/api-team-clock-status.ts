/**
 * /app/api/team/clock-status — for the 30s JS poll on the Team
 * Overview's "Clocked in now" widget (v2 M1 PR1c, Q1.1).
 *
 * Returns the org's current crew who are still on the clock
 * (time_entries WHERE clockOutAt IS NULL). The page-side
 * IIFE (in app/src/lib/page.ts renderTopbarModalsScript)
 * hits this endpoint every 30s and updates the widget's
 * count badge + the list.
 *
 * Response shape:
 *   {
 *     count: 3,
 *     entries: [
 *       { userId, name, clockInAt },  // ms epoch
 *       ...
 *     ]
 *   }
 *
 * The endpoint is auth-required (org-scoped). Capped at 5
 * entries (the page widget shows max 5 rows; the count
 * badge shows the total).
 *
 * The 30s polling pattern (per V2-M1.md §0.5.11 + §1.2) is
 * the same shape as the dashboard's ?height= per-widget
 * refresh endpoint: lightweight, single-purpose, no state
 * change.
 */
import { Hono } from 'hono';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, type AppContext } from '../lib/auth-middleware';

// AppContext is the right type here (per the auth-middleware
// pattern). requireAuth sets user + session + org on the
// context. The endpoint reads org directly via c.get('org')
// — no need to call loadUserOrgs (which is for routes that
// need the full orgs list, not just the active one).
const apiTeamClockStatus = new Hono<AppContext>();

apiTeamClockStatus.use('*', requireAuth);

apiTeamClockStatus.get('/', async (c) => {
  // requireAuth guarantees user is set; c.get('user') returns
  // SessionUser (not nullable after the middleware). c.get('org')
  // returns ActiveOrg.
  const orgId = c.get('org').id;

  const db = getDb(c.env.DB);

  // Cap at 5 (the widget shows max 5 rows). The count is
  // the same number we send — if the org has more than 5
  // on the clock, the count is the unfiltered total.
  const allRows = await db
    .select({
      userId: schema.timeEntries.userId,
      clockInAt: schema.timeEntries.clockInAt,
      userName: schema.user.name,
    })
    .from(schema.timeEntries)
    .innerJoin(schema.user, eq(schema.timeEntries.userId, schema.user.id))
    .where(and(
      eq(schema.timeEntries.orgId, orgId),
      isNull(schema.timeEntries.clockOutAt),
    ))
    .orderBy(asc(schema.timeEntries.clockInAt))
    .limit(5);

  const entries = allRows.map((r) => ({
    userId: r.userId,
    name: r.userName ?? 'Crew member',
    clockInAt: r.clockInAt instanceof Date ? r.clockInAt.getTime() : Number(r.clockInAt),
  }));

  return c.json({
    count: entries.length,
    entries,
  });
});

export default apiTeamClockStatus;
