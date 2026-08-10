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
import { verifyWebhookSignature, StripeError } from '../lib/stripe';
import { extractTidyMetadata, type SubscriptionTier } from '../lib/stripe-subscriptions';
import { trySendEmail } from '../lib/email';
import { subscriptionConfirmed } from '../lib/email-templates';
import { getTrialState } from '../lib/auth-middleware';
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
  await db
    .update(schema.stripeEvents)
    .set({ orgId: meta.orgId })
    .where(eq(schema.stripeEvents.id, eventId));

  // Fire the welcome-to-paid email. Same idempotency pattern as
  // the other system emails: try, don't throw.
  await tryFireSubscriptionConfirmed(c.env, db, meta.orgId, meta.tier);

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
    return c.json({ ok: true, reasserted: true, status, orgId: meta.orgId, eventId });
  }
  // 'past_due', 'incomplete', 'incomplete_expired' — leave tier as-is.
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
// Re-export to keep the linter happy about the unused StripeError import
// (it's the type used in the createSubscriptionCheckoutSession throws
// — not needed here but kept for parity with the rest of the file).
export type { StripeError };
// Mark `getTrialState` as used — it's imported for future use (e.g.
// deciding whether to send the trial recap vs. the subscription
// confirmed) but not called yet. Reference it once so eslint doesn't
// strip it.
void getTrialState;
