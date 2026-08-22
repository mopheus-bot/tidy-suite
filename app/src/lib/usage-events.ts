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
  | 'llm_bid_draft'
  | 'bid_sent'
  // v2 M2+ H7d.10 polish (2026-08-17) — added by the polish pass.
  // The Drizzle schema enum was extended (schema.ts: usageEvents.type)
  // and the H1d/H1e/H1c-deferred audit log writes now use these.
  | 'oauth_account_unlinked'
  | 'session_revoked'
  | 'two_factor_disabled'
  | 'backup_codes_regenerated'
  // v2 M2+ H8.1 (2026-08-17) — H8 email preview page events.
  // The H8 spec §4.9 calls out 4 events: composed, sent, cancelled,
  // drafted. We add all 4 now so H8.5 doesn't need a schema change
  // to backfill. `email_composed` = a new draft was created
  // (the compose endpoint). `email_sent` = the email was sent
  // (the send endpoint). `email_cancelled` = the draft was
  // discarded (the cancel endpoint). `email_drafted` = an existing
  // draft was updated (the save-draft endpoint).
  | 'email_composed'
  | 'email_sent'
  | 'email_cancelled'
  | 'email_drafted'
  // v2 M2+ H8.3.x polish (2026-08-17) — `reengage_sent` is fired
  // by the `lostBidReengage` post-send hook after the lost-bid
  // re-engagement email is sent. The hook writes the email_log
  // row + this event. The event lets the trial-health score
  // differentiate "operator re-engaged" from "operator sent a
  // bid" (the existing `bid_sent` event).
  | 'reengage_sent'
  // v2 M2+ H1.1 v3 (2026-08-17) — SAML SSO audit log (per
  // §8.3.1 Q1.1.d — locked 2026-08-17). Every SAML login is
  // recorded in the `usage_events` table for the activity
  // page + security review. Both score 0 in the trial health
  // calc — they're security-relevant, not engagement signals.
  | 'sso_login'
  | 'sso_login_failed'
  // M3.5 PR 2 (2026-08-19) — fired by `POST /api/bids/:id/schedule`
  // (the "Move to schedule" action) AFTER the customer + contract +
  // schedule_entry writes succeed. The PR shipped the event
  // string in routes/bids.ts:2416 but the type + the SQLite
  // CHECK constraint both omitted it — every Move-to-schedule
  // action since v0.10.9 has been silently dropping this
  // telemetry insert at the DB layer. Fixed in v0.10.41.
  // Scores 0 — informational, not engagement.
  | 'schedule_entry_created';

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
  // §20 / PR G: fired by POST /api/bids/:id/send. The operator actually
  // sent the bid (share-link email for Free, native e-sign envelope for
  // Business+ after PR H). High-intent action; counts the same as
  // the older "bid_shared" event so existing dashboards keep working.
  bid_sent: 20,
  // v2 M2+ H7d.10 polish (2026-08-17) — audit-log writes that the
  // H1d/H1e/H1c slice closeouts deferred. Score 0 — these are
  // security-relevant events, not engagement signals. The H3
  // activity page surfaces them in the audit log; the trial
  // health score stays engagement-focused.
  oauth_account_unlinked: 0,
  session_revoked: 0,
  two_factor_disabled: 0,
  backup_codes_regenerated: 0,
  // H8.1 — email events. `email_sent` is the value signal (the
  // operator actually sent an email — worth the same as a bid_sent).
  // The other 3 are draft-state events (lower value, but still
  // tracked for the activity log).
  email_composed: 0,
  email_sent: 5,
  email_cancelled: 0,
  email_drafted: 0,
  reengage_sent: 20, // v2 M2+ H8.3.x polish (2026-08-17) — high-intent action
  // v2 M2+ H1.1 v3 (2026-08-17) — SAML audit log events (Q1.1.d).
  // Score 0 — these are security-relevant, not engagement signals.
  sso_login: 0,
  sso_login_failed: 0,
  // M3.5 PR 2 (2026-08-19) — Move-to-schedule telemetry. Score 0 —
  // informational, not an engagement signal. The activity log
  // surfaces it for the operator.
  schedule_entry_created: 0,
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
 * Whether the "Draft with AI" button is available on a given tier.
 *
 * Per the v3 pricing revision (2026-08-18) + TIER-AUDIT.md §3.1:
 * AI drafting is available on Pro, Business, and Corporate. Free
 * and Solo do not have AI drafting. The route layer checks this
 * BEFORE the cap check and returns 403 ("AI not available on this
 * tier") for non-Pro/Business/Corporate orgs.
 *
 * See PRICING-DECISION-LOG.md §3.1 and LLM-SHIFT-PLAN.md
 * "Tier-based metering (v2 — revised 2026-08-11)".
 */
export function isAiDraftingAvailableForTier(
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate' | string | null | undefined,
): boolean {
  return tier === 'pro' || tier === 'business' || tier === 'corporate';
}

/**
 * Tier-based monthly limit for the "Draft with AI" button.
 * Locked 2026-08-11: the cap is the tier's bid count, not a separate
 * monthly AI allowance. Pro=75 (tied to 75 bids/mo), Business=200
 * (tied to 200 bids/mo), Corporate=500 (tied to 500 bids/mo).
 * Free/Solo return 0 (locked out — see `isAiDraftingAvailableForTier`).
 *
 * Updated 2026-08-19 (v3 propagation, TIER-AUDIT.md §3.1): Business
 * now gets AI drafting at its bid cap (was 0). The per-minute burst
 * limit (5 drafts/min) still applies on top of the monthly cap.
 *
 * The cap is enforced by the /api/bids/draft-with-llm route layer.
 * This function returns the limit for a given tier; the route
 * reads the org's tier from the session and looks up the limit.
 */
export function llmMonthlyLimitForTier(tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate' | string | null | undefined): number {
  switch (tier) {
    case 'free':      return 0;
    case 'solo':      return 0;
    case 'pro':       return 75;   // tied to Pro's bid count
    case 'business':  return 200;  // tied to Business's bid count (v3)
    case 'corporate': return 500;  // tied to Corporate's bid count
    default:          return 0;    // unknown tier — treat as locked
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
  tier: 'free' | 'solo' | 'pro' | 'business' | 'corporate' | string | null | undefined,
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

/**
 * Per-minute rate limit for the "Draft with AI" button.
 *
 * The monthly cap protects the org's cost ceiling; this protects
 * against a single operator bursting 25 calls in 10 seconds. We
 * count `llm_bid_draft` events in the last 60 seconds; if it's
 * at or over the limit, the route layer returns 429 with
 * `error: 'rate_limited'` and the operator sees a "slow down" message.
 *
 * Implementation note: this reads the `usage_events` table directly
 * instead of a dedicated KV counter. D1 is already bound, the row
 * is small (one row per LLM click), and the read is a single COUNT
 * with an index on (org_id, type, created_at). A future optimization
 * is to swap the counter for a KV namespace (INCR + EXPIRE 60s) for
 * O(1) reads; for now, this is good enough.
 *
 * Default limit is 5 drafts/minute, per the QA report.
 */
export const LLM_PER_MINUTE_LIMIT = 5;

export async function getLlmUsageLastMinute(
  env: D1Database,
  orgId: string,
): Promise<{ used: number; limit: number; remaining: number }> {
  const db = getDb(env);
  const oneMinuteAgo = new Date(Date.now() - 60_000);
  const rows = await db
    .select({ n: sql<number>`COUNT(*)`.as('n') })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.orgId, orgId),
        eq(schema.usageEvents.type, 'llm_bid_draft'),
        gte(schema.usageEvents.createdAt, oneMinuteAgo),
      )
    );
  const used = Number(rows[0]?.n ?? 0);
  return { used, limit: LLM_PER_MINUTE_LIMIT, remaining: Math.max(0, LLM_PER_MINUTE_LIMIT - used) };
}

// ============================================================================
// PR D (§17.4) — daily rollup helpers
// ============================================================================
//
// `usage_rollups` is a per-(org, day) cache of the raw `usage_events`
// for that day. The trial-health page can read aggregates (counts per
// type, distinct active users, current health score) without scanning
// the raw events table. The cron runs these helpers daily to keep
// the rollup fresh.

/** Format a Date as a YYYY-MM-DD string in UTC. Matches the rollup's
 *  `date` column format. */
export function formatDayKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Aggregate one (org, day) from raw `usage_events` and return the
 * fields we'd write to the rollup row. Pure function — no DB writes
 * here. Used by both `getOrCreateDailyRollup` (single-day upsert) and
 * the cron's `processUsageRollups` (multi-org pass).
 *
 * The `healthScore` here is the same 0–100 rubric as
 * `computeTrialHealth`, but applied to ONE DAY instead of a 7-day
 * window. A single day of "all the right events" tops out at the
 * 100 cap. Useful for showing the operator a daily "what you did
 * today" pulse on the dashboard.
 */
export async function aggregateDay(
  env: D1Database,
  orgId: string,
  dateKey: string
): Promise<{ counts: Record<string, number>; activeUsers: string[]; healthScore: number }> {
  const db = getDb(env);
  // Compute the [start, end) UTC range for the day. We use the
  // cron's "todayUtcMidnight" convention — every day boundary is
  // UTC midnight, so dayKey "2026-08-10" means
  // [2026-08-10T00:00:00Z, 2026-08-11T00:00:00Z).
  const [y, m, d] = dateKey.split('-').map(Number);
  const start = new Date(Date.UTC(y!, m! - 1, d!, 0, 0, 0));
  const end = new Date(Date.UTC(y!, m! - 1, d! + 1, 0, 0, 0));

  const rows = await db
    .select({
      type: schema.usageEvents.type,
      userId: schema.usageEvents.userId,
    })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.orgId, orgId),
        gte(schema.usageEvents.createdAt, start),
        // Upper bound via raw SQL — D1's `lt` is the right operator
        // and the timestamp is stored as a bigint epoch ms.
        sql`${schema.usageEvents.createdAt} < ${end.getTime()}`,
      )
    );

  const counts: Record<string, number> = {};
  const userIds = new Set<string>();
  for (const row of rows) {
    counts[row.type] = (counts[row.type] ?? 0) + 1;
    userIds.add(row.userId);
  }

  let healthScore = 0;
  for (const [type] of Object.entries(counts)) {
    const points = POINTS[type as UsageEventType] ?? 0;
    healthScore += points;
  }
  healthScore = Math.min(100, healthScore);

  return { counts, activeUsers: Array.from(userIds), healthScore };
}

/**
 * Get the rollup for (orgId, dateKey), aggregating from raw
 * `usage_events` if no row exists. Idempotent: re-running for the
 * same (org, day) re-aggregates and overwrites the rollup with
 * the latest counts. This is the right behavior for a daily cron
 * that runs after late events arrive.
 */
export async function getOrCreateDailyRollup(
  env: D1Database,
  orgId: string,
  dateKey: string
): Promise<{ id: string; counts: Record<string, number>; activeUsers: string[]; healthScore: number; created: boolean }> {
  const db = getDb(env);
  const aggregated = await aggregateDay(env, orgId, dateKey);

  // Look for an existing row.
  const existing = await db
    .select({
      id: schema.usageRollups.id,
      counts: schema.usageRollups.counts,
      activeUsers: schema.usageRollups.activeUsers,
      healthScore: schema.usageRollups.healthScore,
    })
    .from(schema.usageRollups)
    .where(
      and(
        eq(schema.usageRollups.orgId, orgId),
        eq(schema.usageRollups.date, dateKey)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    // Update in place — re-aggregated counts are authoritative.
    const row = existing[0]!;
    await db
      .update(schema.usageRollups)
      .set({
        counts: aggregated.counts,
        activeUsers: aggregated.activeUsers,
        healthScore: aggregated.healthScore,
      })
      .where(eq(schema.usageRollups.id, row.id));
    return {
      id: row.id,
      counts: aggregated.counts,
      activeUsers: aggregated.activeUsers,
      healthScore: aggregated.healthScore,
      created: false,
    };
  }

  // Insert a new row. The unique index `usage_rollups_org_date_idx`
  // is the race-safety net — if a concurrent process inserted first,
  // we get a constraint error and the caller can re-read.
  const id = crypto.randomUUID().replace(/-/g, '');
  await db.insert(schema.usageRollups).values({
    id,
    orgId,
    date: dateKey,
    counts: aggregated.counts,
    activeUsers: aggregated.activeUsers,
    healthScore: aggregated.healthScore,
  });
  return {
    id,
    counts: aggregated.counts,
    activeUsers: aggregated.activeUsers,
    healthScore: aggregated.healthScore,
    created: true,
  };
}
