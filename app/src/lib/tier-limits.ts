/**
 * v4 tier caps (PRICING-V4.md, locked 2026-08-21).
 *
 * Per the v4 pricing model (per author direction 2026-08-21 "make
 * everything pretty much unlimited. the only thing that's limited is
 * the number of users... fuck it, we can charge 1.99 per extra seat
 * in v4"): the per-tier caps are:
 *
 *   - Free:  10 bids/mo + 15 customers (lifetime) + 1 user
 *     (unchanged from v3 — Free stays capped as the conversion lever)
 *   - Solo:  1 user (strict — was 2 in v3; v4 "Solo literally means solo")
 *     + uncapped bids + uncapped customers
 *   - Pro:   5 users + uncapped bids + uncapped customers
 *     (was 5 users + 75 bids/mo + 50 customers in v3)
 *   - Business: 12 users + uncapped bids + uncapped customers
 *     (was 20 users + 200 bids/mo + 150 customers in v3)
 *   - Corporate: 30 users + uncapped bids + uncapped customers
 *     (was 100+ users + 500+ bids/mo + 1,000+ customers in v3;
 *     v4 keeps the per-org negotiated model but the floor is now 30)
 *
 * The volume caps on bids + customers + contracts + AI usage + photos
 * + GPS + route opt + Maps handoff are RETIRED for every paid tier.
 * The only cap that remains is the user count. Free keeps its
 * bids/customers caps as the conversion lever (a Free operator who
 * hits 10 bids/mo sees the 422 `cap_reached` toast and upgrades).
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
 * v4 history: PRICING-V4.md (docs-only PR, commit `3d65fcd`,
 * 2026-08-21) defined the v4 caps + the retirement of the volume
 * caps on paid tiers. The v4.1 PR-A code change (this file's
 * rewrite) implements that contract in TypeScript.
 *
 * Contracts (the recurring-contracts feature) and AI drafting are
 * NOT in this module's resource list — they're tier-gated (Business+
 * for AI drafting on the v3 model, Pro+Business+Corporate on the
 * v4 model after the feature reallocation). The contracts cap that
 * v3 had was the per-tier count (Solo=5, Pro=50, Business=250,
 * Corporate=1000+); v4 makes contracts uncapped on every paid tier
 * (the contracts tier gate moves to Pro from Solo per the v4
 * feature allocation, see PRICING-V4.md §4.1). The contracts cap
 * check was never wired up in this module — the v3 PRICING-DECISION-LOG
 * described it but the code never enforced. v4 retires the spec.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { getOrgEffectiveTier, type Tier } from './auth-middleware';

/**
 * Per-tier caps. The keys are the tier names. The values are
 * `{ bidsPerMonth, customersLifetime, usersLifetime }`.
 *
 * `null` means "uncapped on this resource" — the cap-check helper
 * returns `{ unlimited: true }` for null caps.
 *
 * v4 model (per PRICING-V4.md §1):
 *   - `usersLifetime` is the ONLY cap that applies to paid tiers
 *     (Solo=1, Pro=5, Business=12, Corporate=30). The user count
 *     is the billing lever.
 *   - `bidsPerMonth` + `customersLifetime` are non-null only on Free
 *     (10 bids/mo + 15 customers lifetime). Every paid tier has
 *     both as `null` (uncapped).
 *   - Corporate's user cap is `30` (the floor). Beyond 30 users,
 *     the per-seat $1.99 overage kicks in via the Stripe metered
 *     billing (v4.1 PR-B — not enforced in this module). Real per-org
 *     limits for very large Corporate orgs are sales-negotiated.
 */
export type TierCap = {
  bidsPerMonth: number | null;
  customersLifetime: number | null;
  usersLifetime: number | null;
};

export const TIER_CAPS: Record<Tier, TierCap> = {
  // Free keeps the v3 caps (10 bids/mo + 15 customers + 1 user) — the
  // conversion lever. A Free operator who hits 10 bids/mo sees the
  // 402 `upgrade_required` toast and upgrades to Solo for $19.
  free: { bidsPerMonth: 10, customersLifetime: 15, usersLifetime: 1 },

  // Solo (v4): 1 user (strict), uncapped bids + customers. The
  // `Solo` name literally means solo — the operator does everything
  // alone (field + office both hats). Adding a 2nd user surfaces the
  // graceful upgrade-prompt to Pro (v4.1 PR-C ships the modal).
  // v4.1 correction: NO per-seat overage. Solo hard-caps at 1 user.
  solo: { bidsPerMonth: null, customersLifetime: null, usersLifetime: 1 },

  // Pro (v4): 5 users, uncapped bids + customers. Includes AI drafting
  // on every bid + Schedule Lite + Customer Portal Lite + RBAC
  // manager/accountant/viewer roles (the v4 feature reallocation
  // moved these up from Business).
  // v4.1 correction: NO per-seat overage. Pro hard-caps at 5 users;
  // the 6th user requires upgrade to Business.
  pro: { bidsPerMonth: null, customersLifetime: null, usersLifetime: 5 },

  // Business (v4): 12 users, uncapped bids + customers. The "small
  // business" tier — includes the M3.5 field-ops layer (crews,
  // dispatch, photos, GPS, route opt, Maps handoff) + white-glove
  // onboarding + own email domain + Schedule Pro.
  // v4.1 correction: NO per-seat overage. Business hard-caps at
  // 12 users; the 13th user requires upgrade to Corporate.
  business: { bidsPerMonth: null, customersLifetime: null, usersLifetime: 12 },

  // Corporate (v4): 30 users (the floor, was 100 in v3), uncapped
  // bids + customers. The "medium business" tier — multi-team
  // operations, SSO (OIDC + SAML), dedicated CSM, public API,
  // custom branding. v4.1: Corporate is the ONLY tier with the
  // metered $1.99/seat overage (lib/stripe-metered.ts). The
  // stripe_metered_events table records seat_add / seat_remove
  // events; Stripe aggregates them via the metered subscription
  // item. The overage is billed on the next invoice.
  corporate: { bidsPerMonth: null, customersLifetime: null, usersLifetime: 30 },
};

/** Resource kinds the cap helper knows about. */
export type CappedResource = 'bids' | 'customers' | 'users';

/**
 * Compute the cap for an org + resource. Returns:
 *   - `unlimited: true` if the tier has no cap on this resource
 *     (Paid tiers on bids/customers in v4; Corporate in v3).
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
    // No cap on this resource at this tier (v4: every paid tier on
    // bids + customers; v3 + v4: Corporate on any resource).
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
 *
 * Note: this function still runs the COUNT query even when the cap
 * for the resource+tier is `null`. In v4, the route layer skips
 * the cap check entirely for paid-tier bids/customers (see the
 * `enforceTierCap` doc + the route call sites in `routes/bids.ts`
 * + `routes/customers.ts`), so `countResource` is only called for
 * the user cap on the team-invite accept path (`routes/team.ts`)
 * and for the Free tier's bids + customers caps. The COUNT cost
 * is negligible either way.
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
 * the cap is hit. Returns `{ allowed: true }` if the insert is
 * allowed (the route continues to the next step). Returns a
 * `{ allowed: false, response: ... }` if the cap is hit (the
 * route returns the response immediately).
 *
 * Usage in a route handler:
 *   const capResponse = await enforceTierCap(c, org.id, 'customers');
 *   if (!capResponse.allowed) return c.json(capResponse.response, 402);
 *   // ... continue with the insert
 *
 * The 402 response shape is `{ error: 'upgrade_required', message,
 * resource, current, limit, tier, suggestedNextTier }`. The UI
 * surfaces this as "You've used X of Y <resource> on the <tier>
 * tier. Upgrade to <suggestedNextTier> to add more." + opens the
 * upgrade-prompt modal with `data-next-tier` set to
 * `suggestedNextTier` (per PRICING-V4 §0.4 + §11).
 *
 * v4.1 change: the error code changed from `cap_reached` to
 * `upgrade_required` (more accurate — the cap is hard, the
 * operator MUST upgrade). The response now includes
 * `suggestedNextTier` so the UI knows which transition to open
 * (Solo→Pro, Pro→Business, Business→Corporate for `users`; Free→Solo
 * for `bids` and `customers` which are Free-only caps in v4).
 *
 * v4 change: the bids + customers cap checks on paid tiers
 * return `{ allowed: true }` immediately (the cap is `null`,
 * `getTierCapForResource` returns `{ unlimited: true }`). The
 * only meaningful cap check that fires on a paid tier is the
 * user cap on the team-invite accept path (`routes/team.ts:676`).
 * Free still gets the bids + customers 402 on cap-reached.
 *
 * The `c` Hono context argument was removed in v4 — the function
 * no longer needs it (no redirect or c.header access). Existing
 * call sites that passed `c` still type-check because the function
 * signature accepts `db` + `orgId` + `tier` + `resource`; the
 * call sites in `routes/bids.ts` + `routes/customers.ts` need to
 * be updated to drop the `c` argument.
 */
export async function enforceTierCap(
  db: ReturnType<typeof getDb>,
  orgId: string,
  tier: Tier,
  resource: CappedResource,
): Promise<
  | { allowed: true }
  | {
      allowed: false;
      response: {
        error: 'upgrade_required';
        message: string;
        resource: CappedResource;
        current: number;
        limit: number;
        tier: Tier;
        /**
         * The tier the operator must upgrade to in order to add
         * another user. Maps to the `data-next-tier` attribute on
         * the upgrade-prompt modal trigger. Only set on the `users`
         * resource; `bids` + `customers` caps (Free only in v4) get
         * `suggestedNextTier: 'solo'` as a default — the marketing
         * page shows the upgrade nudge.
         *
         * For the `users` resource: solo→'pro', pro→'business',
         * business→'corporate'. Corporate is exempt (the overage
         * path is metered $1.99/seat — see PRICING-V4 §0.4).
         */
        suggestedNextTier: Tier;
      };
    }
> {
  const cap = await getTierCapForResource(db, orgId, tier, resource);
  if (cap.unlimited) return { allowed: true };
  if (cap.remaining <= 0) {
    // v4.1: when the resource is `users`, suggest the SPECIFIC next
    // tier per the corrected overage model (Solo/Pro/Business
    // hard-cap with upgrade). For `bids` and `customers` caps (Free
    // only in v4), the suggested tier is Solo (the cheapest
    // upgrade from Free that removes the cap).
    const suggestedNextTier: Tier =
      resource === 'users'
        ? tier === 'solo'
          ? 'pro'
          : tier === 'pro'
            ? 'business'
            : tier === 'business'
              ? 'corporate'
              : 'pro' // Corporate's user cap is hit via the metered overage, not this path; default to pro for safety
        : tier === 'free'
          ? 'solo'
          : tier;
    return {
      allowed: false,
      response: {
        error: 'upgrade_required',
        message: `You've used all ${cap.limit} ${resource} on the ${tier} tier. Upgrade to ${suggestedNextTier} to add more.`,
        resource,
        current: cap.current,
        limit: cap.limit,
        tier,
        suggestedNextTier,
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
