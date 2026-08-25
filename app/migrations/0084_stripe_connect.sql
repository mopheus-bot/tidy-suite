-- Migration 0084: Stripe Connect (per-org merchant accounts) — MVP
--                  (v2 M5, 2026-08-25, https://docs/M5-STRIPE-CONNECT.md)
--
-- Per M5-STRIPE-CONNECT.md §3 (the data model):
--   - The 4 ALTER TABLEs on organizations, customers, invoices add the
--     Connect-specific columns. The org's stripe_account_id is the
--     Stripe Connect account ID (acct_xxx); the customer.stripe_customer_id
--     is the Stripe Customer on the CONNECTED account (not the platform).
--   - The payments table gets 5 new columns for the connected-account
--     audit trail (stripe_charge_id, fee_cents, net_cents, card_brand,
--     card_last4). stripe_payment_id was already present (added v0.8 for
--     the platform-account flow).
--   - We do NOT create a new stripe_webhook_events table — the existing
--     stripe_events table (migration for the platform-account flow) is
--     reused. The Stripe event.id is the idempotency key regardless of
--     which account the event is for.
--
-- MVP scope (per M5 §13): only Connect onboarding + one-off invoice
-- checkout + the webhook handler. The customer_payment_portal, recurring
-- billing, ACH, magic-link auth, custom branding, iOS deep-link, and
-- tips/tax are deferred to v1.1. The recurring_rules columns
-- (stripe_subscription_id + status + current_period_end + latest_invoice_id)
-- are NOT in this migration — they ship with the recurring billing work.
--
-- All ALTER TABLEs use IF NOT EXISTS-style patterns where D1 SQLite
-- supports them; the idempotent migration runner
-- (app/scripts/idempotent-migrate.ts) treats the common idempotency-
-- violation errors (table already exists, duplicate column name) as
-- success.

-- =============================================================================
-- 1. organizations: Stripe Connect account state
-- =============================================================================
--
-- stripe_account_id: the Stripe Connect account (acct_xxx). Created via
--   POST /v1/accounts with type=express, then onboarding via Account Link.
-- stripe_account_status: derived from account.charges_enabled +
--   account.payouts_enabled + account.details_submitted. The MVP only
--   uses the derived `charges_enabled` flag (when false, fall back to
--   the platform-account flow).
-- stripe_charges_enabled: read from account.charges_enabled on every
--   account.updated webhook. The route layer checks this to decide
--   which Stripe account to use.
-- stripe_payouts_enabled: read from account.payouts_enabled. Surfaced
--   on the Billing page so the operator knows if their account can
--   actually receive funds (Stripe disables payouts while the SMB is
--   under review).
-- stripe_details_submitted: read from account.details_submitted. The
--   Account Link flow is "complete" only when this is true.
-- stripe_connected_at: the unix-ms timestamp of the first account
--   update where stripe_charges_enabled flipped to 1. Used on the
--   Billing page to show "Connected since 2026-08-25".

ALTER TABLE organizations ADD COLUMN stripe_account_id TEXT;
ALTER TABLE organizations ADD COLUMN stripe_account_status TEXT
  NOT NULL DEFAULT 'pending'
  CHECK (stripe_account_status IN ('pending', 'active', 'restricted', 'disabled'));
ALTER TABLE organizations ADD COLUMN stripe_charges_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE organizations ADD COLUMN stripe_payouts_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE organizations ADD COLUMN stripe_details_submitted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE organizations ADD COLUMN stripe_connected_at INTEGER;

CREATE INDEX IF NOT EXISTS organizations_stripe_account_id_idx
  ON organizations (stripe_account_id)
  WHERE stripe_account_id IS NOT NULL;

-- =============================================================================
-- 2. customers: Stripe Customer on the CONNECTED account
-- =============================================================================
--
-- stripe_customer_id: the Stripe Customer (cus_xxx) on the SMB's
--   CONNECTED account. Created via POST /v1/customers with
--   {email, name, metadata: {orgId, tidyCustomerId}} and the
--   X-Stripe-Account header set to the connected account ID.
--   The MVP creates this lazily on the first invoice payment; the
--   future v1.1 will create it when the SMB adds the customer to Tidy.
--
-- We use the metadata.tidyCustomerId field to look up the customer when
-- a webhook arrives (the webhook payload gives us the stripe_customer_id
-- but not the internal customer.id directly).

ALTER TABLE customers ADD COLUMN stripe_customer_id TEXT;

CREATE INDEX IF NOT EXISTS customers_stripe_customer_id_idx
  ON customers (stripe_customer_id)
  WHERE stripe_customer_id IS NOT NULL;

-- =============================================================================
-- 3. invoices: Stripe payment tracking (for the connected-account flow)
-- =============================================================================
--
-- stripe_payment_intent_id: the PaymentIntent (pi_xxx) on the SMB's
--   connected account. Created when the customer opens the Checkout
--   Session and clicks "Pay". Set on the invoice at Checkout creation
--   time so we can correlate the webhook back to the invoice.
-- stripe_charge_id: the Charge (ch_xxx) once the PaymentIntent
--   succeeds. Set by the webhook handler.
-- stripe_payment_status: the local mirror of the Stripe state. The MVP
--   uses 4 values: 'unpaid' (default), 'processing' (Checkout created
--   but not yet completed), 'paid' (webhook fired), 'failed' (webhook
--   reported a failure). 'refunded' is in the enum for v1.1.
-- stripe_paid_at: the unix-ms timestamp from the webhook. The
--   invoices.paidAt column already exists (set by the platform-flow
--   webhook); this new column is specifically for the connected-
--   account flow so the MVP can distinguish "paid via Connect" from
--   "paid via the platform flow" during the deprecation window.
-- stripe_fee_cents: the Stripe processing fee in cents. Surfaced on
--   the invoice detail page so the SMB sees the net amount (gross
--   minus the processing fee).

ALTER TABLE invoices ADD COLUMN stripe_payment_intent_id TEXT;
ALTER TABLE invoices ADD COLUMN stripe_charge_id TEXT;
ALTER TABLE invoices ADD COLUMN stripe_payment_status TEXT
  NOT NULL DEFAULT 'unpaid'
  CHECK (stripe_payment_status IN ('unpaid', 'processing', 'paid', 'failed', 'refunded'));
ALTER TABLE invoices ADD COLUMN stripe_paid_at INTEGER;
ALTER TABLE invoices ADD COLUMN stripe_fee_cents INTEGER;

CREATE INDEX IF NOT EXISTS invoices_stripe_payment_intent_id_idx
  ON invoices (stripe_payment_intent_id)
  WHERE stripe_payment_intent_id IS NOT NULL;

-- =============================================================================
-- 4. payments: extend the existing audit table for connected-account data
-- =============================================================================
--
-- The payments table was created in an earlier migration (for the
-- platform-account Stripe Checkout flow at v0.8). The 5 new columns
-- track the connected-account-specific data:
--   - stripe_charge_id (the ch_xxx that this payment row represents)
--   - fee_cents (Stripe's processing fee, set by the webhook)
--   - net_cents (amount - fee, set by the webhook)
--   - card_brand + card_last4 (the last4 of the card, surfaced in
--     the SMB's payment history)
--
-- The stripePaymentId column is reused for the connected-account
-- PaymentIntent (was the platform's PaymentIntent in the old flow).
-- We do NOT add a new column for the platform vs connected
-- distinction; the payments table is the audit trail for ALL
-- Stripe payments, regardless of which account the money flowed
-- through. The invoices.stripe_payment_intent_id is the canonical
-- way to find a specific payment.

ALTER TABLE payments ADD COLUMN stripe_charge_id TEXT;
ALTER TABLE payments ADD COLUMN fee_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN net_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN card_brand TEXT;
ALTER TABLE payments ADD COLUMN card_last4 TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS payments_stripe_charge_id_uniq
  ON payments (stripe_charge_id)
  WHERE stripe_charge_id IS NOT NULL;
