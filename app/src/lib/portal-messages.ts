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
 *     cursor, default 50 per page. (H7c.2b; the GET /api/
 *     customer/messages API uses this for forward
 *     pagination.)
 *   listMessagesPage(db, customerId, opts) — H7d.2 — the
 *     /portal/messages page cursor-paginated view with
 *     BOTH "load older" + "load newer" support. Returns
 *     { messages, hasMoreOlder, hasMoreNewer }. Pass
 *     exactly one of opts.before / opts.after; pass neither
 *     for page 1 (the 50 oldest).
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
 *   createCustomerMessage(db, input) — H7d.3 — the
 *     customer's send path. Called by the POST /api/customer/
 *     messages route. Parallel to createOperatorMessage
 *     but sentBy='customer' + readAt=sentAt.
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
import { and, asc, desc, eq, gt, gte, isNull, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

// ============================================================================
// §1. listBidsForCustomer
// ============================================================================

/**
 * v2 M2+ H7d.9 (2026-08-16) — Get a single bid for a customer,
 * scoped to the customer (the customerId filter is the auth
 * boundary; a bid that doesn't belong to this customer
 * returns null). Returns the bid header + its line items,
 * ordered by sortOrder ascending.
 *
 * The function is the data source for /portal/bids/:id
 * (the bid detail page added in the H7d.9 polish pass).
 * The line items are joined via bidId; both rows are
 * fetched in 2 queries (a JOIN would also work but the
 * schema's bid_line_items table is its own table with its
 * own FK; two queries is clearer).
 *
 * Returns null if the bid doesn't exist OR doesn't belong
 * to the customer. The route handler renders a 404 in both
 * cases (deliberately — never tell a customer "this bid
 * exists but isn't yours").
 */
export async function getBidForCustomer(
  db: ReturnType<typeof getDb>,
  customerId: string,
  bidId: string
): Promise<
  | {
      id: string;
      title: string;
      status: string;
      totalCents: number;
      // H7d.10 (2026-08-16) — proposal-level tax breakdown.
      // The customer portal bid detail page shows "Subtotal /
      // Tax (X%) / Total" when taxCents > 0; historical bids
      // (taxCents=0) render without the rows.
      subtotalCents: number;
      taxCents: number;
      taxRateBps: number;
      notes: string | null;
      pdfR2Key: string | null;
      sentAt: number | null;
      viewedAt: number | null;
      createdAt: number;
      lineItems: Array<{
        id: string;
        description: string;
        sqft: number;
        hoursX100: number;
        rateCentsPerHour: number;
        totalCents: number;
        sortOrder: number;
      }>;
    }
  | null
> {
  const bidRows = await db
    .select({
      id: schema.bids.id,
      title: schema.bids.title,
      status: schema.bids.status,
      totalCents: schema.bids.totalCents,
      subtotalCents: schema.bids.subtotalCents,
      taxCents: schema.bids.taxCents,
      taxRateBps: schema.bids.taxRateBps,
      notes: schema.bids.notes,
      pdfR2Key: schema.bids.pdfR2Key,
      sentAt: schema.bids.sentAt,
      viewedAt: schema.bids.viewedAt,
      createdAt: schema.bids.createdAt,
    })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.id, bidId),
        eq(schema.bids.customerId, customerId)
      )
    )
    .limit(1);
  if (bidRows.length === 0) return null;
  const bid = bidRows[0]!;
  const lineItemRows = await db
    .select({
      id: schema.bidLineItems.id,
      description: schema.bidLineItems.description,
      sqft: schema.bidLineItems.sqft,
      hoursX100: schema.bidLineItems.hoursX100,
      rateCentsPerHour: schema.bidLineItems.rateCentsPerHour,
      totalCents: schema.bidLineItems.totalCents,
      sortOrder: schema.bidLineItems.sortOrder,
    })
    .from(schema.bidLineItems)
    .where(eq(schema.bidLineItems.bidId, bidId))
    .orderBy(asc(schema.bidLineItems.sortOrder));
  return {
    id: bid.id,
    title: bid.title,
    status: bid.status,
    totalCents: bid.totalCents,
    subtotalCents: bid.subtotalCents,
    taxCents: bid.taxCents,
    taxRateBps: bid.taxRateBps,
    notes: bid.notes,
    pdfR2Key: bid.pdfR2Key,
    sentAt: bid.sentAt ? bid.sentAt.getTime() : null,
    viewedAt: bid.viewedAt ? bid.viewedAt.getTime() : null,
    createdAt: bid.createdAt.getTime(),
    lineItems: lineItemRows.map((r) => ({
      id: r.id,
      description: r.description,
      sqft: r.sqft,
      hoursX100: r.hoursX100,
      rateCentsPerHour: r.rateCentsPerHour,
      totalCents: r.totalCents,
      sortOrder: r.sortOrder,
    })),
  };
}

// ============================================================================
// §1a. listBidsForCustomer (original)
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
        // v2 M2+ H7d.8 hotfix (2026-08-16) — Pass the
        // integer epoch ms (not an ISO string). The
        // column is `integer timestamp_ms`; SQLite
        // does TEXT comparison with the ISO string
        // (which never matches). Passing the integer
        // directly makes SQLite do NUMERIC comparison,
        // which is what we want.
        gte(schema.scheduleEntries.startAt, new Date(now))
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
// §5. listMessagesPage (H7d.2 — 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7d.2 (2026-08-16) — Cursor-paginated messages
 * page with BOTH "load older" + "load newer" support.
 *
 * The v1 `listMessagesForCustomer` (H7c.2b) only supports
 * a "newer than cursor" filter (the GET /api/customer/
 * messages API uses it for forward pagination). The /portal/
 * messages page shows the thread oldest-first, so the user
 * needs both directions:
 *   - "Load older" (above the current page) → ?before=<oldestShownSentAt>
 *   - "Load newer" (below the current page) → ?after=<newestShownSentAt>
 *
 * The helper takes EXACTLY ONE of `before` or `after` (or
 * neither for page 1 = the 50 oldest). It returns the
 * messages in the requested slice + the `hasMoreOlder` +
 * `hasMoreNewer` flags so the page can show/hide the
 * navigation buttons.
 *
 * The query is `ORDER BY sent_at ASC LIMIT 50` (oldest
 * first within the page — matches the v1 thread view).
 *
 * hasMore detection uses 2 queries:
 *   1. The page query with `LIMIT 50` (the limit+1 trick
 *      would save a query, but we want both flags from the
 *      same call, and 2 queries is still O(1) — the LIMIT
 *      keeps both cheap).
 *   2. A combined `SELECT 1 FROM ... WHERE (older OR
 *      newer) LIMIT 1` check.
 *
 * The 2nd query is the "is there anything on the other
 * side?" probe. We only need to know if the count is > 0
 * (we don't fetch the actual row). The LIMIT 1 keeps it
 * cheap.
 *
 * @param opts.before Exclusive cursor: return messages
 *   with `sent_at < before` (older). Pass `undefined` to
 *   start from the oldest.
 * @param opts.after Exclusive cursor: return messages
 *   with `sent_at > after` (newer). Pass `undefined` to
 *   start from the newest in the unbounded direction.
 *   Exactly one of `before` / `after` is set; if both
 *   are set, the function uses `before` (the older
 *   direction) and ignores `after`.
 * @param opts.limit Page size. Default 50. Hard cap 200
 *   (matches the H7c.2b GET /api/customer/messages cap).
 */
export type MessagesPage = {
  messages: Array<{
    id: string;
    sentBy: 'customer' | 'operator';
    operatorUserId: string | null;
    body: string;
    sentAt: number;
    readAt: number | null;
  }>;
  /** True if there are messages with sent_at < oldestShown. */
  hasMoreOlder: boolean;
  /** True if there are messages with sent_at > newestShown. */
  hasMoreNewer: boolean;
};

export async function listMessagesPage(
  db: ReturnType<typeof getDb>,
  customerId: string,
  opts: { before?: number; after?: number; limit?: number } = {}
): Promise<MessagesPage> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const before = opts.before;
  const after = opts.after;
  // Page query. The direction is determined by which
  // cursor is set. If neither, page 1 = the 50 oldest.
  const conditions = [eq(schema.customerMessages.customerId, customerId)];
  if (before !== undefined) {
    conditions.push(
      sql`${schema.customerMessages.sentAt} < ${new Date(before).toISOString()}`,
    );
  } else if (after !== undefined) {
    conditions.push(
      sql`${schema.customerMessages.sentAt} > ${new Date(after).toISOString()}`,
    );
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
  const messages = rows.map((r) => ({
    id: r.id,
    sentBy: r.sentBy,
    operatorUserId: r.operatorUserId,
    body: r.body,
    sentAt: r.sentAt.getTime(),
    readAt: r.readAt ? r.readAt.getTime() : null,
  }));
  // Opposite-direction probe. If the page is non-empty,
  // check the boundaries. If the page is empty (the
  // cursor excluded everything), the page 1 should be
  // re-fetched — but in practice the route handler
  // handles that case (if the customer navigates to a
  // stale cursor, the page shows "no messages here"
  // + a "back to dashboard" link, not an empty page).
  let hasMoreOlder = false;
  let hasMoreNewer = false;
  if (messages.length > 0) {
    const oldest = messages[0]!.sentAt;
    const newest = messages[messages.length - 1]!.sentAt;
    // The opposite direction depends on which cursor was
    // set. If the user is on a "before=X" page (older),
    // we probe for "any newer than the newest shown" (the
    // bottom button). If the user is on "after=X" or
    // page 1, we probe for "any older than the oldest
    // shown" (the top button).
    if (before !== undefined) {
      // "Load older" page. Probe for "newer than newest".
      const newer = await db
        .select({ id: schema.customerMessages.id })
        .from(schema.customerMessages)
        .where(
          and(
            eq(schema.customerMessages.customerId, customerId),
            sql`${schema.customerMessages.sentAt} > ${new Date(newest).toISOString()}`,
          ),
        )
        .limit(1);
      hasMoreNewer = newer.length > 0;
      // hasMoreOlder = we got `limit` rows (or fewer);
      // there MIGHT be more older, but we don't show that
      // button on a "load older" page (the user just
      // clicked "load older" — they don't need another
      // "load older" button above).
      hasMoreOlder = false;
    } else {
      // "after=X" or page 1. Probe for "older than oldest".
      const older = await db
        .select({ id: schema.customerMessages.id })
        .from(schema.customerMessages)
        .where(
          and(
            eq(schema.customerMessages.customerId, customerId),
            sql`${schema.customerMessages.sentAt} < ${new Date(oldest).toISOString()}`,
          ),
        )
        .limit(1);
      hasMoreOlder = older.length > 0;
      // "Load newer" button shows if the page is full
      // (a partial page means no more newer messages).
      hasMoreNewer = messages.length === limit;
    }
  } else {
    // Empty page (stale cursor). Don't show any nav.
    hasMoreOlder = false;
    hasMoreNewer = false;
  }
  return { messages, hasMoreOlder, hasMoreNewer };
}

// ============================================================================
// §6. countMessagesForCustomer (H7c.4 — 2026-08-16)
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
// §7. markCustomerMessagesRead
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
// §8. createCustomerMessage (H7d.3 — 2026-08-16)
// ============================================================================

/**
 * v2 M2+ H7d.3 (2026-08-16) — Create a customer-sent message
 * in the customer's thread. Parallel to `createOperatorMessage`
 * but `sentBy: 'customer'`, no `operatorUserId`, and the
 * caller doesn't need to know the orgId (the helper reads
 * it from the customer's record).
 *
 * Called by the `POST /api/customer/messages` route (the
 * customer's reply path on the portal). The audit log
 * `customer_replied` action fires from the route handler
 * (the helper is data-only).
 *
 * threadId defaults to customerId (the v1 design — one
 * thread per customer; future iterations may split
 * threads per-bid / per-invoice).
 *
 * Read_at is set to "now" (the customer just wrote the
 * message; the customer's own messages are always
 * "read" by definition). The operator sees the message
 * as unread when they next open the customer's thread.
 *
 * Returns the created row's id + sentAt. Sent_at is
 * caller-controlled via `input.sentAt` (the route
 * handler passes Date.now() — the helper doesn't read
 * the clock itself, so tests can pin a known timestamp).
 */
export async function createCustomerMessage(
  db: ReturnType<typeof getDb>,
  input: {
    id: string;
    customerId: string;
    orgId: string;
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
    sentBy: 'customer',
    operatorUserId: null,
    body: input.body,
    sentAt: new Date(sentAt),
    readAt: new Date(sentAt),
    createdAt: new Date(sentAt),
  });
  return { id: input.id, sentAt };
}

// ============================================================================
// §9. createOperatorMessage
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
// §10. Format helpers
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
