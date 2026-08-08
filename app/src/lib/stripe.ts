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
