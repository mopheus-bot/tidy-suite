/**
 * /api/profiles — Price profile CRUD.
 *
 * A price profile is an operator's tuned calculator: their wages, overhead,
 * profit, productivity rates per task, consumables. v1 lets each org have
 * multiple profiles (e.g. "Daytime commercial", "Nightly commercial",
 * "Residential"). One is marked `isDefault` and used as the fallback
 * when the user creates a new bid.
 *
 * Routes:
 *   GET    /api/profiles           — list profiles for the active org
 *   GET    /api/profiles/:id       — get a specific profile
 *   POST   /api/profiles           — create a new profile
 *   PATCH  /api/profiles/:id       — update fields
 *   DELETE /api/profiles/:id       — delete (only if no bids reference it)
 *   POST   /api/profiles/:id/default — mark as the org's default
 *
 * Usage events (week 7): the POST handler records `profile_created`.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { recordEvent } from '../lib/usage-events';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';

const profiles = new Hono<AppContext>();

profiles.use('*', requireAuth);

type ProductivityMap = Record<string, number>;

function validateProductivity(raw: unknown): ProductivityMap | { error: string } {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'productivity must be an object mapping task name → sqft/hr' };
  }
  const out: ProductivityMap = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k !== 'string' || k.length === 0 || k.length > 64) {
      return { error: 'productivity keys must be non-empty strings ≤ 64 chars' };
    }
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      return { error: `productivity[${k}] must be a positive number` };
    }
    out[k] = v;
  }
  return out;
}

type CreateBody = {
  name: string;
  wagePerHourCents: number;
  overheadPct: number;
  profitPct: number;
  productivity: ProductivityMap;
  consumablesPerSqftCents: number;
  region?: string;
  isDefault?: boolean;
};

function validateCreateBody(raw: unknown): CreateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;

  if (typeof r.name !== 'string' || r.name.trim().length === 0) {
    return { error: 'name is required' };
  }
  if (r.name.length > 100) return { error: 'name must be ≤ 100 chars' };

  if (typeof r.wagePerHourCents !== 'number' || r.wagePerHourCents < 0 || !Number.isInteger(r.wagePerHourCents)) {
    return { error: 'wagePerHourCents must be a non-negative integer (cents)' };
  }
  if (typeof r.overheadPct !== 'number' || r.overheadPct < 0 || r.overheadPct > 100) {
    return { error: 'overheadPct must be between 0 and 100' };
  }
  if (typeof r.profitPct !== 'number' || r.profitPct < 0 || r.profitPct > 100) {
    return { error: 'profitPct must be between 0 and 100' };
  }
  if (typeof r.consumablesPerSqftCents !== 'number' || r.consumablesPerSqftCents < 0 || !Number.isInteger(r.consumablesPerSqftCents)) {
    return { error: 'consumablesPerSqftCents must be a non-negative integer' };
  }
  const productivity = validateProductivity(r.productivity);
  if ('error' in productivity) {
    return { error: productivity.error as string };
  }

  if (r.region !== undefined && r.region !== null && typeof r.region !== 'string') {
    return { error: 'region must be a string' };
  }

  return {
    name: r.name.trim(),
    wagePerHourCents: r.wagePerHourCents,
    overheadPct: Math.round(r.overheadPct),
    profitPct: Math.round(r.profitPct),
    productivity,
    consumablesPerSqftCents: r.consumablesPerSqftCents,
    ...(typeof r.region === 'string' ? { region: r.region } : {}),
    isDefault: r.isDefault === true,
  };
}

type UpdateBody = Partial<Omit<CreateBody, 'isDefault'>>;

function validateUpdateBody(raw: unknown): UpdateBody | { error: string } {
  // PR polish (2026-08-12) — the previous version reused
  // validateCreateBody which requires ALL fields (including
  // name). That meant a PATCH of just wagePerHourCents would
  // 400 with "name is required". The update validator now
  // validates each provided field independently so partial
  // updates (the only kind a PATCH should accept) work.
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  const out: UpdateBody = {};
  let hasAny = false;

  if (r.name !== undefined) {
    if (typeof r.name !== 'string' || r.name.trim().length === 0) {
      return { error: 'name must be a non-empty string' };
    }
    if (r.name.length > 100) return { error: 'name must be ≤ 100 chars' };
    out.name = r.name;
    hasAny = true;
  }

  if (r.wagePerHourCents !== undefined) {
    if (typeof r.wagePerHourCents !== 'number' || r.wagePerHourCents < 0 || !Number.isInteger(r.wagePerHourCents)) {
      return { error: 'wagePerHourCents must be a non-negative integer (cents)' };
    }
    out.wagePerHourCents = r.wagePerHourCents;
    hasAny = true;
  }

  if (r.overheadPct !== undefined) {
    if (typeof r.overheadPct !== 'number' || r.overheadPct < 0 || r.overheadPct > 100) {
      return { error: 'overheadPct must be between 0 and 100' };
    }
    out.overheadPct = r.overheadPct;
    hasAny = true;
  }

  if (r.profitPct !== undefined) {
    if (typeof r.profitPct !== 'number' || r.profitPct < 0 || r.profitPct > 100) {
      return { error: 'profitPct must be between 0 and 100' };
    }
    out.profitPct = r.profitPct;
    hasAny = true;
  }

  if (r.consumablesPerSqftCents !== undefined) {
    if (typeof r.consumablesPerSqftCents !== 'number' || r.consumablesPerSqftCents < 0 || !Number.isInteger(r.consumablesPerSqftCents)) {
      return { error: 'consumablesPerSqftCents must be a non-negative integer' };
    }
    out.consumablesPerSqftCents = r.consumablesPerSqftCents;
    hasAny = true;
  }

  if (r.productivity !== undefined) {
    const prod = validateProductivity(r.productivity);
    if ('error' in prod) return prod;
    out.productivity = prod;
    hasAny = true;
  }

  if (r.region !== undefined) {
    if (typeof r.region !== 'string') return { error: 'region must be a string' };
    out.region = r.region;
    hasAny = true;
  }

  if (!hasAny) return { error: 'No fields to update' };
  return out;
}

function serializeProfile(p: typeof schema.priceProfiles.$inferSelect) {
  return {
    id: p.id,
    orgId: p.orgId,
    name: p.name,
    isDefault: p.isDefault,
    wagePerHourCents: p.wagePerHourCents,
    overheadPct: p.overheadPct,
    profitPct: p.profitPct,
    productivity: p.productivity,
    consumablesPerSqftCents: p.consumablesPerSqftCents,
    region: p.region,
    createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
    updatedAt: p.updatedAt instanceof Date ? p.updatedAt.toISOString() : p.updatedAt,
  };
}

// GET /api/profiles — list all profiles for the active org.
profiles.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const rows = await db
    .select()
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.orgId, org.id));

  return c.json({ profiles: rows.map(serializeProfile) });
});

// GET /api/profiles/:id — get one profile.
profiles.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const rows = await db
    .select()
    .from(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.id, id), eq(schema.priceProfiles.orgId, org.id)))
    .limit(1);

  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ profile: serializeProfile(rows[0]!) });
});

// POST /api/profiles — create a new profile.
profiles.post('/', async (c) => {
  const parsed = await parseJson<CreateBody>(c, validateCreateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();
  const id = generateId();

  // If isDefault=true, clear the previous default first.
  if (body.isDefault) {
    await db
      .update(schema.priceProfiles)
      .set({ isDefault: false, updatedAt: now })
      .where(eq(schema.priceProfiles.orgId, org.id));
  }

  await db.insert(schema.priceProfiles).values({
    id,
    orgId: org.id,
    name: body.name,
    isDefault: body.isDefault,
    wagePerHourCents: body.wagePerHourCents,
    overheadPct: body.overheadPct,
    profitPct: body.profitPct,
    productivity: body.productivity,
    consumablesPerSqftCents: body.consumablesPerSqftCents,
    region: body.region ?? null,
    createdAt: now,
    updatedAt: now,
  });

  const rows = await db
    .select()
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.id, id))
    .limit(1);

  // Instrument: profile_created (week 7). Best-effort; never throws.
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'profile_created',
  });

  return c.json({ profile: serializeProfile(rows[0]!) }, 201);
});

// PATCH /api/profiles/:id — update.
profiles.patch('/:id', async (c) => {
  const parsed = await parseJson<UpdateBody>(c, validateUpdateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.id, id), eq(schema.priceProfiles.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const updates: Partial<typeof schema.priceProfiles.$inferInsert> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.wagePerHourCents !== undefined) updates.wagePerHourCents = body.wagePerHourCents;
  if (body.overheadPct !== undefined) updates.overheadPct = body.overheadPct;
  if (body.profitPct !== undefined) updates.profitPct = body.profitPct;
  if (body.productivity !== undefined) updates.productivity = body.productivity;
  if (body.consumablesPerSqftCents !== undefined) updates.consumablesPerSqftCents = body.consumablesPerSqftCents;
  if (body.region !== undefined) updates.region = body.region;

  await db
    .update(schema.priceProfiles)
    .set(updates)
    .where(and(eq(schema.priceProfiles.id, id), eq(schema.priceProfiles.orgId, org.id)));

  const updated = await db
    .select()
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.id, id))
    .limit(1);

  return c.json({ profile: serializeProfile(updated[0]!) });
});

// DELETE /api/profiles/:id
profiles.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // Check that no bids reference this profile.
  const refs = await db
    .select({ id: schema.bids.id })
    .from(schema.bids)
    .where(and(eq(schema.bids.priceProfileId, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (refs.length > 0) {
    return c.json(
      {
        error: 'in_use',
        message: 'Profile is referenced by existing bids. Archive instead (or update the bid to a new profile).',
      },
      409
    );
  }

  await db
    .delete(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.id, id), eq(schema.priceProfiles.orgId, org.id)));

  return c.json({ ok: true });
});

// POST /api/profiles/:id/default — mark as the org's default.
profiles.post('/:id/default', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // Verify the profile belongs to the org.
  const existing = await db
    .select()
    .from(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.id, id), eq(schema.priceProfiles.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const now = new Date();
  // Clear the previous default, set the new one.
  await db
    .update(schema.priceProfiles)
    .set({ isDefault: false, updatedAt: now })
    .where(eq(schema.priceProfiles.orgId, org.id));
  await db
    .update(schema.priceProfiles)
    .set({ isDefault: true, updatedAt: now })
    .where(eq(schema.priceProfiles.id, id));

  const updated = await db
    .select()
    .from(schema.priceProfiles)
    .where(eq(schema.priceProfiles.id, id))
    .limit(1);

  return c.json({ profile: serializeProfile(updated[0]!) });
});

export default profiles;
