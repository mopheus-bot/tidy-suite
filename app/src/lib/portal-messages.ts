/**
 * v2 M2+ H7c.2b (2026-08-16) — Customer portal messaging +
 * data-view helpers.
 * v2 M2+ H7c.4 (2026-08-16) — Added countMessagesForCustomer
 *   (the dashboard's unread badge count).
 *
 * Per DB-HARDEN.md §7.5 (H7c.2b plan, locked 2026-08-16) +
 * CUSTOMER-PORTAL.md Phase 3 + RBAC.md §6.3 (the customer
 * data scope):
 *   The /portal/* data views read from the customer's
 *   scoped data. Every helper in this file takes the
 *   customerId as a hard filter (the data scope is
 *   implicit; the customer can ONLY see their own data).
 *
 * Helpers:
 *   listBidsForCustomer(db, customerId) — bids for this
 *     customer, newest first, cap 100.
 *   listInvoicesForCustomer(db, customerId) — invoices for
 *     this customer, newest first, cap 100.
 *   listServicesForCustomer(db, customerId, now) — upcoming
 *     schedule entries (joins through buildings), soonest
 *     first, cap 50.
 *   listMessagesForCustomer(db, customerId, cursor?) —
 *     customer's thread, oldest first, paginated by sent_at
 *     cursor, default 50 per page.
 *   countMessagesForCustomer(db, customerId) — summary stats
 *     for the dashboard: total + unread (operator-sent +
 *     read_at IS NULL) in a single query. H7c.4.
 *   markCustomerMessagesRead(db, customerId, now) — sets
 *     read_at on every operator-sent message in the thread
 *     that the customer hasn't read yet. The /portal/messages
 *     page calls this on initial load (H7c.2c).
 *   createOperatorMessage(db, input) — the integration entry
 *     point for the operator's outbound comms system to
 *     write a row to the thread. NOT called by any route
 *     handler in H7c.2 (the operator-side integration is a
 *     separate workstream; the helper exists for that future
 *     caller + the live-verify).
 *
 * Format helpers:
 *   formatCents(cents) — "$1,234.56" (locked format; the
 *     customer-portal currency display).
 *   formatServiceDate(ms) — "Mon, Aug 18 · 9:00am" (the
 *     service schedule list format).
 *   formatMessageTime(ms) — "Aug 18, 9:00am" (the message
 *     thread format).
 *
 * Why a separate file (not portal-auth.ts):
 *   - portal-auth.ts is the auth-context primitives
 *     (sessions, magic-links, passwords, cookies). The
 *     data-view helpers are a different concern (read +
 *     write of the customer's business data).
 *   - Keeps the auth file focused on auth; the data file
 *     can grow with the H7c.2c message thread + future
 *     H7c.3 customer-reply helpers without bloating the
 *     auth file.
 *
 * Why customerId is always a hard filter (not orgId):
 *   The customer's data scope is their own customerId. Even
 *   though the customer belongs to an org, the customer's
 *   view of their own data is narrower than the org's view
 *   (the org sees ALL their customers). Every helper here
 *   filters on customerId directly; the route handler
 *   reads customerId from c.get('customer').customerId
 *   (the requireCustomer middleware guarantees the session
 *   is valid + portalAccessEnabled=1).
 */
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

// ============================================================================
// §1. listBidsForCustomer
// ============================================================================

/**
 * Bids for this customer, newest first, cap 100.
 * Joins to `customers` is unnecessary — the FK is on
 * `bids.customerId` (the customer's id is the direct FK).
 * The status enum ('draft' | 'sent' | 'viewed' | 'won' |
 * 'lost') maps to the visible status pills on the
 * /portal/bids page.
 */
export async function listBidsForCustomer(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<
  Array<{
    id: string;
    title: string;
    status: string;
    totalCents: number;
    createdAt: number;
  }>
> {
  const rows = await db
    .select({
      id: schema.bids.id,
      title: schema.bids.title,
      status: schema.bids.status,
      totalCents: schema.bids.totalCents,
      createdAt: schema.bids.createdAt,
    })
    .from(schema.bids)
    .where(eq(schema.bids.customerId, customerId))
    .orderBy(desc(schema.bids.createdAt))
    .limit(100);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    totalCents: r.totalCents,
    createdAt: r.createdAt.getTime(),
  }));
}

// ============================================================================
// §2. listInvoicesForCustomer
// ============================================================================

/**
 * Invoices for this customer, newest first, cap 100.
 * `dueDate` is rendered as "Due Aug 30" or "Overdue" (the
 * status enum does the overdue check; the page just renders
 * the status pill + the due date).
 */
export async function listInvoicesForCustomer(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<
  Array<{
    id: string;
    invoiceNumber: string;
    status: string;
    totalCents: number;
    dueDate: number | null;
    paidAt: number | null;
    createdAt: number;
  }>
> {
  const rows = await db
    .select({
      id: schema.invoices.id,
      invoiceNumber: schema.invoices.invoiceNumber,
      status: schema.invoices.status,
      totalCents: schema.invoices.totalCents,
      dueDate: schema.invoices.dueDate,
      paidAt: schema.invoices.paidAt,
      createdAt: schema.invoices.createdAt,
    })
    .from(schema.invoices)
    .where(eq(schema.invoices.customerId, customerId))
    .orderBy(desc(schema.invoices.createdAt))
    .limit(100);
  return rows.map((r) => ({
    id: r.id,
    invoiceNumber: r.invoiceNumber,
    status: r.status,
    totalCents: r.totalCents,
    dueDate: r.dueDate ? r.dueDate.getTime() : null,
    paidAt: r.paidAt ? r.paidAt.getTime() : null,
    createdAt: r.createdAt.getTime(),
  }));
}

// ============================================================================
// §3. listServicesForCustomer
// ============================================================================

/**
 * Upcoming schedule entries for this customer (joins
 * through buildings because scheduleEntries has
 * buildingId, not customerId).
 *
 * Filters to startAt >= now. Soonest first (the customer
 * cares about what's next, not what's in the past).
 * Cap 50 — a customer rarely has more than ~10 upcoming
 * services visible at once; the cap is a safety net.
 */
export async function listServicesForCustomer(
  db: ReturnType<typeof getDb>,
  customerId: string,
  now: number = Date.now()
): Promise<
  Array<{
    id: string;
    startAt: number;
    endAt: number;
    buildingName: string | null;
    status: string;
  }>
> {
  // Note: the buildings table has a `name` column; we
  // use the building's display name in the list. The
  // operator can rename buildings freely; the customer
  // sees whatever the operator set.
  const rows = await db
    .select({
      id: schema.scheduleEntries.id,
      startAt: schema.scheduleEntries.startAt,
      endAt: schema.scheduleEntries.endAt,
      status: schema.scheduleEntries.status,
      buildingName: schema.buildings.name,
    })
    .from(schema.scheduleEntries)
    .innerJoin(
      schema.buildings,
      eq(schema.scheduleEntries.buildingId, schema.buildings.id)
    )
    .where(
      and(
        eq(schema.buildings.customerId, customerId),
        sql`${schema.scheduleEntries.startAt} >= ${new Date(now).toISOString()}`
      )
    )
    .orderBy(asc(schema.scheduleEntries.startAt))
    .limit(50);
  return rows.map((r) => ({
    id: r.id,
    startAt: r.startAt.getTime(),
    endAt: r.endAt.getTime(),
    buildingName: r.buildingName,
    status: r.status,
  }));
}

// ============================================================================
// §4. listMessagesForCustomer
// ============================================================================

/**
 * Customer's thread, oldest first, paginated by sent_at
 * cursor. Default 50 per page. The `cursor` is the
 * `sent_at` of the LAST message in the previous page
 * (the query returns messages with sent_at > cursor).
 *
 * v1 returns both 'customer' AND 'operator' messages —
 * the customer sees the whole thread, even though the
 * customer-send path doesn't exist yet (H7c.2 v1 is
 * read-only for the customer).
 */
export async function listMessagesForCustomer(
  db: ReturnType<typeof getDb>,
  customerId: string,
  cursor: number | null = null,
  limit: number = 50
): Promise<
  Array<{
    id: string;
    sentBy: 'customer' | 'operator';
    operatorUserId: string | null;
    body: string;
    sentAt: number;
    readAt: number | null;
  }>
> {
  const conditions = [eq(schema.customerMessages.customerId, customerId)];
  if (cursor !== null) {
    conditions.push(sql`${schema.customerMessages.sentAt} > ${new Date(cursor).toISOString()}`);
  }
  const rows = await db
    .select({
      id: schema.customerMessages.id,
      sentBy: schema.customerMessages.sentBy,
      operatorUserId: schema.customerMessages.operatorUserId,
      body: schema.customerMessages.body,
      sentAt: schema.customerMessages.sentAt,
      readAt: schema.customerMessages.readAt,
    })
    .from(schema.customerMessages)
    .where(and(...conditions))
    .orderBy(asc(schema.customerMessages.sentAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    sentBy: r.sentBy,
    operatorUserId: r.operatorUserId,
    body: r.body,
    sentAt: r.sentAt.getTime(),
    readAt: r.readAt ? r.readAt.getTime() : null,
  }));
}

// ============================================================================
// §5. countMessagesForCustomer (H7c.4 — 2026-08-16)
// ============================================================================

/**
 * Summary counts for the customer's messages thread. Returns
 * the total count + the unread count in a single query.
 *
 * "Unread" = sent by the operator AND read_at is null. The
 * customer's own messages are never "unread" (the customer
 * wrote them; they're "read" by definition).
 *
 * Used by the dashboard's "Messages" count card (H7c.4) —
 * the total drives the big number, the unread drives the
 * small badge next to it. The two values come from one
 * query (a conditional SUM) so the dashboard doesn't pay
 * for a second round trip.
 *
 * Returns `{ total, unread }`. Both are 0 when the customer
 * has no messages.
 */
export async function countMessagesForCustomer(
  db: ReturnType<typeof getDb>,
  customerId: string
): Promise<{ total: number; unread: number }> {
  const rows = await db
    .select({
      total: sql<number>`count(*)`,
      unread: sql<number>`sum(case when ${schema.customerMessages.sentBy} = 'operator' and ${schema.customerMessages.readAt} is null then 1 else 0 end)`,
    })
    .from(schema.customerMessages)
    .where(eq(schema.customerMessages.customerId, customerId));
  const row = rows[0];
  return {
    total: Number(row?.total ?? 0),
    unread: Number(row?.unread ?? 0),
  };
}

// ============================================================================
// §6. markCustomerMessagesRead
// ============================================================================

/**
 * Set read_at on every operator-sent message in the
 * customer's thread that the customer hasn't read yet.
 * Called by the /portal/messages page on initial load
 * (H7c.2c). The customer's "reading" is implicit in the
 * page load — no per-message click tracking in v1.
 *
 * Returns the count of messages marked read (for the
 * audit log + the response).
 */
export async function markCustomerMessagesRead(
  db: ReturnType<typeof getDb>,
  customerId: string,
  now: number = Date.now()
): Promise<number> {
  const updated = await db
    .update(schema.customerMessages)
    .set({ readAt: new Date(now) })
    .where(
      and(
        eq(schema.customerMessages.customerId, customerId),
        eq(schema.customerMessages.sentBy, 'operator'),
        isNull(schema.customerMessages.readAt)
      )
    )
    .returning({ id: schema.customerMessages.id });
  return updated.length;
}

// ============================================================================
// §7. createOperatorMessage
// ============================================================================

/**
 * Create a new operator-sent message in the customer's
 * thread. The integration entry point — the operator's
 * outbound comms system (a future workstream) calls this
 * when the operator sends a message to a customer.
 *
 * NOT called by any route handler in H7c.2 (the
 * customer-send path doesn't exist; the operator-side
 * integration is a separate workstream). The helper
 * exists so the live-verify can write a test message
 * + so the future integration has a stable target.
 *
 * threadId defaults to customerId (the v1 design).
 */
export async function createOperatorMessage(
  db: ReturnType<typeof getDb>,
  input: {
    id: string;
    customerId: string;
    orgId: string;
    operatorUserId: string;
    body: string;
    threadId?: string;
    sentAt?: number;
  }
): Promise<{ id: string; sentAt: number }> {
  const threadId = input.threadId ?? input.customerId;
  const sentAt = input.sentAt ?? Date.now();
  await db.insert(schema.customerMessages).values({
    id: input.id,
    customerId: input.customerId,
    orgId: input.orgId,
    threadId,
    sentBy: 'operator',
    operatorUserId: input.operatorUserId,
    body: input.body,
    sentAt: new Date(sentAt),
    readAt: null,
    createdAt: new Date(sentAt),
  });
  return { id: input.id, sentAt };
}

// ============================================================================
// §7. Format helpers
// ============================================================================

/**
 * Format cents as "$1,234.56" (the locked format for the
 * customer portal currency display).
 *
 * Uses manual locale formatting (not toLocaleString) so
 * the output is deterministic across Cloudflare Workers
 * + local Vitest environments (per the email-templates.ts
 * pattern — Workers ship full ICU, but some local Vitest
 * environments don't).
 */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const c = abs % 100;
  const dollarsStr = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${dollarsStr}.${c.toString().padStart(2, '0')}`;
}

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Format a service date as "Mon, Aug 18 · 9:00am".
 * The service list format — day + month + day + 12h time.
 */
export function formatServiceDate(ms: number): string {
  const d = new Date(ms);
  const day = DAY_SHORT[d.getDay()];
  const month = MONTH_SHORT[d.getMonth()];
  const date = d.getDate();
  const hour24 = d.getHours();
  const min = d.getMinutes();
  const hour12 = hour24 === 0 ? 12 : hour24 > 12 ? hour24 - 12 : hour24;
  const ampm = hour24 < 12 ? 'am' : 'pm';
  const minStr = min === 0 ? '' : `:${min.toString().padStart(2, '0')}`;
  return `${day}, ${month} ${date} · ${hour12}${minStr}${ampm}`;
}

/**
 * Format a message timestamp as "Aug 18, 9:00am".
 * The message thread format — month + day + 12h time
 * (no day-of-week; the message is more recent so the
 * full date is more useful).
 */
export function formatMessageTime(ms: number): string {
  const d = new Date(ms);
  const month = MONTH_SHORT[d.getMonth()];
  const date = d.getDate();
  const hour24 = d.getHours();
  const min = d.getMinutes();
  const hour12 = hour24 === 0 ? 12 : hour24 > 12 ? hour24 - 12 : hour24;
  const ampm = hour24 < 12 ? 'am' : 'pm';
  const minStr = min === 0 ? '' : `:${min.toString().padStart(2, '0')}`;
  return `${month} ${date}, ${hour12}${minStr}${ampm}`;
}
