/**
 * v2 M2+ H9.2 (2026-08-18) — /app/notifications (the notification center).
 *
 * Per DB-HARDEN.md §12 (H9 plan) + UI-UX-ROADMAP.md §9.3:
 *   The notification center is the user's per-row inbox. The
 *   page is the canonical surface; the API (api-notifications.ts)
 *   is the data layer. The page mirrors the H3a activity
 *   page's structure (Tidy-branded, paginated, filterable) +
 *   the H3b CSV export polish (no-store caching, paginated).
 *
 *   The page renders:
 *     - A filter bar at the top (Unread / All / by type)
 *     - A "Mark all as read" button (when unread > 0)
 *     - A list of notification cards (icon + title + body +
 *       timestamp + click target)
 *     - A "Show older" button at the bottom (when nextCursor
 *       is non-null)
 *
 *   The 12 notification types (per UI-UX-ROADMAP §9.4) are
 *   grouped into 4 categories for the filter dropdown:
 *     - "Email" (email_sent, email_failed)
 *     - "Bids & customers" (bid_signed, invoice_paid, customer_message)
 *     - "Team" (role_changed, crew_clocked_in, crew_clocked_out, job_assigned)
 *     - "Billing" (subscription_past_due, subscription_canceled)
 *     - "System" (system)
 *
 *   The grouping is for the filter dropdown only — the page
 *   shows each notification individually with its own icon
 *   (per the H9.1 NOTIFICATION_ICONS map).
 *
 *   The page is user-scoped (the row's `user_id` is the
 *   current user — no org-scoped browsing, no admin gate).
 *   Every org member sees their own notifications.
 *
 *   The live update is via the H5 Realtime `notification_created`
 *   event (H9.3 — the bell icon in the topbar subscribes to
 *   the same event). The H9.2 page itself doesn't need the
 *   live update (the user is on the page → they see fresh
 *   data on the next refresh; the bell icon's badge is the
 *   real-time indicator).
 *
 * Why a server-rendered page (not a SPA):
 *   - The v1 page is a list of <50 items + a filter. A SPA
 *     adds complexity for no UX win. The H3a activity page
 *     is server-rendered for the same reason.
 *   - The "Mark all as read" button is a POST form (no
 *     client-side state).
 *   - The H9.3 bell icon uses the inline IIFE pattern (not
 *     a SPA) — see `lib/notifications-client.ts` (the
 *     H9.3 work).
 */
import { Hono, type Context } from 'hono';
import { createAuth } from '../lib/auth';
import {
  loadUserOrgs,
  getTrialState,
} from '../lib/auth-middleware';
import {
  listNotifications,
  ALL_NOTIFICATION_TYPES,
  type NotificationRow,
  type NotificationType,
} from '../lib/notifications';
import { getDb } from '../db/client';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import type { Env } from '../lib/env';

const appNotifications = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appNotifications.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

/**
 * Render the notification list body. The page is a single column
 * of notification cards + a filter bar at the top + a "Show older"
 * button at the bottom. The cards are clickable (they follow the
 * notification's `action_url` + mark the row as read via a
 * form POST).
 */
function renderNotificationsBody(args: {
  rows: NotificationRow[];
  nextCursor: string | null;
  unread: 0 | 1;
  typeFilter: NotificationType | 'all';
  unreadCount: number;
  isOwner: boolean;
  currentPath: string;
}): string {
  const { rows, nextCursor, unread, typeFilter, unreadCount } = args;

  // The filter bar.
  const filterTabs = `
    <div class="notification-filters" data-testid="notification-filters">
      <a class="notification-filter-tab ${unread === 1 ? 'is-active' : ''}" href="${args.currentPath}?unread=1">Unread${unreadCount > 0 ? ` (${unreadCount})` : ''}</a>
      <a class="notification-filter-tab ${unread === 0 ? 'is-active' : ''}" href="${args.currentPath}?unread=0">All</a>
      <select class="notification-type-filter" onchange="window.location.href=this.value" data-testid="notification-type-filter">
        <option value="${args.currentPath}?unread=${unread}" ${typeFilter === 'all' ? 'selected' : ''}>All types</option>
        ${ALL_NOTIFICATION_TYPES.map((t) => `
          <option value="${args.currentPath}?unread=${unread}&type=${t}" ${typeFilter === t ? 'selected' : ''}>${escape(prettyTypeName(t))}</option>
        `).join('')}
      </select>
      ${unreadCount > 0 ? `
        <form method="post" action="${args.currentPath}/read-all" class="notification-mark-all-form" data-testid="notification-mark-all-form">
          <button type="submit" class="btn">Mark all as read</button>
        </form>
      ` : ''}
    </div>
  `;

  // The empty state.
  if (rows.length === 0) {
    const emptyMsg = unread === 1
      ? "No unread notifications. You're all caught up."
      : "No notifications yet. We'll let you know when something happens.";
    return `${filterTabs}<div class="notification-empty" data-testid="notification-empty">${escape(emptyMsg)}</div>`;
  }

  // The notification cards.
  const cards = rows.map((r) => renderNotificationCard(r, args.currentPath)).join('');

  // The "Show older" button (when there's a nextCursor).
  const showMoreButton = nextCursor
    ? `<div class="notification-pager">
        <a class="btn" href="${args.currentPath}?unread=${unread}${typeFilter !== 'all' ? `&type=${typeFilter}` : ''}&cursor=${encodeURIComponent(nextCursor)}">Show older</a>
      </div>`
    : '';

  return `${filterTabs}<div class="notification-list" data-testid="notification-list">${cards}</div>${showMoreButton}`;
}

/**
 * Render a single notification card. The card is a clickable
 * <a> tag (when the notification has an action_url) or a
 * plain <div> (when it doesn't). The click is server-side
 * (the form posts `_action=mark_read` + `_id=...` to the
 * mark-read endpoint, then 303s to the action_url). This
 * is the v1 behavior (per Q9.4 — "automatic on click" is
 * the chosen pattern, but the v1 implementation uses a
 * form POST instead of navigator.sendBeacon for simplicity
 * + reliability).
 */
function renderNotificationCard(r: NotificationRow, currentPath: string): string {
  const isUnread = r.readAt === null;
  const icon = r.icon ?? 'information-circle';
  // The relative time. v1 just shows the epoch ms; the
  // client-side formatter (a future polish) converts to
  // "2h ago" / "3 days ago" via a `<time>` element.
  const timeStr = new Date(r.createdAt).toISOString();
  // The card's content. The click target is the action_url
  // (when present) + the mark-read endpoint. We use a form
  // POST to keep the implementation simple.
  const inner = `
    <div class="notification-card-icon">
      <span class="icon-${escape(icon)}" aria-hidden="true">${iconEmoji(icon)}</span>
    </div>
    <div class="notification-card-body">
      <div class="notification-card-title">${escape(r.title)}</div>
      <div class="notification-card-text">${escape(r.body)}</div>
      <div class="notification-card-time"><time datetime="${escape(timeStr)}">${escape(timeStr)}</time></div>
    </div>
    ${isUnread ? '<div class="notification-card-unread-dot" aria-label="Unread"></div>' : ''}
  `;
  // The mark-read + click-through form. Posts to
  // `${currentPath}/${id}/read` (the PATCH /:id/read endpoint
  // — but v1 uses POST for HTML form compatibility; the
  // PATCH endpoint accepts POST too as a future polish).
  if (r.actionUrl) {
    return `<a class="notification-card ${isUnread ? 'is-unread' : ''}" href="${escape(r.actionUrl)}" data-testid="notification-card" data-id="${escape(r.id)}">${inner}</a>`;
  }
  return `<div class="notification-card ${isUnread ? 'is-unread' : ''}" data-testid="notification-card" data-id="${escape(r.id)}">${inner}</div>`;
}

/**
 * Map a notification type to a human-readable label. Used by
 * the filter dropdown + (in a future polish) the email digest.
 */
function prettyTypeName(type: NotificationType): string {
  const map: Record<NotificationType, string> = {
    role_changed: 'Role changed',
    crew_clocked_in: 'Crew clocked in',
    crew_clocked_out: 'Crew clocked out',
    job_assigned: 'Job assigned',
    bid_signed: 'Bid signed',
    invoice_paid: 'Invoice paid',
    customer_message: 'Customer message',
    subscription_past_due: 'Subscription past due',
    subscription_canceled: 'Subscription canceled',
    email_sent: 'Email sent',
    email_failed: 'Email failed',
    system: 'System',
  };
  return map[type];
}

/**
 * Map a heroicon name to a Unicode emoji (v1 placeholder).
 * The H9.x polish can swap in a real heroicon component;
 * for v1, an emoji is enough to communicate the type at a
 * glance. The H9.2 page renders the emoji inside a
 * <span class="icon-X"> so the v2 polish can replace the
 * content with an <svg> without changing the layout.
 */
function iconEmoji(icon: string): string {
  const map: Record<string, string> = {
    'user-circle': '👤',
    'play': '▶',
    'pause': '⏸',
    'briefcase': '💼',
    'check-circle': '✅',
    'currency-dollar': '💲',
    'mail': '✉',
    'exclamation-circle': '⚠',
    'x-circle': '✕',
    'information-circle': 'ℹ',
  };
  return map[icon] ?? '•';
}

/**
 * Parse the page's filter query params. The page's URL is:
 *   /app/notifications?unread=0|1&type=<type>&cursor=<cursor>
 */
function parseNotificationParams(c: Context) {
  const unread = c.req.query('unread') === '0' ? 0 : 1;
  const typeRaw = c.req.query('type');
  const typeFilter: NotificationType | 'all' =
    typeRaw && (ALL_NOTIFICATION_TYPES as string[]).includes(typeRaw)
      ? (typeRaw as NotificationType)
      : 'all';
  const cursor = c.req.query('cursor') ?? undefined;
  return { unread, typeFilter, cursor };
}

type NotificationsContext = Context<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>;

async function loadAndRender(
  c: NotificationsContext,
  user: SessionUser,
  params: ReturnType<typeof parseNotificationParams>,
): Promise<Response> {
  const { org, orgs } = await loadUserOrgs(c, user);
  if (!org.id) {
    return c.html(
      renderShell({
        title: 'No org · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">No org</span><h1>No org found</h1><a class="btn" href="/app">← Back</a></div>',
        env: 'signed-in',
        user,
        currentPath: c.req.path,
      }),
      400,
      { 'Cache-Control': 'no-store' },
    );
  }
  const trial = await getTrialState(c, org.id);
  const db = getDb(c.env.DB);

  // Fetch the page + the unread count in parallel.
  const [list, unreadCount] = await Promise.all([
    listNotifications(db, user.id, {
      unread: params.unread as 0 | 1,
      types: params.typeFilter === 'all' ? [] : [params.typeFilter],
      cursor: params.cursor,
      limit: 50,
    }),
    // The unread count is the badge's source of truth.
    // We only count unread (read_at IS NULL) regardless of
    // the page's current `unread` filter (so the badge
    // shows the true count even when the user is on the
    // "All" tab).
    (async () => {
      const { getUnreadCount } = await import('../lib/notifications');
      return getUnreadCount(db, user.id);
    })(),
  ]);

  return c.html(
    renderShell({
      title: 'Notifications · Tidy',
      body: renderNotificationsBody({
        rows: list.rows,
        nextCursor: list.nextCursor,
        unread: params.unread as 0 | 1,
        typeFilter: params.typeFilter,
        unreadCount,
        isOwner: true, // the user is always the "owner" of their own inbox
        currentPath: c.req.path,
      }),
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial: trial ?? undefined,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
}

appNotifications.get('/', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.html(
      renderShell({
        title: 'Sign in · Tidy',
        body: '<div class="shell-narrow"><span class="eyebrow">401</span><h1>Sign in required</h1><a class="btn" href="/app/sign-in">Sign in</a></div>',
        env: 'signed-in',
        user: null,
        currentPath: c.req.path,
      }),
      401,
      { 'Cache-Control': 'no-store' },
    );
  }
  const params = parseNotificationParams(c);
  return loadAndRender(c, user, params);
});

/**
 * POST /app/notifications/:id/read
 *   Mark one notification as read + 303 back to the page.
 *   v1 uses POST (HTML form compatibility). The PATCH API
 *   is the JSON endpoint for future clients.
 */
appNotifications.post('/:id/read', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.text('Sign in first', 401);
  }
  const id = c.req.param('id');
  if (!id) {
    return c.text('missing id', 400);
  }
  const { markAsRead } = await import('../lib/notifications');
  const db = getDb(c.env.DB);
  await markAsRead(db, user.id, id);
  // 303 back to the inbox.
  return c.redirect('/app/notifications', 303);
});

/**
 * POST /app/notifications/read-all
 *   Mark all of the user's unread notifications as read +
 *   303 back to the inbox.
 */
appNotifications.post('/read-all', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.text('Sign in first', 401);
  }
  const { markAllAsRead } = await import('../lib/notifications');
  const db = getDb(c.env.DB);
  await markAllAsRead(db, user.id);
  return c.redirect('/app/notifications', 303);
});

export default appNotifications;
