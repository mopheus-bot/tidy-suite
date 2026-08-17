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
import { and, desc, eq, gte, inArray, lte, sql, or } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';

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
  source: 'user' | 'system' | 'sp';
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
 *  opaque base64-encoded (timestamp + id) tuple — the
 *  page reads rows strictly older than the cursor, ordered
 *  by (timestamp DESC, id ASC) for a stable total ordering. */
export interface ActivityPagination {
  cursor: string | null;
  limit: number;
}

/** Decoded cursor. We encode `{t: timestamp, i: id}` as
 *  base64 so the wire format is URL-safe. */
function encodeCursor(timestamp: number, id: string): string {
  return Buffer.from(JSON.stringify({ t: timestamp, i: id })).toString('base64url');
}

function decodeCursor(cursor: string): { timestamp: number; id: string } | null {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf-8'));
    if (typeof decoded.t !== 'number' || typeof decoded.i !== 'string') return null;
    return { timestamp: decoded.t, id: decoded.i };
  } catch {
    return null;
  }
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
      // Cursor: rows STRICTLY OLDER than (timestamp, id).
      // Uses the standard "row < cursor" pattern for DESC
      // ordering on (timestamp, id) — the `id` tiebreaker
      // makes the total order stable even when two events
      // share a timestamp (the H2f.2 SP clock events did
      // the same thing; see the cursor pattern there).
      conds.push(
        or(
          sql`${schema.usageEvents.createdAt} < ${new Date(decoded.timestamp)}`,
          and(
            sql`${schema.usageEvents.createdAt} = ${new Date(decoded.timestamp)}`,
            sql`${schema.usageEvents.id} > ${decoded.id}`
          )
        )!
      );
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
      conds.push(
        or(
          sql`${schema.auditLog.createdAt} < ${new Date(decoded.timestamp)}`,
          and(
            sql`${schema.auditLog.createdAt} = ${new Date(decoded.timestamp)}`,
            sql`${schema.auditLog.id} > ${decoded.id}`
          )
        )!
      );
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
        or(
          sql`${schema.serviceProviderAuditLog.createdAt} < ${new Date(decoded.timestamp)}`,
          and(
            sql`${schema.serviceProviderAuditLog.createdAt} = ${new Date(decoded.timestamp)}`,
            sql`${schema.serviceProviderAuditLog.id} > ${decoded.id}`
          )
        )!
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

  // 4. Sort by (timestamp DESC, id ASC) for stable ordering.
  allRows.sort((a, b) => {
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // 5. Truncate to the page + compute the next cursor.
  // If we over-fetched (got limit+1 rows), there's a next page.
  const hasMore = allRows.length > limit;
  const pageRows = hasMore ? allRows.slice(0, limit) : allRows;
  const nextCursor =
    hasMore && pageRows.length > 0
      ? encodeCursor(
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
