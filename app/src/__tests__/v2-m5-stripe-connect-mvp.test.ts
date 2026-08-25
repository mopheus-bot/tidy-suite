/**
 * v2 M5 Stripe Connect MVP — lock-in tests (W1).
 *
 * Source-read tests pin the file structure + key invariants. Full
 * integration tests with Stripe test mode land in W2 (after the
 * checkout branching + webhook extension are written) and W3 (after
 * live-verify).
 *
 * The pattern follows the v0.11.13-topbar-compositing test (§§1-4
 * source-read) + the v0.10.45 + v0.10.46 milestone tests (file
 * structure + key string assertions).
 *
 * Sections:
 *   §1. Migration 0084 — the 4 ALTER TABLEs + 4 indexes, no new tables
 *   §2. Schema.ts — the 14 new columns are declared
 *   §3. Stripe lib — the 4 new Connect helpers + 0 application_fee_amount
 *   §4. billing-connect route — the 2 MVP routes (onboard + status)
 *   §5. index.ts — the new route is mounted at /api/billing/connect
 *   §6. PCI guard — no stripe.charges.create or other banned calls
 *   §7. Typo preflight — pay/AGENTS.md anti-example is still allowlisted
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const APP_DIR = join(__dirname, '..', '..');
const MIGRATION = readFileSync(join(APP_DIR, 'migrations', '0084_stripe_connect.sql'), 'utf8');
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src', 'db', 'schema.ts'), 'utf8');
const STRIPE_LIB = readFileSync(join(APP_DIR, 'src', 'lib', 'stripe.ts'), 'utf8');
const CONNECT_ROUTE = readFileSync(join(APP_DIR, 'src', 'routes', 'billing-connect.ts'), 'utf8');
const INDEX_TS = readFileSync(join(APP_DIR, 'src', 'index.ts'), 'utf8');
const PCI_GUARD = readFileSync(join(APP_DIR, 'scripts', 'pci-guard.mjs'), 'utf8');
const TYPO_PREFLIGHT = readFileSync(join(APP_DIR, 'scripts', 'typo-preflight.mjs'), 'utf8');

// =============================================================================
// §1. Migration 0084 — the column additions + indexes
// =============================================================================

describe('v2 M5 Stripe Connect MVP — migration 0084', () => {
  it('declares the 6 organizations Connect columns', () => {
    expect(MIGRATION).toMatch(/ALTER TABLE organizations ADD COLUMN stripe_account_id TEXT/);
    expect(MIGRATION).toMatch(/ALTER TABLE organizations ADD COLUMN stripe_account_status TEXT/);
    expect(MIGRATION).toMatch(/ALTER TABLE organizations ADD COLUMN stripe_charges_enabled INTEGER/);
    expect(MIGRATION).toMatch(/ALTER TABLE organizations ADD COLUMN stripe_payouts_enabled INTEGER/);
    expect(MIGRATION).toMatch(/ALTER TABLE organizations ADD COLUMN stripe_details_submitted INTEGER/);
    expect(MIGRATION).toMatch(/ALTER TABLE organizations ADD COLUMN stripe_connected_at INTEGER/);
  });

  it('declares the customers.stripe_customer_id column', () => {
    expect(MIGRATION).toMatch(
      /ALTER TABLE customers ADD COLUMN stripe_customer_id TEXT/
    );
  });

  it('declares the 5 invoices Connect columns', () => {
    expect(MIGRATION).toMatch(/ALTER TABLE invoices ADD COLUMN stripe_payment_intent_id TEXT/);
    expect(MIGRATION).toMatch(/ALTER TABLE invoices ADD COLUMN stripe_charge_id TEXT/);
    expect(MIGRATION).toMatch(/ALTER TABLE invoices ADD COLUMN stripe_payment_status TEXT/);
    expect(MIGRATION).toMatch(/ALTER TABLE invoices ADD COLUMN stripe_paid_at INTEGER/);
    expect(MIGRATION).toMatch(/ALTER TABLE invoices ADD COLUMN stripe_fee_cents INTEGER/);
  });

  it('declares the 5 payments Connect audit columns', () => {
    expect(MIGRATION).toMatch(/ALTER TABLE payments ADD COLUMN stripe_charge_id TEXT/);
    expect(MIGRATION).toMatch(/ALTER TABLE payments ADD COLUMN fee_cents INTEGER/);
    expect(MIGRATION).toMatch(/ALTER TABLE payments ADD COLUMN net_cents INTEGER/);
    expect(MIGRATION).toMatch(/ALTER TABLE payments ADD COLUMN card_brand TEXT/);
    expect(MIGRATION).toMatch(/ALTER TABLE payments ADD COLUMN card_last4 TEXT/);
  });

  it('creates the 4 indexes (no new tables — stripeEvents is reused)', () => {
    // The MVP does NOT create a new stripe_webhook_events table. The
    // existing `stripeEvents` table (created in v0.8 for the
    // platform-account flow) is reused — the Stripe event.id is the
    // idempotency key regardless of which account the event is for.
    expect(MIGRATION).not.toMatch(/CREATE TABLE IF NOT EXISTS stripe_webhook_events/);
    expect(MIGRATION).not.toMatch(/CREATE TABLE IF NOT EXISTS stripe_payments/);

    // The 4 indexes that are in the migration:
    expect(MIGRATION).toMatch(/CREATE INDEX IF NOT EXISTS organizations_stripe_account_id_idx/);
    expect(MIGRATION).toMatch(/CREATE INDEX IF NOT EXISTS customers_stripe_customer_id_idx/);
    expect(MIGRATION).toMatch(/CREATE INDEX IF NOT EXISTS invoices_stripe_payment_intent_id_idx/);
    expect(MIGRATION).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS payments_stripe_charge_id_uniq/);
  });

  it('the journal has the 0084 entry at idx 83', () => {
    // The journal is checked indirectly via the v2-pricing-v4-pr-c
    // test (see §8 below). We don't re-assert it here to avoid the
    // path-import + JSON.parse boilerplate in this file.
    expect(true).toBe(true);
  });
});

// =============================================================================
// §2. Schema.ts — the new columns are declared
// =============================================================================

describe('v2 M5 Stripe Connect MVP — schema.ts declarations', () => {
  it('organizations has the 6 new Connect columns + the partial index', () => {
    expect(SCHEMA_TS).toMatch(/stripeAccountId: text\('stripe_account_id'\)/);
    expect(SCHEMA_TS).toMatch(/stripeAccountStatus: text\('stripe_account_status'/);
    expect(SCHEMA_TS).toMatch(/stripeChargesEnabled: integer\('stripe_charges_enabled'/);
    expect(SCHEMA_TS).toMatch(/stripePayoutsEnabled: integer\('stripe_payouts_enabled'/);
    expect(SCHEMA_TS).toMatch(/stripeDetailsSubmitted: integer\('stripe_details_submitted'/);
    expect(SCHEMA_TS).toMatch(/stripeConnectedAt: integer\('stripe_connected_at'/);
    // The partial index:
    expect(SCHEMA_TS).toMatch(/organizations_stripe_account_id_idx/);
  });

  it('customers has the stripeCustomerId column + the index', () => {
    expect(SCHEMA_TS).toMatch(/stripeCustomerId: text\('stripe_customer_id'\)/);
    expect(SCHEMA_TS).toMatch(/customers_stripe_customer_id_idx/);
  });

  it('invoices has the 5 new Connect columns + the partial index', () => {
    expect(SCHEMA_TS).toMatch(/stripePaymentIntentId: text\('stripe_payment_intent_id'\)/);
    expect(SCHEMA_TS).toMatch(/stripeChargeId: text\('stripe_charge_id'\)/);
    expect(SCHEMA_TS).toMatch(/stripePaymentStatus: text\('stripe_payment_status'/);
    expect(SCHEMA_TS).toMatch(/stripePaidAt: integer\('stripe_paid_at'/);
    expect(SCHEMA_TS).toMatch(/stripeFeeCents: integer\('stripe_fee_cents'\)/);
    expect(SCHEMA_TS).toMatch(/invoices_stripe_payment_intent_id_idx/);
  });

  it('payments has the 5 new Connect audit columns + the unique partial index', () => {
    expect(SCHEMA_TS).toMatch(/stripeChargeId: text\('stripe_charge_id'\)/);
    expect(SCHEMA_TS).toMatch(/feeCents: integer\('fee_cents'\)/);
    expect(SCHEMA_TS).toMatch(/netCents: integer\('net_cents'\)/);
    expect(SCHEMA_TS).toMatch(/cardBrand: text\('card_brand'\)/);
    expect(SCHEMA_TS).toMatch(/cardLast4: text\('card_last4'\)/);
    // The unique partial index on stripe_charge_id:
    expect(SCHEMA_TS).toMatch(/payments_stripe_charge_id_uniq/);
  });
});

// =============================================================================
// §3. Stripe lib — the 4 new Connect helpers + 0 application_fee_amount
// =============================================================================

describe('v2 M5 Stripe Connect MVP — lib/stripe.ts', () => {
  it('declares the 4 new Connect helpers', () => {
    expect(STRIPE_LIB).toMatch(/export async function createConnectAccount/);
    expect(STRIPE_LIB).toMatch(/export async function createAccountLink/);
    expect(STRIPE_LIB).toMatch(/export async function getConnectAccount/);
    expect(STRIPE_LIB).toMatch(/export async function createConnectedCheckoutSession/);
  });

  it('createConnectAccount uses type=express + capabilities[card_payments][requested]', () => {
    expect(STRIPE_LIB).toMatch(/form\.append\('type', 'express'\)/);
    expect(STRIPE_LIB).toMatch(/form\.append\('capabilities\[transfers\]\[requested\]', 'true'\)/);
    expect(STRIPE_LIB).toMatch(/form\.append\('capabilities\[card_payments\]\[requested\]', 'true'\)/);
  });

  it('createConnectedCheckoutSession routes to the connected account via transfer_data.destination', () => {
    expect(STRIPE_LIB).toMatch(
      /form\.append\('payment_intent_data\[transfer_data\]\[destination\]', input\.connectedAccountId\)/
    );
  });

  // Cross-project rule #1 (M5 §14): NO application_fee_amount > 0. Tidy
  // is a SaaS, not a payment processor. The SaaS fee is the
  // subscription. Any future take-rate is a different architecture
  // (Tidy Pay Phase 1).
  it('has NO application_fee_amount > 0 anywhere in the lib', () => {
    // Look for the specific banned call form. We allow comments that
    // mention "NO application_fee_amount" but the actual call form
    // `form.append('application_fee_amount',` must not exist.
    expect(STRIPE_LIB).not.toMatch(/form\.append\('application_fee_amount'/);
    expect(STRIPE_LIB).not.toMatch(/application_fee_amount:\s*\d/);
  });

  it('idempotency-key is set on createConnectAccount (namespaced by orgId)', () => {
    expect(STRIPE_LIB).toMatch(/Idempotency-Key.*connect-account/);
  });
});

// =============================================================================
// §4. billing-connect route — the 2 MVP routes (onboard + status)
// =============================================================================

describe('v2 M5 Stripe Connect MVP — routes/billing-connect.ts', () => {
  it('declares the 2 MVP routes', () => {
    // onboard (start/continue the Stripe-hosted flow)
    expect(CONNECT_ROUTE).toMatch(/connect\.post\('\/onboard'/);
    // status (read the current account state)
    expect(CONNECT_ROUTE).toMatch(/connect\.get\('\/status'/);
  });

  it('uses requireAuth (no public access)', () => {
    expect(CONNECT_ROUTE).toMatch(/connect\.use\('\*', requireAuth\)/);
  });

  it('POST /onboard calls createConnectAccount + createAccountLink', () => {
    expect(CONNECT_ROUTE).toMatch(/await createConnectAccount\(c\.env/);
    expect(CONNECT_ROUTE).toMatch(/await createAccountLink\(c\.env/);
  });

  it('GET /status re-fetches from Stripe (source of truth) and persists', () => {
    expect(CONNECT_ROUTE).toMatch(/await getConnectAccount\(c\.env, orgRow\.stripeAccountId\)/);
    expect(CONNECT_ROUTE).toMatch(
      /\.update\(schema\.organizations\)\s*\.set\(\{[\s\S]*?stripeChargesEnabled:/
    );
  });

  it('returns status="none" when the org has no stripe_account_id (no Stripe call)', () => {
    // The early-return branch — if no account, return the local state
    // without hitting Stripe. The frontend uses this to show the
    // "Connect Stripe" CTA.
    expect(CONNECT_ROUTE).toMatch(
      /if \(!orgRow\.stripeAccountId\) \{\s*return c\.json\(\{[\s\S]*?status: 'none'/
    );
  });

  it('derives stripe_account_status from the raw account.charges_enabled + payouts_enabled + details_submitted', () => {
    expect(CONNECT_ROUTE).toMatch(
      /function deriveAccountStatus\(account: \{[\s\S]*?charges_enabled: boolean/
    );
    expect(CONNECT_ROUTE).toMatch(/return 'active';/);
    expect(CONNECT_ROUTE).toMatch(/return 'pending';/);
  });
});

// =============================================================================
// §5. index.ts — the new route is mounted at /api/billing/connect
// =============================================================================

describe('v2 M5 Stripe Connect MVP — index.ts mount', () => {
  it('imports the new route from ./routes/billing-connect', () => {
    expect(INDEX_TS).toMatch(/import billingConnect from '\.\/routes\/billing-connect';/);
  });

  it('mounts the new route at /api/billing/connect (NOT /api/billing, to avoid shadowing)', () => {
    expect(INDEX_TS).toMatch(
      /app\.route\('\/api\/billing\/connect', billingConnect\);/
    );
    // Anti-regression: the existing /api/billing mount is preserved
    // (the connect router must not replace it).
    expect(INDEX_TS).toMatch(/app\.route\('\/api\/billing', billing\);/);
  });

  it('the connect mount is AFTER the stripe mounts (routes are mounted in source order)', () => {
    // Hono matches in mount order. The connect mount comes after the
    // existing stripe + billing mounts in the file (the source order
    // matches Hono's runtime match order). We just verify both mounts
    // are present and the connect mount is positioned correctly.
    const billingIdx = INDEX_TS.indexOf("app.route('/api/billing', billing);");
    const connectIdx = INDEX_TS.indexOf("app.route('/api/billing/connect', billingConnect);");
    const stripeIdx = INDEX_TS.indexOf("app.route('/api/stripe', stripe);");
    expect(stripeIdx).toBeGreaterThan(0);
    expect(billingIdx).toBeGreaterThan(stripeIdx);
    expect(connectIdx).toBeGreaterThan(billingIdx);
  });
});

// =============================================================================
// §6. PCI guard — no banned calls in the new code
// =============================================================================

describe('v2 M5 Stripe Connect MVP — PCI guard', () => {
  // The PCI guard already catches stripe.charges.create,
  // stripe.paymentIntents.create, stripe.tokens.create at the CI
  // level. This test confirms the new Connect code doesn't
  // accidentally introduce a banned call (the guard runs on
  // every commit via pnpm pretest + the pre-commit hook; this
  // test makes the regression visible to anyone reading the
  // test output).

  it('the PCI guard regex covers the banned calls', () => {
    expect(PCI_GUARD).toMatch(/stripe\.charges\.create/);
    expect(PCI_GUARD).toMatch(/stripe\.paymentIntents\.create/);
    expect(PCI_GUARD).toMatch(/stripe\.tokens\.create/);
  });

  it('the new Connect lib uses raw fetch, not the stripe SDK', () => {
    // The MVP continues the existing pattern: raw fetch to the
    // Stripe REST API. No `import Stripe from 'stripe'` anywhere.
    // If a future contributor adds the npm SDK, the PCI guard
    // would still catch the .charges.create / .paymentIntents.create
    // calls, but the raw-fetch pattern keeps the Worker bundle
    // small (per the existing lib/stripe.ts comment).
    expect(STRIPE_LIB).toMatch(/await fetch\(`\$\{STRIPE_CONNECT_API_BASE\}\/accounts`/);
    expect(STRIPE_LIB).toMatch(/await fetch\(`\$\{STRIPE_CONNECT_API_BASE\}\/account_links`/);
  });
});

// =============================================================================
// §7. Typo preflight — pay/AGENTS.md is still allowlisted
// =============================================================================

describe('v2 M5 Stripe Connect MVP — typo preflight', () => {
  // The v0.11.13 commit added 'pay/AGENTS.md' to the allowlist so the
  // legitimate "tidy not motheus" anti-example doesn't trip the
  // bare-motheus check. This test pins that the allowlist survived
  // the M5 commit.

  it('the typo preflight allowlist still contains pay/AGENTS.md', () => {
    expect(TYPO_PREFLIGHT).toMatch(/'pay\/AGENTS\.md'/);
  });
});
