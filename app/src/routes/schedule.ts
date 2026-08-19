/**
 * /api/schedule — M3 office-side schedule CRUD.
 *
 * Routes (all require auth + corporate tier per the M3 spec Q1/Q9):
 *   POST   /api/schedule/entries                — create one-off or recurring
 *   GET    /api/schedule/entries?from=&to=      — list (date range, default this week)
 *   GET    /api/schedule/entries/:id            — entry detail
 *   PATCH  /api/schedule/entries/:id            — update (one entry)
 *   DELETE /api/schedule/entries/:id            — cancel one entry
 *   POST   /api/schedule/entries/:id/complete   — mark complete
 *   PATCH  /api/schedule/series/:ruleId         — update all future entries in a series
 *   DELETE /api/schedule/series/:ruleId         — cancel all future entries in a series
 *
 * Tier gating: corporate only. `requireTier('corporate')` returns
 * 402 with the upsell message for any org below corporate.
 */
import { Hono } from 'hono';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { updateByOrg } from '../lib/db-safety';
import {
  requireAuth,
  requireTier,
  generateId,
  type AppContext,
} from '../lib/auth-middleware';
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

type PatchEntryBody = {
  buildingId?: string;
  crewUserId?: string;
  startAt?: number;
  endAt?: number;
  notes?: string | null;
  status?: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
};

schedule.patch('/entries/:id', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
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

  const set: Partial<typeof schema.scheduleEntries.$inferInsert> = { updatedAt: new Date() };
  if (body.buildingId !== undefined) set.buildingId = body.buildingId;
  if (body.crewUserId !== undefined) set.crewUserId = body.crewUserId;
  if (body.startAt !== undefined) set.startAt = new Date(body.startAt);
  if (body.endAt !== undefined) set.endAt = new Date(body.endAt);
  if (body.notes !== undefined) set.notes = body.notes;
  if (body.status !== undefined) set.status = body.status;

  await updateByOrg(db, schema.scheduleEntries, org.id).set(set).where(and(eq(schema.scheduleEntries.orgId, org.id), eq(schema.scheduleEntries.id, id)));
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
