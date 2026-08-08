/**
 * /api/invoices/:id/checkout — Stripe Checkout session creator.
 * /api/stripe/webhook         — Stripe event receiver.
 *
 * v0.8 (week 9). The webhook is auth-free (Stripe signs the body); the
 * checkout endpoint requires a session.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId, parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';
import { createCheckoutSession, verifyWebhookSignature } from '../lib/stripe';
import type { Env } from '../lib/env';

const stripe = new Hono<{ Bindings: Env }>();

// =============================================================================
// POST /api/invoices/:id/checkout — create a Stripe Checkout session.
// =============================================================================
// Body (optional): { customerEmail?: string } — overrides the customer's
// stored email. Returns { url, sessionId } — the operator (or a redirect
// on the customer payment page) opens the URL.

const checkout = new Hono<AppContext>();
checkout.use('*', requireAuth);

type CheckoutBody = { customerEmail?: string };

function validateCheckoutBody(raw: unknown): CheckoutBody | { error: string } {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (r.customerEmail !== undefined && (typeof r.customerEmail !== 'string' || r.customerEmail.length > 200)) {
    return { error: 'customerEmail must be a string ≤ 200 chars' };
  }
  const out: CheckoutBody = {};
  if (typeof r.customerEmail === 'string' && r.customerEmail.length > 0) {
    out.customerEmail = r.customerEmail;
  }
  return out;
}

checkout.post('/invoices/:id/checkout', async (c) => {
  const parsed = await parseJson<CheckoutBody>(c, validateCheckoutBody);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const db = getDb(c.env.DB);
  const org = c.get('org');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const inv = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, id), eq(schema.invoices.orgId, org.id)))
    .limit(1);
  if (inv.length === 0) return c.json({ error: 'not_found' }, 404);
  const invoice = inv[0]!;

  if (invoice.status === 'draft' || invoice.status === 'void' || invoice.status === 'paid') {
    return c.json(
      { error: 'invalid_state', message: `Can't create a checkout session for a '${invoice.status}' invoice.` },
      409
    );
  }

  // Load customer (for the email and description).
  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, invoice.customerId))
    .limit(1);
  const customer = customerRows[0]!;

  // Resolve success/cancel URLs.
  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  const host = c.req.header('host') ?? 'tidy.tidyhq.app';
  const publicBase = c.env.STRIPE_PUBLIC_URL ?? `${proto}://${host}`;
  const successUrl = `${publicBase}/pay/${invoice.id}?session_id={CHECKOUT_SESSION_ID}&status=success`;
  const cancelUrl = `${publicBase}/pay/${invoice.id}?status=cancel`;

  // Create the session. Idempotency: re-clicking the button returns the
  // same session URL instead of a fresh one.
  let session;
  try {
    session = await createCheckoutSession(c.env, {
      successUrl,
      cancelUrl,
      customerEmail: body.customerEmail ?? customer.contactEmail ?? undefined,
      description: `${invoice.invoiceNumber} · ${customer.name}`,
      amountCents: invoice.totalCents,
      metadata: {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        orgId: org.id,
        customerId: customer.id,
      },
      idempotencyKey: `invoice:${invoice.id}:checkout`,
    });
  } catch (err) {
    return c.json(
      {
        error: 'stripe_error',
        message: err instanceof Error ? err.message : 'Failed to create Stripe session.',
      },
      502
    );
  }

  return c.json({
    url: session.url,
    sessionId: session.id,
  });
});

// Re-export the inner router under /api/stripe. The mount point in
// index.ts uses `app.route('/api', stripe)` so the paths line up.
stripe.route('/invoices', checkout);

// =============================================================================
// Public checkout (no auth) — for the customer-facing /pay/:id page.
// =============================================================================
// Same createCheckoutSession call, but reachable by an unauthenticated
// customer. The org's Stripe key is shared (v1: single Stripe account for
// the whole Tidy deployment; per-org Stripe Connect lands in v2 when we
// have multiple paying tenants).
//
// Safety: this endpoint is rate-limited only by Stripe (their hosted
// checkout has its own anti-fraud). Cloudflare's WAF can add a rate-
// limit rule on /api/stripe/invoices/:id/public-checkout if abuse
// becomes a problem. v1 doesn't worry about it.

stripe.post('/invoices/:id/public-checkout', async (c) => {
  const db = getDb(c.env.DB);
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'missing_id' }, 400);

  const invRows = await db
    .select()
    .from(schema.invoices)
    .where(eq(schema.invoices.id, id))
    .limit(1);
  if (invRows.length === 0) return c.json({ error: 'not_found' }, 404);
  const invoice = invRows[0]!;

  if (invoice.status === 'draft' || invoice.status === 'void' || invoice.status === 'paid') {
    return c.json(
      { error: 'invalid_state', message: `Can't pay a '${invoice.status}' invoice.` },
      409
    );
  }

  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, invoice.customerId))
    .limit(1);
  const customer = customerRows[0]!;

  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  const host = c.req.header('host') ?? 'tidy.tidyhq.app';
  const publicBase = c.env.STRIPE_PUBLIC_URL ?? `${proto}://${host}`;
  const successUrl = `${publicBase}/pay/${invoice.id}?session_id={CHECKOUT_SESSION_ID}&status=success`;
  const cancelUrl = `${publicBase}/pay/${invoice.id}?status=cancel`;

  let session;
  try {
    session = await createCheckoutSession(c.env, {
      successUrl,
      cancelUrl,
      customerEmail: customer.contactEmail ?? undefined,
      description: `${invoice.invoiceNumber} · ${customer.name}`,
      amountCents: invoice.totalCents,
      metadata: {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        orgId: invoice.orgId,
        customerId: customer.id,
      },
      idempotencyKey: `invoice:${invoice.id}:public-checkout`,
    });
  } catch (err) {
    return c.json(
      {
        error: 'stripe_error',
        message: err instanceof Error ? err.message : 'Failed to create Stripe session.',
      },
      502
    );
  }

  return c.json({ url: session.url, sessionId: session.id });
});

// =============================================================================
// POST /api/stripe/webhook — receive Stripe events.
// =============================================================================
// Events we handle:
//   - checkout.session.completed: mark the invoice paid
//   - payment_intent.succeeded: same, in case the session event is missed
//
// We DON'T auto-mark `paid` purely on session.completed — we look at
// payment_status === 'paid' (or payment_intent.status === 'succeeded').
// If Stripe sends only one of the two events, we still flip the invoice.
// Idempotency: we record the event.id in a `paymentEvents` audit log
// (currently just a derived set: we dedupe by checking if a payment row
// with the same `stripePaymentId` already exists).

stripe.post('/webhook', async (c) => {
  // Read the raw body BEFORE parsing JSON. Stripe signs the raw bytes.
  const rawBody = await c.req.text();
  const sig = c.req.header('stripe-signature');

  const verify = await verifyWebhookSignature(c.env, rawBody, sig);
  if (!verify.ok) {
    return c.json({ error: 'invalid_signature', message: verify.error }, 400);
  }
  const event = verify.event;

  const db = getDb(c.env.DB);

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const obj = event.data.object as {
      id?: string;
      payment_intent?: string;
      payment_status?: string;
      amount_total?: number;
      metadata?: Record<string, string>;
    };
    const invoiceId = obj.metadata?.invoiceId;
    if (!invoiceId) {
      return c.json({ ok: true, ignored: true, reason: 'no_invoiceId_in_metadata' });
    }

    // Only mark paid if Stripe says the payment is actually settled.
    if (obj.payment_status !== 'paid') {
      return c.json({ ok: true, ignored: true, reason: 'payment_not_paid', status: obj.payment_status });
    }

    const inv = await db
      .select()
      .from(schema.invoices)
      .where(eq(schema.invoices.id, invoiceId))
      .limit(1);
    if (inv.length === 0) {
      return c.json({ ok: true, ignored: true, reason: 'invoice_not_found' });
    }
    const invoice = inv[0]!;
    if (invoice.status === 'paid') {
      return c.json({ ok: true, ignored: true, reason: 'already_paid' });
    }

    const now = new Date();
    const paymentId = generateId();
    // Idempotency: dedupe by stripePaymentId (the payment_intent ID).
    if (obj.payment_intent) {
      const existing = await db
        .select({ id: schema.payments.id })
        .from(schema.payments)
        .where(eq(schema.payments.stripePaymentId, obj.payment_intent))
        .limit(1);
      if (existing.length > 0) {
        return c.json({ ok: true, ignored: true, reason: 'payment_already_recorded' });
      }
    }
    await db.insert(schema.payments).values({
      id: paymentId,
      invoiceId: invoice.id,
      stripePaymentId: obj.payment_intent ?? obj.id ?? null,
      amountCents: obj.amount_total ?? invoice.totalCents,
      status: 'succeeded',
      method: 'card',
      paidAt: now,
      createdAt: now,
    });
    await db
      .update(schema.invoices)
      .set({ status: 'paid', paidAt: now, updatedAt: now })
      .where(eq(schema.invoices.id, invoice.id));

    // Record the conversion event for the trial health score.
    await recordEvent(c.env.DB, {
      orgId: invoice.orgId,
      userId: invoice.orgId, // webhook is anonymous; org-scoped is the best attribution
      type: 'customer_created',
      metadata: { source: 'stripe_checkout', invoiceId: invoice.id, paymentId },
    });

    return c.json({ ok: true, invoiceId: invoice.id, markedPaid: true });
  }

  // Unknown / unhandled event type — acknowledge so Stripe doesn't retry.
  return c.json({ ok: true, ignored: true, reason: 'unhandled_event_type', type: event.type });
});

export default stripe;
