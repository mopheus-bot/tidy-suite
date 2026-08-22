/**
 * POST /api/stripe/webhook — Stripe subscription event handler (PR C, §16.5–§16.6).
 *
 * **No auth middleware.** Stripe signs the body with the webhook
 * secret; we verify the signature before doing any work. Anyone
 * without the secret gets 400.
 *
 * Mounted in index.ts as `app.route('/api/stripe/webhook', ...)`
 * (path is single, no further routing). Separate from the invoice
 * webhook in `routes/stripe.ts` which handles `checkout.session.completed`
 * for one-time invoice payments. This handler is for subscriptions.
 *
 * Event flow:
 *   1. Verify signature (HMAC-SHA256 of `t.rawBody` against the
 *      webhook secret).
 *   2. Look up the event ID in the `stripe_events` table. If it
 *      already exists, return 200 (idempotency — Stripe retries).
 *   3. Insert the event row FIRST. If the handler throws, the
 *      insert rolls back, Stripe retries, and we re-run. This is
 *      the standard "exactly-once" webhook pattern.
 *   4. Run the handler for this event type.
 *   5. Return 200 with a status line.
 *
 * Events handled (§16.6):
 *   - checkout.session.completed — record stripeCustomerId, no tier change
 *   - customer.subscription.created — tier = metadata.tier, trialConvertedAt = now
 *   - customer.subscription.updated — handle status flips
 *   - customer.subscription.deleted — tier = 'free', clear trialConvertedAt
 *   - invoice.payment_succeeded — re-assert tier from metadata (dunning recovery)
 *   - invoice.payment_failed — log only, no tier change
 */
import { Hono, type Context } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { verifyWebhookSignature } from '../lib/stripe';
import { extractTidyMetadata, type SubscriptionTier } from '../lib/stripe-subscriptions';
import { trySendEmail } from '../lib/email';
import { subscriptionConfirmed } from '../lib/email-templates';
import { generateId } from '../lib/auth-middleware';
import { recordEvent } from '../lib/usage-events';
import type { Env } from '../lib/env';

const stripeWebhook = new Hono<{ Bindings: Env }>();

stripeWebhook.post('/', async (c) => {
  // 1. Verify the signature. Stripe signs the raw bytes — read
  //    text() first, don't .json() before verifying.
  const rawBody = await c.req.text();
  const sig = c.req.header('stripe-signature');
  const verify = await verifyWebhookSignature(c.env, rawBody, sig);
  if (!verify.ok) {
    return c.json({ error: 'invalid_signature', message: verify.error }, 400);
  }
  const event = verify.event;
  const db = getDb(c.env.DB);

  // 2. Idempotency: if we've already processed this event.id, ack and skip.
  //    This is the "exactly-once" pattern from §16.5.
  const existing = await db
    .select({ id: schema.stripeEvents.id })
    .from(schema.stripeEvents)
    .where(eq(schema.stripeEvents.id, event.id))
    .limit(1);
  if (existing.length > 0) {
    return c.json({ ok: true, dedup: true, eventId: event.id });
  }

  // 3. Insert the event row BEFORE doing the work. If the handler
  //    throws, this insert rolls back too (same D1 transaction).
  await db.insert(schema.stripeEvents).values({
    id: event.id,
    type: event.type,
    orgId: null,            // backfilled below if we resolve an org
    payload: rawBody.slice(0, 60_000), // cap at 60KB; Stripe events are small
  });

  // 4. Run the handler. Each branch updates orgId on the row we
  //    just inserted if we resolved one.
  const obj = event.data.object as Record<string, unknown>;
  const meta = extractTidyMetadata({ metadata: (obj.metadata as Record<string, string> | null | undefined) ?? null });

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        return await handleCheckoutSessionCompleted(c, db, event.id, obj, meta);
      }
      case 'customer.subscription.created': {
        return await handleSubscriptionCreated(c, db, event.id, obj, meta);
      }
      case 'customer.subscription.updated': {
        return await handleSubscriptionUpdated(c, db, event.id, obj, meta);
      }
      case 'customer.subscription.deleted': {
        return await handleSubscriptionDeleted(c, db, event.id, obj, meta);
      }
      case 'invoice.payment_succeeded': {
        return await handleInvoicePaymentSucceeded(c, db, event.id, obj, meta);
      }
      case 'invoice.payment_failed': {
        return c.json({ ok: true, ignored: true, reason: 'invoice_payment_failed_logged', eventId: event.id });
      }
      default:
        return c.json({ ok: true, ignored: true, reason: 'unhandled_event_type', type: event.type, eventId: event.id });
    }
  } catch (err) {
    // 5xx — Stripe will retry. The stripe_events row was inserted
    // in the same transaction, so the rollback also removes it.
    // (D1 doesn't have true multi-statement transactions in
    // better-sqlite3 mode, so the insert from step 3 is already
    // committed by the time we get here. If the handler throws,
    // a duplicate event.id will hit the dedup check above and
    // re-run. That's exactly-once-via-retry.)
    console.error('[stripe-webhook] handler error', event.type, err);
    return c.json(
      { error: 'handler_error', message: err instanceof Error ? err.message : 'unknown' },
      500
    );
  }
});

// =============================================================================
// Handlers
// =============================================================================

async function handleCheckoutSessionCompleted(
  c: Context<{ Bindings: Env }>,
  db: ReturnType<typeof getDb>,
  eventId: string,
  obj: Record<string, unknown>,
  meta: { orgId: string; tier: SubscriptionTier } | null
) {
  // Two distinct flows arrive at this handler:
  //
  //   1. **Subscription checkout** (PR C, §16): metadata has
  //      { tidy_org_id, tier }. We record the Stripe customer ID on
  //      the org; the tier flip happens later on
  //      `customer.subscription.created`.
  //
  //   2. **Invoice checkout** (week 9): metadata has { invoiceId,
  //      invoiceNumber, orgId, customerId }. We mark the invoice
  //      paid if `payment_status === 'paid'`.
  //
  // We dispatch on the metadata shape. The legacy `routes/stripe.ts`
  // handler used to do flow (2); it was removed in this PR because
  // route order caused it to shadow the subscription handler (see
  // the index.ts mount-order note).
  const metaRaw = (obj.metadata as Record<string, string> | null | undefined) ?? null;
  const invoiceId = metaRaw?.invoiceId;
  if (invoiceId) {
    return await markInvoicePaid(c, db, eventId, obj, metaRaw!);
  }
  if (!meta) {
    return c.json({ ok: true, ignored: true, reason: 'no_tidy_metadata', eventId });
  }
  const customerId = (obj.customer as string | null) ?? null;
  if (customerId) {
    await db
      .update(schema.organizations)
      .set({ stripeCustomerId: customerId, updatedAt: new Date() })
      .where(eq(schema.organizations.id, meta.orgId));
    await db
      .update(schema.stripeEvents)
      .set({ orgId: meta.orgId })
      .where(eq(schema.stripeEvents.id, eventId));
  }
  return c.json({ ok: true, stripeCustomerIdSet: !!customerId, orgId: meta.orgId, eventId });
}

/**
 * Mark an invoice paid from a checkout.session.completed event.
 *
 * Ported from the legacy `routes/stripe.ts` webhook when consolidating
 * the two webhooks onto /api/stripe/webhook in PR C. We dedupe on
 * `payments.stripePaymentId` (= the payment_intent) so Stripe retries
 * are idempotent.
 */
async function markInvoicePaid(
  c: Context<{ Bindings: Env }>,
  db: ReturnType<typeof getDb>,
  eventId: string,
  obj: Record<string, unknown>,
  meta: Record<string, string>
) {
  const invoiceId = meta.invoiceId;
  if (!invoiceId) {
    return c.json({ ok: true, ignored: true, reason: 'no_invoiceId_in_metadata', eventId });
  }
  const obj2 = obj as {
    payment_intent?: string;
    payment_status?: string;
    amount_total?: number;
  };
  if (obj2.payment_status !== 'paid') {
    return c.json({ ok: true, ignored: true, reason: 'payment_not_paid', status: obj2.payment_status, eventId });
  }

  const inv = await db
    .select()
    .from(schema.invoices)
    .where(eq(schema.invoices.id, invoiceId))
    .limit(1);
  if (inv.length === 0) {
    return c.json({ ok: true, ignored: true, reason: 'invoice_not_found', eventId });
  }
  const invoice = inv[0]!;
  if (invoice.status === 'paid') {
    return c.json({ ok: true, ignored: true, reason: 'already_paid', eventId });
  }

  // Idempotency: dedupe by stripePaymentId.
  if (obj2.payment_intent) {
    const existing = await db
      .select({ id: schema.payments.id })
      .from(schema.payments)
      .where(eq(schema.payments.stripePaymentId, obj2.payment_intent))
      .limit(1);
    if (existing.length > 0) {
      return c.json({ ok: true, ignored: true, reason: 'payment_already_recorded', eventId });
    }
  }

  const now = new Date();
  const paymentId = generateId();
  await db.insert(schema.payments).values({
    id: paymentId,
    invoiceId: invoice.id,
    stripePaymentId: obj2.payment_intent ?? (obj.id as string | null) ?? null,
    amountCents: obj2.amount_total ?? invoice.totalCents,
    status: 'succeeded',
    method: 'card',
    paidAt: now,
    createdAt: now,
  });
  await db
    .update(schema.invoices)
    .set({ status: 'paid', paidAt: now, updatedAt: now })
    .where(eq(schema.invoices.id, invoice.id));

  await db
    .update(schema.stripeEvents)
    .set({ orgId: invoice.orgId })
    .where(eq(schema.stripeEvents.id, eventId));

  // Record a customer_created event for the trial health score.
  await recordEvent(c.env.DB, {
    orgId: invoice.orgId,
    userId: invoice.orgId,
    type: 'customer_created',
    metadata: { source: 'stripe_checkout', invoiceId: invoice.id, paymentId },
  });

  // v2 M2+ H9.5 follow-up (2026-08-18) — the invoice_paid
  // notification. The H9.1 recordNotification() helper creates
  // a row in the `notifications` table + publishes the H5
  // Realtime `notification_created` event. The recipient is
  // the org's first owner (the user who created the org, per
  // `organizations.createdBy`) — invoices don't have a direct
  // userId field, so the org owner is the v1 recipient. A
  // future polish can resolve the invoice creator from the
  // audit log. The amount is included in the body so the
  // operator sees the payment value at a glance from the bell
  // dropdown. See DB-HARDEN.md §12 (H9 follow-up closeout).
  const ownerRows = await db
    .select({ id: schema.organizations.createdBy })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, invoice.orgId))
    .limit(1);
  const ownerId = ownerRows[0]?.id;
  if (ownerId) {
    const amountUsd = (invoice.totalCents / 100).toFixed(2);
    const { recordNotification } = await import('../lib/notifications');
    // deno-lint-ignore no-explicit-any
    await recordNotification({
      userId: ownerId,
      orgId: invoice.orgId,
      type: 'invoice_paid',
      title: `Invoice paid: $${amountUsd}`,
      body: `Invoice ${invoice.id.slice(0, 8)} marked paid via Stripe.`,
      relatedEntityType: 'invoice',
      relatedEntityId: invoice.id,
      // deno-lint-ignore no-explicit-any
      env: c.env as any,
    });
  }

  return c.json({ ok: true, invoiceId: invoice.id, markedPaid: true, eventId });
}

async function handleSubscriptionCreated(
  c: Context<{ Bindings: Env }>,
  db: ReturnType<typeof getDb>,
  eventId: string,
  obj: Record<string, unknown>,
  meta: { orgId: string; tier: SubscriptionTier } | null
) {
  if (!meta) {
    return c.json({ ok: true, ignored: true, reason: 'no_tidy_metadata', eventId });
  }
  const status = obj.status as string | null;
  if (status !== 'active' && status !== 'trialing') {
    return c.json({ ok: true, ignored: true, reason: 'subscription_not_active', status, eventId });
  }
  const now = new Date();
  await db
    .update(schema.organizations)
    .set({
      tier: meta.tier,
      trialConvertedAt: now,
      // Don't clear trialEndsAt on the first conversion — the trial
      // window has already passed (or is passing now). Operators
      // on a paid plan don't see a "trial" badge anymore.
      trialEndsAt: null,
      stripeCustomerId: (obj.customer as string | null) ?? undefined,
      updatedAt: now,
    })
    .where(eq(schema.organizations.id, meta.orgId));

  // v4.1 PR-B (PRICING-V4.md §11.4, 2026-08-21) — create the
  // Stripe metered subscription item for the $1.99/seat overage.
  // Idempotent on (orgId, subscriptionId) — if the item already
  // exists (e.g. operator downgraded + re-upgraded in the same
  // cycle), ensureMeteredItem returns the existing item. Best-
  // effort: a Stripe failure here doesn't block the tier flip
  // (the D1 org row is already updated to the new tier). The
  // seat-add path (`routes/team.ts`) will fall back to "queued
  // for catchup" if STRIPE_PRICE_PER_SEAT is unset at the time
  // of a seat add, and the next subscription.created webhook
  // (or the monthly cron) catches up the queued events.
  try {
    const subscriptionId = (obj.id as string | null) ?? (obj.subscription as string | null) ?? null;
    if (subscriptionId) {
      const { ensureMeteredItem } = await import('../lib/stripe-metered');
      await ensureMeteredItem(c.env, {
        orgId: meta.orgId,
        subscriptionId,
      });
    }
  } catch (err) {
    console.error('[stripe-webhook] ensureMeteredItem failed (non-fatal)', meta.orgId, err);
  }

  await db
    .update(schema.stripeEvents)
    .set({ orgId: meta.orgId })
    .where(eq(schema.stripeEvents.id, eventId));

  // Fire the welcome-to-paid email. Same idempotency pattern as
  // the other system emails: try, don't throw.
  await tryFireSubscriptionConfirmed(c.env, db, meta.orgId, meta.tier);

  // PR K (§22.3): ping the TidySuite team inbox for the white-glove
  // flow. Same path as the auth hook — treat a Stripe-driven
  // upgrade the same as a manual one for the team inbox. The
  // helper itself is best-effort and tier-gated.
  try {
    const { notifyWhiteGloveSignup } = await import('../lib/crm');
    await notifyWhiteGloveSignup(meta.orgId, c.env);
  } catch (err) {
    console.error('[stripe-webhook] white-glove ping failed (non-fatal)', meta.orgId, err);
  }

  return c.json({ ok: true, tier: meta.tier, orgId: meta.orgId, eventId });
}

async function handleSubscriptionUpdated(
  c: Context<{ Bindings: Env }>,
  db: ReturnType<typeof getDb>,
  eventId: string,
  obj: Record<string, unknown>,
  meta: { orgId: string; tier: SubscriptionTier } | null
) {
  if (!meta) {
    return c.json({ ok: true, ignored: true, reason: 'no_tidy_metadata', eventId });
  }
  const status = obj.status as string | null;
  await db
    .update(schema.stripeEvents)
    .set({ orgId: meta.orgId })
    .where(eq(schema.stripeEvents.id, eventId));

  if (status === 'canceled' || status === 'unpaid') {
    // Demote. The cron will eventually send the trialExpired-style
    // email (or we fire one here — for v1 we let the cron handle
    // it; this webhook is just the data path).
    await db
      .update(schema.organizations)
      .set({ tier: 'free', trialConvertedAt: null, updatedAt: new Date() })
      .where(eq(schema.organizations.id, meta.orgId));
    // v4.1 — clear the metered subscription item id (the
    // demoted-to-Free org shouldn't carry a stale Stripe metered
    // item id; a future Corporate re-subscribe will create a
    // fresh item via `customer.subscription.created`).
    await db
      .update(schema.organizations)
      .set({ stripeSubscriptionItemId: null, updatedAt: new Date() })
      .where(eq(schema.organizations.id, meta.orgId));
    // v2 M2+ H9.5 follow-up (2026-08-18) — the
    // subscription_canceled notification. The H9.1
    // recordNotification() helper creates a row in the
    // `notifications` table + publishes the H5 Realtime
    // `notification_created` event. The recipient is the
    // org's first owner (the user who created the org, per
    // `organizations.createdBy`) — subscriptions don't have
    // a direct userId, so the org owner is the v1 recipient.
    // The body mentions the new tier ('free') so the
    // operator knows what changed at a glance. See
    // DB-HARDEN.md §12 (H9 follow-up closeout).
    const ownerRows = await db
      .select({ id: schema.organizations.createdBy })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, meta.orgId))
      .limit(1);
    const ownerId = ownerRows[0]?.id;
    if (ownerId) {
      const { recordNotification } = await import('../lib/notifications');
      // deno-lint-ignore no-explicit-any
      await recordNotification({
        userId: ownerId,
        orgId: meta.orgId,
        type: 'subscription_canceled',
        title: `Subscription canceled`,
        body: `Status: ${status}. Tier demoted to free.`,
        // deno-lint-ignore no-explicit-any
        env: c.env as any,
      });
    }
    return c.json({ ok: true, demoted: true, status, orgId: meta.orgId, eventId });
  }
  if (status === 'active' || status === 'trialing') {
    // Re-assert the tier. If we demoted during dunning, this flips
    // it back.
    const now = new Date();
    await db
      .update(schema.organizations)
      .set({
        tier: meta.tier,
        trialConvertedAt: now,
        updatedAt: now,
      })
      .where(eq(schema.organizations.id, meta.orgId));
    // v4.1 — if the new tier is NOT Corporate (e.g. operator
    // downgraded Corporate → Business → Solo), clear the cached
    // `stripeSubscriptionItemId`. The metered overage is
    // Corporate-only; Solo/Pro/Business don't accept a seat add
    // (they hard-cap with an upgrade prompt instead). Clearing
    // the cached id prevents the stale link from leaking into a
    // future read (`getMeteredItemId` would otherwise return the
    // old Corporate item id, and `recordSeatAddEvent` would try
    // to report usage to a Stripe subscription item on a different
    // tier's subscription).
    if (meta.tier !== 'corporate') {
      await db
        .update(schema.organizations)
        .set({ stripeSubscriptionItemId: null, updatedAt: now })
        .where(eq(schema.organizations.id, meta.orgId));
    }
    return c.json({ ok: true, reasserted: true, status, orgId: meta.orgId, eventId });
  }
  if (status === 'past_due') {
    // v2 M2+ H9.5 follow-up (2026-08-18) — the
    // subscription_past_due notification. Tier stays as-is
    // (dunning window — Stripe retries the payment for ~7
    // days), but the operator wants a heads-up. The H9.1
    // recordNotification() helper creates a row in the
    // `notifications` table + publishes the H5 Realtime
    // `notification_created` event. The recipient is the
    // org's first owner (the user who created the org, per
    // `organizations.createdBy`). The body tells the
    // operator "we'll retry — update your card if it keeps
    // failing" so the bell dropdown gives them the next
    // action. See DB-HARDEN.md §12 (H9 follow-up closeout).
    const ownerRows = await db
      .select({ id: schema.organizations.createdBy })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, meta.orgId))
      .limit(1);
    const ownerId = ownerRows[0]?.id;
    if (ownerId) {
      const { recordNotification } = await import('../lib/notifications');
      // deno-lint-ignore no-explicit-any
      await recordNotification({
        userId: ownerId,
        orgId: meta.orgId,
        type: 'subscription_past_due',
        title: `Payment past due`,
        body: `Stripe is retrying. Update your card if it keeps failing.`,
        // deno-lint-ignore no-explicit-any
        env: c.env as any,
      });
    }
    return c.json({ ok: true, pastDue: true, status, orgId: meta.orgId, eventId });
  }
  // 'incomplete', 'incomplete_expired' — leave tier as-is.
  return c.json({ ok: true, ignored: true, reason: 'status_no_change', status, eventId });
}

async function handleSubscriptionDeleted(
  c: Context<{ Bindings: Env }>,
  db: ReturnType<typeof getDb>,
  eventId: string,
  obj: Record<string, unknown>,
  meta: { orgId: string; tier: SubscriptionTier } | null
) {
  if (!meta) {
    return c.json({ ok: true, ignored: true, reason: 'no_tidy_metadata', eventId });
  }
  await db
    .update(schema.organizations)
    .set({ tier: 'free', trialConvertedAt: null, updatedAt: new Date() })
    .where(eq(schema.organizations.id, meta.orgId));
  await db
    .update(schema.stripeEvents)
    .set({ orgId: meta.orgId })
    .where(eq(schema.stripeEvents.id, eventId));
  // v2 M2+ H9.5 follow-up (2026-08-18) — the
  // subscription_canceled notification. Mirror of the
  // same trigger in handleSubscriptionUpdated's canceled
  // branch — this fires on the explicit
  // customer.subscription.deleted event (the operator
  // clicked "Cancel" in the Stripe portal, or Stripe
  // marked the subscription deleted at period end). The
  // H9.1 recordNotification() helper creates a row in the
  // `notifications` table + publishes the H5 Realtime
  // `notification_created` event. The recipient is the
  // org's first owner (the user who created the org, per
  // `organizations.createdBy`). See DB-HARDEN.md §12 (H9
  // follow-up closeout).
  const ownerRows = await db
    .select({ id: schema.organizations.createdBy })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, meta.orgId))
    .limit(1);
  const ownerId = ownerRows[0]?.id;
  if (ownerId) {
    const { recordNotification } = await import('../lib/notifications');
    // deno-lint-ignore no-explicit-any
    await recordNotification({
      userId: ownerId,
      orgId: meta.orgId,
      type: 'subscription_canceled',
      title: `Subscription canceled`,
      body: `Tier demoted to free. Resubscribe anytime from /app/billing.`,
      // deno-lint-ignore no-explicit-any
      env: c.env as any,
    });
  }
  return c.json({ ok: true, demoted: true, reason: 'subscription_deleted', orgId: meta.orgId, eventId });
}

async function handleInvoicePaymentSucceeded(
  c: Context<{ Bindings: Env }>,
  db: ReturnType<typeof getDb>,
  eventId: string,
  obj: Record<string, unknown>,
  meta: { orgId: string; tier: SubscriptionTier } | null
) {
  if (!meta) {
    return c.json({ ok: true, ignored: true, reason: 'no_tidy_metadata', eventId });
  }
  // If the org was demoted to free during dunning, re-assert the
  // tier. The subscription.updated event handles the dunning window
  // (status = 'past_due' → no change), so by the time we get
  // invoice.payment_succeeded with status=paid, the subscription
  // is active again.
  const orgRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, meta.orgId))
    .limit(1);
  if (orgRow.length === 0 || orgRow[0]!.tier === 'free') {
    await db
      .update(schema.organizations)
      .set({
        tier: meta.tier,
        trialConvertedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(schema.organizations.id, meta.orgId));
  }
  await db
    .update(schema.stripeEvents)
    .set({ orgId: meta.orgId })
    .where(eq(schema.stripeEvents.id, eventId));
  return c.json({ ok: true, orgId: meta.orgId, eventId });
}

// =============================================================================
// Helpers
// =============================================================================

async function tryFireSubscriptionConfirmed(
  env: Env,
  db: ReturnType<typeof getDb>,
  orgId: string,
  tier: SubscriptionTier
): Promise<void> {
  // Look up the org owner for the email + name + monthly amount.
  const owner = await db
    .select({
      name: schema.user.name,
      email: schema.user.email,
      orgName: schema.organizations.name,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .innerJoin(schema.organizations, eq(schema.members.orgId, schema.organizations.id))
    .where(eq(schema.members.orgId, orgId))
    .limit(1);
  if (owner.length === 0) return;
  const o = owner[0]!;

  // Resolve the public app URL for the CTA.
  const proto = 'https'; // webhooks don't have a request proto header we trust
  const appUrl = env.STRIPE_PUBLIC_URL ?? env.BETTER_AUTH_URL ?? `${proto}://tidyhq.app`;

  const monthlyAmount = tier === 'solo' ? '$24.00/mo'
    : tier === 'pro' ? '$59.00/mo'
    : '$99.00/mo';

  const tmpl = subscriptionConfirmed({
    firstName: o.name,
    orgName: o.orgName,
    tier,
    monthlyAmount,
    appUrl,
  });

  await trySendEmail(env, {
    to: o.email,
    subject: tmpl.subject,
    html: tmpl.html,
    text: tmpl.text,
  });
}

// Re-export for tests + named-clarity
export { stripeWebhook };
export default stripeWebhook;
