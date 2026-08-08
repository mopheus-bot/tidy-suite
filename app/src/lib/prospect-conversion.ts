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
 */
import { and, eq } from 'drizzle-orm';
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
};

export type ConvertProspectError =
  | { kind: 'not_found' }
  | { kind: 'already_won' }
  | { kind: 'lost_prospect' };

/**
 * Convert a prospect to a customer. Best-effort: this function does not
 * throw. Returns a discriminated union.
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

  // 3. Mark the prospect as won.
  await db
    .update(schema.prospects)
    .set({ status: 'won', updatedAt: now })
    .where(eq(schema.prospects.id, prospectId));

  // 4. Read back the customer + prospect.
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

  // 5. Instrument: customer_created (week 7). The conversion IS the
  //    customer creation event in the eyes of the trial health score.
  await recordEvent(env.DB, {
    orgId,
    userId,
    type: 'customer_created',
    metadata: { source: 'prospect_conversion', prospectId },
  });

  return {
    ok: true,
    result: {
      customer: customerRows[0]!,
      prospect: prospectRows[0]!,
      convertedBids: linkedBids.map((b) => b.id),
    },
  };
}
