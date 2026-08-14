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
};

export type ConvertProspectError =
  | { kind: 'not_found' }
  | { kind: 'already_won' }
  | { kind: 'lost_prospect' };

/**
 * Convert a prospect to a customer. Best-effort: this function does not
 * throw. Returns a discriminated union.
 *
 * Order of operations (locked at PR-F, 2026-08-14):
 *   1. Insert customer
 *   2. Re-point bids (set customerId, clear prospectId)
 *   3. Re-point buildings (set customerId, clear prospectId) — PR-F
 *   4. Re-point email_log (set customerId, KEEP prospectId for history) — PR-F
 *   5. Cancel bids_followups for the converted bids — PR-F
 *   6. Mark prospect as 'won'
 *   7. Read back customer + prospect
 *   8. Instrument: customer_created event
 *
 * Why this order: steps 2–5 are the "re-point cascade" — they all
 * depend on the new customerId from step 1. Step 6 (mark prospect
 * won) is the "lock in" — the prospect is the historical record and
 * should be marked won only after the re-pointing succeeds. Steps 7–8
 * are the post-write readback + event.
 *
 * Atomicity caveat (deferred to v2 M1 per §5.5): each step is its own
 * query. If step 4 fails after step 2 succeeds, the customer exists
 * with its bids but the buildings + email_log stay on the prospect.
 * The v1 helper accepts this — the failure mode is rare, and the
 * caller is expected to surface the error to the user.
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
    },
  };
}
