/**
 * /api/invoices — Invoice CRUD, manual payment recording, PDF.
 *
 * v0.8 (week 9) — invoicing engine v1.
 *
 * Routes (all auth-required, all org-scoped):
 *   GET    /api/invoices                       — list with status / customer filters
 *   GET    /api/invoices/:id                   — get a single invoice with line items + payments
 *   POST   /api/invoices                       — create a draft invoice (manually or from a bid)
 *   PATCH  /api/invoices/:id                   — update draft fields (notes, dueDate, taxCents)
 *   DELETE /api/invoices/:id                   — delete a draft (sent/paid/overdue are archived)
 *   POST   /api/invoices/:id/send              — mark as sent (sets sentAt, status='sent')
 *   POST   /api/invoices/:id/payment           — record a manual payment (cash / check / wire)
 *   DELETE /api/invoices/:id/payment/:paymentId — void a payment (refund / failed)
 *   POST   /api/invoices/:id/pdf               — render the invoice PDF and save it to R2
 *   GET    /api/invoices/:id/pdf               — serve the saved PDF binary (Content-Type: application/pdf)
 *   POST   /api/invoices/:id/checkout          — create a Stripe checkout session (week 9 chunk 3)
 *   GET    /api/invoices/:id/public            — public read of an invoice (for /pay/:id page)
 *
 * Free-tier awareness: R2 is free up to 10GB-month. Invoice PDFs are
 * ~30-80KB each; 10GB = ~125K-300K invoices. v1 won't come close to the
 * limit. Stripe Checkout: 2.9% + 30¢ per card charge. ACH in v2.
 *
 * Schema notes:
 *   - invoiceNumber is unique per org (orgId, invoiceNumber)
 *   - subtotalCents = sum(lineItems.totalCents)
 *   - taxCents = 0 in v1 (UI lets the operator override before sending)
 *   - totalCents = subtotalCents + taxCents
 *   - status: 'draft' | 'sent' | 'paid' | 'overdue' | 'void'
 *   - payments: separate table; sum of succeeded payments → invoice.paidAt
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';
import { deleteByOrg, queryByOrg, updateByOrg } from '../lib/db-safety';

const invoices = new Hono<AppContext>();

invoices.use('*', requireAuth);

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'void';

const VALID_INVOICE_STATUSES: InvoiceStatus[] = ['draft', 'sent', 'paid', 'overdue', 'void'];

// =============================================================================
// Helpers
// =============================================================================

/** Generate a per-org-unique invoice number. v1: INV-0001, INV-0002, ... */
async function nextInvoiceNumber(env: AppContext['Bindings'], orgId: string): Promise<string> {
  const db = getDb(env.DB);
  // Count this org's existing invoices. Use sql COUNT to keep the query cheap.
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.invoices)
    .where(eq(schema.invoices.orgId, orgId));
  const n = (result[0]?.count ?? 0) + 1;
  return `INV-${String(n).padStart(4, '0')}`;
}

function serializeInvoice(i: typeof schema.invoices.$inferSelect) {
  return {
    id: i.id,
    orgId: i.orgId,
    customerId: i.customerId,
    bidId: i.bidId,
    invoiceNumber: i.invoiceNumber,
    status: i.status,
    subtotalCents: i.subtotalCents,
    taxCents: i.taxCents,
    totalCents: i.totalCents,
    dueDate: i.dueDate ? (i.dueDate instanceof Date ? i.dueDate.toISOString() : i.dueDate) : null,
    paidAt: i.paidAt ? (i.paidAt instanceof Date ? i.paidAt.toISOString() : i.paidAt) : null,
    notes: i.notes,
    pdfR2Key: i.pdfR2Key,
    createdAt: i.createdAt instanceof Date ? i.createdAt.toISOString() : i.createdAt,
    updatedAt: i.updatedAt instanceof Date ? i.updatedAt.toISOString() : i.updatedAt,
  };
}

function serializeLineItem(li: typeof schema.invoiceLineItems.$inferSelect) {
  return {
    id: li.id,
    invoiceId: li.invoiceId,
    description: li.description,
    qtyX100: li.qtyX100,
    rateCents: li.rateCents,
    totalCents: li.totalCents,
    sortOrder: li.sortOrder,
  };
}

function serializePayment(p: typeof schema.payments.$inferSelect) {
  return {
    id: p.id,
    invoiceId: p.invoiceId,
    stripePaymentId: p.stripePaymentId,
    amountCents: p.amountCents,
    status: p.status,
    method: p.method,
    paidAt: p.paidAt ? (p.paidAt instanceof Date ? p.paidAt.toISOString() : p.paidAt) : null,
    createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
  };
}

// =============================================================================
// Validators
// =============================================================================

type CreateLineItemInput = {
  description: string;
  qtyX100: number;
  rateCents: number;
  /** Optional; defaults to qty * rate. */
  totalCents?: number;
  sortOrder?: number;
};

type CreateInvoiceBody = {
  customerId: string;
  bidId?: string;
  invoiceNumber?: string;
  dueDate?: number; // epoch ms
  taxCents?: number;
  notes?: string;
  lineItems: CreateLineItemInput[];
};

function validateLineItem(raw: unknown, idx: number): CreateLineItemInput | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: `lineItems[${idx}] must be an object` };
  const r = raw as Record<string, unknown>;
  if (typeof r.description !== 'string' || r.description.trim().length === 0) {
    return { error: `lineItems[${idx}].description is required` };
  }
  if (r.description.length > 500) return { error: `lineItems[${idx}].description must be ≤ 500 chars` };
  if (typeof r.qtyX100 !== 'number' || !Number.isInteger(r.qtyX100) || r.qtyX100 < 0) {
    return { error: `lineItems[${idx}].qtyX100 must be a non-negative integer` };
  }
  if (typeof r.rateCents !== 'number' || !Number.isInteger(r.rateCents) || r.rateCents < 0) {
    return { error: `lineItems[${idx}].rateCents must be a non-negative integer` };
  }
  if (r.totalCents !== undefined && (typeof r.totalCents !== 'number' || !Number.isInteger(r.totalCents) || r.totalCents < 0)) {
    return { error: `lineItems[${idx}].totalCents must be a non-negative integer` };
  }
  if (r.sortOrder !== undefined && (typeof r.sortOrder !== 'number' || !Number.isInteger(r.sortOrder))) {
    return { error: `lineItems[${idx}].sortOrder must be an integer` };
  }
  const out: CreateLineItemInput = {
    description: r.description.trim(),
    qtyX100: r.qtyX100,
    rateCents: r.rateCents,
  };
  if (typeof r.totalCents === 'number') out.totalCents = r.totalCents;
  if (typeof r.sortOrder === 'number') out.sortOrder = r.sortOrder;
  return out;
}

function validateCreateBody(raw: unknown): CreateInvoiceBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.customerId !== 'string' || r.customerId.length === 0) return { error: 'customerId is required' };
  if (r.bidId !== undefined && typeof r.bidId !== 'string') return { error: 'bidId must be a string' };
  if (r.invoiceNumber !== undefined && typeof r.invoiceNumber !== 'string') return { error: 'invoiceNumber must be a string' };
  if (r.invoiceNumber !== undefined && r.invoiceNumber.length > 50) return { error: 'invoiceNumber must be ≤ 50 chars' };
  if (r.dueDate !== undefined && (typeof r.dueDate !== 'number' || !Number.isInteger(r.dueDate))) {
    return { error: 'dueDate must be an epoch ms integer' };
  }
  if (r.taxCents !== undefined && (typeof r.taxCents !== 'number' || !Number.isInteger(r.taxCents) || r.taxCents < 0)) {
    return { error: 'taxCents must be a non-negative integer' };
  }
  if (r.notes !== undefined && r.notes !== null) {
    if (typeof r.notes !== 'string') return { error: 'notes must be a string' };
    if (r.notes.length > 2000) return { error: 'notes must be ≤ 2000 chars' };
  }
  if (!Array.isArray(r.lineItems) || r.lineItems.length === 0) {
    return { error: 'lineItems is required and must be non-empty' };
  }
  if (r.lineItems.length > 200) return { error: 'lineItems is capped at 200 per invoice' };
  const items: CreateLineItemInput[] = [];
  for (let i = 0; i < r.lineItems.length; i++) {
    const result = validateLineItem(r.lineItems[i], i);
    if ('error' in result) return result;
    items.push(result);
  }
  const out: CreateInvoiceBody = {
    customerId: r.customerId,
    lineItems: items,
  };
  if (typeof r.bidId === 'string') out.bidId = r.bidId;
  if (typeof r.invoiceNumber === 'string' && r.invoiceNumber.length > 0) out.invoiceNumber = r.invoiceNumber;
  if (typeof r.dueDate === 'number') out.dueDate = r.dueDate;
  if (typeof r.taxCents === 'number') out.taxCents = r.taxCents;
  if (typeof r.notes === 'string') out.notes = r.notes;
  return out;
}

type UpdateInvoiceBody = Partial<{
  invoiceNumber: string;
  dueDate: number | null;
  taxCents: number;
  notes: string | null;
  status: InvoiceStatus;
}>;

function validateUpdateBody(raw: unknown): UpdateInvoiceBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length === 0) return { error: 'No fields to update' };
  if (r.invoiceNumber !== undefined && (typeof r.invoiceNumber !== 'string' || r.invoiceNumber.length === 0)) {
    return { error: 'invoiceNumber must be a non-empty string' };
  }
  if (r.dueDate !== undefined && r.dueDate !== null && (typeof r.dueDate !== 'number' || !Number.isInteger(r.dueDate))) {
    return { error: 'dueDate must be an epoch ms integer or null' };
  }
  if (r.taxCents !== undefined && (typeof r.taxCents !== 'number' || !Number.isInteger(r.taxCents) || r.taxCents < 0)) {
    return { error: 'taxCents must be a non-negative integer' };
  }
  if (r.notes !== undefined && r.notes !== null && typeof r.notes !== 'string') {
    return { error: 'notes must be a string or null' };
  }
  if (r.status !== undefined) {
    if (typeof r.status !== 'string' || !VALID_INVOICE_STATUSES.includes(r.status as InvoiceStatus)) {
      return { error: `status must be one of: ${VALID_INVOICE_STATUSES.join(', ')}` };
    }
  }
  const out: UpdateInvoiceBody = {};
  if (typeof r.invoiceNumber === 'string') out.invoiceNumber = r.invoiceNumber;
  if (r.dueDate !== undefined) out.dueDate = r.dueDate as number | null;
  if (typeof r.taxCents === 'number') out.taxCents = r.taxCents;
  if (r.notes !== undefined) out.notes = r.notes as string | null;
  if (typeof r.status === 'string') out.status = r.status as InvoiceStatus;
  return out;
}

type RecordPaymentBody = {
  amountCents: number;
  method: 'card' | 'ach' | 'wire' | 'cash' | 'check' | 'other';
  paidAt?: number;
  stripePaymentId?: string;
  status?: 'pending' | 'succeeded' | 'failed' | 'refunded';
};

function validatePaymentBody(raw: unknown): RecordPaymentBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.amountCents !== 'number' || !Number.isInteger(r.amountCents) || r.amountCents < 1) {
    return { error: 'amountCents must be a positive integer' };
  }
  if (typeof r.method !== 'string' || !['card', 'ach', 'wire', 'cash', 'check', 'other'].includes(r.method)) {
    return { error: 'method must be one of: card, ach, wire, cash, check, other' };
  }
  if (r.paidAt !== undefined && (typeof r.paidAt !== 'number' || !Number.isInteger(r.paidAt))) {
    return { error: 'paidAt must be an epoch ms integer' };
  }
  if (r.stripePaymentId !== undefined && typeof r.stripePaymentId !== 'string') {
    return { error: 'stripePaymentId must be a string' };
  }
  if (r.status !== undefined && (typeof r.status !== 'string' || !['pending', 'succeeded', 'failed', 'refunded'].includes(r.status))) {
    return { error: 'status must be one of: pending, succeeded, failed, refunded' };
  }
  const out: RecordPaymentBody = {
    amountCents: r.amountCents,
    method: r.method as RecordPaymentBody['method'],
  };
  if (typeof r.paidAt === 'number') out.paidAt = r.paidAt;
  if (typeof r.stripePaymentId === 'string') out.stripePaymentId = r.stripePaymentId;
  if (typeof r.status === 'string') out.status = r.status as RecordPaymentBody['status'];
  return out;
}

// =============================================================================
// Routes
// =============================================================================

// GET /api/invoices
invoices.get('/', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const status = c.req.query('status');
  const customerId = c.req.query('customerId');
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '50', 10) || 50, 1), 200);

  const filters = [eq(schema.invoices.orgId, org.id)];
  if (status && VALID_INVOICE_STATUSES.includes(status as InvoiceStatus)) {
    filters.push(eq(schema.invoices.status, status as InvoiceStatus));
  }
  if (customerId) filters.push(eq(schema.invoices.customerId, customerId));

  const rows = await db
    .select()
    .from(schema.invoices)
    .where(and(...filters))
    .orderBy(desc(schema.invoices.createdAt))
    .limit(limit);

  return c.json({ invoices: rows.map(serializeInvoice) });
});

// GET /api/invoices/:id
invoices.get('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const rows = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);

  const lineItems = await db
    .select()
    .from(schema.invoiceLineItems)
    .where(eq(schema.invoiceLineItems.invoiceId, id));
  lineItems.sort((a, b) => a.sortOrder - b.sortOrder);

  const payments = await db
    .select()
    .from(schema.payments)
    .where(eq(schema.payments.invoiceId, id));
  payments.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  return c.json({
    invoice: serializeInvoice(rows[0]!),
    lineItems: lineItems.map(serializeLineItem),
    payments: payments.map(serializePayment),
  });
});

// GET /api/invoices/:id/public — public, no auth, for /pay/:id page.
// Only returns what a customer needs: invoice number, line items,
// total, status, prepared-by name, customer name. NEVER contact info,
// NEVER notes (could be internal), NEVER payment history.
invoices.get('/:id/public', async (c) => {
  const db = getDb(c.env.DB);
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const rows = await db
    .select({
      id: schema.invoices.id,
      invoiceNumber: schema.invoices.invoiceNumber,
      status: schema.invoices.status,
      subtotalCents: schema.invoices.subtotalCents,
      taxCents: schema.invoices.taxCents,
      totalCents: schema.invoices.totalCents,
      dueDate: schema.invoices.dueDate,
      paidAt: schema.invoices.paidAt,
      orgId: schema.invoices.orgId,
      customerId: schema.invoices.customerId,
    })
    .from(schema.invoices)
    .where(eq(schema.invoices.id, id))
    .limit(1);
  if (rows.length === 0) return c.json({ error: 'not_found' }, 404);
  const inv = rows[0]!;

  const lineItems = await db
    .select()
    .from(schema.invoiceLineItems)
    .where(eq(schema.invoiceLineItems.invoiceId, id));
  lineItems.sort((a, b) => a.sortOrder - b.sortOrder);

  // Org name (for the bill-to block's "From" line).
  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, inv.orgId))
    .limit(1);
  // Customer name only.
  const customerRows = await db
    .select({ name: schema.customers.name })
    .from(schema.customers)
    .where(eq(schema.customers.id, inv.customerId))
    .limit(1);

  return c.json({
    invoice: {
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      status: inv.status,
      subtotalCents: inv.subtotalCents,
      taxCents: inv.taxCents,
      totalCents: inv.totalCents,
      dueDate: inv.dueDate ? (inv.dueDate instanceof Date ? inv.dueDate.toISOString() : inv.dueDate) : null,
      paidAt: inv.paidAt ? (inv.paidAt instanceof Date ? inv.paidAt.toISOString() : inv.paidAt) : null,
    },
    lineItems: lineItems.map(serializeLineItem),
    orgName: orgRows[0]?.name ?? 'Tidy',
    customerName: customerRows[0]?.name ?? 'Customer',
  });
});

// POST /api/invoices
invoices.post('/', async (c) => {
  const parsed = await parseJson<CreateInvoiceBody>(c, validateCreateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();

  // Verify the customer belongs to the org.
  const customerRows = await db
    .select({ id: schema.customers.id })
    .from(schema.customers)
    .where(and(eq(schema.customers.id, body.customerId), eq(schema.customers.orgId, org.id)))
    .limit(1);
  if (customerRows.length === 0) return c.json({ error: 'customer_not_found' }, 404);

  // Verify the bid (if provided) belongs to the org AND to the customer.
  if (body.bidId) {
    const bidRows = await db
      .select({ id: schema.bids.id, customerId: schema.bids.customerId })
      .from(schema.bids)
      .where(and(eq(schema.bids.id, body.bidId), eq(schema.bids.orgId, org.id)))
      .limit(1);
    if (bidRows.length === 0) return c.json({ error: 'bid_not_found' }, 404);
    if (bidRows[0]!.customerId !== body.customerId) {
      return c.json(
        { error: 'bid_customer_mismatch', message: 'Bid belongs to a different customer.' },
        400
      );
    }
  }

  // Compute subtotal from line items.
  let subtotalCents = 0;
  const lineItemValues = body.lineItems.map((li, idx) => {
    const totalCents = li.totalCents ?? Math.round((li.qtyX100 * li.rateCents) / 100);
    subtotalCents += totalCents;
    return {
      id: generateId(),
      invoiceId: '', // set after insert
      description: li.description,
      qtyX100: li.qtyX100,
      rateCents: li.rateCents,
      totalCents,
      sortOrder: li.sortOrder ?? idx,
    };
  });
  const taxCents = body.taxCents ?? 0;
  const totalCents = subtotalCents + taxCents;

  // Resolve invoiceNumber.
  let invoiceNumber = body.invoiceNumber;
  if (!invoiceNumber) {
    invoiceNumber = await nextInvoiceNumber(c.env, org.id);
  } else {
    // Check it's not already used by another invoice in this org.
    const dup = await db
      .select({ id: schema.invoices.id })
      .from(schema.invoices)
      .where(and(eq(schema.invoices.orgId, org.id), eq(schema.invoices.invoiceNumber, invoiceNumber)))
      .limit(1);
    if (dup.length > 0) {
      return c.json(
        { error: 'duplicate_invoice_number', message: `Invoice number "${invoiceNumber}" is already used.` },
        409
      );
    }
  }

  const id = generateId();
  // Insert invoice first.
  await db.insert(schema.invoices).values({
    id,
    orgId: org.id,
    customerId: body.customerId,
    bidId: body.bidId ?? null,
    invoiceNumber,
    status: 'draft',
    subtotalCents,
    taxCents,
    totalCents,
    dueDate: body.dueDate ? new Date(body.dueDate) : null,
    paidAt: null,
    notes: body.notes ?? null,
    pdfR2Key: null,
    createdAt: now,
    updatedAt: now,
  });
  // Then line items (with the invoiceId filled in).
  await db.insert(schema.invoiceLineItems).values(
    lineItemValues.map((li) => ({ ...li, invoiceId: id }))
  );

  const inv = await queryByOrg(db, schema.invoices, org.id).where(and(eq(schema.invoices.orgId, org.id), eq(schema.invoices.id, id))).limit(1);
  const items = await db.select().from(schema.invoiceLineItems).where(eq(schema.invoiceLineItems.invoiceId, id));
  items.sort((a, b) => a.sortOrder - b.sortOrder);

  return c.json(
    {
      invoice: serializeInvoice(inv[0]!),
      lineItems: items.map(serializeLineItem),
    },
    201
  );
});

// POST /api/invoices/from-bid/:bidId — convenience: build an invoice
// from a won bid's line items. Sets line items to (description, qty=1, rate=total, total=total).
invoices.post('/from-bid/:bidId', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const bidId = c.req.param('bidId');
  if (!bidId) return c.json({ error: 'missing_bid_id' }, 400);

  const bidRows = await db
    .select()
    .from(schema.bids)
    .where(and(eq(schema.bids.id, bidId), eq(schema.bids.orgId, org.id)))
    .limit(1);
  if (bidRows.length === 0) return c.json({ error: 'not_found' }, 404);
  const bid = bidRows[0]!;

  if (!bid.customerId) {
    return c.json(
      { error: 'no_customer', message: 'Bid has no customer. Assign a customer before invoicing.' },
      400
    );
  }
  if (bid.status !== 'won') {
    return c.json(
      { error: 'bid_not_won', message: 'Only won bids can be invoiced. Mark the bid as won first.' },
      400
    );
  }

  const lineRows = await db
    .select()
    .from(schema.bidLineItems)
    .where(eq(schema.bidLineItems.bidId, bidId));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  // Default: one line item per bid line item, qty=1, rate=line total.
  const lineItems = lineRows.map((li, idx) => ({
    description: li.description,
    qtyX100: 100, // 1.00
    rateCents: li.totalCents,
    totalCents: li.totalCents,
    sortOrder: idx,
  }));

  // Recurse into the create handler.
  c.req.raw = new Request(c.req.raw.url, {
    method: 'POST',
    headers: c.req.raw.headers,
    body: JSON.stringify({
      customerId: bid.customerId,
      bidId: bid.id,
      notes: `Auto-generated from bid ${bid.title}.`,
      lineItems,
    }),
  });
  // Re-run the create handler in-process.
  return invoices.fetch(c.req.raw, c.env, c.executionCtx);
});

// PATCH /api/invoices/:id
invoices.patch('/:id', async (c) => {
  const parsed = await parseJson<UpdateInvoiceBody>(c, validateUpdateBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  const prev = existing[0]!;

  // Lock edits once the invoice has been sent (the operator can still
  // mark it paid / void).
  const editable: InvoiceStatus[] = ['draft'];
  if (!editable.includes(prev.status) && (body.invoiceNumber !== undefined || body.dueDate !== undefined || body.taxCents !== undefined || body.notes !== undefined)) {
    return c.json(
      { error: 'not_editable', message: `Invoices in '${prev.status}' status can't be edited. Void it and start a new one instead.` },
      409
    );
  }

  // If status is changing, validate.
  if (body.status !== undefined && body.status !== prev.status) {
    const validTransitions: Record<InvoiceStatus, InvoiceStatus[]> = {
      draft: ['sent', 'void'],
      sent: ['paid', 'overdue', 'void'],
      overdue: ['paid', 'void'],
      paid: ['void'],
      void: [],
    };
    const allowed = validTransitions[prev.status] ?? [];
    if (!allowed.includes(body.status)) {
      return c.json(
        {
          error: 'invalid_transition',
          message: `Cannot transition from '${prev.status}' to '${body.status}'.`,
          allowedNext: allowed,
        },
        409
      );
    }
  }

  const updates: Partial<typeof schema.invoices.$inferInsert> = { updatedAt: new Date() };
  if (body.invoiceNumber !== undefined) updates.invoiceNumber = body.invoiceNumber;
  if (body.dueDate !== undefined) updates.dueDate = body.dueDate === null ? null : new Date(body.dueDate);
  if (body.taxCents !== undefined) {
    updates.taxCents = body.taxCents;
    // Recompute total.
    updates.totalCents = prev.subtotalCents + body.taxCents;
  }
  if (body.notes !== undefined) updates.notes = body.notes;
  if (body.status !== undefined) {
    updates.status = body.status;
    if (body.status === 'paid' && !prev.paidAt) updates.paidAt = new Date();
    if (body.status !== 'paid') updates.paidAt = null;
  }

  await updateByOrg(db, schema.invoices, org.id).set(updates).where(and(eq(schema.invoices.orgId, org.id), eq(schema.invoices.id, id)));

  const updated = await queryByOrg(db, schema.invoices, org.id).where(and(eq(schema.invoices.orgId, org.id), eq(schema.invoices.id, id))).limit(1);
  return c.json({ invoice: serializeInvoice(updated[0]!) });
});

// DELETE /api/invoices/:id
invoices.delete('/:id', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  if (existing[0]!.status !== 'draft') {
    return c.json(
      { error: 'not_deletable', message: `Invoices in '${existing[0]!.status}' status can't be deleted. Void it instead.` },
      409
    );
  }
  // FK cascade will remove the line items.
  await deleteByOrg(db, schema.invoices, org.id).where(and(eq(schema.invoices.orgId, org.id), eq(schema.invoices.id, id)));
  return c.json({ ok: true });
});

// POST /api/invoices/:id/send — mark as sent.
invoices.post('/:id/send', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  const prev = existing[0]!;

  if (prev.status !== 'draft') {
    return c.json(
      { error: 'invalid_transition', message: `Only draft invoices can be sent. Current status: ${prev.status}.` },
      409
    );
  }

  const now = new Date();
  await db
    .update(schema.invoices)
    .set({ status: 'sent', updatedAt: now })
    .where(eq(schema.invoices.id, id));

  const updated = await queryByOrg(db, schema.invoices, org.id).where(and(eq(schema.invoices.orgId, org.id), eq(schema.invoices.id, id))).limit(1);
  return c.json({ invoice: serializeInvoice(updated[0]!) });
});

// POST /api/invoices/:id/payment — record a manual payment.
invoices.post('/:id/payment', async (c) => {
  const parsed = await parseJson<RecordPaymentBody>(c, validatePaymentBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  const inv = existing[0]!;

  if (inv.status === 'draft' || inv.status === 'void') {
    return c.json(
      { error: 'invalid_state', message: `Can't record a payment on a '${inv.status}' invoice.` },
      409
    );
  }

  const now = new Date();
  const paymentId = generateId();
  await db.insert(schema.payments).values({
    id: paymentId,
    invoiceId: id,
    stripePaymentId: body.stripePaymentId ?? null,
    amountCents: body.amountCents,
    status: body.status ?? 'succeeded',
    method: body.method,
    paidAt: body.paidAt ? new Date(body.paidAt) : (body.status === 'succeeded' || !body.status ? now : null),
    createdAt: now,
  });

  // If this payment (or the sum of succeeded payments) covers the
  // invoice total, mark the invoice as paid.
  const succeededPayments = await db
    .select({ amountCents: schema.payments.amountCents })
    .from(schema.payments)
    .where(and(
      eq(schema.payments.invoiceId, id),
      eq(schema.payments.status, 'succeeded')
    ));
  const totalPaid = succeededPayments.reduce((s, p) => s + p.amountCents, 0);
  if (totalPaid >= inv.totalCents && inv.status !== 'paid') {
    await db
      .update(schema.invoices)
      .set({ status: 'paid', paidAt: now, updatedAt: now })
      .where(eq(schema.invoices.id, id));
  }

  const paymentRow = await db.select().from(schema.payments).where(eq(schema.payments.id, paymentId)).limit(1);
  const updatedInv = await queryByOrg(db, schema.invoices, org.id).where(and(eq(schema.invoices.orgId, org.id), eq(schema.invoices.id, id))).limit(1);

  return c.json(
    {
      payment: serializePayment(paymentRow[0]!),
      invoice: serializeInvoice(updatedInv[0]!),
    },
    201
  );
});

// DELETE /api/invoices/:id/payment/:paymentId — void a payment.
invoices.delete('/:id/payment/:paymentId', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  const paymentId = c.req.param('paymentId');
  if (!id || !paymentId) return c.json({ error: 'missing_id' }, 400);

  const result = await db
    .update(schema.payments)
    .set({ status: 'refunded' })
    .where(
      and(
        eq(schema.payments.id, paymentId),
        eq(schema.payments.invoiceId, id)
      )
    )
    .returning({ id: schema.payments.id });
  if (result.length === 0) return c.json({ error: 'not_found' }, 404);

  // If voided payments now leave the invoice underpaid, demote paid→sent.
  const succeededPayments = await db
    .select({ amountCents: schema.payments.amountCents })
    .from(schema.payments)
    .where(and(
      eq(schema.payments.invoiceId, id),
      eq(schema.payments.status, 'succeeded')
    ));
  const totalPaid = succeededPayments.reduce((s, p) => s + p.amountCents, 0);
  const inv = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (inv[0]?.status === 'paid' && totalPaid < inv[0]!.totalCents) {
    await db
      .update(schema.invoices)
      .set({ status: 'sent', paidAt: null, updatedAt: new Date() })
      .where(eq(schema.invoices.id, id));
  }

  return c.json({ ok: true });
});

// POST /api/invoices/:id/pdf — render the invoice PDF and save to R2.
// GET  /api/invoices/:id/pdf — fetch the saved PDF (binary stream).
//
// The PDF is rendered on demand and stored at `invoices/{id}/invoice.pdf`.
// The invoices.pdfR2Key column tracks the R2 object key so the GET path
// can serve the bytes without re-rendering on every download.
//
// v0.8 fix: previously the GET handler did both generate+JSON, so opening
// `/api/invoices/:id/pdf` in a new tab returned JSON instead of the PDF.
// The bid PDF route has had this POST/GET split since week 6 — invoices
// were an oversight. Mirrored here on 2026-08-09.
async function renderInvoicePdfBytes(
  c: any,
  inv: typeof schema.invoices.$inferSelect,
  lineRows: Array<typeof schema.invoiceLineItems.$inferSelect>,
  orgName: string,
): Promise<string> {
  // Load customer.
  const db = getDb(c.env.DB);
  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, inv.customerId))
    .limit(1);
  if (customerRows.length === 0) throw new Error('customer_not_found');
  const customer = customerRows[0]!;

  // v0.11.14 hotfix — switched from @react-pdf/renderer (Yoga WASM,
  // blocked in Workers) to HTML rendering. See pdf-html.ts + AGENTS.md
  // rule #13. The v5 design work is preserved in pdf-v5.tsx.
  const { renderInvoiceHTMLFromV3 } = await import('../lib/pdf-html');
  return renderInvoiceHTMLFromV3({
    invoiceNumber: inv.invoiceNumber,
    invoiceDate: (inv.createdAt instanceof Date ? inv.createdAt : new Date(inv.createdAt)).toISOString(),
    dueDate: inv.dueDate ? (inv.dueDate instanceof Date ? inv.dueDate : new Date(inv.dueDate)).toISOString() : null,
    status: inv.status,
    preparedBy: { name: orgName },
    customer: {
      name: customer.name,
      contactName: customer.contactName ?? undefined,
      address: customer.address ?? undefined,
      contactEmail: customer.contactEmail ?? undefined,
      contactPhone: customer.contactPhone ?? undefined,
    },
    lineItems: lineRows.map((li) => ({
      description: li.description,
      qtyX100: li.qtyX100,
      rateCents: li.rateCents,
      totalCents: li.totalCents,
      sortOrder: li.sortOrder,
    })),
    subtotalCents: inv.subtotalCents,
    taxCents: inv.taxCents,
    totalCents: inv.totalCents,
    notes: inv.notes ?? null,
  });
}

// POST /api/invoices/:id/pdf — generate the invoice PDF and store in R2.
invoices.post('/:id/pdf', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);
  const inv = existing[0]!;

  const lineRows = await db
    .select()
    .from(schema.invoiceLineItems)
    .where(eq(schema.invoiceLineItems.invoiceId, id));
  lineRows.sort((a, b) => a.sortOrder - b.sortOrder);

  if (lineRows.length === 0) {
    return c.json({ error: 'no_line_items', message: 'Add at least one line item first.' }, 400);
  }

  // Load org (for the "From" line).
  const orgRows = await db
    .select({ name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgName = orgRows[0]?.name ?? 'Tidy';

  // Render the HTML (v0.11.14 hotfix — see pdf-html.ts).
  let html: string;
  try {
    html = await renderInvoicePdfBytes(c, inv, lineRows, orgName);
  } catch (e) {
    if (e instanceof Error && e.message === 'customer_not_found') {
      return c.json({ error: 'customer_not_found' }, 404);
    }
    throw e;
  }

  // Save to R2.
  if (!c.env.TIDY_ASSETS) {
    return c.json({ error: 'r2_not_configured' }, 500);
  }
  const key = `invoices/${id}/invoice.html`;
  await c.env.TIDY_ASSETS.put(key, html, {
    httpMetadata: {
      contentType: 'text/html; charset=utf-8',
      contentDisposition: `inline; filename="tidy-invoice-${inv.invoiceNumber}.html"`,
    },
    customMetadata: {
      invoiceId: id,
      orgId: org.id,
      generatedAt: new Date().toISOString(),
    },
  });

  await db
    .update(schema.invoices)
    .set({ pdfR2Key: key, updatedAt: new Date() })
    .where(eq(schema.invoices.id, id));

  return c.json({
    ok: true,
    pdfR2Key: key,
    sizeBytes: html.length,
    downloadUrl: `/api/invoices/${id}/pdf`,
  });
});

// GET /api/invoices/:id/pdf — serve the saved PDF binary from R2.
invoices.get('/:id/pdf', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const existing = await db
    .select({ pdfR2Key: schema.invoices.pdfR2Key, invoiceNumber: schema.invoices.invoiceNumber })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (existing.length === 0) return c.json({ error: 'not_found' }, 404);

  const { pdfR2Key: key, invoiceNumber } = existing[0]!;
  if (!key) return c.json({ error: 'no_pdf', message: 'Generate the PDF first via POST /api/invoices/:id/pdf.' }, 404);

  if (!c.env.TIDY_ASSETS) {
    return c.json({ error: 'r2_not_configured' }, 500);
  }
  const obj = await c.env.TIDY_ASSETS.get(key);
  if (!obj) {
    return c.json({ error: 'pdf_missing', message: 'The PDF is referenced but not in R2. Regenerate it.' }, 404);
  }

  // Return the HTML with proper headers. v0.11.14 hotfix — the
  // stored blob is HTML (TidySuite invoice rendered as a self-contained
  // page), not binary PDF. The browser renders it directly; the user
  // can use the "Print to PDF" button to save a real PDF locally.
  const headers = new Headers();
  headers.set('Content-Type', obj.httpMetadata?.contentType ?? 'text/html; charset=utf-8');
  const disposition =
    obj.httpMetadata?.contentDisposition ?? `inline; filename="tidy-invoice-${invoiceNumber}.html"`;
  headers.set('Content-Disposition', disposition);
  headers.set('Cache-Control', 'private, max-age=60');
  return new Response(obj.body, { headers });
});

export default invoices;
// Re-export for the HTML routes.
export { serializeInvoice, serializeLineItem, serializePayment };
