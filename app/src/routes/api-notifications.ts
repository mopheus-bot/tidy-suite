/**
 * v2 M2+ H9.2 (2026-08-18) — Notification center API.
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.3:
 *   The notification center is the user's per-row inbox. The
 *   API is the data layer for the `/app/notifications` page
 *   (H9.2) + the bell icon's dropdown (H9.3 — uses the
 *   /unread-count endpoint for the badge + the H5 Realtime
 *   `notification_created` event for the live update).
 *
 *   4 endpoints (per the §9.6 spec):
 *     GET    /api/notifications              — list (filters + pagination)
 *     PATCH  /api/notifications/:id/read     — mark one as read
 *     PATCH  /api/notifications/read-all     — mark all as read
 *     GET    /api/notifications/unread-count — bell icon's badge
 *
 *   All endpoints are per-user (the row's `user_id` is the
 *   current user — cross-user access returns 404). The
 *   user_id comes from the session (set by requireAuth).
 *
 *   Why a JSON API + a server-rendered page (not a SPA):
 *     - The v1 page is a server-rendered HTML list (mirrors
 *       the H3a activity page pattern). The page is the
 *       "canonical" surface; the API is the data layer.
 *     - The H9.3 bell icon uses /unread-count + the H5
 *       Realtime event for the live update. The H9.3 client
 *       is an inline `<script>` IIFE in the topbar (not a
 *       React app) — see H9.3.
 *     - The API is the foundation for future H9.x surfaces
 *       (e.g. a push notification trigger, a per-type
 *       opt-in via a mobile app, etc.).
 *
 * Auth: requireAuth. The page is org-scoped + user-scoped
 * (cross-user access returns 404). The v1 has no admin gate
 * (every org member sees their own notifications; the H3a
 * "admins only" Q3.1 question doesn't apply to the H9 inbox
 * — the inbox is personal, not org-wide).
 */
import { Hono } from 'hono';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import {
  listNotifications,
  markAsRead,
  markAllAsRead,
  getUnreadCount,
  ALL_NOTIFICATION_TYPES,
  type NotificationType,
} from '../lib/notifications';
import { getDb } from '../db/client';

const notificationsApi = new Hono<AppContext>();

notificationsApi.use('*', requireAuth);

/**
 * GET /api/notifications
 *   Query params:
 *     unread (0|1, default 1) — when 1, only unread rows
 *     type   (multi, comma-separated) — filter by type (e.g. "email_sent,bid_signed")
 *     cursor (string) — opaque pagination cursor
 *     limit  (number, default 50, max 200)
 *   Response: { items: NotificationRow[], nextCursor: string|null }
 */
notificationsApi.get('/', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  // Parse the query params.
  const unread = c.req.query('unread') === '0' ? 0 : 1;
  const typeRaw = c.req.query('type');
  const types: NotificationType[] = typeRaw
    ? typeRaw.split(',').filter((t): t is NotificationType =>
        (ALL_NOTIFICATION_TYPES as string[]).includes(t),
      )
    : [];
  const cursor = c.req.query('cursor') ?? undefined;
  const limitRaw = parseInt(c.req.query('limit') ?? '50', 10);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 50;

  const db = getDb(c.env.DB);
  const result = await listNotifications(db, user.id, {
    unread,
    types,
    cursor,
    limit,
  });
  return c.json(
    { items: result.rows, nextCursor: result.nextCursor },
    200,
    { 'Cache-Control': 'no-store' },
  );
});

/**
 * PATCH /api/notifications/:id/read
 *   Mark one notification as read. Cross-user access returns 404
 *   (the row doesn't exist for this user).
 *   Response: { ok: true } on success, { error: 'not_found' } on miss.
 */
notificationsApi.patch('/:id/read', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  const id = c.req.param('id');
  if (!id) {
    return c.json({ error: 'missing_id', message: 'Notification id is required.' }, 400);
  }
  const db = getDb(c.env.DB);
  const ok = await markAsRead(db, user.id, id);
  if (!ok) {
    return c.json({ error: 'not_found', message: 'Notification not found or already read.' }, 404);
  }
  return c.json({ ok: true }, 200, { 'Cache-Control': 'no-store' });
});

/**
 * PATCH /api/notifications/read-all
 *   Mark all of the user's unread notifications as read.
 *   Response: { ok: true, count: N } where N is the number of rows updated.
 */
notificationsApi.patch('/read-all', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  const db = getDb(c.env.DB);
  const count = await markAllAsRead(db, user.id);
  return c.json({ ok: true, count }, 200, { 'Cache-Control': 'no-store' });
});

/**
 * GET /api/notifications/unread-count
 *   Returns just the unread count for the bell icon's badge.
 *   The H9.3 bell icon calls this on page load (the live
 *   update is via the H5 Realtime `notification_created` event).
 *   Response: { count: number }
 */
notificationsApi.get('/unread-count', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  }
  const db = getDb(c.env.DB);
  const count = await getUnreadCount(db, user.id);
  return c.json(
    { count },
    200,
    // Short cache (1 second) — the bell badge is "real-time
    // enough" via the H5 Realtime event, but a stale page
    // load shouldn't show 0 for too long.
    { 'Cache-Control': 'private, max-age=1' },
  );
});

export default notificationsApi;
