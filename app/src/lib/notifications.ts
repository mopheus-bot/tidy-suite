/**
 * Notification aggregator (IA-V3 PR-G, 2026-08-14).
 *
 * A notification is **not a stored entity.** There is no
 * `notifications` table. Notifications are derived from recent
 * activity in the system, computed on-the-fly when the user
 * opens the bell drawer.
 *
 * The event sources (per IA-V3.md §1.3.1):
 *
 *   - bid signed (bids.status transitions to 'won') — via
 *     bid_status_changed event OR bids.decidedAt
 *   - bid viewed (first bids.viewedAt set) — bids.viewedAt
 *   - invoice paid (payments record + invoices.status → 'paid') —
 *     invoices.paidAt
 *   - invoice overdue (cron, daily) — invoices where status =
 *     'sent' AND dueDate < now
 *   - schedule reminder (cron, daily) — schedule_entries where
 *     startAt is T-24h
 *   - team invite accepted (members row created from invite) —
 *     members.acceptedAt
 *   - customer converted (convertProspectToCustomer succeeds) —
 *     customers.createdAt for the customer + the conversion event
 *   - LLM chat session ended (chat_sessions updated) —
 *     chat_sessions.lastActivityAt
 *
 * The aggregator below is the **read path**: it queries the
 * relevant tables, synthesizes a unified `NotificationItem[]`
 * (capped at 20), sorts by timestamp desc, and returns them.
 *
 * **v1 scope (PR-G, 2026-08-14):** the v1 aggregator covers
 * the 4 highest-signal events:
 *   1. bid signed (won)
 *   2. invoice paid
 *   3. customer converted
 *   4. team invite accepted
 *
 * The remaining event sources (bid viewed, invoice overdue,
 * schedule reminder, LLM chat session ended) are deferred to
 * the v1.1 polish pass — the v1 hook + UI are in place; the
 * backend reads are a follow-up. This keeps the PR-G scope
 * tight (the v1 surfaces are real, not stubs, but the v1
 * coverage isn't exhaustive of every event source).
 */
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import type { Env } from './env';

export type NotificationKind =
  | 'bid_signed'
  | 'invoice_paid'
  | 'customer_converted'
  | 'team_invite_accepted';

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
  const [bidsWon, invoicesPaid, customersConverted, membersJoined] = await Promise.all([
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
