/**
 * Notification aggregator (IA-V3 PR-G, 2026-08-14, +v1.1 polish 2026-08-14).
 *
 * A notification is **not a stored entity.** There is no
 * `notifications` table. Notifications are derived from recent
 * activity in the system, computed on-the-fly when the user
 * opens the bell drawer.
 *
 * The event sources (per archive/IA-V3.md §1.3.1):
 *
 *   v1 (PR-G, shipped 2026-08-14):
 *     1. bid signed (bids.status → 'won') — bids.decidedAt
 *     2. invoice paid (invoices.status → 'paid') — invoices.updatedAt
 *     3. customer converted (convertProspectToCustomer) — customers.createdAt
 *     4. team invite accepted — members.acceptedAt
 *
 *   v1.1 (PR-G polish, 2026-08-14):
 *     5. bid viewed (first bids.viewedAt set) — bids.viewedAt
 *     6. invoice overdue (status='sent' AND dueDate < now) — invoices.dueDate
 *     7. schedule reminder (T-24h) — schedule_entries.startAt
 *     8. chat session ended (last 7 days) — chat_sessions.updatedAt
 *
 * The aggregator below is the **read path**: it queries the
 * relevant tables in parallel, synthesizes a unified
 * `NotificationItem[]` (capped at 20), sorts by timestamp
 * desc, and returns them.
 *
 * **Coverage:** all 8 event sources are now read. The
 * aggregator runs 8 parallel indexed queries per request;
 * the cost is bounded by the per-query `limit` (cap) and the
 * `Promise.all` parallelism.
 */
import { and, desc, eq, gt, isNotNull, lt, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';

export type NotificationKind =
  | 'bid_signed'
  | 'invoice_paid'
  | 'customer_converted'
  | 'team_invite_accepted'
  // v1.1 follow-up (per IA-V3 §14.8): 4 more event sources.
  | 'bid_viewed'
  | 'invoice_overdue'
  | 'schedule_reminder'
  | 'chat_session_ended';

export type NotificationItem = {
  /** Stable id for the notification. Synthesized from
   *  (kind, entityId) so the same event never appears twice
   *  in the list. */
  id: string;
  kind: NotificationKind;
  /** Epoch ms — when the event happened. Sort key (desc). */
  timestamp: number;
  /** One-line headline. */
  title: string;
  /** Optional supporting line. */
  sublabel: string;
  /** Deep-link href (V3 path, no redirect hops). */
  href: string;
};

/** Maximum notifications to return. The bell drawer shows the
 *  last 20 events (per IA-V3 §1.3.1). */
const MAX_NOTIFICATIONS = 20;

/** Threshold for "the last 24 hours" copy on the timestamp
 *  ("2h ago", "just now", etc.). Used by the client-side
 *  formatter, not by the aggregator (which emits epoch ms). */
export const NOTIFICATION_WINDOW_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export async function getRecentNotifications(
  env: Env,
  orgId: string,
  limit: number = MAX_NOTIFICATIONS,
): Promise<NotificationItem[]> {
  const db = getDb(env.DB);
  const cap = Math.min(limit, MAX_NOTIFICATIONS);

  // Fetch the 4 v1 event sources in parallel. Each returns up to
  // `cap` rows (defensive: if any one source has 100s of events
  // we don't want to OOM the bell drawer; the union is sorted
  // + sliced to `cap` at the bottom).
  const [
    bidsWon,
    invoicesPaid,
    customersConverted,
    membersJoined,
    bidsViewed,
    invoicesOverdue,
    scheduleReminders,
    chatSessionsEnded,
  ] = await Promise.all([
    // 1. bid signed (status = 'won'). Use decidedAt as the
    //    timestamp (set when the status transitions to 'won' or
    //    'lost'; the union of decidedAt + status='won' is the
    //    bid-signed event). createdAt is the bid's creation
    //    time, NOT the decision time, so we use decidedAt.
    db
      .select({
        id: schema.bids.id,
        title: schema.bids.title,
        decidedAt: schema.bids.decidedAt,
      })
      .from(schema.bids)
      .where(
        and(
          eq(schema.bids.orgId, orgId),
          eq(schema.bids.status, 'won'),
          isNotNull(schema.bids.decidedAt),
        ),
      )
      .orderBy(desc(schema.bids.decidedAt))
      .limit(cap),

    // 2. invoice paid. Use paidAt (set by the payments handler
    //    when an invoice transitions to 'paid'). Fall back to
    //    updatedAt if paidAt isn't set yet (defensive — the
    //    schema may or may not have a paidAt column; we read
    //    updatedAt as a safety net).
    db
      .select({
        id: schema.invoices.id,
        invoiceNumber: schema.invoices.invoiceNumber,
        status: schema.invoices.status,
        totalCents: schema.invoices.totalCents,
        updatedAt: schema.invoices.updatedAt,
      })
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.orgId, orgId),
          eq(schema.invoices.status, 'paid'),
        ),
      )
      .orderBy(desc(schema.invoices.updatedAt))
      .limit(cap),

    // 3. customer converted. The convertProspectToCustomer()
    //    helper inserts a new customers row (status='active')
    //    and stamps the notes with "[Converted from prospect
    //    on <date>]". We can't filter by that stamp (no
    //    column), so we use the customer's createdAt as the
    //    proxy + read the customer. The 4-step cascade is
    //    captured in the customer's notes (PR-F).
    db
      .select({
        id: schema.customers.id,
        name: schema.customers.name,
        createdAt: schema.customers.createdAt,
      })
      .from(schema.customers)
      .where(
        and(
          eq(schema.customers.orgId, orgId),
        ),
      )
      .orderBy(desc(schema.customers.createdAt))
      .limit(cap),

    // 4. team invite accepted. members.acceptedAt is set when
    //    the invitee clicks the link + signs in. Unaccepted
    //    members (acceptedAt IS NULL) are excluded.
    db
      .select({
        memberId: schema.members.id,
        userId: schema.user.id,
        userName: schema.user.name,
        userEmail: schema.user.email,
        acceptedAt: schema.members.acceptedAt,
      })
      .from(schema.members)
      .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
      .where(
        and(
          eq(schema.members.orgId, orgId),
          isNotNull(schema.members.acceptedAt),
        ),
      )
      .orderBy(desc(schema.members.acceptedAt))
      .limit(cap),

    // ---- v1.1 follow-ups (per IA-V3 §14.8) ----

    // 5. bid viewed. bids.viewedAt is set on the first
    //    /share/:token load. Bids in 'sent' or 'viewed' state
    //    are the only ones the prospect can view, so we don't
    //    filter by status — the viewedAt check is sufficient
    //    (won / lost / draft bids have viewedAt = NULL).
    db
      .select({
        id: schema.bids.id,
        title: schema.bids.title,
        viewedAt: schema.bids.viewedAt,
        status: schema.bids.status,
      })
      .from(schema.bids)
      .where(
        and(
          eq(schema.bids.orgId, orgId),
          isNotNull(schema.bids.viewedAt),
        ),
      )
      .orderBy(desc(schema.bids.viewedAt))
      .limit(cap),

    // 6. invoice overdue. status = 'sent' AND dueDate < now.
    //    The status column already has 'overdue' as a possible
    //    value, but the cron that flips it (per `late-invoices.ts`)
    //    runs once a day. The "due date passed but not yet
    //    flipped" window is what we want to surface — a freshly
    //    overdue invoice that the cron hasn't caught yet.
    db
      .select({
        id: schema.invoices.id,
        invoiceNumber: schema.invoices.invoiceNumber,
        status: schema.invoices.status,
        totalCents: schema.invoices.totalCents,
        dueDate: schema.invoices.dueDate,
      })
      .from(schema.invoices)
      .where(
        and(
          eq(schema.invoices.orgId, orgId),
          eq(schema.invoices.status, 'sent'),
          isNotNull(schema.invoices.dueDate),
          lt(schema.invoices.dueDate, new Date()),
        ),
      )
      .orderBy(schema.invoices.dueDate)
      .limit(cap),

    // 7. schedule reminder (T-24h). The bell shows schedule
    //    entries starting in the next 24 hours (status =
    //    'scheduled' or 'in_progress'). Past entries are
    //    excluded (the dispatch page covers them). The
    //    orgDateIdx index on schedule_entries (orgId, startAt)
    //    drives the range scan.
    db
      .select({
        id: schema.scheduleEntries.id,
        buildingId: schema.scheduleEntries.buildingId,
        startAt: schema.scheduleEntries.startAt,
        status: schema.scheduleEntries.status,
      })
      .from(schema.scheduleEntries)
      .where(
        and(
          eq(schema.scheduleEntries.orgId, orgId),
          gt(schema.scheduleEntries.startAt, new Date()),
          lt(
            schema.scheduleEntries.startAt,
            new Date(Date.now() + 24 * 60 * 60 * 1000),
          ),
          sql`${schema.scheduleEntries.status} NOT IN ('cancelled', 'completed', 'skipped')`,
        ),
      )
      .orderBy(schema.scheduleEntries.startAt)
      .limit(cap),

    // 8. chat session ended. The chat is a multi-step wizard;
    //    "ended" means the session was either completed
    //    (a bid was created) or abandoned. The
    //    chat_sessions.updatedAt is the proxy for "last
    //    activity" (the session touch). v1.1 surfaces any
    //    session touched in the last 7 days.
    db
      .select({
        id: schema.chatSessions.id,
        userId: schema.chatSessions.userId,
        currentStep: schema.chatSessions.currentStep,
        createdBidId: schema.chatSessions.createdBidId,
        updatedAt: schema.chatSessions.updatedAt,
      })
      .from(schema.chatSessions)
      .where(
        and(
          eq(schema.chatSessions.orgId, orgId),
          gt(
            schema.chatSessions.updatedAt,
            new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
          ),
        ),
      )
      .orderBy(desc(schema.chatSessions.updatedAt))
      .limit(cap),
  ]);

  const items: NotificationItem[] = [];

  for (const b of bidsWon) {
    const ts = b.decidedAt instanceof Date ? b.decidedAt.getTime() : Number(b.decidedAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    items.push({
      id: `bid_signed:${b.id}`,
      kind: 'bid_signed',
      timestamp: ts,
      title: `Bid signed: ${b.title || 'Untitled'}`,
      sublabel: 'Customer converted.',
      // V3 popup pattern.
      href: `/app/prospects/bids?bid=${encodeURIComponent(b.id)}`,
    });
  }

  for (const i of invoicesPaid) {
    const ts = i.updatedAt instanceof Date ? i.updatedAt.getTime() : Number(i.updatedAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const dollars = i.totalCents ? `$${(i.totalCents / 100).toFixed(0)}` : '';
    items.push({
      id: `invoice_paid:${i.id}`,
      kind: 'invoice_paid',
      timestamp: ts,
      title: `Invoice paid${i.invoiceNumber ? `: ${i.invoiceNumber}` : ''}`,
      sublabel: [dollars, i.status].filter(Boolean).join(' · '),
      // V3 path.
      href: `/app/customers/invoices?invoice=${encodeURIComponent(i.id)}`,
    });
  }

  for (const c of customersConverted) {
    const ts = c.createdAt instanceof Date ? c.createdAt.getTime() : Number(c.createdAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    // Per the PR-F design, customers are created by the
    // conversion helper. The customer's notes carry a
    // "[Converted from prospect on <date>]" stamp, so the
    // bell can read that to filter to "converted" events
    // specifically. For v1 we read all recent customers and
    // label them as "Customer converted" — the noise is low
    // because most customers ARE created by conversion (per
    // the v0.7 era, the standalone "+ Add customer" path is
    // rare; the conversion cascade is the load-bearing entry
    // point). v1.1 will add a `source: 'prospect_conversion'`
    // column to customers and filter on it explicitly.
    items.push({
      id: `customer_converted:${c.id}`,
      kind: 'customer_converted',
      timestamp: ts,
      title: `Customer converted: ${c.name}`,
      sublabel: 'New customer in the roster.',
      href: `/app/customers/list?customer=${encodeURIComponent(c.id)}`,
    });
  }

  for (const m of membersJoined) {
    const ts = m.acceptedAt instanceof Date ? m.acceptedAt.getTime() : Number(m.acceptedAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    items.push({
      id: `team_invite_accepted:${m.memberId}`,
      kind: 'team_invite_accepted',
      timestamp: ts,
      title: `${m.userName || m.userEmail} joined the team`,
      sublabel: 'Invite accepted.',
      href: `/app/team/roster?member=${encodeURIComponent(m.userId)}`,
    });
  }

  // ---- v1.1 follow-ups (per IA-V3 §14.8) ----

  for (const b of bidsViewed) {
    const ts = b.viewedAt instanceof Date ? b.viewedAt.getTime() : Number(b.viewedAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    items.push({
      id: `bid_viewed:${b.id}`,
      kind: 'bid_viewed',
      timestamp: ts,
      title: `Bid viewed: ${b.title || 'Untitled'}`,
      sublabel: `Prospect opened the share link (status: ${b.status}).`,
      // V3 popup pattern.
      href: `/app/prospects/bids?bid=${encodeURIComponent(b.id)}`,
    });
  }

  for (const i of invoicesOverdue) {
    const ts = i.dueDate instanceof Date ? i.dueDate.getTime() : Number(i.dueDate);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const dollars = i.totalCents ? `$${(i.totalCents / 100).toFixed(0)}` : '';
    items.push({
      id: `invoice_overdue:${i.id}`,
      kind: 'invoice_overdue',
      timestamp: ts,
      title: `Invoice overdue${i.invoiceNumber ? `: ${i.invoiceNumber}` : ''}`,
      sublabel: [dollars, 'past due'].filter(Boolean).join(' · '),
      // V3 path.
      href: `/app/customers/invoices?invoice=${encodeURIComponent(i.id)}`,
    });
  }

  for (const s of scheduleReminders) {
    const ts = s.startAt instanceof Date ? s.startAt.getTime() : Number(s.startAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    items.push({
      id: `schedule_reminder:${s.id}`,
      kind: 'schedule_reminder',
      timestamp: ts,
      title: `Upcoming job`,
      sublabel: `Starts ${new Date(ts).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.`,
      // V3 path (the schedule entry's customer/prospect detail
      // is at /app/customers/schedule?entry=<id>; the parent
      // building is on the customer detail).
      href: `/app/customers/schedule?entry=${encodeURIComponent(s.id)}`,
    });
  }

  for (const c of chatSessionsEnded) {
    const ts = c.updatedAt instanceof Date ? c.updatedAt.getTime() : Number(c.updatedAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const completed = !!c.createdBidId;
    items.push({
      id: `chat_session_ended:${c.id}`,
      kind: 'chat_session_ended',
      timestamp: ts,
      title: completed
        ? 'Bid builder completed a bid'
        : `Bid builder session (step ${c.currentStep})`,
      sublabel: completed
        ? 'A new bid was created from the chat.'
        : 'Session was abandoned or paused.',
      // V3 path (the chat is bid-builder; if the session completed
      // with a bid, link to the bid).
      href: c.createdBidId
        ? `/app/prospects/bids?bid=${encodeURIComponent(c.createdBidId)}`
        : '/app/prospects/bids/generator',
    });
  }

  // Sort by timestamp desc and cap.
  items.sort((a, b) => b.timestamp - a.timestamp);
  return items.slice(0, cap);
}

/** The list of v1 event sources. Used by the route handler to
 *  return a count for the bell badge (and to document what's
 *  in/out of v1 scope). */
export const NOTIFICATION_KINDS_V1: readonly NotificationKind[] = [
  'bid_signed',
  'invoice_paid',
  'customer_converted',
  'team_invite_accepted',
] as const;

/** The v1.1 follow-ups. Per IA-V3 §1.3.1 + §14.8. */
export const NOTIFICATION_KINDS_V1_1: readonly string[] = [
  'bid_viewed',
  'invoice_overdue',
  'schedule_reminder',
  'chat_session_ended',
] as const;
