/**
 * /api/customers — Customer CRUD.
 *
 * A customer is a won bid. They get a name, address, contact info, and notes.
 * v1: simple list/get/create/update/delete. Search and pagination land later
 * when the dataset grows.
 *
 * Routes:
 *   GET    /api/customers            — list customers for the active org
 *   GET    /api/customers/:id        — get a specific customer
 *   POST   /api/customers            — create a new customer
 *   PATCH  /api/customers/:id        — update fields
 *   DELETE /api/customers/:id        — delete (only if no bids or invoices)
 *
 * Usage events (week 7): the POST handler records `customer_created`.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';
import { extractZip } from '../lib/zip';
import { enforceTierCap, getOrgEffectiveTier } from '../lib/tier-limits';

const customers = new Hono<AppContext>();

customers.use('*', requireAuth);

type CreateBody = {
  name: string;
  address?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  notes?: string;
  /**
   * v2 M2+ H7d.10 polish (2026-08-17) — per-customer tax
   * exemption. Optional on create; defaults to false. The
   * bid create flow checks it and forces taxRateBps=0
   * when true (regardless of the org's default tax rate).
   */
  taxExempt?: boolean;
};

function validateCreateBody(raw: unknown): CreateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.trim().length === 0) return { error: 'name is required' };
  if (r.name.length > 200) return { error: 'name must be ≤ 200 chars' };
  for (const k of ['address', 'contactName', 'contactEmail', 'contactPhone', 'notes'] as const) {
    if (r[k] !== undefined && r[k] !== null && typeof r[k] !== 'string') {
      return { error: `${k} must be a string` };
    }
  }
  if (r.taxExempt !== undefined && r.taxExempt !== null && typeof r.taxExempt !== 'boolean') {
    return { error: 'taxExempt must be a boolean' };
  }
  if (typeof r.contactEmail === 'string' && r.contactEmail.length > 0 && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.contactEmail)) {
    return { error: 'contactEmail is not a valid email' };
  }
  const out: CreateBody = { name: r.name.trim() };
  if (typeof r.address === 'string') out.address = r.address;
  if (typeof r.contactName === 'string') out.contactName = r.contactName;
  if (typeof r.contactEmail === 'string' && r.contactEmail.length > 0) out.contactEmail = r.contactEmail;
  if (typeof r.contactPhone === 'string') out.contactPhone = r.contactPhone;
  if (typeof r.notes === 'string') out.notes = r.notes;
  if (typeof r.taxExempt === 'boolean') out.taxExempt = r.taxExempt;
  return out;
}

type UpdateBody = Partial<CreateBody>;

function validateUpdateBody(raw: unknown): UpdateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length === 0) return { error: 'No fields to update' };
  // Run the same validator on a stub of all-fields; only fields that pass
  // through end up on the output.
  const fake: Record<string, unknown> = { name: r.name ?? '__keep__' };
  for (const k of ['address', 'contactName', 'contactEmail', 'contactPhone', 'notes'] as const) {
    fake[k] = r[k];
  }
  const result = validateCreateBody(fake);
  if ('error' in result) return result;
  // Strip the placeholder name; the updater only sets fields that were present.
  const out: UpdateBody = {};
  if (r.name !== undefined) out.name = result.name;
  if (r.address !== undefined) out.address = result.address;
  if (r.contactName !== undefined) out.contactName = result.contactName;
  if (r.contactEmail !== undefined) out.contactEmail = result.contactEmail;
  if (r.contactPhone !== undefined) out.contactPhone = result.contactPhone;
  if (r.notes !== undefined) out.notes = result.notes;
  return out;
}

function serializeCustomer(c: typeof schema.customers.$inferSelect) {
  return {
    id: c.id,
    orgId: c.orgId,
    name: c.name,
    address: c.address,
    zipCode: c.zipCode,
    contactName: c.contactName,
    contactEmail: c.contactEmail,
    contactPhone: c.contactPhone,
    notes: c.notes,
    // v2 M2+ H7c.3b (2026-08-16) — The H7c.3b "Enable
    // portal access" button on the customer popup reads
    // this. The customer portal is a new auth context;
    // the org-admin UI shows the current state + the
    // toggle + the "Send sign-in link" action.
    portalAccessEnabled: Boolean(c.portalAccessEnabled),
    // v2 M2+ H7d.10 polish (2026-08-17) — per-customer tax
    // exemption. The customer detail page surfaces this as a
    // toggle. The bid create flow checks it: taxExempt=true
    // forces taxRateBps=0 on the bid regardless of the org's
    // default tax rate. The bid is the source of truth from
    // then on; flipping this flag after a bid is created has
    // no effect on existing bids (the operator can still
    // override per-bid via Quick Edit).
    taxExempt: Boolean(c.taxExempt),
    createdAt: c.createdAt instanceof Date ? c.createdAt.toISOString() : c.createdAt,
    updatedAt: c.updatedAt instanceof Date ? c.updatedAt.toISOString() : c.updatedAt,
  };
}

// GET /api/customers
customers.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const rows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.orgId, org.id));
  return c.json({ customers: rows.map(serializeCustomer) });
});

// GET /api/customers/:id
customers.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const rows = await db
    .select()
    .from(schema.customers)
    .where(and(eq(schema.customers.id, id), eq(schema.customers.orgId, org.id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ customer: serializeCustomer(rows[0]!) });
});

// POST /api/customers
customers.post('/', async (c) => {
  const parsed = await parseJson<CreateBody>(c, validateCreateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();
  const id = generateId();

  // v4 propagation (PRICING-V4.md, 2026-08-21) — the per-tier
  // customer cap is RETIRED on every paid tier. Free keeps the
  // 15-customer lifetime cap as the conversion lever (a Free
  // operator who hits 15 customers sees the 402 `cap_reached`
  // toast and upgrades to Solo for $19). Paid tiers are
  // uncapped on customers (the only cap that survives v4 is
  // the user count, enforced on the team-invite accept path
  // in `routes/team.ts`).
  //
  // We still call `getOrgEffectiveTier` here because it's
  // the canonical way to resolve the org's tier (and the call
  // is also used by the rest of the route handler below). The
  // Free-only `enforceTierCap` call is gated on `tier === 'free'`
  // so paid tiers skip the COUNT(*) + the cap check entirely.
  const tier = await getOrgEffectiveTier(db, org.id);
  if (tier === 'free') {
    const cap = await enforceTierCap(db, org.id, tier, 'customers');
    if (!cap.allowed) {
      return c.json(cap.response, 402);
    }
  }

  await db.insert(schema.customers).values({
    id,
    orgId: org.id,
    name: body.name,
    address: body.address ?? null,
    zipCode: extractZip(body.address),
    contactName: body.contactName ?? null,
    contactEmail: body.contactEmail ?? null,
    contactPhone: body.contactPhone ?? null,
    notes: body.notes ?? null,
    taxExempt: body.taxExempt ?? false,
    createdAt: now,
    updatedAt: now,
  });

  const rows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, id))
    .limit(1);

  // Instrument: customer_created (week 7).
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'customer_created',
  });

  return c.json({ customer: serializeCustomer(rows[0]!) }, 201);
});

// PATCH /api/customers/:id
customers.patch('/:id', async (c) => {
  const parsed = await parseJson<UpdateBody>(c, validateUpdateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.customers)
    .where(and(eq(schema.customers.id, id), eq(schema.customers.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const updates: Partial<typeof schema.customers.$inferInsert> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.address !== undefined) {
    updates.address = body.address;
    // Always re-extract from the new address so the sort stays correct.
    updates.zipCode = extractZip(body.address);
  }
  if (body.contactName !== undefined) updates.contactName = body.contactName;
  if (body.contactEmail !== undefined) updates.contactEmail = body.contactEmail;
  if (body.contactPhone !== undefined) updates.contactPhone = body.contactPhone;
  if (body.notes !== undefined) updates.notes = body.notes;
  // v2 M2+ H7d.10 polish (2026-08-17) — per-customer tax
  // exemption toggle. Flipping this flag does NOT rewrite
  // history: existing bids carry their own taxRateBps (the
  // bid is the source of truth). Operator can re-issue a bid
  // or override per-bid via Quick Edit.
  if (body.taxExempt !== undefined) updates.taxExempt = body.taxExempt;

  await db
    .update(schema.customers)
    .set(updates)
    .where(and(eq(schema.customers.id, id), eq(schema.customers.orgId, org.id)));

  const updated = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, id))
    .limit(1);
  return c.json({ customer: serializeCustomer(updated[0]!) });
});

// DELETE /api/customers/:id
customers.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // Block delete if any bids or invoices reference this customer.
  const bidRefs = await db
    .select({ id: schema.bids.id })
    .from(schema.bids)
    .where(and(eq(schema.bids.customerId, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRefs.length > 0) {
    return c.json({ error: 'in_use', message: 'Customer has bids. Delete or reassign the bids first.' }, 409);
  }
  const invoiceRefs = await db
    .select({ id: schema.invoices.id })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.customerId, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (invoiceRefs.length > 0) {
    return c.json({ error: 'in_use', message: 'Customer has invoices.' }, 409);
  }

  await db
    .delete(schema.customers)
    .where(and(eq(schema.customers.id, id), eq(schema.customers.orgId, org.id)));
  return c.json({ ok: true });
});

export default customers;
