/**
 * v2 M2+ H7d.10 (2026-08-16) — bid tax model, surface source-reads.
 *
 * Per DB-HARDEN.md §7.15 (H7d.10, locked 2026-08-16):
 *   Bids currently only carry `total_cents`. The proposal PDF +
 *   the customer portal bid detail page show a single grand
 *   total. Bidders need the subtotal + tax + total breakdown to
 *   be competitive with BidGuru / ZenMaid, which both show tax
 *   on the proposal (not just on the invoice).
 *
 *   The pure-function tests for `computeBidTotals` +
 *   `formatTaxRateBps` live in
 *   `v2-m2-plus-h7d10-bid-tax.test.ts`. This file covers the
 *   surfaces (the source-read assertions):
 *     - Migration 0055: ALTERs the bids + organizations tables
 *       with the 4 new columns (subtotal_cents, tax_cents,
 *       tax_rate_bps on bids; default_tax_rate_bps on orgs).
 *     - PDF (lib/pdf.ts): renders "Subtotal / Tax (X%)" rows
 *       above the big italic total when taxCents > 0.
 *     - Customer portal bid detail (routes/portal.ts): shows
 *       the same breakdown on the /portal/bids/:id page.
 *     - Operator-side bid detail Quick Edit
 *       (routes/app-bid-detail.ts): the form has the new
 *       "Tax rate" field, and the JS submit sends taxRateBps
 *       on save.
 *     - Org settings (routes/app-org-settings.ts): the
 *       "Default tax rate" field renders in the owner form.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_DIR = join(import.meta.dirname, '..', '..');
const MIGRATION_0055 = readFileSync(
  join(APP_DIR, 'migrations/0055_bid_tax.sql'),
  'utf-8'
);
const PDF_TS = readFileSync(join(APP_DIR, 'src/lib/pdf.ts'), 'utf-8');
const PORTAL_TS = readFileSync(join(APP_DIR, 'src/routes/portal.ts'), 'utf-8');
const APP_BID_DETAIL = readFileSync(
  join(APP_DIR, 'src/routes/app-bid-detail.ts'),
  'utf-8'
);
const APP_ORG_SETTINGS = readFileSync(
  join(APP_DIR, 'src/routes/app-org-settings.ts'),
  'utf-8'
);
const SCHEMA_TS = readFileSync(join(APP_DIR, 'src/db/schema.ts'), 'utf-8');
const ORGS_TS = readFileSync(join(APP_DIR, 'src/routes/orgs.ts'), 'utf-8');

// ============================================================================
// §1. Migration 0055 + Drizzle schema
// ============================================================================

describe('v2 M2+ H7d.10 — migration 0055 (4 new columns)', () => {
  it('adds subtotal_cents to bids', () => {
    expect(MIGRATION_0055).toMatch(/ALTER TABLE bids/);
    expect(MIGRATION_0055).toMatch(/subtotal_cents\s+INTEGER NOT NULL DEFAULT 0/);
  });

  it('adds tax_cents to bids', () => {
    expect(MIGRATION_0055).toMatch(/tax_cents\s+INTEGER NOT NULL DEFAULT 0/);
  });

  it('adds tax_rate_bps to bids', () => {
    expect(MIGRATION_0055).toMatch(/tax_rate_bps\s+INTEGER NOT NULL DEFAULT 0/);
  });

  it('adds default_tax_rate_bps to organizations', () => {
    expect(MIGRATION_0055).toMatch(/ALTER TABLE organizations/);
    expect(MIGRATION_0055).toMatch(/default_tax_rate_bps\s+INTEGER NOT NULL DEFAULT 0/);
  });
});

describe('v2 M2+ H7d.10 — Drizzle schema mirrors migration', () => {
  it('bids has subtotalCents + taxCents + taxRateBps columns', () => {
    // Find the bids table block (between the next exports).
    const bidsBlock = SCHEMA_TS.split("export const bids = sqliteTable(")[1]?.split("export const ")[0] ?? '';
    expect(bidsBlock).toMatch(/subtotalCents:\s*integer\('subtotal_cents'\)/);
    expect(bidsBlock).toMatch(/taxCents:\s*integer\('tax_cents'\)/);
    expect(bidsBlock).toMatch(/taxRateBps:\s*integer\('tax_rate_bps'\)/);
  });

  it('organizations has defaultTaxRateBps column', () => {
    const orgsBlock = SCHEMA_TS.split("export const organizations = sqliteTable(")[1]?.split("export const ")[0] ?? '';
    expect(orgsBlock).toMatch(/defaultTaxRateBps:\s*integer\('default_tax_rate_bps'\)/);
  });
});

// ============================================================================
// §2. PDF generator (lib/pdf.ts) — subtotal + tax rows
// ============================================================================

describe('v2 M2+ H7d.10 — PDF generator shows the tax breakdown', () => {
  it('BidProposalInput accepts the optional taxCents + taxRateBps fields', () => {
    // The interface is the type-level extension point.
    expect(PDF_TS).toMatch(/export interface BidProposalInput/);
    // The 2 new fields are optional (default 0) — historical
    // bids without a tax should still render without a tax row.
    expect(PDF_TS).toMatch(/taxCents\?:\s*number/);
    expect(PDF_TS).toMatch(/taxRateBps\?:\s*number/);
  });

  it('renders the "Subtotal" + "Tax (X%)" rows above the big italic total', () => {
    // The renderer draws the 2 small rows when input.taxCents > 0
    // (the `hasTaxRow` branch). The labels are the same shape as
    // the portal: "Subtotal" / "Tax (X%)".
    expect(PDF_TS).toMatch(/hasTaxRow\s*=\s*taxCentsRender\s*>\s*0/);
    expect(PDF_TS).toMatch(/page\.drawText\('Subtotal'/);
    expect(PDF_TS).toMatch(/page\.drawText\(`Tax \(\$\{taxPct\}\)`/);
  });

  it('the big italic "Total / month" amount is the grand total (subtotal + tax)', () => {
    // The label changed from "Monthly Total" to "Total / month"
    // (H7d.10) so the breakdown + total stack read coherently.
    expect(PDF_TS).toMatch(/page\.drawText\('Total \/ month'/);
    // The grand-total number is unchanged: still the monthlyCents
    // (which is the full total including tax).
    expect(PDF_TS).toMatch(/const totalText = formatCents\(monthlyCents\)/);
  });
});

// ============================================================================
// §3. Customer portal bid detail (routes/portal.ts) — breakdown
// ============================================================================

describe('v2 M2+ H7d.10 — customer portal bid detail shows the breakdown', () => {
  it('renders the Subtotal + Tax (X%) rows when taxCents > 0', () => {
    // The portal bid detail page (GET /portal/bids/:id) shows
    // the breakdown rows above the existing "Total" row. The
    // conditional ensures historical bids (taxCents=0) don't.
    expect(PORTAL_TS).toMatch(/bid\.taxCents\s*>\s*0/);
    expect(PORTAL_TS).toMatch(/Subtotal<\/span><span>\$\{escapeHtml\(formatCents\(bid\.subtotalCents\)\)\}/);
    expect(PORTAL_TS).toMatch(/Tax \(\$\{escapeHtml\(formatTaxRateBps\(bid\.taxRateBps\)\)\}\)/);
  });

  it('still shows the grand-total row (always present)', () => {
    // Backward-compat: the existing "Total" row is unchanged.
    // The breakdown is additive, not replacing.
    expect(PORTAL_TS).toMatch(/bid-detail-total-row bid-detail-total-grand/);
  });

  it('getBidForCustomer (lib/portal-messages.ts) returns the tax fields', () => {
    // The portal helper that powers the page selects + returns
    // the new columns. Otherwise the route's `bid.taxCents`
    // access would be `undefined` at runtime.
    const PORTAL_MESSAGES = readFileSync(
      join(APP_DIR, 'src/lib/portal-messages.ts'),
      'utf-8'
    );
    expect(PORTAL_MESSAGES).toMatch(/subtotalCents:\s*schema\.bids\.subtotalCents/);
    expect(PORTAL_MESSAGES).toMatch(/taxCents:\s*schema\.bids\.taxCents/);
    expect(PORTAL_MESSAGES).toMatch(/taxRateBps:\s*schema\.bids\.taxRateBps/);
  });
});

// ============================================================================
// §4. Operator-side bid detail Quick Edit (routes/app-bid-detail.ts)
// ============================================================================

describe('v2 M2+ H7d.10 — bid detail Quick Edit has the tax rate field', () => {
  it('the Quick Edit form has a "Tax rate" input (0-100 percentage)', () => {
    // The input sits in the right column of the Quick Edit
    // grid (next to "PDF sub-line details"). It's a number
    // input in percent units (the API takes basis points).
    expect(APP_BID_DETAIL).toMatch(/id="qe-tax-rate"/);
    expect(APP_BID_DETAIL).toMatch(/name="taxRate"/);
    expect(APP_BID_DETAIL).toMatch(/type="number" min="0" max="100" step="0\.01"/);
  });

  it('the Quick Edit JS submit sends taxRateBps on save', () => {
    // Convert percentage → basis points (Math.round(percent * 100))
    // before sending. The server validates the basis points range.
    expect(APP_BID_DETAIL).toMatch(/var taxRatePct = parseFloat/);
    expect(APP_BID_DETAIL).toMatch(/var taxRateBps = Math\.round\(taxRatePct \* 100\)/);
    expect(APP_BID_DETAIL).toMatch(/taxRateBps:\s*taxRateBps/);
  });

  it('the "Per visit" card on the detail page shows the breakdown when taxCents > 0', () => {
    // Operator-facing display: the per-visit card shows the
    // 2-line subtotal + tax breakdown. Hidden for historical bids.
    expect(APP_BID_DETAIL).toMatch(/bid\.taxCents\s*>\s*0/);
    expect(APP_BID_DETAIL).toMatch(/Subtotal<\/span><span class="mono">\$\{formatCentsServer\(bid\.subtotalCents\)\}/);
  });
});

// ============================================================================
// §5. Org settings (routes/app-org-settings.ts) — default tax rate
// ============================================================================

describe('v2 M2+ H7d.10 — org settings has the default tax rate field', () => {
  it('the owner form has a "Default tax rate" input', () => {
    expect(APP_ORG_SETTINGS).toMatch(/id="f-default-tax-rate"/);
    expect(APP_ORG_SETTINGS).toMatch(/name="defaultTaxRate"/);
  });

  it('the PATCH /api/orgs/:id route validates defaultTaxRateBps', () => {
    // The owner-only PATCH endpoint accepts the new field with
    // a 0-10000 (0%-100%) range. Same shape as the bid-side field.
    expect(ORGS_TS).toMatch(/body\.defaultTaxRateBps/);
    expect(ORGS_TS).toMatch(/defaultTaxRateBps must be an integer in \[0, 10000\]/);
  });
});
