/**
 * Dashboard v2 — widget data fetch functions (DASHBOARD-V2.md §PR 1).
 *
 * One function per widget. Each takes `(env, orgId, tier?)` and returns
 * a typed payload. The route layer (`/app/api/dashboard/widgets/<id>`)
 * dispatches to these by widget id.
 *
 * Design rules:
 *  - One query per widget where possible. The "Recent activity" widget
 *    uses one query that unions bids + invoices via the audit_log table
 *    (the unified source of truth for "what just happened").
 *  - All money values are returned as cents (integer). The frontend
 *    formats. No float math.
 *  - All counts are `number`. No `bigint` (D1's row counts fit in JS
 *    safe integers for years to come).
 *  - All time values are epoch ms. The frontend formats. The tier arg
 *    is only used by `getAiDraftsUsage` to look up the cap; the others
 *    ignore it (PR 1 ships the same shape for every tier; tier-aware
 *    filtering happens in the v1 widget renderers).
 *  - Errors throw. The route layer catches + returns 502. Widgets
 *    are independent — one failure doesn't take down the page.
 *  - The functions are pure with respect to `env.DB`; no module-level
 *    state, no caching. Per-widget caching is a v2 concern.
 */
import { and, eq, gte, like, lte, sql, desc, inArray, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';
import { getLlmUsageThisMonth, llmMonthlyLimitForTier, isAiDraftingAvailableForTier } from './usage-events';
import type { Tier } from './auth-middleware';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The widget ids the API route accepts. Keep this in sync with
 *  `WIDGET_IDS` in `src/routes/app-dashboard-api.ts` and with the
 *  DASHBOARD-V2.md §"Data widget row" spec. */
export const WIDGET_IDS = [
  'numbers',
  'bidsByStatus',
  'todaySchedule',
  'recentActivity',
  'aiDrafts',
  'invoicesAging',
  'prospectsByStage',
  'globalSearch',
] as const;
export type WidgetId = (typeof WIDGET_IDS)[number];

/** Per-widget payload types. The route serializes these to JSON. */

export type NumbersWidget = {
  openBids: number;        // bids in status ∈ {draft, sent, viewed}
  mtdRevenueCents: number; // sum(invoices.total_cents WHERE status='paid' AND paid_at >= start of month UTC)
  wonThisMonth: number;     // count(bids WHERE status='won' AND decided_at >= start of month UTC)
  // DASHBOARD-WIDGET-DENSITY-V1.md §1 — expanded tier (size >= 9).
  // Populated by the per-widget endpoint when `size >= 9`; the
  // size-6 path leaves them undefined.
  mtdRevenueDaily?: MtdRevenueDaily;       // last 30 days, sparse
  mtdRevenueLastMonthCents?: number;       // prior calendar month
  // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — hero tier (size 12).
  // "Top 3 won this month" list, sorted desc by totalCents.
  topWonBids?: TopWonBid[];
};

/** DASHBOARD-WIDGET-DENSITY-V1.md §P2 — top won bid this month.
 *  Joined with customers for the customer name (the bid's display
 *  label is its title; the meta line is the customer name +
 *  relative close date). */
export type TopWonBid = {
  id: string;
  title: string;
  customerName: string;
  totalCents: number;
  decidedAt: number; // epoch ms
};

export type BidsByStatusWidget = {
  draft: number;
  sent: number;
  viewed: number;
  won: number;
  lost: number;
  total: number;
  // Expanded tier (size >= 9).
  conversionRate?: number;   // 0..1, won / (won + lost) over last 30d
  conversionDelta?: number;  // change vs prior 30d
  avgDaysToClose?: number;   // won bids, last 90d
};

export type TodayScheduleItem = {
  id: string;
  startAt: number;          // epoch ms
  endAt: number;            // epoch ms
  status: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
  buildingName: string;
  buildingId: string;
  crewName: string;
  crewUserId: string;
};

export type TodayScheduleWidget = {
  items: TodayScheduleItem[];
  /** Total entries scheduled for today (cancelled + skipped excluded
   *  from `items` but counted here for the "X visits today" header). */
  totalToday: number;
};

export type RecentActivityItem = {
  id: string;
  /** The action. Maps to `audit_log.action`. Examples:
   *  'bid.created', 'bid.sent', 'invoice.paid', 'customer.created'. */
  action: string;
  /** Human-readable summary line for the widget. */
  label: string;
  /** When the event happened (epoch ms). */
  ts: number;
  /** Optional link target for "view" affordance. */
  href: string | null;
  /** Optional small-print actor name. */
  actorName: string | null;
};

export type RecentActivityWidget = {
  items: RecentActivityItem[];
};

export type ProspectsByStageWidget = {
  new: number;
  contacted: number;
  quoted: number;
  won: number;
  lost: number;
  total: number;
  // Expanded tier (size >= 9).
  conversionRate?: number;
  conversionDelta?: number;
};

export type AiDraftsWidget = {
  used: number;
  limit: number;
  remaining: number;
  /** Always false when the org's tier doesn't have AI drafting. The
   *  frontend hides the widget entirely in that case. */
  available: boolean;
  // Expanded tier (size >= 9).
  dailyUsage?: Array<{ day: number; count: number }>;
  resetsInDays?: number;
  // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — hero tier (size 12).
  // "Top 3 users using AI" list. The spec originally called for
  // "top bids using AI" but the usage_events table has no
  // target_id column and the metadata for `llm_bid_draft` events
  // doesn't include the bid id (the LLM call is invoked BEFORE
  // the bid is created). We surface the next-best signal: the
  // operators who've used the AI draft tool most this month.
  // v1.1 (future) — add a per-bid AI flag on `bids` so the list
  // can show actual bid titles instead of user names.
  topAiUsers?: TopAiUser[];
};

/** DASHBOARD-WIDGET-DENSITY-V1.md §P2 — top AI user this month. */
export type TopAiUser = {
  userId: string;
  userName: string;
  count: number;
};

export type InvoicesAgingWidget = {
  overdue: number;
  dueThisWeek: number;
  paidThisMonth: number;
  /** Total outstanding dollars (overdue + due-this-week, in cents). */
  outstandingCents: number;
  // Expanded tier (size >= 9).
  agingBuckets?: AgingBuckets;
  // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — hero tier (size 12).
  // "Top 3 overdue invoices" list, sorted desc by totalCents.
  topOverdue?: TopOverdueInvoice[];
};

/** DASHBOARD-WIDGET-DENSITY-V1.md §P2 — top overdue invoice. */
export type TopOverdueInvoice = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  totalCents: number;
  daysOverdue: number;
};

/** Phase B v2 — Global search widget. A single search box
 *  that searches across the org's customers, buildings,
 *  prospects, bids, and invoices. The widget body is a
 *  glassmorphic search input with a results dropdown below.
 *  The server-side render just emits the input; the
 *  client-side JS handles the debounced fetch + result
 *  rendering. */
export type GlobalSearchHit = {
  /** The entity kind: customer | building | prospect | bid | invoice | member | profile. */
  kind: 'customer' | 'building' | 'prospect' | 'bid' | 'invoice' | 'member' | 'profile';
  /** Stable id for the deep-link href. */
  id: string;
  /** Primary label (e.g. customer name, bid title). */
  label: string;
  /** Optional secondary line (e.g. "Bid #abc · $4,200"). */
  sublabel: string;
  /** Deep-link href to the entity detail page. */
  href: string;
};

export type GlobalSearchWidget = {
  /** Empty on the initial server render — the client-side JS
   *  populates this as the user types. The route returns an
   *  empty array; the per-widget endpoint also returns an
   *  empty array (search results come from /api/dashboard/search). */
  results: GlobalSearchHit[];
  /** The initial query the widget should display (usually empty). */
  query: string;
};

/** Discriminated union. The route returns one of these by widget id. */
export type WidgetPayload =
  | { id: 'numbers'; data: NumbersWidget }
  | { id: 'bidsByStatus'; data: BidsByStatusWidget }
  | { id: 'todaySchedule'; data: TodayScheduleWidget }
  | { id: 'recentActivity'; data: RecentActivityWidget }
  | { id: 'prospectsByStage'; data: ProspectsByStageWidget }
  | { id: 'aiDrafts'; data: AiDraftsWidget }
  | { id: 'invoicesAging'; data: InvoicesAgingWidget }
  | { id: 'globalSearch'; data: GlobalSearchWidget };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Start-of-month in epoch ms (UTC). 1st of the current month 00:00:00. */
function startOfMonthUtc(now: number = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/** Start-of-tomorrow in epoch ms (UTC). Used as upper bound for "today" queries. */
function endOfTodayUtc(now: number = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** Start of "this week" (Monday 00:00 UTC) → end of Sunday. */
function startOfWeekUtc(now: number = Date.now()): number {
  const d = new Date(now);
  const day = d.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  // Treat Monday as week start. Sunday (0) → 6 days back.
  const offsetToMonday = day === 0 ? 6 : day - 1;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - offsetToMonday);
}

function endOfWeekUtc(now: number = Date.now()): number {
  return startOfWeekUtc(now) + 7 * 24 * 60 * 60 * 1000;
}

// ---------------------------------------------------------------------------
// Widget 1: numbers (open bids, MTD revenue, won this month)
// ---------------------------------------------------------------------------

export async function getNumbersWidget(
  env: Env,
  orgId: string,
): Promise<NumbersWidget> {
  const db = getDb(env.DB);
  const startOfMonth = startOfMonthUtc();

  // 1 query for the open-bids count (status in {draft, sent, viewed}).
  // SQLite IN (...) expansion keeps the query plan simple.
  const openBidsRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        inArray(schema.bids.status, ['draft', 'sent', 'viewed']),
      ),
    );

  // 1 query for MTD paid-revenue (invoices paid this month).
  const mtdRevenueRow = await db
    .select({ total: sql<number>`COALESCE(SUM(${schema.invoices.totalCents}), 0)` })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        eq(schema.invoices.status, 'paid'),
        gte(schema.invoices.paidAt, new Date(startOfMonth)),
      ),
    );

  // 1 query for won-this-month count.
  const wonRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        eq(schema.bids.status, 'won'),
        gte(schema.bids.decidedAt, new Date(startOfMonth)),
      ),
    );

  return {
    openBids: openBidsRow[0]?.n ?? 0,
    mtdRevenueCents: mtdRevenueRow[0]?.total ?? 0,
    wonThisMonth: wonRow[0]?.n ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Widget 2: bids by status (bar chart data)
// ---------------------------------------------------------------------------

export async function getBidsByStatusWidget(
  env: Env,
  orgId: string,
): Promise<BidsByStatusWidget> {
  const db = getDb(env.DB);

  // Single query, group by status. Returns one row per status with
  // a count. Default to 0 for statuses with no rows.
  const rows = await db
    .select({
      status: schema.bids.status,
      n: sql<number>`COUNT(*)`,
    })
    .from(schema.bids)
    .where(eq(schema.bids.orgId, orgId))
    .groupBy(schema.bids.status);

  const out: BidsByStatusWidget = {
    draft: 0, sent: 0, viewed: 0, won: 0, lost: 0, total: 0,
  };
  for (const r of rows) {
    if (r.status in out) {
      // The status column is typed as the enum; we know all values
      // are within BidsByStatusWidget. Cast to keep TS happy.
      (out as Record<string, number>)[r.status] = r.n;
      out.total += r.n;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Widget 3: today's schedule
// ---------------------------------------------------------------------------

export async function getTodayScheduleWidget(
  env: Env,
  orgId: string,
): Promise<TodayScheduleWidget> {
  const db = getDb(env.DB);
  const todayStart = (() => {
    const d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  })();
  const tomorrow = todayStart + 24 * 60 * 60 * 1000;

  // 1 query: schedule entries where start_at falls in [today, tomorrow).
  // JOIN to user (crew name) + building (name). 100-entry cap is fine
  // for "today"; an org with 100+ jobs in one day is a different problem.
  const rows = await db
    .select({
      id: schema.scheduleEntries.id,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      status: schema.scheduleEntries.status,
      buildingId: schema.scheduleEntries.buildingId,
      buildingName: schema.buildings.name,
      crewUserId: schema.scheduleEntries.crewUserId,
      crewName: schema.user.name,
    })
    .from(schema.scheduleEntries)
    .leftJoin(
      schema.buildings,
      eq(schema.buildings.id, schema.scheduleEntries.buildingId),
    )
    .leftJoin(
      schema.user,
      eq(schema.user.id, schema.scheduleEntries.crewUserId),
    )
    .where(
      and(
        eq(schema.scheduleEntries.orgId, orgId),
        gte(schema.scheduleEntries.startAt, new Date(todayStart)),
        lte(schema.scheduleEntries.startAt, new Date(tomorrow)),
      ),
    )
    .orderBy(schema.scheduleEntries.startAt)
    .limit(100);

  // Total-today count (any status) for the header line.
  const totalRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, orgId),
        gte(schema.scheduleEntries.startAt, new Date(todayStart)),
        lte(schema.scheduleEntries.startAt, new Date(tomorrow)),
      ),
    );

  const items: TodayScheduleItem[] = rows.map((r) => ({
    id: r.id,
    startAt: r.startAt instanceof Date ? r.startAt.getTime() : Number(r.startAt),
    endAt: r.endAt instanceof Date ? r.endAt.getTime() : Number(r.endAt),
    status: r.status,
    buildingId: r.buildingId,
    buildingName: r.buildingName ?? '(unknown building)',
    crewUserId: r.crewUserId,
    crewName: r.crewName ?? '(unassigned)',
  }));

  return {
    items,
    totalToday: totalRow[0]?.n ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Widget 4: recent activity (last 10 audit_log entries)
// ---------------------------------------------------------------------------

export async function getRecentActivityWidget(
  env: Env,
  orgId: string,
): Promise<RecentActivityWidget> {
  const db = getDb(env.DB);

  // One query, top 10 by created_at desc. We do a small projection
  // (the full audit_log.metadata JSON is large and the widget only
  // needs actor + action + target).
  const rows = await db
    .select({
      id: schema.auditLog.id,
      action: schema.auditLog.action,
      targetType: schema.auditLog.targetType,
      targetId: schema.auditLog.targetId,
      createdAt: schema.auditLog.createdAt,
      actorName: schema.user.name,
    })
    .from(schema.auditLog)
    .leftJoin(
      schema.user,
      eq(schema.user.id, schema.auditLog.actorId),
    )
    .where(eq(schema.auditLog.orgId, orgId))
    .orderBy(desc(schema.auditLog.createdAt))
    .limit(10);

  // Map raw action strings → human-readable labels. The audit log's
  // `action` field is the canonical vocabulary; the widget just
  // prettifies it. Unknown actions pass through.
  const items: RecentActivityItem[] = rows.map((r) => {
    const action = r.action;
    const label = prettifyAuditAction(action, r.targetType);
    const href = deriveHref(action, r.targetType, r.targetId);
    const ts = r.createdAt instanceof Date ? r.createdAt.getTime() : Number(r.createdAt);
    return {
      id: r.id,
      action,
      label,
      ts,
      href,
      actorName: r.actorName,
    };
  });

  return { items };
}

/** Convert an audit_log.action + target_type into a one-line summary.
 *  Keeps the widget independent of the exact verb vocabulary. */
function prettifyAuditAction(action: string, targetType: string | null): string {
  // Common patterns. New actions fall through as "did X on Y".
  const verb = action.split('.')[0] ?? action;
  const target = targetType ?? 'item';
  const verbs: Record<string, string> = {
    created: 'created',
    updated: 'updated',
    deleted: 'deleted',
    sent: 'sent',
    paid: 'marked paid',
    viewed: 'viewed',
    decided: 'decided',
    converted: 'converted',
  };
  const v = verbs[verb] ?? verb;
  return `${v} ${target.replace(/_/g, ' ')}`;
}

/** Optional link target for the activity row's "view" affordance. */
function deriveHref(action: string, targetType: string | null, targetId: string | null): string | null {
  if (!targetType || !targetId) return null;
  switch (targetType) {
    case 'bid':       return `/app/pipeline/bids/${targetId}`;
    case 'invoice':   return `/app/outbound/invoices/${targetId}`;
    case 'customer':  return `/app/pipeline/customers/${targetId}`;
    case 'building':  return `/app/pipeline/customers?building=${targetId}`;
    case 'prospect':  return `/app/pipeline/prospects/${targetId}`;
    case 'profile':   return `/app/pipeline/profiles`;
    case 'org':       return `/app/org-settings`;
    case 'member':    return `/app/team`;
    case 'crew':      return `/app/team`;
    case 'schedule_entry': return `/app/team/schedule/${targetId}`;
    default:          return null;
  }
}

// ---------------------------------------------------------------------------
// Widget 4.5: prospects by stage — bar chart of prospect pipeline
// ---------------------------------------------------------------------------
// 5 buckets matching the prospect lifecycle. Same shape as
// getBidsByStatusWidget so the two bar charts feel like siblings
// (bids is "what closed", prospects is "what's open"). One query,
// group by status.

export async function getProspectsByStageWidget(
  env: Env,
  orgId: string,
): Promise<ProspectsByStageWidget> {
  const db = getDb(env.DB);

  const rows = await db
    .select({
      status: schema.prospects.status,
      n: sql<number>`COUNT(*)`,
    })
    .from(schema.prospects)
    .where(eq(schema.prospects.orgId, orgId))
    .groupBy(schema.prospects.status);

  const out: ProspectsByStageWidget = {
    new: 0, contacted: 0, quoted: 0, won: 0, lost: 0, total: 0,
  };
  for (const r of rows) {
    if (r.status in out) {
      (out as Record<string, number>)[r.status] = r.n;
      out.total += r.n;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Widget 5: AI drafts used (Pro+ only)
// ---------------------------------------------------------------------------

export async function getAiDraftsWidget(
  env: Env,
  orgId: string,
  tier: Tier,
): Promise<AiDraftsWidget> {
  const available = isAiDraftingAvailableForTier(tier);
  if (!available) {
    // Hiding this widget on non-AI tiers: the data isn't useful, and
    // exposing it would tempt us to render an "upgrade" CTA here
    // (which is the marketing surface, not the dashboard).
    return { used: 0, limit: 0, remaining: 0, available: false };
  }
  const usage = await getLlmUsageThisMonth(env.DB, orgId, tier);
  return {
    used: usage.used,
    limit: usage.limit,
    remaining: usage.remaining,
    available: true,
  };
}

// ---------------------------------------------------------------------------
// Widget 6: invoices aging
// ---------------------------------------------------------------------------

export async function getInvoicesAgingWidget(
  env: Env,
  orgId: string,
): Promise<InvoicesAgingWidget> {
  const db = getDb(env.DB);
  const now = Date.now();
  const startOfMonth = startOfMonthUtc(now);
  const endOfWeek = endOfWeekUtc(now);

  // 1 query: overdue. status='overdue' OR (status='sent' AND dueDate < now).
  // 1 query: due this week. status='sent' AND dueDate in [now, endOfWeek).
  // 1 query: paid this month. status='paid' AND paidAt >= startOfMonth.
  // 1 query: outstanding total (overdue + due-this-week, for the $).
  // Could be 1 query with CASE WHEN aggregation, but 3 simple queries
  // are easier to read and the per-org index is hot.

  const overdueRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        or(
          eq(schema.invoices.status, 'overdue'),
          and(
            eq(schema.invoices.status, 'sent'),
            lte(schema.invoices.dueDate, new Date(now)),
          ),
        ),
      ),
    );

  const dueThisWeekRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        eq(schema.invoices.status, 'sent'),
        gte(schema.invoices.dueDate, new Date(now)),
        lte(schema.invoices.dueDate, new Date(endOfWeek)),
      ),
    );

  const paidThisMonthRow = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        eq(schema.invoices.status, 'paid'),
        gte(schema.invoices.paidAt, new Date(startOfMonth)),
      ),
    );

  const outstandingRow = await db
    .select({ total: sql<number>`COALESCE(SUM(${schema.invoices.totalCents}), 0)` })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        or(
          eq(schema.invoices.status, 'overdue'),
          and(
            eq(schema.invoices.status, 'sent'),
            lte(schema.invoices.dueDate, new Date(endOfWeek)),
          ),
        ),
      ),
    );

  return {
    overdue: overdueRow[0]?.n ?? 0,
    dueThisWeek: dueThisWeekRow[0]?.n ?? 0,
    paidThisMonth: paidThisMonthRow[0]?.n ?? 0,
    outstandingCents: outstandingRow[0]?.total ?? 0,
  };
}

// ---------------------------------------------------------------------------
// DASHBOARD-WIDGET-DENSITY-V1.md §P1 — expanded tier data.
// Only fetched when the widget is rendered at size >= 9 (the
// per-widget endpoint gates on `size` so the common size-6 case
// pays zero extra query cost).
// ---------------------------------------------------------------------------

/** Daily MTD-paid-revenue for the last `days` days, oldest first.
 *  Sparse — days with $0 paid are omitted from the query result.
 *  The renderer fills the gaps (so a 30-day window always shows
 *  30 points on the x-axis even if only 8 had revenue). */
export type MtdRevenueDaily = Array<{ day: number; cents: number }>;

/** Sum of paid invoices in the *prior* calendar month, UTC. Used
 *  to compute the "vs last month" delta chip on the numbers
 *  widget. Returns 0 if there were no paid invoices last month. */
export async function getMtdRevenueLastMonthCents(
  env: Env,
  orgId: string,
): Promise<number> {
  const db = getDb(env.DB);
  const now = new Date();
  const firstOfThisMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const firstOfLastMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1);
  const row = await db
    .select({ total: sql<number>`COALESCE(SUM(${schema.invoices.totalCents}), 0)` })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        eq(schema.invoices.status, 'paid'),
        gte(schema.invoices.paidAt, new Date(firstOfLastMonth)),
        sql`${schema.invoices.paidAt} < ${firstOfThisMonth}`,
      ),
    );
  return row[0]?.total ?? 0;
}

/** Daily paid-revenue for the last `days` days. Sparse: days with
 *  no paid invoices are NOT returned; the renderer pads to `days`
 *  points. */
export async function getMtdRevenueDaily(
  env: Env,
  orgId: string,
  days: number = 30,
): Promise<MtdRevenueDaily> {
  const db = getDb(env.DB);
  const now = new Date();
  const since = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1));
  // SQLite stores paid_at as an integer (ms epoch via timestamp_ms
  // mode). Group by UTC day-of-month. We use the day-of-epoch
  // trick (paid_at / 86400000) to get a numeric day key — cheaper
  // than strftime and indexable.
  const rows = await db
    .select({
      day: sql<number>`CAST(${schema.invoices.paidAt} / 86400000 AS INTEGER)`.as('day'),
      cents: sql<number>`COALESCE(SUM(${schema.invoices.totalCents}), 0)`.as('cents'),
    })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        eq(schema.invoices.status, 'paid'),
        gte(schema.invoices.paidAt, new Date(since)),
      ),
    )
    .groupBy(sql`day`);
  return rows.map((r) => ({ day: Number(r.day), cents: Number(r.cents) }));
}

/** Daily AI-draft usage for the current month (UTC), oldest first.
 *  Sparse — days with 0 usage omitted. */
export async function getAiUsageDaily(
  env: Env,
  orgId: string,
): Promise<Array<{ day: number; count: number }>> {
  const db = getDb(env.DB);
  const now = new Date();
  const firstOfMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const rows = await db
    .select({
      day: sql<number>`CAST(${schema.usageEvents.createdAt} / 86400000 AS INTEGER)`.as('day'),
      count: sql<number>`COUNT(*)`.as('count'),
    })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.orgId, orgId),
        eq(schema.usageEvents.type, 'llm_bid_draft'),
        gte(schema.usageEvents.createdAt, new Date(firstOfMonth)),
      ),
    )
    .groupBy(sql`day`);
  return rows.map((r) => ({ day: Number(r.day), count: Number(r.count) }));
}

/** Days remaining until the UTC month rolls over. Used in the
 *  AI-drafts hero to show "Resets in N days". Pure function, no
 *  DB hit. */
export function getAiResetsInDays(now: number = Date.now()): number {
  const d = new Date(now);
  const endOfMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return Math.max(0, Math.ceil((endOfMonth - now) / 86400000));
}

/** Aging buckets for all *outstanding* (overdue + due-this-week)
 *  invoices. Buckets are by days past due. Each bucket returns
 *  the count and the total cents in that bucket. Buckets:
 *  '0-30', '31-60', '61-90', '90+'. */
export type AgingBucket = '0-30' | '31-60' | '61-90' | '90+';
export type AgingBuckets = Array<{ bucket: AgingBucket; count: number; cents: number }>;

export async function getAgingBuckets(
  env: Env,
  orgId: string,
): Promise<AgingBuckets> {
  const db = getDb(env.DB);
  const now = Date.now();
  const oneDay = 86400000;
  // 1 query with a CASE bucket — D1 supports it. The CASE maps
  // (now - dueDate) in ms to a bucket label. COUNT + SUM per
  // bucket. We sum in cents; the renderer draws the bar widths
  // as a share of the total outstanding.
  const rows = await db
    .select({
      bucket: sql<AgingBucket>`
        CASE
          WHEN ${schema.invoices.dueDate} >= ${now} THEN '0-30'
          WHEN ${now} - ${schema.invoices.dueDate} <= ${30 * oneDay} THEN '0-30'
          WHEN ${now} - ${schema.invoices.dueDate} <= ${60 * oneDay} THEN '31-60'
          WHEN ${now} - ${schema.invoices.dueDate} <= ${90 * oneDay} THEN '61-90'
          ELSE '90+'
        END
      `.as('bucket'),
      count: sql<number>`COUNT(*)`.as('count'),
      cents: sql<number>`COALESCE(SUM(${schema.invoices.totalCents}), 0)`.as('cents'),
    })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        or(
          eq(schema.invoices.status, 'overdue'),
          and(
            eq(schema.invoices.status, 'sent'),
            lte(schema.invoices.dueDate, new Date(now + 7 * oneDay)),
          ),
        ),
      ),
    )
    .groupBy(sql`bucket`);
  // Normalize: ensure all 4 buckets are present (even if 0).
  const out: Record<AgingBucket, { count: number; cents: number }> = {
    '0-30':  { count: 0, cents: 0 },
    '31-60': { count: 0, cents: 0 },
    '61-90': { count: 0, cents: 0 },
    '90+':   { count: 0, cents: 0 },
  };
  for (const r of rows) {
    const b = r.bucket;
    if (b in out) {
      out[b as AgingBucket] = { count: Number(r.count), cents: Number(r.cents) };
    }
  }
  return (['0-30', '31-60', '61-90', '90+'] as AgingBucket[]).map((b) => ({
    bucket: b,
    count: out[b].count,
    cents: out[b].cents,
  }));
}

/** Bid conversion: % of `sent` bids (last 30d) that became `won`,
 *  plus the prior-30d rate for a delta. Returns 0–1 (frontend
 *  formats as %). */
export async function getBidConversion(
  env: Env,
  orgId: string,
): Promise<{ rate: number; delta: number }> {
  const db = getDb(env.DB);
  const now = new Date();
  const last30 = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 30);
  const prev30 = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 60);
  // We count bids whose *decision* (decidedAt) lands in the
  // window — for won bids that's a win event; for sent bids that
  // didn't convert it's a "stale send". A bid that was sent in
  // the prior 30d and converted in the last 30d is counted in
  // the last-30d won bucket (by decidedAt).
  const recentRow = await db
    .select({
      won: sql<number>`SUM(CASE WHEN ${schema.bids.status} = 'won' THEN 1 ELSE 0 END)`.as('won'),
      decided: sql<number>`COUNT(*)`.as('decided'),
    })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        gte(schema.bids.decidedAt, new Date(last30)),
        inArray(schema.bids.status, ['won', 'lost']),
      ),
    );
  const prevRow = await db
    .select({
      won: sql<number>`SUM(CASE WHEN ${schema.bids.status} = 'won' THEN 1 ELSE 0 END)`.as('won'),
      decided: sql<number>`COUNT(*)`.as('decided'),
    })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        gte(schema.bids.decidedAt, new Date(prev30)),
        sql`${schema.bids.decidedAt} < ${last30}`,
        inArray(schema.bids.status, ['won', 'lost']),
      ),
    );
  const recent = Number(recentRow[0]?.won ?? 0) / Math.max(1, Number(recentRow[0]?.decided ?? 0));
  const prev = Number(prevRow[0]?.won ?? 0) / Math.max(1, Number(prevRow[0]?.decided ?? 0));
  return { rate: recent, delta: recent - prev };
}

/** Prospect conversion: % of `contacted` prospects (last 30d) that
 *  became `won`. Same shape as `getBidConversion`. */
export async function getProspectConversion(
  env: Env,
  orgId: string,
): Promise<{ rate: number; delta: number }> {
  const db = getDb(env.DB);
  const now = new Date();
  const last30 = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 30);
  const prev30 = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 60);
  const recentRow = await db
    .select({
      won: sql<number>`SUM(CASE WHEN ${schema.prospects.status} = 'won' THEN 1 ELSE 0 END)`.as('won'),
      decided: sql<number>`COUNT(*)`.as('decided'),
    })
    .from(schema.prospects)
    .where(
      and(
        eq(schema.prospects.orgId, orgId),
        gte(schema.prospects.updatedAt, new Date(last30)),
        inArray(schema.prospects.status, ['won', 'lost']),
      ),
    );
  const prevRow = await db
    .select({
      won: sql<number>`SUM(CASE WHEN ${schema.prospects.status} = 'won' THEN 1 ELSE 0 END)`.as('won'),
      decided: sql<number>`COUNT(*)`.as('decided'),
    })
    .from(schema.prospects)
    .where(
      and(
        eq(schema.prospects.orgId, orgId),
        gte(schema.prospects.updatedAt, new Date(prev30)),
        sql`${schema.prospects.updatedAt} < ${last30}`,
        inArray(schema.prospects.status, ['won', 'lost']),
      ),
    );
  const recent = Number(recentRow[0]?.won ?? 0) / Math.max(1, Number(recentRow[0]?.decided ?? 0));
  const prev = Number(prevRow[0]?.won ?? 0) / Math.max(1, Number(prevRow[0]?.decided ?? 0));
  return { rate: recent, delta: recent - prev };
}

/** Average days from bid `createdAt` to `decidedAt` for won bids
 *  in the last 90 days. Rounded to 1 decimal. Returns 0 if no
 *  won bids in the window. */
export async function getAvgDaysToClose(
  env: Env,
  orgId: string,
): Promise<number> {
  const db = getDb(env.DB);
  const now = new Date();
  const since = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 90);
  const row = await db
    .select({
      avg: sql<number>`COALESCE(AVG(CAST((${schema.bids.decidedAt} - ${schema.bids.createdAt}) AS REAL) / 86400000), 0)`.as('avg'),
    })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        eq(schema.bids.status, 'won'),
        gte(schema.bids.decidedAt, new Date(since)),
      ),
    );
  return Math.round(Number(row[0]?.avg ?? 0) * 10) / 10;
}

// ---------------------------------------------------------------------------
// DASHBOARD-WIDGET-DENSITY-V1.md §P2 — hero tier (size 12) data.
// Only fetched when the widget is rendered at size === 12 (the
// per-widget endpoint gates on `size` so the size-6 and size-9
// paths pay zero extra query cost). The three fetchers return
// top-3 lists for the hero tier's "Top N" column.
// ---------------------------------------------------------------------------

/** Top N won bids this month, joined with customers for the
 *  display name. Sorted desc by `totalCents`. Returns at most
 *  `limit` rows (callers pass 3). */
export async function getTopWonBidsThisMonth(
  env: Env,
  orgId: string,
  limit: number = 3,
): Promise<TopWonBid[]> {
  const db = getDb(env.DB);
  const startOfMonth = startOfMonthUtc();
  const rows = await db
    .select({
      id: schema.bids.id,
      title: schema.bids.title,
      totalCents: schema.bids.totalCents,
      decidedAt: schema.bids.decidedAt,
      customerName: schema.customers.name,
    })
    .from(schema.bids)
    .leftJoin(
      schema.customers,
      eq(schema.customers.id, schema.bids.customerId),
    )
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        eq(schema.bids.status, 'won'),
        gte(schema.bids.decidedAt, new Date(startOfMonth)),
      ),
    )
    .orderBy(desc(schema.bids.totalCents))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    customerName: r.customerName ?? '(no customer)',
    totalCents: r.totalCents,
    decidedAt: r.decidedAt instanceof Date ? r.decidedAt.getTime() : Number(r.decidedAt),
  }));
}

/** Top N overdue invoices, joined with customers for the display
 *  name. "Overdue" = `status='overdue'` OR `status='sent'` with
 *  `dueDate < now`. Sorted desc by `totalCents`. `daysOverdue` is
 *  computed in JS (rounded up) so a 1ms-past-due invoice shows
 *  as "1 day" rather than "0 days". */
export async function getTopOverdueInvoices(
  env: Env,
  orgId: string,
  limit: number = 3,
): Promise<TopOverdueInvoice[]> {
  const db = getDb(env.DB);
  const now = Date.now();
  const oneDay = 86400000;
  const rows = await db
    .select({
      id: schema.invoices.id,
      invoiceNumber: schema.invoices.invoiceNumber,
      totalCents: schema.invoices.totalCents,
      dueDate: schema.invoices.dueDate,
      customerName: schema.customers.name,
    })
    .from(schema.invoices)
    .leftJoin(
      schema.customers,
      eq(schema.customers.id, schema.invoices.customerId),
    )
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        or(
          eq(schema.invoices.status, 'overdue'),
          and(
            eq(schema.invoices.status, 'sent'),
            lte(schema.invoices.dueDate, new Date(now)),
          ),
        ),
      ),
    )
    .orderBy(desc(schema.invoices.totalCents))
    .limit(limit);
  return rows.map((r) => {
    const dueMs = r.dueDate instanceof Date ? r.dueDate.getTime() : Number(r.dueDate);
    // Round up so an invoice 1ms past due shows as "1 day overdue",
    // not "0 days". Math.max(0, …) clamps future-due rows (they
    // shouldn't be here given the WHERE clause, but the LEFT JOIN
    // + status check can edge cases produce one).
    const daysOverdue = Math.max(0, Math.ceil((now - dueMs) / oneDay));
    return {
      id: r.id,
      invoiceNumber: r.invoiceNumber,
      customerName: r.customerName ?? '(no customer)',
      totalCents: r.totalCents,
      daysOverdue,
    };
  });
}

/** Top N users using AI this month. Counts `llm_bid_draft`
 *  events grouped by `userId`, joined with the user table for
 *  the display name. Sorted desc by count.
 *
 *  DASHBOARD-WIDGET-DENSITY-V1.md §P2 originally specified "top
 *  bids using AI" — that requires a per-bid AI flag, which the
 *  v1 schema doesn't have (the `llm_bid_draft` event is recorded
 *  BEFORE the bid is created and the metadata doesn't include
 *  bidId). v1 of this widget shows top USERS instead; v1.1
 *  follow-up (future) is to add a `bids.created_from_ai` boolean
 *  and link the event in the metadata so the list can show bid
 *  titles. Until then, this is the closest meaningful signal
 *  for "who in the org is leveraging AI." */
export async function getTopBidsUsingAi(
  env: Env,
  orgId: string,
  limit: number = 3,
): Promise<TopAiUser[]> {
  const db = getDb(env.DB);
  const startOfMonth = startOfMonthUtc();
  const rows = await db
    .select({
      userId: schema.usageEvents.userId,
      userName: schema.user.name,
      count: sql<number>`COUNT(*)`.as('count'),
    })
    .from(schema.usageEvents)
    .leftJoin(
      schema.user,
      eq(schema.user.id, schema.usageEvents.userId),
    )
    .where(
      and(
        eq(schema.usageEvents.orgId, orgId),
        eq(schema.usageEvents.type, 'llm_bid_draft'),
        gte(schema.usageEvents.createdAt, new Date(startOfMonth)),
      ),
    )
    .groupBy(schema.usageEvents.userId)
    .orderBy(desc(sql`count`))
    .limit(limit);
  return rows.map((r) => ({
    userId: r.userId,
    userName: r.userName ?? '(unknown user)',
    count: Number(r.count),
  }));
}

// ---------------------------------------------------------------------------
// Phase B v2 — global search.
//
// Searches across the org's customers, prospects, bids, invoices,
// team members, buildings, and price profiles. (2026-08-12: added
// members / buildings / profiles — the user asked "well everything
// really, right?" so the dashboard search now covers every
// top-level entity in the org. Schedule entries and the per-bid
// line items are intentionally NOT searched here — they're
// already reachable from the bid / schedule detail pages, and
// adding them would clutter the dropdown with too many low-value
// hits.) The query is a plain `LIKE %q%` against the relevant
// display fields. D1's `LIKE` is case-insensitive for ASCII by
// default; the OR-of-LIKEs is wrapped in a single query per
// entity kind so the cost is bounded by the number of entity
// kinds (7), not rows.
// ---------------------------------------------------------------------------

export async function getGlobalSearchResults(
  env: Env,
  orgId: string,
  query: string,
  limit: number = 5,
): Promise<GlobalSearchHit[]> {
  const q = query.trim();
  if (q.length < 1) return []; // 0 chars: don't search; 1+ chars: search
  const db = getDb(env.DB);
  const pattern = `%${q}%`;

  // Fire 7 searches in parallel. Each returns up to `limit` rows.
  // We dedupe by (kind, id) at the bottom.
  const [customers, prospects, bids, invoices, members, buildings, profiles] = await Promise.all([
    db
      .select({
        id: schema.customers.id,
        name: schema.customers.name,
        contactName: schema.customers.contactName,
      })
      .from(schema.customers)
      .where(
        and(
          eq(schema.customers.orgId, orgId),
          or(
            like(schema.customers.name, pattern),
            like(schema.customers.contactName, pattern),
            like(schema.customers.contactEmail, pattern),
            like(schema.customers.contactPhone, pattern),
          ),
        ),
      )
      .limit(limit),

    db
      .select({
        id: schema.prospects.id,
        name: schema.prospects.name,
        status: schema.prospects.status,
      })
      .from(schema.prospects)
      .where(
        and(
          eq(schema.prospects.orgId, orgId),
          or(
            like(schema.prospects.name, pattern),
            like(schema.prospects.contactName, pattern),
            like(schema.prospects.contactEmail, pattern),
          ),
        ),
      )
      .limit(limit),

    db
      .select({
        id: schema.bids.id,
        title: schema.bids.title,
        status: schema.bids.status,
        totalCents: schema.bids.totalCents,
      })
      .from(schema.bids)
      .where(
        and(
          eq(schema.bids.orgId, orgId),
          or(
            like(schema.bids.title, pattern),
            like(schema.bids.id, pattern),
            like(schema.bids.coverSubtitle, pattern),
          ),
        ),
      )
      .limit(limit),

    db
      .select({
        id: schema.invoices.id,
        invoiceNumber: schema.invoices.invoiceNumber,
        status: schema.invoices.status,
        totalCents: schema.invoices.totalCents,
      })
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.orgId, orgId),
          or(
            like(schema.invoices.invoiceNumber, pattern),
            like(schema.invoices.notes, pattern),
            like(schema.invoices.id, pattern),
          ),
        ),
      )
      .limit(limit),

    // Team members — JOIN user ⨝ members by org. The user table
    // has the display name + email; the members table filters by
    // org and (optionally) by type. We search all members
    // regardless of type so a query like "M" or "office" finds
    // both office and crew members.
    db
      .select({
        id: schema.user.id,
        name: schema.user.name,
        email: schema.user.email,
        type: schema.members.type,
        role: schema.members.role,
      })
      .from(schema.members)
      .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
      .where(
        and(
          eq(schema.members.orgId, orgId),
          or(
            like(schema.user.name, pattern),
            like(schema.user.email, pattern),
          ),
        ),
      )
      .limit(limit),

    // Buildings — a building is the address-level entity a bid
    // targets. Search by name + address; the result links to the
    // parent customer/prospect detail (the building doesn't have
    // its own /app/building/:id page yet).
    db
      .select({
        id: schema.buildings.id,
        name: schema.buildings.name,
        address: schema.buildings.address,
        customerId: schema.buildings.customerId,
        prospectId: schema.buildings.prospectId,
      })
      .from(schema.buildings)
      .where(
        and(
          eq(schema.buildings.orgId, orgId),
          or(
            like(schema.buildings.name, pattern),
            like(schema.buildings.address, pattern),
          ),
        ),
      )
      .limit(limit),

    // Price profiles — the org's "wage / overhead / profit" presets
    // used by the bid calculator. Search by name; default profile
    // gets a "(default)" tag in the sublabel.
    db
      .select({
        id: schema.priceProfiles.id,
        name: schema.priceProfiles.name,
        isDefault: schema.priceProfiles.isDefault,
      })
      .from(schema.priceProfiles)
      .where(
        and(
          eq(schema.priceProfiles.orgId, orgId),
          like(schema.priceProfiles.name, pattern),
        ),
      )
      .limit(limit),
  ]);

  const hits: GlobalSearchHit[] = [];
  for (const c of customers) {
    if (!c.name) continue;
    hits.push({
      kind: 'customer',
      id: c.id,
      label: c.name,
      sublabel: c.contactName ? `Contact: ${c.contactName}` : 'Customer',
      // V3 popup pattern (per archive/IA-V3.md §3, §7.1, §14.7a) — link
      // directly to the V3 customers list with the customer id
      // as the popup param. No redirect hop.
      href: `/app/customers/list?customer=${encodeURIComponent(c.id)}`,
    });
  }
  for (const p of prospects) {
    if (!p.name) continue;
    hits.push({
      kind: 'prospect',
      id: p.id,
      label: p.name,
      sublabel: p.status ? `Stage: ${p.status}` : 'Prospect',
      // V3 popup pattern.
      href: `/app/prospects/list?prospect=${encodeURIComponent(p.id)}`,
    });
  }
  for (const b of bids) {
    if (!b.title) continue;
    const dollars = b.totalCents ? `$${(b.totalCents / 100).toFixed(0)}` : '';
    hits.push({
      kind: 'bid',
      id: b.id,
      label: b.title,
      sublabel: [b.status, dollars].filter(Boolean).join(' · '),
      // V3 popup pattern.
      href: `/app/prospects/bids?bid=${encodeURIComponent(b.id)}`,
    });
  }
  for (const i of invoices) {
    if (!i.invoiceNumber && !i.id) continue;
    const dollars = i.totalCents ? `$${(i.totalCents / 100).toFixed(0)}` : '';
    hits.push({
      kind: 'invoice',
      id: i.id,
      label: i.invoiceNumber || `Invoice ${i.id.slice(0, 8)}`,
      sublabel: [i.status, dollars].filter(Boolean).join(' · '),
      // V3 path (the V2 /app/outbound/invoices/* is killed per PR-D).
      href: `/app/customers/invoices?invoice=${encodeURIComponent(i.id)}`,
    });
  }
  for (const m of members) {
    if (!m.name) continue;
    const role = m.role ? ` · ${m.role}` : '';
    const kind = m.type === 'crew' ? 'Crew' : 'Team';
    hits.push({
      kind: 'member',
      id: m.id,
      label: m.name,
      sublabel: `${kind}${role} · ${m.email}`,
      // Members live on the roster (the V3 team popup's Roster
      // subtab is the canonical list view). The roster's
      // ?member=<id> popup pattern opens the member detail
      // (per app-team-roster.ts). A search hit on a member
      // opens the member detail popup directly.
      href: `/app/team/roster?member=${encodeURIComponent(m.id)}`,
    });
  }
  for (const b of buildings) {
    if (!b.name) continue;
    const sub = b.address || 'Building';
    // Buildings live inside the parent customer/prospect detail
    // (the V2 standalone /app/buildings page is killed per IA-V3
    // §7.2). The V3 path is the customer/prospect list with the
    // parent id as the popup param. If the building is orphaned
    // (no customer/prospect — shouldn't happen post-PR-F, but
    // defensive), fall back to the customers list.
    const parentHref = b.customerId
      ? `/app/customers/list?customer=${encodeURIComponent(b.customerId)}&building=${encodeURIComponent(b.id)}`
      : b.prospectId
        ? `/app/prospects/list?prospect=${encodeURIComponent(b.prospectId)}&building=${encodeURIComponent(b.id)}`
        : '/app/customers/list';
    hits.push({
      kind: 'building',
      id: b.id,
      label: b.name,
      sublabel: sub,
      href: parentHref,
    });
  }
  for (const p of profiles) {
    if (!p.name) continue;
    hits.push({
      kind: 'profile',
      id: p.id,
      label: p.name,
      sublabel: p.isDefault ? 'Price profile · default' : 'Price profile',
      // V3 path (the V2 /app/pipeline/profiles is killed per PR-A).
      href: '/app/prospects/profiles',
    });
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Dispatcher — used by the route layer.
// ---------------------------------------------------------------------------

/** Fetch a single widget's payload by id. Throws on unknown id. */
export async function getWidget(
  widgetId: WidgetId,
  env: Env,
  orgId: string,
  tier: Tier,
): Promise<WidgetPayload> {
  switch (widgetId) {
    case 'numbers':         return { id: 'numbers', data: await getNumbersWidget(env, orgId) };
    case 'bidsByStatus':    return { id: 'bidsByStatus', data: await getBidsByStatusWidget(env, orgId) };
    case 'todaySchedule':   return { id: 'todaySchedule', data: await getTodayScheduleWidget(env, orgId) };
    case 'recentActivity':  return { id: 'recentActivity', data: await getRecentActivityWidget(env, orgId) };
    case 'prospectsByStage': return { id: 'prospectsByStage', data: await getProspectsByStageWidget(env, orgId) };
    case 'aiDrafts':        return { id: 'aiDrafts', data: await getAiDraftsWidget(env, orgId, tier) };
    case 'invoicesAging':   return { id: 'invoicesAging', data: await getInvoicesAgingWidget(env, orgId) };
    case 'globalSearch':    return { id: 'globalSearch', data: { results: [], query: '' } };
    default: {
      // Exhaustiveness check. The cast to `never` will fail the type
      // checker if WidgetId gets a new value and this switch is not
      // updated.
      const _exhaustive: never = widgetId;
      void _exhaustive;
      throw new Error(`Unknown widget id: ${String(widgetId)}`);
    }
  }
}

/** DASHBOARD-WIDGET-DENSITY-V1.md §P1 — merge expanded-tier data
 *  into a base widget payload when the widget is rendered at
 *  size >= 9. The base fetchers (getNumbersWidget, etc.) are
 *  unchanged; this is a separate enrichment step so the common
 *  size-6 path doesn't pay the cost.
 *
 *  §P2 (hero tier, size 12) — at size 12, also fetch the top-3
 *  lists for the hero "Top N" column. Each branch fires its
 *  expanded queries in parallel (one Promise.all per widget) —
 *  they share no state, so the cost is bounded by the slowest
 *  query in the branch.
 *
 *  Returns the same payload reference (mutated in place) so the
 *  caller's `payload.data` updates without re-wiring the
 *  renderer. */
export async function enrichWidgetExpanded(
  payload: WidgetPayload,
  env: Env,
  orgId: string,
  size: 3 | 6 | 9 | 12,
): Promise<WidgetPayload> {
  if (size < 9) return payload;
  switch (payload.id) {
    case 'numbers': {
      // P1 enrichment: sparkline series + vs-last-month cents.
      // P2 enrichment: top-3 won bids this month.
      const fetches: [
        Promise<MtdRevenueDaily>,
        Promise<number>,
        Promise<TopWonBid[]> | Promise<undefined>,
      ] = [
        getMtdRevenueDaily(env, orgId, 30),
        getMtdRevenueLastMonthCents(env, orgId),
        size === 12 ? getTopWonBidsThisMonth(env, orgId, 3) : Promise.resolve(undefined),
      ];
      const [mtdRevenueDaily, mtdRevenueLastMonthCents, topWonBids] = await Promise.all(fetches);
      (payload.data as NumbersWidget).mtdRevenueDaily = mtdRevenueDaily;
      (payload.data as NumbersWidget).mtdRevenueLastMonthCents = mtdRevenueLastMonthCents;
      if (size === 12 && topWonBids) {
        (payload.data as NumbersWidget).topWonBids = topWonBids as TopWonBid[];
      }
      return payload;
    }
    case 'bidsByStatus': {
      const [conversion, avgDays] = await Promise.all([
        getBidConversion(env, orgId),
        getAvgDaysToClose(env, orgId),
      ]);
      (payload.data as BidsByStatusWidget).conversionRate = conversion.rate;
      (payload.data as BidsByStatusWidget).conversionDelta = conversion.delta;
      (payload.data as BidsByStatusWidget).avgDaysToClose = avgDays;
      return payload;
    }
    case 'prospectsByStage': {
      const conversion = await getProspectConversion(env, orgId);
      (payload.data as ProspectsByStageWidget).conversionRate = conversion.rate;
      (payload.data as ProspectsByStageWidget).conversionDelta = conversion.delta;
      return payload;
    }
    case 'aiDrafts': {
      // P1 enrichment: daily usage + resets-in-days.
      // P2 enrichment: top-3 users using AI this month.
      const fetches: [
        Promise<Array<{ day: number; count: number }>>,
        Promise<number>,
        Promise<TopAiUser[]> | Promise<undefined>,
      ] = [
        getAiUsageDaily(env, orgId),
        Promise.resolve(getAiResetsInDays()),
        size === 12 ? getTopBidsUsingAi(env, orgId, 3) : Promise.resolve(undefined),
      ];
      const [dailyUsage, resetsInDays, topAiUsers] = await Promise.all(fetches);
      (payload.data as AiDraftsWidget).dailyUsage = dailyUsage;
      (payload.data as AiDraftsWidget).resetsInDays = resetsInDays;
      if (size === 12 && topAiUsers) {
        (payload.data as AiDraftsWidget).topAiUsers = topAiUsers as TopAiUser[];
      }
      return payload;
    }
    case 'invoicesAging': {
      // P1 enrichment: aging buckets.
      // P2 enrichment: top-3 overdue invoices.
      const fetches: [
        Promise<AgingBuckets>,
        Promise<TopOverdueInvoice[]> | Promise<undefined>,
      ] = [
        getAgingBuckets(env, orgId),
        size === 12 ? getTopOverdueInvoices(env, orgId, 3) : Promise.resolve(undefined),
      ];
      const [agingBuckets, topOverdue] = await Promise.all(fetches);
      (payload.data as InvoicesAgingWidget).agingBuckets = agingBuckets;
      if (size === 12 && topOverdue) {
        (payload.data as InvoicesAgingWidget).topOverdue = topOverdue as TopOverdueInvoice[];
      }
      return payload;
    }
    case 'todaySchedule':
    case 'recentActivity':
    case 'globalSearch':
      // List / search widgets already scale via densityOf; no
      // extra data needed at expanded tier.
      return payload;
    default: {
      // All 8 WidgetId values are handled above (each case
      // returns); the default is unreachable in practice but
      // kept for type safety on future widget additions.
      const _check: never = payload;
      void _check;
      return payload;
    }
  }
}

// ---------------------------------------------------------------------------
// Org-level cache miss guard (PR 1 — the v1 layout exists, but we
// don't use it yet. The layout shape lives in dashboard_layouts;
// reading the row on every page render is cheap. PR 1 doesn't read
// it from this module — the page render does, separately — but the
// default is here for reference. v2 will move it inside this file.)
// ---------------------------------------------------------------------------

/** The default layout used when an org has no `dashboard_layouts` row.
 *  P3-LOCK (2026-08-24) — "bento default" replaces the v2 free-form
 *  drag-and-drop grid. The user-facing Edit Dashboard affordance is
 *  removed (see app.ts account-card-actions); this default is the
 *  ONLY layout shipped. Five .dash-row containers (12-col each), no
 *  .dash-bottom-grid. The numbers widget's effective size is 9 on
 *  Pro+ tiers (sharing a row with aiDrafts at 3) and 12 on
 *  Free/Solo/Business (full-width hero, no aiDrafts). The renderer
 *  in `dashboard-render.ts` enforces the tier-based override.
 *
 *  Layout sketch (Pro+ tier, the bento moment is row 2 = 9+3):
 *    Row 1: globalSearch     (12)
 *    Row 2: numbers (9)       + aiDrafts (3)         [Pro+ only]
 *    Row 3: invoicesAging (6)+ bidsByStatus (6)
 *    Row 4: prospectsByStage (6) + todaySchedule (6)
 *    Row 5: recentActivity (12)
 *
 *  Free/Solo/Business tier (no aiDrafts) — numbers fills row 2
 *  alone, otherwise identical:
 *    Row 1: globalSearch     (12)
 *    Row 2: numbers (12)
 *    Row 3: invoicesAging (6)+ bidsByStatus (6)
 *    Row 4: prospectsByStage (6) + todaySchedule (6)
 *    Row 5: recentActivity (12)
 *
 *  The `position` field is forward-compat — the render uses
 *  hand-placed row assignments, NOT the layout's position order.
 *  See `renderDashboardWidgets` in `dashboard-render.ts` for the
 *  authoritative structure. To bring back the Edit Dashboard
 *  affordance, see the HIDDEN-2026-08-24 marker in app.ts. */
export const DEFAULT_LAYOUT_JSON = JSON.stringify({
  widgets: [
    { id: 'globalSearch',     size: 12, position: 0 },
    { id: 'numbers',          size: 9,  position: 1 }, // overridden to 12 on non-AI tiers
    { id: 'aiDrafts',         size: 3,  position: 2 }, // hidden on non-AI tiers
    { id: 'invoicesAging',    size: 6,  position: 3 },
    { id: 'bidsByStatus',     size: 6,  position: 4 },
    { id: 'prospectsByStage', size: 6,  position: 5 },
    { id: 'todaySchedule',    size: 6,  position: 6 },
    { id: 'recentActivity',   size: 12, position: 7 },
  ],
  hiddenWidgets: [],
});
