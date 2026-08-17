/**
 * v2 M2+ H6.4 (2026-08-17) — source-read test for the bid-signature
 * route's customer/prospect lookups.
 *
 * Per DB-HARDEN.md §6.9 (H6.4 polish note): the
 * `POST /api/bids/:id/send-for-signature` route resolves the
 * DocuSeal recipient by looking up the bid's customerId or
 * prospectId. The bid is already org-scoped (line 76, the gate
 * query), so the customer/prospect is by definition in the same
 * org — but the canonical Tidy pattern is "every query is
 * org-scoped, not just the gate query." H6.4 added the explicit
 * `eq(.orgId, org.id)` to both lookups.
 *
 * This test locks the pattern in place so a future refactor that
 * drops the explicit filter fails the build. The H6.2 per-table
 * source-read test (`v2-m2-plus-h6-2-per-table-isolation.test.ts`)
 * already covers the per-table scoping; this is a route-level
 * invariant that's specific to the bid-signature surface.
 *
 * Pattern: grep the route file for both lookups + assert each
 * includes `eq(schema.X.orgId, org.id)`. If a future refactor
 * drops the orgId from one of the lookups, this test fails.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROUTE_PATH = resolve(__dirname, '../routes/bid-signature.ts');

describe('H6.4 — bid-signature customer/prospect lookups are org-scoped', () => {
  const src = readFileSync(ROUTE_PATH, 'utf-8');

  it('the customer lookup applies eq(schema.customers.orgId, org.id)', () => {
    // The customer lookup is the .from(schema.customers) block
    // immediately after the bid.orgId gate. We assert the .where()
    // chains BOTH the customerId eq AND the orgId eq.
    const customerBlock = src.match(
      /\.from\(schema\.customers\)\s*\n\s*\.where\(([\s\S]*?)\)\s*\n\s*\.limit\(1\)/,
    );
    expect(customerBlock, 'customer lookup block not found in bid-signature.ts').not.toBeNull();
    const whereClause = customerBlock![1]!;
    expect(whereClause).toMatch(/eq\(schema\.customers\.id,\s*bid\.customerId\)/);
    expect(whereClause).toMatch(/eq\(schema\.customers\.orgId,\s*org\.id\)/);
  });

  it('the prospect lookup applies eq(schema.prospects.orgId, org.id)', () => {
    const prospectBlock = src.match(
      /\.from\(schema\.prospects\)\s*\n\s*\.where\(([\s\S]*?)\)\s*\n\s*\.limit\(1\)/,
    );
    expect(prospectBlock, 'prospect lookup block not found in bid-signature.ts').not.toBeNull();
    const whereClause = prospectBlock![1]!;
    expect(whereClause).toMatch(/eq\(schema\.prospects\.id,\s*bid\.prospectId\)/);
    expect(whereClause).toMatch(/eq\(schema\.prospects\.orgId,\s*org\.id\)/);
  });

  it('the bid gate (line 76) is still org-scoped (regression guard)', () => {
    // The gate query: db.select(...).from(schema.bids).where(and(eq(bids.id, bidId), eq(bids.orgId, org.id)))
    const bidBlock = src.match(
      /\.from\(schema\.bids\)\s*\n\s*\.where\(([\s\S]*?)\)\s*\n\s*\.limit\(1\)/,
    );
    expect(bidBlock, 'bid gate block not found in bid-signature.ts').not.toBeNull();
    const whereClause = bidBlock![1]!;
    expect(whereClause).toMatch(/eq\(schema\.bids\.id,\s*bidId\)/);
    expect(whereClause).toMatch(/eq\(schema\.bids\.orgId,\s*org\.id\)/);
  });
});
