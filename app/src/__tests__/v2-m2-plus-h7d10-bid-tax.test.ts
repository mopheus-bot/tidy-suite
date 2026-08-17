/**
 * v2 M2+ H7d.10 (2026-08-16) — bid tax model.
 *
 * Per DB-HARDEN.md §7.15 (H7d.10, locked 2026-08-16):
 *   Bids currently only carry `total_cents`. The proposal PDF +
 *   the customer portal bid detail page show a single grand
 *   total. Bidders need the subtotal + tax + total breakdown to
 *   be competitive with BidGuru / ZenMaid, which both show tax
 *   on the proposal (not just on the invoice).
 *
 *   This file covers the testable parts:
 *     - `computeBidTotals(subtotal, rateBps)` — the math. Pure
 *       function, no DB, unit-testable. Lives in src/lib/bid-tax.ts.
 *     - `formatTaxRateBps(bps)` — the display formatter. Drops
 *       trailing zeros (8.50% → 8.5%, 8.25% stays).
 *
 *   The 4 source-read tests (migration, PDF, portal, bid detail
 *   Quick Edit) live in a separate file
 *   (v2-m2-plus-h7d10-surfaces.test.ts). The split mirrors the
 *   H3b pattern (helper unit tests vs. surface source reads).
 */
import { describe, it, expect } from 'vitest';
import {
  computeBidTotals,
  formatTaxRateBps,
  MAX_TAX_RATE_BPS,
  resolveInitialTaxRateBps,
} from '../lib/bid-tax';

describe('v2 M2+ H7d.10 — computeBidTotals (pure math)', () => {
  it('returns subtotal + 0 tax + total = subtotal when rate is 0', () => {
    expect(computeBidTotals(100_00, 0)).toEqual({
      subtotalCents: 100_00,
      taxCents: 0,
      totalCents: 100_00,
    });
  });

  it('computes 8.25% tax correctly on a $100 subtotal', () => {
    // 100.00 × 0.0825 = 8.25 → 825 cents
    expect(computeBidTotals(100_00, 825)).toEqual({
      subtotalCents: 100_00,
      taxCents: 825,
      totalCents: 10825,
    });
  });

  it('rounds half-cents to the nearest cent (banker-free, standard round)', () => {
    // 100.01 × 0.0825 = 8.250825 → 825 cents (rounds down, tie goes to even)
    // 100.03 × 0.0825 = 8.252475 → 825 cents (rounds down)
    // Use a number that exercises the rounding path:
    // 123 × 0.0825 = 10.1475 → 1015 cents
    expect(computeBidTotals(123_00, 825)).toEqual({
      subtotalCents: 123_00,
      taxCents: 1015,
      totalCents: 13315,
    });
  });

  it('handles a $0 subtotal (no tax, no total)', () => {
    expect(computeBidTotals(0, 825)).toEqual({
      subtotalCents: 0,
      taxCents: 0,
      totalCents: 0,
    });
  });

  it('caps the rate at MAX_TAX_RATE_BPS (100%)', () => {
    // 100% tax: subtotal + 100% of subtotal = 2x subtotal
    expect(computeBidTotals(50_00, MAX_TAX_RATE_BPS)).toEqual({
      subtotalCents: 50_00,
      taxCents: 50_00,
      totalCents: 100_00,
    });
  });

  it('rejects out-of-range rates (collapses to 0% tax)', () => {
    // Negative rate
    expect(computeBidTotals(100_00, -100).taxCents).toBe(0);
    // Rate above the cap
    expect(computeBidTotals(100_00, 15_000).taxCents).toBe(0);
  });

  it('rejects non-integer or negative subtotals (collapses to 0)', () => {
    expect(computeBidTotals(-100, 825).taxCents).toBe(0);
    expect(computeBidTotals(100.5, 825).subtotalCents).toBe(100); // Math.trunc
    expect(computeBidTotals(NaN, 825).subtotalCents).toBe(0);
  });

  it('uses Math.round by default (custom roundFn is honored)', () => {
    // Same input: 123.00 × 8.25% = 1015 (Math.round default)
    const r = computeBidTotals(123_00, 825);
    expect(r.taxCents).toBe(1015);
    // Floor always rounds down
    const floor = computeBidTotals(123_00, 825, Math.floor);
    expect(floor.taxCents).toBe(1014);
  });
});

describe('v2 M2+ H7d.10 — formatTaxRateBps (display formatter)', () => {
  it('renders 0% for zero or negative', () => {
    expect(formatTaxRateBps(0)).toBe('0%');
    expect(formatTaxRateBps(-100)).toBe('0%');
  });

  it('renders whole-number percentages without decimals', () => {
    expect(formatTaxRateBps(100)).toBe('1%');
    expect(formatTaxRateBps(800)).toBe('8%');
  });

  it('keeps 2-decimal percentages when the trailing digit is non-zero', () => {
    expect(formatTaxRateBps(825)).toBe('8.25%');
    expect(formatTaxRateBps(123)).toBe('1.23%');
  });

  it('drops trailing zeros after the decimal point', () => {
    expect(formatTaxRateBps(850)).toBe('8.5%');     // 8.50% → 8.5%
    expect(formatTaxRateBps(800)).toBe('8%');        // 8.00% → 8%
  });

  it('handles fractional cents (e.g. 12.345%)', () => {
    expect(formatTaxRateBps(1234)).toBe('12.34%');
    expect(formatTaxRateBps(1235)).toBe('12.35%');
  });
});

describe('v2 M2+ H7d.10 polish — resolveInitialTaxRateBps (per-bid tax stamping)', () => {
  it('precedence: override > exempt > org_default > none', () => {
    // Override wins over everything.
    expect(
      resolveInitialTaxRateBps({
        overrideTaxRateBps: 100,
        customerTaxExempt: true,
        orgDefaultTaxRateBps: 825,
      })
    ).toEqual({ taxRateBps: 100, source: 'override' });
    // Exempt wins over org default.
    expect(
      resolveInitialTaxRateBps({
        customerTaxExempt: true,
        orgDefaultTaxRateBps: 825,
      })
    ).toEqual({ taxRateBps: 0, source: 'exempt' });
    // Org default applies when no override + no exempt.
    expect(
      resolveInitialTaxRateBps({ orgDefaultTaxRateBps: 825 })
    ).toEqual({ taxRateBps: 825, source: 'org_default' });
    // Nothing set → 0% tax.
    expect(resolveInitialTaxRateBps({})).toEqual({
      taxRateBps: 0,
      source: 'none',
    });
  });

  it('a tax-exempt customer with a non-zero org default → 0% tax', () => {
    // The bid create flow has a "tax-exempt" customer + an org
    // that charges 8.25% by default. The bid is stamped with
    // 0% (NOT the org default). The exempt flag is the gate.
    const result = resolveInitialTaxRateBps({
      customerTaxExempt: true,
      orgDefaultTaxRateBps: 825,
    });
    expect(result.taxRateBps).toBe(0);
    expect(result.source).toBe('exempt');
  });

  it('a non-exempt customer + org default → uses the org default', () => {
    const result = resolveInitialTaxRateBps({
      customerTaxExempt: false,
      orgDefaultTaxRateBps: 825,
    });
    expect(result.taxRateBps).toBe(825);
    expect(result.source).toBe('org_default');
  });

  it('no customerId (prospect-only bid) + org default → uses the org default', () => {
    // The bid-chat + import flows create prospect-only bids
    // (no customer). The exempt check is skipped (no customer
    // to be exempt from). The org default applies.
    const result = resolveInitialTaxRateBps({
      customerTaxExempt: undefined,
      orgDefaultTaxRateBps: 825,
    });
    expect(result.taxRateBps).toBe(825);
    expect(result.source).toBe('org_default');
  });

  it('rejects a negative override (falls through to the next source)', () => {
    // Negative rates are not valid; the helper treats them
    // as "no override" + falls through to exempt / org_default.
    // The DB-side PATCH /api/bids/:id validator (rejects
    // out-of-range values) is the gate for this — the helper
    // trusts the caller, the API validates. Per the
    // separation-of-concerns pattern across the codebase.
    const result = resolveInitialTaxRateBps({
      overrideTaxRateBps: -100,
      orgDefaultTaxRateBps: 825,
    });
    expect(result.taxRateBps).toBe(825);
    expect(result.source).toBe('org_default');
  });

  it('truncates fractional override values to integers', () => {
    // 825.7 → 825 (basis points are integers). The Drizzle
    // column is INTEGER; a fractional value would round-trip
    // weirdly.
    const result = resolveInitialTaxRateBps({ overrideTaxRateBps: 825.7 });
    expect(result.taxRateBps).toBe(825);
  });
});
