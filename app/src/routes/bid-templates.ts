/**
 * /api/bid-templates — Bid template CRUD.
 *
 * A bid template is a saved set of line items (description + task + hoursX100 +
 * rateCentsPerHour + totalCents) that the operator can apply to a new bid to
 * skip re-typing the same rooms every time. v1 is a flat list per org.
 *
 * Schema: see `bid_templates` in src/db/schema.ts. The `lineItems` field is
 * stored as JSON (an array of records) — the calculator isn't run on templates
 * (we don't know the building's sqft yet); the user fills in sqft when they
 * apply the template.
 *
 * Routes:
 *   GET    /api/bid-templates            — list templates for the active org
 *   GET    /api/bid-templates/:id        — get one template
 *   POST   /api/bid-templates            — create
 *   PATCH  /api/bid-templates/:id        — update
 *   DELETE /api/bid-templates/:id        — delete
 */
import { Hono } from 'hono';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { queryByOrg } from '../lib/db-safety';

const bidTemplates = new Hono<AppContext>();

bidTemplates.use('*', requireAuth);

type TemplateLineItem = {
  description: string;
  task: string;
  sqft?: number;
  hoursX100: number;
  rateCentsPerHour: number;
  totalCents: number;
};

function validateLineItems(raw: unknown): TemplateLineItem[] | { error: string } {
  if (!Array.isArray(raw)) return { error: 'lineItems must be an array' };
  if (raw.length === 0) return { error: 'lineItems must have at least one entry' };
  const out: TemplateLineItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const li = raw[i] as Record<string, unknown> | null;
    if (!li || typeof li !== 'object') return { error: `lineItems[${i}] must be an object` };
    if (typeof li.description !== 'string' || li.description.trim().length === 0) {
      return { error: `lineItems[${i}].description is required` };
    }
    if (li.description.length > 200) return { error: `lineItems[${i}].description must be ≤ 200 chars` };
    if (typeof li.task !== 'string') return { error: `lineItems[${i}].task must be a string` };
    if (typeof li.hoursX100 !== 'number' || li.hoursX100 < 0 || !Number.isInteger(li.hoursX100)) {
      return { error: `lineItems[${i}].hoursX100 must be a non-negative integer` };
    }
    if (typeof li.rateCentsPerHour !== 'number' || li.rateCentsPerHour < 0 || !Number.isInteger(li.rateCentsPerHour)) {
      return { error: `lineItems[${i}].rateCentsPerHour must be a non-negative integer` };
    }
    if (typeof li.totalCents !== 'number' || li.totalCents < 0 || !Number.isInteger(li.totalCents)) {
      return { error: `lineItems[${i}].totalCents must be a non-negative integer` };
    }
    if (li.sqft !== undefined && (typeof li.sqft !== 'number' || li.sqft < 0 || !Number.isInteger(li.sqft))) {
      return { error: `lineItems[${i}].sqft must be a non-negative integer` };
    }
    const obj: TemplateLineItem = {
      description: li.description.trim(),
      task: li.task,
      hoursX100: li.hoursX100,
      rateCentsPerHour: li.rateCentsPerHour,
      totalCents: li.totalCents,
    };
    if (typeof li.sqft === 'number') obj.sqft = li.sqft;
    out.push(obj);
  }
  return out;
}

type CreateBody = {
  name: string;
  lineItems: TemplateLineItem[];
};

function validateCreateBody(raw: unknown): CreateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.trim().length === 0) return { error: 'name is required' };
  if (r.name.length > 100) return { error: 'name must be ≤ 100 chars' };
  const lineItems = validateLineItems(r.lineItems);
  if ('error' in lineItems) return lineItems;
  return { name: r.name.trim(), lineItems };
}

type UpdateBody = Partial<CreateBody>;

function validateUpdateBody(raw: unknown): UpdateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length === 0) return { error: 'No fields to update' };
  const fake: Record<string, unknown> = { name: r.name ?? '__keep__' };
  if (r.lineItems !== undefined) fake.lineItems = r.lineItems;
  const result = validateCreateBody(fake);
  if ('error' in result) return result;
  const out: UpdateBody = {};
  if (r.name !== undefined) out.name = result.name;
  if (r.lineItems !== undefined) out.lineItems = result.lineItems;
  return out;
}

function serializeTemplate(t: typeof schema.bidTemplates.$inferSelect) {
  return {
    id: t.id,
    orgId: t.orgId,
    name: t.name,
    lineItems: t.lineItems,
    createdAt: t.createdAt instanceof Date ? t.createdAt.toISOString() : t.createdAt,
    updatedAt: t.updatedAt instanceof Date ? t.updatedAt.toISOString() : t.updatedAt,
  };
}

// GET /api/bid-templates
bidTemplates.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const rows = await db
    .select()
    .from(schema.bidTemplates)
    .where(eq(schema.bidTemplates.orgId, org.id))
    .orderBy(asc(schema.bidTemplates.name));
  return c.json({ templates: rows.map(serializeTemplate) });
});

// GET /api/bid-templates/:id
bidTemplates.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const rows = await db
    .select()
    .from(schema.bidTemplates)
    .where(and(eq(schema.bidTemplates.id, id), eq(schema.bidTemplates.orgId, org.id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ template: serializeTemplate(rows[0]!) });
});

// POST /api/bid-templates
bidTemplates.post('/', async (c) => {
  const parsed = await parseJson<CreateBody>(c, validateCreateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();
  const id = generateId();
  await db.insert(schema.bidTemplates).values({
    id,
    orgId: org.id,
    name: body.name,
    lineItems: body.lineItems as unknown as Array<Record<string, unknown>>,
    createdAt: now,
    updatedAt: now,
  });
  const rows = await queryByOrg(db, schema.bidTemplates, org.id).where(and(eq(schema.bidTemplates.orgId, org.id), eq(schema.bidTemplates.id, id))).limit(1);
  return c.json({ template: serializeTemplate(rows[0]!) }, 201);
});

// PATCH /api/bid-templates/:id
bidTemplates.patch('/:id', async (c) => {
  const parsed = await parseJson<UpdateBody>(c, validateUpdateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.bidTemplates)
    .where(and(eq(schema.bidTemplates.id, id), eq(schema.bidTemplates.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const updates: Partial<typeof schema.bidTemplates.$inferInsert> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.lineItems !== undefined) {
    updates.lineItems = body.lineItems as unknown as Array<Record<string, unknown>>;
  }
  await db
    .update(schema.bidTemplates)
    .set(updates)
    .where(and(eq(schema.bidTemplates.id, id), eq(schema.bidTemplates.orgId, org.id)));

  const updated = await queryByOrg(db, schema.bidTemplates, org.id).where(and(eq(schema.bidTemplates.orgId, org.id), eq(schema.bidTemplates.id, id))).limit(1);
  return c.json({ template: serializeTemplate(updated[0]!) });
});

// DELETE /api/bid-templates/:id
bidTemplates.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const existing = await db
    .select()
    .from(schema.bidTemplates)
    .where(and(eq(schema.bidTemplates.id, id), eq(schema.bidTemplates.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  await db
    .delete(schema.bidTemplates)
    .where(and(eq(schema.bidTemplates.id, id), eq(schema.bidTemplates.orgId, org.id)));
  return c.json({ ok: true });
});

export default bidTemplates;
