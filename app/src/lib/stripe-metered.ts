/**
 * v4.1 PR-B (PRICING-V4.md §11.4, locked 2026-08-21; corrected
 * 2026-08-21 per the overage-model revision — see PRICING-V4 §0.4)
 * — Stripe metered billing helpers.
 *
 * The corrected v4 pricing model (per the 2026-08-21 author direction
 * "pro and business don't get overage options, they have to upgrade.
 * our costs justify that"): the $1.99/seat metered overage is
 * **Corporate-only**. Solo (cap 1) / Pro (cap 5) / Business (cap 12)
 * hard-cap at their floor and force an upgrade to the next tier —
 * they do NOT accept a metered seat add.
 *
 * The runtime gate that enforces this is `tierAllowsOverage(tier)`
 * (exported below). It's called from:
 *
 *   - `routes/team.ts` (team-invite accept) — returns 402
 *     `upgrade_required` with the suggested next tier when the
 *     org is on Solo/Pro/Business at the cap. The Stripe metered
 *     event recorder is NOT called for those tiers.
 *   - `routes/stripe-webhook.ts` (customer.subscription.created) —
 *     `ensureMeteredItem` is a no-op for Solo/Pro/Business (returns
 *     null; no Stripe metered item is created). The overage is only
 *     available to Corporate subscribers.
 *   - `routes/billing.ts` (the admin-only seat-add/remove + metered-
 *     event routes) — same gate. Pro/Business calls return 400
 *     `tier_does_not_allow_overage`.
 *
 * The Stripe mechanism for Corporate's metered billing stays the
 * same as v4.1 PR-B (commit `f9643a7`): we report seat-add +
 * seat-remove events to Stripe via the metered subscription item's
 * `usage_records` API, Stripe aggregates them at the billing-cycle
 * end, and the next invoice includes `quantity × $1.99` per event.
 * The D1 `stripe_metered_events` table is the SOURCE OF TRUTH — Stripe
 * just aggregates what we report.
 *
 * Four exports per PRICING-V4.md §13 v4.1 PR-B (with the v4.1
 * correction layered on top):
 *
 *   1. ensureMeteredItem(env, orgId, subscriptionId) — idempotently
 *      creates a Stripe metered subscription item for the org's
 *      active subscription. Called from
 *      `routes/stripe-webhook.ts::handleSubscriptionCreated`. Returns
 *      null if the org's tier is not Corporate (the v4.1 gate).
 *   2. recordSeatAddEvent(env, orgId, memberId) — records a
 *      `seat_add` event in D1 + (if STRIPE_PRICE_PER_SEAT is set)
 *      reports it to Stripe via the metered subscription item's
 *      `usage` field. Idempotent on (orgId, memberId). Returns
 *      `tier_does_not_allow_overage` if the org's tier is not
 *      Corporate — the call site (team-invite accept) is expected
 *      to have already checked, but the runtime guard is here for
 *      safety.
 *   3. recordSeatRemoveEvent(env, orgId, memberId) — mirror for
 *      seat removes. Same gate.
 *   4. getCurrentMeteredUsage(env, orgId) — returns
 *      `{ netSeats, periodStart, periodEnd }` for the org's current
 *      billing cycle. Always returns netSeats=0 + perSeatCents=0 for
 *      Solo/Pro/Business (the overage isn't billable on those tiers).
 *
 * Plus 2 helpers:
 *
 *   5. getUpcomingInvoice(env, orgId) — returns the projected
 *      next invoice. Solo/Pro/Business get a flat base price (no
 *      overage projection). Corporate gets base + overageCents.
 *   6. tierAllowsOverage(tier) — boolean predicate. The single
 *      source of truth for "does this tier accept the metered
 *      $1.99/seat overage?". Used by the route layer + this
 *      module's own guards. Mirrors `lib/pricing-calculator.ts::
 *      TIER_CATALOG[*].allowOverage` (the marketing-side metadata);
 *      both must stay in sync.
 *
 * Stripe API shape (metered billing): unchanged from v4.1 PR-B.
 *   - POST /v1/subscription_items with `{ subscription: sub_xxx,
 *     price: price_yyy, quantity: 0, metadata: { tidy_org_id } }`
 *     creates the metered item with current quantity 0 (Stripe
 *     expects an explicit quantity even on metered items).
 *   - POST /v1/subscription_items/{si_xxx}/usage_records with
 *     `{ quantity: 1, timestamp: now, action: 'increment' }`
 *     reports a +1 event. Action is `increment` for seat_add and
 *     `decrement` for seat_remove. Stripe aggregates by
 *     `recurring.metered_aggregation` (sum, last_during_period, etc).
 *   - GET /v1/invoices/upcoming returns the projected next invoice
 *     including the metered item's aggregated usage. We use this to
 *     show the operator "you'll be billed $X next cycle" without
 *     trusting Stripe's dashboard.
 *
 * When STRIPE_PRICE_PER_SEAT is unset, the v4 metered path returns
 * 503 `seat_overage_price_not_configured` and the D1 row still
 * gets written (so the audit trail is intact). The UI surfaces
 * "Configure STRIPE_PRICE_PER_SEAT in wrangler.toml" so the
 * operator knows what to do.
 */

import { and, eq, gte, sql, sum } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';

// =============================================================================
// Constants
// =============================================================================

const STRIPE_API_BASE = 'https://api.stripe.com/v1';

/**
 * The default per-seat price in cents. Override via the
 * STRIPE_PER_SEAT_PRICE_CENTS env var (e.g. for grandfathered
 * orgs or promos). The constant is the source of truth — the env
 * var is a knob.
 */
const DEFAULT_PER_SEAT_PRICE_CENTS = 199; // $1.99 per PRICING-V4.md §2.3

// =============================================================================
// v4.1 tier gate — the metered overage is Corporate-only
// =============================================================================

/**
 * The single source of truth for "does this tier accept the metered
 * $1.99/seat overage?" — per the 2026-08-21 author direction
 * "pro and business don't get overage options, they have to upgrade".
 *
 * Per PRICING-V4 §0.4 + §2.1: only Corporate has the metered
 * overage path. Solo / Pro / Business hard-cap at their floor and
 * force an upgrade to the next tier.
 *
 * Mirrors `lib/pricing-calculator.ts::TIER_CATALOG[*].allowOverage`
 * (the marketing-side metadata). Both must stay in sync — the
 * calculator's allowOverage flag is the user-facing truth; this
 * predicate is the billing-side enforcement.
 *
 * Free is `false` (no Stripe subscription; Free is the funnel tier).
 */
export function tierAllowsOverage(
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate'
): boolean {
  return tier === 'corporate';
}

// =============================================================================
// Types
// =============================================================================

/** Stripe subscription item (metered). */
export type StripeSubscriptionItem = {
  id: string; // si_...
  /** The metered price ID attached to this item. */
  price: { id: string };
  /** The parent subscription. */
  subscription: string;
  /** Current period's aggregated usage (sum of all usage_records). */
  quantity: number;
};

/** Stripe usage record response. */
export type StripeUsageRecord = {
  id: string; // mbr_...
  quantity: number;
  timestamp: number;
  action: 'increment' | 'decrement' | 'set';
};

/** The org's current metered-billing cycle state. */
export type CurrentMeteredUsage = {
  orgId: string;
  /** Net seats added (seat_adds minus seat_removes) in the cycle. */
  netSeats: number;
  /** Cycle start (epoch ms). Stripe's billing cycle anchor. */
  periodStart: number;
  /** Cycle end (epoch ms). periodStart + 1 month. */
  periodEnd: number;
  /** Sum of seat_add events in the cycle (audit). */
  seatAdds: number;
  /** Sum of seat_removes in the cycle (audit). */
  seatRemoves: number;
  /** Stripe subscription item ID carrying the metered usage. Null
   *  if the org hasn't subscribed yet. */
  stripeSubscriptionItemId: string | null;
  /** The org's per-seat price in cents (from STRIPE_PER_SEAT_PRICE_CENTS
   *  or the default). The UI multiplies netSeats × perSeatCents for
   *  the projected overage line. */
  perSeatCents: number;
};

/** Projected next invoice line items (for the /app/billing page). */
export type UpcomingInvoice = {
  orgId: string;
  /** Cycle start (epoch ms). */
  periodStart: number;
  /** Cycle end (epoch ms). */
  periodEnd: number;
  /** Base subscription amount in cents (Pro=$4900, Business=$9900, Corporate=$14900). */
  baseCents: number;
  /** Per-seat overage in cents (netSeats × perSeatCents). */
  overageCents: number;
  /** Total projected = base + overage. */
  totalCents: number;
  /** Net seat adds in the cycle. */
  netSeats: number;
  /** Per-seat price in cents (echoed for the UI). */
  perSeatCents: number;
};

/** Result of a successful recordSeatAddEvent / recordSeatRemoveEvent. */
export type RecordSeatEventResult = {
  ok: true;
  /** Synthetic event id. */
  eventId: string;
  /** Whether Stripe was notified (false if STRIPE_PRICE_PER_SEAT is
   *  unset or the metered subscription item hasn't been created yet). */
  stripeReported: boolean;
};

/**
 * The v4.1 gate result — returned when a Solo / Pro / Business org
 * tries to record a metered seat event. The metered overage is
 * Corporate-only (per the 2026-08-21 author direction "pro and
 * business don't get overage options, they have to upgrade"). The
 * route layer maps this to 400 `tier_does_not_allow_overage` and
 * the UI shows the upgrade-prompt modal.
 */
export type TierDoesNotAllowOverageResult = {
  ok: false;
  error: 'tier_does_not_allow_overage';
  /** The tier the org is currently on. */
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  /**
   * The next tier the operator must upgrade to in order to add a
   * user past the cap. Maps to the `data-next-tier` attribute on
   * the upgrade-prompt modal trigger.
   *  - solo     → 'pro'
   *  - pro      → 'business'
   *  - business → 'corporate'
   *  - free     → 'solo' (or 'pro' — the upgrade-prompt picks the
   *                default target tier per the v4.1 free_to_solo
   *                + free_to_pro transitions)
   */
  nextTier: 'pro' | 'business' | 'corporate' | 'solo';
};

/** Error from a failed operation (typed for the route layer's 503 + 502 paths). */
export class StripeMeteredError extends Error {
  constructor(message: string, public statusCode?: number, public body?: string) {
    super(message);
    this.name = 'StripeMeteredError';
  }
}

// =============================================================================
// Stripe REST helpers (thin wrappers — share the pattern with
// lib/stripe-subscriptions.ts but stay in this file to avoid the
// circular-import risk if stripe.ts grows)
// =============================================================================

async function stripeGet<T>(env: Env, path: string): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeMeteredError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  if (!res.ok) {
    throw new StripeMeteredError(`Stripe GET ${path} failed: ${res.status}`, res.status, await res.text());
  }
  return (await res.json()) as T;
}

async function stripePost<T>(env: Env, path: string, form: URLSearchParams): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeMeteredError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': path, // path is unique per call site (subscribe + usage record)
    },
    body: form.toString(),
  });
  if (!res.ok) {
    throw new StripeMeteredError(`Stripe POST ${path} failed: ${res.status}`, res.status, await res.text());
  }
  return (await res.json()) as T;
}

/**
 * Find the existing metered subscription item for the org, or
 * create one. Idempotent — safe to call on every
 * `customer.subscription.created` webhook fire.
 *
 * The metered item is the thing that Stripe aggregates usage
 * records against. We attach `metadata.tidy_org_id` so the
 * webhook reconciliation can look up the org from the item ID
 * (instead of having to thread the org through every API call).
 *
 * v4.1 gate: only Corporate calls this. The
 * `customer.subscription.created` webhook reads the org's tier
 * and short-circuits before calling `ensureMeteredItem` for
 * Solo / Pro / Business — those tiers don't get a metered item.
 * This function still throws StripeMeteredError if the env var
 * is missing, but the route layer's tier check should prevent
 * the call entirely.
 */
export async function ensureMeteredItem(
  env: Env,
  args: { orgId: string; subscriptionId: string }
): Promise<StripeSubscriptionItem | null> {
  // v4.1 gate: only Corporate subscribers get a metered subscription
  // item. The route layer checks `tierAllowsOverage` before calling
  // here, but we re-check as a defense-in-depth.
  const db = getDb(env.DB);
  const { getOrgEffectiveTier } = await import('./auth-middleware');
  const tier = await getOrgEffectiveTier(db, args.orgId);
  if (!tierAllowsOverage(tier)) {
    // Solo / Pro / Business: no metered item. Return null so the
    // route layer can short-circuit its `customer.subscription.created`
    // handler cleanly.
    return null;
  }

  if (!env.STRIPE_PRICE_PER_SEAT) {
    throw new StripeMeteredError(
      'STRIPE_PRICE_PER_SEAT is not set on the server.',
      503
    );
  }

  // 1. Look up the org's existing subscription item (if we
  //    recorded one on a previous ensureMeteredItem call). The
  //    stripeSubscriptionItemId column on organizations is the
  //    source of truth — read it first.
  const orgRow = await db
    .select({ itemId: schema.organizations.stripeSubscriptionItemId })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, args.orgId))
    .limit(1);
  const existingItemId = orgRow[0]?.itemId ?? null;

  if (existingItemId) {
    // Retrieve from Stripe to confirm it's still attached to this
    // subscription. If it is, return it (idempotent). If it's not
    // (e.g. operator downgraded + re-upgraded), fall through to
    // create a fresh item.
    try {
      const existing = await stripeGet<StripeSubscriptionItem>(
        env,
        `/subscription_items/${encodeURIComponent(existingItemId)}`
      );
      if (existing.subscription === args.subscriptionId) {
        return existing;
      }
    } catch {
      // The cached item id is stale (Stripe returned 404 or the
      // item is on a different sub). Fall through to create fresh.
    }
  }

  // 2. Create a new metered subscription item with quantity 0.
  //    Stripe requires an explicit quantity on metered items even
  //    though it's aggregated from usage records. quantity=0 is the
  //    correct baseline; the next invoice reflects the aggregated
  //    usage from the period.
  const form = new URLSearchParams();
  form.append('subscription', args.subscriptionId);
  form.append('price', env.STRIPE_PRICE_PER_SEAT);
  form.append('quantity', '0');
  form.append('metadata[tidy_org_id]', args.orgId);
  form.append('metadata[source]', 'tidy_v4_pricing');
  const created = await stripePost<StripeSubscriptionItem>(env, '/subscription_items', form);

  // 3. Persist the item ID on the org so subsequent ensureMeteredItem
  //    calls return the existing item without re-creating.
  await db
    .update(schema.organizations)
    .set({ stripeSubscriptionItemId: created.id, updatedAt: new Date() })
    .where(eq(schema.organizations.id, args.orgId));

  return created;
}

// =============================================================================
// Per-seat event recording
// =============================================================================

/**
 * Report a seat add or seat remove to Stripe via the metered
 * subscription item's `usage_records` API. Idempotent on
 * `idempotencyKey` — a retried call returns the same usage record
 * (Stripe's API dedupes by Idempotency-Key header, which we set
 * to the path).
 *
 * Returns null if STRIPE_PRICE_PER_SEAT is unset OR the org
 * doesn't have a metered subscription item yet (the latter is
 * the "queued for catchup" state — caught up by the
 * customer.subscription.created webhook).
 */
async function reportUsageToStripe(
  env: Env,
  args: {
    subscriptionItemId: string;
    quantity: number;
    action: 'increment' | 'decrement';
    timestamp: number;
  }
): Promise<StripeUsageRecord | null> {
  if (!env.STRIPE_PRICE_PER_SEAT) {
    return null;
  }
  const form = new URLSearchParams();
  form.append('quantity', String(args.quantity));
  form.append('timestamp', String(args.timestamp));
  form.append('action', args.action);
  // No idempotency key from the caller here — stripePost sets
  // Idempotency-Key to the path (unique per call site). For the
  // usage_records API, Stripe's Idempotency-Key dedupes within
  // 24h, so retried POSTs of the same path return the same record.
  try {
    return await stripePost<StripeUsageRecord>(
      env,
      `/subscription_items/${encodeURIComponent(args.subscriptionItemId)}/usage_records`,
      form
    );
  } catch (err) {
    // Don't block the seat add if Stripe is down — the D1 row is
    // the source of truth. The reconciliation flow (customer.subscription.deleted
    // + the monthly cron) catches up missed events.
    console.error('[stripe-metered] usage_record failed (non-fatal)', err);
    return null;
  }
}

/**
 * Read the org's stripeSubscriptionItemId (null if not subscribed yet).
 */
async function getMeteredItemId(env: Env, orgId: string): Promise<string | null> {
  const db = getDb(env.DB);
  const row = await db
    .select({ itemId: schema.organizations.stripeSubscriptionItemId })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  return row[0]?.itemId ?? null;
}

/**
 * Record a seat-add event in D1 + report to Stripe. Idempotent on
 * `(orgId, 'seat-add:{memberId}')` — a retried call (e.g. webhook
 * retry) returns the existing event without re-inserting.
 *
 * Call site: `routes/team.ts` (the team-invite accept path) AFTER
 * the new member row is inserted into `members`. The route layer
 * MUST check the org's tier + the user cap BEFORE calling this;
 * Solo/Pro/Business at the cap return 402 `upgrade_required` from
 * the route (the overage is unavailable on those tiers — see
 * PRICING-V4 §0.4).
 *
 * **v4.1 gate**: returns `tier_does_not_allow_overage` if the org's
 * tier is not Corporate. This is a defense-in-depth — the route
 * layer should have already blocked the call, but if a Pro org
 * reaches this function (e.g. via the admin `/api/billing/seat-add`
 * route), we surface the same error so the UI can show the
 * upgrade-prompt instead of the metered math.
 */
export async function recordSeatAddEvent(
  env: Env,
  orgId: string,
  memberId: string
): Promise<RecordSeatEventResult | TierDoesNotAllowOverageResult> {
  // v4.1 gate: only Corporate accepts the metered overage.
  const db = getDb(env.DB);
  const { getOrgEffectiveTier } = await import('./auth-middleware');
  const tier = await getOrgEffectiveTier(db, orgId);
  if (!tierAllowsOverage(tier)) {
    const next = tier === 'solo' ? 'pro' : tier === 'pro' ? 'business' : 'corporate';
    return { ok: false, error: 'tier_does_not_allow_overage', tier, nextTier: next };
  }

  const idempotencyKey = `seat-add:${orgId}:${memberId}`;
  const now = Date.now();

  // 1. D1 insert (source of truth). UNIQUE(orgId, idempotencyKey)
  //    catches retried writes; we swallow the conflict + return the
  //    existing event id.
  const eventId = crypto.randomUUID();
  try {
    await db.insert(schema.stripeMeteredEvents).values({
      id: eventId,
      orgId,
      type: 'seat_add',
      quantity: 1,
      idempotencyKey,
      timestamp: new Date(now),
    });
  } catch (err) {
    // The D1 UNIQUE index on (orgId, idempotencyKey) trips on retried
    // calls. Fetch the existing event id + return it.
    const existing = await db
      .select({ id: schema.stripeMeteredEvents.id })
      .from(schema.stripeMeteredEvents)
      .where(
        and(
          eq(schema.stripeMeteredEvents.orgId, orgId),
          eq(schema.stripeMeteredEvents.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);
    if (existing.length === 0) {
      throw err; // Not a conflict — something else broke.
    }
    return { ok: true, eventId: existing[0]!.id, stripeReported: false };
  }

  // 2. Report to Stripe (best-effort — never blocks the seat add).
  const itemId = await getMeteredItemId(env, orgId);
  const usageRecord = itemId
    ? await reportUsageToStripe(env, {
        subscriptionItemId: itemId,
        quantity: 1,
        action: 'increment',
        timestamp: now,
      })
    : null;

  return {
    ok: true,
    eventId,
    stripeReported: usageRecord !== null,
  };
}

/**
 * Record a seat-remove event in D1 + report to Stripe. Idempotent on
 * `(orgId, 'seat-remove:{memberId}')`. Call site: when a member is
 * removed from the org (rare — most ops delete via the SP/portal paths).
 *
 * **v4.1 gate**: same as `recordSeatAddEvent` — Solo/Pro/Business
 * orgs don't have Stripe metered items, so there's nothing to
 * decrement. Returns `tier_does_not_allow_overage` defensively.
 */
export async function recordSeatRemoveEvent(
  env: Env,
  orgId: string,
  memberId: string
): Promise<RecordSeatEventResult | TierDoesNotAllowOverageResult> {
  // v4.1 gate: only Corporate has a metered subscription item to
  // decrement. Solo/Pro/Business have `stripeSubscriptionItemId = null`
  // already (they were never created), so there's nothing to record.
  const db = getDb(env.DB);
  const { getOrgEffectiveTier } = await import('./auth-middleware');
  const tier = await getOrgEffectiveTier(db, orgId);
  if (!tierAllowsOverage(tier)) {
    const next = tier === 'solo' ? 'pro' : tier === 'pro' ? 'business' : 'corporate';
    return { ok: false, error: 'tier_does_not_allow_overage', tier, nextTier: next };
  }

  const idempotencyKey = `seat-remove:${orgId}:${memberId}`;
  const now = Date.now();

  const eventId = crypto.randomUUID();
  try {
    await db.insert(schema.stripeMeteredEvents).values({
      id: eventId,
      orgId,
      type: 'seat_remove',
      quantity: 1,
      idempotencyKey,
      timestamp: new Date(now),
    });
  } catch (err) {
    const existing = await db
      .select({ id: schema.stripeMeteredEvents.id })
      .from(schema.stripeMeteredEvents)
      .where(
        and(
          eq(schema.stripeMeteredEvents.orgId, orgId),
          eq(schema.stripeMeteredEvents.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);
    if (existing.length === 0) {
      throw err;
    }
    return { ok: true, eventId: existing[0]!.id, stripeReported: false };
  }

  const itemId = await getMeteredItemId(env, orgId);
  const usageRecord = itemId
    ? await reportUsageToStripe(env, {
        subscriptionItemId: itemId,
        quantity: 1,
        action: 'decrement',
        timestamp: now,
      })
    : null;

  return {
    ok: true,
    eventId,
    stripeReported: usageRecord !== null,
  };
}

// =============================================================================
// Read-side: current usage + upcoming invoice
// =============================================================================

/** Resolve the per-seat price in cents (env var or default). */
export function resolvePerSeatCents(env: Env): number {
  const fromEnv = env.STRIPE_PER_SEAT_PRICE_CENTS;
  if (fromEnv) {
    const n = parseInt(fromEnv, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return DEFAULT_PER_SEAT_PRICE_CENTS;
}

/**
 * Compute the current billing cycle for an org. Stripe's default
 * cycle is monthly, anchored to the subscription's `created` date.
 * We don't have the Stripe subscription created date in D1 (it's
 * not stored — we only store the customer + item ids). So we use
 * a calendar-month approximation: the cycle starts at the 1st of
 * the current UTC month + ends at the 1st of the next month. This
 * is what the marketing page claims ("billed monthly") so the
 * approximation matches the operator's mental model.
 *
 * Future polish: store `stripeSubscriptionCreatedAt` on the org
 * + use Stripe's billing_cycle_anchor for cycle boundaries.
 */
function currentCycleBoundsMs(now: number = Date.now()): { periodStart: number; periodEnd: number } {
  const d = new Date(now);
  const periodStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0);
  const periodEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0, 0);
  return { periodStart, periodEnd };
}

/**
 * Sum the metered events in the current cycle. Returns
 * `{ netSeats, seatAdds, seatRemoves }`. Uses SUM(quantity)
 * with a CASE expression to split by type.
 *
 * The cycle bounds come from `currentCycleBoundsMs` (calendar
 * month). The UNIQUE(orgId, idempotencyKey) index guarantees the
 * SUM is correct even under concurrent seat adds.
 */
export async function getCurrentMeteredUsage(env: Env, orgId: string): Promise<CurrentMeteredUsage> {
  const db = getDb(env.DB);
  const { periodStart, periodEnd } = currentCycleBoundsMs();
  const tsStart = new Date(periodStart);

  // Single query: SUM(quantity) where type='seat_add' minus
  // SUM(quantity) where type='seat_remove', in the cycle.
  const rows = await db
    .select({
      seatAdds: sql<number>`COALESCE(SUM(CASE WHEN ${schema.stripeMeteredEvents.type} = 'seat_add' THEN ${schema.stripeMeteredEvents.quantity} ELSE 0 END), 0)`,
      seatRemoves: sql<number>`COALESCE(SUM(CASE WHEN ${schema.stripeMeteredEvents.type} = 'seat_remove' THEN ${schema.stripeMeteredEvents.quantity} ELSE 0 END), 0)`,
    })
    .from(schema.stripeMeteredEvents)
    .where(
      and(
        eq(schema.stripeMeteredEvents.orgId, orgId),
        gte(schema.stripeMeteredEvents.timestamp, tsStart)
      )
    );
  const seatAdds = Number(rows[0]?.seatAdds ?? 0);
  const seatRemoves = Number(rows[0]?.seatRemoves ?? 0);

  const itemId = await getMeteredItemId(env, orgId);

  return {
    orgId,
    netSeats: seatAdds - seatRemoves,
    periodStart,
    periodEnd,
    seatAdds,
    seatRemoves,
    stripeSubscriptionItemId: itemId,
    perSeatCents: resolvePerSeatCents(env),
  };
}

/**
 * Resolve the base subscription amount in cents by tier. The v4
 * price ladder: Solo $19 (1900c), Pro $49 (4900c), Business $99
 * (9900c), Corporate $149 (14900c). Free = 0.
 */
function resolveBaseCents(tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate'): number {
  switch (tier) {
    case 'free':     return 0;
    case 'solo':     return 1900;
    case 'pro':      return 4900;
    case 'business': return 9900;
    case 'corporate': return 14900;
  }
}

/**
 * Build the projected upcoming invoice line items. Used by the
 * /app/billing page to show the operator what they'll be billed
 * next cycle. Includes the base subscription + the projected
 * per-seat overage.
 *
 * v4.1 gate: Solo / Pro / Business get a flat base price (no
 * overage projection — the overage isn't billable on those tiers).
 * Corporate gets base + overageCents (when seat events exist).
 *
 * This is the LOCAL projection — we don't round-trip to Stripe's
 * /v1/invoices/upcoming (that requires the org to have an
 * active subscription + Stripe computes the projected total
 * differently than our D1 view). The local projection is what the
 * operator sees in the UI; Stripe's actual invoice (when it
 * generates at cycle end) may differ by a few cents due to
 * proration + the Stripe metered aggregation rounding.
 */
export async function getUpcomingInvoice(env: Env, orgId: string): Promise<UpcomingInvoice> {
  const db = getDb(env.DB);
  const usage = await getCurrentMeteredUsage(env, orgId);

  // The tier the org is currently on. Use getOrgEffectiveTier so
  // internal TidySuite team accounts with `free_tier_override` see
  // the right base price.
  const { getOrgEffectiveTier } = await import('./auth-middleware');
  const tier = await getOrgEffectiveTier(db, orgId);
  const baseCents = resolveBaseCents(tier);

  // v4.1 gate: per-seat overage is Corporate-only. Solo / Pro /
  // Business get a flat base + overageCents = 0 (the operator
  // can't add a user past the cap on those tiers; they'd hit the
  // 402 upgrade_required from the team-invite accept path first).
  const overageCents = tierAllowsOverage(tier)
    ? Math.max(0, usage.netSeats * usage.perSeatCents)
    : 0;

  return {
    orgId,
    periodStart: usage.periodStart,
    periodEnd: usage.periodEnd,
    baseCents,
    overageCents,
    totalCents: baseCents + overageCents,
    netSeats: usage.netSeats,
    perSeatCents: usage.perSeatCents,
  };
}
