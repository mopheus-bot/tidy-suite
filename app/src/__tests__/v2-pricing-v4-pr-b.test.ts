/**
 * v4.1 PR-B lock-in tests (PRICING-V4.md §11.4, 2026-08-21).
 *
 * The PR-B code path is:
 *   1. customer.subscription.created webhook fires
 *      → routes/stripe-webhook.ts::handleSubscriptionCreated calls
 *        lib/stripe-metered.ts::ensureMeteredItem (creates the
 *        Stripe metered subscription item)
 *   2. routes/team.ts (team-invite accept path) calls
 *      lib/stripe-metered.ts::recordSeatAddEvent after the member
 *      insert (writes the D1 row + reports the usage record to
 *      Stripe)
 *   3. routes/billing.ts exposes 4 new routes:
 *      - POST /api/billing/seat-add         (admin-only convenience)
 *      - POST /api/billing/seat-remove      (admin-only convenience)
 *      - POST /api/billing/metered-event    (raw event recorder)
 *      - GET  /api/billing/upcoming-invoice  (projected next invoice)
 *   4. The /app/billing page renders the upcoming-invoice projection
 *      (base + per-seat overage)
 *
 * These tests are source-read: they assert the schema + the lib
 * exports + the env vars + the route wiring + the team-invite hook.
 * Stripe API mocking for the full happy path is out of scope for
 * this PR (it lives in the e2e live-verify on prod).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// =============================================================================
// Schema + migration
// =============================================================================

const SCHEMA_TS = readFileSync(
  join(import.meta.dirname, '..', 'db', 'schema.ts'),
  'utf-8'
);

const MIGRATION_0080 = readFileSync(
  join(import.meta.dirname, '..', '..', 'migrations', '0080_stripe_metered_events.sql'),
  'utf-8'
);

const JOURNAL = readFileSync(
  join(import.meta.dirname, '..', '..', 'migrations', 'meta', '_journal.json'),
  'utf-8'
);

describe('v4.1 PR-B — schema + migration', () => {
  it('the organizations table gains a stripeSubscriptionItemId column', () => {
    // v4.1 PR-B (PRICING-V4.md §11.4, 2026-08-21) — Stripe metered
    // subscription item ID for the $1.99/seat overage.
    expect(SCHEMA_TS).toMatch(/stripeSubscriptionItemId:\s*text\('stripe_subscription_item_id'\)/);
  });

  it('the stripeMeteredEvents table is declared with all required fields', () => {
    expect(SCHEMA_TS).toMatch(/export const stripeMeteredEvents = sqliteTable\(\s*'stripe_metered_events'/);
    expect(SCHEMA_TS).toMatch(/orgId:\s*text\('org_id'\)/);
    expect(SCHEMA_TS).toMatch(/type:\s*text\('type',\s*\{\s*enum:\s*\['seat_add',\s*'seat_remove'\]\s*\}\)/);
    expect(SCHEMA_TS).toMatch(/quantity:\s*integer\('quantity'\)/);
    expect(SCHEMA_TS).toMatch(/idempotencyKey:\s*text\('idempotency_key'\)/);
    expect(SCHEMA_TS).toMatch(/timestamp:\s*integer\('timestamp'/);
    expect(SCHEMA_TS).toMatch(/appliedAt:\s*integer\('applied_at'/);
    expect(SCHEMA_TS).toMatch(/stripeInvoiceId:\s*text\('stripe_invoice_id'\)/);
  });

  it('the stripeMeteredEvents table has 3 indexes (org, idempotency, applied)', () => {
    expect(SCHEMA_TS).toMatch(/orgIdx:\s*index\('stripe_metered_events_org_idx'\)/);
    expect(SCHEMA_TS).toMatch(/orgIdemIdx:\s*index\('stripe_metered_events_org_idem_idx'\)/);
    expect(SCHEMA_TS).toMatch(/appliedIdx:\s*index\('stripe_metered_events_applied_idx'\)/);
  });

  it('migration 0080 creates the stripe_metered_events table with IF NOT EXISTS guards', () => {
    expect(MIGRATION_0080).toMatch(/CREATE TABLE IF NOT EXISTS stripe_metered_events/);
    expect(MIGRATION_0080).toMatch(/UNIQUE INDEX IF NOT EXISTS stripe_metered_events_org_idem_idx/);
    expect(MIGRATION_0080).toMatch(/idempotency_key\s+TEXT NOT NULL/);
    expect(MIGRATION_0080).toMatch(/quantity\s+INTEGER NOT NULL DEFAULT 1 CHECK \(quantity > 0\)/);
    // The migration declares both event types
    expect(MIGRATION_0080).toMatch(/CHECK \(type IN \('seat_add', 'seat_remove'\)\)/);
    // References org with cascade delete so cleanup is automatic
    expect(MIGRATION_0080).toMatch(/REFERENCES organizations\(id\) ON DELETE CASCADE/);
  });

  it('migration 0080 is registered in the journal', () => {
    // Check by tag name (not index — the index shifts as new migrations
    // are added in subsequent PRs).
    const journalEntries: { tag: string; idx: number }[] = JSON.parse(JOURNAL).entries;
    const ours = journalEntries.find((e) => e.tag === '0080_stripe_metered_events');
    expect(ours).toBeDefined();
    expect(ours!.idx).toBe(79);
  });
});

// =============================================================================
// Env vars + wrangler.toml
// =============================================================================

const ENV_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'env.ts'),
  'utf-8'
);

const WRANGLER_TOML = readFileSync(
  join(import.meta.dirname, '..', '..', 'wrangler.toml'),
  'utf-8'
);

describe('v4.1 PR-B — env vars + wrangler.toml', () => {
  it('STRIPE_PRICE_PER_SEAT env var is documented in env.ts', () => {
    expect(ENV_TS).toMatch(/STRIPE_PRICE_PER_SEAT\?:/);
    // The comment must mention the metered usage_type
    expect(ENV_TS).toMatch(/recurring\.usage_type=metered/);
  });

  it('STRIPE_PER_SEAT_PRICE_CENTS env var is documented with the $1.99 default', () => {
    expect(ENV_TS).toMatch(/STRIPE_PER_SEAT_PRICE_CENTS\?:/);
    expect(ENV_TS).toMatch(/199/);
  });

  it('wrangler.toml sets STRIPE_PER_SEAT_PRICE_CENTS = "199" (the v4 default)', () => {
    expect(WRANGLER_TOML).toMatch(/STRIPE_PER_SEAT_PRICE_CENTS = "199"/);
  });

  it('wrangler.toml has a commented STRIPE_PRICE_PER_SEAT placeholder for the operator to fill in', () => {
    // The operator creates the metered Price in the Stripe dashboard,
    // then pastes the price_1... ID here. The placeholder is commented
    // so the deploy doesn't break until the price ID is set.
    expect(WRANGLER_TOML).toMatch(/# STRIPE_PRICE_PER_SEAT = "price_REPLACE_ME_WITH_REAL_PRICE_ID"/);
  });
});

// =============================================================================
// lib/stripe-metered.ts — the 4 exports
// =============================================================================

const STRIPE_METERED_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'stripe-metered.ts'),
  'utf-8'
);

describe('v4.1 PR-B — lib/stripe-metered.ts exports', () => {
  it('exports ensureMeteredItem (called from the subscription-created webhook)', () => {
    expect(STRIPE_METERED_TS).toMatch(/export async function ensureMeteredItem\s*\(/);
    // The signature takes (env, { orgId, subscriptionId })
    expect(STRIPE_METERED_TS).toMatch(/args:\s*\{\s*orgId:\s*string;\s*subscriptionId:\s*string/);
  });

  it('exports recordSeatAddEvent (called from the team-invite accept path)', () => {
    expect(STRIPE_METERED_TS).toMatch(/export async function recordSeatAddEvent\s*\(/);
    // The signature takes (env, orgId, memberId)
    expect(STRIPE_METERED_TS).toMatch(/export async function recordSeatAddEvent\(\s*env: Env,\s*orgId: string,\s*memberId: string\s*\)/);
  });

  it('exports recordSeatRemoveEvent (mirror of recordSeatAddEvent)', () => {
    expect(STRIPE_METERED_TS).toMatch(/export async function recordSeatRemoveEvent\s*\(/);
    expect(STRIPE_METERED_TS).toMatch(/export async function recordSeatRemoveEvent\(\s*env: Env,\s*orgId: string,\s*memberId: string\s*\)/);
  });

  it('exports tierAllowsOverage (the v4.1 corrected gate predicate)', () => {
    // The metered overage is Corporate-only — the tierAllowsOverage
    // predicate is the single source of truth (mirrored in
    // `lib/pricing-calculator.ts::TIER_CATALOG[*].allowOverage`).
    expect(STRIPE_METERED_TS).toMatch(/export function tierAllowsOverage\s*\(/);
    // The predicate returns true only for 'corporate'.
    expect(STRIPE_METERED_TS).toMatch(/tier === 'corporate'/);
  });

  it('ensureMeteredItem gates on tierAllowsOverage (returns null for Solo/Pro/Business)', () => {
    // The corrected v4.1 model: only Corporate gets a Stripe
    // metered subscription item. Solo/Pro/Business short-circuit
    // to null inside ensureMeteredItem so the webhook handler
    // skips the Stripe call entirely.
    expect(STRIPE_METERED_TS).toMatch(/tierAllowsOverage\(tier\)/);
    expect(STRIPE_METERED_TS).toMatch(/return null/);
  });

  it('exports getCurrentMeteredUsage (per-org SUM query for the cycle)', () => {
    expect(STRIPE_METERED_TS).toMatch(/export async function getCurrentMeteredUsage\s*\(/);
    expect(STRIPE_METERED_TS).toMatch(/export async function getCurrentMeteredUsage\(\s*env: Env,\s*orgId: string\s*\)/);
    // The function returns the typed CurrentMeteredUsage shape
    expect(STRIPE_METERED_TS).toMatch(/CurrentMeteredUsage/);
  });

  it('exports getUpcomingInvoice (projected next invoice with base + overage)', () => {
    expect(STRIPE_METERED_TS).toMatch(/export async function getUpcomingInvoice\s*\(/);
    expect(STRIPE_METERED_TS).toMatch(/export async function getUpcomingInvoice\(\s*env: Env,\s*orgId: string\s*\)/);
    expect(STRIPE_METERED_TS).toMatch(/UpcomingInvoice/);
  });

  it('exports resolvePerSeatCents (env var with $1.99 default)', () => {
    expect(STRIPE_METERED_TS).toMatch(/export function resolvePerSeatCents\s*\(/);
    // The default constant is 199 cents (= $1.99)
    expect(STRIPE_METERED_TS).toMatch(/DEFAULT_PER_SEAT_PRICE_CENTS\s*=\s*199/);
  });

  it('exports the StripeMeteredError class', () => {
    expect(STRIPE_METERED_TS).toMatch(/export class StripeMeteredError extends Error/);
    // The error carries a statusCode for the route layer to map
    expect(STRIPE_METERED_TS).toMatch(/public statusCode\?: number/);
  });
});

describe('v4.1 PR-B — lib/stripe-metered.ts implementation details', () => {
  it('ensureMeteredItem is idempotent (returns existing item on second call)', () => {
    // The implementation reads organizations.stripeSubscriptionItemId
    // first; if it's set, it retrieves from Stripe + returns it
    // without creating a new one.
    expect(STRIPE_METERED_TS).toMatch(/const existingItemId = orgRow\[0\]\?\.itemId \?\? null/);
    expect(STRIPE_METERED_TS).toMatch(/if \(existingItemId\)/);
  });

  it('ensureMeteredItem creates the metered item with quantity 0 (the Stripe-required baseline)', () => {
    expect(STRIPE_METERED_TS).toMatch(/form\.append\('quantity', '0'\)/);
  });

  it('ensureMeteredItem persists the item ID back to organizations.stripeSubscriptionItemId', () => {
    expect(STRIPE_METERED_TS).toMatch(/\.set\(\{\s*stripeSubscriptionItemId:\s*created\.id/);
  });

  it('recordSeatAddEvent is idempotent on (orgId, memberId) via the UNIQUE(orgId, idempotencyKey) index', () => {
    // The implementation catches the D1 UNIQUE conflict + fetches the
    // existing event id + returns it.
    expect(STRIPE_METERED_TS).toMatch(/const idempotencyKey = `seat-add:\$\{orgId\}:\$\{memberId\}`/);
    expect(STRIPE_METERED_TS).toMatch(/existing\.length === 0/);
  });

  it('recordSeatAddEvent reports the usage record to Stripe via /subscription_items/{si}/usage_records', () => {
    expect(STRIPE_METERED_TS).toMatch(/`\/subscription_items\/\$\{encodeURIComponent\(args\.subscriptionItemId\)\}\/usage_records`/);
    expect(STRIPE_METERED_TS).toMatch(/action: 'increment'/);
  });

  it('recordSeatRemoveEvent sends action: "decrement" to Stripe', () => {
    expect(STRIPE_METERED_TS).toMatch(/action: 'decrement'/);
  });

  it('getCurrentMeteredUsage uses SUM(CASE WHEN type = ...) for the seat_add vs seat_remove split', () => {
    expect(STRIPE_METERED_TS).toMatch(/SUM\(CASE WHEN \$\{schema\.stripeMeteredEvents\.type\} = 'seat_add'/);
    expect(STRIPE_METERED_TS).toMatch(/SUM\(CASE WHEN \$\{schema\.stripeMeteredEvents\.type\} = 'seat_remove'/);
  });

  it('getCurrentMeteredUsage filters by the cycle boundary (gte timestamp)', () => {
    expect(STRIPE_METERED_TS).toMatch(/currentCycleBoundsMs\(\)/);
    expect(STRIPE_METERED_TS).toMatch(/gte\(schema\.stripeMeteredEvents\.timestamp,\s*tsStart\)/);
  });

  it('getCurrentMeteredUsage uses calendar-month cycle bounds (1st of month UTC)', () => {
    // The cycle is approximated as calendar month UTC.
    expect(STRIPE_METERED_TS).toMatch(/Date\.UTC\(d\.getUTCFullYear\(\), d\.getUTCMonth\(\), 1, 0, 0, 0, 0\)/);
    expect(STRIPE_METERED_TS).toMatch(/Date\.UTC\(d\.getUTCFullYear\(\), d\.getUTCMonth\(\) \+ 1, 1, 0, 0, 0, 0\)/);
  });

  it('getUpcomingInvoice returns the base + overage in cents (Corporate-only overage)', () => {
    // v4.1 corrected: overage is Corporate-only. The source
    // should gate the overage math on tierAllowsOverage(tier) so
    // Solo/Pro/Business get a flat base + overageCents = 0.
    expect(STRIPE_METERED_TS).toMatch(/resolveBaseCents\(tier\)/);
    expect(STRIPE_METERED_TS).toMatch(/totalCents:\s*baseCents \+ overageCents/);
  });

  it('the overage math is gated on tierAllowsOverage (only Corporate gets metered)', () => {
    // v4.1 corrected: Solo/Pro/Business have overageCents = 0 even
    // when netSeats > 0 (the user cap is hard; operator must
    // upgrade). The source should reflect that gate — the
    // overageCents assignment appears inside a `tierAllowsOverage(tier)
    // ? Math.max(...) : 0` ternary. The 2000-char range covers the
    // docstring + function body in source.
    expect(STRIPE_METERED_TS).toMatch(/tierAllowsOverage\(tier\)[\s\S]{0,2000}overageCents/);
  });

  it('resolveBaseCents returns the v4 price ladder: Solo 1900, Pro 4900, Business 9900, Corporate 14900', () => {
    expect(STRIPE_METERED_TS).toMatch(/case 'solo':\s+return 1900/);
    expect(STRIPE_METERED_TS).toMatch(/case 'pro':\s+return 4900/);
    expect(STRIPE_METERED_TS).toMatch(/case 'business':\s+return 9900/);
    expect(STRIPE_METERED_TS).toMatch(/case 'corporate':\s+return 14900/);
    expect(STRIPE_METERED_TS).toMatch(/case 'free':\s+return 0/);
  });
});

// =============================================================================
// routes/team.ts — the seat-add hook
// =============================================================================

const TEAM_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'team.ts'),
  'utf-8'
);

describe('v4.1 PR-B — routes/team.ts wires the seat-add hook', () => {
  it('imports recordSeatAddEvent from lib/stripe-metered', () => {
    expect(TEAM_TS).toMatch(/import \{ recordSeatAddEvent \} from '\.\.\/lib\/stripe-metered'/);
  });

  it('calls recordSeatAddEvent AFTER the member insert (not before)', () => {
    // The order in the source: insert member → update invite → record seat.
    // We assert that recordSeatAddEvent appears AFTER both insert calls
    // + that it takes the freshly-generated memberId.
    const memberInsertPos = TEAM_TS.indexOf("await db.insert(schema.members).values({");
    const seatRecordPos = TEAM_TS.indexOf('await recordSeatAddEvent(');
    expect(memberInsertPos).toBeGreaterThan(-1);
    expect(seatRecordPos).toBeGreaterThan(memberInsertPos);
  });

  it('passes the freshly-generated memberId to recordSeatAddEvent', () => {
    expect(TEAM_TS).toMatch(/await recordSeatAddEvent\(c\.env,\s*invite\.orgId,\s*memberId\)/);
  });
});

// =============================================================================
// routes/stripe-webhook.ts — the subscription-created hook
// =============================================================================

const STRIPE_WEBHOOK_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'stripe-webhook.ts'),
  'utf-8'
);

describe('v4.1 PR-B — routes/stripe-webhook.ts wires the subscription-created hook', () => {
  it('imports ensureMeteredItem (via dynamic import) in handleSubscriptionCreated', () => {
    expect(STRIPE_WEBHOOK_TS).toMatch(/const \{ ensureMeteredItem \} = await import\('\.\.\/lib\/stripe-metered'\)/);
  });

  it('calls ensureMeteredItem AFTER the org tier update (not before)', () => {
    // The order in the source: update org tier → ensure metered item
    // → update stripe_events row.
    const orgUpdatePos = STRIPE_WEBHOOK_TS.indexOf("tier: meta.tier,");
    const ensurePos = STRIPE_WEBHOOK_TS.indexOf('await ensureMeteredItem(c.env,');
    expect(orgUpdatePos).toBeGreaterThan(-1);
    expect(ensurePos).toBeGreaterThan(orgUpdatePos);
  });

  it('passes the subscription ID + the org ID to ensureMeteredItem', () => {
    expect(STRIPE_WEBHOOK_TS).toMatch(/subscriptionId/);
    expect(STRIPE_WEBHOOK_TS).toMatch(/orgId:\s*meta\.orgId/);
  });

  it('wraps the ensureMeteredItem call in try/catch (non-fatal — tier flip must succeed even if Stripe is down)', () => {
    expect(STRIPE_WEBHOOK_TS).toMatch(/try \{[\s\S]*?await ensureMeteredItem[\s\S]*?\} catch \(err\) \{/);
    expect(STRIPE_WEBHOOK_TS).toMatch(/console\.error\('\[stripe-webhook\] ensureMeteredItem failed \(non-fatal\)'/);
  });
});

// =============================================================================
// routes/billing.ts — the 4 new routes
// =============================================================================

const BILLING_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'billing.ts'),
  'utf-8'
);

describe('v4.1 PR-B — routes/billing.ts adds 4 new routes', () => {
  it('imports the 4 helpers from lib/stripe-metered', () => {
    expect(BILLING_TS).toMatch(/import \{[^}]*getUpcomingInvoice[^}]*\} from '\.\.\/lib\/stripe-metered'/);
    expect(BILLING_TS).toMatch(/import \{[^}]*recordSeatAddEvent[^}]*\} from '\.\.\/lib\/stripe-metered'/);
    expect(BILLING_TS).toMatch(/import \{[^}]*recordSeatRemoveEvent[^}]*\} from '\.\.\/lib\/stripe-metered'/);
    expect(BILLING_TS).toMatch(/import \{[^}]*StripeMeteredError[^}]*\} from '\.\.\/lib\/stripe-metered'/);
  });

  it('POST /api/billing/seat-add is admin-only (owner OR admin)', () => {
    expect(BILLING_TS).toMatch(/api\.post\('\/seat-add'/);
    expect(BILLING_TS).toMatch(/org\.role !== 'owner' && org\.role !== 'admin'/);
  });

  it('POST /api/billing/seat-remove is admin-only', () => {
    expect(BILLING_TS).toMatch(/api\.post\('\/seat-remove'/);
    expect(BILLING_TS).toMatch(/org\.role !== 'owner' && org\.role !== 'admin'/);
  });

  it('POST /api/billing/metered-event is admin-only + accepts type + idempotencyKey', () => {
    expect(BILLING_TS).toMatch(/api\.post\('\/metered-event'/);
    expect(BILLING_TS).toMatch(/type must be "seat_add" or "seat_remove"/);
    expect(BILLING_TS).toMatch(/idempotencyKey is required/);
  });

  it('GET /api/billing/upcoming-invoice returns the projected invoice', () => {
    expect(BILLING_TS).toMatch(/api\.get\('\/upcoming-invoice'/);
    expect(BILLING_TS).toMatch(/await getUpcomingInvoice\(c\.env,\s*org\.id\)/);
  });

  it('all 4 routes use the StripeMeteredError → 502 mapping', () => {
    // The error-handling pattern: instanceof StripeMeteredError →
    // return c.json({ error, message }, statusCode ?? 502).
    expect(BILLING_TS).toMatch(/if \(err instanceof StripeMeteredError\)/);
    expect(BILLING_TS).toMatch(/'stripe_metered_error'/);
  });
});

// =============================================================================
// Cross-cutting: the v4 user caps + the metered overage
// =============================================================================

import { TIER_CAPS } from '../lib/tier-limits';

describe('v4.1 PR-B — the per-seat overage math works against the v4 user caps', () => {
  it('Solo tier = 1 user cap; any extra seat is metered at $1.99', () => {
    expect(TIER_CAPS.solo.usersLifetime).toBe(1);
  });

  it('Pro tier = 5 user cap; seats 6-100 are metered at $1.99 each', () => {
    expect(TIER_CAPS.pro.usersLifetime).toBe(5);
  });

  it('Business tier = 12 user cap; seats 13+ are metered at $1.99 each', () => {
    expect(TIER_CAPS.business.usersLifetime).toBe(12);
  });

  it('Corporate tier = 30 user cap (the new v4 floor); seats 31+ are metered at $1.99 each', () => {
    expect(TIER_CAPS.corporate.usersLifetime).toBe(30);
  });

  it('every paid tier has uncapped bids + customers (volume caps retired per v4)', () => {
    expect(TIER_CAPS.solo.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.solo.customersLifetime).toBeNull();
    expect(TIER_CAPS.pro.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.pro.customersLifetime).toBeNull();
    expect(TIER_CAPS.business.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.business.customersLifetime).toBeNull();
    expect(TIER_CAPS.corporate.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.corporate.customersLifetime).toBeNull();
  });

  it('the default per-seat price in lib/stripe-metered is $1.99 (199 cents)', () => {
    // Read the constant directly so a future change to the env var
    // doesn't accidentally pass this test.
    expect(STRIPE_METERED_TS).toMatch(/DEFAULT_PER_SEAT_PRICE_CENTS\s*=\s*199/);
  });
});
