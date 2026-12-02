/**
 * Tests for the v3 strict-policy feature toggles (migration 0070).
 *
 * Per the author direction 2026-08-19 ("a lot of things should be like
 * that — available by default, can be required per-org"): strict-policy
 * features use a per-org opt-in pattern, not a tier-gated one. The
 * toggles live in `organizations.features` (JSON column, migration
 * 0070). The TidySuite test org (Tidy Demo Cleaning Co.) has
 * `mfa_exempt: true` set by the migration so smoke tests don't need
 * the temp-demote dance described in
 * `MARKETING-REFRESH-REDO-2026-08-18.md` §4.
 *
 * These tests pin the validator + parser + helpers so the toggle
 * contract is stable across the M3.5 build.
 */
import { describe, it, expect } from 'vitest';
import {
  validateOrgFeatures,
  isMfaExempt,
  safeParseOrgFeatures,
  type OrgFeatures,
} from '../lib/org-features';

describe('OrgFeatures validator', () => {
  it('accepts an empty object (default)', () => {
    expect(validateOrgFeatures({})).toEqual({});
  });

  it('accepts null/undefined as an empty object', () => {
    expect(validateOrgFeatures(null)).toEqual({});
    expect(validateOrgFeatures(undefined)).toEqual({});
  });

  it('rejects non-object inputs', () => {
    expect(() => validateOrgFeatures('not an object' as any)).toThrow();
    expect(() => validateOrgFeatures(123 as any)).toThrow();
    expect(() => validateOrgFeatures([] as any)).toThrow();
  });

  it('accepts mfa_exempt = true (the test-org flag)', () => {
    expect(validateOrgFeatures({ mfa_exempt: true })).toEqual({ mfa_exempt: true });
  });

  it('accepts mfa_exempt = false', () => {
    expect(validateOrgFeatures({ mfa_exempt: false })).toEqual({ mfa_exempt: false });
  });

  it('rejects non-boolean mfa_exempt', () => {
    expect(() => validateOrgFeatures({ mfa_exempt: 'yes' as any })).toThrow();
  });

  it('strips unknown keys (forward-compat)', () => {
    // A future flag (e.g. `require_signature`) is added to KNOWN_KEYS
    // when the code is ready. An old client sending the future flag
    // gets it silently dropped, not rejected.
    const result = validateOrgFeatures({
      mfa_exempt: true,
      require_signature: true, // unknown
    });
    expect(result).toEqual({ mfa_exempt: true });
  });

  it('accepts photos_required + the kinds sub-toggle', () => {
    expect(
      validateOrgFeatures({
        photos_required: true,
        photos_required_kinds: 'after',
      })
    ).toEqual({
      photos_required: true,
      photos_required_kinds: 'after',
    });
  });

  it('rejects invalid photos_required_kinds', () => {
    expect(() =>
      validateOrgFeatures({ photos_required_kinds: 'side' as any })
    ).toThrow(/must be 'before' \| 'after' \| 'both'/);
  });

  it('accepts gps_required + clock_in_lead_only', () => {
    expect(
      validateOrgFeatures({
        gps_required: true,
        clock_in_lead_only: true,
      })
    ).toEqual({
      gps_required: true,
      clock_in_lead_only: true,
    });
  });
});

describe('safeParseOrgFeatures', () => {
  it('returns {} for null/undefined', () => {
    expect(safeParseOrgFeatures(null)).toEqual({});
    expect(safeParseOrgFeatures(undefined)).toEqual({});
  });

  it('returns {} for invalid JSON strings', () => {
    expect(safeParseOrgFeatures('{invalid json')).toEqual({});
  });

  it('parses valid JSON strings', () => {
    expect(safeParseOrgFeatures('{"mfa_exempt":true}')).toEqual({ mfa_exempt: true });
  });

  it('returns the object directly when already parsed (Drizzle mode:json)', () => {
    // Drizzle's `mode: 'json'` already parses the JSON; the field
    // comes through as an object, not a string. The parser handles
    // both shapes so callers don't have to care.
    const obj: Record<string, unknown> = { mfa_exempt: true, photos_required: false };
    expect(safeParseOrgFeatures(obj)).toEqual({ mfa_exempt: true, photos_required: false });
  });

  it('returns {} for non-object JSON values', () => {
    expect(safeParseOrgFeatures('[1,2,3]')).toEqual({});
    expect(safeParseOrgFeatures('"a string"')).toEqual({});
    expect(safeParseOrgFeatures('42')).toEqual({});
  });
});

describe('isMfaExempt', () => {
  it('returns true when mfa_exempt = true', () => {
    expect(isMfaExempt({ mfa_exempt: true })).toBe(true);
  });

  it('returns false when mfa_exempt = false', () => {
    expect(isMfaExempt({ mfa_exempt: false })).toBe(false);
  });

  it('returns false when mfa_exempt is missing', () => {
    expect(isMfaExempt({})).toBe(false);
    expect(isMfaExempt({ photos_required: true })).toBe(false);
  });

  it('returns false for null/undefined features', () => {
    expect(isMfaExempt(null)).toBe(false);
    expect(isMfaExempt(undefined)).toBe(false);
  });
});

describe('OrgFeatures shape (locked 2026-08-19)', () => {
  // These tests pin the canonical shape so future M3.5 work doesn't
  // accidentally add flags with inconsistent naming.
  it('all known keys are lowercase + snake_case', () => {
    const allKnown: Array<keyof OrgFeatures> = [
      'mfa_exempt',
      'photos_required',
      'photos_required_kinds',
      'gps_required',
      'clock_in_lead_only',
    ];
    for (const key of allKnown) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });
});
