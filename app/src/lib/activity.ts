/**
 * v2 M2+ H3a (2026-08-16) — Activity feed helper.
 *
 * Per DB-HARDEN.md §3 (H3 plan, locked 2026-08-16):
 *   The H3 activity page is a sortable, filterable, paginated
 *   table of every event in the org. The data layer is already
 *   in place:
 *     - `usageEvents` — 6 writers across the app; powers the
 *       trial health score + HubSpot Deal stage bumps. v1
 *       has 10 event types (signup, login_returned, customer_created,
 *       etc.). Schema in `src/db/schema.ts:1368`.
 *     - `auditLog` — sparse, 1 writer. The H2 stream added
 *       `service_provider_audit_log` for SP actions; H3a reads
 *       from BOTH `auditLog` + `service_provider_audit_log`
 *       when the scope filter is "all" or "system_events".
 *   The H3 helper merges these 2-3 sources into a single
 *   activity feed + resolves the target label (the customer's
 *   name, the bid's title, etc.) for the table UI.
 *
 * What's here:
 *   - getActivityForOrg(db, orgId, filters) — returns the
 *     merged + paginated activity feed. Filters: userId
 *     (multi), type (multi), from + to (date range), scope
 *     (all | user_actions | system_events | sp_actions).
 *   - getTopUsersForOrg(db, orgId, windowDays) — returns the
 *     per-user breakdown card data (the top 5 most active
 *     users in the org this week). Reads from usageEvents
 *     only (the per-user breakdown is a "what did users do"
 *     question, not a "what did the system do" question).
 *   - resolveTargetLabels(rows) — for each row, looks up
 *     the targetType + targetId in the right table and
 *     returns a human-readable label. Caches lookups in
 *     a Map so N rows referencing the same target only
 *     do 1 SELECT.
 *
 * What's NOT here (deferred to H3b):
 *   - The CSV export. The /api/team/activity endpoint
 *     returns a JSON array; the page renders a "Export to
 *     CSV" button that calls a separate /api/team/activity.csv
 *     endpoint (or builds the CSV client-side from the
 *     filtered result).
 *   - The Q3.1 (admins-only) gate + Q3.2 (24-month retention)
 *     + Q3.3 (SP audit log in scope) are applied at the
 *     route layer in H3a, but the cron cleanup job for
 *     the 24-month retention is H3b work.
 */
import type { D1Database } from '@cloudflare/workers-types';
import type { Context } from 'hono';
import { and, desc, eq, gte, inArray, lte, sql, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

/**
 * Source discriminator for the activity feed. Each row in the
 * merged feed comes from one of 3 source tables; the cursor
 * encodes the source so the next page can be queried
 * correctly. Without the source, the cursor's `id` would only
 * be unique per-table and cross-table pagination would skip
 * or duplicate rows.
 */
export type ActivitySource = 'user' | 'system' | 'sp';

/** The merged activity feed row shape. Same shape as the
 *  §3.4 API response `events` element (minus the id and
 *  metadata which are kept on the source row). */
export interface ActivityRow {
  /** Stable id: usageEvents.id or auditLog.id or spAuditLog.id. */
  id: string;
  /** Epoch ms (for ordering + the table UI's "2 min ago" relative). */
  timestamp: number;
  /** User id (null for system events). */
  userId: string | null;
  /** Denormalized user name (we join to user once per page). */
  userName: string | null;
  userAvatarUrl: string | null;
  /** "user" or "system" — drives the "Source" column in the table. */
  source: ActivitySource;
  /** Event type. For usageEvents: the enum; for auditLog:
   *  the action string; for spAuditLog: the action string. */
  type: string;
  /** Polymorphic target reference. For usageEvents: derived
   *  from the metadata (e.g. {customerId: 'xxx'}); for
   *  auditLog: targetType + targetId columns directly. */
  targetType: string | null;
  targetId: string | null;
  /** Human-readable target label. Resolved by
   *  resolveTargetLabels() from the right table. */
  targetLabel: string | null;
  metadata: Record<string, unknown> | null;
}

/** Filters for the activity feed. Mirrors the §3.4 query
 *  params (sans cursor + limit which are pagination). */
export interface ActivityFilters {
  /** Restrict to events from these user ids. Empty = all users. */
  userIds: string[];
  /** Restrict to events of these types. Empty = all types. */
  types: string[];
  /** Inclusive lower bound. */
  fromMs: number;
  /** Inclusive upper bound. */
  toMs: number;
  /** Source scope. "all" merges both tables; "user_actions"
   *  reads from usageEvents only; "system_events" reads
   *  from auditLog only; "sp_actions" reads from
   *  service_provider_audit_log only. */
  scope: 'all' | 'user_actions' | 'system_events' | 'sp_actions';
}

/** Cursor + limit for pagination. The cursor is an
 *  opaque base64-encoded (source + timestamp + id) tuple —
 *  the page reads rows strictly older than the cursor,
 *  ordered by (timestamp DESC, id ASC) for a stable total
 *  ordering. The source discriminator is load-bearing:
 *  the `id` is unique per-table (e.g. usageEvents.id and
 *  auditLog.id share a numeric namespace but are emitted
 *  by different autoincrements), so without `s` the cursor
 *  would silently skip or duplicate rows when the page
 *  fills from multiple source tables. */
export interface ActivityPagination {
  cursor: string | null;
  limit: number;
}

/** Decoded cursor. We encode `{s: source, t: timestamp, i: id}`
 *  as base64 so the wire format is URL-safe. */
interface DecodedCursor {
  source: ActivitySource;
  timestamp: number;
  id: string;
}

function encodeCursor(source: ActivitySource, timestamp: number, id: string): string {
  return Buffer.from(JSON.stringify({ s: source, t: timestamp, i: id })).toString('base64url');
}

function decodeCursor(cursor: string): DecodedCursor | null {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf-8'));
    if (
      typeof decoded.s !== 'string' ||
      (decoded.s !== 'user' && decoded.s !== 'system' && decoded.s !== 'sp') ||
      typeof decoded.t !== 'number' ||
      typeof decoded.i !== 'string'
    ) {
      return null;
    }
    return { source: decoded.s, timestamp: decoded.t, id: decoded.i };
  } catch {
    return null;
  }
}

/**
 * Stable comparator: (timestamp DESC, source ASC, id ASC).
 * The source is the secondary tiebreaker because the `id`
 * namespaces differ across tables (usageEvents uses a cuid
 * string, auditLog uses an autoincrement integer). Without
 * `source` in the sort, the cross-table id comparison at
 * the same timestamp is meaningless.
 *
 * The source order is alphabetical: 'sp' < 'system' < 'user'.
 * Any consistent order is fine — alphabetical is the
 * tiebreaker rule used by the cursor predicate below.
 */
function compareActivityRows(a: ActivityRow, b: ActivityRow): number {
  if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
  if (a.source !== b.source) return a.source < b.source ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Return the SQL condition for "this row is strictly after
 * the cursor in the (ts DESC, source ASC, id ASC) order"
 * for a given source table.
 *
 * The predicate depends on how the source's source-key
 * compares to the cursor's source-key (alphabetical):
 *
 *   same source:  ts < T OR (ts = T AND id > X)
 *     (the standard strict-less rule — the cursor itself
 *     is the boundary; rows after it have a higher id at
 *     the same ts or a smaller ts)
 *
 *   source > S_cursor (alphabetically later):  ts <= T
 *     (rows with ts = T and a "later" source sort AFTER
 *     the cursor in the (ts DESC, source ASC) order, so
 *     they belong in the next page; rows with ts = T and
 *     an "earlier" source sort BEFORE the cursor and were
 *     already in the previous page, so we exclude them
 *     with ts < T)
 *
 *   source < S_cursor (alphabetically earlier):  ts < T
 *     (no ts = T rows from this source can be in the next
 *     page — any such row sorts before the cursor and was
 *     already in the previous page)
 *
 * The `sourceCol` is the SQL column for the source's
 * createdAt; the `idCol` is the source's id column. Both
 * are passed in so the helper stays table-agnostic.
 */
function cursorPredicate(
  decoded: DecodedCursor,
  forSource: ActivitySource,
  tsCol: typeof schema.usageEvents.createdAt | typeof schema.auditLog.createdAt | typeof schema.serviceProviderAuditLog.createdAt,
  idCol: typeof schema.usageEvents.id | typeof schema.auditLog.id | typeof schema.serviceProviderAuditLog.id
) {
  // Pass the timestamp as a raw number (ms since epoch),
  // not a Date object. D1's SQL binding rejects Date
  // objects with `D1_TYPE_ERROR: Type 'object' not
  // supported`. The column is `timestamp_ms`, so an
  // integer literal is the right shape. Pre-fix the
  // original code passed `new Date(...)` and the cursor
  // was never exercised against prod (H3a initial
  // closeout had no real cursor test) so the bug was
  // latent.
  const cursorMs = decoded.timestamp;
  if (decoded.source === forSource) {
    return or(
      sql`${tsCol} < ${cursorMs}`,
      and(sql`${tsCol} = ${cursorMs}`, sql`${idCol} > ${decoded.id}`)
    )!;
  }
  if (forSource > decoded.source) {
    return sql`${tsCol} <= ${cursorMs}`;
  }
  return sql`${tsCol} < ${cursorMs}`;
}

/**
 * Read a page of activity rows for the org. Returns the
 * merged feed (usageEvents + auditLog + service_provider_audit_log
 * in one ordered list, newest first).
 *
 * The implementation runs 1-3 SELECTs (one per source table
 * that the scope filter includes), sorts in memory, and
 * paginates. This is fine for the per-page 50-200 rows; the
 * CSV export in H3b will use a streaming variant for larger
 * windows.
 */
export async function getActivityForOrg(
  env: D1Database,
  orgId: string,
  filters: ActivityFilters,
  pagination: ActivityPagination
): Promise<{ rows: ActivityRow[]; nextCursor: string | null; total: number }> {
  const db = getDb(env);
  const limit = Math.min(Math.max(pagination.limit, 1), 200);
  const decoded = pagination.cursor ? decodeCursor(pagination.cursor) : null;

  // We OVER-fetch from each source by 1 row so the cursor
  // query is correct (the last row in the page needs a
  // "is there a row after this?" check). The 1-row over-fetch
  // is cheap and avoids a second round-trip per page.
  const fetchLimit = limit + 1;

  const allRows: ActivityRow[] = [];

  // 1. usageEvents (the main "user actions" source).
  if (filters.scope === 'all' || filters.scope === 'user_actions') {
    const conds = [eq(schema.usageEvents.orgId, orgId)];
    if (filters.userIds.length > 0) {
      conds.push(inArray(schema.usageEvents.userId, filters.userIds));
    }
    if (filters.types.length > 0) {
      conds.push(inArray(schema.usageEvents.type, filters.types as never[]));
    }
    conds.push(gte(schema.usageEvents.createdAt, new Date(filters.fromMs)));
    conds.push(lte(schema.usageEvents.createdAt, new Date(filters.toMs)));
    if (decoded) {
      conds.push(cursorPredicate(decoded, 'user', schema.usageEvents.createdAt, schema.usageEvents.id));
    }
    const rows = await db
      .select({
        id: schema.usageEvents.id,
        timestamp: schema.usageEvents.createdAt,
        userId: schema.usageEvents.userId,
        type: schema.usageEvents.type,
        metadata: schema.usageEvents.metadata,
      })
      .from(schema.usageEvents)
      .where(and(...conds))
      .orderBy(desc(schema.usageEvents.createdAt), schema.usageEvents.id)
      .limit(fetchLimit);
    for (const r of rows) {
      // usageEvents metadata is JSON; we surface it as the
      // metadata field on the row. The targetType + targetId
      // are derived from the metadata when present (most
      // events write {customerId}, {bidId}, etc. into the
      // metadata).
      const md = (r.metadata ?? {}) as Record<string, unknown>;
      const targetType =
        typeof md.customerId === 'string'
          ? 'customer'
          : typeof md.bidId === 'string'
            ? 'bid'
            : typeof md.prospectId === 'string'
              ? 'prospect'
              : typeof md.profileId === 'string'
                ? 'profile'
                : typeof md.buildingId === 'string'
                  ? 'building'
                  : typeof md.outboundId === 'string'
                    ? 'outbound'
                    : null;
      const targetId =
        (targetType === 'customer' && typeof md.customerId === 'string'
          ? md.customerId
          : targetType === 'bid' && typeof md.bidId === 'string'
            ? md.bidId
            : targetType === 'prospect' && typeof md.prospectId === 'string'
              ? md.prospectId
              : targetType === 'profile' && typeof md.profileId === 'string'
                ? md.profileId
                : targetType === 'building' && typeof md.buildingId === 'string'
                  ? md.buildingId
                  : targetType === 'outbound' && typeof md.outboundId === 'string'
                    ? md.outboundId
                    : null);
      allRows.push({
        id: r.id,
        timestamp: r.timestamp instanceof Date ? r.timestamp.getTime() : Number(r.timestamp),
        userId: r.userId,
        userName: null, // resolved below by the user batch join
        userAvatarUrl: null,
        source: 'user',
        type: r.type,
        targetType,
        targetId,
        targetLabel: null, // resolved below by resolveTargetLabels
        metadata: md,
      });
    }
  }

  // 2. auditLog (the "system events" source — e.g. the
  // crew.ts invites).
  if (filters.scope === 'all' || filters.scope === 'system_events') {
    const conds = [eq(schema.auditLog.orgId, orgId)];
    if (filters.userIds.length > 0) {
      // auditLog.actorId is nullable (system events have no
      // actor). The userId filter requires a non-null actor.
      conds.push(inArray(schema.auditLog.actorId, filters.userIds));
    }
    if (filters.types.length > 0) {
      conds.push(inArray(schema.auditLog.action, filters.types));
    }
    conds.push(gte(schema.auditLog.createdAt, new Date(filters.fromMs)));
    conds.push(lte(schema.auditLog.createdAt, new Date(filters.toMs)));
    if (decoded) {
      conds.push(cursorPredicate(decoded, 'system', schema.auditLog.createdAt, schema.auditLog.id));
    }
    const rows = await db
      .select({
        id: schema.auditLog.id,
        timestamp: schema.auditLog.createdAt,
        actorId: schema.auditLog.actorId,
        action: schema.auditLog.action,
        targetType: schema.auditLog.targetType,
        targetId: schema.auditLog.targetId,
        metadata: schema.auditLog.metadata,
      })
      .from(schema.auditLog)
      .where(and(...conds))
      .orderBy(desc(schema.auditLog.createdAt), schema.auditLog.id)
      .limit(fetchLimit);
    for (const r of rows) {
      allRows.push({
        id: r.id,
        timestamp: r.timestamp instanceof Date ? r.timestamp.getTime() : Number(r.timestamp),
        userId: r.actorId,
        userName: null,
        userAvatarUrl: null,
        source: 'system',
        type: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        targetLabel: null,
        metadata: (r.metadata ?? null) as Record<string, unknown> | null,
      });
    }
  }

  // 3. service_provider_audit_log (the H2 SP actions source —
  // the SP clicked clock-in / added a note / uploaded a photo).
  if (filters.scope === 'all' || filters.scope === 'sp_actions') {
    const conds = [eq(schema.serviceProviderAuditLog.orgId, orgId)];
    if (filters.userIds.length > 0) {
      conds.push(inArray(schema.serviceProviderAuditLog.serviceProviderId, filters.userIds));
    }
    if (filters.types.length > 0) {
      conds.push(inArray(schema.serviceProviderAuditLog.action, filters.types));
    }
    conds.push(gte(schema.serviceProviderAuditLog.createdAt, new Date(filters.fromMs)));
    conds.push(lte(schema.serviceProviderAuditLog.createdAt, new Date(filters.toMs)));
    if (decoded) {
      conds.push(
        cursorPredicate(
          decoded,
          'sp',
          schema.serviceProviderAuditLog.createdAt,
          schema.serviceProviderAuditLog.id
        )
      );
    }
    const rows = await db
      .select({
        id: schema.serviceProviderAuditLog.id,
        timestamp: schema.serviceProviderAuditLog.createdAt,
        spId: schema.serviceProviderAuditLog.serviceProviderId,
        action: schema.serviceProviderAuditLog.action,
        targetType: schema.serviceProviderAuditLog.targetType,
        targetId: schema.serviceProviderAuditLog.targetId,
        metadata: schema.serviceProviderAuditLog.metadata,
      })
      .from(schema.serviceProviderAuditLog)
      .where(and(...conds))
      .orderBy(desc(schema.serviceProviderAuditLog.createdAt), schema.serviceProviderAuditLog.id)
      .limit(fetchLimit);
    for (const r of rows) {
      allRows.push({
        id: r.id,
        timestamp: r.timestamp instanceof Date ? r.timestamp.getTime() : Number(r.timestamp),
        // SP id goes in userId so the table UI shows the SP's
        // name (resolved by the user batch join below). The
        // source column tells the operator it's an SP
        // action, not a member action.
        userId: r.spId,
        userName: null,
        userAvatarUrl: null,
        source: 'sp',
        type: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        targetLabel: null,
        metadata: r.metadata ? JSON.parse(r.metadata) : null,
      });
    }
  }

  // 4. Sort by (timestamp DESC, source ASC, id ASC) for stable ordering.
  // The `source` is the secondary tiebreaker — see compareActivityRows.
  allRows.sort(compareActivityRows);

  // 5. Truncate to the page + compute the next cursor.
  // If we over-fetched (got limit+1 rows), there's a next page.
  const hasMore = allRows.length > limit;
  const pageRows = hasMore ? allRows.slice(0, limit) : allRows;
  const nextCursor =
    hasMore && pageRows.length > 0
      ? encodeCursor(
          pageRows[pageRows.length - 1]!.source,
          pageRows[pageRows.length - 1]!.timestamp,
          pageRows[pageRows.length - 1]!.id
        )
      : null;

  // 6. Resolve the user name + avatar for each row (1
  // batched SELECT per user table). Cache the results in a
  // Map so N rows referencing the same user only do 1
  // SELECT.
  await resolveUserNames(db, pageRows);

  // 7. Resolve the target label for each row.
  await resolveTargetLabels(db, pageRows);

  // 8. Compute the total (for the "Showing 1-50 of 1,234"
  // footer). We do a separate COUNT query for each source
  // table — cheaper than counting the in-memory list (which
  // is already truncated to `fetchLimit`).
  const total = await countActivityForOrg(db, orgId, filters);

  return { rows: pageRows, nextCursor, total };
}

/**
 * Resolve userName + userAvatarUrl for the user ids in the
 * rows. The SP ids are in the userId field too (per the
 * getActivityForOrg comment); we resolve them via the
 * `service_providers` table.
 */
async function resolveUserNames(
  db: ReturnType<typeof getDb>,
  rows: ActivityRow[]
): Promise<void> {
  const memberIds = new Set<string>();
  const spIds = new Set<string>();
  for (const r of rows) {
    if (!r.userId) continue;
    if (r.source === 'sp') spIds.add(r.userId);
    else memberIds.add(r.userId);
  }
  // Members: 1 SELECT for all member ids in the page.
  const memberMap = new Map<string, { name: string | null; avatarUrl: string | null }>();
  if (memberIds.size > 0) {
    const memberRows = await db
      .select({
        id: schema.user.id,
        name: schema.user.name,
        image: schema.user.image,
      })
      .from(schema.user)
      .where(inArray(schema.user.id, Array.from(memberIds)));
    for (const m of memberRows) {
      memberMap.set(m.id, { name: m.name, avatarUrl: m.image });
    }
  }
  // SPs: 1 SELECT for all SP ids in the page.
  const spMap = new Map<string, { name: string | null; avatarUrl: string | null }>();
  if (spIds.size > 0) {
    const spRows = await db
      .select({
        id: schema.serviceProviders.id,
        name: schema.serviceProviders.name,
      })
      .from(schema.serviceProviders)
      .where(inArray(schema.serviceProviders.id, Array.from(spIds)));
    for (const sp of spRows) {
      spMap.set(sp.id, { name: sp.name, avatarUrl: null });
    }
  }
  for (const r of rows) {
    if (!r.userId) continue;
    const m = r.source === 'sp' ? spMap.get(r.userId) : memberMap.get(r.userId);
    if (m) {
      r.userName = m.name ?? null;
      r.userAvatarUrl = m.avatarUrl;
    }
  }
}

/**
 * Resolve targetLabel for each row. The denormalization is
 * a per-target-type SELECT — we batch the rows by
 * (targetType, targetId) and do 1 SELECT per type. For a
 * page with 50 mixed rows, this is up to 5 SELECTs (1 per
 * distinct target type) instead of 50. The results are
 * cached in a per-type Map.
 */
async function resolveTargetLabels(
  db: ReturnType<typeof getDb>,
  rows: ActivityRow[]
): Promise<void> {
  // Group the rows by targetType (skip nulls — those have no label).
  const byType = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.targetType || !r.targetId) continue;
    if (!byType.has(r.targetType)) byType.set(r.targetType, new Set());
    byType.get(r.targetType)!.add(r.targetId);
  }

  // 1. customer → customers.name
  if (byType.has('customer')) {
    const ids = Array.from(byType.get('customer')!);
    const rows2 = await db
      .select({ id: schema.customers.id, name: schema.customers.name })
      .from(schema.customers)
      .where(inArray(schema.customers.id, ids));
    const m = new Map(rows2.map((r) => [r.id, r.name]));
    for (const r of rows) {
      if (r.targetType === 'customer' && r.targetId) {
        r.targetLabel = m.get(r.targetId) ?? '(deleted customer)';
      }
    }
  }
  // 2. bid → bids.title (we use the bid number; the
  // title is usually the customer's name + scope, not
  // user-friendly in the table).
  if (byType.has('bid')) {
    const ids = Array.from(byType.get('bid')!);
    const rows2 = await db
      .select({ id: schema.bids.id, title: schema.bids.title })
      .from(schema.bids)
      .where(inArray(schema.bids.id, ids));
    const m = new Map(rows2.map((r) => [r.id, r.title]));
    for (const r of rows) {
      if (r.targetType === 'bid' && r.targetId) {
        r.targetLabel = m.get(r.targetId) ?? '(deleted bid)';
      }
    }
  }
  // 3. prospect → prospects.name
  if (byType.has('prospect')) {
    const ids = Array.from(byType.get('prospect')!);
    const rows2 = await db
      .select({ id: schema.prospects.id, name: schema.prospects.name })
      .from(schema.prospects)
      .where(inArray(schema.prospects.id, ids));
    const m = new Map(rows2.map((r) => [r.id, r.name]));
    for (const r of rows) {
      if (r.targetType === 'prospect' && r.targetId) {
        r.targetLabel = m.get(r.targetId) ?? '(deleted prospect)';
      }
    }
  }
  // 4. building → buildings.name
  if (byType.has('building')) {
    const ids = Array.from(byType.get('building')!);
    const rows2 = await db
      .select({ id: schema.buildings.id, name: schema.buildings.name })
      .from(schema.buildings)
      .where(inArray(schema.buildings.id, ids));
    const m = new Map(rows2.map((r) => [r.id, r.name]));
    for (const r of rows) {
      if (r.targetType === 'building' && r.targetId) {
        r.targetLabel = m.get(r.targetId) ?? '(deleted building)';
      }
    }
  }
  // 5. profile → priceProfiles.name (the "profile" type
  // in usageEvents metadata refers to the operator's price
  // profile — `priceProfiles` in the schema).
  if (byType.has('profile')) {
    const ids = Array.from(byType.get('profile')!);
    const rows2 = await db
      .select({ id: schema.priceProfiles.id, name: schema.priceProfiles.name })
      .from(schema.priceProfiles)
      .where(inArray(schema.priceProfiles.id, ids));
    const m = new Map(rows2.map((r) => [r.id, r.name]));
    for (const r of rows) {
      if (r.targetType === 'profile' && r.targetId) {
        r.targetLabel = m.get(r.targetId) ?? '(deleted profile)';
      }
    }
  }
  // 6. v2 M2+ H8.5 (2026-08-18) — outbound → outboundEmails.subject
  //    (truncated to 60 chars in the table UI). The activity
  //    page's "Target" column links to the outbound preview
  //    page (the same page the operator saw at send time).
  //    The page URL is `/app/outbound/preview/:id` (or
  //    `/app/outbound/confirm/:id` for Free/Solo orgs — the
  //    page is the same data, the difference is the editor).
  //    We link to /preview because the preview page is the
  //    canonical "view this email" surface; Free/Solo orgs
  //    see a read-only view of the row's metadata + status
  //    (no body editor) which is fine for an audit log entry.
  if (byType.has('outbound')) {
    const ids = Array.from(byType.get('outbound')!);
    const rows2 = await db
      .select({ id: schema.outboundEmails.id, subject: schema.outboundEmails.subject, toAddress: schema.outboundEmails.toAddress })
      .from(schema.outboundEmails)
      .where(inArray(schema.outboundEmails.id, ids));
    const m = new Map(rows2.map((r) => [r.id, r]));
    for (const r of rows) {
      if (r.targetType === 'outbound' && r.targetId) {
        const found = m.get(r.targetId);
        // Show "To: <email> — <subject>" so the operator can
        // quickly identify which email the event refers to.
        // Truncated to 60 chars total to keep the table compact.
        if (found) {
          const shortSubject = found.subject.length > 40
            ? found.subject.slice(0, 40) + '…'
            : found.subject;
          r.targetLabel = `→ ${found.toAddress} · ${shortSubject}`;
        } else {
          r.targetLabel = '(deleted email)';
        }
      }
    }
  }
}

/**
 * Count the total rows in the filtered set across the 3
 * source tables. We do 1 COUNT per source (not the in-memory
 * list, which is already truncated). This is the "Showing
 * 1-50 of 1,234" footer number.
 */
async function countActivityForOrg(
  db: ReturnType<typeof getDb>,
  orgId: string,
  filters: ActivityFilters
): Promise<number> {
  let total = 0;
  if (filters.scope === 'all' || filters.scope === 'user_actions') {
    const conds = [eq(schema.usageEvents.orgId, orgId)];
    if (filters.userIds.length > 0) {
      conds.push(inArray(schema.usageEvents.userId, filters.userIds));
    }
    if (filters.types.length > 0) {
      conds.push(inArray(schema.usageEvents.type, filters.types as never[]));
    }
    conds.push(gte(schema.usageEvents.createdAt, new Date(filters.fromMs)));
    conds.push(lte(schema.usageEvents.createdAt, new Date(filters.toMs)));
    const row = await db
      .select({ c: sql<number>`count(*)` })
      .from(schema.usageEvents)
      .where(and(...conds));
    total += Number(row[0]?.c ?? 0);
  }
  if (filters.scope === 'all' || filters.scope === 'system_events') {
    const conds = [eq(schema.auditLog.orgId, orgId)];
    if (filters.userIds.length > 0) {
      conds.push(inArray(schema.auditLog.actorId, filters.userIds));
    }
    if (filters.types.length > 0) {
      conds.push(inArray(schema.auditLog.action, filters.types));
    }
    conds.push(gte(schema.auditLog.createdAt, new Date(filters.fromMs)));
    conds.push(lte(schema.auditLog.createdAt, new Date(filters.toMs)));
    const row = await db
      .select({ c: sql<number>`count(*)` })
      .from(schema.auditLog)
      .where(and(...conds));
    total += Number(row[0]?.c ?? 0);
  }
  if (filters.scope === 'all' || filters.scope === 'sp_actions') {
    const conds = [eq(schema.serviceProviderAuditLog.orgId, orgId)];
    if (filters.userIds.length > 0) {
      conds.push(inArray(schema.serviceProviderAuditLog.serviceProviderId, filters.userIds));
    }
    if (filters.types.length > 0) {
      conds.push(inArray(schema.serviceProviderAuditLog.action, filters.types));
    }
    conds.push(gte(schema.serviceProviderAuditLog.createdAt, new Date(filters.fromMs)));
    conds.push(lte(schema.serviceProviderAuditLog.createdAt, new Date(filters.toMs)));
    const row = await db
      .select({ c: sql<number>`count(*)` })
      .from(schema.serviceProviderAuditLog)
      .where(and(...conds));
    total += Number(row[0]?.c ?? 0);
  }
  return total;
}

/**
 * Top-N most active users in the org over the last
 * `windowDays` days. Reads from usageEvents only (the
 * per-user breakdown is a "what did users do" question).
 * The SP ids are not included — SPs show up under a
 * separate "SP actions" scope in the page UI.
 */
export async function getTopUsersForOrg(
  env: D1Database,
  orgId: string,
  windowDays: number = 7,
  limit: number = 5
): Promise<Array<{ userId: string; userName: string; eventCount: number }>> {
  const db = getDb(env);
  const fromMs = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const counts = await db
    .select({
      userId: schema.usageEvents.userId,
      eventCount: sql<number>`count(*)`,
    })
    .from(schema.usageEvents)
    .where(
      and(
        eq(schema.usageEvents.orgId, orgId),
        gte(schema.usageEvents.createdAt, new Date(fromMs))
      )
    )
    .groupBy(schema.usageEvents.userId)
    .orderBy(sql`count(*) desc`)
    .limit(limit);
  // Resolve the user names (1 batched SELECT for all ids).
  if (counts.length === 0) return [];
  const ids = counts.map((c) => c.userId);
  const userRows = await db
    .select({ id: schema.user.id, name: schema.user.name })
    .from(schema.user)
    .where(inArray(schema.user.id, ids));
  const nameMap = new Map(userRows.map((u) => [u.id, u.name ?? '(unknown)']));
  return counts.map((c) => ({
    userId: c.userId,
    userName: nameMap.get(c.userId) ?? '(unknown)',
    eventCount: Number(c.eventCount),
  }));
}

// ============================================================================
// §7. Shared query-param parser
// ============================================================================

/**
 * The result of parsing the activity-feed query params from
 * a Hono context. The API route uses this to validate + 400
 * on bad input; the page route uses this and silently falls
 * through to defaults on bad input (the page should never
 * 404 the operator on a stale bookmark).
 */
export type ParsedActivityParams =
  | { ok: true; filters: ActivityFilters; cursor: string | null; limit: number }
  | { ok: false; error: 'invalid_date' | 'invalid_range' | 'invalid_scope' | 'invalid_limit'; message: string };

/** Default page size for the activity feed (50 rows). */
export const ACTIVITY_DEFAULT_LIMIT = 50;
/** Max page size for the activity feed (200 rows). */
export const ACTIVITY_MAX_LIMIT = 200;
/** Default date range (the last 7 days). */
export const ACTIVITY_DEFAULT_WINDOW_DAYS = 7;

/**
 * Parse the activity-feed query params from a Hono context.
 * Single source of truth for the API + the page route.
 *
 *   userId — comma-separated user ids (multi-select)
 *   type   — comma-separated event types (multi-select)
 *   from   — ISO date string; defaults to "now - 7d"
 *   to     — ISO date string; defaults to "now"
 *   scope  — "all" | "user_actions" | "system_events" | "sp_actions"
 *   cursor — opaque base64 cursor (the encodeCursor format)
 *   limit  — integer 1-200, default 50
 *
 * Returns either a parsed result (with cursor + filters +
 * clamped limit) or a structured error (the caller decides
 * whether to 400 or fall through).
 */
export function parseActivityParams(c: Context): ParsedActivityParams {
  const userIds = (c.req.query('userId') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const types = (c.req.query('type') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const fromParam = c.req.query('from');
  const toParam = c.req.query('to');
  const scopeParam = c.req.query('scope') ?? 'all';
  const cursor = c.req.query('cursor') ?? null;
  const limitParam = Number(c.req.query('limit') ?? String(ACTIVITY_DEFAULT_LIMIT));

  const now = Date.now();
  const defaultWindowMs = ACTIVITY_DEFAULT_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const fromMs = fromParam ? Date.parse(fromParam) : now - defaultWindowMs;
  const toMs = toParam ? Date.parse(toParam) : now;

  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
    return { ok: false, error: 'invalid_date', message: '`from` and `to` must be ISO date strings.' };
  }
  if (fromMs >= toMs) {
    return { ok: false, error: 'invalid_range', message: '`from` must be before `to`.' };
  }
  if (!Number.isInteger(limitParam) || limitParam < 1 || limitParam > ACTIVITY_MAX_LIMIT) {
    return {
      ok: false,
      error: 'invalid_limit',
      message: `\`limit\` must be an integer 1-${ACTIVITY_MAX_LIMIT}.`,
    };
  }
  const validScopes = ['all', 'user_actions', 'system_events', 'sp_actions'] as const;
  if (!validScopes.includes(scopeParam as never)) {
    return {
      ok: false,
      error: 'invalid_scope',
      message: `\`scope\` must be one of: ${validScopes.join(', ')}.`,
    };
  }

  return {
    ok: true,
    filters: { userIds, types, fromMs, toMs, scope: scopeParam as ActivityFilters['scope'] },
    cursor,
    limit: limitParam,
  };
}

// ============================================================================
// §8. Event-pill CSS class + label maps (shared)
// ============================================================================

/**
 * Map an event type to a CSS class for the event pill. The
 * 12 event-pill classes use the brand palette (per
 * UI-UX-ROADMAP §3.2 — event type categories). Generic
 * green/yellow/red would have been wrong — Tidy uses purple
 * as the primary brand color.
 */
export const EVENT_PILL_CLASS: Record<string, string> = {
  signup: 'event-pill-signup',
  login_returned: 'event-pill-login',
  profile_created: 'event-pill-profile',
  customer_created: 'event-pill-customer',
  building_created: 'event-pill-building',
  bid_created: 'event-pill-bid',
  bid_pdf_generated: 'event-pill-bid',
  bid_shared: 'event-pill-bid',
  bid_status_changed: 'event-pill-bid',
  llm_bid_draft: 'event-pill-ai',
  bid_sent: 'event-pill-bid',
  // system events (auditLog.action)
  crew_invited: 'event-pill-crew',
  crew_joined: 'event-pill-crew',
  // SP events (service_provider_audit_log.action)
  clock_in: 'event-pill-clock',
  clock_out: 'event-pill-clock',
  job_completed: 'event-pill-job',
  note_added: 'event-pill-note',
  photo_uploaded: 'event-pill-photo',
  // v2 M2+ H1.1 v3 (2026-08-17) — SAML SSO audit log events
  // (per §8.3.1 Q1.1.d — locked 2026-08-17). Both share the
  // `event-pill-clock` color family because they're
  // security/access events (same family as `clock_in` /
  // `clock_out` which are also access events).
  sso_login: 'event-pill-clock',
  sso_login_failed: 'event-pill-clock',
  // v2 M2+ H8.5 (2026-08-18) — H8 email preview event types.
  // The H8.1 / H8.2 / H8.3.x polish endpoints already write
  // these events inline (per the H8.1 closeout §7.9 — "H8.5
  // deferred: the activity log UI. For H8.1/H8.2 the event is
  // written inline so the data exists; H8.5 just renders it").
  // The 5 types share the `event-pill-email` color family — a
  // new color in the brand palette (teal — distinct from
  // bid/bid_sent which is amber + sso_login which is blue).
  // The activity feed renders the recipient's email + the
  // subject for these events; the link goes to the outbound
  // preview page (the same page the operator saw at send time).
  email_composed: 'event-pill-email',
  email_sent: 'event-pill-email',
  email_cancelled: 'event-pill-email',
  email_drafted: 'event-pill-email',
  reengage_sent: 'event-pill-email',
};

/** Map an event type to a human-readable label. */
export const EVENT_LABEL: Record<string, string> = {
  signup: 'Signed up',
  login_returned: 'Logged in',
  profile_created: 'Created price profile',
  customer_created: 'Created customer',
  building_created: 'Created building',
  bid_created: 'Created bid',
  bid_pdf_generated: 'Generated bid PDF',
  bid_shared: 'Shared bid',
  bid_status_changed: 'Changed bid status',
  llm_bid_draft: 'AI bid draft',
  bid_sent: 'Sent bid',
  crew_invited: 'Invited crew member',
  crew_joined: 'Crew member joined',
  clock_in: 'Clocked in',
  clock_out: 'Clocked out',
  job_completed: 'Completed job',
  note_added: 'Added note',
  photo_uploaded: 'Uploaded photo',
  // v2 M2+ H1.1 v3 (2026-08-17) — SAML SSO audit log labels.
  sso_login: 'SSO sign-in',
  sso_login_failed: 'SSO sign-in failed',
  // v2 M2+ H8.5 (2026-08-18) — H8 email preview event labels.
  // "Composed email" (the draft was created — usually a
  // short-lived state) is rare in the feed because the
  // H8.2 polish's send/cancel happens within seconds of
  // compose. "Sent email" is the main event; the label
  // mirrors "Sent bid" (the bid_sent event) for consistency.
  email_composed: 'Composed email',
  email_sent: 'Sent email',
  email_cancelled: 'Cancelled email',
  email_drafted: 'Saved email draft',
  reengage_sent: 'Re-engaged lost bid',
};

/** All event types known to the activity feed. Used to
 *  populate the type-filter multi-select. */
export const ALL_EVENT_TYPES = Object.keys(EVENT_LABEL);
