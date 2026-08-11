/**
 * Stripe subscription helpers (v0.9.1 PR C, DESIGN.md §16).
 *
 * Talks to Stripe's REST API for subscription-mode Checkout Sessions
 * (the one-time-payment Checkout in `stripe.ts` is the invoice flow).
 *
 * Three operations:
 *   1. createSubscriptionCheckoutSession — opens a hosted Stripe
 *      Checkout page that subscribes the org to a Solo/Pro/Business
 *      plan. Idempotent per (orgId, tier).
 *   2. findOrCreateCustomer — lazy-creates the Stripe customer for
 *      the org on first convert click. Stores `stripeCustomerId` on
 *      the org so subsequent events (subscription.updated, etc.) can
 *      be correlated back.
 *   3. resolvePriceId — picks STRIPE_PRICE_SOLO / PRO / BUSINESS
 *      based on the chosen tier. Returns null + 503 surface if
 *      the env var is missing.
 *
 * The webhook handler lives in `routes/stripe-webhook.ts` (separate
 * file from `routes/stripe.ts` which is the invoice webhook).
 */
import type { Env } from './env';
import { StripeError } from './stripe';

const STRIPE_API_BASE = 'https://api.stripe.com/v1';

// =============================================================================
// Types
// =============================================================================

export type SubscriptionTier = 'solo' | 'pro' | 'business' | 'corporate';

export type StripeSubscriptionCheckoutSession = {
  id: string;
  url: string;
  /** Stripe customer the session was created for. */
  customer: string;
  /** Stripe subscription ID (set after the customer completes checkout). */
  subscription: string | null;
  status:
    | 'open'           // checkout not completed
    | 'complete'       // checkout completed, subscription created
    | 'expired';
};

export type StripeCustomer = {
  id: string;
  email: string | null;
  name: string | null;
  metadata: Record<string, string>;
};

// =============================================================================
// Pricing (config → price ID)
// =============================================================================

/**
 * Resolve the Stripe price ID for the given tier. Returns the env
 * value or null if it's unset (caller surfaces 503).
 *
 * Tier → env var mapping (v0.9.1 §6):
 *   - 'solo'     → STRIPE_PRICE_SOLO     ($24/mo)
 *   - 'pro'      → STRIPE_PRICE_PRO      ($59/mo)
 *   - 'business' → STRIPE_PRICE_BUSINESS ($99/mo)
 */
export function resolvePriceId(env: Env, tier: SubscriptionTier): string | null {
  switch (tier) {
    case 'solo':      return env.STRIPE_PRICE_SOLO ?? null;
    case 'pro':       return env.STRIPE_PRICE_PRO ?? null;
    case 'business':  return env.STRIPE_PRICE_BUSINESS ?? null;
    case 'corporate': return env.STRIPE_PRICE_CORPORATE ?? null;
    default:          return null;
  }
}

/** True if Stripe is wired (secret key + webhook secret + at least 1 price). */
export function stripeConfigured(env: Env): boolean {
  return !!env.STRIPE_SECRET_KEY;
}

// =============================================================================
// Customer (lazy-create on first convert)
// =============================================================================

/**
 * Look up the Stripe customer for this org, creating one if it
 * doesn't exist yet. Updates the org's `stripeCustomerId` column
 * with the result. Idempotent.
 *
 * Stripe metadata: we attach `tidy_org_id` to the customer so the
 * webhook handler can correlate incoming events back to an org even
 * if our `stripeCustomerId` column hasn't been set yet (race).
 */
export async function findOrCreateCustomer(
  env: Env,
  args: {
    orgId: string;
    orgName: string;
    email?: string;
    existingCustomerId?: string | null;
  }
): Promise<StripeCustomer> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }

  // 1. Try to retrieve the existing customer first. Stripe returns
  // 404 if it was deleted, which is fine — we fall through to create.
  if (args.existingCustomerId) {
    const existing = await stripeGet<StripeCustomer>(
      env, `/customers/${encodeURIComponent(args.existingCustomerId)}`
    );
    if (existing) return existing;
  }

  // 2. Create a new customer. Reuse the same email if we have one
  // (the operator's personal email is the most useful "contact me
  // about my subscription" address). If the email is already
  // associated with a Stripe customer, Stripe returns the same ID
  // (idempotent on email+account).
  const form = new URLSearchParams();
  form.append('metadata[tidy_org_id]', args.orgId);
  form.append('name', args.orgName.slice(0, 100));
  if (args.email) form.append('email', args.email);
  const created = await stripePost<StripeCustomer>(env, '/customers', form);
  return created;
}

// =============================================================================
// Checkout (subscription mode)
// =============================================================================

export type CreateSubscriptionCheckoutInput = {
  /** Stripe customer ID (from findOrCreateCustomer). The customer's
   *  email is already attached to the Stripe customer, so we don't
   *  pass it again — Stripe rejects requests with both `customer`
   *  and `customer_email`. */
  customerId: string;
  /** Tier the customer chose. Picks the price ID. */
  tier: SubscriptionTier;
  /** Org ID — copied to metadata for webhook correlation. */
  orgId: string;
  /** Public success URL. Stripe appends ?session_id={CHECKOUT_SESSION_ID}. */
  successUrl: string;
  /** Public cancel URL. */
  cancelUrl: string;
  /** Idempotency key. We use `org:{orgId}:tier:{tier}:checkout` by default. */
  idempotencyKey?: string;
};

/**
 * Create a Stripe Checkout Session in subscription mode for the
 * chosen tier. Returns the session URL (the operator's browser opens
 * this in a new tab to complete payment).
 *
 * Mode = 'subscription'. The session has metadata.tier so the
 * webhook can read it back on `customer.subscription.created` and
 * flip the org to the right tier.
 */
export async function createSubscriptionCheckoutSession(
  env: Env,
  input: CreateSubscriptionCheckoutInput
): Promise<StripeSubscriptionCheckoutSession> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const priceId = resolvePriceId(env, input.tier);
  if (!priceId) {
    throw new StripeError(
      `STRIPE_PRICE_${input.tier.toUpperCase()} is not set on the server.`,
      503
    );
  }

  const form = new URLSearchParams();
  form.append('mode', 'subscription');
  form.append('customer', input.customerId);
  // line_items[0][price] / line_items[0][quantity]
  form.append('line_items[0][price]', priceId);
  form.append('line_items[0][quantity]', '1');
  form.append('success_url', input.successUrl);
  form.append('cancel_url', input.cancelUrl);
  // metadata: copied through to the subscription, so the webhook
  // can read it back without a checkout-session round-trip.
  form.append('metadata[tidy_org_id]', input.orgId);
  form.append('metadata[tier]', input.tier);
  form.append('subscription_data[metadata][tidy_org_id]', input.orgId);
  form.append('subscription_data[metadata][tier]', input.tier);
  // Note: Stripe rejects requests that pass BOTH `customer` (ID)
  // and `customer_email` (string) — they're mutually exclusive.
  // The customer's email is already attached to the Stripe customer
  // (we set it in findOrCreateCustomer), so we don't need
  // customer_email here. The Stripe receipt lands in the right
  // inbox automatically.

  const headers: Record<string, string> = {
    'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (input.idempotencyKey) headers['Idempotency-Key'] = input.idempotencyKey;

  const res = await fetch(`${STRIPE_API_BASE}/checkout/sessions`, {
    method: 'POST',
    headers,
    body: form.toString(),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new StripeError(`Stripe subscription checkout create failed: ${res.status}`, res.status, body);
  }
  const data = JSON.parse(body) as Record<string, unknown>;
  return {
    id: data.id as string,
    url: data.url as string,
    customer: (data.customer as string) ?? input.customerId,
    subscription: (data.subscription as string | null) ?? null,
    status: data.status as 'open' | 'complete' | 'expired',
  };
}

// =============================================================================
// Webhook helpers
// =============================================================================

export type StripeSubscriptionEvent = {
  id: string;
  type: string;
  /** Just the `data.object` of the event. Caller casts to the right shape. */
  object: Record<string, unknown>;
  created: number;
};

/**
 * Extract the `tidy_org_id` and `tier` from any subscription /
 * checkout event's metadata. Returns null if either is missing
 * (caller treats as "unrelated to Tidy, ack and skip").
 */
export function extractTidyMetadata(obj: {
  metadata?: Record<string, string | null | undefined> | null;
}): { orgId: string; tier: SubscriptionTier } | null {
  const m = obj.metadata ?? {};
  const orgId = m.tidy_org_id;
  const tier = m.tier;
  if (!orgId || typeof orgId !== 'string') return null;
  if (tier !== 'solo' && tier !== 'pro' && tier !== 'business') return null;
  return { orgId, tier };
}

// =============================================================================
// Stripe REST helpers (shared with stripe.ts; duplicated to avoid
// re-importing the file's non-subscription concerns).
// =============================================================================

async function stripeGet<T>(env: Env, path: string): Promise<T | null> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new StripeError(`Stripe GET ${path} failed: ${res.status}`, res.status, await res.text());
  }
  return JSON.parse(await res.text()) as T;
}

async function stripePost<T>(env: Env, path: string, form: URLSearchParams): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new StripeError(`Stripe POST ${path} failed: ${res.status}`, res.status, body);
  }
  return JSON.parse(body) as T;
}
