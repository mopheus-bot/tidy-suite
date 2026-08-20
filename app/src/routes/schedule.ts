/**
 * /api/schedule — M3 office-side schedule CRUD.
 *
 * Routes (all require auth + business tier per TIER-AUDIT.md §3.2 —
 * Schedule Lite is Business+ as of the v3 pricing revision 2026-08-18):
 *   POST   /api/schedule/entries                — create one-off or recurring
 *   GET    /api/schedule/entries?from=&to=      — list (date range, default this week)
 *   GET    /api/schedule/entries/:id            — entry detail
 *   PATCH  /api/schedule/entries/:id            — update (one entry)
 *   DELETE /api/schedule/entries/:id            — cancel one entry
 *   POST   /api/schedule/entries/:id/complete   — mark complete
 *   PATCH  /api/schedule/series/:ruleId         — update all future entries in a series
 *   DELETE /api/schedule/series/:ruleId         — cancel all future entries in a series
 *
 * v2 M3.5 (2026-08-19) — overlap validation + realtime broadcast on
 *   PATCH. The M3.5 dispatch drag-and-drop calls PATCH with
 *   { crewUserId, startAt, endAt, crewId? } to reassign or time-shift
 *   a job. The server enforces overlap (hard 409) + publishes the
 *   `schedule_entry_updated` realtime event so other dispatch
 *   viewers see the change live.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, gt, gte, lt, lte, ne, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { updateByOrg } from '../lib/db-safety';
import {
  requireAuth,
  requireTier,
  generateId,
  type AppContext,
} from '../lib/auth-middleware';
import { publishRealtimeEvent } from '../lib/realtime';
// M3.5 (M3.5-FIELD-OPS.md §1.2) — travel-time validation. The
// PATCH route runs the overlap check first (hard block), then the
// travel-time check (soft warning). The warning is surfaced as a
// 200 with a `travelTimeWarning` field; the operator can ignore
// it (Assign anyway) or call back with the suggested startAt
// (Push to next slot).
import { estimateDriveTimeMinutes, isTravelTimeConflict, suggestedNextSlotStart } from '../lib/travel-time';
import {
  materializeRecurring,
  updateSeries,
  cancelSeries,
} from '../lib/schedule';

const schedule = new Hono<AppContext>();

// Auth + business tier on every /api/schedule/* request.
// Per TIER-AUDIT.md §3.2 (v3 pricing revision 2026-08-18): Schedule
// Lite is now Business+ (was Corporate-only). Schedule Pro (advanced
// recurring + multi-day series) remains Corporate-only via a separate
// `requireTier('corporate')` on the specific endpoints below.
schedule.use('*', requireAuth, requireTier('business'));

// =============================================================================
// Helpers
// =============================================================================

/**
 * Verify the crew member is actually a member of the active org with
 * type='crew'. Returns the member row or null. Used by create/update
 * to prevent scheduling a non-existent or non-crew user.
 */
async function getCrewMember(
  db: ReturnType<typeof getDb>,
  orgId: string,
  userId: string
) {
  const rows = await db
    .select()
    .from(schema.members)
    .where(
      and(
        eq(schema.members.orgId, orgId),
        eq(schema.members.userId, userId),
        eq(schema.members.type, 'crew')
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Verify the building belongs to the active org.
 */
async function getBuilding(
  db: ReturnType<typeof getDb>,
  orgId: string,
  buildingId: string
) {
  const rows = await db
    .select()
    .from(schema.buildings)
    .where(and(eq(schema.buildings.orgId, orgId), eq(schema.buildings.id, buildingId)))
    .limit(1);
  return rows[0] ?? null;
}

type CreateEntryBody = {
  buildingId?: unknown;
  crewUserId?: unknown;
  startAt?: unknown;
  endAt?: unknown;
  notes?: unknown;
  recurrence?: { daysOfWeek?: unknown; weeks?: unknown } | null;
};

function validateCreateBody(raw: unknown):
  | { ok: true; data: { buildingId: string; crewUserId: string; startAt: number; endAt: number; notes: string | null; recurrence: { daysOfWeek: number[]; weeks: number } | null } }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Body must be a JSON object' };
  const r = raw as CreateEntryBody;
  if (typeof r.buildingId !== 'string' || r.buildingId.length === 0) return { ok: false, error: 'buildingId is required' };
  if (typeof r.crewUserId !== 'string' || r.crewUserId.length === 0) return { ok: false, error: 'crewUserId is required' };
  if (typeof r.startAt !== 'number' || !Number.isFinite(r.startAt)) return { ok: false, error: 'startAt must be a number (epoch ms)' };
  if (typeof r.endAt !== 'number' || !Number.isFinite(r.endAt)) return { ok: false, error: 'endAt must be a number (epoch ms)' };
  if (r.endAt <= r.startAt) return { ok: false, error: 'endAt must be after startAt' };

  let recurrence: { daysOfWeek: number[]; weeks: number } | null = null;
  if (r.recurrence != null) {
    if (typeof r.recurrence !== 'object') return { ok: false, error: 'recurrence must be an object' };
    const days = r.recurrence.daysOfWeek;
    const weeks = r.recurrence.weeks;
    if (!Array.isArray(days) || days.length === 0) return { ok: false, error: 'recurrence.daysOfWeek must be a non-empty array' };
    if (days.some((d) => typeof d !== 'number' || d < 0 || d > 6)) {
      return { ok: false, error: 'recurrence.daysOfWeek must be 0–6' };
    }
    if (typeof weeks !== 'number' || weeks < 1 || weeks > 8) {
      return { ok: false, error: 'recurrence.weeks must be 1–8' };
    }
    recurrence = { daysOfWeek: days as number[], weeks };
  }

  return {
    ok: true,
    data: {
      buildingId: r.buildingId,
      crewUserId: r.crewUserId,
      startAt: r.startAt,
      endAt: r.endAt,
      notes: typeof r.notes === 'string' ? r.notes.slice(0, 2000) : null,
      recurrence,
    },
  };
}

// =============================================================================
// POST /api/schedule/entries — create one-off or recurring
// =============================================================================

schedule.post('/entries', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const parsed = validateCreateBody(await c.req.json().catch(() => null));
  if (!parsed.ok) {
    return c.json({ error: 'invalid_body', message: parsed.error }, 400);
  }
  const body = parsed.data;
  const db = getDb(c.env.DB);

  // Verify the building + crew member exist in this org.
  const [building, crewMember] = await Promise.all([
    getBuilding(db, org.id, body.buildingId),
    getCrewMember(db, org.id, body.crewUserId),
  ]);
  if (!building) return c.json({ error: 'building_not_found' }, 404);
  if (!crewMember) return c.json({ error: 'crew_not_found', message: 'That user is not a crew member of this org.' }, 404);

  if (body.recurrence) {
    // Recurring: materialize N weeks of entries.
    const { recurringRuleId, entryIds } = await materializeRecurring({
      db,
      orgId: org.id,
      buildingId: body.buildingId,
      crewUserId: body.crewUserId,
      startAt: body.startAt,
      endAt: body.endAt,
      daysOfWeek: body.recurrence.daysOfWeek,
      weeks: body.recurrence.weeks,
      notes: body.notes ?? undefined,
      futureOnly: true,
    });
    return c.json(
      {
        ok: true,
        recurring: true,
        recurringRuleId,
        entryIds,
        entryCount: entryIds.length,
      },
      201
    );
  }

  // Single entry.
  const id = generateId();
  const now = new Date();
  await db.insert(schema.scheduleEntries).values({
    id,
    orgId: org.id,
    buildingId: body.buildingId,
    crewUserId: body.crewUserId,
    startAt: new Date(body.startAt),
    endAt: new Date(body.endAt),
    status: 'scheduled',
    notes: body.notes,
    recurringRuleId: null,
    createdAt: now,
    updatedAt: now,
  });
  return c.json({ ok: true, recurring: false, entryId: id }, 201);
});

// =============================================================================
// GET /api/schedule/entries?from=&to=  — list (default = this week)
// =============================================================================

schedule.get('/entries', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const db = getDb(c.env.DB);

  const now = Date.now();
  // Default range: this calendar week, Mon–Sun, in the org's local time.
  // We use UTC for the prototype; M3.5+ adds per-org timezone handling.
  const today = new Date(now);
  const dayOfWeek = today.getUTCDay(); // 0=Sun
  const daysSinceMon = (dayOfWeek + 6) % 7; // 0 if Mon, 6 if Sun
  const weekStart = new Date(today);
  weekStart.setUTCHours(0, 0, 0, 0);
  weekStart.setUTCDate(weekStart.getUTCDate() - daysSinceMon);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  const fromQuery = Number(c.req.query('from'));
  const toQuery = Number(c.req.query('to'));
  const from = Number.isFinite(fromQuery) ? fromQuery : weekStart.getTime();
  const to = Number.isFinite(toQuery) ? toQuery : weekEnd.getTime();

  const rows = await db
    .select()
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        gte(schema.scheduleEntries.startAt, new Date(from)),
        lte(schema.scheduleEntries.startAt, new Date(to))
      )
    )
    .orderBy(asc(schema.scheduleEntries.startAt));

  // Shape the rows for the UI. Dates as epoch ms.
  const entries = rows.map((r) => ({
    id: r.id,
    orgId: r.orgId,
    buildingId: r.buildingId,
    crewUserId: r.crewUserId,
    startAt: r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt),
    endAt: r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt),
    status: r.status,
    notes: r.notes,
    recurringRuleId: r.recurringRuleId,
  }));
  return c.json({ entries, from, to }, 200);
});

// =============================================================================
// GET /api/schedule/entries/:id — entry detail
// =============================================================================

schedule.get('/entries/:id', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select()
    .from(schema.scheduleEntries)
    .where(and(eq(schema.scheduleEntries.orgId, org.id), eq(schema.scheduleEntries.id, id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const r = rows[0]!;
  return c.json(
    {
      entry: {
        id: r.id,
        orgId: r.orgId,
        buildingId: r.buildingId,
        crewUserId: r.crewUserId,
        startAt: r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt),
        endAt: r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt),
        status: r.status,
        notes: r.notes,
        recurringRuleId: r.recurringRuleId,
      },
    },
    200
  );
});

// =============================================================================
// PATCH /api/schedule/entries/:id — update one entry
// =============================================================================
//
// v2 M3.5 (2026-08-19) — the M3.5 dispatch drag-and-drop calls this
// handler with { crewUserId, startAt, endAt, crewId? } to reassign
// or time-shift a job. The server enforces:
//   1. crewUserId (if changed) is a member of the org (404 otherwise).
//   2. buildingId (if changed) is in the org (404 otherwise).
//   3. crewId (if changed) is a crew in the org (404 otherwise) OR
//      null (unassigned).
//   4. Overlap check (hard 409 crew_conflict) — if the new
//      crewUserId owns another schedule_entry that overlaps
//      [startAt, endAt]. The check excludes cancelled entries
//      and the entry being patched. The error message includes
//      the conflicting entry's building + time range so the
//      office can decide whether to move the OTHER job or
//      cancel the drop.
//   5. On success: audit_log row + `schedule_entry_updated` H5
//      realtime event. The dispatch page subscribes (via the
//      dispatchRealtimeScript) and updates the card in place.

type PatchEntryBody = {
  buildingId?: string;
  crewUserId?: string;
  /** v2 M3.5 — crewId is the crew assignment (nullable). Allowing
   *  null here is what the day-view "unassigned" swimlane drop
   *  sets (the assignment is cleared, the lead crewUserId stays). */
  crewId?: string | null;
  startAt?: number;
  endAt?: number;
  notes?: string | null;
  status?: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
};

schedule.patch('/entries/:id', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const body = (await c.req.json().catch(() => null)) as PatchEntryBody | null;
  if (!body) return c.json({ error: 'invalid_body' }, 400);

  const db = getDb(c.env.DB);
  const existing = await db
    .select()
    .from(schema.scheduleEntries)
    .where(and(eq(schema.scheduleEntries.orgId, org.id), eq(schema.scheduleEntries.id, id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  const entry = existing[0]!;

  // Resolve the EFFECTIVE new crewUserId + startAt + endAt. The
  // overlap check uses the effective values (the patch's values
  // falling back to the existing row's values when not provided).
  const newCrewUserId = body.crewUserId !== undefined ? body.crewUserId : entry.crewUserId;
  const newStartAt = body.startAt !== undefined ? body.startAt : (entry.startAt instanceof Date ? entry.startAt.getTime() : Number(entry.startAt));
  const newEndAt = body.endAt !== undefined ? body.endAt : (entry.endAt instanceof Date ? entry.endAt.getTime() : Number(entry.endAt));

  // Inputs that changed (for the audit log + the publish payload).
  const crewUserIdChanged = body.crewUserId !== undefined && body.crewUserId !== entry.crewUserId;
  const startAtChanged = body.startAt !== undefined && newStartAt !== (entry.startAt instanceof Date ? entry.startAt.getTime() : Number(entry.startAt));
  const endAtChanged = body.endAt !== undefined && newEndAt !== (entry.endAt instanceof Date ? entry.endAt.getTime() : Number(entry.endAt));
  const crewIdChanged = body.crewId !== undefined && (body.crewId ?? null) !== (entry.crewId ?? null);

  // If changing the crew, verify the new crew is in this org.
  if (body.crewUserId && body.crewUserId !== entry.crewUserId) {
    const newCrew = await getCrewMember(db, org.id, body.crewUserId);
    if (!newCrew) return c.json({ error: 'crew_not_found' }, 404);
  }
  // If changing the building, verify it's in this org.
  if (body.buildingId && body.buildingId !== entry.buildingId) {
    const newBuilding = await getBuilding(db, org.id, body.buildingId);
    if (!newBuilding) return c.json({ error: 'building_not_found' }, 404);
  }
  // If changing the crew assignment, verify the crew is in this org
  // (or null = unassigned).
  if (crewIdChanged) {
    if (body.crewId !== null && body.crewId !== undefined) {
      const crewRows = await db
        .select({ id: schema.crews.id })
        .from(schema.crews)
        .where(and(eq(schema.crews.orgId, org.id), eq(schema.crews.id, body.crewId)))
        .limit(1);
      if (crewRows.length === 0) {
        return c.json({ error: 'crew_not_found', message: 'That crew does not belong to this org.' }, 404);
      }
    }
  }

  // M3.5 (M3.5-FIELD-OPS.md §1.2) — travel-time validation (SOFT
  // warning, per Q8). The warning is stashed on this var + included
  // in the success response (the client surfaces it as a toast).
  // null = no warning (no previous job, or no coordinates yet).
  var travelTimeWarning: null | {
    previousEntryId: string;
    previousBuildingId: string;
    previousBuildingName: string;
    previousEndAt: number;
    targetBuildingId: string;
    targetBuildingName: string;
    targetStartAt: number;
    travelTimeMinutes: number;
    suggestedStartAt: number;
  } = null;

  // If the crew OR the time changes, check for overlap. The check
  // runs only when the patch could plausibly create a conflict
  // (crewUserId changed OR startAt changed OR endAt changed) — a
  // pure notes/status patch skip the check.
  const timeOrCrewChanged = crewUserIdChanged || startAtChanged || endAtChanged;
  if (timeOrCrewChanged) {
    // Two ranges [a0, a1] and [b0, b1] overlap iff a0 < b1 AND b0 < a1.
    // The SQL: WHERE crew_user_id = ? AND id != ? AND start_at < newEnd?
    // AND end_at > newStart? AND status != 'cancelled'.
    const overlapRows = await db
      .select({
        id: schema.scheduleEntries.id,
        buildingId: schema.scheduleEntries.buildingId,
        startAt: schema.scheduleEntries.startAt,
        endAt: schema.scheduleEntries.endAt,
      })
      .from(schema.scheduleEntries)
      .where(
        and(
          eq(schema.scheduleEntries.orgId, org.id),
          eq(schema.scheduleEntries.crewUserId, newCrewUserId),
          ne(schema.scheduleEntries.id, id),
          lt(schema.scheduleEntries.startAt, new Date(newEndAt)),
          gt(schema.scheduleEntries.endAt, new Date(newStartAt)),
          ne(schema.scheduleEntries.status, 'cancelled')
        )
      )
      .limit(1);
    if (overlapRows.length > 0) {
      const conflict = overlapRows[0]!;
      // Look up the building name for the error message.
      const conflictBuilding = await db
        .select({ name: schema.buildings.name })
        .from(schema.buildings)
        .where(eq(schema.buildings.id, conflict.buildingId))
        .limit(1);
      const conflictStartMs = conflict.startAt instanceof Date ? conflict.startAt.getTime() : Number(conflict.startAt);
      const conflictEndMs = conflict.endAt instanceof Date ? conflict.endAt.getTime() : Number(conflict.endAt);
      const conflictStart = new Date(conflictStartMs).toISOString();
      const conflictEnd = new Date(conflictEndMs).toISOString();
      const buildingName = conflictBuilding[0]?.name ?? 'another building';
      return c.json(
        {
          error: 'crew_conflict',
          message: `Crew is already scheduled at ${buildingName} from ${conflictStart} to ${conflictEnd}.`,
          conflictEntryId: conflict.id,
          conflictBuildingId: conflict.buildingId,
          conflictStartAt: conflictStartMs,
          conflictEndAt: conflictEndMs,
        },
        409
      );
    }

    // M3.5 (M3.5-FIELD-OPS.md §1.2) — travel-time validation (SOFT
    // warning, per Q8). Runs after the overlap check (hard block,
    // above). If the new startAt is too close to the previous job's
    // endAt (the crew wouldn't have time to drive between the two
    // buildings), the `travelTimeWarning` field is included in the
    // success response. The operator can ignore the warning (Assign
    // anyway) or re-PATCH with `suggestedStartAt` (Push to next slot).
    //
    // The check looks at the previous job for the same crew (the
    // closest entry that ends BEFORE the new startAt). The check runs
    // only when (a) there's a previous job, (b) both buildings have
    // lat/lng, (c) the drive time exceeds the slack. If any of these
    // don't hold, the warning is null (no advisory, the write succeeds).
    {
      // Find the previous job for the same crew: the closest entry
      // that ends BEFORE the new startAt. Order by endAt DESC so we
      // pick the most recent predecessor.
      const previousEntryRows = await db
        .select({
          id: schema.scheduleEntries.id,
          buildingId: schema.scheduleEntries.buildingId,
          startAt: schema.scheduleEntries.startAt,
          endAt: schema.scheduleEntries.endAt,
        })
        .from(schema.scheduleEntries)
        .where(
          and(
            eq(schema.scheduleEntries.orgId, org.id),
            eq(schema.scheduleEntries.crewUserId, newCrewUserId),
            ne(schema.scheduleEntries.id, id),
            lt(schema.scheduleEntries.endAt, new Date(newStartAt)),
            ne(schema.scheduleEntries.status, 'cancelled')
          )
        )
        .orderBy(desc(schema.scheduleEntries.endAt))
        .limit(1);

      if (previousEntryRows.length > 0) {
        const previousEntry = previousEntryRows[0]!;
        const previousBuildingId = previousEntry.buildingId;
        const previousEndMs = previousEntry.endAt instanceof Date
          ? previousEntry.endAt.getTime()
          : Number(previousEntry.endAt);
        const targetBuildingId = body.buildingId !== undefined ? body.buildingId : entry.buildingId;

        // Load both buildings' coordinates. The drive time is null
        // if either building is missing lat/lng (the geocode backfill
        // cron hasn't reached it yet).
        const buildingCoords = await db
          .select({
            id: schema.buildings.id,
            name: schema.buildings.name,
            lat: schema.buildings.lat,
            lng: schema.buildings.lng,
          })
          .from(schema.buildings)
          .where(
            and(
              eq(schema.buildings.orgId, org.id),
              or(
                eq(schema.buildings.id, previousBuildingId),
                eq(schema.buildings.id, targetBuildingId)
              )
            )
          );
        const prevBuilding = buildingCoords.find((b) => b.id === previousBuildingId);
        const nextBuilding = buildingCoords.find((b) => b.id === targetBuildingId);

        if (prevBuilding && nextBuilding) {
          const driveTimeMinutes = estimateDriveTimeMinutes(
            prevBuilding.lat,
            prevBuilding.lng,
            nextBuilding.lat,
            nextBuilding.lng
          );

          if (isTravelTimeConflict(previousEndMs, newStartAt, driveTimeMinutes)) {
            travelTimeWarning = {
              previousEntryId: previousEntry.id,
              previousBuildingId,
              previousBuildingName: prevBuilding.name,
              previousEndAt: previousEndMs,
              targetBuildingId,
              targetBuildingName: nextBuilding.name,
              targetStartAt: newStartAt,
              travelTimeMinutes: driveTimeMinutes ?? 0,
              suggestedStartAt: suggestedNextSlotStart(previousEndMs, driveTimeMinutes),
            };
          }
        }
      }
    }
  }

  const set: Partial<typeof schema.scheduleEntries.$inferInsert> = { updatedAt: new Date() };
  if (body.buildingId !== undefined) set.buildingId = body.buildingId;
  if (body.crewUserId !== undefined) set.crewUserId = body.crewUserId;
  if (body.crewId !== undefined) set.crewId = body.crewId;
  if (body.startAt !== undefined) set.startAt = new Date(body.startAt);
  if (body.endAt !== undefined) set.endAt = new Date(body.endAt);
  if (body.notes !== undefined) set.notes = body.notes;
  if (body.status !== undefined) set.status = body.status;

  await updateByOrg(db, schema.scheduleEntries, org.id).set(set).where(and(eq(schema.scheduleEntries.orgId, org.id), eq(schema.scheduleEntries.id, id)));

  // v2 M3.5 — audit log + realtime publish. The audit log records
  // every dispatch change (drag-drop + popup edit). The realtime
  // event fires only when the dispatch board needs to know
  // (crew/start/end/crewId changed). The action type is the
  // verb the dispatch board uses: 'dispatch_updated'.
  if (crewUserIdChanged || startAtChanged || endAtChanged || crewIdChanged) {
    const auditId = generateId();
    await db.insert(schema.auditLog).values({
      id: auditId,
      orgId: org.id,
      actorId: me.id,
      action: 'dispatch_updated',
      targetType: 'schedule_entry',
      targetId: id,
      metadata: {
        crewUserIdChanged,
        startAtChanged,
        endAtChanged,
        crewIdChanged,
        beforeCrewUserId: entry.crewUserId,
        afterCrewUserId: newCrewUserId,
        beforeStartAt: entry.startAt instanceof Date ? entry.startAt.getTime() : Number(entry.startAt),
        afterStartAt: newStartAt,
        beforeCrewId: entry.crewId ?? null,
        afterCrewId: body.crewId !== undefined ? body.crewId : (entry.crewId ?? null),
      },
      createdAt: new Date(),
    });

    // Publish the realtime event. The dispatch page subscribes
    // via dispatchRealtimeScript — the event includes the
    // payload needed to update the affected card in place.
    await publishRealtimeEvent(
      c.env,
      org.id,
      {
        type: 'schedule_entry_updated',
        payload: {
          entryId: id,
          crewUserId: newCrewUserId,
          startAt: newStartAt,
          endAt: newEndAt,
          crewId: body.crewId !== undefined ? body.crewId : (entry.crewId ?? null),
        },
      },
      c
    );
  }

  return c.json({ ok: true }, 200);
});

// =============================================================================
// DELETE /api/schedule/entries/:id — cancel one entry (preserve for audit)
// =============================================================================

schedule.delete('/entries/:id', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  await db
    .update(schema.scheduleEntries)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(schema.scheduleEntries.orgId, org.id), eq(schema.scheduleEntries.id, id)));
  return c.json(
    {
      ok: true,
      // M3.5 (M3.5-FIELD-OPS.md §1.2) — travel-time warning. The
      // overlap check (above) is a HARD BLOCK; this warning is a
      // SOFT WARNING surfaced alongside the successful update.
      // The operator can ignore it (Assign anyway) or call back
      // with `suggestedStartAt` (Push to next slot). null = no
      // warning (no previous job, or buildings not yet geocoded).
      travelTimeWarning,
    },
    200
  );
});

// =============================================================================
// POST /api/schedule/entries/:id/complete — mark complete
// =============================================================================

schedule.post('/entries/:id/complete', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const db = getDb(c.env.DB);
  await db
    .update(schema.scheduleEntries)
    .set({ status: 'completed', updatedAt: new Date() })
    .where(and(eq(schema.scheduleEntries.orgId, org.id), eq(schema.scheduleEntries.id, id)));
  return c.json({ ok: true }, 200);
});

// =============================================================================
// PATCH /api/schedule/series/:ruleId — update all future entries in a series
// =============================================================================

type PatchSeriesBody = {
  crewUserId?: string;
  notes?: string | null;
  status?: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
};

schedule.patch('/series/:ruleId', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const ruleId = c.req.param('ruleId');
  if (!ruleId) return c.json({ error: 'missing_rule_id' }, 400);

  const body = (await c.req.json().catch(() => null)) as PatchSeriesBody | null;
  if (!body) return c.json({ error: 'invalid_body' }, 400);

  // If changing the crew, verify the new crew is in this org.
  if (body.crewUserId) {
    const newCrew = await getCrewMember(getDb(c.env.DB), org.id, body.crewUserId);
    if (!newCrew) return c.json({ error: 'crew_not_found' }, 404);
  }

  const changes = await updateSeries(getDb(c.env.DB), org.id, ruleId, body);
  return c.json({ ok: true, updated: changes }, 200);
});

// =============================================================================
// DELETE /api/schedule/series/:ruleId — cancel all future entries in a series
// =============================================================================

schedule.delete('/series/:ruleId', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const ruleId = c.req.param('ruleId');
  if (!ruleId) return c.json({ error: 'missing_rule_id' }, 400);

  const changes = await cancelSeries(getDb(c.env.DB), org.id, ruleId);
  return c.json({ ok: true, cancelled: changes }, 200);
});

export { schedule };
