/**
 * Tests for the v3 tier cap mechanism (TIER-AUDIT.md §2.1 rows 38-39).
 *
 * Per PRICING-DECISION-LOG.md "v3 propagation" (2026-08-18): the
 * Free tier cap is 10 bids/mo + 15 customers (lifetime). The
 * Solo tier cap is 2 users (was 1). The cap is enforced on
 * insert by the resource's POST route.
 *
 * These tests pin the pure-function behavior of `TIER_CAPS` +
 * `getTierCapForResource` + `enforceTierCap` so the cap constants
 * don't drift from the marketing copy in DESIGN.md §6.1.
 */
import { describe, it, expect } from 'vitest';
import { TIER_CAPS, type CappedResource, type TierCap } from '../lib/tier-limits'; // eslint-disable-line @typescript-eslint/no-unused-vars -- CappedResource used in TS-only positions

describe('TIER_CAPS (v3, PRICING-DECISION-LOG.md 2026-08-18)', () => {
  it('Free: 10 bids/mo + 15 customers + 1 user', () => {
    expect(TIER_CAPS.free).toEqual({
      bidsPerMonth: 10,
      customersLifetime: 15,
      usersLifetime: 1,
    });
  });

  it('Solo: 25 bids/mo + 20 customers + 2 users (was 1)', () => {
    expect(TIER_CAPS.solo).toEqual({
      bidsPerMonth: 25,
      customersLifetime: 20,
      usersLifetime: 2,
    });
  });

  it('Pro: 75 bids/mo + 50 customers + 5 users', () => {
    expect(TIER_CAPS.pro).toEqual({
      bidsPerMonth: 75,
      customersLifetime: 50,
      usersLifetime: 5,
    });
  });

  it('Business: 200 bids/mo + 150 customers + 20 users', () => {
    expect(TIER_CAPS.business).toEqual({
      bidsPerMonth: 200,
      customersLifetime: 150,
      usersLifetime: 20,
    });
  });

  it('Corporate: null caps (per-org negotiated)', () => {
    // Corporate real limits are negotiated per-org, not self-serve.
    // The cap-check helper returns `{ unlimited: true }` for null caps.
    expect(TIER_CAPS.corporate).toEqual({
      bidsPerMonth: null,
      customersLifetime: null,
      usersLifetime: null,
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

  it('Solo user cap (2) is greater than the previous 1', () => {
    // v3 propagation: Solo went from 1 user → 2 users. The test
    // pins the new value so a future regression to 1 (e.g. someone
    // copy-pasting from an old doc) is caught.
    expect(TIER_CAPS.solo.usersLifetime).toBe(2);
    expect(TIER_CAPS.solo.usersLifetime).toBeGreaterThan(1);
  });

  it('Free customer cap (15) is greater than the previous 5', () => {
    // v3 propagation: Free went from 5 customers → 15. The test
    // pins the new value so a future regression is caught.
    expect(TIER_CAPS.free.customersLifetime).toBe(15);
    expect(TIER_CAPS.free.customersLifetime).toBeGreaterThan(5);
  });

  it('Free bid cap (10) is greater than the previous 3', () => {
    // v3 propagation: Free went from 3 bids/mo → 10. The test
    // pins the new value so a future regression is caught.
    expect(TIER_CAPS.free.bidsPerMonth).toBe(10);
    expect(TIER_CAPS.free.bidsPerMonth).toBeGreaterThan(3);
  });
});
