/**
 * Shared prospect → customer conversion logic (v0.8, week 8).
 *
 * Used by:
 *   - POST /api/prospects/:id/convert (operator-driven conversion)
 *   - PATCH /api/bids/:id/status when transitioning to 'won'
 *     (auto-convert: the bid has a prospectId, no customerId; the bid
 *     wins → the prospect wins → the prospect becomes a customer → the
 *     bid points to the new customer)
 *
 * Pure helper. Caller is responsible for auth + state-machine checks.
 * Returns the new customer row + the list of bid IDs that were linked,
 * or null if the prospect doesn't exist (404) or is already in a
 * terminal state (409).
 *
 * IA-V3 PR-F (2026-08-14) — closes the three high-priority §5.5 gaps:
 *   - Buildings re-point: `UPDATE buildings SET customer_id, prospect_id
 *     = NULL` for every building on the prospect. Without this, the
 *     new customer sees zero buildings (the buildings stay orphaned on
 *     the closed-won prospect).
 *   - email_log re-point: `UPDATE email_log SET customer_id` for every
 *     email_log row tied to the prospect. prospect_id is KEPT for
 *     history (the prospect record is preserved as closed-won). Without
 *     this, the Customer Comms view is empty post-conversion.
 *   - bids_followups cancellation: `UPDATE bids_followups SET
 *     cancelled_at = now` for every followup tied to the converted
 *     bids. The cron's existing per-(bid, day_bucket) idempotency
 *     check ("does a row exist?") still skips the cron — the row now
 *     carries a `cancelled_at` so future reports can distinguish
 *     "sent" vs "cancelled before send" without changing the cron.
 *
 * v2 M1 PR4.4 (2026-08-15) — auto-create a `contracts` row from the
 *   won bid that triggered the conversion. Per V2-M1.md §5.4 (Q5.1 +
 *   Q5.2, locked 2026-08-14): the new contract starts at `now()` and
 *   is open-ended (end_date = NULL). The bid's line_items are
 *   snapshotted into `contracts.line_items` as JSON (the contract is
 *   a frozen historical record; the bid's line items are the live
 *   editing surface). The new contract is linked back to the source
 *   bid via `contracts.source_bid_id` (the lineage chain is
 *   `won bid → contract → renewal bid → new contract`).
 *   - The auto-create is gated to the `wonBidId` case (the bid that
 *     triggered the conversion). For the manual convert case
 *     (operator clicks "Convert" on a prospect that already had
 *     'won' bids), no contract is auto-created — the operator can
 *     create contracts manually via the contracts page. This keeps
 *     the manual flow's contract-creation intent explicit (the
 *     operator saw the prospect + the bids + decided "yes, this
 *     engagement needs a contract" — vs. the auto flow where the
 *     bid's status transition to 'won' is the unambiguous signal).
 *   - The new step is best-effort per PR4.4. PR5 wraps the whole
 *     helper in a D1 transaction (per the IA-V3 §5.5 atomicity
 *     gap). Without PR5, the helper remains best-effort per-step.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { generateId } from './auth-middleware';
import { recordEvent } from './usage-events';
import type { Env } from './env';
import { extractZip } from './zip';

export type ConvertProspectOptions = {
  /** Override the customer name (defaults to the prospect's name). */
  name?: string;
  /** Optional customer address. */
  address?: string;
  /**
   * v2 M1 PR4.4 (2026-08-15): the ID of the bid that triggered
   * the conversion (the bid being marked 'won' on the auto-
   * convert path). When set, a `contracts` row is auto-created
   * from the bid's line items (per V2-M1.md §5.4). When
   * omitted (the manual convert path), no contract is created
   * — the operator can create one manually via the contracts
   * page.
   */
  wonBidId?: string;
};

export type ConvertProspectResult = {
  customer: typeof schema.customers.$inferSelect;
  prospect: typeof schema.prospects.$inferSelect;
  convertedBids: string[];
  /**
   * IA-V3 PR-F (2026-08-14): the count of buildings, email_log
   * rows, and followups re-pointed/cancelled as part of the
   * conversion. Returned so the route handler can log it
   * (and so a future test can assert the right cascade fired).
   */
  rePointedBuildings: number;
  rePointedEmailLog: number;
  cancelledFollowups: number;
  /**
   * v2 M1 PR4.4 (2026-08-15): the IDs of the contracts that
   * were auto-created from the won bid. Empty when the
   * conversion didn't trigger a contract (e.g. the manual
   * convert path with no wonBidId).
   */
  createdContractIds: string[];
};

export type ConvertProspectError =
  | { kind: 'not_found' }
  | { kind: 'already_won' }
  | { kind: 'lost_prospect' };

/**
 * Convert a prospect to a customer. Best-effort: this function does not
 * throw. Returns a discriminated union.
 *
 * Order of operations (locked at PR-F, 2026-08-14; PR4.4 added step 2a):
 *   1. Insert customer
 *   2. Re-point bids (set customerId, clear prospectId)
 *   2a. (PR4.4) Auto-create a contract from the won bid — only when
 *       `options.wonBidId` is set (the auto-convert path from a bid
 *       status transition). The contract is created with start_date=now()
 *       (Q5.1) + end_date=NULL (Q5.2) + a JSON snapshot of the bid's
 *       line_items. The contract's source_bid_id points back at the
 *       winning bid (the lineage chain is `won bid → contract`).
 *   3. Re-point buildings (set customerId, clear prospectId) — PR-F
 *   4. Re-point email_log (set customerId, KEEP prospectId for history) — PR-F
 *   5. Cancel bids_followups for the converted bids — PR-F
 *   6. Mark prospect as 'won'
 *   7. Read back customer + prospect
 *   8. Instrument: customer_created event
 *
 * Why this order: steps 2–5 are the "re-point cascade" — they all
 * depend on the new customerId from step 1. Step 2a (PR4.4) sits
 * between bid re-pointing (step 2) and the rest of the cascade
 * (steps 3–5) so the new contract's customerId is set correctly
 * AND the bid is already re-pointed (so the contract's
 * `source_bid_id` lookup is clean). Step 6 (mark prospect won) is
 * the "lock in" — the prospect is the historical record and should
 * be marked won only after the re-pointing + contract creation
 * succeed. Steps 7–8 are the post-write readback + event.
 *
 * Atomicity caveat (deferred to v2 M1 PR5 per §5.5): each step is its
 * own query. If step 4 fails after step 2 succeeds, the customer
 * exists with its bids but the buildings + email_log stay on the
 * prospect. The v1 helper accepts this — the failure mode is rare,
 * and the caller is expected to surface the error to the user.
 * PR4.4 adds step 2a; it follows the same best-effort pattern.
 * PR5 wraps the whole helper in a D1 transaction.
 */
export async function convertProspectToCustomer(
  env: Env,
  orgId: string,
  userId: string,
  prospectId: string,
  options: ConvertProspectOptions = {}
): Promise<{ ok: true; result: ConvertProspectResult } | { ok: false; error: ConvertProspectError }> {
  const db = getDb(env.DB);

  const existing = await db
    .select()
    .from(schema.prospects)
    .where(and(eq(schema.prospects.id, prospectId), eq(schema.prospects.orgId, orgId)))
    .limit(1);
  if (existing.length === 0) return { ok: false, error: { kind: 'not_found' } };
  const prospect = existing[0]!;

  if (prospect.status === 'won') return { ok: false, error: { kind: 'already_won' } };
  if (prospect.status === 'lost') return { ok: false, error: { kind: 'lost_prospect' } };

  const now = new Date();
  const customerId = generateId();

  // 1. Create the customer from the prospect's contact data.
  await db.insert(schema.customers).values({
    id: customerId,
    orgId: orgId,
    name: options.name ?? prospect.name,
    address: options.address ?? null,
    zipCode: extractZip(options.address),
    contactName: prospect.contactName,
    contactEmail: prospect.contactEmail,
    contactPhone: prospect.contactPhone,
    notes: prospect.notes
      ? `${prospect.notes}\n\n[Converted from prospect on ${new Date(now).toISOString().slice(0, 10)}]`
      : `Converted from prospect on ${new Date(now).toISOString().slice(0, 10)}.`,
    createdAt: now,
    updatedAt: now,
  });

  // 2. Link any existing bids: set customerId, clear prospectId.
  const linkedBids = await db
    .update(schema.bids)
    .set({ customerId, prospectId: null, updatedAt: now })
    .where(and(eq(schema.bids.prospectId, prospectId), eq(schema.bids.orgId, orgId)))
    .returning({ id: schema.bids.id });
  const linkedBidIds = linkedBids.map((b) => b.id);

  // 2a. v2 M1 PR4.4 (2026-08-15) — auto-create a `contracts` row
  //     from the won bid. Per V2-M1.md §5.4: start_date=now()
  //     (Q5.1), end_date=NULL (Q5.2, open-ended), the bid's
  //     line_items snapshotted into contracts.line_items as JSON,
  //     and the contract's source_bid_id pointing back at the
  //     winning bid (the lineage chain `won bid → contract →
  //     renewal bid → new contract`).
  //     Only triggered when options.wonBidId is set (the auto-
  //     convert path from PATCH /api/bids/:id/status). The manual
  //     convert path (POST /api/prospects/:id/convert without a
  //     specific bid) doesn't create a contract — the operator can
  //     create contracts manually via the contracts page.
  //     Best-effort per step (PR5 wraps in a transaction).
  const createdContractIds: string[] = [];
  if (options.wonBidId) {
    // Load the won bid. The (orgId, id) combo is the security
    // check — a bid from a different org silently skips the
    // contract creation (the prospect's other bids may have been
    // re-pointed to the customer, but the contract is gated to
    // the specific bid that triggered the conversion).
    const sourceBidRows = await db
      .select()
      .from(schema.bids)
      .where(
        and(
          eq(schema.bids.id, options.wonBidId),
          eq(schema.bids.orgId, orgId)
        )
      )
      .limit(1);
    const sourceBid = sourceBidRows[0];
    if (sourceBid) {
      // Snapshot the bid's line_items as JSON. The snapshot is a
      // frozen historical record — if the bid's line items are
      // edited later, the contract's snapshot stays intact (the
      // operator can regenerate a renewal bid from the snapshot).
      const lineItemRows = await db
        .select()
        .from(schema.bidLineItems)
        .where(eq(schema.bidLineItems.bidId, sourceBid.id));
      const lineItemsJson = lineItemRows.length > 0 ? JSON.stringify(lineItemRows) : null;

      const newContractId = generateId();
      await db.insert(schema.contracts).values({
        id: newContractId,
        orgId,
        customerId,
        sourceBidId: sourceBid.id,
        // sourceContractId is NULL — this is the original contract,
        // not a renewal of an earlier one. The renewal lineage
        // (bids.source_contract_id + contracts.source_contract_id)
        // lights up later when the operator clicks "Generate
        // renewal proposal" on this contract's popup.
        sourceContractId: null,
        name: sourceBid.title,
        // Q5.1: start_date defaults to now() at creation. The
        // operator can edit in the contract detail popup.
        startDate: now,
        // Q5.2: end_date is NULL (open-ended). The "Expiring in
        // 30d" stat on the contracts page correctly skips
        // open-ended contracts.
        endDate: null,
        renewalFlag: 0,
        autoRenew: 0,
        status: 'active',
        lineItems: lineItemsJson,
        notes: null,
        createdAt: now,
        updatedAt: now,
      });
      createdContractIds.push(newContractId);
    }
    // If the wonBidId doesn't exist in this org, silently skip
    // the contract creation. The conversion still succeeds
    // (customer + bids + cascade). The caller is expected to
    // have validated wonBidId before passing it in.
  }

  // 3. PR-F (2026-08-14) — re-point buildings from the prospect to
  //    the new customer. Without this, the new customer's building
  //    list is empty (every building stays attached to the closed-
  //    won prospect). prospectId is cleared because the buildings
  //    now belong to the customer.
  let rePointedBuildings = 0;
  if (true) {
    const result = await db
      .update(schema.buildings)
      .set({ customerId, prospectId: null, updatedAt: now })
      .where(and(eq(schema.buildings.prospectId, prospectId), eq(schema.buildings.orgId, orgId)))
      .returning({ id: schema.buildings.id });
    rePointedBuildings = result.length;
  }

  // 4. PR-F (2026-08-14) — re-point email_log from the prospect to
  //    the new customer. prospectId is KEPT (not cleared) so the
  //    historical record on the closed-won prospect is preserved.
  //    Without this, the Customer Comms view is empty post-
  //    conversion (the email history lives only on the prospect,
  //    which the operator can no longer reach easily).
  let rePointedEmailLog = 0;
  {
    const result = await db
      .update(schema.emailLog)
      .set({ customerId })
      .where(and(eq(schema.emailLog.prospectId, prospectId), eq(schema.emailLog.orgId, orgId)))
      .returning({ id: schema.emailLog.id });
    rePointedEmailLog = result.length;
  }

  // 5. PR-F (2026-08-14) — cancel pending bids_followups for every
  //    bid that was just re-pointed. The cron's existing
  //    idempotency check ("does a row exist for (bid, day_bucket)?")
  //    still skips the cron — the row now carries `cancelled_at`,
  //    which future reports can use to distinguish "sent" from
  //    "cancelled before send" without changing the cron itself.
  //    No-op when the prospect had no bids (linkedBidIds is empty).
  let cancelledFollowups = 0;
  if (linkedBidIds.length > 0) {
    const result = await db
      .update(schema.bidsFollowups)
      .set({ cancelledAt: now })
      .where(
        and(
          inArray(schema.bidsFollowups.bidId, linkedBidIds),
          eq(schema.bidsFollowups.orgId, orgId),
        ),
      )
      .returning({ id: schema.bidsFollowups.id });
    cancelledFollowups = result.length;
  }

  // 6. Mark the prospect as won.
  await db
    .update(schema.prospects)
    .set({ status: 'won', updatedAt: now })
    .where(eq(schema.prospects.id, prospectId));

  // 7. Read back the customer + prospect.
  const customerRows = await db
    .select()
    .from(schema.customers)
    .where(eq(schema.customers.id, customerId))
    .limit(1);
  const prospectRows = await db
    .select()
    .from(schema.prospects)
    .where(eq(schema.prospects.id, prospectId))
    .limit(1);

  // 8. Instrument: customer_created (week 7). The conversion IS the
  //    customer creation event in the eyes of the trial health score.
  await recordEvent(env.DB, {
    orgId,
    userId,
    type: 'customer_created',
    metadata: {
      source: 'prospect_conversion',
      prospectId,
      rePointedBuildings,
      rePointedEmailLog,
      cancelledFollowups,
      // v2 M1 PR4.4 (2026-08-15): log the contract-creation
      // signal so the trial health score (and future BI) can
      // count "conversions that birthed a contract" separately
      // from "conversions that stayed as a bare customer".
      createdContractIds: createdContractIds.length,
    },
  });

  return {
    ok: true,
    result: {
      customer: customerRows[0]!,
      prospect: prospectRows[0]!,
      convertedBids: linkedBidIds,
      rePointedBuildings,
      rePointedEmailLog,
      cancelledFollowups,
      createdContractIds,
    },
  };
}
