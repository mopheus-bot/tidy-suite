# M5 — Stripe Connect (per-org merchant accounts) + Customer Payment Portal

> **Status (2026-08-25):** DRAFT. Triggered by the 2026-08-25 user direction "we at least need stripe-per-org built out" + the go-to-market gap analysis (no current customers, Tidy is merchant of record on all SMB-customer payments, which is a money-transmission risk + blocks branded checkout + blocks ACH + blocks recurring billing at the Stripe level). Author: Morgan Getkin. **The companion scope** (SMS, QBO, reviews, etc.) is in `docs/ROADMAP-2026-Q3.md` as Tier 2; this M5 is the Tier 1 minimum.
>
> **Pairs with:** [`ROADMAP-2026-Q3.md`](./ROADMAP-2026-Q3.md) (the 15-week plan + the 5 gates) · [`PRICING-V4.md`](./PRICING-V4.md) (the SaaS subscription model — M5 does NOT change it) · [`pay/docs/phase-1-tidy-pay.md`](./pay/docs/phase-1-tidy-pay.md) (the SEPARATE Tidy → SMB payout rail, USDC + banking partner, 6+ months — M5 is NOT this) · [`PRODUCT.md`](./PRODUCT.md) §3 (the v1 framing) · [`M4-IOS-AR-MOBILE.md`](./M4-IOS-AR-MOBILE.md) (the iOS app — M5 adds a "Pay" deep-link from the crew-app invoice view, but doesn't change the iOS architecture)
>
> **Brand:** Tidy / TidySuite. Not TidySuite.
>
> **Distribution:** INTERNAL — not for client distribution.

---

## 0. TL;DR

Every cleaning business on Tidy gets a **Stripe Connect Express account** at signup. Customer payments (cards + ACH, one-off + recurring) flow through the SMB's connected account, not Tidy's platform account. Tidy is the platform; SMBs are the merchants. Tidy keeps its SaaS subscription (the existing Solo/Pro/Business/Corporate tiers + the $1.99/seat Corporate overage) and takes **0% application fee** on the SMB's transactions.

This is the standard SaaS payment model — Jobber, Housecall Pro, ZenMaid, CleanGuru all do it this way. **It is not the same as the Tidy Pay Phase 1 work** (which is a separate Worker, USDC + banking partner, 6+ months, and is about paying the SMB out faster, not about getting paid in the first place).

**What this ships:**
1. **Stripe Connect Express onboarding** for every new SMB (the existing onboarding flow gets a Stripe step)
2. **Customer payment portal** at `pay.tidyhq.app/{orgSlug}` — branded with the SMB's name + logo, lists open + past invoices, lets the customer pay by card or ACH
3. **Recurring billing** — each `recurring_rule` (already in the schema) becomes a Stripe Subscription on the SMB's connected account, with autopay on the customer's saved payment method
4. **Webhook ingestion** — Tidy receives Stripe webhooks (payment succeeded/failed, subscription created/updated/canceled, account verified/restricted, dispute opened/closed) and updates local state
5. **iOS deep-link** — the crew app's invoice view gets a "Pay" link that opens the customer portal in mobile Safari (not a custom in-app view)

**What this does NOT ship:**
- The Tidy Pay Phase 1 work (USDC + banking partner) — separate Worker, separate spec
- Two-way SMS (Tier 2)
- QuickBooks Online sync (Tier 2)
- Custom domain per SMB (e.g. `pay.midtownmedical.com`) — use the `pay.tidyhq.app/{orgSlug}` path for v1
- Tipping on invoices (Tier 2)
- Tax handling (Tier 2)
- Multi-currency (USD only for v1)
- 1099-K generation (handled by Stripe automatically when the SMB hits the threshold)

---

## 1. The problem

Tidy is currently the **merchant of record** for every customer payment. The flow today:

1. SMB on Tidy sends an invoice to their customer
2. Customer pays via Stripe Checkout (hosted page, on **Tidy's** Stripe account)
3. Money lands in Tidy's Stripe balance
4. Tidy manually pays the SMB out (today: ACH to the SMB's bank, manually; future: Tidy Pay Phase 1)

This is a 4-part problem:

**(a) Money-transmission risk.** Tidy is holding customer money in its own Stripe account before paying the SMB out. In most US states this is fine for a SaaS that takes a cut, but it's a gray area that scales poorly and gets harder to defend as MRR grows. Stripe Connect (where the platform just facilitates and the connected account holds the funds) is the well-trodden path that doesn't require a money-transmitter license.

**(b) No branded checkout.** The customer sees "Stripe Checkout" with Tidy's branding. The SMB's name + logo doesn't appear. The SMB's domain doesn't appear. The customer has no idea they're paying a cleaning business — they think they're paying a SaaS. This is a churn driver.

**(c) Stripe Subscriptions + ACH + Smart Retries don't work.** Tidy uses Stripe Checkout (one-time payments) for everything. Recurring billing (the monthly cleaning contract) is handled by a nightly cron (`recurring_rules` materialization) that creates a fresh Stripe Invoice each month — but there's no Stripe Subscription object, no autopay on a saved payment method, no Smart Retries. The customer has to manually pay every month. ACH doesn't work at all (Stripe Checkout doesn't support ACH Direct Debit). This is the #1 reason cleaning SMBs churn off manual-invoicing tools.

**(d) No customer self-service.** There's no "your account with {cleaning co.}" page. The customer has to keep the Stripe Checkout link from the email, click it, pay, and hope. There's no list of past invoices, no saved payment method, no autopay toggle. For a service where the customer pays monthly for 12+ months, this is untenable.

---

## 2. The architecture decision (locked)

### 2.1 Stripe Connect: Express, not Standard

| | Express | Standard | Custom |
|---|---|---|---|
| Onboarding | Stripe-hosted, Tidy embeds via Account Link | Stripe-hosted, SMB sees full Stripe dashboard | Tidy builds the onboarding UI from scratch |
| Dashboard | Stripe-hosted (limited) | Stripe-hosted (full) | Tidy builds it |
| KYC data | Stripe stores it (Tidy never sees SSN, bank logins, etc.) | Same as Express | Tidy stores it (PCI/KYC scope explosion) |
| Chargebacks | SMB handles via Stripe dashboard | SMB handles | Tidy handles |
| Tax forms (1099-K) | Stripe handles | Stripe handles | Tidy handles |
| Time to ship | 1-2 weeks | 1-2 weeks | 4-6 weeks |

**Locked: Express.** Stripe handles the KYC, the dashboard, the disputes, the tax forms. Tidy just embeds the Account Link and gets notified via webhooks. The custom-dashboard option is a 6-week build for zero customer-facing value at this stage.

### 2.2 Platform fee: 0% application_fee_amount

Tidy takes **0% on every transaction** the SMB processes through their connected account. Tidy's revenue is the SaaS subscription (the existing Solo/Pro/Business/Corporate tiers from `PRICING-V4.md`) + the $1.99/seat Corporate overage.

**The customer pays Stripe's processing fee directly.** Stripe charges 2.9% + 30¢ on cards and 0.8% (capped at $5) on ACH. The SMB can either:
- **Pass-through:** add a "processing fee" line to the invoice (or a per-transaction surcharge on the checkout page)
- **Absorb:** take the hit themselves (the default for most SMBs)

This is a per-org config setting on the Billing page (`/app/settings/billing`). Defaults to "absorb."

**Why 0% not 1%:** A 1% app fee is what Square / Toast / payment-processors charge. We're not a payment processor. We're a SaaS. The Stripe processing fee is the SMB's cost of doing business; our fee is the SaaS subscription. Conflating them confuses the pricing page and makes the "75-90% under ZenMaid per-seat" pitch from `PRICING-V4.md` harder to defend.

### 2.3 Tidy Pay Phase 1 is separate

The `pay/docs/phase-1-tidy-pay.md` work (USDC + banking partner for `Tidy → SMB` payouts) is a separate Worker, a separate spec, a 6+ month effort, and requires a banking partner contract + compliance counsel. **M5 does not touch it.** M5 only changes the `Customer → SMB` direction. Tidy Pay Phase 1 changes the `Tidy → SMB` direction.

Today the SMB's Stripe payout (T+2) is the same as if they used Stripe directly. Tidy Pay Phase 1 (later) would give them T+0 or T+4-hour payouts. That's a v1.1 / v1.2 story.

---

## 3. The data model

### 3.1 New columns on `organizations`

```sql
ALTER TABLE organizations ADD COLUMN stripe_account_id TEXT;
ALTER TABLE organizations ADD COLUMN stripe_account_status TEXT
  NOT NULL DEFAULT 'pending'
  CHECK (stripe_account_status IN ('pending', 'active', 'restricted', 'disabled'));
ALTER TABLE organizations ADD COLUMN stripe_charges_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE organizations ADD COLUMN stripe_payouts_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE organizations ADD COLUMN stripe_capabilities TEXT NOT NULL DEFAULT '{}';
ALTER TABLE organizations ADD COLUMN stripe_details_submitted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE organizations ADD COLUMN stripe_country TEXT;
ALTER TABLE organizations ADD COLUMN stripe_default_currency TEXT NOT NULL DEFAULT 'usd';
ALTER TABLE organizations ADD COLUMN stripe_connected_at INTEGER;
ALTER TABLE organizations ADD COLUMN org_slug TEXT UNIQUE;
```

`org_slug` is the URL-safe identifier for the customer payment portal (`pay.tidyhq.app/{orgSlug}`). Generated at org creation from the org name, editable in settings. Unique across all orgs.

### 3.2 New columns on `customers`

```sql
ALTER TABLE customers ADD COLUMN stripe_customer_id TEXT;
ALTER TABLE customers ADD COLUMN stripe_default_payment_method_id TEXT;
ALTER TABLE customers ADD COLUMN stripe_autopay_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN stripe_setup_intent_id TEXT;
```

`stripe_customer_id` is the Stripe Customer object on the SMB's connected account (not the platform account — each SMB has their own customer namespace).

### 3.3 New columns on `invoices`

```sql
ALTER TABLE invoices ADD COLUMN stripe_invoice_id TEXT;
ALTER TABLE invoices ADD COLUMN stripe_payment_intent_id TEXT;
ALTER TABLE invoices ADD COLUMN stripe_charge_id TEXT;
ALTER TABLE invoices ADD COLUMN stripe_payment_status TEXT
  NOT NULL DEFAULT 'unpaid'
  CHECK (stripe_payment_status IN ('unpaid', 'processing', 'paid', 'failed', 'refunded', 'partially_refunded'));
ALTER TABLE invoices ADD COLUMN stripe_payment_method TEXT;
ALTER TABLE invoices ADD COLUMN stripe_paid_at INTEGER;
ALTER TABLE invoices ADD COLUMN stripe_fee_cents INTEGER;
```

`stripe_invoice_id` is for recurring invoices (created by a Stripe Subscription). `stripe_payment_intent_id` is for one-off invoices (created by a PaymentIntent + Checkout Session). Either-or, not both.

### 3.4 New columns on `recurring_rules`

```sql
ALTER TABLE recurring_rules ADD COLUMN stripe_subscription_id TEXT;
ALTER TABLE recurring_rules ADD COLUMN stripe_subscription_status TEXT
  NOT NULL DEFAULT 'incomplete'
  CHECK (stripe_subscription_status IN ('incomplete', 'active', 'past_due', 'canceled', 'unpaid', 'paused'));
ALTER TABLE recurring_rules ADD COLUMN stripe_current_period_end INTEGER;
ALTER TABLE recurring_rules ADD COLUMN stripe_latest_invoice_id TEXT;
```

### 3.5 New tables

**`stripe_webhook_events`** — for idempotency. Stripe can deliver the same event multiple times (at-least-once delivery). The webhook handler reads from this table first; if the event ID is already processed, return 200 and skip.

```sql
CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  id TEXT PRIMARY KEY,             -- the Stripe event ID (e.g. evt_xxx)
  type TEXT NOT NULL,              -- e.g. 'payment_intent.succeeded'
  org_id TEXT,                     -- the affected org (extracted from event data)
  api_version TEXT,
  payload TEXT NOT NULL,           -- the full event JSON, for debugging
  processed_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  processing_status TEXT NOT NULL DEFAULT 'ok'
    CHECK (processing_status IN ('ok', 'failed', 'skipped')),
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_stripe_webhook_events_type
  ON stripe_webhook_events (type, processed_at);
```

**`stripe_payments`** — local mirror of Stripe charges for reconciliation. The `invoices` table has the latest payment status, but `stripe_payments` is the immutable audit trail.

```sql
CREATE TABLE IF NOT EXISTS stripe_payments (
  id TEXT PRIMARY KEY,                       -- payment_id we generate (32-char hex)
  org_id TEXT NOT NULL,
  invoice_id TEXT,                           -- nullable: a payment can be a deposit not tied to an invoice
  customer_id TEXT,
  stripe_charge_id TEXT NOT NULL UNIQUE,
  stripe_payment_intent_id TEXT,
  amount_cents INTEGER NOT NULL,             -- in cents, never floats
  currency TEXT NOT NULL DEFAULT 'usd',
  fee_cents INTEGER NOT NULL DEFAULT 0,      -- Stripe's processing fee
  net_cents INTEGER NOT NULL,                -- amount - fee
  status TEXT NOT NULL
    CHECK (status IN ('succeeded', 'pending', 'failed', 'refunded', 'partially_refunded')),
  payment_method TEXT,                       -- 'card', 'ach', etc.
  card_brand TEXT,                           -- 'visa', 'mastercard', etc.
  card_last4 TEXT,
  failure_code TEXT,
  failure_message TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  refunded_at INTEGER,
  refund_amount_cents INTEGER,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
  FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_stripe_payments_org_created
  ON stripe_payments (org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_stripe_payments_invoice
  ON stripe_payments (invoice_id);
```

---

## 4. The API surface

### 4.1 Connect onboarding (the SMB side)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/billing/connect/onboard` | Start the Express onboarding. Returns `{ url: 'https://connect.stripe.com/setup/...' }`. The SMB is redirected there. |
| `GET` | `/api/billing/connect/return` | Stripe redirects here when the SMB finishes onboarding. Reads the account state, returns success. |
| `GET` | `/api/billing/connect/refresh` | If the Account Link expired, generate a new one. |
| `GET` | `/api/billing/connect/status` | The SMB's current `account` state — `charges_enabled`, `payouts_enabled`, `capabilities`, `details_submitted`. |
| `DELETE` | `/api/billing/connect` | The SMB disconnects Tidy. We call `accounts.del` (or `deauthorize`). The org's status flips to `disabled`; their existing customers can still pay, but no new subscriptions. |

The onboarding flow:
1. SMB signs up for Tidy (existing flow)
2. After the workspace is created, the user is redirected to `/app/settings/billing`
3. There's a "Connect your Stripe account" card with a "Get started" button
4. Click → `POST /api/billing/connect/onboard` → returns the Account Link URL
5. SMB completes onboarding on Stripe (KYC, bank account, etc.)
6. Stripe redirects back to `/app/settings/billing?connect=return`
7. The page calls `GET /api/billing/connect/status` → reads `account.charges_enabled` and `account.payouts_enabled` → updates the org's columns
8. The SMB can now send invoices + create subscriptions

### 4.2 Customer payment methods (autopay setup)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/billing/customers/:id/setup-intent` | Create a SetupIntent on the SMB's connected account for the customer's saved payment method. Returns `{ clientSecret: '...' }`. The SMB's customer (or the SMB on their behalf) uses this in Stripe Elements to add a card or bank account. |
| `GET` | `/api/billing/customers/:id/payment-methods` | List the customer's saved payment methods (card brand+last4, ACH bank name+last4). |
| `DELETE` | `/api/billing/customers/:id/payment-methods/:pmId` | Remove a saved payment method. |
| `POST` | `/api/billing/customers/:id/autopay` | Enable/disable autopay. The next invoice (or the next subscription cycle) charges the default payment method. |

### 4.3 One-off invoice checkout

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/billing/invoices/:id/checkout` | Create a Checkout Session on the SMB's connected account for the invoice. Returns `{ url: 'https://checkout.stripe.com/...' }`. |
| `GET` | `/api/billing/invoices/:id/payment-status` | The current payment status (cached from the last webhook, plus a live Stripe API call as a fallback). |

The one-off flow:
1. SMB sends an invoice to their customer (existing flow, with a new "Send payment link" button)
2. The email includes `https://pay.tidyhq.app/{orgSlug}/{invoiceId}`
3. Customer opens the link → customer portal (see §4.5)
4. Customer clicks "Pay" → either:
   - **Checkout Session** (Stripe-hosted, supports card + ACH, mobile-optimized) — the v1 default
   - **Embedded Payment Element** (Stripe Elements in our page) — the v1.1 upgrade for a fully custom UX

### 4.4 Recurring billing (contracts → subscriptions)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/billing/recurring/:id/subscribe` | Create a Stripe Subscription on the SMB's connected account for the recurring rule. Requires the customer to have a default payment method. Returns the Subscription object. |
| `DELETE` | `/api/billing/recurring/:id/subscribe` | Cancel the Stripe Subscription. The local `recurring_rule` stays (for record-keeping); the subscription.status flips to `canceled`. |
| `PATCH` | `/api/billing/recurring/:id/subscribe` | Pause / resume the subscription. Maps to Stripe's `pause_collection`. |

The recurring flow:
1. SMB creates a recurring rule (existing flow: pick a customer, pick a service, pick a frequency)
2. After saving, the system prompts "Set up autopay?" → if yes, create a SetupIntent
3. Customer adds a card or bank account on the customer portal
4. `POST /api/billing/recurring/:id/subscribe` creates the Subscription on the connected account
5. The nightly materialization cron (already in place) creates the next job — but the cron **no longer creates a fresh Stripe Invoice** if there's an active Subscription; Stripe auto-generates the Invoice + charges the customer's default payment method
6. The webhook `invoice.paid` updates the local invoice's `stripe_payment_status = 'paid'`

**Backwards compat:** the materialization cron keeps the existing one-off-invoice creation path for orgs that DON'T have Connect set up (the 0% of legacy users in the unlikely event there are any). The new path is selected when `organizations.stripe_charges_enabled = 1`.

### 4.5 Customer payment portal (public, no auth)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/pay/:orgSlug` | The customer's "your account" page. Lists open + paid invoices. Email magic-link auth. |
| `GET` | `/pay/:orgSlug/:invoiceId` | A specific invoice. Shows the amount, the line items, the "Pay" button. Email magic-link auth. |
| `POST` | `/pay/:orgSlug/:invoiceId/pay` | Submit a payment. Redirects to the Stripe Checkout Session. |
| `GET` | `/pay/:orgSlug/autopay` | Set up autopay. Stripe Elements form for card or ACH. Email magic-link auth. |
| `GET` | `/pay/:orgSlug/magic` | Email magic-link entry. Customer enters their email, gets a one-time link. |

**Auth model:** the customer enters their email, gets a one-time link (no password). The link is valid for 24 hours, scoped to the `{orgSlug, customerId}` pair. After clicking, the customer has a session cookie scoped to that org's portal only — they can't navigate to `/pay/another-org-slug` without re-authenticating.

**Why magic-link, not password:** cleaning SMBs' customers are not technical. They want to "pay my bill" not "create an account." Magic-link matches the workflow.

### 4.6 Webhooks

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/webhooks/stripe` | Stripe → Tidy. Signature-verified (using the `stripe-signature` header). Idempotent (via the `stripe_webhook_events` table). |

The webhook handler subscribes to:
- `account.updated` — the SMB's connected account state changed (capability enabled, restricted, etc.)
- `account.application_deauthorized` — the SMB disconnected Tidy
- `payment_intent.succeeded` / `payment_intent.payment_failed` — a one-off invoice payment
- `invoice.paid` / `invoice.payment_failed` — a recurring subscription payment
- `invoice.upcoming` — sent 3 days before a subscription renewal (for the SMB's dashboard "upcoming charges" widget)
- `customer.subscription.created` / `.updated` / `.deleted` — subscription lifecycle
- `customer.subscription.trial_will_end` — for trial-period SMBs (if we add trials)
- `charge.refunded` — a refund (we don't initiate, but we mirror)
- `charge.dispute.created` / `charge.dispute.closed` — a chargeback
- `payout.paid` / `payout.failed` — for the SMB's "deposits" dashboard widget

---

## 5. The flows (end-to-end)

### 5.1 SMB signup + Connect onboarding

```
SMB signs up for Tidy (existing flow)
   ↓
Workspace created; SMB redirected to /app/settings/billing
   ↓
"Connect your Stripe account" card → POST /api/billing/connect/onboard
   ↓
Returns { url: 'https://connect.stripe.com/setup/e/acct_...' }
   ↓
SMB completes KYC on Stripe (bank, identity, etc.)
   ↓
Stripe redirects to /app/settings/billing?connect=return
   ↓
GET /api/billing/connect/status → reads charges_enabled, payouts_enabled
   ↓
Webhook account.updated → updates org columns
   ↓
SMB is now ready to accept payments
```

### 5.2 One-off invoice payment (the common case)

```
SMB sends invoice to customer (existing flow, with "Send payment link")
   ↓
Email includes https://pay.tidyhq.app/{orgSlug}/{invoiceId}
   ↓
Customer opens link → email magic-link auth
   ↓
Customer sees the invoice (org logo, amount, line items)
   ↓
Customer clicks "Pay" → POST /api/billing/invoices/:id/checkout
   ↓
Returns { url: 'https://checkout.stripe.com/...' }
   ↓
Customer pays (card or ACH) on Stripe's hosted page
   ↓
Stripe → webhook payment_intent.succeeded
   ↓
Tidy updates invoice.stripe_payment_status = 'paid', stripe_paid_at = now
   ↓
Customer redirected to /pay/{orgSlug}/{invoiceId}?status=success
   ↓
Page shows "Thanks! Your payment of $X was received."
```

### 5.3 Recurring contract + autopay

```
SMB creates a recurring rule for a customer (existing flow)
   ↓
SMB clicks "Set up autopay" → POST /api/billing/customers/:id/setup-intent
   ↓
Returns { clientSecret: '...' }
   ↓
Customer adds card or bank account on Stripe Elements form
   ↓
POST /api/billing/customers/:id/payment-methods → saves the default
   ↓
POST /api/billing/recurring/:id/subscribe → creates Stripe Subscription
   ↓
Webhook customer.subscription.created → updates local status to 'active'
   ↓
Every month, Stripe auto-generates an invoice + charges the saved payment method
   ↓
Webhook invoice.paid → updates the local invoice to 'paid'
   ↓
Webhook invoice.payment_failed → updates to 'failed' + Smart Retries kicks in
   ↓
If all retries fail → subscription.status = 'unpaid' → SMB gets a notification
```

---

## 6. The customer payment portal (UI sketch)

```
+----------------------------------------------------------+
| [Mid-Town Medical Plaza logo]                            |
| Your account                                             |
+----------------------------------------------------------+
|                                                          |
| Hi sarah@midtownmedical.com,                            |
|                                                          |
| Open invoices (2)                                        |
| ┌──────────────────────────────────────────────────────┐ |
| │ INV-0427 · Cleaning · Nov 15         $345.00  [Pay]  │ |
| │ INV-0428 · Cleaning · Nov 22         $345.00  [Pay]  │ |
| └──────────────────────────────────────────────────────┘ |
|                                                          |
| Autopay                                                  |
| ┌──────────────────────────────────────────────────────┐ |
| │ ✓ Enabled · Visa •••• 4242 · Charged on the 1st     │ |
| │ [Manage]                                              │ |
| └──────────────────────────────────────────────────────┘ |
|                                                          |
| Past invoices (12)                                       |
| ┌──────────────────────────────────────────────────────┐ |
| │ INV-0426 · Cleaning · Nov 8          $345.00  Paid   │ |
| │ INV-0425 · Cleaning · Nov 1          $345.00  Paid   │ |
| │ ...                                                  │ |
| └──────────────────────────────────────────────────────┘ |
|                                                          |
| Need help? Email billing@midtownmedical.com             |
+----------------------------------------------------------+
```

The `/pay/:orgSlug/:invoiceId` page is a focused single-invoice view (just the amount + the Pay button). The `/pay/:orgSlug` page is the account overview.

**Branding:** the SMB's name + logo, pulled from `organizations.name` + a new `organizations.logo_url` column (R2, same bucket as job photos). Colors default to Tidy's primary purple; v1.1 adds per-org color customization.

---

## 7. The recurring billing model (deep dive)

### 7.1 The current state

`recurring_rules` (already in the schema) holds the contract definition: customer, service, frequency, amount. The nightly materialization cron (already shipped) creates the next job. The next invoice is created by the same `invoices` table, but with a manual charge via Stripe Checkout (on **Tidy's** platform account).

### 7.2 The new state

When an org has Connect set up, the materialization cron:

1. Creates the next job (existing behavior)
2. **Does NOT create a one-off Stripe Invoice.** Instead, the system relies on the Stripe Subscription (created by `POST /api/billing/recurring/:id/subscribe`) to auto-generate the monthly invoice.
3. When the Stripe Subscription's `invoice.paid` webhook fires, the system creates the local `invoices` row with `stripe_invoice_id` set + `stripe_payment_status = 'paid'`.

This means the local `invoices` table is now a **mirror** of Stripe's invoice state, not the source of truth. The source of truth for recurring is the Stripe Subscription.

### 7.3 Smart Retries (free with Stripe Subscriptions)

Stripe Subscriptions have built-in Smart Retries: if a payment fails, Stripe retries on days 3, 5, 7 with increasing backoff, sending the customer an email each time. The SMB doesn't have to write retry logic. The `invoice.payment_failed` webhook + the subscription.status update is enough to surface the failure in the SMB's dashboard.

### 7.4 Customer cancels

The customer can cancel from the portal (one click → `DELETE /api/billing/recurring/:id/subscribe` with `cancel_at_period_end = true`). The local `recurring_rule` stays; the next materialization sees the canceled subscription and stops generating jobs.

---

## 8. The fee math (locked)

| What | Who pays | How much | Where it lands |
|---|---|---|---|
| **Tidy SaaS subscription** | The SMB | $19-$119/mo (Solo/Pro/Business/Corporate) per `PRICING-V4.md` | Tidy's Stripe platform account |
| **$1.99/seat overage** (Corporate only) | The SMB | $1.99 × seats above the tier floor | Tidy's Stripe platform account (already in place via `recordSeatAddEvent` + `ensureMeteredItem`) |
| **Stripe card processing** | The customer OR the SMB (per-org setting) | 2.9% + 30¢ | Stripe's fees (not Tidy) |
| **Stripe ACH processing** | The customer OR the SMB (per-org setting) | 0.8% (capped at $5) | Stripe's fees (not Tidy) |
| **Tidy app fee** | Nobody | 0% | N/A |

The SMB's per-org "processing fee" setting (absorb vs pass-through) lives on the Billing settings page. The default is absorb (the SMB takes the hit, the customer sees the gross amount).

---

## 9. The migration plan

We have **0 current customers**, so there's no legacy data to migrate. The new schema additions are forward-only.

For an org that signs up after M5 ships:
- Their `organizations` row gets the new columns at default values (`stripe_account_status = 'pending'`, all enabled flags = 0)
- They're guided through Connect onboarding on the Billing settings page
- They can't send a customer invoice until Connect is `active` (we check `stripe_charges_enabled` on the invoice-send path)
- They can't create a recurring subscription until the customer has a default payment method

If we ever do have a legacy org (post-beta, before M5), the migration is:
1. Add the new columns with default values
2. Send them an email: "We upgraded Tidy's payments. Connect your Stripe account to keep accepting payments."
3. The Billing settings page shows a persistent banner until they Connect
4. After 30 days, disable invoice-sending (the check on `stripe_charges_enabled`)

But this is hypothetical. With 0 customers, we just ship M5 and everyone signs up the new way.

---

## 10. The failure modes

| Failure | What happens | What the user sees |
|---|---|---|
| SMB abandons Connect onboarding mid-flow | The org stays `pending`; they can't send invoices. The Billing page shows the resume link. | "Your Stripe account is not yet set up. [Resume onboarding]" |
| Stripe disables the SMB's account (KYC failed, fraud, etc.) | The webhook `account.updated` sets `stripe_account_status = 'disabled'`. New charges are blocked (Stripe's API rejects). | "Your Stripe account is disabled. Contact Stripe support." |
| Customer's card is declined on a recurring charge | Smart Retries kicks in. After all retries fail, `subscription.status = 'unpaid'`. The local invoice shows `failed`. The SMB's dashboard shows the failed payment + the customer's contact info. | "Payment failed for John Doe ($345.00). [Contact customer] [Retry now]" |
| Customer cancels their card with the bank | The next charge fails. Same as above. Stripe emails the customer to update their payment method. | Same as above. |
| Stripe webhook delivery fails (Tidy is down) | Stripe retries the webhook with exponential backoff for up to 3 days. When Tidy is back up, the webhook is processed + the local state catches up. | The customer may have already paid but the local invoice shows "processing" for a few minutes/hours. |
| SMB disputes a chargeback | The customer files a chargeback with their bank. Stripe sends a `charge.dispute.created` webhook + debits the SMB's Stripe balance. The SMB sees the dispute in their Stripe dashboard + we mirror it to the local `stripe_payments` row. | "Chargeback opened: $345.00 from INV-0427. [View in Stripe]" |
| SMB refunds a customer | The SMB refunds via their Stripe dashboard. Stripe sends a `charge.refunded` webhook. We mark the local invoice as `refunded`. | "Refunded $345.00 to INV-0427. [View receipt]" |
| Tidy Pay Phase 1 is needed later | The Tidy → SMB payout direction is unaffected by M5. The SMB's Stripe payout is still T+2. Tidy Pay Phase 1 (separate Worker) changes this to T+0/T+4hr. | No change to the M5 surface. |
| Tidy disconnects an SMB (account suspended, fraud, etc.) | We call `accounts.del` on the connected account. The SMB's existing customers can no longer pay. Their subscriptions are canceled. | The SMB is told why + the appeal process. |

---

## 11. The lock-in tests

The test plan follows the pattern from the existing v0.10.x ships: source-read tests pin the structure, integration tests with Stripe test mode pin the behavior.

### 11.1 Source-read tests (no Stripe API needed)

In `app/src/__tests__/v2-m5-stripe-connect.test.ts` (new file):

- **§1 Schema:** the migration adds all 4 column groups (`organizations`, `customers`, `invoices`, `recurring_rules`) + the 2 new tables (`stripe_webhook_events`, `stripe_payments`)
- **§2 Routes:** the 5 route files exist (`/api/billing/connect/*`, `/api/billing/customers/:id/*`, `/api/billing/invoices/:id/*`, `/api/billing/recurring/:id/*`, `/api/webhooks/stripe`, `/pay/:orgSlug*`) with the right handlers
- **§3 Onboarding flow:** the `POST /api/billing/connect/onboard` handler calls `stripe.accountLinks.create` with the right params; the `GET /api/billing/connect/status` handler reads `account.charges_enabled` + `account.payouts_enabled`
- **§4 Webhook idempotency:** the `POST /api/webhooks/stripe` handler checks `stripe_webhook_events` first + returns 200 if already processed
- **§5 Webhook signature verification:** the handler calls `stripe.webhooks.constructEvent` with the raw body + the signature header (not the parsed body)
- **§6 Recurring billing logic:** the materialization cron skips one-off invoice creation when `organizations.stripe_charges_enabled = 1`
- **§7 Fee model:** the `application_fee_amount` is always 0 (the source has no `application_fee_amount` parameter on the PaymentIntent/Checkout/Subscription calls)
- **§8 Customer portal auth:** the magic-link flow only authenticates against the `{orgSlug, customerId}` pair; navigating to a different orgSlug without re-auth returns 401
- **§9 Public surface is read-only without payment:** the `/pay/:orgSlug` page does NOT expose any org-internal data (no customer list, no internal pricing, no internal notes)

### 11.2 Integration tests (Stripe test mode)

In `app/src/__tests__/v2-m5-stripe-connect-integration.test.ts` (new file, run separately):

- **Connect onboarding:** create an SMB, generate an Account Link, simulate the redirect, verify the org's `stripe_account_status` flips to `active`
- **One-off payment:** create an invoice, create a Checkout Session, simulate a successful payment (via Stripe's `test_helpers`), verify the invoice is marked `paid` + the `stripe_payments` row is created
- **Recurring billing:** create a recurring rule, create a SetupIntent, add a payment method, create a Subscription, simulate 3 monthly cycles, verify 3 invoices are generated + paid
- **Failed payment + retry:** create a Subscription with a card that will fail (`4000000000000002`), simulate the failure, verify Smart Retries fires + the local status updates
- **Webhook idempotency:** deliver the same event twice, verify the second delivery is a no-op (returns 200 but no DB writes)
- **Account deauthorization:** call `accounts.del` on the connected account, verify the org's status flips to `disabled` + new invoice-sends are blocked

### 11.3 Live-verify script

`scripts/verify-m5-live.sh` (new, like the existing `scripts/verify-h7c-full.cjs`):

- Use the `tidy-test-account@proton.me` test org (per the locked test-login recipe)
- Create a test customer on the test org
- Send a test invoice
- Pay it with a Stripe test card
- Verify the local `invoices` row is `paid`
- Verify the customer portal shows the paid invoice
- Create a recurring rule + subscribe
- Advance the Stripe test clock by 1 month
- Verify the next invoice is generated + paid

---

## 12. The rollout

| Week | What ships | Gate |
|---|---|---|
| **W1 (Aug 25 → Aug 31)** | The migration + the schema + the Connect onboarding flow (SMB can connect, but can't yet send invoices) — **SHIPPED 2026-08-25 (commit `bb72390`)** + the v0.11.14 PDF design master landed in the same week (`app/src/lib/pdf-v5.tsx`, the v5 React-PDF components — preserved as the offline design archive per `docs/PDF-PLAN.md`). The v0.11.14 attempt to ship `@react-pdf/renderer` to the CF Workers request path FAILED on the same day (WASM runtime instantiation trap, `Aborted(CompileError: WebAssembly.instantiate(): Wasm code generation disallowed by embedder)`); the proper fix was the HTML renderer in `app/src/lib/pdf-html.ts` that reproduces the v5 design pixel-for-pixel via browser print-to-PDF. The v0.11.15 v3-revert was a hotfix the user rejected. **The M5 W1 shippable scope is the Connect onboarding flow + the v5 design master (archived).** | `pnpm typecheck` + the 9 §s of source-read tests pass ✅ |
| **W2 (Sep 1 → Sep 7)** | The one-off invoice checkout (SMB sends invoice, customer pays via Checkout Session) | Live-verify on tidyhq.app: send an invoice, pay it, see it marked paid |
| **W3 (Sep 8 → Sep 14)** | The recurring billing (contracts → Stripe Subscriptions + autopay) | Live-verify: create a recurring rule, subscribe, advance the test clock, see the next invoice auto-generated + paid |
| **W4 (Sep 15 → Sep 21)** | The customer payment portal (the `/pay/{orgSlug}` page, email magic-link, account overview) | Live-verify: customer receives the magic link, sees their account, can pay an open invoice |
| **W5 (Sep 22 → Sep 28)** | The webhook hardening (idempotency, retries, the SMB-facing "deposits" widget) + the iOS deep-link | `pnpm vitest run` 100% green; live-verify the full E2E in the integration test |
| **W6+ (Sep 29 → Oct 12)** | Polish: ACH, refunds, disputes, the per-org absorb/pass-through setting | 5 design partners onboarded; first 10 real customer payments processed |

This is 3-4 weeks of focused work. Sits inside the W5 (web beta-ready) gate on the Q3 roadmap — actually moves the W5 date forward by ~1 week, because the Connect work is on the critical path.

---

## 13. The open questions (where I need you to call it)

1. **Express vs Standard for Connect?** I'm picking Express. SMBs see a Stripe-hosted limited dashboard (no full Stripe dashboard access). For a $19-$119/mo SaaS, Express is right. **Confirm?**
2. **The processing fee absorb vs pass-through default?** I'm picking "absorb" (SMB eats the Stripe fee; the customer sees the gross amount). This is the default for most SMBs and matches the Jobber/Housecall Pro UX. **Confirm or flip to pass-through?**
3. **Tidy takes 0% on every transaction?** I'm picking 0% (the SaaS subscription is the only Tidy revenue). Some newer SaaS (Square, Toast) take 1% on top of processing. We're a SaaS, not a payment processor, so 0% is right. **Confirm?**
4. **Customer portal email magic-link vs password?** I'm picking magic-link (no password, no account creation). Matches the workflow ("pay my bill"). **Confirm?**
5. **The org slug — auto-generated from name, or SMB-picks?** I'm picking auto-generated + editable. The SMB sees `mid-town-medical-plaza` as the default, can edit to `midtown` if they want. **Confirm?**
6. **Custom domain for the portal in v1, or always `pay.tidyhq.app/{orgSlug}`?** I'm picking `pay.tidyhq.app/{orgSlug}` for v1 (simpler, no DNS). Custom domain (`pay.midtownmedical.com`) in v1.1. **Confirm?**
7. **The iOS app gets a "Pay" deep-link, or a full embedded payment view?** I'm picking deep-link to mobile Safari. The Stripe payment UX in a webview is bad (Apple's WKWebView doesn't support all Stripe Elements features). **Confirm?**
8. **Do we sunset the existing Tidy's Stripe Checkout for one-off payments immediately, or run both in parallel?** I'm picking immediate sunset — with 0 customers, there's no migration cost. **Confirm?**
9. **The fee-absorb line on the invoice — do we add a "Stripe processing fee" line, or just bake it in?** I'm picking bake-it-in (the customer sees the gross amount; the SMB sees the net in their Stripe dashboard). **Confirm?**

If you sign off on all 9, I'll start the W1 migration + Connect onboarding.

---

## 14. The cross-project rules this locks (will land in `app/AGENTS.md`)

1. **NO `application_fee_amount > 0` on the SMB's connected-account transactions.** Tidy is a SaaS, not a payment processor. The SaaS fee is the subscription. The processing fee is Stripe's. The two are separate. If a future product needs a take rate, that's a different architecture (Tidy Pay Phase 1).
2. **NO `stripe.Charge` calls in the app code.** PCI scope = zero. Use `PaymentIntent` (with `confirmation_method: 'manual'` + Elements) or `Checkout Session` (hosted). The PCI guard already catches `stripe.charges.create`; the rule is the same.
3. **NO `webhook.constructEvent` on a parsed JSON body.** Stripe signature verification requires the raw body bytes. The webhook handler must read the raw body before any JSON parsing. The lock-in test pins this.
4. **NO skipping the `stripe_webhook_events` idempotency check.** Stripe can deliver the same event 2-3 times. The handler reads from this table first; if the event ID is already there, return 200 and skip. Without this, double-processing can mark an invoice as "refunded" twice + double-credit the SMB.
5. **NO storing the SMB's bank account or SSN in Tidy.** Stripe Connect Express keeps KYC data at Stripe. Tidy stores only the `stripe_account_id` + the `capabilities` + the `charges_enabled` flag. The SMB's bank routing/account lives at Stripe, not in our D1.
6. **NO letting a customer pay through the platform account once Connect is set up.** If `organizations.stripe_charges_enabled = 1`, the payment MUST go through the connected account. The route layer enforces this; the lock-in test pins it.
