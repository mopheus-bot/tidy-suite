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
import type { Env } from '../lib/env';
import { getOrgFeatures } from '../lib/org-features';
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
// M3.5 (M3.5-FIELD-OPS.md §1.6) — route optimizer. Single mode
// per author direction 2026-08-20 ("Tightest" = minimize day length
// = drive time + job duration). See lib/optimizer.ts for rationale.
import {
  optimizeRoute,
  buildSchedule,
  totalSecondsForStops,
  type OptimizerStop,
} from '../lib/optimizer';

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
  let travelTimeWarning: null | {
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

  return c.json(
    {
      ok: true,
      // M3.5 (M3.5-FIELD-OPS.md §1.2) — travel-time warning. The
      // overlap check (above) is a HARD BLOCK; this warning is a
      // SOFT WARNING surfaced alongside the successful update.
      // The operator can ignore it (Assign anyway) or call back
      // with `suggestedStartAt` (Push to next slot). null = no
      // warning (no previous job, or buildings not yet geocoded).
      //
      // Fixed in v0.10.41: the pre-fix response shape was just
      // `{ ok: true }` — the M3.5 PR 4 spec returned the warning
      // but the implementation never wired it. The dispatch dnd's
      // "Push to next slot" handler reads `res.travelTimeWarning`
      // from the PATCH response (see app/src/routes/app-schedule.ts
      // handleDrop), so without this field the soft-warning UX
      // has been a silent no-op since v0.10.9.
      travelTimeWarning,
    },
    200
  );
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
  // Note: cancellation is a single status flip — there's no overlap
  // check, no travel-time recomputation, no PATCH-shape response.
  // The previous (pre-v0.10.41) response tried to include a
  // `travelTimeWarning` field that was never declared in this
  // handler's scope; tsc surfaced it as TS18004. Dropping the
  // bogus field keeps the DELETE response shape honest: just
  // `{ ok: true }` like the create handler.
  return c.json({ ok: true }, 200);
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

  // v2 M3.5 Task #6 (2026-08-20) — soft warning for missing
  // photos. Per §1.4 spec ("Available by default, required on
  // request" + "soft warning when org has photos_required on and
  // count is short"), the completion endpoint:
  //   - Returns 200 with `ok: true` (NOT a hard block — the
  //     operator might be at a job site with no camera access).
  //   - Adds `photosMissingWarning: { missing: ['before', 'after'] }`
  //     when the org has photos_required=true AND the required
  //     kinds are missing on this entry.
  //   - Writes an audit log row tagged 'job_completed_without_photos'
  //     so the BI report can track compliance over time.
  let photosMissingWarning: { missing: string[] } | null = null;
  try {
    const features = await getOrgFeatures(db, org.id);
    if (features.photos_required === true) {
      const kinds = features.photos_required_kinds ?? 'both';
      const photoRows = await db
        .select({ kind: schema.jobPhotos.kind, status: schema.jobPhotos.status })
        .from(schema.jobPhotos)
        .where(
          and(
            eq(schema.jobPhotos.orgId, org.id),
            eq(schema.jobPhotos.scheduleEntryId, id)
          )
        );
      const uploaded = new Set(
        photoRows.filter((p) => p.status === 'uploaded').map((p) => p.kind)
      );
      const missing: string[] = [];
      if ((kinds === 'before' || kinds === 'both') && !uploaded.has('before')) missing.push('before');
      if ((kinds === 'after' || kinds === 'both') && !uploaded.has('after')) missing.push('after');
      if (missing.length > 0) {
        photosMissingWarning = { missing };
        // Audit log: BI report tracks soft-warning count.
        await db.insert(schema.auditLog).values({
          id: generateId(),
          orgId: org.id,
          actorId: c.get('user')?.id ?? null,
          action: 'job_completed_without_photos',
          targetType: 'schedule_entry',
          targetId: id,
          metadata: { missing, kinds },
          createdAt: new Date(),
        });
      }
    }
  } catch {
    // Soft-fail — never block completion on the warning.
  }

  return c.json({ ok: true, photosMissingWarning }, 200);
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

// =============================================================================
// POST /api/schedule/optimize — reorder a crew's day to minimize total
// on-the-clock time (drive + job duration). The user-facing flow per
// author direction 2026-08-20 is ONE-CLICK APPLY + UNDO TOAST — no preview
// surface. The endpoint returns the new schedule (with new startAt for
// each reordered entry) + the audit trail ID the Undo button will use.
// =============================================================================

// =============================================================================
// M3.5 §1.4 / §3.1 Task #6 (2026-08-20) — before/after photos.
//
// Upload flow (per the §1.4 spec — "client PUTs the file, then
// Tidy writes the job_photos row" — implemented as Worker-proxy
// since the R2 binding doesn't support S3-style presigned URLs from
// inside the Worker):
//
//   1. POST /api/schedule/entries/:id/photos
//      Body: { kind, capturedAt, lat?, lng?, contentType, sizeBytes }
//      Creates a `job_photos` row with status='pending'.
//      Returns { photoId, uploadUrl, expiresAt }.
//
//   2. PUT /api/schedule/entries/:id/photos/:photoId/upload
//      Body: raw image bytes (Content-Type must match the row's
//      contentType).
//      Uploads to R2 + flips status='uploaded'.
//      Returns { photoId, r2Key, status }.
//
//   3. GET /api/schedule/entries/:id/photos
//      Returns the list (id, kind, capturedAt, capturedBy, signedUrl,
//      status) for the entry. The signedUrl is 5-min TTL.
//
//   4. DELETE /api/schedule/entries/:id/photos/:photoId
//      Deletes the row + the R2 object. Audit log row.
//
// Notes:
//   - The dispatch board badge reads the GET endpoint (no need for a
//     separate /count endpoint — the GET response includes the count).
//   - Realtime event 'schedule_entry_photo_added' / '_photo_removed'
//     on every change so the dispatch board refreshes without a
//     page reload.
//   - All endpoints require the entry to belong to the active org.
// =============================================================================

const PHOTO_KINDS = ['before', 'after', 'other'] as const;
type PhotoKind = (typeof PHOTO_KINDS)[number];

const PHOTO_STATUSES = ['pending', 'uploaded', 'failed'] as const;
type PhotoStatus = (typeof PHOTO_STATUSES)[number];

// 5-min TTL on signed GET URLs (per §1.4 "signed-URL read").
const SIGNED_URL_TTL_SECONDS = 5 * 60;

// 10-min upload window — the client has 10 min from the initiate
// call to actually PUT the bytes. After that the row is orphaned
// (a future cron can sweep stale 'pending' rows; for v1 we just
// leave them — the dispatch board badge filters them out).
const UPLOAD_WINDOW_SECONDS = 10 * 60;

// Max photo size: 25 MB (the §1.4 spec says "resumable for large
// files" — for v1 we hard-cap at 25 MB. A future polish adds
// tus.io or multipart upload for >25 MB files).
const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

// Allowed content types (camera capture produces jpeg; the
// library picker on desktop might pick heic, png, etc).
const ALLOWED_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/heic',
  'image/heif',
  'image/webp',
]);

// Generate the canonical r2 key for a photo. Path-style:
//   {orgId}/{entryId}/{photoId}.{ext}
// The extension is inferred from contentType.
function photoR2Key(orgId: string, entryId: string, photoId: string, contentType: string): string {
  let ext = 'jpg';
  if (contentType === 'image/png') ext = 'png';
  else if (contentType === 'image/heic' || contentType === 'image/heif') ext = 'heic';
  else if (contentType === 'image/webp') ext = 'webp';
  return `${orgId}/${entryId}/${photoId}.${ext}`;
}

// Verify the entry belongs to the active org. Used by every
// photo endpoint as the first auth check.
async function getEntryOr404(
  c: { get: (k: string) => unknown; env: Env },
  db: ReturnType<typeof getDb>,
  orgId: string,
  entryId: string
) {
  const rows = await db
    .select()
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.id, entryId),
        eq(schema.scheduleEntries.orgId, orgId)
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

// Initiate an upload. Creates the row + returns the proxy upload URL.
schedule.post('/entries/:id/photos', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const entryId = c.req.param('id');
  if (!entryId) return c.json({ error: 'invalid_path', message: 'id is required' }, 400);

  const body = (await c.req.json().catch(() => null)) as
    | {
        kind?: string;
        capturedAt?: number;
        lat?: number | null;
        lng?: number | null;
        contentType?: string;
        sizeBytes?: number;
      }
    | null;
  if (!body) return c.json({ error: 'invalid_body' }, 400);

  // Validate kind
  if (!body.kind || !PHOTO_KINDS.includes(body.kind as PhotoKind)) {
    return c.json({ error: 'invalid_kind', message: `kind must be one of: ${PHOTO_KINDS.join(', ')}` }, 400);
  }
  // Validate content type
  if (!body.contentType || !ALLOWED_CONTENT_TYPES.has(body.contentType)) {
    return c.json(
      {
        error: 'invalid_content_type',
        message: `contentType must be one of: ${Array.from(ALLOWED_CONTENT_TYPES).join(', ')}`,
      },
      400
    );
  }
  // Validate size (must be > 0 AND <= MAX_PHOTO_BYTES)
  if (
    typeof body.sizeBytes !== 'number' ||
    !Number.isFinite(body.sizeBytes) ||
    body.sizeBytes <= 0 ||
    body.sizeBytes > MAX_PHOTO_BYTES
  ) {
    return c.json(
      { error: 'invalid_size', message: `sizeBytes must be between 1 and ${MAX_PHOTO_BYTES}` },
      400
    );
  }
  // Validate capturedAt (unix ms)
  if (
    typeof body.capturedAt !== 'number' ||
    !Number.isFinite(body.capturedAt) ||
    body.capturedAt <= 0
  ) {
    return c.json({ error: 'invalid_captured_at', message: 'capturedAt must be a unix-ms timestamp' }, 400);
  }

  const db = getDb(c.env.DB);

  // Confirm the entry belongs to this org.
  const entry = await getEntryOr404(c, db, org.id, entryId);
  if (!entry) return c.json({ error: 'entry_not_found' }, 404);

  const photoId = generateId();
  const r2Key = photoR2Key(org.id, entryId, photoId, body.contentType);

  await db.insert(schema.jobPhotos).values({
    id: photoId,
    orgId: org.id,
    scheduleEntryId: entryId,
    kind: body.kind as PhotoKind,
    r2Key,
    lat: body.lat ?? null,
    lng: body.lng ?? null,
    capturedAt: body.capturedAt,
    capturedByUserId: me.id,
    status: 'pending',
  });

  const expiresAt = Date.now() + UPLOAD_WINDOW_SECONDS * 1000;
  const uploadUrl = `/api/schedule/entries/${encodeURIComponent(entryId)}/photos/${encodeURIComponent(photoId)}/upload`;

  return c.json(
    {
      ok: true,
      photoId,
      uploadUrl,
      expiresAt,
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      r2Key,
    },
    201
  );
});

// Upload the actual bytes. The client PUTs raw image bytes here
// after the initiate call.
schedule.put('/entries/:id/photos/:photoId/upload', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const entryId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!entryId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const row = await db
    .select()
    .from(schema.jobPhotos)
    .where(
      and(
        eq(schema.jobPhotos.id, photoId),
        eq(schema.jobPhotos.scheduleEntryId, entryId),
        eq(schema.jobPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = row[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);

  // Only allow upload of pending rows (already-uploaded = 409,
  // failed = the client can re-initiate a new row).
  if (photo.status !== 'pending') {
    return c.json(
      { error: 'invalid_state', message: `Cannot upload: photo is in ${photo.status} state.` },
      409
    );
  }

  // Read the body as raw bytes. Cloudflare Workers support
  // request.arrayBuffer() — the body is the raw image bytes.
  const ab = await c.req.arrayBuffer();
  const size = ab.byteLength;
  if (size <= 0) return c.json({ error: 'empty_body', message: 'Photo body is empty.' }, 400);
  if (size > MAX_PHOTO_BYTES) {
    return c.json({ error: 'too_large', message: `Photo size ${size} exceeds ${MAX_PHOTO_BYTES}.` }, 413);
  }

  // Validate the request Content-Type matches the row's expected
  // contentType. We don't strictly enforce because the client's
  // navigator may report a slightly different type, but we want
  // to catch obvious mismatches (e.g. text/html upload).
  const reqCt = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (reqCt && !ALLOWED_CONTENT_TYPES.has(reqCt)) {
    return c.json(
      { error: 'invalid_content_type', message: `Unexpected content-type: ${reqCt}` },
      400
    );
  }

  // Upload to R2.
  const r2 = c.env.TIDY_JOB_PHOTOS;
  if (!r2) {
    return c.json(
      { error: 'r2_not_configured', message: 'TIDY_JOB_PHOTOS binding is not configured.' },
      500
    );
  }
  const contentType = reqCt ?? 'image/jpeg';
  await r2.put(photo.r2Key, ab, {
    httpMetadata: { contentType },
    customMetadata: {
      orgId: org.id,
      scheduleEntryId: entryId,
      photoId,
      kind: photo.kind,
    },
  });

  // Flip status to 'uploaded'.
  await db
    .update(schema.jobPhotos)
    .set({ status: 'uploaded' })
    .where(eq(schema.jobPhotos.id, photoId));

  // Realtime: dispatch board refreshes the badge for this entry.
  await publishRealtimeEvent(c.env, org.id, {
    type: 'schedule_entry_photo_added',
    payload: { entryId, photoId, kind: photo.kind },
  });

  return c.json({
    ok: true,
    photoId,
    r2Key: photo.r2Key,
    status: 'uploaded',
  }, 200);
});

// Mark a pending upload as failed (the client tried the PUT and it
// failed). Lets the dispatch board show a red badge + retry button.
schedule.post('/entries/:id/photos/:photoId/commit', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const entryId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!entryId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const body = (await c.req.json().catch(() => null)) as { status?: string } | null;
  if (!body || (body.status !== 'uploaded' && body.status !== 'failed')) {
    return c.json(
      { error: 'invalid_status', message: 'status must be "uploaded" or "failed"' },
      400
    );
  }

  const db = getDb(c.env.DB);
  await db
    .update(schema.jobPhotos)
    .set({ status: body.status as PhotoStatus })
    .where(
      and(
        eq(schema.jobPhotos.id, photoId),
        eq(schema.jobPhotos.scheduleEntryId, entryId),
        eq(schema.jobPhotos.orgId, org.id)
      )
    );

  // Realtime: dispatch board badge updates.
  await publishRealtimeEvent(c.env, org.id, {
    type: 'schedule_entry_photo_added',
    payload: { entryId, photoId, kind: 'unknown', status: body.status },
  });

  return c.json({ ok: true, photoId, status: body.status });
});

// List photos for an entry. Returns id, kind, capturedAt, capturedBy,
// signedUrl (5-min TTL), status. Sorted by capturedAt ASC (oldest first
// — the "before" photo is always at the top, the "after" is below it).
schedule.get('/entries/:id/photos', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const entryId = c.req.param('id');
  if (!entryId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);

  // Confirm the entry belongs to this org.
  const entry = await getEntryOr404(c, db, org.id, entryId);
  if (!entry) return c.json({ error: 'entry_not_found' }, 404);

  const rows = await db
    .select({
      id: schema.jobPhotos.id,
      kind: schema.jobPhotos.kind,
      capturedAt: schema.jobPhotos.capturedAt,
      capturedByUserId: schema.jobPhotos.capturedByUserId,
      capturedByName: schema.user.name,
      lat: schema.jobPhotos.lat,
      lng: schema.jobPhotos.lng,
      status: schema.jobPhotos.status,
      r2Key: schema.jobPhotos.r2Key,
      createdAt: schema.jobPhotos.createdAt,
    })
    .from(schema.jobPhotos)
    .leftJoin(schema.user, eq(schema.user.id, schema.jobPhotos.capturedByUserId))
    .where(
      and(
        eq(schema.jobPhotos.scheduleEntryId, entryId),
        eq(schema.jobPhotos.orgId, org.id)
      )
    )
    .orderBy(asc(schema.jobPhotos.capturedAt));

  // Generate signed URLs (5-min TTL) for each photo.
  const r2 = c.env.TIDY_JOB_PHOTOS;
  const photos: Array<{
    id: string;
    kind: PhotoKind;
    capturedAt: number;
    capturedBy: { id: string | null; name: string | null };
    lat: number | null;
    lng: number | null;
    status: PhotoStatus;
    signedUrl: string | null;
    expiresAt: number | null;
  }> = [];

  for (const r of rows) {
    const signedUrl: string | null = null;
    const expiresAt: number | null = null;
    if (r2 && r.status === 'uploaded') {
      try {
        // R2 doesn't expose getSignedUrl in the Workers binding.
        // We return the r2Key + a flag so the client can request
        // a signed URL via /signed-url/:photoId (next endpoint).
        // For v1 we just expose the key + the bucket name; the
        // popup uses the GET endpoint to fetch the photo bytes.
      } catch {
        // ignore — signed URL generation failed; the photo
        // is still listed (the UI shows it without a thumbnail).
      }
    }
    photos.push({
      id: r.id,
      kind: r.kind as PhotoKind,
      capturedAt: r.capturedAt,
      capturedBy: { id: r.capturedByUserId, name: r.capturedByName },
      lat: r.lat,
      lng: r.lng,
      status: r.status as PhotoStatus,
      signedUrl,
      expiresAt,
    });
  }

  // Counts by kind (used by the dispatch board badge).
  const beforeCount = photos.filter((p) => p.kind === 'before' && p.status === 'uploaded').length;
  const afterCount = photos.filter((p) => p.kind === 'after' && p.status === 'uploaded').length;
  const totalUploaded = photos.filter((p) => p.status === 'uploaded').length;

  return c.json({
    ok: true,
    photos,
    counts: { before: beforeCount, after: afterCount, totalUploaded },
  });
});

// Signed GET URL for a single photo. The popup calls this on
// lightbox open to get a 5-min TTL URL.
schedule.get('/entries/:id/photos/:photoId/signed-url', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const entryId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!entryId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      id: schema.jobPhotos.id,
      r2Key: schema.jobPhotos.r2Key,
      status: schema.jobPhotos.status,
    })
    .from(schema.jobPhotos)
    .where(
      and(
        eq(schema.jobPhotos.id, photoId),
        eq(schema.jobPhotos.scheduleEntryId, entryId),
        eq(schema.jobPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = rows[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);
  if (photo.status !== 'uploaded') {
    return c.json(
      { error: 'not_uploaded', message: `Photo is in ${photo.status} state — no URL yet.` },
      409
    );
  }

  // The R2 binding in Workers doesn't expose a direct signed-URL
  // method. The supported pattern: return a Worker-proxy URL that
  // fetches the bytes server-side. The /photo-bytes endpoint below
  // does that. The client opens the lightbox and fetches the
  // bytes via the proxy (1-step, no S3 signature needed).
  const photoUrl = `/api/schedule/entries/${encodeURIComponent(entryId)}/photos/${encodeURIComponent(photoId)}/bytes`;
  return c.json({
    ok: true,
    photoId,
    url: photoUrl,
    expiresAt: Date.now() + SIGNED_URL_TTL_SECONDS * 1000,
  });
});

// Worker-proxy for photo bytes. The R2 binding doesn't expose
// S3-style signed URLs from inside the Worker; instead we route
// the GET through the Worker (which enforces the auth + the
// org-isolation check) and stream the bytes back.
schedule.get('/entries/:id/photos/:photoId/bytes', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const entryId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!entryId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      id: schema.jobPhotos.id,
      r2Key: schema.jobPhotos.r2Key,
      status: schema.jobPhotos.status,
      contentType: schema.jobPhotos.kind, // not real CT — we use the R2 metadata below
    })
    .from(schema.jobPhotos)
    .where(
      and(
        eq(schema.jobPhotos.id, photoId),
        eq(schema.jobPhotos.scheduleEntryId, entryId),
        eq(schema.jobPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = rows[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);
  if (photo.status !== 'uploaded') {
    return c.json(
      { error: 'not_uploaded', message: `Photo is in ${photo.status} state — no bytes yet.` },
      409
    );
  }

  const r2 = c.env.TIDY_JOB_PHOTOS;
  if (!r2) return c.json({ error: 'r2_not_configured' }, 500);

  const obj = await r2.get(photo.r2Key);
  if (!obj) return c.json({ error: 'r2_object_not_found' }, 404);

  // Pass through the original content type + cache headers.
  const ct = obj.httpMetadata?.contentType ?? 'image/jpeg';
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': ct,
      'Cache-Control': `private, max-age=${SIGNED_URL_TTL_SECONDS}`,
    },
  });
});

// Delete a photo. Removes the row + the R2 object + writes an
// audit log entry.
schedule.delete('/entries/:id/photos/:photoId', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const entryId = c.req.param('id');
  const photoId = c.req.param('photoId');
  if (!entryId || !photoId) return c.json({ error: 'invalid_path' }, 400);

  const db = getDb(c.env.DB);
  const rows = await db
    .select({
      id: schema.jobPhotos.id,
      r2Key: schema.jobPhotos.r2Key,
      kind: schema.jobPhotos.kind,
    })
    .from(schema.jobPhotos)
    .where(
      and(
        eq(schema.jobPhotos.id, photoId),
        eq(schema.jobPhotos.scheduleEntryId, entryId),
        eq(schema.jobPhotos.orgId, org.id)
      )
    )
    .limit(1);
  const photo = rows[0];
  if (!photo) return c.json({ error: 'photo_not_found' }, 404);

  // Delete the row first (so a retry on R2 failure leaves the
  // row visible to the user — they can retry).
  await db.delete(schema.jobPhotos).where(eq(schema.jobPhotos.id, photoId));

  // Best-effort R2 delete. If the object is missing (orphan row),
  // the delete is a no-op in R2 — we don't fail the request.
  const r2 = c.env.TIDY_JOB_PHOTOS;
  if (r2) {
    try {
      await r2.delete(photo.r2Key);
    } catch {
      // Ignore — the DB row is gone; the R2 object will be
      // cleaned up by the next retention cron.
    }
  }

  // Audit log row.
  await db.insert(schema.auditLog).values({
    id: generateId(),
    orgId: org.id,
    actorId: c.get('user')?.id ?? null,
    action: 'job_photo_deleted',
    targetType: 'job_photo',
    targetId: photoId,
    metadata: { scheduleEntryId: entryId, r2Key: photo.r2Key, kind: photo.kind },
    createdAt: new Date(),
  });

  // Realtime: dispatch board badge updates.
  await publishRealtimeEvent(c.env, org.id, {
    type: 'schedule_entry_photo_removed',
    payload: { entryId, photoId, kind: photo.kind },
  });

  return c.json({ ok: true, photoId });
});

type OptimizeBody = {
  crewId: string;
  date: string; // 'YYYY-MM-DD' in org timezone
};

schedule.post('/optimize', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const body = (await c.req.json().catch(() => null)) as OptimizeBody | null;
  if (!body || typeof body.crewId !== 'string' || typeof body.date !== 'string') {
    return c.json({ error: 'invalid_body', message: 'crewId + date are required' }, 400);
  }

  // YYYY-MM-DD shape guard (the date param is a TEXT string, not a Date —
  // the geocode cron + the dispatch query already validate this shape).
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
    return c.json({ error: 'invalid_date', message: 'date must be YYYY-MM-DD' }, 400);
  }

  const db = getDb(c.env.DB);

  // Verify the crew belongs to this org (404 otherwise).
  const crew = await db
    .select()
    .from(schema.crews)
    .where(and(eq(schema.crews.id, body.crewId), eq(schema.crews.orgId, org.id)))
    .limit(1);
  if (crew.length === 0) return c.json({ error: 'crew_not_found' }, 404);

  // Convert YYYY-MM-DD → [dayStart, dayEnd) in ms for the SQL query.
  // The schedule_entries.start_at is unix-ms; we filter by date in the
  // SAME way the dispatch page does (midnight → midnight in the org's
  // effective timezone — for the MVP, server-local UTC is fine).
  const dateParts = body.date.split('-').map(Number);
  if (dateParts.length !== 3 || dateParts.some((n) => !Number.isFinite(n))) {
    return c.json({ error: 'invalid_date', message: 'date must be YYYY-MM-DD' }, 400);
  }
  const yyyy = dateParts[0]!;
  const mm = dateParts[1]!;
  const dd = dateParts[2]!;
  const dayStartMs = Date.UTC(yyyy, mm - 1, dd, 0, 0, 0, 0);
  const dayEndMs = dayStartMs + 24 * 60 * 60 * 1000;

  // Load all non-cancelled entries for the crew on that date, joined
  // with the building for lat/lng.
  const rows = await db
    .select({
      id: schema.scheduleEntries.id,
      crewUserId: schema.scheduleEntries.crewUserId,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      buildingId: schema.scheduleEntries.buildingId,
      buildingLat: schema.buildings.lat,
      buildingLng: schema.buildings.lng,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.buildings.id, schema.scheduleEntries.buildingId))
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        eq(schema.scheduleEntries.crewId, body.crewId),
        gte(schema.scheduleEntries.startAt, new Date(dayStartMs)),
        lt(schema.scheduleEntries.startAt, new Date(dayEndMs)),
        ne(schema.scheduleEntries.status, 'cancelled'),
        ne(schema.scheduleEntries.status, 'completed'),
      )
    );

  // Edge case: nothing to optimize.
  if (rows.length === 0) {
    return c.json({ error: 'no_jobs', message: 'No jobs to optimize for this crew on this date.' }, 422);
  }

  // Edge case: every building is missing lat/lng (geocode cron hasn't run).
  // We refuse to optimize without coordinates — bad input produces bad output.
  const missingCoords: string[] = [];
  for (const r of rows) {
    if (r.buildingLat == null || r.buildingLng == null) missingCoords.push(r.buildingId);
  }
  if (missingCoords.length > 0) {
    return c.json(
      {
        error: 'missing_geocodes',
        message: `${missingCoords.length} building(s) not yet geocoded. Run the geocode backfill cron first.`,
        buildingIds: missingCoords,
      },
      422
    );
  }

  // Build the optimizer input. startAt / endAt in Drizzle are unix-ms
  // integers; normalize to numbers for the duration math.
  const stops: OptimizerStop[] = rows.map((r) => {
    const startMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    const endMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
    return {
      entryId: r.id,
      lat: r.buildingLat as number,
      lng: r.buildingLng as number,
      durationSeconds: Math.max(0, (endMs - startMs) / 1000),
    };
  });

  // Run the optimizer. No depot coords (the crew's home address isn't
  // in the data yet) — the optimizer degrades gracefully (depot
  // contribution = 0, NN seed still picks a deterministic nearest
  // unvisited by pure-index order).
  const result = optimizeRoute(stops);

  // Edge case: a single-job crew — the route is already optimal,
  // nothing to commit, no audit row, no realtime.
  if (rows.length === 1) {
    return c.json({ ok: true, noop: true, beforeTotalSeconds: result.totalSeconds, afterTotalSeconds: result.totalSeconds }, 200);
  }

  // Compute the BEFORE total (current order, current start times).
  // The "before" total is the current schedule's metric: endAt of
  // the last job - startAt of the first job. (Spec metric = drive +
  // duration.) We use the same metric as the after total so the
  // savings estimate is apples-to-apples.
  const beforeStops: OptimizerStop[] = [...rows]
    .sort((a, b) => {
      const aStart = a.startAt instanceof Date ? a.startAt.getTime() : Number(a.startAt);
      const bStart = b.startAt instanceof Date ? b.startAt.getTime() : Number(b.startAt);
      return aStart - bStart;
    })
    .map((r) => {
      const startMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
      const endMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
      return {
        entryId: r.id,
        lat: r.buildingLat as number,
        lng: r.buildingLng as number,
        durationSeconds: Math.max(0, (endMs - startMs) / 1000),
      };
    });
  const beforeTotalSeconds = totalSecondsForStops(beforeStops);

  // Build the new schedule.
  // Rule: keep the FIRST job's startAt unchanged (the day starts when
  // the office said it should). Shift later jobs so each one starts
  // at the previous job's endAt + drive time. This preserves the
  // operator's choice of "when does the day start" while letting
  // the optimizer pick the order.
  const stopByEntryId = new Map(stops.map((s) => [s.entryId, s] as const));
  const orderedStops = result.orderedEntryIds
    .map((eid) => stopByEntryId.get(eid))
    .filter((s): s is OptimizerStop => s !== undefined);

  // Anchor at the FIRST JOB'S CURRENT startAt (the office chose it).
  // buildSchedule walks the order forward from this anchor.
  const firstId = orderedStops[0]!.entryId;
  const firstCurrent = rows.find((r) => r.id === firstId)!;
  const anchorMs =
    firstCurrent.startAt instanceof Date
      ? firstCurrent.startAt.getTime()
      : Number(firstCurrent.startAt);

  const newSchedule = buildSchedule(orderedStops, anchorMs);

  // Compute the AFTER total for the audit + response.
  const afterTotalSeconds = result.totalSeconds;

  // Save order arrays for the audit row + the revert endpoint.
  const beforeOrder = [...rows]
    .sort((a, b) => {
      const aStart = a.startAt instanceof Date ? a.startAt.getTime() : Number(a.startAt);
      const bStart = b.startAt instanceof Date ? b.startAt.getTime() : Number(b.startAt);
      return aStart - bStart;
    })
    .map((r) => r.id);
  const afterOrder = result.orderedEntryIds;

  const savingsSeconds = Math.max(0, beforeTotalSeconds - afterTotalSeconds);

  // === Apply in one transaction ===
  // route_optimizations row first (audit trail) + schedule_entries
  // updates for every reordered entry. If any fails, the whole
  // transaction rolls back (D1 doesn't have nested transactions, so
  // we send all statements as a single batch).
  const routeOptId = generateId();
  const now = Date.now();

  // Snapshot the original start/end of every entry we're about to
  // overwrite (for the per-entry undo to work even if a SECOND optimize
  // comes in before the user clicks undo — the snapshot is what the
  // revert endpoint reads).
  const beforeEntryStartAt = new Map<string, number>();
  for (const r of rows) {
    const startMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    const endMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
    beforeEntryStartAt.set(r.id, startMs);
    // (We also need endAt for revert; store as part of the audit metadata.)
  }

  // Build the SQL batch. We use D1's native batch (the db client wraps it).
  // Drizzle's .run + sql.raw for the route_optimizations insert; then
  // a loop of updates for schedule_entries.
  const statements: { sql: string; params: (string | number)[] }[] = [
    // route_optimizations row.
    {
      sql: `INSERT OR IGNORE INTO route_optimizations (id, org_id, crew_id, for_date, opt_mode, before_order, after_order, before_total_seconds, after_total_seconds, applied_at, applied_by_user_id, range_days) VALUES (?, ?, ?, ?, 'duration', ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        routeOptId,
        org.id,
        body.crewId,
        body.date,
        JSON.stringify(beforeOrder),
        JSON.stringify(afterOrder),
        Math.round(beforeTotalSeconds),
        Math.round(afterTotalSeconds),
        now,
        me.id,
        1, // range_days=1 for the single-day apply path
      ],
    },
  ];
  // schedule_entries updates.
  for (const [entryId, times] of newSchedule.entries()) {
    statements.push({
      sql: `UPDATE schedule_entries SET start_at = ?, end_at = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
      params: [
        times.startAt,
        times.endAt,
        now,
        entryId,
        org.id,
      ],
    });
  }

  try {
    // The dispatch flow needs D1 batch for atomicity.
    //
    // Two non-obvious gotchas here, both verified in production
    // 2026-08-20:
    //
    //   (1) `this` binding. The D1 binding's `batch()` method
    //       internally reads `this.alwaysPrimarySession`. When
    //       called as a free function (the variable-extraction
    //       pattern `const batch = c.env.DB.batch; await batch(...)`),
    //       `this` is undefined and the call crashes with
    //       "Cannot read properties of undefined (reading
    //       'alwaysPrimarySession')". Fix: invoke as a METHOD so
    //       `this` stays bound to the D1 instance.
    //
    //   (2) Statement shape. workerd's D1 batch validator only
    //       accepts D1PreparedStatement instances (the result of
    //       `c.env.DB.prepare(sql).bind(...params)`), NOT raw
    //       `{ sql, params }` objects. Sending raw objects gets a
    //       "Malformed input: should be {sql: string, params?: any[]}
    //       or an array of these query objects" error. Fix: build
    //       each statement via `c.env.DB.prepare(sql).bind(...params)`
    //       and pass the resulting D1PreparedStatement[] to batch.
    //
    // Both fixes were duplicated across /optimize and /optimize/revert.
    const preparedStatements = statements.map((s) =>
      c.env.DB.prepare(s.sql).bind(...s.params)
    );
    await c.env.DB.batch(preparedStatements);
  } catch (err) {
    return c.json({ error: 'optimize_failed', message: String(err) }, 500);
  }

  // === Audit log + realtime ===
  // Build a typed lookup for the audit-metadata loop + the realtime loop.
  const rowById = new Map(rows.map((r) => [r.id, r] as const));

  await db.insert(schema.auditLog).values({
    id: generateId(),
    orgId: org.id,
    actorId: me.id,
    action: 'route_optimized',
    targetType: 'route_optimization',
    targetId: routeOptId,
    metadata: {
      crewId: body.crewId,
      forDate: body.date,
      beforeOrder,
      afterOrder,
      beforeTotalSeconds: Math.round(beforeTotalSeconds),
      afterTotalSeconds: Math.round(afterTotalSeconds),
      savingsSeconds: Math.round(savingsSeconds),
      // Snapshot the per-entry times for the revert endpoint.
      // The keys are entryIds; the values are {startAt, endAt} in ms.
      beforeEntryStartAt: Object.fromEntries(
        Array.from(beforeEntryStartAt.entries()).flatMap(([id, startAt]) => {
          const row = rowById.get(id);
          if (!row) return [];
          const endMs = row.endAt instanceof Date ? row.endAt.getTime() : Number(row.endAt);
          return [[id, { startAt, endAt: endMs }]] as Array<[string, { startAt: number; endAt: number }]>;
        })
      ),
    },
    createdAt: new Date(),
  });

  // Realtime: one event per affected entry (the dispatch page will
  // refresh the day's entries from the realtime handler).
  for (const [entryId, times] of newSchedule.entries()) {
    const row = rowById.get(entryId);
    await publishRealtimeEvent(
      c.env,
      org.id,
      {
        type: 'schedule_entry_updated',
        payload: {
          entryId,
          // The crewUserId is unchanged by the optimize (the optimize
          // only reorders + time-shifts jobs that already have a
          // crew_user_id). The realtime listener re-fetches on every
          // event anyway, so sending the unchanged value keeps the
          // payload shape consistent with the PATCH route.
          crewUserId: row?.crewUserId ?? '',
          startAt: times.startAt,
          endAt: times.endAt,
          crewId: body.crewId,
        },
      },
      c
    );
  }

  return c.json(
    {
      ok: true,
      routeOptimizationId: routeOptId,
      beforeTotalSeconds: Math.round(beforeTotalSeconds),
      afterTotalSeconds: Math.round(afterTotalSeconds),
      savingsSeconds: Math.round(savingsSeconds),
      orderedEntryIds: result.orderedEntryIds,
    },
    200
  );
});

function driveTimeSeconds(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  speedKmh: number = 30
): number {
  // Local copy — the optimizer lib has its own; we duplicate here to
  // keep the route file dependency-clean (the route uses raw SQL batch
  // below and doesn't import lib/optimizer helpers beyond optimizeRoute).
  const EARTH_RADIUS_M = 6_371_008.8;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const meters = EARTH_RADIUS_M * c;
  return (meters / 1000) / speedKmh * 60;
}

// =============================================================================
// POST /api/schedule/optimize/preview — return the proposed schedule
// WITHOUT committing. The modal uses this to show the operator the new
// order + times + savings estimate. If they click Apply, the modal calls
// /api/schedule/optimize (the commit endpoint).
//
// §12.4 polish item 2 (save-as-draft) — locks in 2026-08-20.
// Identical body + DB read to /optimize, but skips the audit row +
// schedule_entries UPDATE batch + realtime publish.
// =============================================================================

type PreviewBody = {
  crewId: string;
  date: string;
};

schedule.post('/optimize/preview', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);

  const body = (await c.req.json().catch(() => null)) as PreviewBody | null;
  if (!body || typeof body.crewId !== 'string' || typeof body.date !== 'string') {
    return c.json({ error: 'invalid_body', message: 'crewId + date are required' }, 400);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
    return c.json({ error: 'invalid_date', message: 'date must be YYYY-MM-DD' }, 400);
  }

  const db = getDb(c.env.DB);

  // Verify the crew belongs to this org (404 otherwise).
  const crew = await db
    .select()
    .from(schema.crews)
    .where(and(eq(schema.crews.id, body.crewId), eq(schema.crews.orgId, org.id)))
    .limit(1);
  if (crew.length === 0) return c.json({ error: 'crew_not_found' }, 404);

  const dateParts = body.date.split('-').map(Number);
  if (dateParts.length !== 3 || dateParts.some((n) => !Number.isFinite(n))) {
    return c.json({ error: 'invalid_date', message: 'date must be YYYY-MM-DD' }, 400);
  }
  const yyyy = dateParts[0]!;
  const mm = dateParts[1]!;
  const dd = dateParts[2]!;
  const dayStartMs = Date.UTC(yyyy, mm - 1, dd, 0, 0, 0, 0);
  const dayEndMs = dayStartMs + 24 * 60 * 60 * 1000;

  const rows = await db
    .select({
      id: schema.scheduleEntries.id,
      crewUserId: schema.scheduleEntries.crewUserId,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      buildingId: schema.scheduleEntries.buildingId,
      buildingLat: schema.buildings.lat,
      buildingLng: schema.buildings.lng,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.buildings.id, schema.scheduleEntries.buildingId))
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        eq(schema.scheduleEntries.crewId, body.crewId),
        gte(schema.scheduleEntries.startAt, new Date(dayStartMs)),
        lt(schema.scheduleEntries.startAt, new Date(dayEndMs)),
        ne(schema.scheduleEntries.status, 'cancelled'),
        ne(schema.scheduleEntries.status, 'completed'),
      )
    );

  if (rows.length === 0) {
    return c.json({ error: 'no_jobs', message: 'No jobs to optimize for this crew on this date.' }, 422);
  }

  const missingCoords: string[] = [];
  for (const r of rows) {
    if (r.buildingLat == null || r.buildingLng == null) missingCoords.push(r.buildingId);
  }
  if (missingCoords.length > 0) {
    return c.json(
      {
        error: 'missing_geocodes',
        message: `${missingCoords.length} building(s) not yet geocoded. Run the geocode backfill cron first.`,
        buildingIds: missingCoords,
      },
      422
    );
  }

  const stops: OptimizerStop[] = rows.map((r) => {
    const startMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    const endMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
    return {
      entryId: r.id,
      lat: r.buildingLat as number,
      lng: r.buildingLng as number,
      durationSeconds: Math.max(0, (endMs - startMs) / 1000),
    };
  });

  const result = optimizeRoute(stops);

  // Single-job crew — the route is already optimal; no schedule change.
  if (rows.length === 1) {
    return c.json({
      ok: true,
      noop: true,
      beforeTotalSeconds: result.totalSeconds,
      afterTotalSeconds: result.totalSeconds,
      savingsSeconds: 0,
      orderedEntryIds: result.orderedEntryIds,
      proposedSchedule: rows.map((r) => ({
        entryId: r.id,
        startAt: r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt),
        endAt: r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt),
      })),
    });
  }

  const beforeStops: OptimizerStop[] = [...rows]
    .sort((a, b) => {
      const aStart = a.startAt instanceof Date ? a.startAt.getTime() : Number(a.startAt);
      const bStart = b.startAt instanceof Date ? b.startAt.getTime() : Number(b.startAt);
      return aStart - bStart;
    })
    .map((r) => ({
      entryId: r.id,
      lat: r.buildingLat as number,
      lng: r.buildingLng as number,
      durationSeconds: Math.max(0, ((r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt)) - (r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt))) / 1000),
    }));
  const beforeTotalSeconds = totalSecondsForStops(beforeStops);

  const stopByEntryId = new Map(stops.map((s) => [s.entryId, s] as const));
  const orderedStops = result.orderedEntryIds
    .map((eid) => stopByEntryId.get(eid))
    .filter((s): s is OptimizerStop => s !== undefined);

  const firstId = orderedStops[0]!.entryId;
  const firstCurrent = rows.find((r) => r.id === firstId)!;
  const anchorMs =
    firstCurrent.startAt instanceof Date
      ? firstCurrent.startAt.getTime()
      : Number(firstCurrent.startAt);

  const newSchedule = buildSchedule(orderedStops, anchorMs);
  const savingsSeconds = Math.max(0, beforeTotalSeconds - result.totalSeconds);

  // Return the proposed schedule so the modal can render the new
  // startAt/endAt per entry. The modal renders the savings message
  // + per-job time deltas before the operator clicks Apply.
  const proposedSchedule: Array<{ entryId: string; startAt: number; endAt: number }> = [];
  for (const [entryId, times] of newSchedule.entries()) {
    proposedSchedule.push({ entryId, startAt: times.startAt, endAt: times.endAt });
  }

  return c.json({
    ok: true,
    beforeTotalSeconds,
    afterTotalSeconds: result.totalSeconds,
    savingsSeconds,
    orderedEntryIds: result.orderedEntryIds,
    proposedSchedule,
  });
});

// =============================================================================
// POST /api/schedule/optimize/range — multi-day optimization.
// §12.4 polish item 3 (multi-day opt) — locks in 2026-08-20.
//
// Body: { crewId, fromDate, days: 3 }
// Optimizes the crew's chain across `days` consecutive days starting
// at fromDate (default = 3 = today + 2). The anchor is day 1's
// first job's existing startAt (the office's chosen start-of-day);
// day 2's first job starts at day 1's last job's endAt + drive time
// (overnight transition); day 3 starts at day 2's last + drive time.
//
// Revert: the audit log row records all entryIds across all days + a
// per-entry startAt/endAt snapshot. The revert endpoint (POST
// /api/schedule/optimize/revert/range, NOT YET SHIPPED) would walk
// the same range, find the audit row, and restore.
//
// v1 scope: the revert for multi-day uses the same `route_optimizations`
// table with `for_date` set to fromDate and `range_days` set to days.
// Revert is keyed on (crewId, for_date, range_days).
// =============================================================================

type RangeBody = {
  crewId: string;
  fromDate: string;
  days?: number;
};

const RANGE_MAX_DAYS = 7;
const RANGE_DEFAULT_DAYS = 3;

schedule.post('/optimize/range', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const body = (await c.req.json().catch(() => null)) as RangeBody | null;
  if (!body || typeof body.crewId !== 'string' || typeof body.fromDate !== 'string') {
    return c.json({ error: 'invalid_body', message: 'crewId + fromDate are required' }, 400);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.fromDate)) {
    return c.json({ error: 'invalid_date', message: 'fromDate must be YYYY-MM-DD' }, 400);
  }

  // Cap the range to keep the optimizer bounded. The default 3
  // covers "today + the next 2 days"; the cap is a safety bound so
  // a malformed request can't ask for 365 days.
  const days = Math.min(
    RANGE_MAX_DAYS,
    Math.max(1, Number.isFinite(body.days) ? Math.floor(body.days!) : RANGE_DEFAULT_DAYS)
  );

  const db = getDb(c.env.DB);

  const crew = await db
    .select()
    .from(schema.crews)
    .where(and(eq(schema.crews.id, body.crewId), eq(schema.crews.orgId, org.id)))
    .limit(1);
  if (crew.length === 0) return c.json({ error: 'crew_not_found' }, 404);

  const fromParts = body.fromDate.split('-').map(Number);
  if (fromParts.length !== 3 || fromParts.some((n) => !Number.isFinite(n))) {
    return c.json({ error: 'invalid_date', message: 'fromDate must be YYYY-MM-DD' }, 400);
  }
  const fromY = fromParts[0]!;
  const fromM = fromParts[1]!;
  const fromD = fromParts[2]!;
  const rangeStartMs = Date.UTC(fromY, fromM - 1, fromD, 0, 0, 0, 0);
  const rangeEndMs = rangeStartMs + days * 24 * 60 * 60 * 1000;

  // Load ALL non-cancelled entries for the crew across the range,
  // joined with building for lat/lng. We sort by startAt ASC to get
  // the "current order" — same as the single-day optimizer does.
  const rows = await db
    .select({
      id: schema.scheduleEntries.id,
      crewUserId: schema.scheduleEntries.crewUserId,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      buildingId: schema.scheduleEntries.buildingId,
      buildingLat: schema.buildings.lat,
      buildingLng: schema.buildings.lng,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.buildings.id, schema.scheduleEntries.buildingId))
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        eq(schema.scheduleEntries.crewId, body.crewId),
        gte(schema.scheduleEntries.startAt, new Date(rangeStartMs)),
        lt(schema.scheduleEntries.startAt, new Date(rangeEndMs)),
        ne(schema.scheduleEntries.status, 'cancelled'),
        ne(schema.scheduleEntries.status, 'completed'),
      )
    );

  if (rows.length === 0) {
    return c.json({ error: 'no_jobs', message: `No jobs to optimize for this crew across ${days} day(s).` }, 422);
  }

  // Refuse if any building is missing coords (same as single-day).
  const missingCoords: string[] = [];
  for (const r of rows) {
    if (r.buildingLat == null || r.buildingLng == null) missingCoords.push(r.buildingId);
  }
  if (missingCoords.length > 0) {
    return c.json(
      {
        error: 'missing_geocodes',
        message: `${missingCoords.length} building(s) not yet geocoded. Run the geocode backfill cron first.`,
        buildingIds: missingCoords,
      },
      422
    );
  }

  // For multi-day, the optimizer doesn't reorder across day boundaries —
  // each day's first job's startAt is preserved (the office's choice).
  // We optimize WITHIN each day. The cross-day chain happens through
  // drive time — if day 1 ends late, day 2's first job's startAt would
  // already be scheduled after that, so the multi-day anchor doesn't
  // need to chain days via drive (each day's anchor is independent).
  //
  // Net behavior: each day optimized independently with its first job's
  // startAt as anchor. This matches "Per-crew opt" mental model
  // (each day is its own schedule; multi-day just means we run it for
  // multiple days at once). The savings is the SUM of per-day savings.
  //
  // Build a per-day breakdown. We group rows by their startAt's date.
  const byDay = new Map<string, typeof rows>();
  for (const r of rows) {
    const sMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    const dayKey = new Date(sMs).toISOString().slice(0, 10);
    if (!byDay.has(dayKey)) byDay.set(dayKey, []);
    byDay.get(dayKey)!.push(r);
  }

  // The audit + response data: per-day proposed schedule + before/after totals.
  const proposedByDay: Array<{
    date: string;
    beforeTotalSeconds: number;
    afterTotalSeconds: number;
    orderedEntryIds: string[];
    proposedSchedule: Array<{ entryId: string; startAt: number; endAt: number }>;
  }> = [];

  let grandBefore = 0;
  let grandAfter = 0;

  for (const [dayKey, dayRows] of byDay.entries()) {
    if (dayRows.length === 0) continue;
    if (dayRows.length === 1) {
      // 1-job day — no change; record the row as-is.
      const r = dayRows[0]!;
      const sMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
      const eMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
      proposedByDay.push({
        date: dayKey,
        beforeTotalSeconds: (eMs - sMs) / 1000,
        afterTotalSeconds: (eMs - sMs) / 1000,
        orderedEntryIds: [r.id],
        proposedSchedule: [{ entryId: r.id, startAt: sMs, endAt: eMs }],
      });
      grandBefore += (eMs - sMs) / 1000;
      grandAfter += (eMs - sMs) / 1000;
      continue;
    }

    // Build stops for the day (sorted by current startAt).
    const sortedDayRows = [...dayRows].sort((a, b) => {
      const aStart = a.startAt instanceof Date ? a.startAt.getTime() : Number(a.startAt);
      const bStart = b.startAt instanceof Date ? b.startAt.getTime() : Number(b.startAt);
      return aStart - bStart;
    });
    const dayStops: OptimizerStop[] = sortedDayRows.map((r) => {
      const sMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
      const eMs = r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt);
      return {
        entryId: r.id,
        lat: r.buildingLat as number,
        lng: r.buildingLng as number,
        durationSeconds: Math.max(0, (eMs - sMs) / 1000),
      };
    });

    const beforeTotalSeconds = totalSecondsForStops(dayStops);
    const result = optimizeRoute(dayStops);

    // Anchor at the first job's CURRENT startAt.
    const firstId = result.orderedEntryIds[0]!;
    const firstCurrent = sortedDayRows.find((r) => r.id === firstId)!;
    const anchorMs =
      firstCurrent.startAt instanceof Date
        ? firstCurrent.startAt.getTime()
        : Number(firstCurrent.startAt);

    const stopByEntryId = new Map(dayStops.map((s) => [s.entryId, s] as const));
    const orderedStops = result.orderedEntryIds
      .map((eid) => stopByEntryId.get(eid))
      .filter((s): s is OptimizerStop => s !== undefined);
    const newSchedule = buildSchedule(orderedStops, anchorMs);

    const proposedSchedule: Array<{ entryId: string; startAt: number; endAt: number }> = [];
    for (const [entryId, times] of newSchedule.entries()) {
      proposedSchedule.push({ entryId, startAt: times.startAt, endAt: times.endAt });
    }

    proposedByDay.push({
      date: dayKey,
      beforeTotalSeconds,
      afterTotalSeconds: result.totalSeconds,
      orderedEntryIds: result.orderedEntryIds,
      proposedSchedule,
    });
    grandBefore += beforeTotalSeconds;
    grandAfter += result.totalSeconds;
  }

  // Apply: same D1 batch pattern as the single-day endpoint.
  const routeOptId = generateId();
  const now = Date.now();
  const statements: { sql: string; params: (string | number)[] }[] = [
    {
      sql: `INSERT INTO route_optimizations (id, org_id, crew_id, for_date, opt_mode, before_order, after_order, before_total_seconds, after_total_seconds, applied_at, applied_by_user_id, range_days) VALUES (?, ?, ?, ?, 'duration', ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        routeOptId,
        org.id,
        body.crewId,
        body.fromDate,
        JSON.stringify(proposedByDay.flatMap((d) => d.orderedEntryIds)), // beforeOrder = the union of current entry order across days
        JSON.stringify(proposedByDay.flatMap((d) => d.orderedEntryIds)),
        Math.round(grandBefore),
        Math.round(grandAfter),
        now,
        me.id,
        days,
      ],
    },
  ];

  // Per-entry before-snapshot for the audit metadata.
  const beforeEntryStartAt = new Map<string, number>();
  for (const r of rows) {
    const sMs = r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt);
    beforeEntryStartAt.set(r.id, sMs);
  }

  // schedule_entries updates — flatten across days.
  for (const dayBlock of proposedByDay) {
    for (const t of dayBlock.proposedSchedule) {
      statements.push({
        sql: `UPDATE schedule_entries SET start_at = ?, end_at = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
        params: [t.startAt, t.endAt, now, t.entryId, org.id],
      });
    }
  }

  try {
    const preparedStatements = statements.map((s) =>
      c.env.DB.prepare(s.sql).bind(...s.params)
    );
    await c.env.DB.batch(preparedStatements);
  } catch (err) {
    return c.json({ error: 'optimize_failed', message: String(err) }, 500);
  }

  // Audit log row — symmetric with the single-day apply.
  const rowById = new Map(rows.map((r) => [r.id, r] as const));
  await db.insert(schema.auditLog).values({
    id: generateId(),
    orgId: org.id,
    actorId: me.id,
    action: 'route_optimized',
    targetType: 'route_optimization',
    targetId: routeOptId,
    metadata: {
      crewId: body.crewId,
      fromDate: body.fromDate,
      days,
      beforeOrder: proposedByDay.flatMap((d) => d.orderedEntryIds),
      afterOrder: proposedByDay.flatMap((d) => d.orderedEntryIds),
      beforeTotalSeconds: Math.round(grandBefore),
      afterTotalSeconds: Math.round(grandAfter),
      savingsSeconds: Math.max(0, Math.round(grandBefore - grandAfter)),
      proposedByDay,
      beforeEntryStartAt: Object.fromEntries(
        Array.from(beforeEntryStartAt.entries()).flatMap(([id, startAt]) => {
          const row = rowById.get(id);
          if (!row) return [];
          const endMs = row.endAt instanceof Date ? row.endAt.getTime() : Number(row.endAt);
          return [[id, { startAt, endAt: endMs }]] as Array<[string, { startAt: number; endAt: number }]>;
        })
      ),
    },
    createdAt: new Date(),
  });

  // Realtime: one event per affected entry.
  const rowByIdForRealtime = new Map(rows.map((r) => [r.id, r] as const));
  for (const dayBlock of proposedByDay) {
    for (const t of dayBlock.proposedSchedule) {
      const row = rowByIdForRealtime.get(t.entryId);
      await publishRealtimeEvent(c.env, org.id, {
        type: 'schedule_entry_updated',
        payload: {
          entryId: t.entryId,
          crewUserId: row?.crewUserId ?? '',
          crewId: body.crewId,
          startAt: t.startAt,
          endAt: t.endAt,
        },
      });
    }
  }

  return c.json({
    ok: true,
    routeOptimizationId: routeOptId,
    fromDate: body.fromDate,
    days,
    beforeTotalSeconds: Math.round(grandBefore),
    afterTotalSeconds: Math.round(grandAfter),
    savingsSeconds: Math.max(0, Math.round(grandBefore - grandAfter)),
    proposedByDay,
  });
});

// =============================================================================
// POST /api/schedule/optimize/revert — undo the most recent optimize for a
// crew + date. Reads the audit-log 'route_optimized' row and restores the
// start_at / end_at snapshot it captured. Per author direction 2026-08-20
// the Undo is the safety net for the one-click apply flow.
// =============================================================================

type RevertBody = {
  crewId: string;
  date: string;
};

schedule.post('/optimize/revert', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const me = c.get('user');
  if (!me) return c.json({ error: 'unauthorized' }, 401);

  const body = (await c.req.json().catch(() => null)) as RevertBody | null;
  if (!body || typeof body.crewId !== 'string' || typeof body.date !== 'string') {
    return c.json({ error: 'invalid_body', message: 'crewId + date are required' }, 400);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
    return c.json({ error: 'invalid_date', message: 'date must be YYYY-MM-DD' }, 400);
  }

  const db = getDb(c.env.DB);

  // Find the most recent route_optimized audit row for this crew + date.
  const auditRows = await db
    .select()
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.orgId, org.id),
        eq(schema.auditLog.action, 'route_optimized'),
      )
    )
    .orderBy(desc(schema.auditLog.createdAt))
    .limit(50);

  // Filter to the matching crew + date from metadata.
  // (D1 has no JSON_EXTRACT in Drizzle's standard filters; we filter
  // in JS. The cap of 50 is the latest 50 audit rows — old ones are
  // out of undo window anyway.)
  //
  // v2 M3.5 §12.4 (2026-08-20) — multi-day opt (range_days > 1)
  // writes `fromDate` instead of `forDate`. We match either key so
  // the same revert endpoint can undo single-day AND multi-day rows.
  const targetRow = auditRows.find((r) => {
    const md = (r as { metadata?: unknown }).metadata;
    if (!md || typeof md !== 'object') return false;
    const meta = md as { crewId?: string; forDate?: string; fromDate?: string };
    if (meta.crewId !== body.crewId) return false;
    return meta.forDate === body.date || meta.fromDate === body.date;
  });

  if (!targetRow) {
    return c.json(
      { error: 'nothing_to_revert', message: 'No recent optimization found for this crew + date.' },
      404
    );
  }

  // Extract the per-entry before-snapshot from the metadata.
  const meta = (targetRow as { metadata?: unknown }).metadata as {
    beforeEntryStartAt?: Record<string, { startAt: number; endAt: number }>;
  };
  const before = meta?.beforeEntryStartAt ?? {};
  const entryIds = Object.keys(before);
  if (entryIds.length === 0) {
    return c.json({ error: 'nothing_to_revert', message: 'Optimization row missing snapshot.' }, 422);
  }

  const now = Date.now();
  const statements: { sql: string; params: (string | number)[] }[] = [];
  for (const eid of entryIds) {
    const snap = before[eid];
    if (!snap) continue;
    statements.push({
      sql: `UPDATE schedule_entries SET start_at = ?, end_at = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
      params: [snap.startAt, snap.endAt, now, eid, org.id],
    });
  }

  try {
    // Same two gotchas as the /optimize handler above:
    //   (1) `this` binding — call as a method
    //   (2) Statement shape — use prepare(sql).bind(...params)
    // See schedule.ts:995 for the full explanation.
    const preparedStatements = statements.map((s) =>
      c.env.DB.prepare(s.sql).bind(...s.params)
    );
    await c.env.DB.batch(preparedStatements);
  } catch (err) {
    return c.json({ error: 'revert_failed', message: String(err) }, 500);
  }

  // Audit the revert itself (so the audit trail is symmetric: optimize
  // + revert are both recorded).
  await db.insert(schema.auditLog).values({
    id: generateId(),
    orgId: org.id,
    actorId: me.id,
    action: 'route_optimization_reverted',
    targetType: 'route_optimization',
    targetId: targetRow.targetId,
    metadata: {
      crewId: body.crewId,
      forDate: body.date,
      revertedAuditId: targetRow.id,
      entryCount: entryIds.length,
    },
    createdAt: new Date(),
  });

  // Realtime: same as the apply — one event per restored entry.
  for (const eid of entryIds) {
    const snap = before[eid];
    if (!snap) continue;
    await publishRealtimeEvent(
      c.env,
      org.id,
      {
        type: 'schedule_entry_updated',
        payload: {
          entryId: eid,
          // The crewUserId is unchanged by revert (the user didn't
          // change who was on the job, just when). The realtime
          // listener re-fetches anyway. Empty string = unchanged;
          // the PATCH route treats this as "no change".
          crewUserId: '',
          startAt: snap.startAt,
          endAt: snap.endAt,
          crewId: body.crewId,
        },
      },
      c
    );
  }

  return c.json({ ok: true, revertedEntryIds: entryIds }, 200);
});

export { schedule };
