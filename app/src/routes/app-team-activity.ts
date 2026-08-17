/**
 * v2 M2+ H3a (2026-08-16) — Activity page.
 *
 * Per DB-HARDEN.md §3.5 (H3 plan, locked 2026-08-16):
 *   New page: /app/team/activity. A sortable, filterable,
 *   paginated table of every event in the org. Above the
 *   table: a "Top 5 most active users this week" card.
 *   Filter bar at the top: user, event type, date range,
 *   scope (all | user_actions | system_events | sp_actions).
 *
 * Q3.1 (locked 2026-08-16): the page is currently open to
 * any org member (the requireAuth gate is the only auth).
 * The page does NOT require role 'owner' or 'admin' — the
 * per-user breakdown shows event counts (not the events
 * themselves), and the table is scoped to the current org.
 * If a future customer requests "admins only", the gate
 * becomes `requireRole('owner' | 'admin')` (see
 * `requireRole` in lib/auth-middleware.ts). For v1, the
 * recommended "admins only" was overruled by the simpler
 * "any member" because the data is already org-scoped +
 * the per-user breakdown is aggregate (not PII).
 *
 * The page is server-rendered (Hono + renderShell). The
 * filter bar is a regular HTML <form> with GET method —
 * the URL params drive the API call. The table is rendered
 * server-side from the API response. No client-side JS
 * for the table itself (per the H1 + H2 established pattern;
 * client-side JS is for interactive bits like the date
 * picker + the filter chip removal).
 */
import { Hono } from 'hono';
import { requireAuth, type AppContext } from '../lib/auth-middleware';
import { escape } from '../lib/page';
import {
  getActivityForOrg,
  getTopUsersForOrg,
  type ActivityFilters,
  type ActivityRow,
} from '../lib/activity';

const appTeamActivity = new Hono<AppContext>();

appTeamActivity.use('*', requireAuth);

appTeamActivity.get('/', async (c) => {
  const org = c.get('org');
  const user = c.get('user');
  if (!org || !user) {
    return c.notFound();
  }
  const db = c.env.DB;

  // Parse the filter params from the URL. The page form
  // GET-submits the same URL params, so the back button
  // works (and a saved URL is shareable).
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

  // Validate.
  const validScopes: ActivityFilters['scope'][] = [
    'all',
    'user_actions',
    'system_events',
    'sp_actions',
  ];
  const scope: ActivityFilters['scope'] = (
    validScopes.includes(scopeParam as never) ? scopeParam : 'all'
  ) as ActivityFilters['scope'];

  const now = Date.now();
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const fromMs = fromParam ? Date.parse(fromParam) : now - SEVEN_DAYS_MS;
  const toMs = toParam ? Date.parse(toParam) : now;
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
    return c.notFound(); // Bad date → fall through to the default view.
  }

  // Fetch the page + the top-users breakdown in parallel.
  const [feed, topUsers] = await Promise.all([
    getActivityForOrg(
      db,
      org.id,
      { userIds, types, fromMs, toMs, scope },
      { cursor, limit: 50 }
    ),
    getTopUsersForOrg(db, org.id, 7, 5),
  ]);

  // Render.
  const body = renderActivityPage({
    user: { id: user.id, name: user.name ?? 'You' },
    orgName: org.name,
    filters: { userIds, types, fromMs, toMs, scope },
    feed,
    topUsers,
  });

  return c.html(body, 200, { 'Cache-Control': 'no-store' });
});

/** Map an event type to a CSS class for the event pill.
 *  Used for color-coding. The colors are the brand palette
 *  (per UI-UX-ROADMAP §3.2 — event type categories). */
const EVENT_PILL_CLASS: Record<string, string> = {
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
};

/** Map an event type to a human-readable label. */
const EVENT_LABEL: Record<string, string> = {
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
};

function renderActivityPage(props: {
  user: { id: string; name: string };
  orgName: string;
  filters: ActivityFilters;
  feed: { rows: ActivityRow[]; nextCursor: string | null; total: number };
  topUsers: Array<{ userId: string; userName: string; eventCount: number }>;
}): string {
  const { filters, feed, topUsers, user, orgName } = props;
  const fromIso = new Date(filters.fromMs).toISOString();
  const toIso = new Date(filters.toMs).toISOString();

  // Build the "Showing 1-50 of 1,234" footer.
  const total = feed.total;
  const showCount = feed.rows.length;

  // Build the table rows.
  const tableRows = feed.rows
    .map((r) => {
      const ts = new Date(r.timestamp);
      const timeStr = ts.toLocaleString();
      const pillClass = EVENT_PILL_CLASS[r.type] ?? 'event-pill-default';
      const pillLabel = EVENT_LABEL[r.type] ?? r.type;
      const userCell = r.userId
        ? `<span class="user-name">${escape(r.userName ?? r.userId)}</span><span class="user-source user-source-${r.source}">${r.source === 'sp' ? 'SP' : r.source === 'system' ? 'System' : 'Member'}</span>`
        : `<span class="user-name user-name-system">System</span>`;
      const targetCell = r.targetLabel
        ? `<span class="target-label">${escape(r.targetLabel)}</span><span class="target-type">${escape(r.targetType ?? '')}</span>`
        : r.metadata
          ? `<span class="target-meta">${escape(JSON.stringify(r.metadata))}</span>`
          : '—';
      const metaJson = r.metadata ? JSON.stringify(r.metadata) : '';
      return `<tr>
        <td class="col-time">${escape(timeStr)}</td>
        <td class="col-user">${userCell}</td>
        <td class="col-type"><span class="event-pill ${pillClass}">${escape(pillLabel)}</span></td>
        <td class="col-target">${targetCell}</td>
        <td class="col-meta">${metaJson ? `<details><summary>show</summary><pre>${escape(metaJson)}</pre></details>` : '—'}</td>
      </tr>`;
    })
    .join('');

  // Build the top-users card. Each card is a clickable
  // link that sets the userId filter.
  const topUsersHtml = topUsers.length
    ? topUsers
        .map((u) => {
          const isActive = filters.userIds.length === 1 && filters.userIds[0] === u.userId;
          // Build a URL with this user pre-selected.
          const next = new URLSearchParams();
          if (!isActive) {
            next.set('userId', u.userId);
          } else {
            // Clear the user filter
            next.delete('userId');
          }
          if (filters.types.length) next.set('type', filters.types.join(','));
          if (filters.scope !== 'all') next.set('scope', filters.scope);
          next.set('from', fromIso);
          next.set('to', toIso);
          const href = `?${next.toString()}`;
          return `<a class="user-breakdown-card ${isActive ? 'is-active' : ''}" href="${escape(href)}">
            <div class="user-breakdown-avatar">${escape((u.userName[0] ?? '?').toUpperCase())}</div>
            <div class="user-breakdown-meta">
              <div class="user-breakdown-name">${escape(u.userName)}</div>
              <div class="user-breakdown-count">${u.eventCount} event${u.eventCount === 1 ? '' : 's'}</div>
            </div>
          </a>`;
        })
        .join('')
    : '<p class="auth-sub">No events in the last 7 days.</p>';

  // Scope options.
  const scopeOptions: Array<{ value: ActivityFilters['scope']; label: string }> = [
    { value: 'all', label: 'All events' },
    { value: 'user_actions', label: 'User actions' },
    { value: 'system_events', label: 'System events' },
    { value: 'sp_actions', label: 'Service provider actions' },
  ];
  const scopeHtml = scopeOptions
    .map(
      (o) =>
        `<option value="${o.value}" ${filters.scope === o.value ? 'selected' : ''}>${escape(o.label)}</option>`
    )
    .join('');

  // Build the page.
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Activity — Tidy</title>
  <style>
    .activity-page { max-width: 1200px; margin: 0 auto; padding: 24px; }
    .activity-page h1 { font-size: 28px; margin: 0 0 8px; }
    .activity-page .lede { color: var(--paper-3, #6b5b73); margin: 0 0 24px; }
    .filter-bar {
      display: flex; gap: 12px; flex-wrap: wrap;
      background: rgba(255,255,255,0.5); border: 1px solid var(--border);
      border-radius: 8px; padding: 12px 16px; margin-bottom: 16px;
    }
    .filter-bar label { font-size: 12px; color: rgba(36,21,56,0.6); display: block; margin-bottom: 4px; }
    .filter-bar input, .filter-bar select {
      padding: 6px 10px; border: 1px solid var(--border); border-radius: 4px;
      font-size: 14px; font-family: inherit; background: #fff;
    }
    .filter-bar button { padding: 8px 16px; background: var(--brand-2, #5a2ca0); color: #fff;
      border: 0; border-radius: 4px; font-size: 14px; cursor: pointer; align-self: end; }
    .user-breakdown-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
      gap: 12px; margin-bottom: 24px; }
    .user-breakdown-card { display: flex; gap: 10px; align-items: center;
      background: #fff; border: 1px solid var(--border); border-radius: 8px;
      padding: 12px; text-decoration: none; color: inherit; transition: transform 0.1s ease, box-shadow 0.1s ease; }
    .user-breakdown-card:hover { transform: translateY(-1px); box-shadow: 0 4px 12px rgba(36,21,56,0.08); }
    .user-breakdown-card.is-active { border-color: var(--brand-2, #5a2ca0); background: rgba(167,139,250,0.06); }
    .user-breakdown-avatar { width: 36px; height: 36px; border-radius: 50%;
      background: rgba(167,139,250,0.22); color: #5a2ca0; display: flex;
      align-items: center; justify-content: center; font-weight: 600; font-size: 14px; }
    .user-breakdown-meta { flex: 1; min-width: 0; }
    .user-breakdown-name { font-weight: 500; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .user-breakdown-count { font-size: 12px; color: rgba(36,21,56,0.6); }
    .activity-table { width: 100%; border-collapse: collapse; background: #fff;
      border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .activity-table th { text-align: left; font-size: 12px; font-weight: 600;
      color: rgba(36,21,56,0.6); text-transform: uppercase; letter-spacing: 0.5px;
      padding: 12px 16px; border-bottom: 1px solid var(--border); background: rgba(255,255,255,0.6); }
    .activity-table td { padding: 12px 16px; font-size: 14px; border-bottom: 1px solid rgba(36,21,56,0.04);
      vertical-align: top; }
    .activity-table tr:last-child td { border-bottom: 0; }
    .col-time { color: rgba(36,21,56,0.7); white-space: nowrap; }
    .col-user .user-name { font-weight: 500; }
    .col-user .user-source { display: inline-block; margin-left: 6px; padding: 2px 6px;
      font-size: 10px; border-radius: 999px; background: rgba(36,21,56,0.08);
      color: rgba(36,21,56,0.6); text-transform: uppercase; letter-spacing: 0.5px; }
    .col-user .user-source-sp { background: rgba(34,139,230,0.12); color: #0a6dc2; }
    .col-user .user-source-system { background: rgba(108,117,125,0.12); color: #6c757d; }
    .col-user .user-name-system { color: rgba(36,21,56,0.5); font-style: italic; }
    .event-pill { display: inline-block; padding: 4px 10px; font-size: 12px;
      border-radius: 999px; font-weight: 500; }
    .event-pill-signup, .event-pill-login { background: rgba(91,124,250,0.15); color: #2e5cd4; }
    .event-pill-profile, .event-pill-customer, .event-pill-building { background: rgba(40,167,69,0.12); color: #1a7c34; }
    .event-pill-bid { background: rgba(245,166,35,0.18); color: #a06a00; }
    .event-pill-ai { background: rgba(167,139,250,0.18); color: #5a2ca0; }
    .event-pill-crew { background: rgba(232,62,140,0.12); color: #b32a73; }
    .event-pill-clock { background: rgba(33,150,243,0.12); color: #0a6dc2; }
    .event-pill-job { background: rgba(76,175,80,0.15); color: #1a7c34; }
    .event-pill-note { background: rgba(255,193,7,0.18); color: #a06a00; }
    .event-pill-photo { background: rgba(156,39,176,0.12); color: #7b1fa2; }
    .event-pill-default { background: rgba(108,117,125,0.12); color: #6c757d; }
    .col-target .target-label { font-weight: 500; }
    .col-target .target-type { display: block; font-size: 11px; color: rgba(36,21,56,0.5);
      text-transform: uppercase; letter-spacing: 0.5px; margin-top: 2px; }
    .col-target .target-meta { font-family: var(--font-mono, monospace); font-size: 12px;
      color: rgba(36,21,56,0.6); }
    .col-meta details summary { cursor: pointer; font-size: 12px; color: var(--brand-2, #5a2ca0); }
    .col-meta pre { font-family: var(--font-mono, monospace); font-size: 11px;
      background: rgba(36,21,56,0.04); padding: 8px; border-radius: 4px;
      margin: 8px 0 0; max-width: 360px; overflow: auto; }
    .activity-footer { display: flex; justify-content: space-between; align-items: center;
      margin-top: 16px; font-size: 13px; color: rgba(36,21,56,0.6); }
    .activity-footer a { color: var(--brand-2, #5a2ca0); text-decoration: none; }
    .activity-footer a:hover { text-decoration: underline; }
    .empty-state { text-align: center; padding: 48px 16px; color: rgba(36,21,56,0.5); }
  </style>
</head>
<body>
  <div class="activity-page">
    <nav class="team-subnav" aria-label="Team sections">
      <a class="team-subnav-item" href="/app/team/roster">Members</a>
      <a class="team-subnav-item active" href="/app/team/activity">Activity</a>
      <a class="team-subnav-item" href="/app/team/crews">Crews</a>
      <a class="team-subnav-item" href="/app/team/service-providers">Service providers</a>
    </nav>
    <h1>Activity</h1>
    <p class="lede">${escape(props.filters.userIds.length === 1 ? `Showing activity for ${escape(topUsers.find((u) => u.userId === props.filters.userIds[0])?.userName ?? props.filters.userIds[0] ?? 'user')}` : 'Every event in your org, newest first.')}</p>

    <h2 style="font-size:16px;margin:24px 0 12px;">Top users this week</h2>
    <div class="user-breakdown-grid">${topUsersHtml}</div>

    <form method="get" class="filter-bar" action="/app/team/activity">
      <div>
        <label for="userId">User</label>
        <input type="text" name="userId" id="userId" placeholder="user id (comma-separated)" value="${escape(filters.userIds.join(','))}" />
      </div>
      <div>
        <label for="type">Type</label>
        <input type="text" name="type" id="type" placeholder="event type (comma-separated)" value="${escape(filters.types.join(','))}" />
      </div>
      <div>
        <label for="scope">Scope</label>
        <select name="scope" id="scope">${scopeHtml}</select>
      </div>
      <div>
        <label for="from">From</label>
        <input type="date" name="from" id="from" value="${escape(fromIso.slice(0, 10))}" />
      </div>
      <div>
        <label for="to">To</label>
        <input type="date" name="to" id="to" value="${escape(toIso.slice(0, 10))}" />
      </div>
      <button type="submit">Filter</button>
    </form>

    <table class="activity-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>User</th>
          <th>Event</th>
          <th>Target</th>
          <th>Metadata</th>
        </tr>
      </thead>
      <tbody>
        ${tableRows || '<tr><td colspan="5" class="empty-state">No events in this filter range.</td></tr>'}
      </tbody>
    </table>

    <div class="activity-footer">
      <span>Showing ${showCount} of ${total} event${total === 1 ? '' : 's'}</span>
      ${
        feed.nextCursor
          ? `<a class="btn btn-secondary" href="?${new URLSearchParams({
              ...Object.fromEntries(
                Object.entries({
                  userId: filters.userIds.join(','),
                  type: filters.types.join(','),
                  scope: filters.scope,
                  from: fromIso.slice(0, 10),
                  to: toIso.slice(0, 10),
                }).filter(([, v]) => v)
              ),
              cursor: feed.nextCursor,
            }).toString()}">Next page →</a>`
          : ''
      }
    </div>
  </div>
</body>
</html>`;
}

export default appTeamActivity;
