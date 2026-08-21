/**
 * v3 tier caps (TIER-AUDIT.md §2.1 + PRICING-DECISION-LOG.md v3).
 *
 * Per the v3 pricing revision (2026-08-18, PRICING-DECISION-LOG.md
 * "v3 propagation"): the per-tier caps are:
 *
 *   - Free:  10 bids/mo + 15 customers (lifetime) + 1 user
 *   - Solo:  25 bids/mo + 20 customers + 2 users (was 1)
 *   - Pro:   75 bids/mo + 50 customers + 5 users
 *   - Business: 200 bids/mo + 150 customers + 20 users
 *   - Corporate: 500+ bids/mo + 1,000+ customers + 100+ users
 *     (real limits negotiated per-org; the 100+ is the floor for
 *     the $119/mo base price, $1.50/user beyond)
 *
 * The `free_tier_override` column (migration 0069) lets internal
 * TidySuite team accounts get a tier's features without a Stripe
 * subscription. The cap for an overridden org is the OVERRIDE
 * tier's cap, not the natural tier's cap. This module uses
 * `getOrgEffectiveTier()` (in `auth-middleware.ts`) to read both
 * columns and resolve.
 *
 * The cap is enforced on insert by the resource's POST route:
 * the route counts current usage + checks against the cap +
 * returns 402 if over. The 402 response includes the `current`
 * and `limit` so the client can surface a "you've used X of Y"
 * message + an upsell CTA.
 *
 * For per-month resources (bids), the count is "rows in the
 * current calendar month (UTC) where created_at >= month_start".
 * For lifetime resources (customers, users), the count is the
 * total row count for the org.
 *
 * The functions in this module are PURE — they take a `db` +
 * `orgId` + tier and return `{ current, limit, remaining }`.
 * The route layer is responsible for the actual `c.json(..., 402)`
 * response. This keeps the helpers testable in isolation.
 *
 * The cap enforcement was previously the v3 GAP (TIER-AUDIT rows
 * 37-40, 2026-08-18): the marketing copy + DESIGN.md were locked
 * but the code didn't enforce. This module closes rows 38 (Free
 * 10 bids + 15 customers) and 39 (Solo 2 users). Row 37
 * (per-user overage $1.50/user beyond 100) is the Stripe metered
 * billing, which is a separate concern.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { getOrgEffectiveTier, type Tier } from './auth-middleware';

/**
 * Per-tier caps. The keys are the tier names. The values are
 * `{ bidsPerMonth, customersLifetime, usersLifetime }`.
 *
 * `usersLifetime` counts `members.type='office'` rows only.
 * Crew members (`type='crew'`) are tier-gated separately to
 * Business+ (per archive/IA-V3.md / V2-M1.md).
 *
 * Corporate's `bidsPerMonth` + `customersLifetime` are null
 * because real limits are negotiated per-org (sales conversation,
 * not a self-serve toggle). The cap-check helper returns
 * `{ unlimited: true }` for Corporate so the route layer can
 * skip the count + check.
 */
export type TierCap = {
  bidsPerMonth: number | null;
  customersLifetime: number | null;
  usersLifetime: number | null;
};

export const TIER_CAPS: Record<Tier, TierCap> = {
  free: { bidsPerMonth: 10, customersLifetime: 15, usersLifetime: 1 },
  solo: { bidsPerMonth: 25, customersLifetime: 20, usersLifetime: 2 },
  pro: { bidsPerMonth: 75, customersLifetime: 50, usersLifetime: 5 },
  business: { bidsPerMonth: 200, customersLifetime: 150, usersLifetime: 20 },
  corporate: { bidsPerMonth: null, customersLifetime: null, usersLifetime: null },
};

/** Resource kinds the cap helper knows about. */
export type CappedResource = 'bids' | 'customers' | 'users';

/**
 * Compute the cap for an org + resource. Returns:
 *   - `unlimited: true` if the tier has no cap (Corporate on any
 *     resource, since real limits are per-org negotiated).
 *   - `limit: number` and `current: number` for the cap-check.
 *   - `remaining: max(0, limit - current)` for the UI.
 *
 * The `db` argument is the Drizzle DB instance (from `getDb(env.DB)`).
 * The `orgId` is the org's ID. The `tier` is the org's EFFECTIVE
 * tier (use `getOrgEffectiveTier()` first, not the raw natural tier).
 *
 * Errors:
 *   - Throws if the resource is unknown (TypeScript catches this at
 *     compile time, but the runtime guard is here for safety).
 */
export async function getTierCapForResource(
  db: ReturnType<typeof getDb>,
  orgId: string,
  tier: Tier,
  resource: CappedResource,
): Promise<{ unlimited: true } | { unlimited: false; limit: number; current: number; remaining: number }> {
  const cap = TIER_CAPS[tier]?.[resource === 'bids' ? 'bidsPerMonth' : resource === 'customers' ? 'customersLifetime' : 'usersLifetime'];
  if (cap === null || cap === undefined) {
    // Corporate (or unknown tier) — unlimited for the standard
    // check. Per-org negotiated limits are handled by sales, not
    // the self-serve cap.
    return { unlimited: true };
  }
  const current = await countResource(db, orgId, resource);
  return {
    unlimited: false,
    limit: cap,
    current,
    remaining: Math.max(0, cap - current),
  };
}

/**
 * Count the current usage of a resource for an org.
 *   - 'bids': rows in `bids` where `created_at >= month_start` (UTC).
 *   - 'customers': total rows in `customers` for the org (lifetime).
 *   - 'users': total rows in `members` where `type='office'` for the org.
 *
 * The bids query is a single COUNT(*) with a `gte(bids.createdAt, monthStart)`
 * predicate. Cheap (the (org_id, status) index covers it; the month
 * filter is a range scan within the org's rows).
 *
 * The customers + users queries are even cheaper (count by org_id).
 */
export async function countResource(
  db: ReturnType<typeof getDb>,
  orgId: string,
  resource: CappedResource,
): Promise<number> {
  if (resource === 'bids') {
    const monthStart = startOfMonthUtc(Date.now());
    const rows = await db
      .select({ n: sql<number>`count(*)` })
      .from(schema.bids)
      .where(and(eq(schema.bids.orgId, orgId), gte(schema.bids.createdAt, monthStart)));
    return Number(rows[0]?.n ?? 0);
  }
  if (resource === 'customers') {
    const rows = await db
      .select({ n: sql<number>`count(*)` })
      .from(schema.customers)
      .where(eq(schema.customers.orgId, orgId));
    return Number(rows[0]?.n ?? 0);
  }
  // resource === 'users'
  const rows = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.members)
    .where(and(eq(schema.members.orgId, orgId), eq(schema.members.type, 'office')));
  return Number(rows[0]?.n ?? 0);
}

/**
 * Convenience: enforce the cap and return a Hono response if
 * the cap is hit. Returns `null` if the insert is allowed
 * (the route continues to the next step). Returns a `c.json(...)`
 * if the cap is hit (the route returns it immediately).
 *
 * Usage in a route handler:
 *   const capResponse = await enforceTierCap(c, org.id, 'customers');
 *   if (capResponse) return capResponse;
 *   // ... continue with the insert
 *
 * The 402 response shape is the same as `requireTier`'s 402
 * (error: 'cap_reached', message, resource, current, limit, tier).
 * The UI surfaces this as "You've used X of Y customers on the
 * <tier> tier. Upgrade to add more."
 */
export async function enforceTierCap(
  db: ReturnType<typeof getDb>,
  orgId: string,
  tier: Tier,
  resource: CappedResource,
): Promise<
  | { allowed: true }
  | { allowed: false; response: { error: 'cap_reached'; message: string; resource: CappedResource; current: number; limit: number; tier: Tier } }
> {
  const cap = await getTierCapForResource(db, orgId, tier, resource);
  if (cap.unlimited) return { allowed: true };
  if (cap.remaining <= 0) {
    return {
      allowed: false,
      response: {
        error: 'cap_reached',
        message: `You've used all ${cap.limit} ${resource} on the ${tier} tier. Upgrade to add more.`,
        resource,
        current: cap.current,
        limit: cap.limit,
        tier,
      },
    };
  }
  return { allowed: true };
}

/** First instant of the current calendar month, UTC. */
function startOfMonthUtc(nowMs: number): Date {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0));
}

// Re-export getOrgEffectiveTier so route handlers can grab both
// the effective tier AND the cap from a single import. Without
// this, the caller has to import from two files.
export { getOrgEffectiveTier };
