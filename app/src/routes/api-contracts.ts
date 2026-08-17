/**
 * /api/contracts — Server-side endpoints for the Contracts CRUD
 * (v2 M1 PR4, 2026-08-15).
 *
 * Endpoints:
 *   GET    /api/contracts                   — list contracts (with status filter)
 *   GET    /api/contracts/:id               — get a single contract
 *   POST   /api/contracts                   — create a contract manually
 *   PATCH  /api/contracts/:id               — update (name, dates, flags, notes)
 *   DELETE /api/contracts/:id               — cancel a contract (sets status='cancelled')
 *   POST   /api/contracts/:id/renewal-proposal — generate a DRAFT bid from the snapshot
 *
 * Auth: `requireAuth` on every route. The org is `c.get('org')` from
 * the requireAuth middleware. Tier: Pro+ (per V2-M1.md §0.5.8 + the
 * design doc §6.1 — Solo 1 / Pro 50 / Business 250 / Corporate 1000+).
 * The page-level tier gate is in app-customers-contracts.ts; the
 * API tier-gate lives in the route handlers (the page JS calls
 * these directly).
 *
 * The page-side + the org-level contracts are scoped by
 * `c.get('org').id` (every query joins on org_id). A contract
 * created in org A is invisible from org B even with the same ID.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, isNotNull, lte, gte, sql, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { requireAuth, requireTier, type AppContext, generateId } from '../lib/auth-middleware';
import { createRenewalBid } from '../lib/contract-renewal';
import { updateByOrg } from '../lib/db-safety';
import { publishRealtimeEvent } from '../lib/realtime';

const contractsApi = new Hono<AppContext>();

contractsApi.use('*', requireAuth);

/**
 * Tier gate. Pro+ unlocks contracts (per design doc §6.1).
 * `requireTier('pro')` queries the org's tier from the DB
 * (the in-context `c.get('org')` is an ActiveOrg without tier).
 * Solo and Free orgs get 402 with the upgrade CTA shape.
 */
contractsApi.use('*', requireTier('pro'));

// =============================================================================
// GET /api/contracts — list (with optional status filter)
// =============================================================================
//
// Query params:
//   ?status=active|expiring|expired|cancelled|renewed — single status
//   ?status=expiring — the "Expiring in 30d" windowed view (computed:
//                     end_date < now+30d AND status='active')

contractsApi.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const statusFilter = c.req.query('status');
  const now = Date.now();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

  let where: any = eq(schema.contracts.orgId, org.id);
  if (statusFilter === 'expiring') {
    // The windowed view — derived from active contracts with a
    // near-future end_date. Not a stored status.
    where = and(
      where,
      eq(schema.contracts.status, 'active'),
      isNotNull(schema.contracts.endDate),
      lte(schema.contracts.endDate, new Date(now + thirtyDaysMs)),
    );
  } else if (
    statusFilter === 'active' ||
    statusFilter === 'expired' ||
    statusFilter === 'cancelled' ||
    statusFilter === 'renewed'
  ) {
    where = and(where, eq(schema.contracts.status, statusFilter));
  }

  const rows = await db
    .select({
      id: schema.contracts.id,
      name: schema.contracts.name,
      customerId: schema.contracts.customerId,
      customerName: schema.customers.name,
      startDate: schema.contracts.startDate,
      endDate: schema.contracts.endDate,
      status: schema.contracts.status,
      renewalFlag: schema.contracts.renewalFlag,
      lineItems: schema.contracts.lineItems,
      sourceContractId: schema.contracts.sourceContractId,
      sourceBidId: schema.contracts.sourceBidId,
      createdAt: schema.contracts.createdAt,
    })
    .from(schema.contracts)
    .leftJoin(schema.customers, eq(schema.customers.id, schema.contracts.customerId))
    .where(where)
    .orderBy(asc(schema.contracts.status), desc(schema.contracts.endDate));

  // Annotate each row with daysToExpiry for the UI (avoids the
  // page computing it N times in JS).
  const annotated = rows.map((r) => {
    let daysToExpiry: number | null = null;
    if (r.endDate) {
      const diff = r.endDate.getTime() - now;
      daysToExpiry = Math.floor(diff / (24 * 60 * 60 * 1000));
    }
    const lineItemCount = r.lineItems ? JSON.parse(r.lineItems).length : 0;
    return { ...r, daysToExpiry, lineItemCount };
  });

  return c.json({ contracts: annotated });
});

// =============================================================================
// GET /api/contracts/:id — single contract (for the detail popup)
// =============================================================================

contractsApi.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const rows = await db
    .select({
      id: schema.contracts.id,
      name: schema.contracts.name,
      customerId: schema.contracts.customerId,
      customerName: schema.customers.name,
      startDate: schema.contracts.startDate,
      endDate: schema.contracts.endDate,
      status: schema.contracts.status,
      renewalFlag: schema.contracts.renewalFlag,
      autoRenew: schema.contracts.autoRenew,
      lineItems: schema.contracts.lineItems,
      notes: schema.contracts.notes,
      sourceContractId: schema.contracts.sourceContractId,
      sourceBidId: schema.contracts.sourceBidId,
      createdAt: schema.contracts.createdAt,
      updatedAt: schema.contracts.updatedAt,
    })
    .from(schema.contracts)
    .leftJoin(schema.customers, eq(schema.customers.id, schema.contracts.customerId))
    .where(and(eq(schema.contracts.id, id), eq(schema.contracts.orgId, org.id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const r = rows[0]!;
  let lineItemsParsed: any[] = [];
  if (r.lineItems) {
    try { lineItemsParsed = JSON.parse(r.lineItems); } catch { /* malformed JSON — return as empty */ }
  }
  return c.json({ contract: { ...r, lineItemsParsed } });
});

// =============================================================================
// POST /api/contracts — create a contract manually
// =============================================================================
//
// Body: { customerId, name, startDate?, endDate?, renewalFlag?, lineItems? }
// For manual contracts (no source bid), lineItems may be omitted — the
// operator can edit on the contract detail popup or generate from a
// bid later.

contractsApi.post('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const body = await c.req.json().catch(() => ({}));
  const customerId = typeof body.customerId === 'string' ? body.customerId : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!customerId) return c.json({ error: 'missing_customer' }, 400);
  if (!name) return c.json({ error: 'missing_name' }, 400);
  if (name.length > 200) return c.json({ error: 'name_too_long' }, 400);

  // Validate the customer is in this org
  const cust = await db
    .select({ id: schema.customers.id, name: schema.customers.name })
    .from(schema.customers)
    .where(and(eq(schema.customers.id, customerId), eq(schema.customers.orgId, org.id)))
    .limit(1);
  if (cust.length === 0) return c.json({ error: 'invalid_customer' }, 400);
  const customerName = cust[0]!.name;

  // Optional start/end dates (epoch ms). The Q5.1 default is
  // now() if startDate is omitted; the Q5.2 default is NULL
  // (open-ended) if endDate is omitted.
  const startDate = typeof body.startDate === 'number' ? new Date(body.startDate) : new Date();
  const endDate = typeof body.endDate === 'number' ? new Date(body.endDate) : null;
  const renewalFlag = body.renewalFlag === true ? 1 : 0;
  const lineItems = Array.isArray(body.lineItems) ? JSON.stringify(body.lineItems) : null;

  const id = generateId();
  const now = new Date();
  await db.insert(schema.contracts).values({
    id,
    orgId: org.id,
    customerId,
    name,
    startDate,
    endDate,
    renewalFlag,
    autoRenew: 0,
    status: 'active',
    lineItems,
    notes: null,
    createdAt: now,
    updatedAt: now,
  });

  // v2 M2+ H5.5 (2026-08-17) — broadcast a `contract_created`
  // realtime event to the org's DO so the customer list
  // (and any other subscribed view) updates within 2s.
  // Per DB-HARDEN.md §5.14 (H5.5 spec): the publish is
  // best-effort + waitUntil'd (H5.1 §5.10 contract).
  publishRealtimeEvent(
    c.env,
    org.id,
    {
      type: 'contract_created',
      payload: { contractId: id, customerId, customerName },
    },
    c
  );

  return c.json({ contract: { id, name, customerId, startDate, endDate, renewalFlag, status: 'active' } });
});

// =============================================================================
// PATCH /api/contracts/:id — update (name, dates, flags, notes)
// =============================================================================
//
// Allowed fields: name, startDate, endDate, renewalFlag, autoRenew, notes.
// The status transition (active → expired → renewed → cancelled) is
// handled by the contract-lifecycle sub-actions (DELETE for cancel,
// the renewal flow for renewed). This endpoint is for the operator's
// normal edits (rename, change dates, toggle renewal).

contractsApi.patch('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const body = await c.req.json().catch(() => ({}));

  // Load + org check
  const rows = await db
    .select()
    .from(schema.contracts)
    .where(and(eq(schema.contracts.id, id), eq(schema.contracts.orgId, org.id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (typeof body.name === 'string' && body.name.trim().length > 0) {
    updates.name = body.name.trim().slice(0, 200);
  }
  if (typeof body.startDate === 'number') {
    updates.startDate = new Date(body.startDate);
  } else if (body.startDate === null) {
    updates.startDate = null;
  }
  if (typeof body.endDate === 'number') {
    updates.endDate = new Date(body.endDate);
  } else if (body.endDate === null) {
    // Q5.2: setting endDate to null means "open-ended".
    updates.endDate = null;
  }
  if (typeof body.renewalFlag === 'boolean') {
    updates.renewalFlag = body.renewalFlag ? 1 : 0;
  }
  if (typeof body.autoRenew === 'boolean') {
    updates.autoRenew = body.autoRenew ? 1 : 0;
  }
  if (typeof body.notes === 'string') {
    updates.notes = body.notes;
  }

  await updateByOrg(db, schema.contracts, org.id).set(updates).where(and(eq(schema.contracts.orgId, org.id), eq(schema.contracts.id, id)));
  return c.json({ ok: true });
});

// =============================================================================
// DELETE /api/contracts/:id — cancel (soft delete; sets status='cancelled')
// =============================================================================
//
// We don't hard-delete contracts — the contract may be referenced by
// schedule_entries (the FK is ON DELETE SET NULL, so a hard delete
// would silently detach the entries). A cancelled contract stays
// visible in the "Cancelled" filter group so the operator has a
// record of the work that was done.
//
// For full data removal (admin-only), the operator can use a future
// admin tool. PR4 ships the soft delete only.

contractsApi.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const rows = await db
    .select({ status: schema.contracts.status })
    .from(schema.contracts)
    .where(and(eq(schema.contracts.id, id), eq(schema.contracts.orgId, org.id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  if (rows[0]!.status === 'cancelled') {
    return c.json({ ok: true, alreadyCancelled: true });
  }
  await db
    .update(schema.contracts)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(eq(schema.contracts.id, id));
  return c.json({ ok: true });
});

// =============================================================================
// POST /api/contracts/:id/renewal-proposal — generate a DRAFT bid
// =============================================================================
//
// Wraps the createRenewalBid helper. Returns the new bid's ID so
// the page can navigate to it (or the bid workspace). The bid is
// created in status='draft' with bids.source_contract_id set.

contractsApi.post('/:id/renewal-proposal', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const user = c.get('user');
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);
  const body = await c.req.json().catch(() => ({}));
  const title = typeof body.title === 'string' ? body.title.trim() : undefined;
  try {
    const result = await createRenewalBid(c.env, org.id, user.id, id, { title });

    // v2 M2+ H5.5 (2026-08-17) — broadcast a `contract_renewed`
    // realtime event. The customer list toast says
    // "Renewal proposed: {customerName}". The bid was created
    // in the createRenewalBid helper (inserts a new DRAFT bid
    // pointing at the contract). Best-effort + waitUntil'd
    // (H5.1 §5.10 contract). The customerName is loaded from
    // the customer table (the contract has customerId but not
    // customerName — a 2nd SELECT is the cleanest lookup).
    const custRow = await db
      .select({ name: schema.customers.name })
      .from(schema.customers)
      .where(and(
        eq(schema.customers.id, result.contract.customerId),
        eq(schema.customers.orgId, org.id)
      ))
      .limit(1);
    const customerName = custRow[0]?.name ?? '(unknown)';

    publishRealtimeEvent(
      c.env,
      org.id,
      {
        type: 'contract_renewed',
        payload: {
          contractId: result.contract.id,
          customerId: result.contract.customerId,
          customerName,
        },
      },
      c
    );

    return c.json({ bidId: result.bid.id, contractId: result.contract.id });
  } catch (e: any) {
    if (e?.message === 'contract_not_found') {
      return c.json({ error: 'not_found' }, 404);
    }
    if (e?.message === 'contract_not_renewable') {
      return c.json(
        { error: 'contract_not_renewable', message: 'This contract cannot be renewed (it is cancelled, expired, or already renewed).' },
        400
      );
    }
    throw e;
  }
});

export default contractsApi;
