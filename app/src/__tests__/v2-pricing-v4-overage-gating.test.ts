/**
 * v4.1 overage-gating lock-in tests (PRICING-V4.md §0.4, corrected
 * 2026-08-21 per the author direction "pro and business don't get
 * overage options, they have to upgrade. our costs justify that").
 *
 * The corrected v4 pricing model: only Corporate accepts the metered
 * $1.99/seat overage. Solo / Pro / Business hard-cap at their floor
 * and force an upgrade to the next tier. The cost basis on those
 * tiers can't sustain the $1.99/seat margin (per PRICING-V4 §6.3).
 *
 * Three surfaces are locked by this test file:
 *
 *   1. `lib/pricing-calculator.ts::TIER_CATALOG` — every entry has
 *      an `allowOverage` flag; Solo/Pro/Business are false, Corporate
 *      is true. `calculatePrice` returns `needsUpgradeTo` for Solo/
 *      Pro/Business past the cap.
 *   2. `lib/stripe-metered.ts::tierAllowsOverage` — the runtime
 *      billing-side predicate. Returns true only for 'corporate'.
 *      `ensureMeteredItem`, `recordSeatAddEvent`,
 *      `recordSeatRemoveEvent`, and `getUpcomingInvoice` all gate
 *      on it.
 *   3. `lib/tier-limits.ts::TIER_CAPS[*]` — unchanged (Solo=1,
 *      Pro=5, Business=12, Corporate=30) but the `enforceTierCap`
 *      response shape changed: `error: 'upgrade_required'` (was
 *      `cap_reached`) + a new `suggestedNextTier` field.
 *
 * Plus the static HTML surface: `pricing.html` (the tier card sub-
 * text + the calculator breakdown + the FAQ per-seat-overage entry)
 * must reflect the corrected model.
 *
 * Tests source-read the lib files + read the static HTML via
 * readFileSync, mirroring the pattern in v2-pricing-v4-pr-c.test.ts
 * + v2-pricing-v4-pr-b.test.ts + v2-pricing-v4-page-rebuild.test.ts.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PRICING_CALCULATOR_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'pricing-calculator.ts'),
  'utf-8'
);

const STRIPE_METERED_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'stripe-metered.ts'),
  'utf-8'
);

const TIER_LIMITS_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'tier-limits.ts'),
  'utf-8'
);

const TEAM_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'team.ts'),
  'utf-8'
);

const BILLING_TS = readFileSync(
  join(import.meta.dirname, '..', 'routes', 'billing.ts'),
  'utf-8'
);

const PRICING_HTML = readFileSync(
  join(import.meta.dirname, '..', '..', 'public', 'pricing.html'),
  'utf-8'
);

// =============================================================================
// §1 — lib/pricing-calculator.ts: the marketing-side metadata gate
// =============================================================================

describe('v4.1 lib/pricing-calculator.ts — TIER_CATALOG allowOverage gate', () => {
  it('Solo entry has allowOverse… allowOverage=false + nextTierOnCap="pro"', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(
      /tier:\s*'solo'[\s\S]{0,400}allowOverage:\s*false[\s\S]{0,200}nextTierOnCap:\s*'pro'/
    );
  });

  it('Pro entry has allowOverage=false + nextTierOnCap="business"', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(
      /tier:\s*'pro'[\s\S]{0,400}allowOverage:\s*false[\s\S]{0,200}nextTierOnCap:\s*'business'/
    );
  });

  it('Business entry has allowOverage=false + nextTierOnCap="corporate"', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(
      /tier:\s*'business'[\s\S]{0,400}allowOverage:\s*false[\s\S]{0,200}nextTierOnCap:\s*'corporate'/
    );
  });

  it('Corporate entry has allowOverage=true (the ONLY tier with the metered overage)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(
      /tier:\s*'corporate'[\s\S]{0,400}allowOverage:\s*true/
    );
  });

  it('Free entry has allowOverage=false (no Stripe subscription)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(
      /tier:\s*'free'[\s\S]{0,400}allowOverage:\s*false/
    );
  });
});

describe('v4.1 lib/pricing-calculator.ts — calculatePrice needsUpgradeTo logic', () => {
  it('the if-branch checks entry.allowOverage (Corporate gets the metered math)', () => {
    expect(PRICING_CALCULATOR_TS).toMatch(/if\s*\(\s*entry\.allowOverage\s*\)/);
  });

  it('the else-branch sets needsUpgradeTo from nextTierOnCap (Solo/Pro/Business)', () => {
    // The actual shape: `const nextEntry = entry.nextTierOnCap
    // ? TIER_CATALOG.find(...) : null; needsUpgradeTo = nextEntry?.name;`
    expect(PRICING_CALCULATOR_TS).toMatch(
      /else\s+if\s*\(\s*overageSeats\s*>\s*0\s*\)\s*\{[\s\S]{0,400}entry\.nextTierOnCap[\s\S]{0,200}TIER_CATALOG\.find[\s\S]{0,300}needsUpgradeTo/
    );
  });

  it('overageCents stays 0 on Solo/Pro/Business past the cap (no metered path)', () => {
    // The corrected math: Solo/Pro/Business at overageSeats > 0
    // never set overageCents — they set needsUpgradeTo instead.
    expect(PRICING_CALCULATOR_TS).toMatch(/overageCents\s*=\s*0/);
  });
});

// =============================================================================
// §2 — lib/stripe-metered.ts: the runtime billing-side gate
// =============================================================================

describe('v4.1 lib/stripe-metered.ts — tierAllowsOverage predicate', () => {
  it('exports tierAllowsOverage as a function (the runtime gate)', () => {
    expect(STRIPE_METERED_TS).toMatch(/export function tierAllowsOverage\s*\(/);
  });

  it('returns true only for the corporate tier', () => {
    // The function body has a `return tier === 'corporate'`.
    expect(STRIPE_METERED_TS).toMatch(/return\s+tier\s*===\s*'corporate'/);
  });
});

describe('v4.1 lib/stripe-metered.ts — recordSeatAddEvent gate', () => {
  it('reads the org tier via getOrgEffectiveTier', () => {
    // The recordSeatAddEvent gate imports getOrgEffectiveTier to
    // look up the current tier.
    expect(STRIPE_METERED_TS).toMatch(/recordSeatAddEvent\s*\([\s\S]*?getOrgEffectiveTier\(db,\s*orgId\)/);
  });

  it('returns tier_does_not_allow_overage when the tier is not corporate', () => {
    expect(STRIPE_METERED_TS).toMatch(/recordSeatAddEvent[\s\S]{0,1500}tierAllowsOverage\(tier\)/);
    expect(STRIPE_METERED_TS).toMatch(/recordSeatAddEvent[\s\S]{0,2000}return\s*\{\s*ok:\s*false,\s*error:\s*'tier_does_not_allow_overage'/);
  });

  it('suggests the next tier based on the current tier (solo→pro, pro→business, business→corporate)', () => {
    // The actual ternary chain in stripe-metered.ts is:
    //   tier === 'solo' ? 'pro' : tier === 'pro' ? 'business' : 'corporate';
    // — a two-link ternary that defaults to 'corporate' for business
    // + free. Pin each segment.
    expect(STRIPE_METERED_TS).toMatch(/tier\s*===\s*'solo'\s*\?\s*'pro'/);
    expect(STRIPE_METERED_TS).toMatch(/tier\s*===\s*'pro'\s*\?\s*'business'/);
    expect(STRIPE_METERED_TS).toMatch(/:\s*'corporate'[;\s]/);
  });
});

describe('v4.1 lib/stripe-metered.ts — recordSeatRemoveEvent gate', () => {
  it('mirrors the recordSeatAddEvent tier gate (Solo/Pro/Business return tier_does_not_allow_overage)', () => {
    expect(STRIPE_METERED_TS).toMatch(/recordSeatRemoveEvent[\s\S]{0,1500}tierAllowsOverage\(tier\)/);
    expect(STRIPE_METERED_TS).toMatch(/recordSeatRemoveEvent[\s\S]{0,2000}return\s*\{\s*ok:\s*false,\s*error:\s*'tier_does_not_allow_overage'/);
  });
});

describe('v4.1 lib/stripe-metered.ts — ensureMeteredItem gate', () => {
  it('returns null when the tier is not corporate (skip Stripe API call entirely)', () => {
    expect(STRIPE_METERED_TS).toMatch(/ensureMeteredItem[\s\S]{0,800}tierAllowsOverage\(tier\)/);
    expect(STRIPE_METERED_TS).toMatch(/ensureMeteredItem[\s\S]{0,1500}return\s*null/);
  });
});

describe('v4.1 lib/stripe-metered.ts — getUpcomingInvoice gate', () => {
  it('only computes overageCents for corporate (Solo/Pro/Business get a flat base)', () => {
    expect(STRIPE_METERED_TS).toMatch(/getUpcomingInvoice[\s\S]{0,1500}tierAllowsOverage\(tier\)/);
    expect(STRIPE_METERED_TS).toMatch(/getUpcomingInvoice[\s\S]{0,2000}overageCents\s*=\s*tierAllowsOverage\(tier\)\s*\?\s*Math\.max/);
  });
});

// =============================================================================
// §3 — lib/tier-limits.ts: enforceTierCap returns upgrade_required
// =============================================================================

describe('v4.1 lib/tier-limits.ts — enforceTierCap response shape', () => {
  it('returns error: "upgrade_required" (was "cap_reached")', () => {
    expect(TIER_LIMITS_TS).toMatch(/error:\s*'upgrade_required'/);
    expect(TIER_LIMITS_TS).not.toMatch(/error:\s*'cap_reached'/);
  });

  it('the response includes suggestedNextTier for the upgrade-prompt target', () => {
    expect(TIER_LIMITS_TS).toMatch(/suggestedNextTier:\s*Tier/);
  });

  it('solo at the cap suggests upgrading to pro', () => {
    expect(TIER_LIMITS_TS).toMatch(/resource\s*===\s*'users'[\s\S]{0,300}tier\s*===\s*'solo'\s*\?\s*'pro'/);
  });

  it('pro at the cap suggests upgrading to business', () => {
    expect(TIER_LIMITS_TS).toMatch(/tier\s*===\s*'pro'\s*\?\s*'business'/);
  });

  it('business at the cap suggests upgrading to corporate', () => {
    expect(TIER_LIMITS_TS).toMatch(/tier\s*===\s*'business'\s*\?\s*'corporate'/);
  });

  it('free at the bids/customers cap suggests upgrading to solo', () => {
    expect(TIER_LIMITS_TS).toMatch(/tier\s*===\s*'free'\s*\?\s*'solo'/);
  });
});

// =============================================================================
// §4 — routes/team.ts: invite-accept still records but logs + ignores
// =============================================================================

describe('v4.1 routes/team.ts — invite-accept + recordSeatAddEvent gate', () => {
  it('handles the TierDoesNotAllowOverageResult (logs + continues)', () => {
    // The invite-accept path catches the gate result + logs + does
    // NOT roll back the membership insert (the membership was valid;
    // it's the seat-overage event that was gated).
    expect(TEAM_TS).toMatch(/const seatResult\s*=\s*await recordSeatAddEvent/);
    expect(TEAM_TS).toMatch(/if\s*\(\s*seatResult\.ok\s*===\s*false\s*\)/);
  });

  it('does NOT propagate the gate failure to the client (silent log)', () => {
    // The route returns 200 (the invite was accepted) regardless
    // of the seat-overage gate result. The gate result is logged
    // + ignored because Solo/Pro/Business at the cap shouldn't
    // even reach this line (enforceTierCap above returns 402 first).
    expect(TEAM_TS).toMatch(/console\.error\(\s*'\[\s*team-invite-accept\s*\][^']*'[\s\S]{0,400}seatResult\s*\)/);
  });
});

// =============================================================================
// §5 — routes/billing.ts: /api/billing/seat-add + /seat-remove map the gate
// =============================================================================

describe('v4.1 routes/billing.ts — /seat-add maps tier_does_not_allow_overage to 400', () => {
  it('returns 400 with the suggested next tier when recordSeatAddEvent gates', () => {
    expect(BILLING_TS).toMatch(/\/seat-add[\s\S]{0,2000}result\.ok\s*===\s*false\s*&&\s*result\.error\s*===\s*'tier_does_not_allow_overage'/);
    expect(BILLING_TS).toMatch(/error:\s*'tier_does_not_allow_overage',\s*message:[\s\S]{0,400}result\.nextTier/);
    expect(BILLING_TS).toMatch(/\/seat-add[\s\S]{0,2000}nextTier:\s*result\.nextTier,/);
  });
});

describe('v4.1 routes/billing.ts — /seat-remove maps tier_does_not_allow_overage to 400', () => {
  it('returns 400 with the suggested next tier when recordSeatRemoveEvent gates', () => {
    expect(BILLING_TS).toMatch(/\/seat-remove[\s\S]{0,2000}result\.ok\s*===\s*false\s*&&\s*result\.error\s*===\s*'tier_does_not_allow_overage'/);
  });
});

// =============================================================================
// §6 — public/pricing.html: the static HTML reflects the corrected model
// =============================================================================

describe('v4.1 public pricing.html — corrected overage model', () => {
  // Anchor each card on its tier-name-v4 + "Start on X" CTA to
  // avoid the greedy regex matching across multiple cards.
  function findCard(name: string): string {
    const re = new RegExp(
      '<span class="tier-name-v4">' + name + '<\\/span>[\\s\\S]*?Start on ' + name + '\\b[\\s\\S]*?<\\/a>\\s*<\\/div>'
    );
    const m = PRICING_HTML.match(re);
    if (!m) throw new Error(`No tier card found for ${name}`);
    return m[0];
  }

  it('hero stat says "$1.99 /seat on Corporate" (not "every paid tier")', () => {
    expect(PRICING_HTML).toMatch(/on Corporate, the only tier with metered per-seat overage/);
  });

  it('meta description says Corporate is the only tier with metered overage', () => {
    const m = PRICING_HTML.match(/<meta name="description" content="([^"]+)"/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/the ONLY tier with metered \$1\.99\/seat overage/);
    // The old "every paid tier" framing must be gone.
    expect(m![1]).not.toMatch(/every paid tier.*\$1\.99/);
  });

  it('og:description reflects the corrected Solo/Pro/Business + Corporate framing', () => {
    const m = PRICING_HTML.match(/<meta property="og:description" content="([^"]+)"/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/Corporate is the only tier with metered \$1\.99\/seat overage/);
  });

  it('the Solo tier card sub-text says "add a 2nd user → upgrade to Pro"', () => {
    const soloCard = findCard('Solo');
    expect(soloCard).toMatch(/add a 2nd user → upgrade to Pro/);
    // Old "$1.99 per extra seat" framing must be gone from the Solo card.
    expect(soloCard).not.toMatch(/\$1\.99 per extra seat/);
  });

  it('the Pro tier card sub-text says "add a 6th user → upgrade to Business"', () => {
    const proCard = findCard('Pro');
    expect(proCard).toMatch(/add a 6th user → upgrade to Business/);
    expect(proCard).not.toMatch(/\$1\.99 per extra seat/);
  });

  it('the Business tier card sub-text says "add a 13th user → upgrade to Corporate"', () => {
    const bizCard = findCard('Business');
    expect(bizCard).toMatch(/add a 13th user → upgrade to Corporate/);
    expect(bizCard).not.toMatch(/\$1\.99 per extra seat/);
  });

  it('the Corporate tier card sub-text says "$1.99 per extra seat (metered)"', () => {
    const corpCard = findCard('Corporate');
    expect(corpCard).toMatch(/\$1\.99 per extra seat \(metered\)/);
  });

  it('the limits compare table row shows Upgrade / Upgrade / Upgrade / $1.99/seat metered', () => {
    // Find the "Extra seats (overage)" row.
    const overageRow = PRICING_HTML.match(
      /<tr><td>Extra seats \(overage\)<\/td>[\s\S]*?<\/tr>/
    );
    expect(overageRow).not.toBeNull();
    // Solo + Pro + Business → "Upgrade to X"; Corporate → "$1.99/seat metered".
    expect(overageRow![0]).toMatch(/<td class="cell-no">—<\/td>/); // Free
    expect(overageRow![0]).toMatch(/<td class="cell-no">Upgrade to Pro<\/td>/);
    expect(overageRow![0]).toMatch(/<td class="cell-no">Upgrade to Business<\/td>/);
    expect(overageRow![0]).toMatch(/<td class="cell-no">Upgrade to Corporate<\/td>/);
    expect(overageRow![0]).toMatch(/<td class="cell-num">\$1\.99\/seat metered<\/td>/);
  });

  it('the inline TIER_CATALOG mirrors the corrected model (allowOverage flags)', () => {
    expect(PRICING_HTML).toMatch(/allowOverage:\s*false,\s*nextTierOnCap:\s*'pro'/);
    expect(PRICING_HTML).toMatch(/allowOverage:\s*false,\s*nextTierOnCap:\s*'business'/);
    expect(PRICING_HTML).toMatch(/allowOverage:\s*false,\s*nextTierOnCap:\s*'corporate'/);
    expect(PRICING_HTML).toMatch(/allowOverage:\s*true,\s*nextTierOnCap:\s*null/);
  });

  it('the inline calculatePrice checks entry.allowOverage before applying the overage math', () => {
    // The corrected v4.1 calculator: Solo/Pro/Business get
    // overageCents = 0 + needsUpgradeTo = nextTierOnCap; only
    // Corporate gets the $1.99/seat overage.
    expect(PRICING_HTML).toMatch(/if\s*\(\s*entry\.allowOverage\s*\)/);
    expect(PRICING_HTML).toMatch(/overageCents = overageSeats \* PER_SEAT_CENTS/);
    expect(PRICING_HTML).toMatch(/overageCents\s*=\s*0/);
  });

  it('the FAQ "How does the per-seat overage work?" answer names Corporate as the only metered tier', () => {
    // Find the FAQ answer block.
    const faq = PRICING_HTML.match(
      /How does the per-seat overage work\?[\s\S]*?<div class="faq-answer">([\s\S]*?)<\/div>/
    );
    expect(faq).not.toBeNull();
    expect(faq![1]).toMatch(/\$1\.99\/seat metered overage is Corporate-only/);
    expect(faq![1]).toMatch(/Solo.*Pro.*Business.*hard-cap/i);
    expect(faq![1]).toMatch(/Solo\/Pro\/Business operators can NOT add seats via the metered path/);
  });
});
