/**
 * v4.1 PR-C lock-in tests (PRICING-V4.md §10 + §11, 2026-08-21).
 *
 * The PR-C code path is:
 *   1. The /pricing page renders the calculator slider + 4 tier
 *      cards + the migration carousel (built from
 *      `lib/pricing-calculator.ts` + `lib/pricing-carousel.ts`).
 *   2. The operator submits the carousel form → POST
 *      `/api/migration-request` → writes a row to
 *      `migration_requests` + emails the TidySuite team.
 *   3. On an /app/* page, when an operator tries to add a teammate
 *      past their tier cap, the upgrade-prompt modal opens
 *      (built from `lib/upgrade-prompt-modal.ts`).
 *   4. The modal "Confirm" button POSTs to
 *      `/api/billing/upgrade-checkout` → creates the Stripe
 *      Checkout Session + redirects. The webhook handles the tier
 *      flip.
 *
 * These tests are source-read: they assert the schema + the lib
 * exports + the env vars + the route wiring + the
 * `renderShell` mount options. The actual UI render is in the
 * static pricing.html rebuild (out of scope for this PR).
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

const MIGRATION_0081 = readFileSync(
  join(import.meta.dirname, '..', '..', 'migrations', '0081_migration_requests.sql'),
  'utf-8'
);

const JOURNAL = readFileSync(
  join(import.meta.dirname, '..', '..', 'migrations', 'meta', '_journal.json'),
  'utf-8'
);

describe('v4.1 PR-C — schema + migration', () => {
  it('the migration_requests table is declared with all required fields', () => {
    expect(SCHEMA_TS).toMatch(/export const migrationRequests = sqliteTable\(\s*'migration_requests'/);
    expect(SCHEMA_TS).toMatch(/currentTool:\s*text\('current_tool'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(/email:\s*text\('email'\)\.notNull\(\)/);
    expect(SCHEMA_TS).toMatch(/status:\s*text\('status',\s*\{\s*enum:\s*\['pending',\s*'in_progress',\s*'completed'\]\s*\}\)/);
    expect(SCHEMA_TS).toMatch(/notes:\s*text\('notes'\)/);
  });

  it('the migration_requests table has 3 indexes (status, tool, email)', () => {
    expect(SCHEMA_TS).toMatch(/statusIdx:\s*index\('migration_requests_status_idx'\)/);
    expect(SCHEMA_TS).toMatch(/toolIdx:\s*index\('migration_requests_tool_idx'\)/);
    expect(SCHEMA_TS).toMatch(/emailIdx:\s*index\('migration_requests_email_idx'\)/);
  });

  it('migration 0081 creates the migration_requests table with IF NOT EXISTS guards', () => {
    expect(MIGRATION_0081).toMatch(/CREATE TABLE IF NOT EXISTS migration_requests/);
    expect(MIGRATION_0081).toMatch(/current_tool\s+TEXT NOT NULL/);
    expect(MIGRATION_0081).toMatch(/CHECK \(current_tool IN/);
    expect(MIGRATION_0081).toMatch(/email\s+TEXT NOT NULL/);
    expect(MIGRATION_0081).toMatch(/status\s+TEXT NOT NULL DEFAULT 'pending'/);
  });

  it('migration 0081 has all 3 indexes', () => {
    expect(MIGRATION_0081).toMatch(/CREATE INDEX IF NOT EXISTS migration_requests_status_idx/);
    expect(MIGRATION_0081).toMatch(/CREATE INDEX IF NOT EXISTS migration_requests_tool_idx/);
    expect(MIGRATION_0081).toMatch(/CREATE INDEX IF NOT EXISTS migration_requests_email_idx/);
  });

  it('the journal last entry is migration 0084 (the M5 Stripe Connect MVP: orgs + customers + invoices + payments columns for connected-account flows)', () => {
    const journalEntries = JSON.parse(JOURNAL).entries;
    const last = journalEntries[journalEntries.length - 1];
    expect(last.idx).toBe(83);
    expect(last.tag).toBe('0084_stripe_connect');
  });
});

// =============================================================================
// lib/pricing-calculator.ts — the pure-function calculator
// =============================================================================

const PRICING_CALCULATOR_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'pricing-calculator.ts'),
  'utf-8'
);

describe('v4.1 PR-C — lib/pricing-calculator.ts exports', () => {
  it('exports the tier catalog (5 tiers)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/export const TIER_CATALOG: readonly TierCatalogEntry\[\]/);
  });

  it('exports calculatePrice (pure-function pricing math)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/export function calculatePrice\(/);
    expect(PRICING_CALCULATOR_TS).toMatch(/export function calculatePrice\(input: CalculatePriceInput\)/);
  });

  it('exports formatCents helper', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/export function formatCents/);
  });

  it('exports PRICE_CONSTANTS with perSeatCents = 199 ($1.99)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/export const PRICE_CONSTANTS/);
    expect(PRICING_CALCULATOR_TS).toMatch(/perSeatCents:\s*199/);
  });

  it('exports the local Tier type (re-defined to keep module standalone)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/export type Tier = 'free' \| 'solo' \| 'pro' \| 'business' \| 'corporate'/);
  });
});

describe('v4.1 PR-C — TIER_CATALOG matches the v4 numbers', () => {
  it('Free tier: $0 base, 1 user included', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'free',\s*name: 'Free',\s*baseCents: 0,\s*includedUsers: 1/);
  });

  it('Solo tier: $19 (1900c) base, 1 user included (v4 strict cap)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'solo'[\s\S]*?baseCents: 1900[\s\S]*?includedUsers: 1/);
  });

  it('Pro tier: $49 (4900c) base, 5 users included', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'pro'[\s\S]*?baseCents: 4900[\s\S]*?includedUsers: 5/);
  });

  it('Business tier: $99 (9900c) base, 12 users included', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'business'[\s\S]*?baseCents: 9900[\s\S]*?includedUsers: 12/);
  });

  it('Corporate tier: $149 (14900c) base, 30 users included, allowOverage=true', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'corporate'[\s\S]*?baseCents: 14900[\s\S]*?includedUsers: 30[\s\S]*?allowOverage: true/);
  });

  it('Solo tier: allowOverage=false (hard cap with upgrade-prompt)', () => {
    // v4.1 corrected: Solo doesn't accept the metered overage.
    // Adding a 2nd user surfaces the upgrade-prompt to Pro.
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'solo'[\s\S]*?allowOverage: false/);
  });

  it('Pro tier: allowOverage=false (hard cap → upgrade to Business)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'pro'[\s\S]*?allowOverage: false[\s\S]*?nextTierOnCap: 'business'/);
  });

  it('Business tier: allowOverage=false (hard cap → upgrade to Corporate)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'business'[\s\S]*?allowOverage: false[\s\S]*?nextTierOnCap: 'corporate'/);
  });

  it('Corporate tier: allowOverage=true (the ONLY tier with the metered overage)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/tier: 'corporate'[\s\S]*?allowOverage: true/);
  });
});

describe('v4.1 PR-C — calculatePrice implementation details', () => {
  it('computes overageSeats = max(0, teamSize - includedUsers)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/overageSeats = Math\.max\(0,\s*teamSize - entry\.includedUsers\)/);
  });

  it('sets overageCents = 0 on Solo/Pro/Business (over the cap means upgrade, not metered)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/overageCents = 0/);
  });

  it('only applies overageCents = overageSeats × perSeatCents on Corporate', () => {
    // The Corporate-only branch of the v4.1 corrected model. The
    // source should gate the math on entry.allowOverage before
    // multiplying.
    expect(PRICING_CALCULATOR_TS).toMatch(/entry\.allowOverage[\s\S]{0,200}overageCents = overageSeats \* PRICE_CONSTANTS\.perSeatCents/);
  });

  it('computes totalCents = baseCents + overageCents', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/const totalCents = baseCents \+ overageCents/);
  });

  it('returns needsUpgradeTo = "<next tier>" on Solo/Pro/Business past the cap', () => {
    // The corrected v4.1 model: Solo past 1 → 'pro', Pro past 5 →
    // 'business', Business past 12 → 'corporate'. Corporate stays
    // null (the metered overage handles it).
    expect(PRICING_CALCULATOR_TS).toMatch(/needsUpgradeTo = nextEntry\?\.name/);
  });

  it('formats totalDisplay via formatCents helper', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/totalDisplay: formatCents\(totalCents\)/);
  });

  it('clamps teamSize to ≥0 (defensive against negative input)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/const teamSize = Math\.max\(0, input\.teamSize\)/);
  });

  it('throws on unknown tier (caller bug guard)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/if \(!entry\)\s*\{[\s\S]*?throw new Error\(`calculatePrice: unknown tier/);
  });
});

// =============================================================================
// lib/upgrade-prompt-modal.ts — the modal
// =============================================================================

const UPGRADE_PROMPT_MODAL_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'upgrade-prompt-modal.ts'),
  'utf-8'
);

describe('v4.1 PR-C — lib/upgrade-prompt-modal.ts exports', () => {
  it('exports renderUpgradePromptModal (the HTML)', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/export function renderUpgradePromptModal\(/);
  });

  it('exports upgradePromptModalScript (the JS IIFE)', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/export function upgradePromptModalScript\(\)/);
  });

  it('exports renderUpgradePromptStyles (the CSS)', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/export function renderUpgradePromptStyles\(\)/);
  });

  it('exports UpgradeTransition type for the 5 transitions', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/export type UpgradeTransition/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/'solo_to_pro'/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/'pro_to_business'/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/'business_to_corporate'/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/'corporate_overage'/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/'free_to_solo'/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/'free_to_pro'/);
  });

  it('the modal HTML uses role="dialog" + aria-modal="true" for accessibility', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/role="dialog" aria-modal="true"/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/aria-labelledby="upgrade-prompt-title"/);
  });

  it('the JS IIFE wires [data-upgrade-trigger] buttons + the Confirm/Cancel/backdrop/Esc handlers', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/document\.querySelectorAll\('\[data-upgrade-trigger\]'\)/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/upgrade-prompt-confirm/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/upgrade-prompt-cancel/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/upgrade-prompt-backdrop/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/e\.key === 'Escape'/);
  });

  it('the Confirm handler POSTs to /api/billing/upgrade-checkout with { targetTier }', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/'\/api\/billing\/upgrade-checkout'/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/body: JSON\.stringify\(\{ targetTier: targetTier \}\)/);
  });

  it('the corporate overage transition has its own feature list + headline copy', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/corporate_overage[\s\S]*?Per-seat metered billing at \$1\.99\/seat/);
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/This will add <strong>.{0,40}toFixed/);
  });

  it('PER_SEAT_CENTS = 199 (matches lib/stripe-metered.ts DEFAULT_PER_SEAT_PRICE_CENTS)', () => {
    expect(UPGRADE_PROMPT_MODAL_TS).toMatch(/const PER_SEAT_CENTS = 199/);
  });
});

// =============================================================================
// lib/pricing-carousel.ts — the migration carousel
// =============================================================================

const PRICING_CAROUSEL_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'pricing-carousel.ts'),
  'utf-8'
);

describe('v4.1 PR-C — lib/pricing-carousel.ts exports', () => {
  it('exports renderPricingCarousel (the HTML section)', () => {
    expect(PRICING_CAROUSEL_TS).toMatch(/export function renderPricingCarousel\(\)/);
  });

  it('exports renderPricingCarouselScript (the JS IIFE)', () => {
    expect(PRICING_CAROUSEL_TS).toMatch(/export function renderPricingCarouselScript\(\)/);
  });

  it('exports renderPricingCarouselStyles (the CSS)', () => {
    expect(PRICING_CAROUSEL_TS).toMatch(/export function renderPricingCarouselStyles\(\)/);
  });

  it('the carousel includes all 7 named competitor logos per PRICING-V4.md §10', () => {
    expect(PRICING_CAROUSEL_TS).toMatch(/BookingKoala/);
    expect(PRICING_CAROUSEL_TS).toMatch(/Service Autopilot/);
    expect(PRICING_CAROUSEL_TS).toMatch(/Maid Central/);
    expect(PRICING_CAROUSEL_TS).toMatch(/Housecall Pro/);
    expect(PRICING_CAROUSEL_TS).toMatch(/Jobber/);
    expect(PRICING_CAROUSEL_TS).toMatch(/Maidly/);
    expect(PRICING_CAROUSEL_TS).toMatch(/Google Calendar/);
  });

  it('the carousel form submits to /api/migration-request', () => {
    expect(PRICING_CAROUSEL_TS).toMatch(/'\/api\/migration-request'/);
    expect(PRICING_CAROUSEL_TS).toMatch(/credentials: 'include'/);
    expect(PRICING_CAROUSEL_TS).toMatch(/currentTool/);
    expect(PRICING_CAROUSEL_TS).toMatch(/email/);
  });

  it('the JS rotates the logos via setInterval + requestAnimationFrame', () => {
    expect(PRICING_CAROUSEL_TS).toMatch(/setInterval\(rotate, interval\)/);
    expect(PRICING_CAROUSEL_TS).toMatch(/requestAnimationFrame/);
    expect(PRICING_CAROUSEL_TS).toMatch(/opacity: 1/);
  });

  it('the rotation interval is 3 seconds (matches the ZenMaid cadence)', () => {
    expect(PRICING_CAROUSEL_TS).toMatch(/const ROTATION_INTERVAL_MS = 3000/);
  });
});

// =============================================================================
// routes/api-migration-request.ts — the form handler
// =============================================================================

const API_MIGRATION_REQUEST_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'api-migration-request.ts'),
  'utf-8'
);

describe('v4.1 PR-C — routes/api-migration-request.ts', () => {
  it('is unauthenticated (the route does NOT call requireAuth)', () => {
    // The form on the public pricing page can be submitted by
    // prospects who haven't signed up yet. Confirm the route
    // does NOT have the requireAuth middleware on its path.
    expect(API_MIGRATION_REQUEST_TS).not.toMatch(/api\.use\('\*',\s*requireAuth\)/);
  });

  it('validates the currentTool against the 8 allowed values', () => {
    expect(API_MIGRATION_REQUEST_TS).toMatch(/VALID_TOOLS = new Set<string>\(\[/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'bookingkoala'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'service-autopilot'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'maid-central'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'housecall-pro'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'jobber'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'maidly'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'google-calendar'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'other'/);
  });

  it('validates the email with a basic regex (RFC 5322-lite)', () => {
    // The validation pattern is /^[^\s@]+@[^\s@]+\.[^\s@]+$/ — non-whitespace,
    // @, non-whitespace, dot, non-whitespace, anchored. The source uses
    // a TS string literal so the \s + \. are escaped; we assert the
    // essential shape (character class + .test usage) rather than the
    // exact escape pattern.
    expect(API_MIGRATION_REQUEST_TS).toMatch(/typeof r\.email !== 'string' \|\| !\/\^/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/\.test\(r\.email\)/);
  });

  it('inserts into migrationRequests with status=pending (D1 is the source of truth)', () => {
    expect(API_MIGRATION_REQUEST_TS).toMatch(/db\.insert\(schema\.migrationRequests\)\.values\(\{/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/status: 'pending'/);
  });

  it('fires a best-effort CRM email to tidy-test-account@proton.me', () => {
    expect(API_MIGRATION_REQUEST_TS).toMatch(/trySendEmail\(c\.env,/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/'tidy-test-account@proton\.me'/);
    expect(API_MIGRATION_REQUEST_TS).toMatch(/Migration request/);
  });

  it('returns 201 with ok: true + the new id', () => {
    expect(API_MIGRATION_REQUEST_TS).toMatch(/return c\.json\(\{\s*ok: true,\s*id,[\s\S]*?\}, 201\)/);
  });
});

// =============================================================================
// routes/billing.ts — the upgrade-checkout route
// =============================================================================

const BILLING_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'billing.ts'),
  'utf-8'
);

describe('v4.1 PR-C — routes/billing.ts adds /upgrade-checkout', () => {
  it('the new route is admin-only (owner OR admin)', () => {
    expect(BILLING_TS).toMatch(/api\.post\('\/upgrade-checkout'/);
    expect(BILLING_TS).toMatch(/org\.role !== 'owner' && org\.role !== 'admin'/);
  });

  it('validates targetTier against the 4 paid tiers', () => {
    expect(BILLING_TS).toMatch(/targetTier must be one of "solo", "pro", "business", "corporate"/);
  });

  it('returns 503 when Stripe is not configured or the price ID is missing', () => {
    expect(BILLING_TS).toMatch(/error: 'stripe_not_configured'/);
    expect(BILLING_TS).toMatch(/error: 'price_not_configured'/);
  });

  it('reuses findOrCreateCustomer + createSubscriptionCheckoutSession from stripe-subscriptions', () => {
    expect(BILLING_TS).toMatch(/await findOrCreateCustomer\(c\.env, \{/);
    expect(BILLING_TS).toMatch(/await createSubscriptionCheckoutSession\(c\.env, \{/);
  });

  it('uses an idempotency key that includes the target tier (prevents double-charge)', () => {
    expect(BILLING_TS).toMatch(/idempotencyKey: `org:\$\{org\.id\}:upgrade:\$\{targetTier\}:checkout`/);
  });

  it('returns the Stripe Checkout URL + session id + target tier', () => {
    expect(BILLING_TS).toMatch(/url: session\.url/);
    expect(BILLING_TS).toMatch(/sessionId: session\.id/);
    expect(BILLING_TS).toMatch(/tier: targetTier/);
  });
});

// =============================================================================
// routes/index.ts — the new route mount
// =============================================================================

const INDEX_TS = readFileSync(
  join(import.meta.dirname, '..', 'index.ts'),
  'utf-8'
);

describe('v4.1 PR-C — app/src/index.ts mounts the new route', () => {
  it('imports apiMigrationRequest from ./routes/api-migration-request', () => {
    expect(INDEX_TS).toMatch(/import apiMigrationRequest from '\.\/routes\/api-migration-request'/);
  });

  it('mounts the route at /api/migration-request', () => {
    expect(INDEX_TS).toMatch(/app\.route\('\/api\/migration-request', apiMigrationRequest\)/);
  });
});

// =============================================================================
// lib/page.ts — renderShell wires the modal + carousel mount options
// =============================================================================

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

describe('v4.1 PR-C — lib/page.ts renderShell mounts the modal + carousel', () => {
  it('imports the upgrade-prompt-modal helpers', () => {
    expect(PAGE_TS).toMatch(/import \{[\s\S]*?renderUpgradePromptModal,[\s\S]*?upgradePromptModalScript,[\s\S]*?renderUpgradePromptStyles,[\s\S]*?\} from '\.\/upgrade-prompt-modal'/);
  });

  it('does NOT import the pricing-carousel helpers into page.ts (the carousel is the static pricing.html\'s job, not the Worker\'s)', () => {
    // v0.10.42 fix: the v0.10.35 wiring that called
    // renderPricingCarousel[Styles|Script]() from renderShell dumped raw
    // CSS + JS into the body (no <style>/<script> wrappers), which
    // rendered as visible text on every page and broke the
    // signed-in dashboard. The marketing pricing page is
    // app/public/pricing.html (Cloudflare Pages), and inlines the
    // carousel HTML + CSS + JS from lib/pricing-carousel.ts directly.
    // The Worker should never touch the carousel.
    expect(PAGE_TS).not.toMatch(/import \{[\s\S]*?renderPricingCarousel,[\s\S]*?renderPricingCarouselScript,[\s\S]*?renderPricingCarouselStyles,[\s\S]*?\} from '\.\/pricing-carousel'/);
  });

  it('renderShell accepts the upgradePrompt mount option', () => {
    expect(PAGE_TS).toMatch(/upgradePrompt\?:/);
    expect(PAGE_TS).toMatch(/UpgradeTransition/);
  });

  it('renderShell mounts the upgrade-prompt modal HTML + CSS + JS IIFE when the option is set', () => {
    expect(PAGE_TS).toMatch(/\$\{opts\.upgradePrompt \? \(typeof opts\.upgradePrompt === 'string'/);
    // v0.10.42 fix: the upgrade-prompt styles were emitted RAW (no
    // <style> wrapper), which rendered as visible text on the
    // page. The fix wraps them in <style>...</style>. The modal
    // script is also wrapped in <script>...</script>.
    expect(PAGE_TS).toMatch(/<style>\$\{renderUpgradePromptStyles\(\)\}<\/style>/);
    expect(PAGE_TS).toMatch(/<script>\$\{upgradePromptModalScript\(\)\}<\/script>/);
  });

  it('renderShell does NOT mount the migration carousel HTML + CSS + JS IIFE on Worker pages', () => {
    // v0.10.42 fix: the v0.10.35 unconditional carousel mount
    // was the source of the v0.10.41 visible-text bug. The
    // carousel belongs in the static pricing.html, not the Worker.
    expect(PAGE_TS).not.toMatch(/\$\{renderPricingCarousel\(\)\}/);
    expect(PAGE_TS).not.toMatch(/\$\{renderPricingCarouselStyles\(\)\}/);
    expect(PAGE_TS).not.toMatch(/\$\{renderPricingCarouselScript\(\)\}/);
  });
});

// =============================================================================
// Cross-cutting: the v4 caps + the metered overage work end-to-end
// =============================================================================

import { TIER_CAPS } from '../lib/tier-limits';
import { calculatePrice, TIER_CATALOG, PRICE_CONSTANTS } from '../lib/pricing-calculator';

describe('v4.1 PR-C — the marketing + billing surfaces agree on v4 numbers', () => {
  it('the marketing-side includedUsers matches the v4 tier-limits caps', () => {
    // Solo=1, Pro=5, Business=12, Corporate=30 — these are the
    // v4 user caps from PRICING-V4.md §1.
    expect(TIER_CATALOG.find((t) => t.tier === 'solo')!.includedUsers).toBe(TIER_CAPS.solo.usersLifetime);
    expect(TIER_CATALOG.find((t) => t.tier === 'pro')!.includedUsers).toBe(TIER_CAPS.pro.usersLifetime);
    expect(TIER_CATALOG.find((t) => t.tier === 'business')!.includedUsers).toBe(TIER_CAPS.business.usersLifetime);
    expect(TIER_CATALOG.find((t) => t.tier === 'corporate')!.includedUsers).toBe(TIER_CAPS.corporate.usersLifetime);
  });

  it('the marketing-side baseCents matches the v4 price ladder ($19/$49/$99/$149)', () => {
    expect(TIER_CATALOG.find((t) => t.tier === 'solo')!.baseCents).toBe(1900);
    expect(TIER_CATALOG.find((t) => t.tier === 'pro')!.baseCents).toBe(4900);
    expect(TIER_CATALOG.find((t) => t.tier === 'business')!.baseCents).toBe(9900);
    expect(TIER_CATALOG.find((t) => t.tier === 'corporate')!.baseCents).toBe(14900);
  });

  it('the marketing-side perSeatCents matches the lib/stripe-metered default', () => {
    expect(PRICE_CONSTANTS.perSeatCents).toBe(199);
  });

  it('calculatePrice returns just the base when teamSize ≤ includedUsers (no metered on Solo/Pro/Business)', () => {
    // v4.1 corrected model: Solo/Pro/Business don't accept the
    // metered overage. teamSize ≤ includedUsers → total = baseCents,
    // needsUpgradeTo = null, overageCents = 0.
    const result = calculatePrice({ tier: 'pro', teamSize: 3 });
    expect(result.overageSeats).toBe(0);
    expect(result.overageCents).toBe(0);
    expect(result.totalCents).toBe(4900);
    expect(result.needsUpgradeTo).toBe(null);
  });

  it('calculatePrice on Pro past the cap returns base + needsUpgradeTo="business" (no metered)', () => {
    // Pro with 8 users: 5 included + 3 over. v4.1 corrected:
    // overageCents = 0 (Pro can't metered overage), needsUpgradeTo
    // = 'Business' (the operator must upgrade to add the 6th user).
    const result = calculatePrice({ tier: 'pro', teamSize: 8 });
    expect(result.baseCents).toBe(4900);
    expect(result.includedUsers).toBe(5);
    expect(result.overageSeats).toBe(3);
    expect(result.overageCents).toBe(0); // no metered on Pro
    expect(result.totalCents).toBe(4900); // base only
    expect(result.needsUpgradeTo).toBe('Business');
    expect(result.totalDisplay).toBe('$49.00');
  });

  it('calculatePrice on Business past the cap returns base + needsUpgradeTo="corporate"', () => {
    const result = calculatePrice({ tier: 'business', teamSize: 15 });
    expect(result.baseCents).toBe(9900);
    expect(result.includedUsers).toBe(12);
    expect(result.overageSeats).toBe(3);
    expect(result.overageCents).toBe(0); // no metered on Business
    expect(result.totalCents).toBe(9900);
    expect(result.needsUpgradeTo).toBe('Corporate');
  });

  it('calculatePrice on Solo past the cap returns base + needsUpgradeTo="pro"', () => {
    const result = calculatePrice({ tier: 'solo', teamSize: 2 });
    expect(result.baseCents).toBe(1900);
    expect(result.includedUsers).toBe(1);
    expect(result.overageCents).toBe(0);
    expect(result.totalCents).toBe(1900);
    expect(result.needsUpgradeTo).toBe('Pro');
  });

  it('calculatePrice on Corporate past the cap applies the $1.99/seat metered overage', () => {
    // Corporate with 35 users: 30 included + 5 over × $1.99 = $9.95.
    // Total: $149 + $9.95 = $158.95. The ONLY tier with the
    // metered overage path.
    const result = calculatePrice({ tier: 'corporate', teamSize: 35 });
    expect(result.baseCents).toBe(14900);
    expect(result.includedUsers).toBe(30);
    expect(result.overageSeats).toBe(5);
    expect(result.overageCents).toBe(995); // 5 × 199
    expect(result.totalCents).toBe(15895);
    expect(result.totalDisplay).toBe('$158.95');
    expect(result.needsUpgradeTo).toBe(null); // Corporate doesn't surface upgrade-prompt
  });

  it('calculatePrice on the Free tier returns $0 regardless of teamSize (within reason)', () => {
    const result = calculatePrice({ tier: 'free', teamSize: 1 });
    expect(result.baseCents).toBe(0);
    expect(result.totalCents).toBe(0);
  });
});
