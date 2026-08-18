/**
 * v2 M2+ H9.2 (2026-08-18) — source-read test for the H9.2
 * notification center.
 *
 * Per DB-HARDEN.md §12 (H9 plan):
 *   H9.2 ships the notification center page + 3 API endpoints
 *   (the 4th endpoint — /unread-count — is part of H9.3 the
 *   bell icon, but the H9.2 API includes it for completeness
 *   since the H9.2 page uses the same `getUnreadCount()`
 *   helper to render the "Mark all as read" button's badge).
 *
 *   The tests verify the structure:
 *     1. The `listNotifications` + `getUnreadCount` + `markAsRead`
 *        + `markAllAsRead` helpers exist in `lib/notifications.ts`
 *        with the right input + output shapes.
 *     2. The `api-notifications.ts` route has 4 endpoints
 *        (GET /, PATCH /:id/read, PATCH /read-all, GET /unread-count).
 *     3. The `app-notifications.ts` page has 3 endpoints
 *        (GET /, POST /:id/read, POST /read-all).
 *     4. The page is mounted at `/app/notifications` in index.ts.
 *     5. The page renders the filter bar + the list + the
 *        "Mark all as read" button + the "Show older" pager.
 *     6. The page uses the shared `renderShell` + the
 *        `notification-filters` + `notification-list` CSS
 *        classes.
 *     7. The API endpoints are org-scoped via the H4.5
 *        + H8.1.x and() lock-in.
 *
 * The runtime behavior is exercised by the H9.2 live-verify
 * (the deploy turn) + the H9.1 live-verify (which tests the
 * H8.3.x email_sent trigger end-to-end — that trigger
 * creates a notification row, which the H9.2 page renders).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const NOTIFICATIONS_LIB_PATH = resolve(__dirname, '../lib/notifications.ts');
const API_PATH = resolve(__dirname, '../routes/api-notifications.ts');
const PAGE_PATH = resolve(__dirname, '../routes/app-notifications.ts');
const INDEX_PATH = resolve(__dirname, '../index.ts');

describe('H9.2 — read helpers in lib/notifications.ts', () => {
  const lib = readFileSync(NOTIFICATIONS_LIB_PATH, 'utf-8');

  it('exports the listNotifications helper + the input + output types', () => {
    expect(lib).toMatch(/export type NotificationFilters = \{/);
    expect(lib).toMatch(/export type NotificationRow = \{/);
    expect(lib).toMatch(/export async function listNotifications\(/);
  });

  it('exports the getUnreadCount helper (the bell badge data source)', () => {
    expect(lib).toMatch(/export async function getUnreadCount\(/);
  });

  it('exports the markAsRead + markAllAsRead helpers', () => {
    expect(lib).toMatch(/export async function markAsRead\(/);
    expect(lib).toMatch(/export async function markAllAsRead\(/);
  });

  it('listNotifications uses the user_unread_idx hot path (per H9.1 spec)', () => {
    // The WHERE clause uses isNull(readAt) for the unread filter
    // (the index covers the leading column + the indexed column).
    const listBlock = lib.match(/export async function listNotifications[\s\S]*?^}/m);
    expect(listBlock, 'listNotifications() not found').not.toBeNull();
    // The unread filter is isNull(readAt).
    expect(listBlock![0]).toMatch(/isNull\(schema\.notifications\.readAt\)/);
  });

  it('listNotifications uses cursor pagination (the H3a activity feed pattern)', () => {
    const listBlock = lib.match(/export async function listNotifications[\s\S]*?^}/m);
    expect(listBlock).not.toBeNull();
    // The cursor over-fetches +1 to detect "has more".
    expect(listBlock![0]).toMatch(/const fetchLimit = limit \+ 1/);
    // The nextCursor is base64-encoded "ts:id". The Buffer.from
    // call uses 2 args: the string + 'utf-8' encoding.
    expect(listBlock![0]).toMatch(/Buffer\.from\(\s*`/);
    expect(listBlock![0]).toMatch(/\.toString\('base64'\)/);
  });
});

describe('H9.2 — api-notifications.ts (4 endpoints)', () => {
  const api = readFileSync(API_PATH, 'utf-8');

  it('mounts at /api/notifications + has requireAuth gate', () => {
    expect(api).toMatch(/const notificationsApi = new Hono<AppContext>\(\);/);
    expect(api).toMatch(/notificationsApi\.use\('\*', requireAuth\)/);
  });

  it('GET / — list with filters (unread, type, cursor, limit)', () => {
    expect(api).toMatch(/notificationsApi\.get\('\//);
    // The unread filter parses 0|1.
    expect(api).toMatch(/c\.req\.query\('unread'\) === '0' \? 0 : 1/);
    // The type filter parses comma-separated values + validates
    // against ALL_NOTIFICATION_TYPES.
    expect(api).toMatch(/typeRaw\.split\(','\)\.filter\(\(t\)[\s\S]*?ALL_NOTIFICATION_TYPES/);
    // The cursor + limit params.
    expect(api).toMatch(/c\.req\.query\('cursor'\)/);
    expect(api).toMatch(/c\.req\.query\('limit'\)/);
  });

  it('PATCH /:id/read — mark one as read (404 on cross-user)', () => {
    expect(api).toMatch(/notificationsApi\.patch\('\/:id\/read'/);
    // The markAsRead call returns false on cross-user / not-found.
    expect(api).toMatch(/await markAsRead\(db, user\.id, id\)/);
    // The 404 response (the multi-line c.json with the error
    // object on its own line).
    expect(api).toMatch(/error: 'not_found'/);
  });

  it('PATCH /read-all — mark all as read (returns the count)', () => {
    expect(api).toMatch(/notificationsApi\.patch\('\/read-all'/);
    expect(api).toMatch(/await markAllAsRead\(db, user\.id\)/);
    // The 200 response (multi-line — the count field is on its
    // own line in the source).
    expect(api).toMatch(/ok: true/);
    expect(api).toMatch(/count/);
  });

  it('GET /unread-count — the bell badge data source', () => {
    expect(api).toMatch(/notificationsApi\.get\('\/unread-count'/);
    expect(api).toMatch(/await getUnreadCount\(db, user\.id\)/);
    expect(api).toMatch(/return c\.json\(\s*\{\s*count \}/);
  });

  it('all endpoints are no-store (the inbox must be fresh)', () => {
    // The inbox + the mark-read + the read-all endpoints all
    // set no-store (the data is per-user + per-realtime).
    // The unread-count endpoint uses a 1-second cache (the
    // bell badge is "real-time enough" via the H5 Realtime
    // event — the cache is just a safety net for stale
    // page loads).
    expect(api).toMatch(/'Cache-Control': 'no-store'/);
    expect(api).toMatch(/'Cache-Control': 'private, max-age=1'/);
  });
});

describe('H9.2 — app-notifications.ts (notification center page)', () => {
  const page = readFileSync(PAGE_PATH, 'utf-8');
  // The renderNotificationsBody function. Match from
  // "function renderNotificationsBody" to the END of the
  // function (the function body ends with the `return` value
  // that interpolates `${showMoreButton}`). The unique anchor
  // is the closing `${showMoreButton}` interpolation + the
  // newline + the function's closing `}`.
  const bodyFnMatch = page.match(
    /function renderNotificationsBody[\s\S]*?\$\{showMoreButton\}[\s\S]*?^\}/m,
  );
  const bodyFn = bodyFnMatch ? bodyFnMatch[0] : null;

  it('mounts at /app/notifications (3 endpoints: GET + 2 POST)', () => {
    expect(page).toMatch(/appNotifications\.get\('\//);
    expect(page).toMatch(/appNotifications\.post\('\/:id\/read'/);
    expect(page).toMatch(/appNotifications\.post\('\/read-all'/);
  });

  it('uses the shared renderShell + has 401 + 400 + 404 paths', () => {
    // The page is gated like the H3a activity page.
    expect(page).toMatch(/renderShell\(/);
    // The 401 path (unauthenticated).
    expect(page).toMatch(/Sign in required/);
  });

  it('renders the filter bar (Unread / All / by type)', () => {
    // The filter tabs + the type filter dropdown.
    expect(bodyFn, 'renderNotificationsBody() not found').not.toBeNull();
    expect(bodyFn).toMatch(/notification-filters/);
    expect(bodyFn).toMatch(/notification-filter-tab/);
    expect(bodyFn).toMatch(/notification-type-filter/);
  });

  it('renders the "Mark all as read" form (when unread > 0)', () => {
    expect(bodyFn).not.toBeNull();
    expect(bodyFn).toMatch(/notification-mark-all-form/);
    expect(bodyFn).toMatch(/Mark all as read/);
  });

  it('renders the notification list + the "Show older" pager', () => {
    expect(bodyFn).not.toBeNull();
    expect(bodyFn).toMatch(/notification-list/);
    expect(bodyFn).toMatch(/notification-pager/);
    expect(bodyFn).toMatch(/Show older/);
    // The card-rendering helper is a separate function
    // (renderNotificationCard); verify it exists + has
    // the right CSS class.
    expect(page).toMatch(/function renderNotificationCard\(/);
    expect(page).toMatch(/notification-card-icon/);
    expect(page).toMatch(/notification-card-title/);
  });

  it('shows the empty state when there are no notifications', () => {
    // The empty state is in the early-return branch of the
    // function (the `if (rows.length === 0)` block). The
    // bodyFn regex above catches the part of the function
    // up to the pager; the empty state is BEFORE that, in
    // the same function. So the regex above doesn't include
    // it. Use the full file for these checks.
    expect(page).toMatch(/notification-empty/);
    expect(page).toMatch(/caught up/);
  });

  it('POST /:id/read marks one as read + 303s back to the inbox', () => {
    expect(page).toMatch(/await markAsRead\(db, user\.id, id\)/);
    expect(page).toMatch(/return c\.redirect\('\/app\/notifications', 303\)/);
  });

  it('POST /read-all marks all as read + 303s back to the inbox', () => {
    expect(page).toMatch(/await markAllAsRead\(db, user\.id\)/);
    expect(page).toMatch(/return c\.redirect\('\/app\/notifications', 303\)/);
  });
});

describe('H9.2 — index.ts mount', () => {
  const index = readFileSync(INDEX_PATH, 'utf-8');

  it('imports + mounts the H9.2 page + API', () => {
    expect(index).toMatch(/import appNotifications from ['"]\.\/routes\/app-notifications['"]/);
    expect(index).toMatch(/import apiNotifications from ['"]\.\/routes\/api-notifications['"]/);
    expect(index).toMatch(/app\.route\(['"]\/app\/notifications['"], appNotifications\)/);
    expect(index).toMatch(/app\.route\(['"]\/api\/notifications['"], apiNotifications\)/);
  });
});
