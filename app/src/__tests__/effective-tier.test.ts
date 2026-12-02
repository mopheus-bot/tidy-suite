/**
 * Tests for the v3 free_tier_override mechanism (effectiveTier helper).
 *
 * Per PRICING-DECISION-LOG.md "v3 propagation" (2026-08-18) + the
 * free_tier_override column added in migration 0069. These tests
 * pin the pure-function behavior so the v3 propagation code can
 * be deployed independently of any D1 changes.
 *
 * The DB read helper (getOrgEffectiveTier) is tested separately
 * via the H4 mock-Drizzle pattern in v2-m2-plus-h6-2-*.test.ts
 * (TODO: add when the first caller lands).
 */
import { describe, it, expect } from 'vitest';
import { effectiveTier } from '../lib/auth-middleware';

describe('effectiveTier (v3 free_tier_override)', () => {
  it('returns the natural tier when free_tier_override is null', () => {
    expect(effectiveTier('free', null)).toBe('free');
    expect(effectiveTier('solo', null)).toBe('solo');
    expect(effectiveTier('pro', null)).toBe('pro');
    expect(effectiveTier('business', null)).toBe('business');
    expect(effectiveTier('corporate', null)).toBe('corporate');
  });

  it('returns the override when free_tier_override is set', () => {
    expect(effectiveTier('free', 'business')).toBe('business');
    expect(effectiveTier('solo', 'corporate')).toBe('corporate');
    expect(effectiveTier('business', 'corporate')).toBe('corporate');
    expect(effectiveTier('corporate', 'business')).toBe('business');
  });

  it('falls back to free when natural tier is null/undefined', () => {
    expect(effectiveTier(null, null)).toBe('free');
    expect(effectiveTier(undefined, null)).toBe('free');
  });

  it('falls back to free when both natural and override are null', () => {
    expect(effectiveTier(null, undefined)).toBe('free');
  });

  it('ignores invalid override values (defensive — should not happen due to CHECK constraint)', () => {
    // The migration's CHECK constraint prevents invalid values, but
    // the function is defensive. An invalid override → fall back
    // to the natural tier.
    expect(effectiveTier('business', 'invalid' as any)).toBe('business');
    expect(effectiveTier('free', '' as any)).toBe('free');
  });

  it('ignores invalid natural tier values', () => {
    // Same as above — invalid natural tier → fall back to free.
    expect(effectiveTier('invalid' as any, null)).toBe('free');
  });

  it('returns the override even if it is a demotion (defensive — useful for emergency demote)', () => {
    // a collaborator's case: natural tier is business, override is business.
    // But the function also supports override < natural (e.g. emergency
    // demote a corporate account to business via the override).
    expect(effectiveTier('corporate', 'business')).toBe('business');
    expect(effectiveTier('business', 'free')).toBe('free');
  });

  it('a collaborator scenario: tier=business, free_tier_override=business → business', () => {
    // Per the v3 plan, a collaborator's org is `tier='business'` (no MFA required)
    // + `free_tier_override='business'` (billing bypass).
    expect(effectiveTier('business', 'business')).toBe('business');
  });

  it('Morgan scenario: tier=corporate, free_tier_override=corporate → corporate', () => {
    // Per the v3 plan, the demo org is `tier='corporate'` (MFA required)
    // + `free_tier_override='corporate'` (billing bypass).
    expect(effectiveTier('corporate', 'corporate')).toBe('corporate');
  });
});
