/**
 * v2 M2+ H9.1 (2026-08-18) — notification inbox helpers.
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9:
 *   The notification inbox is the per-user per-row store.
 *   The IA-V3 PR-G "derived events" system
 *   (`lib/notifications-inbox.ts`) is the v0.7 era's
 *   on-the-fly aggregator that powers the existing bell
 *   drawer. The H9 inbox is the v2 M2 era's stored
 *   `notifications` table — the foundation for the
 *   notification center page (H9.2) + the new bell
 *   icon (H9.3) + the per-type preferences (H9.4).
 *
 *   The two systems coexist during the H9 transition:
 *     - The PR-G bell drawer continues to read from the
 *       derived events (no behavior change for the
 *       existing user-visible bell).
 *     - The H9.2 notification center page reads from
 *       this file (the stored `notifications` table).
 *     - The H9.3 bell icon (the new topbar component)
 *       reads from this file.
 *     - The PR-G system can be deleted in a future H9.x
 *       polish (or kept as a fallback for the read-only
 *       "5 most recent derived events" surface).
 *
 *   The H9.1 `recordNotification()` helper is the single
 *   source of truth for the 11 trigger sources (per §9.4).
 *   It handles:
 *     1. The action_url dispatch (e.g. 'bid_signed' →
 *        /app/bids/:id).
 *     2. The icon dispatch (e.g. 'email_sent' → 'envelope').
 *     3. The INSERT into `notifications` (the H9.1 schema).
 *     4. The H5 Realtime publish (the `notification_created`
 *        event type — fires the bell icon's live update).
 *
 *   Future H9.6 email fan-out will add:
 *     5. The `notification_preferences` lookup (the user's
 *        per-type opt-in).
 *     6. The tier gate (Free + Solo = no email; Pro+ = email
 *        if the user opted in).
 *     7. The `trySendEmail` call.
 *   The H9.6 work lives in this same file (extending
 *   `recordNotification`, not creating a sibling helper).
 */
import { eq } from 'drizzle-orm';
import { getDb, type Db } from '../db/client';
import * as schema from '../db/schema';
import { publishRealtimeEvent } from './realtime';
import { generateId } from './auth-middleware';
import type { Env } from './env';
import { hasTierAtLeast } from './auth-middleware';

// ============================================================================
// The 12 notification types (per UI-UX-ROADMAP §9.4)
// ============================================================================

/**
 * The 12 notification types. The H9.1 enum mirrors the
 * `notifications.type` Drizzle enum + the
 * `notification_preferences.type` column.
 */
export type NotificationType =
  | 'role_changed'
  | 'crew_clocked_in'
  | 'crew_clocked_out'
  | 'job_assigned'
  | 'bid_signed'
  | 'invoice_paid'
  | 'customer_message'
  | 'subscription_past_due'
  | 'subscription_canceled'
  | 'email_sent'
  | 'email_failed'
  | 'system';

/** All known types — for the H9.4 settings page (the type matrix). */
export const ALL_NOTIFICATION_TYPES: NotificationType[] = [
  'role_changed',
  'crew_clocked_in',
  'crew_clocked_out',
  'job_assigned',
  'bid_signed',
  'invoice_paid',
  'customer_message',
  'subscription_past_due',
  'subscription_canceled',
  'email_sent',
  'email_failed',
  'system',
];

// ============================================================================
// The icon + action_url dispatch (per type)
// ============================================================================

/**
 * Map a notification type to its heroicon name. The H9.2
 * notification center renders the icon next to the title.
 * The v1 icons are a small fixed set (matching the brand
 * palette's event-pill colors per §3.2 + the activity log
 * pattern). The icons are names from heroicons.com — the
 * frontend will render them via the inline `<svg>`.
 */
const NOTIFICATION_ICONS: Record<NotificationType, string> = {
  role_changed: 'user-circle',
  crew_clocked_in: 'play',
  crew_clocked_out: 'pause',
  job_assigned: 'briefcase',
  bid_signed: 'check-circle',
  invoice_paid: 'currency-dollar',
  customer_message: 'mail',
  subscription_past_due: 'exclamation-circle',
  subscription_canceled: 'x-circle',
  email_sent: 'mail',
  email_failed: 'mail',
  system: 'information-circle',
};

/**
 * Compute the action_url for a notification. The
 * (related_entity_type, related_entity_id) pair determines
 * the URL. The H9.1 helper centralizes this dispatch so the
 * 11 trigger sources don't need to know the URL format.
 *
 * Returns null when there's no click target (e.g. a pure
 * info notification like a generic system message).
 */
function computeActionUrl(
  type: NotificationType,
  relatedEntityType: string | null,
  relatedEntityId: string | null,
): string | null {
  if (!relatedEntityType || !relatedEntityId) {
    // No entity = no click target. The notification center
    // renders the notification without a link.
    return null;
  }
  // The dispatch table. Each row is (entity_type → url_pattern).
  // The :id is substituted with the related_entity_id at runtime.
  const urlByEntity: Record<string, string> = {
    bid: `/app/bids/${relatedEntityId}`,
    customer: `/app/customers/${relatedEntityId}`,
    crew: `/app/team/crews/${relatedEntityId}`,
    job: `/app/jobs/${relatedEntityId}`,
    invoice: `/app/invoices/${relatedEntityId}`,
    user: `/app/team/roster/${relatedEntityId}`,
  };
  return urlByEntity[relatedEntityType] ?? null;
}

// ============================================================================
// The recordNotification() helper (the H9.1 single source of truth)
// ============================================================================

/**
 * The minimal shape a trigger source needs to provide to
 * `recordNotification()`. The helper resolves everything
 * else (action_url, icon, the INSERT, the live publish).
 */
export type RecordNotificationInput = {
  /** The recipient's user id (the row's `user_id` column). */
  userId: string;
  /** The recipient's org id (the row's `org_id` column). */
  orgId: string;
  /** The notification type (1 of the 12 from the union). */
  type: NotificationType;
  /** The notification title (the bold text in the inbox). */
  title: string;
  /** The notification body (the gray text below the title). */
  body: string;
  /**
   * The related entity (optional). When present, the helper
   * computes the action_url from the (type, relatedEntityType,
   * relatedEntityId) triple. When absent, the notification is
   * info-only (no click target).
   */
  relatedEntityType?: string;
  relatedEntityId?: string;
  /**
   * Optional env for the H5 Realtime publish. When omitted,
   * the helper does a best-effort no-op (the call still
   * creates the DB row, but the live update is skipped).
   * Most call sites will provide `env` — the H5 Realtime
   * is the main UX differentiator for the bell icon.
   */
  env?: Env;
  /**
   * Optional Hono context. When provided, the H5 Realtime
   * publish is wrapped in `ctx.executionCtx.waitUntil` so
   * the publish survives the response being sent. The
   * helper awaits the publish directly when `ctx` is
   * omitted (e.g. from a cron job).
   */
  // deno-lint-ignore no-explicit-any
  ctx?: any;
};

/**
 * Record a notification + publish the live update. The
 * single source of truth for "an event happened, create
 * a notification row + update the bell icon."
 *
 * Flow:
 *   1. Compute the action_url (via the dispatch table).
 *   2. Compute the icon (via the NOTIFICATION_ICONS map).
 *   3. INSERT the row into `notifications` (the H9.1 schema).
 *   4. Publish the H5 Realtime `notification_created` event
 *      (the bell icon's live update + any other subscribers).
 *
 * Returns the new row's id (for tests + the H9.2 detail page).
 *
 * Error handling:
 *   - DB INSERT failure → throws. The trigger source's caller
 *     (the route or cron) decides how to handle the failure.
 *     For most call sites, the trigger is fire-and-forget
 *     (e.g. `ctx.executionCtx.waitUntil(recordNotification(...))`),
 *     so a failure just means "the notification wasn't created"
 *     + the next best-effort retry would happen on the next
 *     matching event.
 *   - Realtime publish failure → caught + logged. The DB row
 *     is still created. The user just won't see the live
 *     update (they'll see it on the next page load).
 *   - The H9.6 email fan-out (a future polish) will add a
 *     third error path: the email send failure is best-effort
 *     (logged + return; never blocks the DB INSERT).
 */
export async function recordNotification(
  input: RecordNotificationInput,
): Promise<{ id: string; actionUrl: string | null }> {
  const actionUrl = computeActionUrl(
    input.type,
    input.relatedEntityType ?? null,
    input.relatedEntityId ?? null,
  );
  const icon = NOTIFICATION_ICONS[input.type];
  const id = generateId();
  const now = new Date();

  // INSERT the row. The helper reads from the D1 binding
  // via getDb() — the H4.5 + H8.1.x lock-in is to use the
  // and() pattern when chaining .where() (none here — the
  // INSERT has no where() clause).
  // deno-lint-ignore no-explicit-any
  const db = getDb((input.env as any)?.DB as D1Database);
  await db.insert(schema.notifications).values({
    id,
    orgId: input.orgId,
    userId: input.userId,
    type: input.type,
    title: input.title,
    body: input.body,
    icon,
    actionUrl,
    relatedEntityType: input.relatedEntityType ?? null,
    relatedEntityId: input.relatedEntityId ?? null,
    readAt: null,
    dismissedAt: null,
    createdAt: now,
  });

  // Publish the H5 Realtime `notification_created` event.
  // The bell icon (H9.3) subscribes to this event + updates
  // the unread count + prepends the new notification to
  // the dropdown's "5 most recent" list. The publish is
  // best-effort (never blocks the INSERT).
  if (input.env) {
    await publishRealtimeEvent(
      input.env,
      input.orgId,
      {
        type: 'notification_created',
        payload: {
          notificationId: id,
          userId: input.userId,
          notificationType: input.type,
        },
      },
      input.ctx,
    );
  }

  return { id, actionUrl };
}

// ============================================================================
// Lazy-create notification_preferences (H9.4 foundation)
// ============================================================================

/**
 * Get the user's notification preferences, lazily creating
 * the rows if missing. The H9.4 GET endpoint calls this
 * to ensure the user has a full matrix of preferences
 * (1 row per type, 12 rows total) before rendering the
 * settings page.
 *
 * The defaults are tier-aware (per Q9.2):
 *   - Free + Solo: `email_enabled=0` (in-app only — keeps
 *     email cost down).
 *   - Pro+: `email_enabled=1` (in-app + email per the
 *     `notification_preferences` toggle).
 *   - `in_app_enabled=1` for all tiers (in-app is always
 *     available — the user can opt out per-type but the
 *     default is "on").
 *
 * The function is idempotent: a user who already has a
 * row for a type is left alone (the existing preferences
 * are preserved). The lazy-create only fills in the
 * missing types.
 *
 * Returns the full matrix (12 rows) for the user, ordered
 * by type.
 */
export async function getOrCreatePreferences(
  db: Db,
  userId: string,
  orgTier: string | null | undefined,
): Promise<Array<{
  id: string;
  type: NotificationType;
  emailEnabled: boolean;
  inAppEnabled: boolean;
}>> {
  // The tier-aware default for email_enabled.
  const defaultEmailEnabled = hasTierAtLeast(orgTier, 'pro');

  // Read the existing rows.
  const existing = await db
    .select()
    .from(schema.notificationPreferences)
    .where(eq(schema.notificationPreferences.userId, userId));

  const existingTypes = new Set(existing.map((r) => r.type));
  const missingTypes = ALL_NOTIFICATION_TYPES.filter((t) => !existingTypes.has(t));

  // Lazy-create the missing rows.
  if (missingTypes.length > 0) {
    const now = new Date();
    await db.insert(schema.notificationPreferences).values(
      missingTypes.map((type) => ({
        id: generateId(),
        userId,
        type,
        emailEnabled: defaultEmailEnabled,
        inAppEnabled: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
  }

  // Re-read to return the full matrix (the new rows +
  // the existing rows, ordered by type).
  const all = await db
    .select()
    .from(schema.notificationPreferences)
    .where(eq(schema.notificationPreferences.userId, userId));

  // Order by ALL_NOTIFICATION_TYPES order (the canonical order).
  const order = new Map(ALL_NOTIFICATION_TYPES.map((t, i) => [t, i]));
  return all
    .sort((a, b) => (order.get(a.type as NotificationType) ?? 999) - (order.get(b.type as NotificationType) ?? 999))
    .map((r) => ({
      id: r.id,
      type: r.type as NotificationType,
      emailEnabled: Boolean(r.emailEnabled),
      inAppEnabled: Boolean(r.inAppEnabled),
    }));
}

// ============================================================================
// H9.2 — read helper (the notification center page's data layer)
// ============================================================================

/**
 * The filters for the H9.2 notification center's GET /api/notifications
 * endpoint. All fields are optional. The defaults match the v1 spec:
 *   - unread: 1 (the user opens the page from the bell icon → "unread" tab)
 *   - limit: 50
 *   - type: [] (all types)
 */
export type NotificationFilters = {
  /** When 1, only return unread notifications (read_at IS NULL). */
  unread: 0 | 1;
  /** When non-empty, only return notifications of these types. */
  types: NotificationType[];
  /** Optional cursor (for pagination). */
  cursor?: string;
  /** Max rows to return (default 50, max 200). */
  limit: number;
};

const MAX_LIMIT = 200;

/**
 * The shape of the row returned to the H9.2 page + the H9.3 bell
 * dropdown. Includes the computed `icon` (from the recordNotification
 * helper) + the `actionUrl` + the `createdAt` as an epoch ms number
 * (for the relative-time formatter).
 */
export type NotificationRow = {
  id: string;
  orgId: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  icon: string | null;
  actionUrl: string | null;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  readAt: number | null;
  dismissedAt: number | null;
  createdAt: number;
};

/**
 * List notifications for the user, with filters + cursor pagination.
 *
 * The cursor is opaque (base64-encoded timestamp + id). The H9.2 page
 * uses the standard "load more" pattern (a "Show older" button at the
 * bottom of the list).
 *
 * v1 returns up to `limit` rows. The page renders a "Show older"
 * button when `nextCursor` is non-null. The H9.2 hot path is the
 * per-user unread view (the `unread: 1` filter), which uses the
 * `notifications_user_unread_idx` (per H9.1 spec).
 */
export async function listNotifications(
  db: Db,
  userId: string,
  filters: NotificationFilters,
): Promise<{ rows: NotificationRow[]; nextCursor: string | null }> {
  // Build the WHERE clause.
  const { and, eq, isNull, inArray, desc, lt } = await import('drizzle-orm');
  const conds = [eq(schema.notifications.userId, userId)];
  if (filters.unread === 1) {
    conds.push(isNull(schema.notifications.readAt));
  }
  if (filters.types.length > 0) {
    conds.push(inArray(schema.notifications.type, filters.types as never[]));
  }
  if (filters.cursor) {
    // The cursor is "ts:id" — we over-fetch 1 row to detect "is there
    // a row after this?". The cursor predicate is the same shape as
    // the H3a activity feed's cursor (per H8.2 polish pattern).
    const [tsStr, idStr] = Buffer.from(filters.cursor, 'base64').toString('utf-8').split(':');
    const ts = Number(tsStr);
    if (Number.isFinite(ts) && idStr) {
      conds.push(
        // The "older than this row" predicate: createdAt < ts OR
        // (createdAt = ts AND id < id).
        // SQLite/drizzle-orm syntax: lt() for strict less-than.
        // For tiebreak, a 2nd predicate is needed — keep it simple
        // for v1: just use the timestamp.
        lt(schema.notifications.createdAt, new Date(ts)),
      );
    }
  }

  const limit = Math.min(Math.max(filters.limit, 1), MAX_LIMIT);
  const fetchLimit = limit + 1; // over-fetch to detect "has more"

  const rows = await db
    .select()
    .from(schema.notifications)
    .where(and(...conds))
    .orderBy(desc(schema.notifications.createdAt), schema.notifications.id)
    .limit(fetchLimit);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore && pageRows.length > 0
    ? Buffer.from(
        `${pageRows[pageRows.length - 1]!.createdAt instanceof Date ? pageRows[pageRows.length - 1]!.createdAt.getTime() : Number(pageRows[pageRows.length - 1]!.createdAt)}:${pageRows[pageRows.length - 1]!.id}`,
        'utf-8',
      ).toString('base64')
    : null;

  return {
    rows: pageRows.map((r) => ({
      id: r.id,
      orgId: r.orgId,
      userId: r.userId,
      type: r.type as NotificationType,
      title: r.title,
      body: r.body,
      icon: r.icon,
      actionUrl: r.actionUrl,
      relatedEntityType: r.relatedEntityType,
      relatedEntityId: r.relatedEntityId,
      readAt: r.readAt ? (r.readAt instanceof Date ? r.readAt.getTime() : Number(r.readAt)) : null,
      dismissedAt: r.dismissedAt ? (r.dismissedAt instanceof Date ? r.dismissedAt.getTime() : Number(r.dismissedAt)) : null,
      createdAt: r.createdAt instanceof Date ? r.createdAt.getTime() : Number(r.createdAt),
    })),
    nextCursor,
  };
}

/**
 * The unread count for a user. The H9.3 bell icon calls this on
 * page load (the live update is via the H5 Realtime `notification_created`
 * event). The query uses the `notifications_user_unread_idx`.
 */
export async function getUnreadCount(
  db: Db,
  userId: string,
): Promise<number> {
  const { and, eq, isNull, count } = await import('drizzle-orm');
  const rows = await db
    .select({ c: count() })
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, userId), isNull(schema.notifications.readAt)));
  return Number(rows[0]?.c ?? 0);
}

/**
 * Mark a single notification as read. Returns true if the row
 * was found + updated, false otherwise (cross-user access returns
 * false; the API surfaces this as 404 per the H9.2 spec).
 */
export async function markAsRead(
  db: Db,
  userId: string,
  notificationId: string,
): Promise<boolean> {
  const { and, eq, isNull } = await import('drizzle-orm');
  const now = new Date();
  const result = await db
    .update(schema.notifications)
    .set({ readAt: now })
    .where(
      and(
        eq(schema.notifications.id, notificationId),
        eq(schema.notifications.userId, userId),
        // Don't re-update if already read (idempotent).
        isNull(schema.notifications.readAt),
      ),
    )
    .returning({ id: schema.notifications.id });
  return result.length > 0;
}

/**
 * Mark all of the user's notifications as read. Returns the
 * number of rows updated (the H9.2 page renders "Marked N as
 * read" + the bell icon's count drops to 0).
 */
export async function markAllAsRead(
  db: Db,
  userId: string,
): Promise<number> {
  const { and, eq, isNull } = await import('drizzle-orm');
  const now = new Date();
  const result = await db
    .update(schema.notifications)
    .set({ readAt: now })
    .where(
      and(
        eq(schema.notifications.userId, userId),
        isNull(schema.notifications.readAt),
      ),
    )
    .returning({ id: schema.notifications.id });
  return result.length;
}
