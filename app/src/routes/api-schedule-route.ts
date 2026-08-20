/**
 * /api/schedule/route — GET endpoint for the Maps handoff (v2 M3.5
 * §1.7, Task #7 — Maps handoff, shipped 2026-08-20).
 *
 * Returns the day's ordered route stops (lat/lng/label) for a
 * given crewUserId + date. The crew app's "Start route" button +
 * the dispatch entry card's Maps button + the entry popup's
 * "Start route" link all consume this endpoint, then build the
 * device-appropriate Maps deep-link via `lib/maps-handoff.ts`.
 *
 * Tier gate: Business+ (the M3.5 §1.7 spec is part of the
 * "Team" subscription's field-ops layer). Solo / Pro users get
 * 402 — but they shouldn't have a UI button to click anyway.
 *
 * Auth: requires `c.get('user')` (set by requireAuth). The
 * `crewUserId` param must be either:
 *   - the user themselves (crew viewing their own day), OR
 *   - the active org's member (office viewing any crew's day).
 * The crew member check is `c.get('user').id === crewUserId`.
 * Otherwise the user must be in the active org's members table.
 *
 * Response shape (200):
 *   {
 *     date: 'YYYY-MM-DD',
 *     crewUserId: string,
 *     stops: [{ lat: number, lng: number, label: string, entryId: string }],
 *     hasMissingGeocode: boolean,  // true if any stop has no lat/lng
 *     provider: 'google' | 'apple' | 'web'   // server-detected from UA
 *   }
 *
 * `hasMissingGeocode=true` means at least one building's lat/lng
 * is NULL — the geocode cron hasn't run for it yet (or it failed
 * 5+ times and stopped per the §1.6 backoff). The UI surfaces a
 * "Some addresses are missing coordinates — geocode in progress"
 * warning + doesn't open Maps (the URL would point to (0,0)).
 *
 * See also:
 *   - docs/M3.5-FIELD-OPS.md §1.7 (the spec)
 *   - docs/TIER-AUDIT.md (Business+ tier gate per Q12)
 *   - app/src/lib/maps-handoff.ts (the URL builder the client uses)
 *   - app/src/lib/realtime.ts (no realtime event — this is read-only)
 */
import { Hono } from 'hono';
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  requireAuth,
  requireTier,
  type AppContext,
} from '../lib/auth-middleware';
import {
  buildMapsHandoff,
  detectDevice,
  type MapsProvider,
} from '../lib/maps-handoff';

const apiScheduleRoute = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: AppContext['Variables']['user']; org: AppContext['Variables']['org'] };
}>();

/**
 * Tier gate: Business+ (matches dispatch + schedule — the
 * schedule page already requires Business+). The Maps handoff
 * is part of the field-ops layer.
 */
apiScheduleRoute.use('*', requireAuth, requireTier('business'));

/**
 * GET /api/schedule/route?crewUserId=...&date=YYYY-MM-DD
 *
 * Returns the day's ordered stops for the given crew member.
 * The date is interpreted as UTC (the schedule uses UTC
 * timestamps throughout — see `lib/schedule.ts::startOfDayUtc`).
 *
 * 200 with `{ date, crewUserId, stops, hasMissingGeocode, provider }`
 * 400 if date is missing/malformed
 * 401 if not signed in
 * 402 if tier is below business
 * 403 if the user is not allowed to view this crew's day
 * 404 if the crew has no schedule_entries on the date
 */
apiScheduleRoute.get('/', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) return c.json({ error: 'unauthorized' }, 401);

  // 1. Parse + validate the query params.
  const crewUserId = c.req.query('crewUserId');
  const date = c.req.query('date');
  if (!crewUserId) return c.json({ error: 'missing_crewUserId', message: 'crewUserId is required' }, 400);
  if (!date) return c.json({ error: 'missing_date', message: 'date is required (YYYY-MM-DD)' }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.json({ error: 'invalid_date', message: 'date must be YYYY-MM-DD' }, 400);
  }

  // 2. Authz: the user can view this crew's day if either
  //    (a) they ARE the crew, or
  //    (b) they're a member of the active org (office user).
  //    The check is cheap (1 query against `members`).
  if (user.id !== crewUserId) {
    const db = getDb(c.env.DB);
    const memberRows = await db
      .select({ role: schema.members.role })
      .from(schema.members)
      .where(and(
        eq(schema.members.orgId, org.id),
        eq(schema.members.userId, user.id),
      ))
      .limit(1);
    if (memberRows.length === 0) {
      return c.json(
        { error: 'forbidden', message: 'You are not a member of this org.' },
        403
      );
    }
  }

  // 3. Compute the UTC day bounds from the YYYY-MM-DD string.
  //    The schedule uses UTC throughout (startOfDayUtc returns
  //    midnight UTC for the given ms). So 2026-08-21 → [2026-08-21T00:00:00Z, 2026-08-22T00:00:00Z).
  const dayStart = new Date(`${date}T00:00:00.000Z`).getTime();
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;

  // 4. Query the day's entries for the crew. Inner-join
  //    buildings for the lat/lng/label. Order by startAt — the
  //    dispatch / Optimize flow updates schedule_entries.startAt
  //    in place, so the DB order IS the optimized order.
  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      entryId: schema.scheduleEntries.id,
      buildingId: schema.scheduleEntries.buildingId,
      startAt: schema.scheduleEntries.startAt,
      buildingName: schema.buildings.name,
      lat: schema.buildings.lat,
      lng: schema.buildings.lng,
    })
    .from(schema.scheduleEntries)
    .innerJoin(
      schema.buildings,
      eq(schema.buildings.id, schema.scheduleEntries.buildingId)
    )
    .where(and(
      eq(schema.scheduleEntries.orgId, org.id),
      eq(schema.scheduleEntries.crewUserId, crewUserId),
      gte(schema.scheduleEntries.startAt, new Date(dayStart)),
      lte(schema.scheduleEntries.startAt, new Date(dayEnd)),
      // Exclude cancelled / completed — same filter the schedule
      // page uses (lib/schedule.ts). The crew doesn't need a
      // navigation handoff for jobs they already finished.
      sql`${schema.scheduleEntries.status} NOT IN ('cancelled', 'completed', 'skipped')`,
    ))
    .orderBy(asc(schema.scheduleEntries.startAt));

  if (rows.length === 0) {
    return c.json(
      { error: 'no_routes', message: 'No active routes for this crew on this date.' },
      404
    );
  }

  // 5. Build the stops list. Each entry's lat/lng is the
  //    building's stored coords (the geocode cron's source of
  //    truth). If lat/lng is NULL the building hasn't been
  //    geocoded yet — we still include the entry but flag it
  //    via `hasMissingGeocode` so the UI can warn the operator.
  const stops: Array<{ lat: number; lng: number; label: string; entryId: string }> = [];
  let hasMissingGeocode = false;
  for (const r of rows) {
    const lat = r.lat;
    const lng = r.lng;
    if (lat == null || lng == null) {
      hasMissingGeocode = true;
      continue;
    }
    stops.push({
      lat,
      lng,
      label: r.buildingName,
      entryId: r.entryId,
    });
  }

  // 6. Server-side UA detection → provider. The client uses
  //    this as the source of truth (it can override with its
  //    own UA detection, but if the two disagree, the server's
  //    wins — same pattern as the auth-sessions device tracking).
  const ua = c.req.header('user-agent') ?? null;
  const device = detectDevice(ua);
  // When iOS + Google Maps isn't installed, fall through to
  // Apple. We don't detect "Google installed" reliably from the
  // UA, so the v1 ships Apple for ALL iOS (the spec's Q10
  // fallback chain). For Google, we always return the web URL
  // (universal — works on Android Chrome + desktop Safari/Firefox).
  const provider: MapsProvider = device === 'ios' ? 'apple' : 'google';

  // 7. Build the URL server-side so the client doesn't need
  //    to import the helper (smaller client bundle + server
  //    can override the URL based on server-side config later
  //    — e.g. if we ever swap Mapbox in). Stops may be empty
  //    if every building was missing geocodes; in that case we
  //    return url=null so the UI knows to hide the button.
  let url: string | null = null;
  if (stops.length > 0) {
    try {
      url = buildMapsHandoff(ua, stops).url;
    } catch {
      url = null;
    }
  }

  return c.json({
    date,
    crewUserId,
    stops,
    hasMissingGeocode,
    provider,
    device,
    url,
    count: stops.length,
  });
});

// Suppress unused-import warning (re-export to keep the
// type-only imports stable for future polish — e.g. filter
// out null-coord buildings explicitly via a WHERE clause).
export type { MapsProvider } from '../lib/maps-handoff';

export default apiScheduleRoute;