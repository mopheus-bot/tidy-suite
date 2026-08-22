/**
 * /app/billing + /api/billing/* — Stripe subscription billing (PR C, §16 + §17.3).
 *
 * Three endpoints, all under the /app shell (requireAuth):
 *   - GET  /app/billing                          — operator's billing page (HTML)
 *   - POST /api/billing/checkout                 — create Stripe subscription Checkout
 *   - POST /api/orgs/:id/convert                 — manual convert (owner-only, TidySuite fallback)
 *
 * The Stripe webhook is in `routes/stripe-webhook.ts` (no auth, signature is the auth).
 *
 * v0.9.1 — three paid tiers (Solo $24, Pro $59, Business $99). The
 * `/api/billing/checkout` body picks the tier; the page renders all
 * three with their feature highlights from §6.1.
 *
 * Until STRIPE_SECRET_KEY is set, /app/billing renders with disabled
 * "Convert" buttons and a "Stripe not configured — email TidySuite to
 * convert" notice. /api/billing/checkout returns 503 in the same
 * state. The manual convert endpoint works regardless of Stripe.
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import {
  createAuth,
} from '../lib/auth';
import {
  loadUserOrgs,
  getTrialState,
  parseJson,
  requireAuth,
  type AppContext,
} from '../lib/auth-middleware';
import {
  escape,
  renderShell,
  TIER_DISPLAY_NAME,
  type OrgSummary,
  type SessionUser,
} from '../lib/page';
import {
  createSubscriptionCheckoutSession,
  findOrCreateCustomer,
  resolvePriceId,
  stripeConfigured,
  type SubscriptionTier,
} from '../lib/stripe-subscriptions';
import { StripeError } from '../lib/stripe';
// v4.1 PR-B (PRICING-V4.md §11.4, 2026-08-21) — the per-seat
// metered billing helpers. The 4 new routes below expose:
//   POST /api/billing/seat-add        — convenience wrapper
//   POST /api/billing/seat-remove     — convenience wrapper
//   POST /api/billing/metered-event   — raw event recorder
//   GET  /api/billing/upcoming-invoice — projected next invoice
import {
  getUpcomingInvoice,
  recordSeatAddEvent,
  recordSeatRemoveEvent,
  StripeMeteredError,
} from '../lib/stripe-metered';

// =============================================================================
// Sub-router: HTML page (GET /app/billing)
// =============================================================================

const appBilling = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

appBilling.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    const u = (session?.user as SessionUser) ?? null;
    c.set('user', u);
  } catch {
    c.set('user', null);
  }
  await next();
});

appBilling.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) {
    // No active org is unusual — auth.ts auto-creates one on signup.
    return c.redirect('/app');
  }
  const trial = await getTrialState(c, activeOrg.id);

  // Pull the current tier + last conversion time so the page can
  // show the right "you're on X" headline + the manual-convert
  // button visibility.
  const db = getDb(c.env.DB);
  const orgRow = await db
    .select({
      tier: schema.organizations.tier,
      trialEndsAt: schema.organizations.trialEndsAt,
      trialConvertedAt: schema.organizations.trialConvertedAt,
      stripeCustomerId: schema.organizations.stripeCustomerId,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, activeOrg.id))
    .limit(1);
  const org = orgRow[0]!;
  const isStripeLive = stripeConfigured(c.env);
  const isActiveSubscription =
    (org.tier === 'solo' || org.tier === 'pro' || org.tier === 'business' || org.tier === 'corporate') &&
    !!org.trialConvertedAt;
  const body = renderBillingBody({
    tier: org.tier,
    trialEndsAt: org.trialEndsAt,
    trialConvertedAt: org.trialConvertedAt,
    isStripeLive,
    isActiveSubscription,
    trial,
  });
  return c.html(
    renderShell({
      title: 'Billing · Tidy',
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

// =============================================================================
// Sub-router: API (POST /api/billing/checkout, POST /api/orgs/:id/convert)
// =============================================================================

const api = new Hono<AppContext>();
api.use('*', requireAuth);

// ---------- POST /api/billing/checkout ----------

type CheckoutBody = { tier: SubscriptionTier };

function validateCheckoutBody(raw: unknown): CheckoutBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (r.tier !== 'solo' && r.tier !== 'pro' && r.tier !== 'business' && r.tier !== 'corporate') {
    return { error: 'tier must be one of "solo", "pro", "business", "corporate"' };
  }
  return { tier: r.tier };
}

api.post('/checkout', async (c) => {
  const parsed = await parseJson<CheckoutBody>(c, validateCheckoutBody);
  if (!parsed.ok) return parsed.response;
  const { tier } = parsed.data;
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  if (!stripeConfigured(c.env)) {
    return c.json(
      {
        error: 'stripe_not_configured',
        message: 'Stripe billing is not configured on this server. Email tidy-test-account@proton.me to convert manually.',
      },
      503
    );
  }
  if (!resolvePriceId(c.env, tier)) {
    return c.json(
      {
        error: 'price_not_configured',
        message: `STRIPE_PRICE_${tier.toUpperCase()} is not set on the server.`,
      },
      503
    );
  }

  // Lazy-create the Stripe customer. We pass the operator's email
  // so Stripe's "send receipt" lands in the right inbox.
  const db = getDb(c.env.DB);
  const orgRow = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      stripeCustomerId: schema.organizations.stripeCustomerId,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgSummary = orgRow[0]!;

  let customerId: string;
  try {
    const customer = await findOrCreateCustomer(c.env, {
      orgId: org.id,
      orgName: orgSummary.name,
      email: user.email,
      existingCustomerId: orgSummary.stripeCustomerId,
    });
    customerId = customer.id;
  } catch (err) {
    return c.json(
      {
        error: 'stripe_customer_error',
        message: err instanceof Error ? err.message : 'Failed to create Stripe customer.',
      },
      502
    );
  }

  // Persist the customer ID on the org so future events correlate.
  if (customerId !== orgSummary.stripeCustomerId) {
    await db
      .update(schema.organizations)
      .set({ stripeCustomerId: customerId, updatedAt: new Date() })
      .where(eq(schema.organizations.id, org.id));
  }

  // Build the success/cancel URLs.
  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  const host = c.req.header('host') ?? 'tidyhq.app';
  const publicBase = c.env.STRIPE_PUBLIC_URL ?? `${proto}://${host}`;
  const successUrl = `${publicBase}/app/billing?session_id={CHECKOUT_SESSION_ID}&status=success`;
  const cancelUrl = `${publicBase}/app/billing?status=cancel`;

  let session;
  try {
    session = await createSubscriptionCheckoutSession(c.env, {
      customerId,
      tier,
      orgId: org.id,
      successUrl,
      cancelUrl,
      idempotencyKey: `org:${org.id}:tier:${tier}:checkout`,
    });
  } catch (err) {
    const status = err instanceof StripeError && err.statusCode === 503 ? 503 : 502;
    return c.json(
      {
        error: 'stripe_checkout_error',
        message: err instanceof Error ? err.message : 'Failed to create Stripe checkout session.',
      },
      status
    );
  }

  return c.json({
    url: session.url,
    sessionId: session.id,
    tier,
  });
});

// ---------- POST /api/billing/convert ----------
// TidySuite-team fallback: convert the current org out-of-band when
// Stripe is not wired (or for comp accounts). Sets trialConvertedAt
// = now and tier to the chosen tier. Owner-only.
//
// Mounted at /api/billing/convert (not /api/orgs/:id/convert) because
// Hono's `app.route()` REPLACES prior mounts at the same path —
// mounting under /api/orgs would shadow the existing orgs router.

type ConvertBody = { tier?: SubscriptionTier };

function validateConvertBody(raw: unknown): ConvertBody | { error: string } {
  if (raw === null || raw === undefined) return { tier: 'business' };
  if (typeof raw !== 'object') return { error: 'Body must be a JSON object or null' };
  const r = raw as Record<string, unknown>;
  if (r.tier === undefined) return { tier: 'business' };
  if (r.tier !== 'solo' && r.tier !== 'pro' && r.tier !== 'business' && r.tier !== 'corporate') {
    return { error: 'tier must be one of "solo", "pro", "business", "corporate"' };
  }
  return { tier: r.tier };
}

api.post('/convert', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  // Manual convert is owner-only.
  if (org.role !== 'owner') {
    return c.json(
      { error: 'forbidden', message: 'Only the org owner can convert manually.' },
      403
    );
  }
  const parsed = await parseJson<ConvertBody>(c, validateConvertBody);
  if (!parsed.ok) return parsed.response;
  const tier = parsed.data.tier ?? 'business';
  const db = getDb(c.env.DB);
  const now = new Date();
  await db
    .update(schema.organizations)
    .set({
      tier,
      trialConvertedAt: now,
      trialEndsAt: null,
      convertedByUserId: c.get('user')?.id ?? null,
      updatedAt: now,
    })
    .where(eq(schema.organizations.id, org.id));
  // PR K (§22.3): when an operator manually converts (Free/Solo/Pro
  // → Business, or any → Corporate), treat it as a fresh white-glove
  // signup. The team wants to know about the conversion so they can
  // offer the setup call to operators who skipped the trial flow.
  // Best-effort: a CRM failure doesn't 500 the convert endpoint.
  if (tier === 'business' || tier === 'corporate') {
    try {
      const { notifyWhiteGloveSignup } = await import('../lib/crm');
      await notifyWhiteGloveSignup(org.id, c.env);
    } catch (err) {
      console.error('[billing] white-glove ping failed (non-fatal)', org.id, err);
    }
  }
  return c.json({ ok: true, tier, trialConvertedAt: now.getTime() });
});

// ---------- POST /api/billing/upgrade-checkout ----------
// v4.1 PR-C (PRICING-V4.md §11.3, 2026-08-21) — called by the
// upgrade-prompt modal. The modal sends { targetTier } from its
// data-target-tier attribute; we create the Stripe Checkout
// Session + return the URL. The webhook (customer.subscription.created)
// handles the tier flip. Owner/admin only — this is a billing
// decision, not a UX surface for everyone.

type UpgradeCheckoutBody = { targetTier: SubscriptionTier };

function validateUpgradeCheckoutBody(raw: unknown): UpgradeCheckoutBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (r.targetTier !== 'solo' && r.targetTier !== 'pro' && r.targetTier !== 'business' && r.targetTier !== 'corporate') {
    return { error: 'targetTier must be one of "solo", "pro", "business", "corporate"' };
  }
  return { targetTier: r.targetTier };
}

api.post('/upgrade-checkout', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  if (org.role !== 'owner' && org.role !== 'admin') {
    return c.json({ error: 'forbidden', message: 'Only owner or admin can upgrade.' }, 403);
  }
  const parsed = await parseJson<UpgradeCheckoutBody>(c, validateUpgradeCheckoutBody);
  if (!parsed.ok) return parsed.response;
  const { targetTier } = parsed.data;
  if (!stripeConfigured(c.env)) {
    return c.json(
      {
        error: 'stripe_not_configured',
        message: 'Stripe billing is not configured on this server. Email tidy-test-account@proton.me to convert manually.',
      },
      503
    );
  }
  if (!resolvePriceId(c.env, targetTier)) {
    return c.json(
      {
        error: 'price_not_configured',
        message: `STRIPE_PRICE_${targetTier.toUpperCase()} is not set on the server.`,
      },
      503
    );
  }

  // Lazy-create the Stripe customer (same pattern as /checkout).
  const db = getDb(c.env.DB);
  const orgRow = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      stripeCustomerId: schema.organizations.stripeCustomerId,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgSummary = orgRow[0]!;

  let customerId: string;
  try {
    const customer = await findOrCreateCustomer(c.env, {
      orgId: org.id,
      orgName: orgSummary.name,
      email: c.get('user')?.email,
      existingCustomerId: orgSummary.stripeCustomerId,
    });
    customerId = customer.id;
  } catch (err) {
    return c.json(
      {
        error: 'stripe_customer_error',
        message: err instanceof Error ? err.message : 'Failed to create Stripe customer.',
      },
      502
    );
  }

  // Persist the customer ID on the org.
  if (customerId !== orgSummary.stripeCustomerId) {
    await db
      .update(schema.organizations)
      .set({ stripeCustomerId: customerId, updatedAt: new Date() })
      .where(eq(schema.organizations.id, org.id));
  }

  // Build the success/cancel URLs.
  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  const host = c.req.header('host') ?? 'tidyhq.app';
  const publicBase = c.env.STRIPE_PUBLIC_URL ?? `${proto}://${host}`;
  const successUrl = `${publicBase}/app/billing?session_id={CHECKOUT_SESSION_ID}&status=success`;
  const cancelUrl = `${publicBase}/app/billing?status=cancel`;

  let session;
  try {
    session = await createSubscriptionCheckoutSession(c.env, {
      customerId,
      tier: targetTier,
      orgId: org.id,
      successUrl,
      cancelUrl,
      // Idempotency key includes the target tier so the modal can't
      // accidentally double-charge by clicking "Confirm" twice.
      idempotencyKey: `org:${org.id}:upgrade:${targetTier}:checkout`,
    });
  } catch (err) {
    const status = err instanceof StripeError && err.statusCode === 503 ? 503 : 502;
    return c.json(
      {
        error: 'stripe_checkout_error',
        message: err instanceof Error ? err.message : 'Failed to create Stripe checkout session.',
      },
      status
    );
  }

  return c.json({
    url: session.url,
    sessionId: session.id,
    tier: targetTier,
  });
});

// =============================================================================
// Route composition
//
// CRITICAL: Hono's `route()` call binds a snapshot of the sub-router's
// routes at call time. Any `api.post/get/...` calls made AFTER the
// `billing.route('/', api)` call are NOT visible to the parent app.
// The 4 v4.1 PR-B routes (seat-add / seat-remove / metered-event /
// upcoming-invoice) were previously registered AFTER the route call
// (the original PR-B commit dropped them in between `billing.route`
// and `export default`), which left them invisible at runtime —
// hitting any of them produced HTTP 500 (because the request never
// reached the handler and Hono's not-found path couldn't construct
// a 404 in a way the Worker's Response constructor accepted).
//
// Fix: register ALL routes on `api` first, THEN call `billing.route('/', api)`
// exactly once, AFTER every `api.*` registration. The composition
// step is pinned by source-read lock-in tests below.
// =============================================================================

// Combine under /api/billing

// ---------- POST /api/billing/seat-add ----------
// Admin-only convenience wrapper. The normal path is the team-
// invite accept endpoint (which calls recordSeatAddEvent
// automatically). This route exists for the rare case where an
// admin needs to manually log a seat add (e.g. data import from
// a competitor that brings existing users with it).

type SeatEventBody = { memberId: string };

function validateSeatEventBody(raw: unknown): SeatEventBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.memberId !== 'string' || !r.memberId) {
    return { error: 'memberId is required' };
  }
  return { memberId: r.memberId };
}

api.post('/seat-add', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  if (org.role !== 'owner' && org.role !== 'admin') {
    return c.json({ error: 'forbidden', message: 'Only owner or admin can log a seat add.' }, 403);
  }
  const parsed = await parseJson<SeatEventBody>(c, validateSeatEventBody);
  if (!parsed.ok) return parsed.response;
  try {
    const result = await recordSeatAddEvent(c.env, org.id, parsed.data.memberId);
    // v4.1 gate: Solo/Pro/Business can't record a metered seat add.
    // The result is `tier_does_not_allow_overage` with the suggested
    // next tier — map to 400 + the upgrade-prompt payload so the UI
    // can open the modal.
    if (result.ok === false && result.error === 'tier_does_not_allow_overage') {
      return c.json(
        {
          error: 'tier_does_not_allow_overage',
          message: `Metered per-seat overage is only available on Corporate. ${result.tier} operators must upgrade to ${result.nextTier} to add more users.`,
          currentTier: result.tier,
          nextTier: result.nextTier,
        },
        400
      );
    }
    return c.json(result);
  } catch (err) {
    if (err instanceof StripeMeteredError) {
      // StripeMeteredError carries the upstream status (503 from
      // Stripe being down, 502 from a bad gateway, etc). Map 1:1
      // with a sensible default of 502 (the route is the gateway
      // between the operator and Stripe).
      const status = err.statusCode === 503 ? 503 : 502;
      return c.json(
        { error: 'stripe_metered_error', message: err.message },
        status
      );
    }
    throw err;
  }
});

// ---------- POST /api/billing/seat-remove ----------
// Mirror of /seat-add for the rare seat-remove case. Most seat
// removals happen via the member-remove flow in routes/team.ts
// (which doesn't currently call recordSeatRemoveEvent — that's a
// future polish when we add the explicit remove-member UI).

api.post('/seat-remove', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  if (org.role !== 'owner' && org.role !== 'admin') {
    return c.json({ error: 'forbidden', message: 'Only owner or admin can log a seat remove.' }, 403);
  }
  const parsed = await parseJson<SeatEventBody>(c, validateSeatEventBody);
  if (!parsed.ok) return parsed.response;
  try {
    const result = await recordSeatRemoveEvent(c.env, org.id, parsed.data.memberId);
    // v4.1 gate: same as /seat-add — Solo/Pro/Business have no
    // Stripe metered item to decrement. Surface the same
    // `tier_does_not_allow_overage` so the UI is consistent.
    if (result.ok === false && result.error === 'tier_does_not_allow_overage') {
      return c.json(
        {
          error: 'tier_does_not_allow_overage',
          message: `Metered per-seat overage is only available on Corporate. ${result.tier} operators must upgrade to ${result.nextTier} to use the metered path.`,
          currentTier: result.tier,
          nextTier: result.nextTier,
        },
        400
      );
    }
    return c.json(result);
  } catch (err) {
    if (err instanceof StripeMeteredError) {
      // StripeMeteredError carries the upstream status (503 from
      // Stripe being down, 502 from a bad gateway, etc). Map 1:1
      // with a sensible default of 502 (the route is the gateway
      // between the operator and Stripe).
      const status = err.statusCode === 503 ? 503 : 502;
      return c.json(
        { error: 'stripe_metered_error', message: err.message },
        status
      );
    }
    throw err;
  }
});

// ---------- POST /api/billing/metered-event ----------
// Raw event recorder. Used by the test suite + future polish (CSV
// imports that bulk-add seats). The body shape matches the
// `stripe_metered_events` row directly. The route is admin-only.

type MeteredEventBody = {
  type: 'seat_add' | 'seat_remove';
  quantity?: number;
  idempotencyKey: string;
  memberId?: string;
};

function validateMeteredEventBody(raw: unknown): MeteredEventBody | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (r.type !== 'seat_add' && r.type !== 'seat_remove') {
    return { error: 'type must be "seat_add" or "seat_remove"' };
  }
  if (typeof r.idempotencyKey !== 'string' || !r.idempotencyKey) {
    return { error: 'idempotencyKey is required' };
  }
  if (r.quantity !== undefined && (typeof r.quantity !== 'number' || r.quantity < 1)) {
    return { error: 'quantity must be a positive integer' };
  }
  return {
    type: r.type,
    quantity: typeof r.quantity === 'number' ? r.quantity : undefined,
    idempotencyKey: r.idempotencyKey,
    memberId: typeof r.memberId === 'string' ? r.memberId : undefined,
  };
}

api.post('/metered-event', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  if (org.role !== 'owner' && org.role !== 'admin') {
    return c.json({ error: 'forbidden' }, 403);
  }
  const parsed = await parseJson<MeteredEventBody>(c, validateMeteredEventBody);
  if (!parsed.ok) return parsed.response;
  const { type, idempotencyKey } = parsed.data;
  // Convenience: if memberId is provided, derive the idempotency key
  // from it (matches the team-invite accept path's key shape).
  const memberId = parsed.data.memberId ?? idempotencyKey;
  const result = type === 'seat_add'
    ? await recordSeatAddEvent(c.env, org.id, memberId)
    : await recordSeatRemoveEvent(c.env, org.id, memberId);
  return c.json(result);
});

// ---------- GET /api/billing/upcoming-invoice ----------
// Returns the projected next invoice (base + per-seat overage)
// for the org's current billing cycle. Used by the /app/billing
// page to show "You'll be billed $X next cycle" without trusting
// Stripe's dashboard.

api.get('/upcoming-invoice', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const invoice = await getUpcomingInvoice(c.env, org.id);
  return c.json(invoice);
});

// =============================================================================
// ROUTE COMPOSITION — MUST run AFTER every `api.*` registration above.
// See the block comment near `route composition` for the bug this fixes.
// =============================================================================
const billing = new Hono<AppContext>();
billing.route('/', api);

export default billing;
export { appBilling };

// =============================================================================
// HTML rendering
// =============================================================================

type RenderBillingArgs = {
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate';
  trialEndsAt: Date | number | null;
  trialConvertedAt: Date | number | null;
  isStripeLive: boolean;
  isActiveSubscription: boolean;
  trial: import('../lib/page').TrialState | undefined;
};

const TIER_INFO: Record<SubscriptionTier, { name: string; price: string; tagline: string; features: string[] }> = {
  solo: {
    name: 'Solo',
    price: '$24/mo',
    tagline: 'One operator, one crew.',
    features: [
      '25 bids / month',
      '20 customers',
      '1 recurring contract',
      'Bid-send email + share-link view tracking',
      'Concierge support · 24h response, M-F',
    ],
  },
  pro: {
    name: 'Pro',
    price: '$59/mo',
    tagline: 'For the operator who wants headroom.',
    features: [
      'Up to 5 users · 1 Team',
      '75 bids / month · 50 customers',
      '50 recurring contracts + autopay',
      'AI drafting on every bid',
      'Better proposal tracking + the morning brief',
      'Concierge support · 24h response, priority',
    ],
  },
  business: {
    name: 'Business',
    price: '$99/mo',
    tagline: 'Multi-user, multi-Team, white-glove.',
    features: [
      'Up to 20 users · 1–5 Teams',
      '200 bids / month · 150 customers',
      '20 price profiles',
      '250 recurring contracts + autopay',
      'Better proposal tracking + the morning brief',
      'White-glove onboarding (1–2h with the team)',
    ],
  },
  corporate: {
    name: 'Corporate',
    price: '$139/mo',
    tagline: 'Up to 20 Teams, dedicated CSM, package deals.',
    features: [
      '100+ users · 20+ Teams',
      '500+ bids / month · 1,000+ customers',
      '50+ price profiles',
      '1,000+ recurring contracts (specialized scaled pricing on request)',
      'AI drafting on every bid',
      'Dedicated CSM · package deals on request',
    ],
  },
};

function renderBillingBody(args: RenderBillingArgs): string {
  const { tier, isStripeLive, isActiveSubscription, trial } = args;
  const tierBadge = (t: SubscriptionTier) =>
    isActiveSubscription && t === tier
      ? '<span class="tier-active-pill">Active</span>'
      : '';

  const card = (t: SubscriptionTier) => {
    const info = TIER_INFO[t];
    const isCurrent = t === tier && (isActiveSubscription || t === 'business');
    return `
    <article class="billing-card ${isCurrent ? 'billing-card-current' : ''}">
      <div class="billing-card-head">
        <h2 class="billing-card-name">${info.name}</h2>
        <div class="billing-card-price">${info.price}</div>
        ${tierBadge(t)}
      </div>
      <p class="billing-card-tagline">${escape(info.tagline)}</p>
      <ul class="billing-card-features">
        ${info.features.map((f) => `<li>${escape(f)}</li>`).join('')}
      </ul>
      <form method="post" action="/app/billing/checkout" class="billing-card-form" data-billing-form data-tier="${t}">
        <button type="submit" class="btn btn-primary billing-card-cta" ${isStripeLive ? '' : 'disabled'}>
          ${isActiveSubscription && t === tier ? 'Already on this plan' : `Choose ${info.name}`}
        </button>
      </form>
    </article>`;
  };

  // Headline varies by state.
  const headline = isActiveSubscription
    ? `You're on ${TIER_INFO[tier as SubscriptionTier]?.name ?? tier}.`
    : trial?.isActive
      ? 'Pick a plan to keep going.'
      : tier === 'business' && !isActiveSubscription
        ? 'Pick a plan to get back to Business.'
        : 'Pick a plan.';

  const subhead = isActiveSubscription
    ? `Your subscription is active. Switch tiers any time — we prorate the difference.`
    : trial?.isActive
      ? `Your ${TIER_DISPLAY_NAME[trial.tier] ?? trial.tier} trial ends ${trial.daysRemaining === 0 ? 'today' : `in ${trial.daysRemaining} day${trial.daysRemaining === 1 ? '' : 's'}`}. Convert now to keep share links, native e-sign, and concierge support.`
      : 'Solo, Pro, or Business — pick the one that fits your crew size.';

  const offlineBanner = isStripeLive ? '' : `
    <div class="billing-offline">
      <strong>Stripe billing is offline.</strong>
      The "Choose" buttons are disabled. To convert manually, email
      <a href="mailto:tidy-test-account@proton.me?subject=Convert%20my%20Tidy%20org%20to%20a%20paid%20tier">tidy-test-account@proton.me</a>
      with your org name and we&apos;ll flip the switch.
    </div>`;

  return `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">Billing</span>
          <h1>${escape(headline)}</h1>
          <p class="page-sub">${escape(subhead)}</p>
        </div>
      </div>
      ${offlineBanner}
      <div class="billing-grid">
        ${card('solo')}
        ${card('pro')}
        ${card('business')}
        ${card('corporate')}
      </div>
      <div class="billing-foot">
        <p class="muted">Cancel anytime. <strong>No refunds</strong> — you keep access until the end of the current paid period, then the org falls to Free. The 14-day trial is the refund window. Questions?
          <a href="/app/concierge">Send a Concierge ticket</a>.</p>
        ${isActiveSubscription ? `<p class="muted">Need to update your card or billing email? Email
          <a href="mailto:tidy-test-account@proton.me?subject=Update%20my%20Tidy%20billing">tidy-test-account@proton.me</a>
          for now — the self-serve billing portal lands in a future release.</p>` : ''}
      </div>
    </div>
    <style>
      .billing-offline { padding:14px 18px; margin:16px 0 24px; background:rgba(255,193,7,0.12); border:1px solid rgba(255,193,7,0.4); border-radius:10px; color:var(--ink); font-size:14px; }
      .billing-offline a { color:var(--amber); font-weight:600; }
      .billing-grid { display:grid; grid-template-columns:repeat(2, 1fr); gap:18px; margin-top:24px; }
      @media (min-width: 1100px) { .billing-grid { grid-template-columns:repeat(4, 1fr); } }
      @media (max-width: 900px) { .billing-grid { grid-template-columns:1fr; } }
      .billing-card { background:var(--paper); border:1px solid rgba(36,21,56,0.10); border-radius:14px; padding:24px 22px; color:var(--ink); box-shadow: 0 0 36px 4px var(--primary-shine), 0 4px 12px rgba(0,0,0,0.30); display:flex; flex-direction:column; }
      .billing-card-current { border-color:var(--amber); box-shadow: 0 0 36px 4px var(--primary-shine), 0 4px 12px rgba(0,0,0,0.30), 0 0 0 2px var(--amber) inset; }
      .billing-card-head { display:flex; align-items:baseline; justify-content:space-between; gap:8px; margin-bottom:6px; }
      .billing-card-name { font-family:'Fraunces',Georgia,serif; font-weight:500; font-size:22px; margin:0; letter-spacing:-0.02em; }
      .billing-card-price { font-family:'JetBrains Mono',ui-monospace,monospace; font-size:18px; /* v0.12.23 (Pass 6 a11y) — was var(--amber) (#E8B847), 1.61:1 on --paper. Use --text-amber (#7A5C0F) which is 5.55:1 — passes AA. */ color: var(--text-amber); font-weight:600; }
      .tier-active-pill { font-family:'JetBrains Mono',ui-monospace,monospace; font-size:10px; letter-spacing:0.16em; text-transform:uppercase; color:var(--on-primary); background:var(--primary); padding:3px 8px; border-radius:6px; }
      .billing-card-tagline { font-size:13px; color:rgba(36,21,56,0.65); margin:0 0 14px; font-style:italic; }
      .billing-card-features { list-style:none; padding:0; margin:0 0 18px; font-size:14px; line-height:1.55; color:var(--ink); }
      .billing-card-features li { padding:4px 0 4px 22px; position:relative; }
      .billing-card-features li::before { content:""; position:absolute; left:6px; top:13px; width:6px; height:6px; border-radius:50%; background:var(--primary); }
      .billing-card-form { margin-top:auto; }
      .billing-card-cta { width:100%; }
      .billing-card-cta:disabled { background:rgba(36,21,56,0.10); color:rgba(36,21,56,0.45); cursor:not-allowed; }
      .billing-foot { margin-top:32px; padding-top:20px; border-top:1px solid rgba(36,21,56,0.08); }
      .billing-foot .muted { font-size:13px; color:rgba(36,21,56,0.55); margin:6px 0; }
      .billing-foot a { color:var(--amber); }
    </style>
    <script>
      (function () {
        document.querySelectorAll('[data-billing-form]').forEach(function (form) {
          form.addEventListener('submit', async function (e) {
            e.preventDefault();
            var btn = form.querySelector('button[type="submit"]');
            if (!btn || btn.disabled) return;
            var tier = form.getAttribute('data-tier');
            var oldText = btn.textContent;
            btn.disabled = true;
            btn.textContent = 'Opening checkout…';
            try {
              var res = await fetch('/api/billing/checkout', {
                method: 'POST',
                credentials: 'include',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ tier: tier }),
              });
              var data = {};
              try { data = await res.json(); } catch (err) {}
              if (res.ok && data.url) {
                window.location.href = data.url;
                return;
              }
              // 503 → "Stripe not configured" — show the offline banner copy.
              var msg = (data && (data.message || data.error)) || ('Checkout failed (' + res.status + ').');
              btn.textContent = msg;
              btn.style.whiteSpace = 'normal';
              btn.style.fontSize = '12px';
              btn.style.textAlign = 'left';
            } catch (err) {
              btn.textContent = 'Network error. Please try again.';
            } finally {
              setTimeout(function () {
                btn.disabled = false;
                btn.textContent = oldText;
                btn.style.whiteSpace = '';
                btn.style.fontSize = '';
                btn.style.textAlign = '';
              }, 4000);
            }
          });
        });
      })();
    </script>`;
}
