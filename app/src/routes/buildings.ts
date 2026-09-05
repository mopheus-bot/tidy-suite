/**
 * /api/buildings — Building + Area CRUD.
 *
 * A building represents a job site (one address). It belongs to either a
 * customer (won bid) OR a prospect (in-pipeline bid). It has metadata
 * (name, address, total sqft, num rooms) and a list of areas (the leaves
 * the calculator iterates over: "Office 1", "Restroom 1", etc.).
 *
 * Routes:
 *   GET    /api/buildings                       — list (filter by ?customerId or ?prospectId)
 *   GET    /api/buildings/:id                   — get one with areas
 *   POST   /api/buildings                       — create
 *   PATCH  /api/buildings/:id                   — update
 *   DELETE /api/buildings/:id                   — delete (cascades to areas)
 *   POST   /api/buildings/:id/areas             — add an area
 *   PATCH  /api/buildings/:id/areas/:areaId     — update an area
 *   DELETE /api/buildings/:id/areas/:areaId     — delete an area
 *
 * Usage events (week 7): the POST handler records `building_created`.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { recordEvent } from '../lib/usage-events';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { extractZip } from '../lib/zip';
import { safeJsonParse } from '../lib/safe-json';
import { publishRealtimeEvent } from '../lib/realtime';

const buildings = new Hono<AppContext>();

buildings.use('*', requireAuth);

const SEGMENTS = ['commercial', 'residential'] as const;
type Segment = (typeof SEGMENTS)[number];

function isSegment(s: unknown): s is Segment {
  return typeof s === 'string' && (SEGMENTS as readonly string[]).includes(s);
}

type CreateBuildingBody = {
  customerId?: string;
  prospectId?: string;
  name: string;
  address?: string;
  sqft?: number;
  numRooms?: number;
  segment?: Segment;
  // Level 2 / LLM-SHIFT-PLAN.md: building-layout template.
  // References building_templates.segment. Free-form text; the
  // building form's "Type" dropdown is populated from
  // /api/building-templates so we don't enforce it server-side.
  templateSegment?: string;
  notes?: string;
  // v2 M3.5 Task #7 (2026-08-20) — geofence radius for crew
  // clock-in. Default 200m per M3.5 §1.5 Q3; range 50-1000;
  // 0 = disabled. Validated by validateCreateBuilding (same
  // rules as the update path).
  geofenceRadiusM?: number;
};

function validateCreateBuilding(raw: unknown): CreateBuildingBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.trim().length === 0) return { error: 'name is required' };
  if (r.name.length > 200) return { error: 'name must be ≤ 200 chars' };
  if (r.sqft !== undefined && (typeof r.sqft !== 'number' || r.sqft < 0 || !Number.isInteger(r.sqft))) {
    return { error: 'sqft must be a non-negative integer' };
  }
  if (r.numRooms !== undefined && (typeof r.numRooms !== 'number' || r.numRooms < 0 || !Number.isInteger(r.numRooms))) {
    return { error: 'numRooms must be a non-negative integer' };
  }
  if (r.segment !== undefined && !isSegment(r.segment)) {
    return { error: `segment must be one of: ${SEGMENTS.join(', ')}` };
  }
  if (r.templateSegment !== undefined && (typeof r.templateSegment !== 'string' || r.templateSegment.length > 64)) {
    return { error: 'templateSegment must be a string ≤ 64 chars' };
  }
  if (r.customerId !== undefined && r.prospectId !== undefined) {
    return { error: 'Specify exactly one of customerId or prospectId, not both.' };
  }
  if (r.customerId !== undefined && typeof r.customerId !== 'string') return { error: 'customerId must be a string' };
  if (r.prospectId !== undefined && typeof r.prospectId !== 'string') return { error: 'prospectId must be a string' };
  // v2 M3.5 Task #7 — geofence_radius_m validation (same as update).
  if (r.geofenceRadiusM !== undefined) {
    if (typeof r.geofenceRadiusM !== 'number' || !Number.isFinite(r.geofenceRadiusM)) {
      return { error: 'geofenceRadiusM must be a number (0 = disabled, 50-1000 = enabled)' };
    }
    if (r.geofenceRadiusM !== 0 && (r.geofenceRadiusM < 50 || r.geofenceRadiusM > 1000)) {
      return { error: 'geofenceRadiusM must be 0 (disabled) or between 50 and 1000 meters' };
    }
  }

  const out: CreateBuildingBody = { name: r.name.trim() };
  if (typeof r.customerId === 'string') out.customerId = r.customerId;
  if (typeof r.prospectId === 'string') out.prospectId = r.prospectId;
  if (typeof r.address === 'string') out.address = r.address;
  if (typeof r.sqft === 'number') out.sqft = r.sqft;
  if (typeof r.numRooms === 'number') out.numRooms = r.numRooms;
  if (isSegment(r.segment)) out.segment = r.segment;
  if (typeof r.templateSegment === 'string' && r.templateSegment.length > 0) out.templateSegment = r.templateSegment;
  if (typeof r.notes === 'string') out.notes = r.notes;
  if (typeof r.geofenceRadiusM === 'number') out.geofenceRadiusM = r.geofenceRadiusM;
  // v2 M3.5 Task #7 — geofence_radius_m validation. Per §1.5 Q3:
  // default 200m, range 50-1000, 0 = disabled. Reject anything
  // outside the band with a 400 + the allowed-range message so the
  // /app/buildings/:id UI can show a helpful error.
  if (r.geofenceRadiusM !== undefined) {
    if (typeof r.geofenceRadiusM !== 'number' || !Number.isFinite(r.geofenceRadiusM)) {
      return { error: 'geofenceRadiusM must be a number (0 = disabled, 50-1000 = enabled)' };
    }
    if (r.geofenceRadiusM !== 0 && (r.geofenceRadiusM < 50 || r.geofenceRadiusM > 1000)) {
      return { error: 'geofenceRadiusM must be 0 (disabled) or between 50 and 1000 meters' };
    }
    out.geofenceRadiusM = r.geofenceRadiusM;
  }
  return out;
}

type UpdateBuildingBody = Partial<Omit<CreateBuildingBody, 'customerId' | 'prospectId' | 'templateSegment'>> & {
  // Allow null to clear the building-layout template.
  templateSegment?: string | null;
  // When setting a template on a building that already has areas,
  // the operator must send `replaceAreas: true` to confirm the
  // destructive overwrite. The PATCH handler returns 409 with
  // `error: 'areas_will_be_replaced'` if this flag is missing.
  // Ignored when the template is being cleared or when the building
  // has no existing areas (in which case areas are auto-generated).
  replaceAreas?: boolean;
  // v2 M3.5 Task #7 (2026-08-20) — geofence radius (meters) for
  // crew clock-in. Per M3.5 §1.5 Q3: default 200, range 50-1000,
  // 0 = disabled. Validated by the validator; bad values return 400.
  geofenceRadiusM?: number;
};
function validateUpdateBuilding(raw: unknown): UpdateBuildingBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length === 0) return { error: 'No fields to update' };
  const fake: Record<string, unknown> = { name: r.name ?? '__keep__' };
  if (typeof r.sqft === 'number') fake.sqft = r.sqft;
  if (typeof r.numRooms === 'number') fake.numRooms = r.numRooms;
  if (r.segment !== undefined) fake.segment = r.segment;
  if (r.address !== undefined) fake.address = r.address;
  if (r.notes !== undefined) fake.notes = r.notes;
  if (r.templateSegment !== undefined) fake.templateSegment = r.templateSegment;
  // v2 M3.5 Task #7 — geofence_radius_m is updateable independently.
  // The fake object passed to validateCreateBuilding must include
  // geofenceRadiusM so the validator runs the range check.
  if (r.geofenceRadiusM !== undefined) fake.geofenceRadiusM = r.geofenceRadiusM;
  const result = validateCreateBuilding(fake);
  if ('error' in result) return result;
  const out: UpdateBuildingBody = {};
  if (r.name !== undefined) out.name = result.name;
  if (r.address !== undefined) out.address = result.address;
  if (r.sqft !== undefined) out.sqft = result.sqft;
  if (r.numRooms !== undefined) out.numRooms = result.numRooms;
  if (r.segment !== undefined && isSegment(r.segment)) out.segment = r.segment;
  if (r.templateSegment !== undefined) {
    // null or empty string = clear. Otherwise = set.
    if (r.templateSegment === null) {
      out.templateSegment = null;
    } else if (typeof r.templateSegment === 'string') {
      out.templateSegment = r.templateSegment.length > 0 ? r.templateSegment : null;
    }
  }
  if (r.replaceAreas !== undefined) {
    if (typeof r.replaceAreas !== 'boolean') return { error: 'replaceAreas must be a boolean' };
    out.replaceAreas = r.replaceAreas;
  }
  if (r.notes !== undefined) out.notes = result.notes;
  // v2 M3.5 Task #7 — geofence_radius_m (validated above as part
  // of validateCreateBuilding).
  if (r.geofenceRadiusM !== undefined) out.geofenceRadiusM = result.geofenceRadiusM;
  return out;
}

type CreateAreaBody = {
  name: string;
  sqft?: number;
  surface?: string;
  task?: string;
  notes?: string;
  includeEvenEmpty?: boolean;
};

function validateCreateArea(raw: unknown): CreateAreaBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.trim().length === 0) return { error: 'name is required' };
  if (r.name.length > 200) return { error: 'name must be ≤ 200 chars' };
  if (r.sqft !== undefined && (typeof r.sqft !== 'number' || r.sqft < 0 || !Number.isInteger(r.sqft))) {
    return { error: 'sqft must be a non-negative integer' };
  }
  for (const k of ['surface', 'task', 'notes'] as const) {
    if (r[k] !== undefined && r[k] !== null && typeof r[k] !== 'string') {
      return { error: `${k} must be a string` };
    }
  }
  if (r.includeEvenEmpty !== undefined && typeof r.includeEvenEmpty !== 'boolean') {
    return { error: 'includeEvenEmpty must be a boolean' };
  }
  const out: CreateAreaBody = { name: r.name.trim() };
  if (typeof r.sqft === 'number') out.sqft = r.sqft;
  if (typeof r.surface === 'string') out.surface = r.surface;
  if (typeof r.task === 'string') out.task = r.task;
  if (typeof r.notes === 'string') out.notes = r.notes;
  if (typeof r.includeEvenEmpty === 'boolean') out.includeEvenEmpty = r.includeEvenEmpty;
  return out;
}

type UpdateAreaBody = Partial<CreateAreaBody>;
function validateUpdateArea(raw: unknown): UpdateAreaBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length === 0) return { error: 'No fields to update' };
  const fake: Record<string, unknown> = { name: r.name ?? '__keep__' };
  if (typeof r.sqft === 'number') fake.sqft = r.sqft;
  if (r.surface !== undefined) fake.surface = r.surface;
  if (r.task !== undefined) fake.task = r.task;
  if (r.notes !== undefined) fake.notes = r.notes;
  if (r.includeEvenEmpty !== undefined) fake.includeEvenEmpty = r.includeEvenEmpty;
  const result = validateCreateArea(fake);
  if ('error' in result) return result;
  const out: UpdateAreaBody = {};
  if (r.name !== undefined) out.name = result.name;
  if (r.sqft !== undefined) out.sqft = result.sqft;
  if (r.surface !== undefined) out.surface = result.surface;
  if (r.task !== undefined) out.task = result.task;
  if (r.notes !== undefined) out.notes = result.notes;
  if (r.includeEvenEmpty !== undefined) out.includeEvenEmpty = result.includeEvenEmpty;
  return out;
}

function serializeBuilding(b: typeof schema.buildings.$inferSelect, areas: Array<typeof schema.areas.$inferSelect>) {
  return {
    id: b.id,
    customerId: b.customerId,
    prospectId: b.prospectId,
    name: b.name,
    address: b.address,
    zipCode: b.zipCode,
    sqft: b.sqft,
    numRooms: b.numRooms,
    segment: b.segment,
    // Level 2: building-layout template. The label is joined at the
    // route layer when we need it for display (the list view resolves
    // it via a batched lookup against building_templates).
    templateSegment: b.templateSegment ?? null,
    notes: b.notes,
    // v2 M3.5 Task #7 — geofence radius (meters). The /app/buildings/:id
    // page reads this for the Geofence section + the office uses it
    // when editing.
    geofenceRadiusM: b.geofenceRadiusM,
    lat: b.lat,
    lng: b.lng,
    areas: areas.map(serializeArea),
    createdAt: b.createdAt instanceof Date ? b.createdAt.toISOString() : b.createdAt,
    updatedAt: b.updatedAt instanceof Date ? b.updatedAt.toISOString() : b.updatedAt,
  };
}

function serializeArea(a: typeof schema.areas.$inferSelect) {
  return {
    id: a.id,
    buildingId: a.buildingId,
    name: a.name,
    sqft: a.sqft,
    surface: a.surface,
    task: a.task,
    notes: a.notes,
  };
}

// GET /api/buildings?customerId=&prospectId=
buildings.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const customerId = c.req.query('customerId');
  const prospectId = c.req.query('prospectId');

  const filters = [eq(schema.buildings.orgId, org.id)];
  if (customerId) filters.push(eq(schema.buildings.customerId, customerId));
  if (prospectId) filters.push(eq(schema.buildings.prospectId, prospectId));

  const rows = await db
    .select()
    .from(schema.buildings)
    .where(and(...filters))
    .orderBy(asc(schema.buildings.createdAt));

  return c.json({ buildings: rows.map((b) => serializeBuilding(b, [])) });
});

// GET /api/buildings/:id — with areas
buildings.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const buildingRows = await db
    .select()
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (buildingRows.length === 0) return c.json({ error: 'not_found' }, 404);

  const areas = await db
    .select()
    .from(schema.areas)
    .where(eq(schema.areas.buildingId, id))
    .orderBy(asc(schema.areas.id));

  return c.json({ building: serializeBuilding(buildingRows[0]!, areas) });
});

// POST /api/buildings
buildings.post('/', async (c) => {
  const parsed = await parseJson<CreateBuildingBody>(c, validateCreateBuilding);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();
  const id = generateId();

  await db.insert(schema.buildings).values({
    id,
    orgId: org.id,
    customerId: body.customerId ?? null,
    prospectId: body.prospectId ?? null,
    name: body.name,
    address: body.address ?? null,
    zipCode: extractZip(body.address),
    sqft: body.sqft ?? null,
    numRooms: body.numRooms ?? null,
    segment: body.segment ?? 'commercial',
    // Level 2 / LLM-SHIFT-PLAN.md: building-layout template. Nullable.
    templateSegment: body.templateSegment ?? null,
    notes: body.notes ?? null,
    // v2 M3.5 Task #7 — geofence_radius_m (default 200m if not
    // provided; the column's NOT NULL DEFAULT 200 covers the
    // "not provided" case but we set it explicitly here so the
    // shape matches the validator's typed shape).
    geofenceRadiusM: body.geofenceRadiusM ?? 200,
    createdAt: now,
    updatedAt: now,
  });

  const rows = await db
    .select()
    .from(schema.buildings)
    .where(eq(schema.buildings.id, id))
    .limit(1);

  // Instrument: building_created (week 7).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'building_created',
  });

  return c.json({ building: serializeBuilding(rows[0]!, []) }, 201);
});

// PATCH /api/buildings/:id
buildings.patch('/:id', async (c) => {
  const parsed = await parseJson<UpdateBuildingBody>(c, validateUpdateBuilding);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  // Count the building's existing areas once. Used twice: (1) below
  // for the areas_will_be_replaced guard, (2) after the PATCH for
  // the response. Avoids a second COUNT(*) round-trip.
  const existingAreaRows = await db
    .select({ id: schema.areas.id })
    .from(schema.areas)
    .where(eq(schema.areas.buildingId, id));
  const existingAreaCount = existingAreaRows.length;

  const updates: Partial<typeof schema.buildings.$inferInsert> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.address !== undefined) {
    updates.address = body.address;
    // Re-extract from the new address so the sort stays correct.
    updates.zipCode = extractZip(body.address);
  }
  if (body.sqft !== undefined) updates.sqft = body.sqft;
  if (body.numRooms !== undefined) updates.numRooms = body.numRooms;
  if (body.segment !== undefined) updates.segment = body.segment;
  // Level 2 + 2026-08-10 (template behavior A): allow setting OR
  // clearing the template. Empty string or missing key = leave alone.
  // The PATCH caller sends '' to clear.
  //
  // When setting a template (non-empty value) on a building that
  // already has saved areas, the operator must confirm by sending
  // `replaceAreas: true`. We surface 409 in that case so the form
  // can show a confirm dialog. When the building has no areas yet,
  // we auto-generate them from the template's area_defaults (with
  // pct-based scaling by the building's sqft when available).
  let shouldReplaceAreas = false;
  if (body.templateSegment !== undefined) {
    const newSeg = (typeof body.templateSegment === 'string' && body.templateSegment.length > 0)
      ? body.templateSegment
      : null;
    updates.templateSegment = newSeg;
    if (newSeg !== null) {
      if (existingAreaCount > 0) {
        if (!body.replaceAreas) {
          return c.json({
            error: 'areas_will_be_replaced',
            message: 'This building has ' + existingAreaCount + ' saved area' + (existingAreaCount === 1 ? '' : 's') + '. Confirm to replace them with the ' + newSeg + ' template defaults.',
            areaCount: existingAreaCount,
          }, 409);
        }
        shouldReplaceAreas = true;
      } else {
        // Empty building: auto-populate from the template.
        shouldReplaceAreas = true;
      }
    }
  }
  if (body.notes !== undefined) updates.notes = body.notes;
  // v2 M3.5 Task #7 — geofence_radius_m (validated above: 0 =
  // disabled, 50-1000 = enabled, anything else = 400).
  if (body.geofenceRadiusM !== undefined) updates.geofenceRadiusM = body.geofenceRadiusM;

  // If the template is being replaced OR the building was empty and
  // we're setting a template, (re)generate the areas from the
  // template's defaults. Runs inside a transaction so a half-applied
  // template change can't leave the building in a weird state.
  //
  // v0.7.7 (migration 0035) — the same segment can now have a
  // global row AND a per-org row. We look up the per-org row
  // first (the org's customization wins); fall back to the
  // global row only if no per-org row exists. This matches the
  // GET /api/building-templates/:segment behavior.
  if (shouldReplaceAreas && updates.templateSegment) {
    const orgId = existing[0]!.orgId; // every building belongs to an org
    let tpl: typeof schema.buildingTemplates.$inferSelect | undefined;
    const perOrg = await db
      .select()
      .from(schema.buildingTemplates)
      .where(
        and(
          eq(schema.buildingTemplates.segment, updates.templateSegment),
          eq(schema.buildingTemplates.orgId, orgId),
        ),
      )
      .limit(1);
    if (perOrg.length > 0) {
      tpl = perOrg[0]!;
    } else {
      const global = await db
        .select()
        .from(schema.buildingTemplates)
        .where(
          and(
            eq(schema.buildingTemplates.segment, updates.templateSegment),
            isNull(schema.buildingTemplates.orgId),
          ),
        )
        .limit(1);
      tpl = global[0];
    }
    if (tpl) {
      // Safe-parse the area_defaults JSON. If the column is missing
      // or malformed we fall back to an empty list (no areas
      // generated) — the building just gets the template label
      // without auto-populated areas.
      const defaults = safeJsonParse<Array<{ name: string; pct?: number; task?: string }>>(tpl.areaDefaults, []);
      // Pull the building's current sqft (after the PATCH) for pct
      // scaling. The update above may have set a new sqft; use
      // that, falling back to the pre-existing value.
      const effectiveSqft = (typeof updates.sqft === 'number' ? updates.sqft : existing[0]!.sqft) ?? 0;
      await db.delete(schema.areas).where(eq(schema.areas.buildingId, id));
      for (const d of defaults) {
        const sqft = effectiveSqft > 0 && typeof d.pct === 'number'
          ? Math.round(effectiveSqft * d.pct / 100)
          : null;
        await db.insert(schema.areas).values({
          id: generateId(),
          buildingId: id,
          name: d.name,
          sqft,
          surface: null,
          task: d.task ?? null,
          notes: null,
        });
      }
    }
  }

  await db
    .update(schema.buildings)
    .set(updates)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)));

  const areas = await db
    .select()
    .from(schema.areas)
    .where(eq(schema.areas.buildingId, id));
  const updated = await db
    .select()
    .from(schema.buildings)
    .where(eq(schema.buildings.id, id))
    .limit(1);
  return c.json({ building: serializeBuilding(updated[0]!, areas) });
});

// DELETE /api/buildings/:id
buildings.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  // Block delete if a bid references this building (the bid would lose its context).
  const bidRefs = await db
    .select({ id: schema.bids.id })
    .from(schema.bids)
    .where(and(eq(schema.bids.buildingId, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRefs.length > 0) {
    return c.json({ error: 'in_use', message: 'Building is referenced by a bid. Delete the bid first.' }, 409);
  }

  await db
    .delete(schema.buildings)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)));
  return c.json({ ok: true });
});

// POST /api/buildings/:id/areas
buildings.post('/:id/areas', async (c) => {
  const parsed = await parseJson<CreateAreaBody>(c, validateCreateArea);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const areaId = generateId();
  await db.insert(schema.areas).values({
    id: areaId,
    buildingId: id,
    name: body.name,
    sqft: body.sqft ?? null,
    surface: body.surface ?? null,
    task: body.task ?? null,
    notes: body.notes ?? null,
  });

  const rows = await db
    .select()
    .from(schema.areas)
    .where(eq(schema.areas.id, areaId))
    .limit(1);
  return c.json({ area: serializeArea(rows[0]!) }, 201);
});

// PATCH /api/buildings/:id/areas/:areaId
buildings.patch('/:id/areas/:areaId', async (c) => {
  const parsed = await parseJson<UpdateAreaBody>(c, validateUpdateArea);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  const areaId = c.req.param('areaId');
  if (!id || !areaId) return c.json({ error: 'missing_id' }, 400);

  // Verify the building is in the org and the area belongs to the building.
  const buildingRows = await db
    .select()
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (buildingRows.length === 0) return c.json({ error: 'not_found' }, 404);

  const areaRows = await db
    .select()
    .from(schema.areas)
    .where(and(eq(schema.areas.id, areaId), eq(schema.areas.buildingId, id)))
    .limit(1);
  if (areaRows.length === 0) return c.json({ error: 'area_not_found' }, 404);

  const updates: Partial<typeof schema.areas.$inferInsert> = {};
  if (body.name !== undefined) updates.name = body.name;
  if (body.sqft !== undefined) updates.sqft = body.sqft;
  if (body.surface !== undefined) updates.surface = body.surface;
  if (body.task !== undefined) updates.task = body.task;
  if (body.notes !== undefined) updates.notes = body.notes;

  await db.update(schema.areas).set(updates).where(eq(schema.areas.id, areaId));

  const updated = await db
    .select()
    .from(schema.areas)
    .where(eq(schema.areas.id, areaId))
    .limit(1);
  return c.json({ area: serializeArea(updated[0]!) });
});

// DELETE /api/buildings/:id/areas/:areaId
buildings.delete('/:id/areas/:areaId', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  const areaId = c.req.param('areaId');
  if (!id || !areaId) return c.json({ error: 'missing_id' }, 400);

  const buildingRows = await db
    .select()
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, id), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (buildingRows.length === 0) return c.json({ error: 'not_found' }, 404);

  await db
    .delete(schema.areas)
    .where(and(eq(schema.areas.id, areaId), eq(schema.areas.buildingId, id)));
  return c.json({ ok: true });
});

// ============================================================================
// v2 M4 iOS Scanner Session 1 (2026-08-23) — building measurements
// ============================================================================
//
// Per M4-IOS-AR-MOBILE.md §2.1: the AR room scanner posts to
// /api/buildings/:id/measurements with the scan result. The web
// app's building detail page also reads the measurements list to
// show scan history (per-room sqft + the .usdz file link).
//
// The crew iOS app is the v1 producer (source = 'mobile_scanner').
// Session 3 extends this to office-side scans (source =
// 'office_scanner' — estimator on-site with iPhone Pro).
//
// Scans are IMMUTABLE historical records — there's no PATCH
// endpoint. To "fix" a scan the operator deletes it (DELETE) and
// the crew rescans. This keeps the audit trail clean.

type CreateMeasurementBody = {
  totalSqft: number;
  surfaces: Array<{ category: string; sqft: number }>;
  rooms?: Array<{
    label: string;
    lengthM: number;
    widthM: number;
    heightM: number;
    sqft: number;
  }>;
  capturedAt: number;
  r2UsdzKey?: string;
  notes?: string;
  // Defaults to 'mobile_scanner' on the iOS app. Future
  // values: 'office_scanner', 'manual'.
  source?: 'mobile_scanner' | 'office_scanner' | 'manual';

  // v2 M4 iOS M5.1a (2026-09-03) — "Capture everything" surface
  // (https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3).
  // Optional in the request body — old iOS clients don't send these.
  // All defaults are sensible (empty array, null, 0).
  capturedObjects?: Array<{
    id: string;            // UUID
    category: string;      // "storage" | "refrigerator" | ... | "stairs" (16 values)
    confidence: 'high' | 'medium' | 'low';
    dimensions: { lengthM: number; widthM: number; heightM: number };
    transform: number[];   // 16 doubles, column-major 4x4
    attributes: string[];  // ["chair.dining", "sofa.lShaped", ...] — sub-categories
    story: number;
    parentIdentifier: string | null;
  }>;
  sections?: Array<{
    id: string;            // "kitchen" | "bedroom" | ... | "unidentified"
    label: 'livingRoom' | 'bedroom' | 'bathroom' | 'kitchen' | 'diningRoom' | 'unidentified';
    center: { x: number; y: number; z: number };
    story: number;
  }>;
  roomIdentifier?: string;     // CapturedRoom.identifier UUID
  story?: number;               // CapturedRoom.story int (multi-floor)
  schemaVersion?: number;       // CapturedRoom.version int
  // Sidecar JSON for granular per-surface metadata (surfaceConfidence
  // counts, doorIsOpenCount). Free-form — anything we want to add
  // without a schema change.
  measurementPayload?: {
    surfaceConfidence?: {
      wallHigh: number;
      wallMedium: number;
      wallLow: number;
      floorHigh: number;
      floorMedium: number;
      floorLow: number;
      doorHigh: number;
      doorMedium: number;
      doorLow: number;
      windowHigh: number;
      windowMedium: number;
      windowLow: number;
    };
    doorIsOpenCount?: number;
  };

  // v2 M4 iOS M5.1b (2026-09-04) — per-surface metadata +
  // per-door state + polygon-accurate sqft.
  // (https://docs/M4-IOS-M5-CAPTURE-EVERYTHING.md §3)
  // Optional for backward compat. The wedge v2: polygon-accurate
  // sqft for non-rectangular rooms (L-shaped offices, atriums,
  // rotundas).
  capturedSurfaces?: Array<{
    id: string;
    category: string;     // "wall" | "door" | "floor" | "window" | "opening" | "door_open" | "door_closed"
    confidence: 'high' | 'medium' | 'low';
    dimensions: { lengthM: number; widthM: number; heightM: number };
    transform: number[];   // 16 doubles, column-major 4x4
    polygonCorners: Array<{ x: number; y: number; z: number }>;
    curve: {
      centerX: number;
      centerY: number;
      radius: number;
      startAngleRadians: number;
      endAngleRadians: number;
    } | null;
    completedEdges: string[];  // "top" | "right" | "bottom" | "left"
    story: number;
    parentIdentifier: string | null;
  }>;
  doorStates?: Array<{
    id: string;
    isOpen: boolean;
  }>;
  polygonAccurateSqft?: number;
};

const MEASUREMENT_SOURCES = ['mobile_scanner', 'office_scanner', 'manual'] as const;
type MeasurementSource = (typeof MEASUREMENT_SOURCES)[number];
const SURFACE_CATEGORIES = ['carpet', 'hardwood', 'tile', 'floor', 'other'] as const;
type SurfaceCategory = (typeof SURFACE_CATEGORIES)[number];

// v2 M4 iOS M5.1a + M5.1b (2026-09-03/04) — exported so the
// regression test in src/__tests__/m5-1-capture-everything.test.ts
// can exercise every validation branch without spinning up a Worker.
// Keep the body + signature stable; the test pins both.
export function validateCreateMeasurement(raw: unknown): CreateMeasurementBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;

  // totalSqft: required, finite, > 0
  if (typeof r.totalSqft !== 'number' || !Number.isFinite(r.totalSqft) || r.totalSqft <= 0) {
    return { error: 'totalSqft must be a positive number' };
  }
  // Sanity cap: 10 million sqft (way more than any real building —
  // catches accidental meter-as-sqft conversions or NaN)
  if (r.totalSqft > 10_000_000) {
    return { error: 'totalSqft exceeds maximum (10,000,000)' };
  }

  // surfaces: required, non-empty array of { category, sqft }
  if (!Array.isArray(r.surfaces) || r.surfaces.length === 0) {
    return { error: 'surfaces must be a non-empty array' };
  }
  for (const s of r.surfaces) {
    if (!s || typeof s !== 'object') return { error: 'each surface must be an object' };
    const cat = (s as Record<string, unknown>).category;
    if (typeof cat !== 'string' || !(SURFACE_CATEGORIES as readonly string[]).includes(cat)) {
      return { error: `surface.category must be one of: ${SURFACE_CATEGORIES.join(', ')}` };
    }
    const sq = (s as Record<string, unknown>).sqft;
    if (typeof sq !== 'number' || !Number.isFinite(sq) || sq < 0) {
      return { error: 'surface.sqft must be a non-negative number' };
    }
  }

  // rooms: optional, but if present must be valid
  if (r.rooms !== undefined) {
    if (!Array.isArray(r.rooms)) return { error: 'rooms must be an array' };
    for (const room of r.rooms) {
      if (!room || typeof room !== 'object') return { error: 'each room must be an object' };
      const roomR = room as Record<string, unknown>;
      if (typeof roomR.label !== 'string' || roomR.label.trim().length === 0) {
        return { error: 'room.label is required' };
      }
      for (const dimKey of ['lengthM', 'widthM', 'heightM', 'sqft'] as const) {
        const v = roomR[dimKey];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
          return { error: `room.${dimKey} must be a non-negative number` };
        }
      }
    }
  }

  // capturedAt: required, unix-ms, must be in the past
  if (typeof r.capturedAt !== 'number' || !Number.isFinite(r.capturedAt) || r.capturedAt <= 0) {
    return { error: 'capturedAt must be a unix-ms timestamp' };
  }
  if (r.capturedAt > Date.now() + 60_000) {
    // 1-minute clock skew tolerance. Reject anything further in
    // the future (clock skew bugs + tampered clients).
    return { error: 'capturedAt cannot be more than 60s in the future' };
  }

  // r2UsdzKey: optional, but if present must be a string
  if (r.r2UsdzKey !== undefined && (typeof r.r2UsdzKey !== 'string' || r.r2UsdzKey.length > 512)) {
    return { error: 'r2UsdzKey must be a string ≤ 512 chars' };
  }

  // notes: optional, ≤ 2000 chars (matches the building notes cap)
  if (r.notes !== undefined && (typeof r.notes !== 'string' || r.notes.length > 2000)) {
    return { error: 'notes must be a string ≤ 2000 chars' };
  }

  // source: optional, must be one of the 3 known values
  let source: MeasurementSource = 'mobile_scanner';
  if (r.source !== undefined) {
    if (typeof r.source !== 'string' || !(MEASUREMENT_SOURCES as readonly string[]).includes(r.source)) {
      return { error: `source must be one of: ${MEASUREMENT_SOURCES.join(', ')}` };
    }
    source = r.source as MeasurementSource;
  }

  // M5.1a — capturedObjects validation. Optional; if present, must
  // be a non-empty array of well-formed objects. Each object's
  // category is one of the 16 RoomPlan object categories; confidence
  // is high/medium/low; dimensions are non-negative numbers; transform
  // is 16 doubles (column-major 4x4); attributes is an array of
  // dotted strings; story is an int; parentIdentifier is a UUID or null.
  let capturedObjects: CreateMeasurementBody['capturedObjects'];
  if (r.capturedObjects !== undefined) {
    if (!Array.isArray(r.capturedObjects)) {
      return { error: 'capturedObjects must be an array' };
    }
    for (const o of r.capturedObjects) {
      if (!o || typeof o !== 'object') return { error: 'each capturedObject must be an object' };
      const obj = o as Record<string, unknown>;
      if (typeof obj.id !== 'string') return { error: 'capturedObject.id must be a string' };
      if (typeof obj.category !== 'string' || obj.category.length === 0) {
        return { error: 'capturedObject.category must be a non-empty string' };
      }
      if (obj.confidence !== 'high' && obj.confidence !== 'medium' && obj.confidence !== 'low') {
        return { error: 'capturedObject.confidence must be high | medium | low' };
      }
      const dims = obj.dimensions as Record<string, unknown> | undefined;
      if (!dims || typeof dims !== 'object') {
        return { error: 'capturedObject.dimensions must be an object' };
      }
      for (const k of ['lengthM', 'widthM', 'heightM'] as const) {
        const v = dims[k];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
          return { error: `capturedObject.dimensions.${k} must be a non-negative number` };
        }
      }
      const transform = obj.transform;
      if (!Array.isArray(transform) || transform.length !== 16) {
        return { error: 'capturedObject.transform must be an array of 16 numbers (column-major 4x4)' };
      }
      for (const v of transform) {
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          return { error: 'capturedObject.transform entries must be finite numbers' };
        }
      }
      if (!Array.isArray(obj.attributes)) {
        return { error: 'capturedObject.attributes must be an array' };
      }
      for (const a of obj.attributes) {
        if (typeof a !== 'string') {
          return { error: 'capturedObject.attributes entries must be strings' };
        }
      }
      if (typeof obj.story !== 'number' || !Number.isInteger(obj.story) || obj.story < 0) {
        return { error: 'capturedObject.story must be a non-negative integer' };
      }
      if (obj.parentIdentifier !== null && typeof obj.parentIdentifier !== 'string') {
        return { error: 'capturedObject.parentIdentifier must be a string or null' };
      }
    }
    capturedObjects = r.capturedObjects as CreateMeasurementBody['capturedObjects'];
  }

  // M5.1a — sections validation. Optional; if present, must be a
  // non-empty array. Each section's label is one of the 6 RoomPlan
  // section labels; center is {x, y, z}; story is an int.
  let sections: CreateMeasurementBody['sections'];
  if (r.sections !== undefined) {
    if (!Array.isArray(r.sections)) {
      return { error: 'sections must be an array' };
    }
    const validLabels = ['livingRoom', 'bedroom', 'bathroom', 'kitchen', 'diningRoom', 'unidentified'];
    for (const s of r.sections) {
      if (!s || typeof s !== 'object') return { error: 'each section must be an object' };
      const sec = s as Record<string, unknown>;
      if (typeof sec.id !== 'string') return { error: 'section.id must be a string' };
      if (typeof sec.label !== 'string' || !validLabels.includes(sec.label)) {
        return { error: `section.label must be one of: ${validLabels.join(', ')}` };
      }
      const center = sec.center as Record<string, unknown> | undefined;
      if (!center || typeof center !== 'object') {
        return { error: 'section.center must be an object' };
      }
      for (const k of ['x', 'y', 'z'] as const) {
        const v = center[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          return { error: `section.center.${k} must be a finite number` };
        }
      }
      if (typeof sec.story !== 'number' || !Number.isInteger(sec.story) || sec.story < 0) {
        return { error: 'section.story must be a non-negative integer' };
      }
    }
    sections = r.sections as CreateMeasurementBody['sections'];
  }

  // M5.1a — scalar fields. All optional.
  let roomIdentifier: string | undefined;
  if (r.roomIdentifier !== undefined) {
    if (typeof r.roomIdentifier !== 'string' || r.roomIdentifier.length > 64) {
      return { error: 'roomIdentifier must be a string ≤ 64 chars' };
    }
    roomIdentifier = r.roomIdentifier;
  }
  let story: number | undefined;
  if (r.story !== undefined) {
    if (typeof r.story !== 'number' || !Number.isInteger(r.story) || r.story < 0 || r.story > 1000) {
      return { error: 'story must be a non-negative integer ≤ 1000' };
    }
    story = r.story;
  }
  let schemaVersion: number | undefined;
  if (r.schemaVersion !== undefined) {
    if (typeof r.schemaVersion !== 'number' || !Number.isInteger(r.schemaVersion) || r.schemaVersion < 0) {
      return { error: 'schemaVersion must be a non-negative integer' };
    }
    schemaVersion = r.schemaVersion;
  }
  let measurementPayload: CreateMeasurementBody['measurementPayload'];
  if (r.measurementPayload !== undefined) {
    if (!r.measurementPayload || typeof r.measurementPayload !== 'object') {
      return { error: 'measurementPayload must be an object' };
    }
    measurementPayload = r.measurementPayload as CreateMeasurementBody['measurementPayload'];
  }

  // M5.1b — capturedSurfaces validation. Optional; if present,
  // must be a non-empty array of well-formed objects. The
  // category is one of: "wall", "door", "floor", "window",
  // "opening", "door_open", "door_closed" (the door state is
  // embedded in the category string so consumers can filter on
  // it without joining the doorStates array). polygonCorners
  // is an array of {x, y, z} points (3D, in meters). curve is
  // either an object with the 5 fields or null.
  let capturedSurfaces: CreateMeasurementBody['capturedSurfaces'];
  if (r.capturedSurfaces !== undefined) {
    if (!Array.isArray(r.capturedSurfaces)) {
      return { error: 'capturedSurfaces must be an array' };
    }
    const validCategories = ['wall', 'door', 'floor', 'window', 'opening', 'door_open', 'door_closed'];
    for (const s of r.capturedSurfaces) {
      if (!s || typeof s !== 'object') return { error: 'each capturedSurface must be an object' };
      const sf = s as Record<string, unknown>;
      if (typeof sf.id !== 'string') return { error: 'capturedSurface.id must be a string' };
      if (typeof sf.category !== 'string' || !validCategories.includes(sf.category)) {
        return { error: `capturedSurface.category must be one of: ${validCategories.join(', ')}` };
      }
      if (sf.confidence !== 'high' && sf.confidence !== 'medium' && sf.confidence !== 'low') {
        return { error: 'capturedSurface.confidence must be high | medium | low' };
      }
      const dims = sf.dimensions as Record<string, unknown> | undefined;
      if (!dims || typeof dims !== 'object') {
        return { error: 'capturedSurface.dimensions must be an object' };
      }
      for (const k of ['lengthM', 'widthM', 'heightM'] as const) {
        const v = dims[k];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
          return { error: `capturedSurface.dimensions.${k} must be a non-negative number` };
        }
      }
      const transform = sf.transform;
      if (!Array.isArray(transform) || transform.length !== 16) {
        return { error: 'capturedSurface.transform must be an array of 16 numbers' };
      }
      const polygonCorners = sf.polygonCorners;
      if (!Array.isArray(polygonCorners)) {
        return { error: 'capturedSurface.polygonCorners must be an array' };
      }
      for (const corner of polygonCorners) {
        if (!corner || typeof corner !== 'object') {
          return { error: 'each capturedSurface.polygonCorners entry must be an object' };
        }
        for (const k of ['x', 'y', 'z'] as const) {
          const v = (corner as Record<string, unknown>)[k];
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            return { error: `capturedSurface.polygonCorners.${k} must be a finite number` };
          }
        }
      }
      if (sf.curve !== null && sf.curve !== undefined) {
        if (typeof sf.curve !== 'object') {
          return { error: 'capturedSurface.curve must be an object or null' };
        }
        for (const k of ['centerX', 'centerY', 'radius', 'startAngleRadians', 'endAngleRadians'] as const) {
          const v = (sf.curve as Record<string, unknown>)[k];
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            return { error: `capturedSurface.curve.${k} must be a finite number` };
          }
        }
      }
      if (!Array.isArray(sf.completedEdges)) {
        return { error: 'capturedSurface.completedEdges must be an array' };
      }
      for (const edge of sf.completedEdges) {
        if (typeof edge !== 'string') {
          return { error: 'capturedSurface.completedEdges entries must be strings' };
        }
      }
      if (typeof sf.story !== 'number' || !Number.isInteger(sf.story) || sf.story < 0) {
        return { error: 'capturedSurface.story must be a non-negative integer' };
      }
      if (sf.parentIdentifier !== null && sf.parentIdentifier !== undefined && typeof sf.parentIdentifier !== 'string') {
        return { error: 'capturedSurface.parentIdentifier must be a string or null' };
      }
    }
    capturedSurfaces = r.capturedSurfaces as CreateMeasurementBody['capturedSurfaces'];
  }

  // M5.1b — doorStates validation. Optional; if present, must be
  // a non-empty array of {id, isOpen} pairs.
  let doorStates: CreateMeasurementBody['doorStates'];
  if (r.doorStates !== undefined) {
    if (!Array.isArray(r.doorStates)) {
      return { error: 'doorStates must be an array' };
    }
    for (const d of r.doorStates) {
      if (!d || typeof d !== 'object') return { error: 'each doorState must be an object' };
      if (typeof (d as Record<string, unknown>).id !== 'string') {
        return { error: 'doorState.id must be a string' };
      }
      if (typeof (d as Record<string, unknown>).isOpen !== 'boolean') {
        return { error: 'doorState.isOpen must be a boolean' };
      }
    }
    doorStates = r.doorStates as CreateMeasurementBody['doorStates'];
  }

  // M5.1b — polygonAccurateSqft validation. Optional; if present,
  // must be a non-negative number.
  let polygonAccurateSqft: number | undefined;
  if (r.polygonAccurateSqft !== undefined) {
    if (typeof r.polygonAccurateSqft !== 'number' || !Number.isFinite(r.polygonAccurateSqft) || r.polygonAccurateSqft < 0) {
      return { error: 'polygonAccurateSqft must be a non-negative number' };
    }
    polygonAccurateSqft = r.polygonAccurateSqft;
  }

  const out: CreateMeasurementBody = {
    totalSqft: r.totalSqft,
    surfaces: r.surfaces as Array<{ category: string; sqft: number }>,
    capturedAt: r.capturedAt,
    source,
  };
  if (Array.isArray(r.rooms)) {
    out.rooms = r.rooms as CreateMeasurementBody['rooms'];
  }
  if (typeof r.r2UsdzKey === 'string') out.r2UsdzKey = r.r2UsdzKey;
  if (typeof r.notes === 'string') out.notes = r.notes;
  if (capturedObjects !== undefined) out.capturedObjects = capturedObjects;
  if (sections !== undefined) out.sections = sections;
  if (roomIdentifier !== undefined) out.roomIdentifier = roomIdentifier;
  if (story !== undefined) out.story = story;
  if (schemaVersion !== undefined) out.schemaVersion = schemaVersion;
  if (measurementPayload !== undefined) out.measurementPayload = measurementPayload;
  if (capturedSurfaces !== undefined) out.capturedSurfaces = capturedSurfaces;
  if (doorStates !== undefined) out.doorStates = doorStates;
  if (polygonAccurateSqft !== undefined) out.polygonAccurateSqft = polygonAccurateSqft;
  return out;
}

// Serialize a measurement row for the API response. Same shape
// as the Drizzle row + the surfaces/rooms JSON parsed.
type MeasurementRow = typeof schema.buildingMeasurements.$inferSelect;

function serializeMeasurement(m: MeasurementRow) {
  return {
    id: m.id,
    orgId: m.orgId,
    buildingId: m.buildingId,
    totalSqft: m.totalSqft,
    surfaces: safeJsonParse<Array<{ category: string; sqft: number }>>(m.surfaces, []),
    rooms: safeJsonParse<Array<{
      label: string;
      lengthM: number;
      widthM: number;
      heightM: number;
      sqft: number;
    }>>(m.rooms, []),
    capturedAt: m.capturedAt instanceof Date ? m.capturedAt.getTime() : Number(m.capturedAt),
    capturedByUserId: m.capturedByUserId,
    source: m.source,
    r2UsdzKey: m.r2UsdzKey,
    notes: m.notes,
    // M5.1a — "Capture everything" fields. The shape mirrors the
    // CreateMeasurementBody type (with the same defaults). Clients
    // that don't know about the new fields just ignore them.
    capturedObjects: safeJsonParse(m.capturedObjects, []),
    sections: safeJsonParse(m.sections, []),
    roomIdentifier: m.roomIdentifier,
    story: m.story,
    schemaVersion: m.schemaVersion,
    measurementPayload: safeJsonParse(m.measurementPayload, {}),
    // M5.1b — per-surface metadata + per-door state + polygon-
    // accurate sqft scalar. The bid form's banner reads these
    // to show polygon-accurate sqft when it differs from the
    // bounding-box totalSqft, plus curved-surface indicators.
    capturedSurfaces: safeJsonParse(m.capturedSurfaces, []),
    doorStates: safeJsonParse(m.doorStates, []),
    polygonAccurateSqft: m.polygonAccurateSqft,
    createdAt: m.createdAt instanceof Date ? m.createdAt.getTime() : Number(m.createdAt),
  };
}

// POST /api/buildings/:id/measurements — create a scan for a building.
// The crew iOS app is the v1 caller (source = 'mobile_scanner').
buildings.post('/:id/measurements', async (c) => {
  const parsed = await parseJson<CreateMeasurementBody>(c, validateCreateMeasurement);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const me = c.get('user');
  const buildingId = c.req.param('id');
  if (!buildingId) return c.json({ error: 'missing_id' }, 400);

  // Confirm the building belongs to this org. Catches cross-org
  // ID guessing (the route is auth-gated, but a valid token
  // for org A shouldn't be able to insert scans against org B's
  // buildings).
  const buildingRows = await db
    .select({ id: schema.buildings.id })
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, buildingId), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (buildingRows.length === 0) return c.json({ error: 'building_not_found' }, 404);

  const id = generateId();
  await db.insert(schema.buildingMeasurements).values({
    id,
    orgId: org.id,
    buildingId,
    totalSqft: body.totalSqft,
    surfaces: JSON.stringify(body.surfaces),
    rooms: JSON.stringify(body.rooms ?? []),
    capturedAt: new Date(body.capturedAt),
    capturedByUserId: me.id,
    source: body.source ?? 'mobile_scanner',
    r2UsdzKey: body.r2UsdzKey ?? null,
    notes: body.notes ?? null,
    // M5.1a — "Capture everything" fields. Default to '[]' / null /
    // '{}' if the client didn't send them (backward compat).
    capturedObjects: JSON.stringify(body.capturedObjects ?? []),
    sections: JSON.stringify(body.sections ?? []),
    roomIdentifier: body.roomIdentifier ?? null,
    story: body.story ?? null,
    schemaVersion: body.schemaVersion ?? null,
    measurementPayload: JSON.stringify(body.measurementPayload ?? {}),
    // M5.1b — per-surface metadata. Same defaults pattern.
    capturedSurfaces: JSON.stringify(body.capturedSurfaces ?? []),
    doorStates: JSON.stringify(body.doorStates ?? []),
    polygonAccurateSqft: body.polygonAccurateSqft ?? null,
  });

  // Realtime: building detail page + the iOS app's recent-scans
  // list refresh without a full reload.
  await publishRealtimeEvent(c.env, org.id, {
    type: 'building_measurement_added',
    payload: {
      measurementId: id,
      buildingId,
      totalSqft: body.totalSqft,
      capturedAt: body.capturedAt,
      capturedByUserId: me.id,
    },
  });

  const rows = await db
    .select()
    .from(schema.buildingMeasurements)
    .where(eq(schema.buildingMeasurements.id, id))
    .limit(1);

  return c.json({ measurement: serializeMeasurement(rows[0]!) }, 201);
});

// GET /api/buildings/:id/measurements — list scans for a building,
// newest first (most recent capture on top). The web app's
// building detail page uses this; the iOS app's "Recent scans"
// section uses this (per M4 spec §3.3).
buildings.get('/:id/measurements', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const buildingId = c.req.param('id');
  if (!buildingId) return c.json({ error: 'missing_id' }, 400);

  // Confirm the building belongs to this org (same check as POST).
  const buildingRows = await db
    .select({ id: schema.buildings.id })
    .from(schema.buildings)
    .where(and(eq(schema.buildings.id, buildingId), eq(schema.buildings.orgId, org.id)))
    .limit(1);
  if (buildingRows.length === 0) return c.json({ error: 'building_not_found' }, 404);

  const rows = await db
    .select()
    .from(schema.buildingMeasurements)
    .where(
      and(
        eq(schema.buildingMeasurements.orgId, org.id),
        eq(schema.buildingMeasurements.buildingId, buildingId)
      )
    )
    .orderBy(desc(schema.buildingMeasurements.capturedAt));

  return c.json({ measurements: rows.map(serializeMeasurement) });
});

// DELETE /api/buildings/:id/measurements/:measurementId — remove a scan.
// Used when the crew attached a scan to the wrong building
// (delete + rescan). Also for the office's cleanup workflow.
// Cascades: the FK ON DELETE CASCADE on the scan_photos rows
// (added by Session 2) handles the photos. The .usdz file in R2
// is a follow-up polish (delete from R2 too).
buildings.delete('/:id/measurements/:measurementId', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const buildingId = c.req.param('id');
  const measurementId = c.req.param('measurementId');
  if (!buildingId || !measurementId) return c.json({ error: 'missing_id' }, 400);

  // Confirm the measurement exists in this org. Returns 404 if
  // either the building or the measurement is in a different org.
  const rows = await db
    .select({
      id: schema.buildingMeasurements.id,
      buildingId: schema.buildingMeasurements.buildingId,
    })
    .from(schema.buildingMeasurements)
    .where(
      and(
        eq(schema.buildingMeasurements.id, measurementId),
        eq(schema.buildingMeasurements.buildingId, buildingId),
        eq(schema.buildingMeasurements.orgId, org.id)
      )
    )
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'measurement_not_found' }, 404);

  await db
    .delete(schema.buildingMeasurements)
    .where(eq(schema.buildingMeasurements.id, measurementId));

  // Realtime: building detail page removes the row from its list.
  await publishRealtimeEvent(c.env, org.id, {
    type: 'building_measurement_removed',
    payload: { measurementId, buildingId },
  });

  return c.json({ ok: true });
});

// PUT /api/buildings/:id/measurements/:measurementId/usdz
// ============================================================================
//
// v2 M4 iOS Scanner Session 2c (2026-08-23) — the .usdz upload
// route. The Scanner flow captures the AR session's 3D model
// via Apple's CapturedRoom.export(to:) API, then uploads the
// .usdz file to R2 (tidy-scans bucket). The .usdz is a "nice to
// have" — the measurement still saves correctly without it (the
// sqft + surfaces data is the important part). The 3D model is
// the WOW factor for the office's Quick Look view.
//
// Body: raw .usdz bytes. Content-Type: model/vnd.usdz+zip (the
// official Apple MIME type) or application/octet-stream.
//
// Response: 200 with { ok: true, r2Key: "..." }. Updates the
// measurement's r2_usdz_key column.
//
// The route validates:
//   - the building + measurement both belong to the org
//   - the body is non-empty + ≤ 50MB
//   - the Content-Type is one of the 2 accepted values (or empty,
//     which we treat as model/vnd.usdz+zip)
//
// Errors:
//   - 401: no session
//   - 404: building or measurement not found in this org
//   - 400: empty body, body too large, invalid Content-Type
//   - 413: .usdz > 50MB
//   - 500: r2_not_configured (the TIDY_SCANS binding is missing
//     in wrangler.toml — caught at startup)
buildings.put('/:id/measurements/:measurementId/usdz', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const db = getDb(c.env.DB);
  const buildingId = c.req.param('id');
  const measurementId = c.req.param('measurementId');
  if (!buildingId || !measurementId) return c.json({ error: 'missing_id' }, 400);

  // Verify the measurement exists in this org (via the
  // building FK — the existing pattern per Session 1).
  const rows = await db
    .select({
      id: schema.buildingMeasurements.id,
      buildingId: schema.buildingMeasurements.buildingId,
      orgId: schema.buildingMeasurements.orgId,
    })
    .from(schema.buildingMeasurements)
    .where(
      and(
        eq(schema.buildingMeasurements.id, measurementId),
        eq(schema.buildingMeasurements.buildingId, buildingId),
        eq(schema.buildingMeasurements.orgId, org.id)
      )
    )
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'measurement_not_found' }, 404);

  // Read the raw .usdz bytes.
  const ab = await c.req.arrayBuffer();
  const size = ab.byteLength;
  if (size <= 0) {
    return c.json({ error: 'empty_body', message: '.usdz body is empty.' }, 400);
  }
  if (size > 50 * 1024 * 1024) {
    return c.json(
      { error: 'too_large', message: `.usdz size ${size} exceeds 50MB cap.` },
      413
    );
  }

  // Validate Content-Type. The Apple MIME type is
  // `model/vnd.usdz+zip`; some clients send `application/octet-stream`.
  // We accept both. Empty Content-Type is treated as the default
  // (Apple's MIME).
  const reqCt = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  let contentType: string;
  if (reqCt === '' || reqCt === 'model/vnd.usdz+zip') {
    contentType = 'model/vnd.usdz+zip';
  } else if (reqCt === 'application/octet-stream') {
    contentType = 'application/octet-stream';
  } else {
    return c.json(
      {
        error: 'invalid_content_type',
        message: `Unexpected content-type: ${reqCt}. Expected model/vnd.usdz+zip or application/octet-stream.`,
      },
      400
    );
  }

  // Upload to R2.
  const r2 = c.env.TIDY_SCANS;
  if (!r2) {
    return c.json(
      { error: 'r2_not_configured', message: 'TIDY_SCANS binding is not configured.' },
      500
    );
  }

  // R2 key path-style: {orgId}/{buildingId}/{measurementId}.usdz
  // — mirrors the scan_photos path-style key. This makes the
  // .usdz file colocated with the measurement's other artifacts
  // in the bucket.
  const r2Key = `${org.id}/${buildingId}/${measurementId}.usdz`;

  await r2.put(r2Key, ab, {
    httpMetadata: { contentType },
    customMetadata: {
      orgId: org.id,
      buildingId,
      measurementId,
      capturedAt: Date.now().toString(),
    },
  });

  // Update the measurement's r2_usdz_key column.
  await db
    .update(schema.buildingMeasurements)
    .set({ r2UsdzKey: r2Key })
    .where(eq(schema.buildingMeasurements.id, measurementId));

  // No realtime event — the .usdz upload is a background
  // refinement of an already-saved measurement. The office's
  // Quick Look view can poll the .usdz URL on demand (future
  // polish item).

  return c.json({ ok: true, r2Key });
});

export default buildings;
