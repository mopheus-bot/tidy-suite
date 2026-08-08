/**
 * /api/prospects — Prospect CRUD.
 *
 * A prospect is a lead in the sales pipeline. They get a name, source,
 * status, contact info, and notes. The full pipeline (kanban) is built
 * on top of these primitives in the HTML routes.
 *
 * Routes:
 *   GET    /api/prospects             — list prospects for the active org
 *                                        (filterable by status, source)
 *   GET    /api/prospects/:id         — get a specific prospect
 *   POST   /api/prospects             — create a new prospect
 *   PATCH  /api/prospects/:id         — update fields (name, status, notes, etc.)
 *   DELETE /api/prospects/:id         — delete (only if no bids reference it)
 *   POST   /api/prospects/:id/convert — convert to a customer (creates the
 *                                        customer row, links existing bids,
 *                                        sets prospect.status='won')
 *
 * Pipeline status state machine (matches bids, but no share/view auto-bump):
 *   new → contacted | quoted | lost
 *   contacted → quoted | won | lost
 *   quoted → won | lost
 *   won → (terminal in v1)
 *   lost → new (re-engage)
 *
 * Usage events (week 7): the POST handler records `customer_created` ONLY
 * when the prospect converts via /convert. Creating a prospect itself
 * isn't a strong enough signal — the operator adds many of these from
 * the marketing intake and we don't want to inflate the trial health
 * score on every import.
 *
 * The marketing site public intake form posts to /api/intake/prospect
 * (a separate, unauthenticated endpoint) and lands in the same table.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';

const prospects = new Hono<AppContext>();

prospects.use('*', requireAuth);

export type ProspectStatus = 'new' | 'contacted' | 'quoted' | 'won' | 'lost';
export type ProspectSource = 'web_form' | 'referral' | 'manual' | 'import';

/**
 * Prospect status state machine. Exported so the HTML routes and tests
 * can share the rules.
 */
export const PROSPECT_STATUS_TRANSITIONS: Record<ProspectStatus, readonly ProspectStatus[]> = {
  new: ['contacted', 'quoted', 'lost'],
  contacted: ['quoted', 'won', 'lost'],
  quoted: ['won', 'lost'],
  won: [],
  lost: ['new'], // re-engage
};

export function canTransitionProspectStatus(from: string, to: string): boolean {
  const allowed = PROSPECT_STATUS_TRANSITIONS[from as ProspectStatus];
  return Array.isArray(allowed) && allowed.includes(to as ProspectStatus);
}

type CreateBody = {
  name: string;
  source?: ProspectSource;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  status?: ProspectStatus;
  notes?: string;
};

function validateCreateBody(raw: unknown): CreateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || r.name.trim().length === 0) return { error: 'name is required' };
  if (r.name.length > 200) return { error: 'name must be ≤ 200 chars' };
  if (r.source !== undefined) {
    if (typeof r.source !== 'string') return { error: 'source must be a string' };
    if (!['web_form', 'referral', 'manual', 'import'].includes(r.source)) {
      return { error: 'source must be one of: web_form, referral, manual, import' };
    }
  }
  if (r.status !== undefined) {
    if (typeof r.status !== 'string') return { error: 'status must be a string' };
    if (!['new', 'contacted', 'quoted', 'won', 'lost'].includes(r.status)) {
      return { error: 'status must be one of: new, contacted, quoted, won, lost' };
    }
  }
  for (const k of ['contactName', 'contactEmail', 'contactPhone', 'notes'] as const) {
    if (r[k] !== undefined && r[k] !== null && typeof r[k] !== 'string') {
      return { error: `${k} must be a string` };
    }
  }
  if (typeof r.contactEmail === 'string' && r.contactEmail.length > 0 && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.contactEmail)) {
    return { error: 'contactEmail is not a valid email' };
  }
  const out: CreateBody = { name: r.name.trim() };
  if (typeof r.source === 'string') out.source = r.source as ProspectSource;
  if (typeof r.status === 'string') out.status = r.status as ProspectStatus;
  if (typeof r.contactName === 'string') out.contactName = r.contactName;
  if (typeof r.contactEmail === 'string' && r.contactEmail.length > 0) out.contactEmail = r.contactEmail;
  if (typeof r.contactPhone === 'string') out.contactPhone = r.contactPhone;
  if (typeof r.notes === 'string') out.notes = r.notes;
  return out;
}

type UpdateBody = Partial<CreateBody>;

function validateUpdateBody(raw: unknown): UpdateBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length === 0) return { error: 'No fields to update' };
  // The status field has its own validator (state machine) — call it separately.
  if (r.status !== undefined) {
    if (typeof r.status !== 'string' || !['new', 'contacted', 'quoted', 'won', 'lost'].includes(r.status)) {
      return { error: 'status must be one of: new, contacted, quoted, won, lost' };
    }
  }
  const fake: Record<string, unknown> = { name: r.name ?? '__keep__' };
  for (const k of ['source', 'contactName', 'contactEmail', 'contactPhone', 'notes'] as const) {
    fake[k] = r[k];
  }
  const result = validateCreateBody(fake);
  if ('error' in result) return result;
  const out: UpdateBody = {};
  if (r.name !== undefined) out.name = result.name;
  if (r.source !== undefined) out.source = result.source;
  if (r.status !== undefined) out.status = r.status as ProspectStatus;
  if (r.contactName !== undefined) out.contactName = result.contactName;
  if (r.contactEmail !== undefined) out.contactEmail = result.contactEmail;
  if (r.contactPhone !== undefined) out.contactPhone = result.contactPhone;
  if (r.notes !== undefined) out.notes = result.notes;
  return out;
}

function serializeProspect(p: typeof schema.prospects.$inferSelect) {
  return {
    id: p.id,
    orgId: p.orgId,
    source: p.source,
    name: p.name,
    contactName: p.contactName,
    contactEmail: p.contactEmail,
    contactPhone: p.contactPhone,
    status: p.status,
    notes: p.notes,
    createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
    updatedAt: p.updatedAt instanceof Date ? p.updatedAt.toISOString() : p.updatedAt,
  };
}

const VALID_PROSPECT_STATUSES = ['new', 'contacted', 'quoted', 'won', 'lost'] as const;
const VALID_PROSPECT_SOURCES = ['web_form', 'referral', 'manual', 'import'] as const;

// GET /api/prospects
prospects.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const status = c.req.query('status');
  const source = c.req.query('source');

  const filters = [eq(schema.prospects.orgId, org.id)];
  if (status && (VALID_PROSPECT_STATUSES as readonly string[]).includes(status)) {
    filters.push(eq(schema.prospects.status, status as ProspectStatus));
  }
  if (source && (VALID_PROSPECT_SOURCES as readonly string[]).includes(source)) {
    filters.push(eq(schema.prospects.source, source as ProspectSource));
  }

  const rows = await db
    .select()
    .from(schema.prospects)
    .where(and(...filters))
    .orderBy(desc(schema.prospects.updatedAt));

  return c.json({ prospects: rows.map(serializeProspect) });
});

// GET /api/prospects/:id
prospects.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const rows = await db
    .select()
    .from(schema.prospects)
    .where(and(eq(schema.prospects.id, id), eq(schema.prospects.orgId, org.id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  return c.json({ prospect: serializeProspect(rows[0]!) });
});

// POST /api/prospects
prospects.post('/', async (c) => {
  const parsed = await parseJson<CreateBody>(c, validateCreateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();
  const id = generateId();

  await db.insert(schema.prospects).values({
    id,
    orgId: org.id,
    source: body.source ?? 'manual',
    name: body.name,
    contactName: body.contactName ?? null,
    contactEmail: body.contactEmail ?? null,
    contactPhone: body.contactPhone ?? null,
    status: body.status ?? 'new',
    notes: body.notes ?? null,
    createdAt: now,
    updatedAt: now,
  });

  const rows = await db
    .select()
    .from(schema.prospects)
    .where(eq(schema.prospects.id, id))
    .limit(1);

  return c.json({ prospect: serializeProspect(rows[0]!) }, 201);
});

// PATCH /api/prospects/:id
prospects.patch('/:id', async (c) => {
  const parsed = await parseJson<UpdateBody>(c, validateUpdateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.prospects)
    .where(and(eq(schema.prospects.id, id), eq(schema.prospects.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  // If status is changing, validate the transition.
  if (body.status !== undefined && body.status !== existing[0]!.status) {
    if (!canTransitionProspectStatus(existing[0]!.status, body.status)) {
      const allowed = PROSPECT_STATUS_TRANSITIONS[existing[0]!.status as ProspectStatus] ?? [];
      return c.json(
        {
          error: 'invalid_transition',
          message: `Cannot transition prospect from '${existing[0]!.status}' to '${body.status}'.`,
          allowedNext: allowed,
        },
        409
      );
    }
  }

  const updates: Partial<typeof schema.prospects.$inferInsert> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.source !== undefined) updates.source = body.source;
  if (body.status !== undefined) updates.status = body.status;
  if (body.contactName !== undefined) updates.contactName = body.contactName;
  if (body.contactEmail !== undefined) updates.contactEmail = body.contactEmail;
  if (body.contactPhone !== undefined) updates.contactPhone = body.contactPhone;
  if (body.notes !== undefined) updates.notes = body.notes;

  await db
    .update(schema.prospects)
    .set(updates)
    .where(and(eq(schema.prospects.id, id), eq(schema.prospects.orgId, org.id)));

  const updated = await db
    .select()
    .from(schema.prospects)
    .where(eq(schema.prospects.id, id))
    .limit(1);
  return c.json({ prospect: serializeProspect(updated[0]!) });
});

// DELETE /api/prospects/:id
prospects.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  // Block delete if any bids reference this prospect. Otherwise we'd leave
  // dangling FK references.
  const bidRefs = await db
    .select({ id: schema.bids.id })
    .from(schema.bids)
    .where(and(eq(schema.bids.prospectId, id), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRefs.length > 0) {
    return c.json(
      { error: 'in_use', message: 'Prospect has bids. Delete or reassign the bids first.' },
      409
    );
  }

  await db
    .delete(schema.prospects)
    .where(and(eq(schema.prospects.id, id), eq(schema.prospects.orgId, org.id)));
  return c.json({ ok: true });
});

// POST /api/prospects/:id/convert — convert a prospect to a customer.
// Creates the customer row from the prospect's contact data, links any
// existing bids (sets bid.customerId to the new customer, clears
// bid.prospectId), and marks the prospect as 'won'.
//
// Returns: { customer, prospect, convertedBids: number }
type ConvertBody = {
  /** When set, use this as the customer name instead of the prospect's name. */
  name?: string;
  /** When set, use this as the customer address (otherwise customer has none). */
  address?: string;
};

function validateConvertBody(raw: unknown): ConvertBody | { error: string } {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  const out: ConvertBody = {};
  if (r.name !== undefined) {
    if (typeof r.name !== 'string') return { error: 'name must be a string' };
    if (r.name.trim().length === 0) return { error: 'name must not be empty' };
    if (r.name.length > 200) return { error: 'name must be ≤ 200 chars' };
    out.name = r.name.trim();
  }
  if (r.address !== undefined) {
    if (typeof r.address !== 'string') return { error: 'address must be a string' };
    out.address = r.address;
  }
  return out;
}

prospects.post('/:id/convert', async (c) => {
  const parsed = await parseJson<ConvertBody>(c, validateConvertBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.prospects)
    .where(and(eq(schema.prospects.id, id), eq(schema.prospects.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  const prospect = existing[0]!;

  if (prospect.status === 'won') {
    return c.json(
      { error: 'already_won', message: 'Prospect is already won — conversion has already happened.' },
      409
    );
  }
  if (prospect.status === 'lost') {
    return c.json(
      {
        error: 'lost_prospect',
        message: 'This prospect is marked lost. Re-engage (status → new) before converting.',
      },
      409
    );
  }

  const now = new Date();
  const customerId = generateId();

  // Create the customer from the prospect's contact data.
  await db.insert(schema.customers).values({
    id: customerId,
    orgId: org.id,
    name: body.name ?? prospect.name,
    address: body.address ?? null,
    contactName: prospect.contactName,
    contactEmail: prospect.contactEmail,
    contactPhone: prospect.contactPhone,
    notes: prospect.notes
      ? `${prospect.notes}\n\n[Converted from prospect on ${new Date(now).toISOString().slice(0, 10)}]`
      : `Converted from prospect on ${new Date(now).toISOString().slice(0, 10)}.`,
    createdAt: now,
    updatedAt: now,
  });

  // Link any existing bids: set customerId, clear prospectId.
  // (The schema is FK to both, so we set them independently.)
  const linkedBids = await db
    .update(schema.bids)
    .set({ customerId, prospectId: null, updatedAt: now })
    .where(and(eq(schema.bids.prospectId, id), eq(schema.bids.orgId, org.id)))
    .returning({ id: schema.bids.id });

  // Mark the prospect as won.
  await db
    .update(schema.prospects)
    .set({ status: 'won', updatedAt: now })
    .where(eq(schema.prospects.id, id));

  // Read back.
  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, customerId))
    .limit(1);
  const prospectRows = await db
    .select()
    .from(schema.prospects)
    .where(eq(schema.prospects.id, id))
    .limit(1);

  // Instrument: customer_created (week 7). The conversion IS the
  // customer creation event in the eyes of the trial health score.
  await recordEvent(c.env.DB, {
    orgId: org.id,
    userId: c.get('user').id,
    type: 'customer_created',
    metadata: { source: 'prospect_conversion', prospectId: id },
  });

  return c.json(
    {
      customer: {
        id: customerRows[0]!.id,
        orgId: customerRows[0]!.orgId,
        name: customerRows[0]!.name,
        address: customerRows[0]!.address,
        contactName: customerRows[0]!.contactName,
        contactEmail: customerRows[0]!.contactEmail,
        contactPhone: customerRows[0]!.contactPhone,
        notes: customerRows[0]!.notes,
        createdAt: customerRows[0]!.createdAt instanceof Date ? customerRows[0]!.createdAt.toISOString() : customerRows[0]!.createdAt,
        updatedAt: customerRows[0]!.updatedAt instanceof Date ? customerRows[0]!.updatedAt.toISOString() : customerRows[0]!.updatedAt,
      },
      prospect: serializeProspect(prospectRows[0]!),
      convertedBids: linkedBids.length,
    },
    201
  );
});

// Re-export the serializers for the HTML routes.
export { serializeProspect };

export default prospects;
