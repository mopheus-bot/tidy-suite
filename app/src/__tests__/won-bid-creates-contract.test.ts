/**
 * Tests for — auto-create a contract from the won bid
 * in convertProspectToCustomer (2026-08-15).
 *
 * Per the design notes (locked 2026-08-14, + +): when
 * a bid transitions to 'won' and auto-converts the prospect, a
 * `contracts` row is created from the bid:
 * Start_date = now
 * End_date = NULL (open-ended)
 *   - status = 'active'
 *   - line_items = JSON snapshot of the bid's line items
 *   - source_bid_id = the winning bid
 *   - source_contract_id = NULL (this is the original contract, not
 *     a renewal of an earlier one)
 *
 * The new step is gated to the `wonBidId` case (the auto-convert
 * path from PATCH /api/bids/:id/status). The manual convert path
 * (POST /api/prospects/:id/convert without a specific bid) does
 * NOT create a contract — operators create contracts manually via
 * the contracts page in that flow.
 *
 * This test file covers:
 *   - The new step 2a in the helper (source-read)
 *   - The new `wonBidId` option on the options type
 *   - The new `createdContractIds` field on the result type
 *   - The bids.ts caller passes `wonBidId: prev.id` on the
 *     auto-convert path
 *   - The schema has all the columns the helper writes to
 *
 * Why source-read tests: the helper body is a function call
 * (TypeScript), not a SQL migration. Source-read tests catch
 * regressions that would otherwise only surface as a runtime bug
 * (e.g. "no contract created on bid won") in a real browser.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PROSPECT_CONVERSION = join(__dirname, '..', 'lib', 'prospect-conversion.ts');
const BIDS_ROUTE = join(__dirname, '..', 'routes', 'bids.ts');
const SCHEMA = join(__dirname, '..', 'db', 'schema.ts');
const CONTRACT_RENEWAL = join(__dirname, '..', 'lib', 'contract-renewal.ts');

function readFile(p: string): string {
  return readFileSync(p, 'utf8');
}

describe('ConvertProspectToCustomer auto-creates a contract', () => {
  const src = readFile(PROSPECT_CONVERSION);

  it('adds a `wonBidId` option to ConvertProspectOptions', () => {
    // The new option is the trigger for the contract auto-create.
    // It's optional — when omitted (the manual convert path), no
    // contract is created.
    expect(src).toMatch(/wonBidId\?:\s*string/);
  });

  it('adds a `createdContractIds` field to ConvertProspectResult', () => {
    // The result includes the new contract IDs so the route
    // handler can log them (and a future UI can show "this bid
    // birthed a contract — view it here").
    expect(src).toMatch(/createdContractIds:\s*string\[\]/);
  });

  it('inserts a new contracts row in step 2a (auto-create from won bid)', () => {
    // The new step sits between bid re-pointing (step 2) and the
    // building re-point (step 3). It runs only when options.wonBidId
    // is set.
    expect(src).toMatch(
      /if \(options\.wonBidId\) \{[\s\S]*?await db\.insert\(schema\.contracts\)\.values\(/
    );
  });

  it('validates the wonBidId is in the same org (security)', () => {
    // A bid from a different org should silently skip the contract
    // creation (the prospect's other bids may have been re-pointed
    // to the customer, but the contract is gated to the specific
    // bid that triggered the conversion).
    expect(src).toMatch(
      /and\(\s*eq\(schema\.bids\.id, options\.wonBidId\),\s*eq\(schema\.bids\.orgId, orgId\)\s*\)/
    );
  });

  it('snapshots the bid\'s line_items as JSON in the contracts table', () => {
    // The contract holds a frozen historical record of the bid's
    // line items. If the bid's line items are edited later, the
    // contract's snapshot stays intact.
    expect(src).toMatch(/from\(schema\.bidLineItems\)/);
    expect(src).toMatch(/JSON\.stringify\(lineItemRows\)/);
  });

  it('Sets start_date to now', () => {
    // The bid was won "now", so the contract starts "now" by
    // default. The user can edit the start date in the contract
    // detail popup.
    expect(src).toMatch(/startDate:\s*now/);
  });

  it('Sets end_date to NULL (open-ended)', () => {
    // The "Expiring in 30d" stat on the contracts page correctly
    // skips open-ended contracts.
    expect(src).toMatch(/endDate:\s*null/);
  });

  it('sets status to "active" and clears renewal flags', () => {
    // The contract is born in the active state. The renewal flags
    // default to 0 (the operator toggles them later).
    expect(src).toMatch(/status:\s*'active'/);
    expect(src).toMatch(/renewalFlag:\s*0/);
    expect(src).toMatch(/autoRenew:\s*0/);
  });

  it('Points the new contract back at the source bid (lineage)', () => {
    // The lineage chain is `won bid → contract → renewal bid → new
    // contract`. The new contract's source_bid_id points at the
    // bid that birthed it.
    expect(src).toMatch(/sourceBidId:\s*sourceBid\.id/);
  });

  it('sets source_contract_id to NULL (this is the ORIGINAL contract, not a renewal)', () => {
    // The renewal lineage (bids.source_contract_id +
    // contracts.source_contract_id) lights up LATER when the
    // operator clicks "Generate renewal proposal" on this
    // contract's popup. The first contract in a chain has
    // source_contract_id = NULL.
    expect(src).toMatch(/sourceContractId:\s*null/);
  });

  it('Names the contract after the source bid (default)', () => {
    // The contract's name defaults to the bid's title. The user
    // can edit the name in the contract detail popup.
    expect(src).toMatch(/name:\s*sourceBid\.title/);
  });

  it('does NOT create a contract when wonBidId is not provided (manual convert path)', () => {
    // The manual convert path (POST /api/prospects/:id/convert
    // without a specific bid) is gated by `if (options.wonBidId)`.
    // Operators create contracts manually via the contracts page
    // in that flow.
    expect(src).toMatch(/if \(options\.wonBidId\)/);
  });

  it('logs the contract-creation count in the customer_created event metadata', () => {
    // The trial health score (and future BI) can count
    // "conversions that birthed a contract" separately from
    // "conversions that stayed as a bare customer".
    expect(src).toMatch(/createdContractIds:\s*createdContractIds\.length/);
  });
});

describe('Bids.ts caller passes wonBidId on the auto-convert path', () => {
  const src = readFile(BIDS_ROUTE);

  it('the auto-convert callsite passes { wonBidId: prev.id }', () => {
    // The PATCH /api/bids/:id/status handler is the auto-convert
    // path: when the bid transitions to 'won' AND has a prospect
    // AND has no customer, the helper is called with the specific
    // bid that triggered the conversion. Without this, no contract
    // is created.
    expect(src).toMatch(/convertProspectToCustomer\([\s\S]*?\{\s*wonBidId:\s*prev\.id\s*\}\s*\)/);
  });

  it('the autoConversion return shape includes createdContractIds', () => {
    // The PATCH response payload includes the new contract IDs
    // so the UI can show "this bid birthed a contract — view it
    // here".
    expect(src).toMatch(/createdContractIds:\s*conversion\.result\.createdContractIds/);
  });
});

describe('Schema has the columns the helper writes to', () => {
  const src = readFile(SCHEMA);

  it('Contracts.source_bid_id is a nullable FK to bids (lineage)', () => {
    // The new contracts row points at the source bid. The FK is
    // ON DELETE SET NULL so deleting a bid doesn't cascade-delete
    // the contract (the contract is a frozen historical record).
    expect(src).toMatch(/sourceBidId:\s*text\('source_bid_id'\)\.references\(\(\) => bids\.id,\s*\{\s*onDelete:\s*'set null'\s*\}\)/);
  });

  it('contracts.source_contract_id is a nullable text column (no FK)', () => {
    // The renewal-lineage column. The design has NO FK so
    // historical contracts can survive the deletion of an earlier
    // Contract in the renewal chain. may add a real FK.
    expect(src).toMatch(/sourceContractId:\s*text\('source_contract_id'\)/);
    // The column is nullable (the first contract in a renewal
    // chain has no source contract).
    expect(src).not.toMatch(/sourceContractId:\s*text\([^)]+\)\s*\.notNull\(\)/);
  });

  it('contracts.start_date is a nullable integer (timestamp_ms)', () => {
    // Start_date defaults to now at creation. The column
    // is nullable (a manually-created contract without a start
    // date is valid).
    expect(src).toMatch(/startDate:\s*integer\('start_date',\s*\{\s*mode:\s*'timestamp_ms'\s*\}\)/);
  });

  it('contracts.end_date is a nullable integer (timestamp_ms)', () => {
    // End_date is NULL for open-ended contracts. The column
    // is nullable.
    expect(src).toMatch(/endDate:\s*integer\('end_date',\s*\{\s*mode:\s*'timestamp_ms'\s*\}\)/);
  });

  it('contracts.line_items is a nullable text column (JSON snapshot)', () => {
    // The frozen historical record of the source bid's line items.
    // Stored as TEXT (JSON-encoded) since SQLite has no JSON type.
    // Nullable because a manually-created contract without line
    // items is valid.
    expect(src).toMatch(/lineItems:\s*text\('line_items'\)/);
    expect(src).not.toMatch(/lineItems:\s*text\([^)]+\)\s*\.notNull\(\)/);
  });
});

describe('CreateRenewalBid is unchanged (it was already shipped)', () => {
  const src = readFile(CONTRACT_RENEWAL);

  it('Still exports createRenewalBid (deliverable, not changed)', () => {
    // The renewal flow is a separate user-initiated action (the
    // "Generate renewal proposal" button on the contract popup).
    // It was already shipped in and is unchanged.
    // Only adds the WON-BID → CONTRACT step (forward in the
    // lineage), not the CONTRACT → RENEWAL BID step (reverse in
    // the lineage).
    expect(src).toMatch(/export async function createRenewalBid/);
  });
});
