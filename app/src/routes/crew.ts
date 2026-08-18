/**
 * /api/crew — M3 (V2-M3-SCHEDULING-TIMEKEEPING.md) crew-side endpoints.
 *
 * Routes:
 *   POST /api/crew/invite              — office owner/admin invites crew by email
 *                                         (corporate tier only). Pre-creates the
 *                                         user (no password) and the member row
 *                                         with `type = 'crew'`, then triggers
 *                                         better-auth's magic-link plugin to
 *                                         send the branded crew invite email.
 *   POST /api/crew/magic-link/request  — public, rate-limited. Crew requests
 *                                         a fresh sign-in link by email. Only
 *                                         sends to emails with an existing
 *                                         crew membership. Always returns 200
 *                                         (don't leak whether the email exists).
 *   POST /api/crew/clock-in            — crew member clocks in. Body: { lat, lng,
 *                                         buildingId? }. Geofence check via
 *                                         Haversine. Returns 4xx with distance
 *                                         if outside the building's radius.
 *   POST /api/crew/clock-out           — crew member clocks out. Body: { lat, lng? }.
 *                                         Closes the open time entry. lat/lng
 *                                         optional at clock-out (geofence only
 *                                         enforced at clock-in per the M3 spec).
 *   POST /api/crew/force-clock-in      — office owner/admin. Body: { userId,
 *                                         buildingId?, notes? }. Creates a
 *                                         time entry with geofencePass=0 and
 *                                         an auditLog row. The "GPS denied"
 *                                         safety valve per Q10 (M3 keeps it,
 *                                         v3 hardens to "no override ever").
 *
 * Authentication: better-auth's magic-link plugin (configured in
 * src/lib/auth.ts). `disableSignUp: true` is the load-bearing flag —
 * random emails can't create accounts via the public magic-link
 * endpoint; the only way into the user table as a crew member is via
 * the office invite flow.
 *
 * Tier gating: the invite endpoint is corporate-only per the M3
 * spec (Q1/Q9). requireTier('corporate') returns 402 with the
 * upsell message if the org is below corporate. The
 * magic-link/request endpoint is public (crew may have lost the
 * invite), so no tier gate there. Clock-in/clock-out/force-clock-in
 * are also corporate-only — same reasoning.
 */
import { Hono } from 'hono';
import { and, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  generateId,
  requireAuth,
  requireRole,
  requireTier,
  type AppContext,
} from '../lib/auth-middleware';
// v2 M2+ H0 (RBAC refactor, 2026-08-15) — capability-based
// middleware. The crew.invite + crew.force_clock_in capabilities
// are the action-level gates; the tier gate (corporate) is a
// product-level gate (only Corporate customers can have crews).
import { requireCapability } from '../lib/permissions';
import { createAuth } from '../lib/auth';
import { haversineMeters, isValidLatLng, formatDistance } from '../lib/geo';
import { recordEvent } from '../lib/usage-events';

// =============================================================================
// Validation
// =============================================================================

function validateEmail(raw: unknown): string | { error: string } {
  if (typeof raw !== 'string') return { error: 'email is required' };
  const e = raw.trim().toLowerCase();
  if (e.length === 0) return { error: 'email is required' };
  if (e.length > 200) return { error: 'email must be ≤ 200 chars' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return { error: 'email is not a valid email address' };
  return e;
}

// =============================================================================
// /api/crew  — single sub-app, auth applied per-route.
//
// Why one sub-app (not two mounted at /api/crew): Hono matches by
// path-prefix at the mount level. If we mount two sub-apps at the
// same prefix, the FIRST one wins the prefix match, and its
// `app.use('*', requireAuth)` middleware fires for every request —
// including the public /magic-link/request path. So we keep both
// routes in one sub-app and gate auth at the route level.
// =============================================================================

const crew = new Hono<AppContext>();

// POST /api/crew/invite — office owner/admin invites a crew member.
// Auth + role + tier are stacked middleware; they run in order and
// each can short-circuit with the appropriate error response.
crew.post('/invite', requireAuth, requireCapability('crew.invite'), requireTier('corporate'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
  const emailResult = validateEmail(body?.email);
  if (typeof emailResult !== 'string') {
    return c.json({ error: 'invalid_email', message: emailResult.error }, 400);
  }
  const email = emailResult;

  const db = getDb(c.env.DB);

  // 1. Find or create the user. No password — the crew signs in
  // via the magic link. The user table doesn't have a `password`
  // column on `user`; the password is on `account` (better-auth
  // convention). We don't create an `account` row, so the user has
  // no password capability — they MUST use the magic link.
  const existingUser = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1);

  let userId: string;
  if (existingUser.length > 0) {
    userId = existingUser[0]!.id;
  } else {
    userId = crypto.randomUUID().replace(/-/g, '');
    // Use the local part of the email as a placeholder name. The
    // crew member can change it on /app/crew/me in Task 4.
    const placeholderName = email.split('@')[0] || email;
    await db.insert(schema.user).values({
      id: userId,
      name: placeholderName,
      email,
      emailVerified: false,
      // image: null,
      // forwardingEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  // 2. Find or upgrade the member row.
  //
  // Three cases:
  //   (a) No member row for this user in this org → create with type=crew.
  //   (b) Existing member row with type=office → upgrade to type=crew
  //       (the office user is now also doing field work).
  //   (c) Existing member row already type=crew → no-op.
  //   (d) The same user is already a crew member of this org → no-op.
  //
  // The role stays 'member' for all crew — they're a member of the
  // org with type=crew, not an admin. The "type" is the
  // capability flag (office = full dashboard, crew = /app/crew).
  const existingMember = await db
    .select()
    .from(schema.members)
    .where(and(eq(schema.members.orgId, org.id), eq(schema.members.userId, userId)))
    .limit(1);

  if (existingMember.length === 0) {
    await db.insert(schema.members).values({
      id: crypto.randomUUID().replace(/-/g, ''),
      orgId: org.id,
      userId,
      role: 'member',
      type: 'crew',
      invitedBy: me.id,
      invitedAt: new Date(),
      acceptedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } else if (existingMember[0]!.type !== 'crew') {
    // Upgrade office → crew. (The opposite — crew → office — isn't
    // expected in the M3 flow; that's an admin-side change in a
    // future flow.)
    await db
      .update(schema.members)
      .set({ type: 'crew', updatedAt: new Date() })
      .where(eq(schema.members.id, existingMember[0]!.id));
  }

  // 3. Trigger the magic link. better-auth's plugin (configured in
  // src/lib/auth.ts) creates a verification row and calls our
  // sendMagicLink callback, which sends the branded crew invite
  // email. The `callbackURL` is where the user lands after verify.
  // /app/crew is built in Task 4 — for Task 2 it 404s, but the
  // magic link itself is fully wired.
  const auth = createAuth(c.env);
  try {
    await auth.api.signInMagicLink({
      body: { email, callbackURL: '/app/crew' },
      headers: c.req.raw.headers,
    });
  } catch (err) {
    // The verification row may or may not be in the DB depending on
    // when the plugin failed. Log and return a clear error so the
    // office can retry. The user + member rows are already in
    // place, so a retry doesn't duplicate work.
    console.error('Failed to trigger crew magic link', email, err);
    return c.json(
      { error: 'magic_link_failed', message: 'Failed to send the magic link email. Please retry.' },
      500
    );
  }

  return c.json(
    {
      ok: true,
      email,
      userId,
      orgId: org.id,
    },
    201
  );
});

// =============================================================================
// /api/crew/magic-link/request  (public, rate-limited)
// =============================================================================
//
// No requireAuth — the crew member is trying to GET a link so they
// can sign in. They have no session yet. better-auth's magic-link
// plugin has its own rate limit (default 5/60s) which is the right
// backstop; we add an app-layer check that the user is a known
// crew member to prevent abuse of the email pipeline.
//
// Body shape: { email: string }
// Always returns 200 (whether or not the email was actually sent),
// to avoid leaking which emails are crew members. The
// sendMagicLink callback in lib/auth.ts logs internally when it
// refuses to send to a non-crew user.

crew.post('/magic-link/request', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { email?: unknown } | null;
  const emailResult = validateEmail(body?.email);
  if (typeof emailResult !== 'string') {
    return c.json({ error: 'invalid_email', message: emailResult.error }, 400);
  }
  const email = emailResult;

  const db = getDb(c.env.DB);
  // Verify the user has a crew membership. If not, return 200
  // anyway (don't leak) but don't send.
  const crewRow = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(and(eq(schema.user.email, email), eq(schema.members.type, 'crew')))
    .limit(1);

  if (crewRow.length === 0) {
    // No crew membership. Don't send. Don't reveal.
    return c.json({ ok: true }, 200);
  }

  const auth = createAuth(c.env);
  try {
    await auth.api.signInMagicLink({
      body: { email, callbackURL: '/app/crew' },
      headers: c.req.raw.headers,
    });
  } catch (err) {
    console.error('Failed to send crew magic link (request endpoint)', email, err);
    // Still return 200 to the client; the email is best-effort.
  }
  return c.json({ ok: true }, 200);
});

// =============================================================================
// Helpers for clock-in/out
// =============================================================================

/**
 * Get the open (unclosed) time entry for a crew member in an org.
 * Returns null if none.
 */
async function getOpenTimeEntry(
  db: ReturnType<typeof getDb>,
  orgId: string,
  userId: string
) {
  const rows = await db
    .select()
    .from(schema.timeEntries)
    .where(
      and(
        eq(schema.timeEntries.orgId, orgId),
        eq(schema.timeEntries.userId, userId),
        isNull(schema.timeEntries.clockOutAt)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Run the geofence check. Returns:
 *   { status: 'pass', distanceM }      — inside the radius
 *   { status: 'fail', distanceM }      — outside the radius
 *   { status: 'disabled' }             — radius = 0 (geofence off)
 *   { status: 'not_configured' }       — building has no lat/lng
 *   { status: 'no_building' }          — no buildingId provided
 */
type GeofenceResult =
  | { status: 'pass'; distanceM: number }
  | { status: 'fail'; distanceM: number; radiusM: number; buildingName: string }
  | { status: 'disabled' }
  | { status: 'not_configured'; buildingName: string }
  | { status: 'no_building' };

async function runGeofenceCheck(
  db: ReturnType<typeof getDb>,
  orgId: string,
  buildingId: string | null | undefined,
  lat: number,
  lng: number
): Promise<GeofenceResult> {
  if (!buildingId) return { status: 'no_building' };
  const rows = await db
    .select({
      id: schema.buildings.id,
      name: schema.buildings.name,
      lat: schema.buildings.lat,
      lng: schema.buildings.lng,
      radius: schema.buildings.geofenceRadiusM,
    })
    .from(schema.buildings)
    .where(and(eq(schema.buildings.orgId, orgId), eq(schema.buildings.id, buildingId)))
    .limit(1);
  if (rows.length === 0) return { status: 'no_building' };
  const b = rows[0]!;
  if (b.radius === 0) return { status: 'disabled' };
  if (b.lat == null || b.lng == null) return { status: 'not_configured', buildingName: b.name };
  const distanceM = haversineMeters(lat, lng, b.lat, b.lng);
  if (distanceM <= b.radius) return { status: 'pass', distanceM };
  return { status: 'fail', distanceM, radiusM: b.radius, buildingName: b.name };
}

// =============================================================================
// POST /api/crew/clock-in
// =============================================================================

crew.post('/clock-in', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  // Tier gate: corporate only. The crew surface is corporate.
  const orgRow = await getDb(c.env.DB)
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  if ((orgRow[0]?.tier ?? 'free') !== 'corporate') {
    return c.json(
      { error: 'insufficient_tier', message: 'Clock-in is a Corporate feature.' },
      402
    );
  }

  // Verify the user is a crew member of the active org.
  const db = getDb(c.env.DB);
  const crewMember = await db
    .select()
    .from(schema.members)
    .where(
      and(
        eq(schema.members.orgId, org.id),
        eq(schema.members.userId, me.id),
        eq(schema.members.type, 'crew')
      )
    )
    .limit(1);
  if (crewMember.length === 0) {
    return c.json({ error: 'not_crew', message: 'You are not a crew member of this org.' }, 403);
  }

  // Validate body.
  const body = (await c.req.json().catch(() => null)) as
    { lat?: unknown; lng?: unknown; buildingId?: unknown; scheduleEntryId?: unknown; notes?: unknown } | null;
  if (!body) return c.json({ error: 'invalid_body' }, 400);
  if (typeof body.lat !== 'number' || typeof body.lng !== 'number') {
    return c.json({ error: 'invalid_gps', message: 'lat and lng are required (numbers).' }, 400);
  }
  if (!isValidLatLng(body.lat, body.lng)) {
    return c.json({ error: 'invalid_gps', message: 'lat/lng are out of range.' }, 400);
  }
  const buildingId = typeof body.buildingId === 'string' ? body.buildingId : null;
  const scheduleEntryId = typeof body.scheduleEntryId === 'string' ? body.scheduleEntryId : null;
  const notes = typeof body.notes === 'string' ? body.notes.slice(0, 2000) : null;

  // Refuse if the crew is already clocked in.
  const existing = await getOpenTimeEntry(db, org.id, me.id);
  if (existing) {
    return c.json(
      { error: 'already_clocked_in', message: 'You are already clocked in. Clock out first.' },
      409
    );
  }

  // Geofence check (only when a building is provided).
  const geo = await runGeofenceCheck(db, org.id, buildingId, body.lat, body.lng);
  if (geo.status === 'fail') {
    return c.json(
      {
        error: 'outside_geofence',
        message: `You're ${formatDistance(geo.distanceM)} from ${geo.buildingName}.`,
        distanceM: Math.round(geo.distanceM),
        radiusM: geo.radiusM,
        buildingName: geo.buildingName,
      },
      422
    );
  }
  if (geo.status === 'not_configured') {
    // Building has no lat/lng. Refuse clock-in to be safe.
    return c.json(
      {
        error: 'geofence_not_configured',
        message: `${geo.buildingName} doesn't have GPS coordinates set. Ask the office to add them, or use the office force-clock-in.`,
      },
      422
    );
  }

  // Create the time entry.
  const id = generateId();
  const now = new Date();
  const geofencePass = geo.status === 'pass' ? 1 : null; // null = not configured / disabled
  await db.insert(schema.timeEntries).values({
    id,
    orgId: org.id,
    scheduleEntryId,
    userId: me.id,
    buildingId,
    clockInAt: now,
    clockOutAt: null,
    clockInLat: body.lat,
    clockInLng: body.lng,
    clockOutLat: null,
    clockOutLng: null,
    geofencePass,
    photoR2Key: null,
    notes,
    createdAt: now,
    updatedAt: now,
  });

  // Record the clock-in as a usage event (lightweight, for the
  // timesheet aggregation in Task 6).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: me.id,
    type: 'bid_created', // (no "crew_clock_in" event type yet; closest signal)
    metadata: { source: 'crew_clock_in', timeEntryId: id, buildingId, geofencePass },
  });

  // v2 M2+ H9.5 (2026-08-18) — the crew_clocked_in notification.
  // The H9.1 recordNotification() helper creates a row in
  // the `notifications` table + publishes the H5 Realtime
  // `notification_created` event. The recipient is the
  // dispatch manager (admin+) — the operator wants to know
  // "your crew just started" without checking the timesheet.
  // For v1, we notify the same user (the SP who clocked in
  // confirms the clock-in worked); a future polish can
  // expand to all admin+ users in the org.
  const { recordNotification } = await import('../lib/notifications');
  // deno-lint-ignore no-explicit-any
  await recordNotification({
    userId: me.id,
    orgId: org.id,
    type: 'crew_clocked_in',
    title: `Clocked in`,
    body: `Time entry ${id.slice(0, 8)} · building ${(buildingId ?? 'unknown').slice(0, 8)}`,
    relatedEntityType: 'crew',
    relatedEntityId: me.id,
    // deno-lint-ignore no-explicit-any
    env: c.env as any,
  });

  return c.json(
    {
      ok: true,
      timeEntry: {
        id,
        clockInAt: now.getTime(),
        geofencePass,
        buildingId,
        scheduleEntryId,
      },
    },
    201
  );
});

// =============================================================================
// POST /api/crew/clock-out
// =============================================================================

crew.post('/clock-out', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  // Tier gate.
  const orgRow = await getDb(c.env.DB)
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  if ((orgRow[0]?.tier ?? 'free') !== 'corporate') {
    return c.json({ error: 'insufficient_tier' }, 402);
  }

  // Verify the user is a crew member.
  const db = getDb(c.env.DB);
  const crewMember = await db
    .select()
    .from(schema.members)
    .where(
      and(
        eq(schema.members.orgId, org.id),
        eq(schema.members.userId, me.id),
        eq(schema.members.type, 'crew')
      )
    )
    .limit(1);
  if (crewMember.length === 0) {
    return c.json({ error: 'not_crew' }, 403);
  }

  // Body: { lat?, lng?, notes? } — lat/lng optional at clock-out
  // (we don't re-check geofence on exit; that's a v3+ enhancement).
  const body = (await c.req.json().catch(() => null)) as
    { lat?: unknown; lng?: unknown; notes?: unknown } | null;
  const lat = typeof body?.lat === 'number' ? body.lat : null;
  const lng = typeof body?.lng === 'number' ? body.lng : null;
  if ((lat == null) !== (lng == null)) {
    return c.json({ error: 'invalid_gps', message: 'lat and lng must be provided together.' }, 400);
  }
  if (lat != null && lng != null && !isValidLatLng(lat, lng)) {
    return c.json({ error: 'invalid_gps' }, 400);
  }
  const notes = typeof body?.notes === 'string' ? body.notes.slice(0, 2000) : null;

  // Find the open entry.
  const open = await getOpenTimeEntry(db, org.id, me.id);
  if (!open) {
    return c.json(
      { error: 'not_clocked_in', message: 'You are not currently clocked in.' },
      409
    );
  }

  // Close it.
  const now = new Date();
  const updateSet: Partial<typeof schema.timeEntries.$inferInsert> = {
    clockOutAt: now,
    updatedAt: now,
  };
  if (lat != null) updateSet.clockOutLat = lat;
  if (lng != null) updateSet.clockOutLng = lng;
  if (notes != null) updateSet.notes = notes;

  await db
    .update(schema.timeEntries)
    .set(updateSet)
    .where(eq(schema.timeEntries.id, open.id));

  // v2 M2+ H9.5 follow-up (2026-08-18) — the crew_clocked_out
  // notification. Mirror of the crew_clocked_in trigger at
  // /clock-in: the H9.1 recordNotification() helper creates
  // a row in the `notifications` table + publishes the H5
  // Realtime `notification_created` event. The recipient is
  // the SP who clocked out (confirms the clock-out worked);
  // a future polish can expand to all admin+ users in the
  // org. See DB-HARDEN.md §12 (H9 follow-up closeout).
  const { recordNotification } = await import('../lib/notifications');
  // deno-lint-ignore no-explicit-any
  await recordNotification({
    userId: me.id,
    orgId: org.id,
    type: 'crew_clocked_out',
    title: `Clocked out`,
    body: `Time entry ${open.id.slice(0, 8)} · clocked out at ${now.toISOString().slice(11, 16)} UTC`,
    relatedEntityType: 'crew',
    relatedEntityId: me.id,
    // deno-lint-ignore no-explicit-any
    env: c.env as any,
  });

  return c.json(
    {
      ok: true,
      timeEntry: {
        id: open.id,
        clockInAt: open.clockInAt instanceof Date ? open.clockInAt.getTime() : Number(open.clockInAt),
        clockOutAt: now.getTime(),
      },
    },
    200
  );
});

// =============================================================================
// POST /api/crew/force-clock-in  (office owner/admin)
// =============================================================================
//
// Q10 from the M3 spec: office can force-clock-in a crew member
// whose GPS is denied (or who forgot to clock in). Creates the
// time entry with geofencePass=0 and writes an auditLog row.
//
// v3 plan: drop this button entirely for a stricter "no override
// ever" policy. M3 keeps the safety valve per the user's
// 2026-08-11 sign-off.

crew.post('/force-clock-in', requireCapability('crew.force_clock_in'), requireTier('corporate'), async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const body = (await c.req.json().catch(() => null)) as
    { userId?: unknown; buildingId?: unknown; scheduleEntryId?: unknown; notes?: unknown } | null;
  if (!body) return c.json({ error: 'invalid_body' }, 400);
  if (typeof body.userId !== 'string' || body.userId.length === 0) {
    return c.json({ error: 'userId_required' }, 400);
  }
  const buildingId = typeof body.buildingId === 'string' ? body.buildingId : null;
  const scheduleEntryId = typeof body.scheduleEntryId === 'string' ? body.scheduleEntryId : null;
  const notes = typeof body.notes === 'string' ? body.notes.slice(0, 2000) : null;

  const db = getDb(c.env.DB);

  // Verify the target user is a crew member of the active org.
  const targetMember = await db
    .select()
    .from(schema.members)
    .where(
      and(
        eq(schema.members.orgId, org.id),
        eq(schema.members.userId, body.userId),
        eq(schema.members.type, 'crew')
      )
    )
    .limit(1);
  if (targetMember.length === 0) {
    return c.json({ error: 'target_not_crew', message: 'That user is not a crew member of this org.' }, 404);
  }

  // Refuse if the target is already clocked in.
  const existing = await getOpenTimeEntry(db, org.id, body.userId);
  if (existing) {
    return c.json(
      { error: 'already_clocked_in', message: 'That crew member is already clocked in.' },
      409
    );
  }

  // Create the forced time entry. geofencePass = 0 means "forced,
  // GPS not checked" — the audit log row carries the actor.
  const id = generateId();
  const now = new Date();
  await db.insert(schema.timeEntries).values({
    id,
    orgId: org.id,
    scheduleEntryId,
    userId: body.userId,
    buildingId,
    clockInAt: now,
    clockOutAt: null,
    clockInLat: null,
    clockInLng: null,
    clockOutLat: null,
    clockOutLng: null,
    geofencePass: 0,
    photoR2Key: null,
    notes,
    createdAt: now,
    updatedAt: now,
  });

  // Audit log entry. No enum constraint on action; the
  // auditLog.action is a free-text field.
  const auditId = generateId();
  await db.insert(schema.auditLog).values({
    id: auditId,
    orgId: org.id,
    actorId: me.id,
    action: 'force_clock_in',
    targetType: 'time_entry',
    targetId: id,
    metadata: {
      targetUserId: body.userId,
      buildingId,
      scheduleEntryId,
      notes,
    },
    createdAt: now,
  });

  // Instrumentation.
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: me.id,
    type: 'bid_created', // (no "force_clock_in" event type yet; closest signal)
    metadata: { source: 'force_clock_in', timeEntryId: id, targetUserId: body.userId },
  });

  return c.json(
    {
      ok: true,
      timeEntry: {
        id,
        clockInAt: now.getTime(),
        geofencePass: 0,
        forced: true,
        auditId,
      },
    },
    201
  );
});

export { crew };
