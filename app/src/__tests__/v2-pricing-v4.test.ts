/**
 * v2 PRICING-V4 spec doc lock-in tests (2026-08-21; corrected
 * 2026-08-21 per the overage-model revision — see PRICING-V4 §0.4).
 *
 * PRICING-V4 is a docs-only PR that creates `docs/PRICING-V4.md` to
 * supersede DESIGN.md §6 (the v3 pricing revision from 2026-08-18) as
 * the canonical pricing doc. The 2026-08-21 correction updates the
 * overage model from "universal across Pro/Business/Corporate" to
 * "Corporate-only; Solo/Pro/Business force upgrade". The public
 * pricing.html rebuild (v4.1 PR-C followup, v0.10.35) plus the
 * static-HTML correction (v0.10.36, this PR) plumb the new model
 * end-to-end.
 *
 * The v4 spec locks: 5 tiers with new user caps (Free=1, Solo=1, Pro=5,
 * Business=12, Corporate=30), Corporate-only $1.99/seat overage
 * (Solo/Pro/Business hard-cap with upgrade-prompt instead), uncapped
 * volume on every paid tier, the Business = small business /
 * Corporate = medium business framing, the graceful upgrade-prompt UX,
 * and the free-migration carousel. Implementation ships as v4.1 PR-A
 * (drop volume caps) + PR-B (Stripe metered billing, Corporate-only)
 * + PR-C (marketing page rebuild + the upgrade-prompt + the migration
 * carousel) + PR-C followup correction (v0.10.36 — the tier-gate
 * enforcement in `lib/stripe-metered.ts` + `lib/tier-limits.ts`).
 *
 * Test pinning: this file asserts the spec doc structure (15 numbered
 * sections + the Sign-off + the §0.4 correction block + the v4.1
 * overage-model language). Code-level locks live in:
 *   - `v2-pricing-v4-pr-c.test.ts` (lib exports + calculatePrice)
 *   - `v2-pricing-v4-pr-b.test.ts` (stripe-metered exports +
 *     tierAllowsOverage predicate)
 *   - `v2-pricing-v4-page-rebuild.test.ts` (static HTML v4 numbers)
 *   - `v2-pricing-v4-overage-gating.test.ts` (the team-invite accept
 *     hook + the /api/billing/seat-add 400 gate)
 * page rebuild); annual pricing deferred to v4.2.
 *
 * The ZenMaid benchmark in PRICING-V4 §5 shows Tidy undercuts ZenMaid
 * by 75-90% per-seat at every meaningful team size. The headline pitch
 * is no longer "ties ZenMaid at the entry" — it's "75-90% under ZenMaid
 * per-seat."
 *
 * These tests are source-read: they assert the spec doc contains the
 * v4 numbers, the feature allocation, the upgrade-prompt UX, the cost
 * basis, the ZenMaid benchmark, the implementation plan, and the
 * grandfathering rules. They prevent accidental drift in future
 * patches to PRICING-V4.md.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PRICING_V4 = readFileSync(
  join(import.meta.dirname, '..', '..', '..', 'docs', 'PRICING-V4.md'),
  'utf-8'
);

describe('PRICING-V4 spec doc (2026-08-21) — canonical structure', () => {
  it('has the canonical Status / Author / Supersedes / Pairs with header', () => {
    expect(PRICING_V4).toMatch(/^> \*\*Status \(2026-08-21\):\*\* CANONICAL, locked/m);
    expect(PRICING_V4).toMatch(/Author:\*\* Morgan Getkin/);
    expect(PRICING_V4).toMatch(/Supersedes:.*archive\/2026-08-closed-sessions\/PRICING-V2\.md/s);
    expect(PRICING_V4).toMatch(/Pairs with:.*TIER-AUDIT\.md/s);
    expect(PRICING_V4).toMatch(/Brand:\*\* Tidy \/ TidySuite/);
  });

  it('supersedes DESIGN.md §6 v3 pricing revision explicitly', () => {
    expect(PRICING_V4).toMatch(/Supersedes.*DESIGN\.md.*§6.*the v3 pricing revision from 2026-08-18/s);
  });

  it('is ~45K (the canonical size target)', () => {
    expect(PRICING_V4.length).toBeGreaterThan(35000);
    expect(PRICING_V4.length).toBeLessThan(55000);
  });
});

describe('PRICING-V4 §1 — The 5 tiers', () => {
  it('locks the new user caps: Free=1, Solo=1, Pro=5, Business=12, Corporate=30', () => {
    expect(PRICING_V4).toMatch(/\*\*Free\*\*\s*\|\s*\$0\s*\|\s*1\s*\|/);
    expect(PRICING_V4).toMatch(/\*\*Solo\*\*\s*\|\s*\$19\/mo\s*\|\s*1 \(strict\)/);
    expect(PRICING_V4).toMatch(/\*\*Pro\*\*\s*\|\s*\$49\/mo\s*\|\s*5\s*\|\s*\*\*Upgrade to Business\*\*/);
    expect(PRICING_V4).toMatch(/\*\*Business\*\*\s*\|\s*\$99\/mo\s*\|\s*12\s*\|\s*\*\*Upgrade to Corporate\*\*/);
    expect(PRICING_V4).toMatch(/\*\*Corporate\*\*\s*\|\s*\$149\/mo\s*\|\s*30\s*\|\s*\*\*\$1\.99\/seat metered\*\*/);
  });

  it('explains why Solo is strictly 1 user', () => {
    expect(PRICING_V4).toMatch(/### 3\.1 Why strict 1/);
    expect(PRICING_V4).toMatch(/Solo was "up to 2"/);
    expect(PRICING_V4).toMatch(/tightens this to 1 strictly/);
  });

  it('explains the Business = small business / Corporate = medium business framing', () => {
    expect(PRICING_V4).toMatch(/### 4\.1.*What lands on each tier/);
    expect(PRICING_V4).toMatch(/### 4\.2 Why M3\.5 field-ops lands on Business \(not Corporate\)/);
    expect(PRICING_V4).toMatch(/Business = small business/s);
    expect(PRICING_V4).toMatch(/Corporate = medium business/s);
  });

  it('keeps Free capped as the conversion lever (10 bids/mo, 15 customers, 0 contracts)', () => {
    expect(PRICING_V4).toMatch(/### 1\.2 What Free does NOT include.*conversion driver/s);
    expect(PRICING_V4).toMatch(/10 bids\/mo, 15 customers, 0 contracts/s);
  });
});

describe('PRICING-V4 §2 — The per-seat model', () => {
  it('locks $1.99/seat as the Corporate-only metered overage (Solo/Pro/Business force upgrade)', () => {
    expect(PRICING_V4).toMatch(/For Corporate.*the monthly bill is[\s\S]*bill = floor_price \+ \(\$1\.99 × max\(0, team_size − 30\)\)/);
  });

  it('explains why $1.99 (round number, sub-coffee, defensive headroom, Corporate-only rate)', () => {
    expect(PRICING_V4).toMatch(/### 2\.3 Why \$1\.99.*Round number.*Sub-coffee pricing.*Defensive headroom.*Corporate-only rate/s);
  });

  it('Solo has no overage — must upgrade to Pro to add a 2nd user', () => {
    expect(PRICING_V4).toMatch(/### 2\.4 The Solo exception.*no overage, must upgrade/s);
  });
});

describe('PRICING-V4 §4 — Feature allocation', () => {
  it('locks the feature matrix with M3.5 field-ops on Business', () => {
    expect(PRICING_V4).toMatch(/\*\*Crews \+ Dispatch\*\*.*the operational unlock.*\*\*✓\*\*.*Business/s);
    expect(PRICING_V4).toMatch(/\*\*M3\.5 field-ops\*\*.*photos, GPS, route opt, Maps handoff.*\*\*✓\*\*.*Business/s);
  });

  it('moved AI bid drafting + Schedule Lite + Customer Portal Lite UP to Pro', () => {
    expect(PRICING_V4).toMatch(/AI bid drafting \(every bid\)/);
    expect(PRICING_V4).toMatch(/Schedule Lite \(basic calendar view\)/);
    expect(PRICING_V4).toMatch(/Customer Portal Lite \(basic portal\)/);
    expect(PRICING_V4).toMatch(/RBAC manager\/accountant\/viewer/);
  });

  it('keeps SSO + CSM + public API + custom branding on Corporate', () => {
    expect(PRICING_V4).toMatch(/OIDC SSO/s);
    expect(PRICING_V4).toMatch(/SAML SSO \(CF Access\)/);
    expect(PRICING_V4).toMatch(/Public API/s);
    expect(PRICING_V4).toMatch(/Custom branding.*per-org logo \+ color/s);
    expect(PRICING_V4).toMatch(/Dedicated CSM \+ named support contact/s);
  });
});

describe('PRICING-V4 §5 — The ZenMaid benchmark', () => {
  it('has the full ZenMaid price matrix from PRICING-ANALYSIS.md', () => {
    expect(PRICING_V4).toMatch(/ZenMaid Starter.*\$19.*\+\$4/s);
    expect(PRICING_V4).toMatch(/ZenMaid Pro \(most popular\).*\$39.*\+\$14/s);
    expect(PRICING_V4).toMatch(/ZenMaid Pro Max.*\$49.*\+\$24/s);
  });

  it('has the Tidy vs ZenMaid comparison tables', () => {
    expect(PRICING_V4).toMatch(/### 5\.1 Direct comparison at every team size/);
    expect(PRICING_V4).toMatch(/### 5\.2 The 75-90% headline/);
    expect(PRICING_V4).toMatch(/### 5\.4 The Jobber and Housecall Pro benchmarks/);
  });

  it('locks the 75-90% headline number', () => {
    expect(PRICING_V4).toMatch(/75-90% under ZenMaid per-seat/s);
    expect(PRICING_V4).toMatch(/88% under/);
    expect(PRICING_V4).toMatch(/91% under/);
  });

  it('compares Tidy to ZenMaid, Jobber, Housecall Pro', () => {
    expect(PRICING_V4).toMatch(/vs\. ZenMaid/);
    expect(PRICING_V4).toMatch(/Jobber and Housecall Pro benchmarks/);
  });
});

describe('PRICING-V4 §6 — The cost basis', () => {
  it('has the per-tier cost table with P95 heavy-user assumptions', () => {
    expect(PRICING_V4).toMatch(/P95 heavy-user cost/s);
    expect(PRICING_V4).toMatch(/\| Solo \| \$19 \|.*\$3\.00/s);
    expect(PRICING_V4).toMatch(/\| Pro \| \$49 \|.*\$9\.00/s);
    expect(PRICING_V4).toMatch(/\| Business \| \$99 \|.*\$20\.00/s);
    expect(PRICING_V4).toMatch(/\| Corporate \(floor\) \| \$149 \|.*\$40\.00/s);
    expect(PRICING_V4).toMatch(/\| Corporate \(per-seat, 30\+\) \| \$1\.99\/seat/s);
  });

  it('locks margin multiples at 2.0-4.1x', () => {
    expect(PRICING_V4).toMatch(/2\.0-4\.1x/);
    expect(PRICING_V4).toMatch(/The P95 assumption/s);
  });
});

describe('PRICING-V4 §9 — Grandfathering (the 3 prod keepers)', () => {
  it('names the 3 keepers + their orgs + their v4 caps', () => {
    expect(PRICING_V4).toMatch(/^## 9\. Grandfathering/m);
    expect(PRICING_V4).toMatch(/the 3 existing prod users/m);
    expect(PRICING_V4).toMatch(/morgan@mophe\.us.*aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa732dfe7.*corporate.*\*\*30 users\*\*/s);
    expect(PRICING_V4).toMatch(/tidy-test-account@proton\.me.*a19bb74cb4da430296f38eda6f53c0ef.*corporate.*\*\*30 users\*\*/s);
    expect(PRICING_V4).toMatch(/pravan\.pallempati@gmail\.com.*bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb289a770.*business.*\*\*12 users\*\*/s);
  });

  it('states no functional change (none are near caps)', () => {
    expect(PRICING_V4).toMatch(/In practice.*none of the 3 keepers are anywhere near their caps today/);
  });
});

describe('PRICING-V4 §10 — The free-migration carousel', () => {
  it('names the 7 competitor logos', () => {
    expect(PRICING_V4).toMatch(/BookingKoala/s);
    expect(PRICING_V4).toMatch(/Service Autopilot/s);
    expect(PRICING_V4).toMatch(/Maid Central/s);
    expect(PRICING_V4).toMatch(/Housecall Pro/s);
    expect(PRICING_V4).toMatch(/Jobber/s);
    expect(PRICING_V4).toMatch(/Maidly/s);
    expect(PRICING_V4).toMatch(/Google Calendar/s);
  });

  it('locks the "we work with you" promise + the internal learning loop', () => {
    expect(PRICING_V4).toMatch(/We'll work with you to get your data in cleanly/);
    expect(PRICING_V4).toMatch(/internal list of supported imports/i);
    expect(PRICING_V4).toMatch(/grows organically/i);
  });
});

describe('PRICING-V4 §11 — The graceful upgrade-prompt UX', () => {
  it('locks the modal flow (not 422)', () => {
    expect(PRICING_V4).toMatch(/the response is \*\*NOT a 422 error\*\*\. Instead, the system opens a graceful upgrade modal/s);
  });

  it('lists the 5 call sites for the shared component', () => {
    expect(PRICING_V4).toMatch(/One component, 5 call sites/s);
    expect(PRICING_V4).toMatch(/Solo → Pro \(2nd user\)/s);
    expect(PRICING_V4).toMatch(/Pro → Business \(6th user\)/s);
    expect(PRICING_V4).toMatch(/Business → Corporate \(13th user\)/s);
    expect(PRICING_V4).toMatch(/Corporate → Corporate overage \(31st user/s);
    expect(PRICING_V4).toMatch(/Free → Solo or Pro \(any 2nd user on Free\)/s);
  });

  it('locks the 14-day refund window', () => {
    expect(PRICING_V4).toMatch(/14-day refund window/s);
  });

  it('locks the Stripe metered billing pattern for the per-seat overage', () => {
    expect(PRICING_V4).toMatch(/### 11\.4 The metered billing for per-seat overage/s);
    expect(PRICING_V4).toMatch(/Stripe metered billing/s);
  });
});

describe('PRICING-V4 §12 — Annual pricing deferred to v4.2', () => {
  it('explicitly defers annual to v4.2', () => {
    expect(PRICING_V4).toMatch(/^## 12\. Annual pricing/m);
    expect(PRICING_V4).toMatch(/deferred to v4\.2/);
    expect(PRICING_V4).toMatch(/Annual pricing is \*\*not\*\* in v4\.1/s);
    expect(PRICING_V4).toMatch(/v4\.2 will add the annual commit/i);
  });

  it('locks 10% off annual as the rough plan', () => {
    expect(PRICING_V4).toMatch(/Annual base = 10 × floor_price \(10% off/s);
  });
});

describe('PRICING-V4 §13 — Implementation plan', () => {
  it('locks v4.1 PR-A: drop volume cap enforcers', () => {
    expect(PRICING_V4).toMatch(/### v4\.1 PR-A — Drop volume cap enforcers/s);
    expect(PRICING_V4).toMatch(/Delete `enforceBidCap`, `enforceCustomerCap`, `enforceContractCap`, `enforceAiDraftingCap`/);
    expect(PRICING_V4).toMatch(/Keep only `enforceUserCount`/);
  });

  it('locks v4.1 PR-B: Stripe metered billing', () => {
    expect(PRICING_V4).toMatch(/### v4\.1 PR-B — Stripe metered billing for per-seat overage/s);
    expect(PRICING_V4).toMatch(/`app\/src\/lib\/stripe-metered\.ts`/);
    expect(PRICING_V4).toMatch(/`POST \/api\/billing\/metered-event`/);
  });

  it('locks v4.1 PR-C: marketing page rebuild + upgrade-prompt + migration carousel', () => {
    expect(PRICING_V4).toMatch(/### v4\.1 PR-C — Marketing page rebuild \+ the upgrade-prompt \+ the migration carousel/s);
    expect(PRICING_V4).toMatch(/`app\/src\/lib\/pricing-calculator\.ts`/);
    expect(PRICING_V4).toMatch(/`app\/src\/lib\/upgrade-prompt-modal\.ts`/);
    expect(PRICING_V4).toMatch(/`app\/src\/lib\/pricing-carousel\.ts`/);
  });

  it('locks v4.2 as the deferred annual pricing PR', () => {
    expect(PRICING_V4).toMatch(/### v4\.2 — Annual pricing \(deferred ~90 days post-v4\.1\)/);
  });
});

describe('PRICING-V4 — the 14 sections + the Sign-off', () => {
  it('has all 14 numbered sections in order', () => {
    expect(PRICING_V4).toMatch(/^## 1\. The 5 tiers/m);
    expect(PRICING_V4).toMatch(/^## 2\. The overage model/m);
    expect(PRICING_V4).toMatch(/^## 3\. The Solo = 1 user framing/m);
    expect(PRICING_V4).toMatch(/^## 4\. The Business = small business \/ Corporate = medium business framing/m);
    expect(PRICING_V4).toMatch(/^## 5\. The ZenMaid benchmark/m);
    expect(PRICING_V4).toMatch(/^## 6\. The cost basis/m);
    expect(PRICING_V4).toMatch(/^## 7\. The feature ladder/m);
    expect(PRICING_V4).toMatch(/^## 8\. The competitive position/m);
    expect(PRICING_V4).toMatch(/^## 9\. Grandfathering/m);
    expect(PRICING_V4).toMatch(/^## 10\. The free-migration carousel/m);
    expect(PRICING_V4).toMatch(/^## 11\. The graceful upgrade-prompt UX/m);
    expect(PRICING_V4).toMatch(/^## 12\. Annual pricing/m);
    expect(PRICING_V4).toMatch(/^## 13\. Implementation plan/m);
    expect(PRICING_V4).toMatch(/^## 14\. Open questions \/ risks/m);
    expect(PRICING_V4).toMatch(/^## 15\. Sign-off/m);
  });

  it('locks the v4 status (2026-08-21, canonical, locked)', () => {
    expect(PRICING_V4).toMatch(/\*\*Status: LOCKED 2026-08-21\.\*\* Implementation begins with v4\.1 PR-A\./);
  });
});
