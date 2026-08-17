/**
 * Bid tax model (H7d.10, 2026-08-16).
 *
 * Per DB-HARDEN.md §7.15 + competitive parity with BidGuru / ZenMaid:
 *   Bids carry a proposal-level tax breakdown (`subtotal_cents` +
 *   `tax_cents` + `tax_rate_bps`) that the PDF + customer portal +
 *   operator popup all render. The math is the same as the existing
 *   invoice tax model (basis points, single source of truth on the row).
 *
 * The function in this file is the only place that computes the
 * breakdown. Both the bid create flow and the bid update flow call it.
 * It is pure (no DB, no env) so it can be unit-tested directly.
 */

/** Max sensible tax rate: 100% (10_000 bps). We reject anything higher. */
export const MAX_TAX_RATE_BPS = 10_000;

/**
 * Compute the bid's `subtotal / tax / total` triple.
 *
 * @param lineItemTotalCents Sum of `bidLineItems.totalCents` (the
 *   per-visit subtotal before tax). For a one-time bid this is the
 *   only number; for a recurring bid the per-visit is the same as
 *   the monthly breakdown's pre-tax subtotal.
 * @param taxRateBps Tax rate in basis points (0–10_000). Caller
 *   resolves this from `bid.tax_rate_bps` (the bid's own rate —
 *   bids are self-contained, do NOT re-read from the org on update).
 * @param roundFn Rounding function for the tax math. Defaults to
 *   `Math.round` (banker's rounding off; ties round away from zero,
 *   which is the standard for currency).
 * @returns The three stored cents fields. `totalCents` is always
 *   `subtotalCents + taxCents`.
 */
export function computeBidTotals(
  lineItemTotalCents: number,
  taxRateBps: number,
  roundFn: (n: number) => number = Math.round
): { subtotalCents: number; taxCents: number; totalCents: number } {
  // Defensive: non-integer / negative inputs collapse to 0. The
  // create + update paths already validate, but this helper is
  // the last line of defense and is unit-tested directly.
  const subtotal = Number.isFinite(lineItemTotalCents) && lineItemTotalCents >= 0
    ? Math.trunc(lineItemTotalCents)
    : 0;
  const rateBps = Number.isFinite(taxRateBps) && taxRateBps >= 0 && taxRateBps <= MAX_TAX_RATE_BPS
    ? Math.trunc(taxRateBps)
    : 0;
  const tax = roundFn((subtotal * rateBps) / MAX_TAX_RATE_BPS);
  return {
    subtotalCents: subtotal,
    taxCents: tax,
    totalCents: subtotal + tax,
  };
}

/**
 * Format a basis-point integer as a percentage string for display.
 *   825  -> "8.25%"
 *   0    -> "0%"
 *   100  -> "1%"
 *   1234 -> "12.34%"
 * Renders to 2 decimal places when needed, 0 when not.
 */
export function formatTaxRateBps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0%';
  const pct = bps / 100;
  // Drop trailing zeros: 8.50% -> 8.5%, 8.25% stays 8.25%, 8% stays 8%.
  const fixed = pct.toFixed(2);
  return `${fixed.replace(/\.?0+$/, '')}%`;
}

/**
 * Resolve the initial tax rate (bps) to stamp onto a new bid.
 *
 * Order of resolution (highest precedence first):
 *   1. `overrideTaxRateBps` — if the caller passed an explicit
 *      per-bid rate (e.g. bid-from-where-the-Quick-Edit-already-
 *      set-it). Not currently used by any of the 7 insert sites;
 *      reserved for future flows (clone-with-overrides, etc.).
 *   2. `customer.taxExempt = true` — the bid is for a tax-exempt
 *      customer; return 0. Stamped at create time so the bid is
 *      self-contained.
 *   3. `organizations.defaultTaxRateBps` — the org-wide default.
 *   4. 0 — no org default set; bid carries no tax until the
 *      operator sets one via Quick Edit.
 *
 * Returns the rate to stamp onto the bid + the source label
 * for the audit log / debugging. The label is "override" |
 * "exempt" | "org_default" | "none" — useful when an operator
 * asks "why doesn't this bid have tax on it?" and you can
 * look at the bid row + the customer row + the org row to
 * reconstruct the decision.
 */
export function resolveInitialTaxRateBps(input: {
  overrideTaxRateBps?: number;
  customerTaxExempt?: boolean;
  orgDefaultTaxRateBps?: number;
}): { taxRateBps: number; source: 'override' | 'exempt' | 'org_default' | 'none' } {
  if (typeof input.overrideTaxRateBps === 'number' && input.overrideTaxRateBps >= 0) {
    return { taxRateBps: Math.trunc(input.overrideTaxRateBps), source: 'override' };
  }
  if (input.customerTaxExempt === true) {
    return { taxRateBps: 0, source: 'exempt' };
  }
  if (typeof input.orgDefaultTaxRateBps === 'number' && input.orgDefaultTaxRateBps > 0) {
    return { taxRateBps: Math.trunc(input.orgDefaultTaxRateBps), source: 'org_default' };
  }
  return { taxRateBps: 0, source: 'none' };
}

/**
 * Database lookup: resolve the initial tax rate (bps) to stamp
 * onto a new bid. Reads the org's default + the customer's
 * taxExempt (if customerId is set) and calls resolveInitialTaxRateBps.
 *
 * Used by all 7 bid create sites. One DB read for the org, one
 * DB read for the customer (if customerId is provided). Each
 * read is by primary key, so they're O(1) + cached.
 *
 * `customerId` is optional — when it's null/undefined (a
 * prospect-only bid, e.g. the bid-chat or import flow), the
 * org's default is used directly.
 */
export async function lookupInitialTaxRateBps(
  db: any,
  orgId: string,
  customerId: string | null | undefined,
): Promise<number> {
  const { eq, and } = await import('drizzle-orm');
  const schema = await import('../db/schema');
  // Org default.
  const orgRows = await db
    .select({ defaultTaxRateBps: schema.organizations.defaultTaxRateBps })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const orgDefaultTaxRateBps = orgRows[0]?.defaultTaxRateBps ?? 0;
  // Customer exemption (if applicable).
  let customerTaxExempt: boolean | undefined = undefined;
  if (customerId) {
    const custRows = await db
      .select({ taxExempt: schema.customers.taxExempt })
      .from(schema.customers)
      .where(and(
        eq(schema.customers.id, customerId),
        eq(schema.customers.orgId, orgId),
      ))
      .limit(1);
    customerTaxExempt = custRows[0]?.taxExempt ?? false;
  }
  return resolveInitialTaxRateBps({
    customerTaxExempt,
    orgDefaultTaxRateBps,
  }).taxRateBps;
}
