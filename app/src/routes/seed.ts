/**
 * /api/seed — One-click sample data populator.
 *
 * The onboarding flow gets a new operator to "see Tidy fill up" by
 * dropping the test CSV. After that, the operator may want prospects
 * and invoices populated too — without typing each one. This endpoint
 * does exactly that, idempotently.
 *
 * Routes (all auth-required, all org-scoped):
 *   POST /api/seed/sample-data  — Create 5 prospects (one per status),
 *                                 3 invoices (1 paid, 1 sent, 1 draft)
 *                                 tied to the org's existing won bids.
 *                                 Idempotent: skips anything that already
 *                                 exists for this org.
 *
 * Design rules:
 *   - Never wipe or overwrite existing data. Just add what's missing.
 *   - Return counts of what was created vs skipped, so the UI can
 *     show "✓ Added 5 prospects · 3 invoices (2 already existed)".
 *   - The invoices use the existing /api/invoices/from-bid/:bidId flow
 *     pattern: pull line items from a won bid, set qty=1, rate=total.
 *   - Use real-looking but obviously-fake company names so the operator
 *     can spot them in the list and either edit or delete.
 */
import { Hono } from 'hono';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, requireAuth, type AppContext } from '../lib/auth-middleware';

const seed = new Hono<AppContext>();
seed.use('*', requireAuth);

// =============================================================================
// Sample data — 5 prospects (one per status), deliberately varied so the
// pipeline list shows every pill: new / contacted / quoted / won / lost.
// =============================================================================

const SAMPLE_PROSPECTS: Array<{
  name: string;
  source: 'web_form' | 'referral' | 'manual' | 'import';
  status: 'new' | 'contacted' | 'quoted' | 'won' | 'lost';
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  notes: string;
}> = [
  {
    name: 'Brooklyn Auto Body',
    source: 'web_form',
    status: 'new',
    contactName: 'Maria Chen',
    contactEmail: 'maria@brooklynautobody.example',
    contactPhone: '(718) 555-0233',
    notes: 'Submitted via tidy.tidyhq.app landing form. 4,200 sqft showroom + back office.',
  },
  {
    name: 'LIC Doggy Daycare',
    source: 'referral',
    status: 'contacted',
    contactName: 'Jamal Reyes',
    contactEmail: 'jamal@licdoggy.example',
    contactPhone: '(718) 555-0411',
    notes: 'Referred by Sunny Days Daycare. Phoned Tuesday — wants walkthrough next week.',
  },
  {
    name: 'Chelsea Optical Boutique',
    source: 'manual',
    status: 'quoted',
    contactName: 'Aisha Khan',
    contactEmail: 'aisha@chelseaoptical.example',
    contactPhone: '(212) 555-0550',
    notes: 'Sent quote on 8/4 ($1,800/mo, 3x weekly evening). Awaiting response.',
  },
  {
    name: 'Soho Yoga Studio',
    source: 'referral',
    status: 'won',
    contactName: 'Devon Park',
    contactEmail: 'devon@sohoyoga.example',
    contactPhone: '(212) 555-0688',
    notes: 'Signed 8/1. First invoice sent. Auto-billed monthly.',
  },
  {
    name: 'Williamsburg Music Venue',
    source: 'web_form',
    status: 'lost',
    contactName: 'Riley Cohen',
    contactEmail: 'riley@williamsburgmv.example',
    contactPhone: '(718) 555-0702',
    notes: 'Wanted 7-day service, our floor was too high. Picked a sub-contractor.',
  },
];

// POST /api/seed/sample-data
seed.post('/sample-data', async (c) => {
  const db = getDb(c.env.DB);
  const org = c.get('org');
  const now = new Date();

  // ------------------------------------------------------------------
  // 1) Prospects: skip any whose name already exists in this org.
  // ------------------------------------------------------------------
  const existingProspects = await db
    .select({ name: schema.prospects.name })
    .from(schema.prospects)
    .where(eq(schema.prospects.orgId, org.id));
  const existingProspectNames = new Set(existingProspects.map((p) => p.name));

  const prospectCreated: Array<{ id: string; name: string; status: string }> = [];
  const prospectSkipped: Array<{ name: string; reason: string }> = [];
  for (const p of SAMPLE_PROSPECTS) {
    if (existingProspectNames.has(p.name)) {
      prospectSkipped.push({ name: p.name, reason: 'duplicate' });
      continue;
    }
    const id = generateId();
    await db.insert(schema.prospects).values({
      id,
      orgId: org.id,
      source: p.source,
      status: p.status,
      name: p.name,
      contactName: p.contactName,
      contactEmail: p.contactEmail,
      contactPhone: p.contactPhone,
      notes: p.notes,
      createdAt: now,
      updatedAt: now,
    });
    prospectCreated.push({ id, name: p.name, status: p.status });
  }

  // ------------------------------------------------------------------
  // 2) Invoices: build 3 from the org's won bids (1 paid, 1 sent, 1 draft).
  //    Skip if the org already has ≥3 invoices (don't pile on).
  // ------------------------------------------------------------------
  const existingInvoiceCount = await db
    .select({ id: schema.invoices.id })
    .from(schema.invoices)
    .where(eq(schema.invoices.orgId, org.id));
  const targetInvoices = 3;
  const canBuildInvoices = existingInvoiceCount.length < targetInvoices;

  const invoiceCreated: Array<{ id: string; invoiceNumber: string; status: string; totalCents: number }> = [];
  const invoiceSkipped: Array<{ reason: string }> = [];

  if (!canBuildInvoices) {
    invoiceSkipped.push({ reason: 'org_already_has_invoices' });
  } else {
    // Find up to 3 won bids with line items, oldest first.
    const wonBids = await db
      .select()
      .from(schema.bids)
      .where(and(eq(schema.bids.orgId, org.id), eq(schema.bids.status, 'won')))
      .orderBy(asc(schema.bids.createdAt))
      .limit(3);

    if (wonBids.length === 0) {
      invoiceSkipped.push({ reason: 'no_won_bids' });
    } else {
      // The three sample statuses, in order, paired with the first N won bids.
      const invoicePlan: Array<{ status: 'draft' | 'sent' | 'paid'; dueOffsetDays: number; paidOffsetDays: number | null }> = [
        { status: 'paid', dueOffsetDays: 30, paidOffsetDays: 12 }, // paid 12 days ago
        { status: 'sent', dueOffsetDays: 14, paidOffsetDays: null }, // sent 5 days ago, due in 9
        { status: 'draft', dueOffsetDays: 30, paidOffsetDays: null }, // not sent yet
      ];
      const sentOffsetDays = 5; // sentOffsetDays is a "back from now" number used for sent timestamps

      for (let i = 0; i < Math.min(wonBids.length, invoicePlan.length); i++) {
        const bid = wonBids[i]!;
        const plan = invoicePlan[i]!;
        if (!bid.customerId) continue;

        // Pull the bid's line items, build invoice line items.
        const lineRows = await db
          .select()
          .from(schema.bidLineItems)
          .where(eq(schema.bidLineItems.bidId, bid.id));
        lineRows.sort((a, b) => a.sortOrder - b.sortOrder);
        if (lineRows.length === 0) continue;

        const invoiceLineItems = lineRows.map((li, idx) => ({
          description: li.description,
          qtyX100: 100, // 1.00
          rateCents: li.totalCents,
          totalCents: li.totalCents,
          sortOrder: idx,
        }));
        const subtotalCents = invoiceLineItems.reduce((s, li) => s + li.totalCents, 0);
        const totalCents = subtotalCents; // taxCents = 0

        // Generate a per-org-unique invoice number (the invoices route
        // uses COUNT(*) + 1, which works fine for small imports).
        const existingCount = await db
          .select({ id: schema.invoices.id })
          .from(schema.invoices)
          .where(eq(schema.invoices.orgId, org.id));
        const invoiceNumber = `INV-${String(existingCount.length + 1).padStart(4, '0')}`;

        // Dates
        const backdate = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
        const dueDate = backdate(-plan.dueOffsetDays); // future date
        const paidAt = plan.paidOffsetDays === null ? null : backdate(plan.paidOffsetDays);

        const invoiceId = generateId();
        await db.insert(schema.invoices).values({
          id: invoiceId,
          orgId: org.id,
          customerId: bid.customerId,
          bidId: bid.id,
          invoiceNumber,
          status: plan.status,
          subtotalCents,
          taxCents: 0,
          totalCents,
          dueDate: plan.status === 'draft' ? null : dueDate,
          paidAt,
          notes: `Auto-generated from bid "${bid.title}".`,
          createdAt: backdate(sentOffsetDays + 1),
          updatedAt: now,
        });
        await db.insert(schema.invoiceLineItems).values(
          invoiceLineItems.map((li) => ({ ...li, id: generateId(), invoiceId }))
        );

        // If status is paid, record a manual payment too so the invoice
        // shows a real entry in the Payments history.
        if (plan.status === 'paid') {
          await db.insert(schema.payments).values({
            id: generateId(),
            invoiceId,
            stripePaymentId: null,
            amountCents: totalCents,
            status: 'succeeded',
            method: 'check',
            paidAt: paidAt ?? now,
            createdAt: paidAt ?? now,
          });
        }

        invoiceCreated.push({ id: invoiceId, invoiceNumber, status: plan.status, totalCents });
      }
    }
  }

  // Instrumentation: count what we did. Prospects don't fire their own
  // event (they're not strong enough value signals on their own), but
  // if any prospect was converted to customer, that already fired
  // customer_created. Same for the won-bid invoices: those go through
  // the normal invoice create path and any operator-visible event
  // happens later.

  return c.json(
    {
      prospects: {
        created: prospectCreated.length,
        skipped: prospectSkipped.length,
        createdItems: prospectCreated,
        skippedItems: prospectSkipped,
      },
      invoices: {
        created: invoiceCreated.length,
        skipped: invoiceSkipped.length,
        createdItems: invoiceCreated,
        skippedItems: invoiceSkipped,
      },
      durationMs: Date.now() - now.getTime(),
    },
    200
  );
});

export default seed;
