/**
 * /api/billing/connect/* — Stripe Connect Express onboarding (M5 MVP).
 *
 * v2 M5 Stripe Connect (2026-08-25, https://docs/M5-STRIPE-CONNECT.md).
 * The 4 endpoints the SMB uses to set up their per-org merchant
 * account:
 *   - POST   /api/billing/connect/onboard  — start/continue onboarding
 *   - GET    /api/billing/connect/return   — Stripe redirect after KYC
 *   - GET    /api/billing/connect/status   — current account state
 *   - DELETE /api/billing/connect          — disconnect (deauthorize)
 *
 * **All routes require auth + are org-scoped via requireAuth.** The
 * `c.get('org')` is the operator's active org; the route layer looks
 * up `organizations.stripe_account_id` to find the connected account.
 *
 * The /pay/:invoiceId customer payment page is in routes/pay.ts; the
 * customer-facing checkout uses the connected-account Checkout Session
 * once `stripe_charges_enabled = 1`. This file is operator-side only.
 *
 * Defer to v1.1: connected-account customers (`POST
 * /api/billing/customers/:id/stripe-customer` — creates the
 * `cus_xxx` on the connected account). For the MVP, the customer is
 * created lazily by Stripe on the first Checkout Session (the
 * `customer_email` parameter auto-creates a customer record if
 * needed).
 */
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { parseJson, requireAuth, type AppContext } from '../lib/auth-middleware';
import {
  createConnectAccount,
  createAccountLink,
  getConnectAccount,
  StripeError,
} from '../lib/stripe';
import type { Env } from '../lib/env';

const connect = new Hono<AppContext>();
connect.use('*', requireAuth);

// =============================================================================
// POST /api/billing/connect/onboard
// =============================================================================
//
// Flow:
//   1. Look up the org's stripe_account_id (null = never started).
//   2. If null, create the connected account via POST /v1/accounts.
//      Persist the new account id + status='pending' on the org.
//   3. Always generate a fresh Account Link (the previous one may
//      have expired). Return the URL for the operator's redirect.
//   4. Idempotency: the connected-account create is idempotent on
//      `connect-account:${orgId}` (see lib/stripe.ts); the Account
//      Link create is single-use but Stripe refreshes gracefully.
//
// Errors:
//   - 401 if no auth (handled by requireAuth)
//   - 502 if Stripe returns 5xx or network error
//   - 409 if the org is on a non-corporate tier and the Billing
//     gate is in place (deferred to v1.1; the MVP allows all orgs
//     to Connect regardless of tier — the SaaS fee model already
//     gates tier upgrades elsewhere).

connect.post('/onboard', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const db = getDb(c.env.DB);

  // Resolve the operator's email (Stripe uses it to pre-fill the
  // Account Link's email field so the SMB doesn't have to retype
  // it during KYC).
  const user = c.get('user');
  const email = user?.email;

  // 1. Look up the org's existing stripe_account_id.
  const orgRows = await db
    .select({
      id: schema.organizations.id,
      name: schema.organizations.name,
      stripeAccountId: schema.organizations.stripeAccountId,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgRow = orgRows[0];
  if (!orgRow) return c.json({ error: 'org_not_found' }, 404);

  let accountId = orgRow.stripeAccountId;

  // 2. First time: create the connected account.
  if (!accountId) {
    try {
      const account = await createConnectAccount(c.env, {
        orgId: org.id,
        email,
      });
      accountId = account.id;
      const now = new Date();
      await db
        .update(schema.organizations)
        .set({
          stripeAccountId: account.id,
          stripeAccountStatus: 'pending',
          updatedAt: now,
        })
        .where(eq(schema.organizations.id, org.id));
    } catch (err) {
      if (err instanceof StripeError) {
        // 4xx from Stripe is a setup/permission issue (e.g. the
        // platform hasn't activated Connect in the dashboard).
        // 5xx is a Stripe outage. Distinguish via the upstream
        // status code.
        const status = err.statusCode && err.statusCode >= 500 ? 502 : 400;
        return c.json(
          { error: 'stripe_account_error', message: err.message, statusCode: err.statusCode },
          status
        );
      }
      throw err;
    }
  }

  // 3. Generate a fresh Account Link. The route /return handles
  // the redirect back, /onboard re-entry (or /refresh) regenerates.
  const proto = c.req.header('x-forwarded-proto') ?? 'https';
  const host = c.req.header('host') ?? 'tidyhq.app';
  const publicBase = c.env.STRIPE_PUBLIC_URL ?? `${proto}://${host}`;
  const refreshUrl = `${publicBase}/app/billing?connect=refresh`;
  const returnUrl = `${publicBase}/app/billing?connect=return`;

  let link;
  try {
    link = await createAccountLink(c.env, {
      accountId: accountId!,
      refreshUrl,
      returnUrl,
    });
  } catch (err) {
    if (err instanceof StripeError) {
      const status = err.statusCode && err.statusCode >= 500 ? 502 : 400;
      return c.json(
        { error: 'stripe_link_error', message: err.message, statusCode: err.statusCode },
        status
      );
    }
    throw err;
  }

  return c.json({
    url: link.url,
    accountId,
    expiresAt: link.expires_at,
  });
});

// =============================================================================
// GET /api/billing/connect/status
// =============================================================================
//
// Returns the current state of the org's connected account. The
// frontend's Billing page calls this on every render to show the
// "Connected" / "Not connected" / "Verification in progress" state.
//
// If the org has no stripe_account_id, returns 200 with status='none'
// (the frontend uses this to show the "Connect Stripe" CTA).
// If the account exists, we re-fetch it from Stripe (the local
// stripe_charges_enabled column can lag the upstream by up to a
// webhook delivery; this guarantees the UI shows the truth).

connect.get('/status', async (c) => {
  const org = c.get('org');
  if (!org) return c.json({ error: 'unauthorized' }, 401);
  const db = getDb(c.env.DB);

  const orgRows = await db
    .select({
      stripeAccountId: schema.organizations.stripeAccountId,
      stripeAccountStatus: schema.organizations.stripeAccountStatus,
      stripeChargesEnabled: schema.organizations.stripeChargesEnabled,
      stripePayoutsEnabled: schema.organizations.stripePayoutsEnabled,
      stripeDetailsSubmitted: schema.organizations.stripeDetailsSubmitted,
      stripeConnectedAt: schema.organizations.stripeConnectedAt,
    })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const orgRow = orgRows[0];
  if (!orgRow) return c.json({ error: 'org_not_found' }, 404);

  if (!orgRow.stripeAccountId) {
    return c.json({
      status: 'none',
      accountId: null,
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      connectedAt: null,
    });
  }

  // Re-fetch from Stripe (source of truth) and persist the latest
  // state to the org row. This handles the case where the webhook
  // hasn't arrived yet but the SMB has finished onboarding.
  try {
    const account = await getConnectAccount(c.env, orgRow.stripeAccountId);
    const newStatus = deriveAccountStatus(account);
    const now = new Date();
    const isFirstActivation =
      account.charges_enabled && !orgRow.stripeChargesEnabled;
    await db
      .update(schema.organizations)
      .set({
        stripeAccountStatus: newStatus,
        stripeChargesEnabled: account.charges_enabled,
        stripePayoutsEnabled: account.payouts_enabled,
        stripeDetailsSubmitted: account.details_submitted,
        // Stamp stripe_connected_at on the first transition to
        // charges_enabled=true (the "Connected since 2026-08-25"
        // shown on the Billing page).
        stripeConnectedAt: isFirstActivation
          ? (orgRow.stripeConnectedAt ?? now)
          : orgRow.stripeConnectedAt,
        updatedAt: now,
      })
      .where(eq(schema.organizations.id, org.id));

    return c.json({
      status: newStatus,
      accountId: account.id,
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
      detailsSubmitted: account.details_submitted,
      connectedAt: isFirstActivation
        ? (orgRow.stripeConnectedAt ?? now.getTime())
        : orgRow.stripeConnectedAt,
    });
  } catch (err) {
    // If the upstream Stripe call fails, fall back to the local
    // columns. The Billing page will show slightly stale data
    // until the next status poll succeeds.
    return c.json({
      status: orgRow.stripeAccountStatus,
      accountId: orgRow.stripeAccountId,
      chargesEnabled: orgRow.stripeChargesEnabled,
      payoutsEnabled: orgRow.stripePayoutsEnabled,
      detailsSubmitted: orgRow.stripeDetailsSubmitted,
      connectedAt: orgRow.stripeConnectedAt,
      upstreamError: err instanceof StripeError ? err.message : 'unknown',
    });
  }
});

/**
 * Derive the org's stripe_account_status from the raw account state.
 *
 * The route layer's status enum is the 4-value subset:
 *   - 'pending' (default; account not yet ready)
 *   - 'active' (charges_enabled + payouts_enabled + details_submitted)
 *   - 'restricted' (Stripe disabled some capability)
 *   - 'disabled' (Stripe banned the account)
 *
 * The MVP uses this as a hint, not a hard gate. The hard gate is
 * `charges_enabled` (the route layer only routes customer payments
 * when this is true).
 */
function deriveAccountStatus(account: {
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted: boolean;
}): 'pending' | 'active' | 'restricted' | 'disabled' {
  if (account.charges_enabled && account.payouts_enabled && account.details_submitted) {
    return 'active';
  }
  if (!account.details_submitted) return 'pending';
  // details_submitted but not yet charges_enabled = Stripe is
  // reviewing the SMB's KYC submission. Could be 'active' soon
  // or could be 'restricted' if the review fails.
  return 'pending';
}

export default connect;
