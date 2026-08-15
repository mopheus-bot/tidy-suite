/**
 * Contract renewal helpers (v2 M1 PR4, 2026-08-15).
 *
 * Per V2-M1.md §5.4 (Q5.3, locked 2026-08-14): "Generate renewal
 * proposal" creates a new DRAFT bid from a contract's line-item
 * snapshot. The bid has bids.source_contract_id pointing at the
 * original contract (Q5.5 lineage). When the renewal bid wins,
 * the conversion flow (PR4.4) creates a new contract with
 * contracts.source_contract_id ALSO pointing at the original
 * contract.
 *
 * The DRAFT bid is visible in the Bids list immediately. The
 * bid-detail popup shows a "Renewal of: [Contract name]" eyebrow
 * (Q5.3) so the operator knows the lineage.
 *
 * Why a separate helper (not in prospect-conversion.ts): the
 * renewal flow is "contract → bid", not "prospect → customer".
 * It's a one-way data copy + FK wiring — it doesn't touch
 * customers, buildings, or the conversion state machine. Putting
 * it in its own file keeps the conversion helper focused on its
 * own concern (prospect → customer + cascade).
 */
import { eq, and } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId } from './auth-middleware';
import type { Env } from './env';

export type CreateRenewalBidOptions = {
  /** Override the renewal bid's title. Defaults to "[Contract name] — Renewal". */
  title?: string;
};

export type CreateRenewalBidResult = {
  bid: typeof schema.bids.$inferSelect;
  contract: typeof schema.contracts.$inferSelect;
};

/**
 * Create a DRAFT renewal bid from a contract.
 *
 * Steps:
 *   1. Load the contract (must be in this org, must be 'active' or 'expiring')
 *   2. Read the contract's line_items JSON snapshot
 *   3. Insert a new bid with status='draft' + bids.source_contract_id set
 *   4. Clone the line items into bid_line_items (referenced rows, not the
 *      contract's frozen snapshot — the bid's line items are the live
 *      editing surface, but the contract's snapshot stays intact for
 *      historical reference)
 *
 * The new bid is owned by the same org + customer as the contract. The
 * sourceBidId is NOT set (renewal bids don't have a source bid; the
 * source is the contract, tracked via source_contract_id).
 *
 * The renewal bid's totalCents is recalculated from the cloned line
 * items (sum of total_cents), not copied from the contract — the
 * operator may edit the line items in the bid workspace and the
 * total should reflect the new state.
 *
 * Throws (caller catches) if:
 *   - Contract not found
 *   - Contract belongs to a different org
 *   - Contract status is 'cancelled', 'expired', or 'renewed' (no
 *     renewal makes sense for a closed-out contract)
 */
export async function createRenewalBid(
  env: Env,
  orgId: string,
  userId: string,
  contractId: string,
  options: CreateRenewalBidOptions = {}
): Promise<CreateRenewalBidResult> {
  const db = getDb(env.DB);

  // 1. Load the contract. The (orgId, id) combo is the security
  //    check — a contract from a different org returns 404.
  const contractRows = await db
    .select()
    .from(schema.contracts)
    .where(and(eq(schema.contracts.id, contractId), eq(schema.contracts.orgId, orgId)))
    .limit(1);
  if (contractRows.length === 0) {
    throw new Error('contract_not_found');
  }
  const contract = contractRows[0]!;

  // 2. Reject renewal for closed-out contracts. The statuses
  //    'cancelled' / 'expired' / 'renewed' all mean "this
  //    contract is done; don't renew it". 'expiring' is fine —
  //    the whole point of renewal is to act before 'expired'.
  if (!['active', 'expiring'].includes(contract.status)) {
    throw new Error('contract_not_renewable');
  }

  // 3. Parse the line_items snapshot. The snapshot is JSON-encoded
  //    (stored as TEXT in the column). An empty snapshot is valid
  //    (a contract with no line items); the new bid just has no
  //    line items until the operator adds them.
  const lineItems = contract.lineItems
    ? (JSON.parse(contract.lineItems) as Array<{
        areaId: string | null;
        description: string;
        task: string | null;
        sqft: number;
        hoursX100: number;
        rateCentsPerHour: number;
        totalCents: number;
        sortOrder: number;
        count: number;
        freq: string;
      }>)
    : [];

  // 4. Recalculate the total. Sum the line items' totalCents.
  //    The original bid's totalCents may have been adjusted via
  //    discounts/taxes; the contract's snapshot is the pure sum,
  //    and the renewal starts from that.
  const totalCents = lineItems.reduce((sum, li) => sum + li.totalCents, 0);

  // 5. Insert the new DRAFT bid. userId is set to the operator
  //    who triggered the renewal (for ownership + audit). The
  //    bid does NOT have a sourceBidId (renewals aren't from a
  //    bid — they're from a contract). The customerId is copied
  //    from the contract.
  const newBidId = generateId();
  const now = new Date();
  const title = options.title ?? `${contract.name} — Renewal`;
  await db.insert(schema.bids).values({
    id: newBidId,
    orgId,
    customerId: contract.customerId,
    // prospectId is NULL — the contract points at a customer, not
    // a prospect. Renewals skip the prospect stage entirely.
    prospectId: null,
    title,
    status: 'draft',
    totalCents,
    // Visits per month defaults to 1 (one-time) for new bids.
    // The operator can edit in the bid workspace if it's a
    // recurring service.
    visitsPerMonth: 1,
    // v2 M1 PR4 (2026-08-15) — Q5.5 lineage. The renewal bid
    // points at the original contract.
    sourceContractId: contract.id,
    createdAt: now,
    updatedAt: now,
  });

  // 6. Clone the line items. Each line item gets a new ID (the
  //    bid_line_items PK is unique per row). The cloned rows
  //    reference the new bid, not the original — they're
  //    independent rows that the operator can edit. The contract's
  //    snapshot stays intact (it's a frozen historical record).
  if (lineItems.length > 0) {
    await db.insert(schema.bidLineItems).values(
      lineItems.map((li) => ({
        id: generateId(),
        bidId: newBidId,
        areaId: li.areaId,
        description: li.description,
        task: li.task,
        sqft: li.sqft,
        hoursX100: li.hoursX100,
        rateCentsPerHour: li.rateCentsPerHour,
        totalCents: li.totalCents,
        sortOrder: li.sortOrder,
        count: li.count,
        freq: li.freq,
      }))
    );
  }

  // 7. Read back the new bid for the response. (Insert+RETURNING
  //    would be more efficient but Drizzle's D1 driver doesn't
  //    support RETURNING in a portable way.)
  const newBidRows = await db
    .select()
    .from(schema.bids)
    .where(eq(schema.bids.id, newBidId))
    .limit(1);

  return {
    bid: newBidRows[0]!,
    contract,
  };
}
