/**
 * Usage events + trial health score.
 *
 * Tracks every meaningful user action in `usageEvents` and rolls up
 * to a 0–100 trial health score. The health score drives:
 *   - HubSpot Deal stage bumps (Engaged ≥ 30, Active ≥ 50, Convert-Ready ≥ 70)
 *   - Day-7 / day-12 Resend email content (the email says "here's what
 *     you've built, here's what's left")
 *   - Concierge outreach priority (low health = "needs outreach")
 *
 * See docs/DESIGN.md §7.3 for the full scoring rubric.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { and, eq, gte, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

/** All valid event types. Mirrors the enum in `usageEvents.type`. */
export type UsageEventType =
  | 'signup'
  | 'login_returned'
  | 'profile_created'
  | 'customer_created'
  | 'building_created'
  | 'bid_created'
  | 'bid_pdf_generated'
  | 'bid_shared'
  | 'bid_status_changed'
  | 'llm_bid_draft';

/** Points awarded per event type. Tuned so a meaningful journey scores 50+. */
const POINTS: Record<UsageEventType, number> = {
  signup: 0, // signup itself isn't a value signal
  login_returned: 10, // came back after day 0
  profile_created: 25, // tuned the calculator
  customer_created: 15, // added a real customer (with customer or building)
  building_created: 15,
  bid_created: 25, // saved a bid
  bid_pdf_generated: 20, // produced a deliverable
  bid_shared: 15, // sent the deliverable externally
  bid_status_changed: 15, // moved through pipeline (especially to "won")
  // LLM usage is opt-in. We record it for tier metering but don't
  // weight it in the health score — operators shouldn't score higher
  // for using the AI, they should score higher for shipping bids.
  llm_bid_draft: 0,
};

export type TrialHealth = {
  score: number; // 0–100
  bucket: 'at_risk' | 'engaged' | 'convert_ready';
  counts: Record<string, number>;
  activeUserCount: number;
};

/**
 * Record a usage event. Best-effort: if the insert fails, log and move on.
 * Usage instrumentation must never break the user's request.
 */
export async function recordEvent(
  env: D1Database,
  params: {
    orgId: string;
    userId: string;
    type: UsageEventType;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  try {
    const db = getDb(env);
    await db.insert(schema.usageEvents).values({
      id: crypto.randomUUID().replace(/-/g, ''),
      orgId: params.orgId,
      userId: params.userId,
      type: params.type,
      metadata: params.metadata ?? null,
      createdAt: new Date(),
    });
  } catch (err) {
    // Best-effort. Log but never throw.
    console.error('usage-events: failed to record', params.type, err);
  }
}

/**
 * Compute the trial health score for an org over the last `windowDays` days.
 * Reads `usageEvents` directly (no rollup table dependency), so it's
 * always fresh. The rollup table is a daily cache for fast list views.
 */
export async function computeTrialHealth(
  env: D1Database,
  orgId: string,
  windowDays: number = 7
): Promise<TrialHealth> {
  const db = getDb(env);
  const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  const rows = await db
    .select({ type: schema.usageEvents.type, userId: schema.usageEvents.userId })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.orgId, orgId),
        gte(schema.usageEvents.createdAt, cutoff)
      )
    );

  const counts: Record<string, number> = {};
  const userIds = new Set<string>();
  for (const row of rows) {
    counts[row.type] = (counts[row.type] ?? 0) + 1;
    userIds.add(row.userId);
  }

  let score = 0;
  for (const [type] of Object.entries(counts)) {
    const points = POINTS[type as UsageEventType] ?? 0;
    // Each event of the same type counts once (we cap repeats to 1 per
    // type so spamming `bid_pdf_generated` doesn't artificially inflate
    // the score).
    score += points;
  }
  // Cap at 100.
  score = Math.min(100, score);

  const bucket: TrialHealth['bucket'] =
    score < 30 ? 'at_risk' : score < 70 ? 'engaged' : 'convert_ready';

  return { score, bucket, counts, activeUserCount: userIds.size };
}

/**
 * Tier-based monthly limit for the "Draft with AI" button.
 * LLM-SHIFT-PLAN.md §Level 3. Numbers from the plan doc — adjust as
 * we get real LLM-cost data.
 *
 * The cap is enforced by the /api/bids/draft-with-llm route layer.
 * This function returns the limit for a given tier; the route
 * reads the org's tier from the session and looks up the limit.
 */
export function llmMonthlyLimitForTier(tier: 'free' | 'solo' | 'pro' | 'business' | string | null | undefined): number {
  switch (tier) {
    case 'free':     return 3;
    case 'solo':     return 25;
    case 'pro':      return 100;
    case 'business': return Number.POSITIVE_INFINITY; // unlimited
    default:         return 3; // unknown tier — treat as free
  }
}

/**
 * Count the LLM "Draft with AI" events for an org in the current
 * calendar month (UTC). Used to enforce the per-tier monthly limit
 * before the LLM call is made. Returns { used, limit, remaining }.
 */
export async function getLlmUsageThisMonth(
  env: D1Database,
  orgId: string,
  tier: 'free' | 'solo' | 'pro' | 'business' | string | null | undefined,
): Promise<{ used: number; limit: number; remaining: number }> {
  const limit = llmMonthlyLimitForTier(tier);
  if (limit === Number.POSITIVE_INFINITY) {
    return { used: 0, limit: Number.POSITIVE_INFINITY, remaining: Number.POSITIVE_INFINITY };
  }
  const db = getDb(env);
  // First day of the current month, UTC.
  const now = new Date();
  const firstOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const rows = await db
    .select({ n: sql<number>`COUNT(*)`.as('n') })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.orgId, orgId),
        eq(schema.usageEvents.type, 'llm_bid_draft'),
        gte(schema.usageEvents.createdAt, firstOfMonth),
      )
    );
  const used = Number(rows[0]?.n ?? 0);
  return { used, limit, remaining: Math.max(0, limit - used) };
}
