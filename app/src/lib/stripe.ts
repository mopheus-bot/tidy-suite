/**
 * Stripe API wrapper (v0.8, week 9).
 *
 * Talks to the Stripe REST API via plain fetch. No Node SDK — keeps the
 * Worker bundle small and avoids the `stripe` npm package's Node-only
 * dependencies.
 *
 * We only need two endpoints for v1:
 *   - POST /v1/checkout/sessions (create a hosted Checkout session)
 *   - webhook signature validation (manual HMAC-SHA256)
 *
 * The webhook signature scheme: Stripe sends `Stripe-Signature: t=...,v1=...`
 * with the raw request body. We recompute the HMAC using the webhook
 * secret and compare. If they match, the event is genuine.
 *
 * Free-tier awareness: Stripe charges 2.9% + 30¢ per card transaction.
 * No monthly fee. ACH is 0.8% capped at $5 (lands in v2).
 *
 * Idempotency: Stripe Checkout supports an `Idempotency-Key` header.
 * We use `invoiceId + ':create'` so a retried request returns the same
 * session URL instead of creating a duplicate.
 */
import type { Env } from './env';

// =============================================================================
// Constants
// =============================================================================

const STRIPE_API_BASE = 'https://api.stripe.com/v1';

// =============================================================================
// Types (only what we use)
// =============================================================================

export type StripeCheckoutSession = {
  id: string;
  url: string;
  payment_intent?: string | null;
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  amount_total?: number | null;
};

export type StripeWebhookEvent = {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
  created: number;
};

// =============================================================================
// Errors
// =============================================================================

export class StripeError extends Error {
  constructor(message: string, public statusCode?: number, public body?: string) {
    super(message);
    this.name = 'StripeError';
  }
}

// =============================================================================
// Helpers
// =============================================================================

/** HMAC-SHA256 via Web Crypto. Returns hex. */
async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time string compare. */
function safeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

// =============================================================================
// Checkout sessions
// =============================================================================

export type CreateCheckoutInput = {
  /** Public-facing success URL (Stripe appends ?session_id={CHECKOUT_SESSION_ID}). */
  successUrl: string;
  /** Public-facing cancel URL. */
  cancelUrl: string;
  /** Invoice number, customer email, etc. — shown on the Stripe page. */
  customerEmail?: string;
  /** Order description, e.g. "INV-0042 · Tower Office Group". */
  description: string;
  /** Amount in cents. Stripe wants integer cents, no decimals. */
  amountCents: number;
  /** Currency code, lowercase, 3 letters. Defaults to "usd". */
  currency?: string;
  /** Stripe metadata: free-form key/value attached to the session. */
  metadata?: Record<string, string>;
  /** Idempotency key. We use invoiceId + ':create' by default. */
  idempotencyKey?: string;
};

export async function createCheckoutSession(
  env: Env,
  input: CreateCheckoutInput
): Promise<StripeCheckoutSession> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }

  // form-encoded body (Stripe's v1 API uses form-urlencoded, not JSON).
  const form = new URLSearchParams();
  form.append('mode', 'payment');
  form.append('success_url', input.successUrl);
  form.append('cancel_url', input.cancelUrl);
  form.append('description', input.description.slice(0, 500));
  form.append('amount', String(input.amountCents));
  form.append('currency', input.currency ?? 'usd');
  if (input.customerEmail) form.append('customer_email', input.customerEmail);
  for (const [k, v] of Object.entries(input.metadata ?? {})) {
    form.append(`metadata[${k}]`, v.slice(0, 500));
  }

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
    throw new StripeError(`Stripe checkout session create failed: ${res.status}`, res.status, body);
  }
  const data = JSON.parse(body) as Record<string, unknown>;
  return {
    id: data.id as string,
    url: data.url as string,
    payment_intent: (data.payment_intent as string | null) ?? null,
    payment_status: data.payment_status as 'paid' | 'unpaid' | 'no_payment_required',
    amount_total: (data.amount_total as number | null) ?? null,
  };
}

// =============================================================================
// Webhook signature verification
// =============================================================================

export type VerifyWebhookResult =
  | { ok: true; event: StripeWebhookEvent }
  | { ok: false; error: string };

/**
 * Verify a Stripe webhook signature.
 *
 * The `Stripe-Signature` header looks like:
 *   t=1614305536,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd
 *
 * The signed payload is `t + '.' + rawBody`. We compare the v1 HMAC
 * (constant-time) against our recomputed HMAC. Multiple v1 entries
 * (during Stripe's key rotation) are accepted.
 */
export async function verifyWebhookSignature(
  env: Env,
  rawBody: string,
  headerValue: string | null | undefined
): Promise<VerifyWebhookResult> {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    return { ok: false, error: 'STRIPE_WEBHOOK_SECRET is not set on the server.' };
  }
  if (!headerValue) {
    return { ok: false, error: 'Missing Stripe-Signature header.' };
  }

  // Parse header.
  const parts = headerValue.split(',').map((p) => p.trim());
  let t: string | null = null;
  const v1s: string[] = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if (key === 't') t = value;
    else if (key === 'v1') v1s.push(value);
  }
  if (!t || v1s.length === 0) {
    return { ok: false, error: 'Stripe-Signature header missing t or v1.' };
  }
  // Stripe's signed payload is `t.rawBody`. The secret is the
  // webhook_signing_secret.
  const signedPayload = `${t}.${rawBody}`;
  const expected = await hmacSha256Hex(env.STRIPE_WEBHOOK_SECRET, signedPayload);
  const matched = v1s.some((candidate) => safeEquals(candidate, expected));
  if (!matched) {
    return { ok: false, error: 'Signature does not match.' };
  }

  let event: StripeWebhookEvent;
  try {
    event = JSON.parse(rawBody) as StripeWebhookEvent;
  } catch (err) {
    return { ok: false, error: `Invalid JSON body: ${(err as Error).message}` };
  }
  if (typeof event.id !== 'string' || typeof event.type !== 'string') {
    return { ok: false, error: 'Event is missing id/type.' };
  }
  return { ok: true, event };
}

// =============================================================================
// Public-read helpers (for the customer payment page)
// =============================================================================

/** Format a Stripe amount_total (cents) as a human-readable string. */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

// =============================================================================
// v2 M5 Stripe Connect MVP (2026-08-25) — per-org merchant accounts.
// See docs/M5-STRIPE-CONNECT.md.
//
// Stripe Connect Express lets each SMB have their own Stripe account
// (acct_xxx) for customer payments. The platform (Tidy) creates the
// connected account, gets the SMB through onboarding via Account Link,
// then routes customer payments to the connected account using
// `payment_intent_data.transfer_data.destination` on the Checkout
// Session.
//
// We use the PLATFORM account's STRIPE_SECRET_KEY for all of these
// calls — Stripe's API takes the connected account ID as a header
// (`Stripe-Account: acct_xxx`) or as a body parameter
// (`transfer_data.destination`). No separate "connected account key" is
// needed.
//
// Cross-project rule (M5 §14): NO `application_fee_amount > 0` anywhere.
// Tidy's revenue is the SaaS subscription, not a per-transaction take.
// =============================================================================

const STRIPE_CONNECT_API_BASE = 'https://api.stripe.com/v1';

export type ConnectAccount = {
  id: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
  default_currency: string;
  country: string;
  email?: string | null;
};

export type AccountLink = {
  url: string;
  expires_at: number;
};

/**
 * Create a Stripe Connect Express account for the SMB.
 *
 * POST /v1/accounts with type=express, country=US, email=org contact,
 * and metadata.tidy_org_id. Returns the new account (with
 * charges_enabled=false — the SMB hasn't completed KYC yet).
 *
 * The platform needs to be enabled for Connect before this works. The
 * first time you call this, Stripe may return an error asking you to
 * activate Connect in the dashboard. Activation is a one-time manual
 * step; the spec's W1 includes a setup task for the operator.
 */
export async function createConnectAccount(
  env: Env,
  input: { orgId: string; email?: string; country?: string }
): Promise<ConnectAccount> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const form = new URLSearchParams();
  form.append('type', 'express');
  form.append('country', input.country ?? 'US');
  form.append('capabilities[transfers][requested]', 'true');
  form.append('capabilities[card_payments][requested]', 'true');
  if (input.email) form.append('email', input.email);
  form.append('metadata[tidy_org_id]', input.orgId);

  const res = await fetch(`${STRIPE_CONNECT_API_BASE}/accounts`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      // Per Stripe Connect docs, the idempotency key prevents creating
      // duplicate accounts if the operator double-clicks the "Connect"
      // button. The key is namespaced by org so two orgs in the same
      // second don't collide.
      'Idempotency-Key': `connect-account:${input.orgId}`,
    },
    body: form.toString(),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new StripeError(`Stripe connect account create failed: ${res.status}`, res.status, body);
  }
  const data = JSON.parse(body) as Record<string, unknown>;
  return {
    id: data.id as string,
    charges_enabled: data.charges_enabled as boolean,
    payouts_enabled: data.payouts_enabled as boolean,
    details_submitted: data.details_submitted as boolean,
    default_currency: (data.default_currency as string) ?? 'usd',
    country: data.country as string,
    email: (data.email as string | null) ?? null,
  };
}

/**
 * Create a Stripe-hosted Account Link for the SMB to complete KYC.
 *
 * POST /v1/account_links with the connected account, refresh_url (where
 * Stripe sends the SMB if the link expires mid-flow), return_url (where
 * Stripe sends the SMB after a successful onboarding).
 *
 * The link is single-use and expires in 5 minutes. The route layer
 * generates a new one each time the operator clicks "Resume onboarding".
 */
export async function createAccountLink(
  env: Env,
  input: {
    accountId: string;
    refreshUrl: string;
    returnUrl: string;
  }
): Promise<AccountLink> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const form = new URLSearchParams();
  form.append('account', input.accountId);
  form.append('refresh_url', input.refreshUrl);
  form.append('return_url', input.returnUrl);
  form.append('type', 'account_onboarding');

  const res = await fetch(`${STRIPE_CONNECT_API_BASE}/account_links`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new StripeError(`Stripe account link create failed: ${res.status}`, res.status, body);
  }
  const data = JSON.parse(body) as Record<string, unknown>;
  return {
    url: data.url as string,
    expires_at: data.expires_at as number,
  };
}

/**
 * Fetch the current state of a connected account.
 *
 * GET /v1/accounts/:id. Used by the /api/billing/connect/status route
 * + the account.updated webhook handler to read charges_enabled,
 * payouts_enabled, details_submitted.
 */
export async function getConnectAccount(env: Env, accountId: string): Promise<ConnectAccount> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const res = await fetch(`${STRIPE_CONNECT_API_BASE}/accounts/${accountId}`, {
    method: 'GET',
    headers: { 'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}` },
  });
  const body = await res.text();
  if (!res.ok) {
    throw new StripeError(`Stripe connect account get failed: ${res.status}`, res.status, body);
  }
  const data = JSON.parse(body) as Record<string, unknown>;
  return {
    id: data.id as string,
    charges_enabled: data.charges_enabled as boolean,
    payouts_enabled: data.payouts_enabled as boolean,
    details_submitted: data.details_submitted as boolean,
    default_currency: (data.default_currency as string) ?? 'usd',
    country: data.country as string,
    email: (data.email as string | null) ?? null,
  };
}

/**
 * Create a Stripe Checkout Session that routes the payment to the SMB's
 * connected account.
 *
 * POST /v1/checkout/sessions with payment_intent_data.transfer_data
 * .destination = the connected account ID. The destination param
 * tells Stripe "this PaymentIntent's charge goes to the connected
 * account; the platform's Stripe account never sees the funds."
 *
 * Cross-project rule: NO `application_fee_amount`. Tidy's revenue is
 * the SaaS subscription, not a take rate. The connected account
 * receives the full charge minus Stripe's processing fee.
 */
export async function createConnectedCheckoutSession(
  env: Env,
  input: {
    /** The connected account ID (acct_xxx). */
    connectedAccountId: string;
    /** Public success URL. */
    successUrl: string;
    /** Public cancel URL. */
    cancelUrl: string;
    /** Description shown on the Stripe-hosted page. */
    description: string;
    /** Amount in cents. */
    amountCents: number;
    /** Currency code, lowercase, 3 letters. Defaults to "usd". */
    currency?: string;
    /** Customer email (Stripe pre-fills the email field on the page). */
    customerEmail?: string;
    /** Metadata: free-form key/value attached to the session + the resulting PaymentIntent. */
    metadata?: Record<string, string>;
    /** Idempotency key. We use invoiceId + ':connect-checkout'. */
    idempotencyKey?: string;
  }
): Promise<StripeCheckoutSession> {
  if (!env.STRIPE_SECRET_KEY) {
    throw new StripeError('STRIPE_SECRET_KEY is not set on the server.');
  }
  const form = new URLSearchParams();
  form.append('mode', 'payment');
  form.append('success_url', input.successUrl);
  form.append('cancel_url', input.cancelUrl);
  form.append('description', input.description.slice(0, 500));
  form.append('amount', String(input.amountCents));
  form.append('currency', input.currency ?? 'usd');
  if (input.customerEmail) form.append('customer_email', input.customerEmail);
  // The key line: route this PaymentIntent to the connected account.
  // NO application_fee_amount — see M5 §14 cross-project rule #1.
  form.append('payment_intent_data[transfer_data][destination]', input.connectedAccountId);
  for (const [k, v] of Object.entries(input.metadata ?? {})) {
    form.append(`metadata[${k}]`, v.slice(0, 500));
  }

  const headers: Record<string, string> = {
    'Authorization': `Bearer ${env.STRIPE_SECRET_KEY}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (input.idempotencyKey) headers['Idempotency-Key'] = input.idempotencyKey;

  const res = await fetch(`${STRIPE_CONNECT_API_BASE}/checkout/sessions`, {
    method: 'POST',
    headers,
    body: form.toString(),
  });
  const body = await res.text();
  if (!res.ok) {
    throw new StripeError(
      `Stripe connected checkout session create failed: ${res.status}`,
      res.status,
      body
    );
  }
  const data = JSON.parse(body) as Record<string, unknown>;
  return {
    id: data.id as string,
    url: data.url as string,
    payment_intent: (data.payment_intent as string | null) ?? null,
    payment_status: data.payment_status as 'paid' | 'unpaid' | 'no_payment_required',
    amount_total: (data.amount_total as number | null) ?? null,
  };
}
