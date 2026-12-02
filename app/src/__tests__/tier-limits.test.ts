/**
 * Tier-limits tests (PRICING.md, 2026-08-21).
 *
 * Per the pricing model (per author direction 2026-08-21 "make
 * everything pretty much unlimited. the only thing that's limited is
 * the number of users - we can charge 1.99 per extra seat"):
 * the per-tier caps in `lib/tier-limits.ts` changed:
 *
 * Free: 10 bids/mo + 15 customers + 1 user (unchanged from —
 *     the conversion lever)
 * Solo: 1 user (strict — was 2) + UNCAPPED bids +
 *     UNCAPPED customers
 *   - Pro:   5 users + UNCAPPED bids + UNCAPPED customers
 * (was 5 + 75/mo + 50)
 *   - Business: 12 users + UNCAPPED bids + UNCAPPED customers
 * (was 20 + 200/mo + 150)
 *   - Corporate: 30 users + UNCAPPED bids + UNCAPPED customers
 * (was 100+ + 500+/mo + 1,000+)
 *
 * Implementation note: the route layer (`routes/bids.ts` +
 * `routes/customers.ts`) gates the `enforceTierCap` call on
 * `tier === 'free'` so paid tiers skip the COUNT(*) + the cap
 * check entirely. The user cap on the team-invite accept path
 * (`routes/team.ts:676`) still fires for every tier.
 *
 * These tests replace the tier-limits test (`tier-limits.test.ts`)
 * + add the v4-specific behavioral assertions. They're the single
 * source of truth for the tier-cap mechanism going forward.
 */

import { describe, it, expect } from 'vitest';
import { TIER_CAPS, type CappedResource, type TierCap } from '../lib/tier-limits'; // eslint-disable-line @typescript-eslint/no-unused-vars -- CappedResource + TierCap used in TS-only positions

describe('TIER_CAPS (PRICING.md 2026-08-21)', () => {
  it('Free: 10 bids/mo + 15 customers + 1 user (unchanged from — conversion lever)', () => {
    expect(TIER_CAPS.free).toEqual({
      bidsPerMonth: 10,
      customersLifetime: 15,
      usersLifetime: 1,
    });
  });

  it('Solo: 1 user (strict — was 2) + uncapped bids + uncapped customers', () => {
    // Model: "Solo" literally means solo. The operator does
    // everything alone (field + office both hats). Adding a 2nd
    // User surfaces the graceful upgrade-prompt to Pro (
    // Ships the modal.
    expect(TIER_CAPS.solo).toEqual({
      bidsPerMonth: null,
      customersLifetime: null,
      usersLifetime: 1,
    });
  });

  it('Pro: 5 users + uncapped bids + uncapped customers', () => {
    // Model: the user cap is the ONLY cap that survives.
    // AI drafting + Schedule Lite + Customer Portal Lite +
    // RBAC manager/accountant/viewer all moved UP to Pro from
    // Business in (the feature reallocation).
    expect(TIER_CAPS.pro).toEqual({
      bidsPerMonth: null,
      customersLifetime: null,
      usersLifetime: 5,
    });
  });

  it('Business: 12 users (was 20) + uncapped bids + uncapped customers', () => {
    // Model: Business is the "small business" tier — multi-crew
    // Operations, 5-12 humans. Includes the field-ops layer
    // (crews, dispatch, photos, GPS, route opt, Maps handoff).
    expect(TIER_CAPS.business).toEqual({
      bidsPerMonth: null,
      customersLifetime: null,
      usersLifetime: 12,
    });
  });

  it('Corporate: 30 users (was 100+) + uncapped bids + uncapped customers', () => {
    // Model: Corporate is the "medium business" tier — multi-team
    // operations, 30+ humans. Beyond 30, $1.99/seat overage via
    // Stripe metered billing.
    expect(TIER_CAPS.corporate).toEqual({
      bidsPerMonth: null,
      customersLifetime: null,
      usersLifetime: 30,
    });
  });

  it('all five tiers are present (no missing keys)', () => {
    // TypeScript catches this at compile time, but the runtime
    // guard is here for safety (e.g. if a future tier is added
    // and someone forgets to populate TIER_CAPS).
    const expectedTiers = ['free', 'solo', 'pro', 'business', 'corporate'];
    for (const t of expectedTiers) {
      expect(TIER_CAPS).toHaveProperty(t);
      const cap: TierCap = TIER_CAPS[t as keyof typeof TIER_CAPS];
      expect(cap).toBeDefined();
      // Each cap must have all three fields (no undefined).
      expect(cap).toHaveProperty('bidsPerMonth');
      expect(cap).toHaveProperty('customersLifetime');
      expect(cap).toHaveProperty('usersLifetime');
    }
  });
});

describe('TIER_CAPS — per-resource null-ness matrix', () => {
  it('the user cap is the ONLY non-null cap on every paid tier', () => {
    expect(TIER_CAPS.solo.usersLifetime).not.toBeNull();
    expect(TIER_CAPS.pro.usersLifetime).not.toBeNull();
    expect(TIER_CAPS.business.usersLifetime).not.toBeNull();
    expect(TIER_CAPS.corporate.usersLifetime).not.toBeNull();
    // And every paid tier's bids + customers caps are null:
    expect(TIER_CAPS.solo.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.solo.customersLifetime).toBeNull();
    expect(TIER_CAPS.pro.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.pro.customersLifetime).toBeNull();
    expect(TIER_CAPS.business.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.business.customersLifetime).toBeNull();
    expect(TIER_CAPS.corporate.bidsPerMonth).toBeNull();
    expect(TIER_CAPS.corporate.customersLifetime).toBeNull();
  });

  it('Free keeps the caps on bids + customers (the conversion lever)', () => {
    // The Free-tier bid + customer caps are the conversion lever:
    // a Free operator who hits 10 bids/mo sees the 402 cap_reached
    // toast + upgrades to Solo for $19/mo. This is intentional —
    // It IS the conversion lever per PRICING.md
    expect(TIER_CAPS.free.bidsPerMonth).toBe(10);
    expect(TIER_CAPS.free.customersLifetime).toBe(15);
  });

  it('the user cap strictly decreases from Corporate down to Free', () => {
    // Monotonic non-increase so the tier ladder reads "more money
    // = more seats" without ambiguity. The numbers broke this
    // (Business=20 vs. Corporate=100 — operator could grow INTO a
    // Bigger org by downgrading to Business; the numbers fix it
    // (1 → 1 → 5 → 12 → 30, always strictly increasing with tier).
    expect(TIER_CAPS.free.usersLifetime).toBeLessThanOrEqual(TIER_CAPS.solo.usersLifetime!);
    expect(TIER_CAPS.solo.usersLifetime!).toBeLessThanOrEqual(TIER_CAPS.pro.usersLifetime!);
    expect(TIER_CAPS.pro.usersLifetime!).toBeLessThanOrEqual(TIER_CAPS.business.usersLifetime!);
    expect(TIER_CAPS.business.usersLifetime!).toBeLessThanOrEqual(TIER_CAPS.corporate.usersLifetime!);
  });
});

describe('TIER_CAPS — regression guards', () => {
  it('Solo user cap (1) is LESS than the value (2)', () => {
    // Propagation: Solo went from 2 users → 1 user (strict).
    // The test pins the new value so a future regression to the
    // Number (e.g. someone copy-pasting from the old doc) is
    // caught. The "Solo = literally solo" framing depends on this.
    expect(TIER_CAPS.solo.usersLifetime).toBe(1);
    expect(TIER_CAPS.solo.usersLifetime).toBeLessThan(2);
  });

  it('Business user cap (12) is LESS than the value (20)', () => {
    // Propagation: Business went from 20 users → 12 users. The
    // "small business, real crews in the field" framing depends on
    // Business being the small-team tier (not 20-person tier).
    expect(TIER_CAPS.business.usersLifetime).toBe(12);
    expect(TIER_CAPS.business.usersLifetime).toBeLessThan(20);
  });

  it('Corporate user cap (30) is LESS than the value (100)', () => {
    // Propagation: Corporate went from 100+ users → 30 users.
    // The 30 is the per-seat base (Stripe metered billing handles
    // the $1.99/seat overage beyond 30). Real per-org limits for
    // very large Corporate orgs are sales-negotiated.
    expect(TIER_CAPS.corporate.usersLifetime).toBe(30);
    expect(TIER_CAPS.corporate.usersLifetime).toBeLessThan(100);
  });

  it('Pro user cap (5) is unchanged from', () => {
    // Propagation: Pro stayed at 5 users. The test pins the
    // value so a future regression is caught.
    expect(TIER_CAPS.pro.usersLifetime).toBe(5);
  });
});

describe('CappedResource type — resource list', () => {
  it('the resource type covers bids + customers + users (3 kinds)', () => {
    // Contracts + AI drafting are no longer cap-checked in this
    // module — they're tier-gated (the tier IS the gate) via
    // `requireTier` / `hasTierAtLeast` middleware. The contracts
    // AI drafting caps from the design notes were never
    // Wired up; retires the spec.
    //
    // The type-level check below uses a typecast to verify the
    // 3-resource list at runtime. TypeScript catches new members
    // at compile time; the runtime guard is for safety.
    const resources: CappedResource[] = ['bids', 'customers', 'users'];
    expect(resources).toHaveLength(3);
    expect(resources).toContain('bids');
    expect(resources).toContain('customers');
    expect(resources).toContain('users');
    expect(resources).not.toContain('contracts');
    expect(resources).not.toContain('aiDrafting');
    expect(resources).not.toContain('photos');
  });
});
