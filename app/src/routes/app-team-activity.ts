/**
 * v2 M2+ H3a (2026-08-16) — Activity page.
 *
 * Per DB-HARDEN.md §3.5 (H3 plan, locked 2026-08-16):
 *   New page: /app/team/activity. A sortable, filterable,
 *   paginated table of every event in the org. Above the
 *   table: a "Top 5 most active users this week" card.
 *   Filter bar at the top: user (multi-select), event type
 *   (multi-select), date range, scope (all | user_actions |
 *   system_events | sp_actions).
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
 * Polish pass (2026-08-16): the page now uses renderShell
 * + the V3 topnav (was a hand-rolled HTML shell that broke
 * the brand consistency with the other 11 /app/* pages),
 * the filter UI uses proper multi-select dropdowns (the
 * 3.5 spec called for "multi-select, org's members" and
 * "multi-select, from a fixed enum"; the original text
 * inputs were a spec gap), the cursor is now
 * source-aware (the cross-table tiebreaker at the same
 * timestamp was broken), the page footer shows the
 * "Showing 1-50 of 1,234" range (was "Showing N of T"),
 * and the event-pill / event-label maps moved to
 * lib/activity.ts so the CSV export in H3b can reuse
 * them. See DB-HARDEN.md §3.1 polish notes.
 */
import { Hono } from 'hono';
import { eq, asc } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import {
  getActivityForOrg,
  getTopUsersForOrg,
  parseActivityParams,
  EVENT_PILL_CLASS,
  EVENT_LABEL,
  ALL_EVENT_TYPES,
  type ActivityFilters,
  type ActivityRow,
} from '../lib/activity';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { loadUserOrgs, type AppContext } from '../lib/auth-middleware';
import type { Env } from '../lib/env';

const appTeamActivity = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// Sub-app middleware: resolve the session and set c.user.
// Unauthenticated requests fall through to the 404 (the
// top-level index.ts mounts this under requireAuth at the
// /app/* boundary, so this is defense-in-depth).
appTeamActivity.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appTeamActivity.get('/', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.redirect('/app');
  }

  // Load the user's orgs (active + all) for the V3 topnav's
  // org-switcher. Also gives us the active org for the
  // activity feed query.
  const { org, orgs } = await loadUserOrgs(c, user);
  if (!org.id) {
    return c.redirect('/app');
  }
  const db = c.env.DB;

  // Parse the filter params from the URL. The page form
  // GET-submits the same URL params, so the back button
  // works (and a saved URL is shareable). On bad input
  // (stale bookmark, etc.), fall through to defaults — the
  // page should never 404 the operator on a typo.
  const parsed = parseActivityParams(c);
  const filters: ActivityFilters = parsed.ok
    ? parsed.filters
    : {
        userIds: [],
        types: [],
        fromMs: Date.now() - 7 * 24 * 60 * 60 * 1000,
        toMs: Date.now(),
        scope: 'all',
      };
  const cursor: string | null = parsed.ok ? parsed.cursor : null;
  const limit = parsed.ok ? parsed.limit : 50;
  const pageNum = parsePageNum(c.req.query('page'));

  // Fetch the page + the top-users breakdown + the user picker
  // data (org members + SPs) in parallel. 3 round-trips; the
  // user picker is small (~10s of rows for a busy org) so the
  // query is cheap.
  const drizzleDb = getDb(db);
  const [feed, topUsers, pickerUsers] = await Promise.all([
    getActivityForOrg(db, org.id, filters, { cursor, limit }),
    getTopUsersForOrg(db, org.id, 7, 5),
    getPickerUsers(drizzleDb, org.id),
  ]);

  const body = renderActivityPage({
    filters,
    feed,
    topUsers,
    pickerUsers,
    pageNum,
    limit,
    orgName: org.name,
  });

  return c.html(
    renderShell({
      title: 'Activity · Tidy',
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

/** Parse a `?page=N` URL param (1-indexed). Defaults to 1. */
function parsePageNum(raw: string | undefined): number {
  if (!raw) return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return 1;
  return n;
}

/**
 * The user picker data: org members + service providers.
 * Both are returned in 1 shape (`{ id, name, kind }`) so
 * the page can render a single multi-select. Members come
 * first (most common filter), then SPs (a separate "SP"
 * chip disambiguates them in the dropdown).
 */
async function getPickerUsers(
  db: ReturnType<typeof getDb>,
  orgId: string
): Promise<Array<{ id: string; name: string; kind: 'member' | 'sp' }>> {
  const memberRows = await db
    .select({ id: schema.user.id, name: schema.user.name })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, orgId))
    .orderBy(asc(schema.user.name));
  const spRows = await db
    .select({ id: schema.serviceProviders.id, name: schema.serviceProviders.name })
    .from(schema.serviceProviders)
    .where(eq(schema.serviceProviders.orgId, orgId))
    .orderBy(asc(schema.serviceProviders.name));
  const members = memberRows
    .filter((m) => !!m.id)
    .map((m) => ({ id: m.id as string, name: m.name ?? '(unknown)', kind: 'member' as const }));
  const sps = spRows
    .filter((s) => !!s.id)
    .map((s) => ({ id: s.id as string, name: s.name ?? '(unknown)', kind: 'sp' as const }));
  return [...members, ...sps];
}

function renderActivityPage(props: {
  filters: ActivityFilters;
  feed: { rows: ActivityRow[]; nextCursor: string | null; total: number };
  topUsers: Array<{ userId: string; userName: string; eventCount: number }>;
  pickerUsers: Array<{ id: string; name: string; kind: 'member' | 'sp' }>;
  pageNum: number;
  limit: number;
  orgName: string;
}): string {
  const { filters, feed, topUsers, pickerUsers, pageNum, limit, orgName } = props;
  const fromIso = new Date(filters.fromMs).toISOString();
  const toIso = new Date(filters.toMs).toISOString();

  // Build the "Showing 1-50 of 1,234" footer.
  const total = feed.total;
  const showCount = feed.rows.length;
  const rangeStart = total === 0 ? 0 : (pageNum - 1) * limit + 1;
  const rangeEnd = (pageNum - 1) * limit + showCount;

  // The current user picker selections (so the multi-select
  // shows the active filters when the page reloads).
  const selectedUserSet = new Set(filters.userIds);
  const selectedTypeSet = new Set(filters.types);

  // The "Showing activity for {name}" lede (when a single
  // user is filtered). Resolved from the picker list so we
  // show the name, not the raw id.
  const lede =
    filters.userIds.length === 1
      ? (() => {
          const uid = filters.userIds[0]!;
          const u = pickerUsers.find((p) => p.id === uid);
          const name = u?.name ?? topUsers.find((t) => t.userId === uid)?.userName ?? 'user';
          return `Showing activity for ${escape(name)}.`;
        })()
      : 'Every event in your org, newest first.';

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
        ? r.targetType === 'outbound' && r.targetId
          // v2 M2+ H8.5 (2026-08-18) — outbound target links
          // directly to the preview page. Same data as the
          // operator saw at send time. The link uses the
          // /preview URL because the preview page is the
          // canonical "view this email" surface; Free/Solo
          // orgs can deep-link to it (the read-only view
          // shows status + To + From + Subject).
          ? `<a class="target-label target-link" href="/app/outbound/preview/${escape(r.targetId)}">${escape(r.targetLabel)}</a><span class="target-type">${escape(r.targetType ?? '')}</span>`
          : `<span class="target-label">${escape(r.targetLabel)}</span><span class="target-type">${escape(r.targetType ?? '')}</span>`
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
  // link that toggles the userId filter.
  const topUsersHtml = topUsers.length
    ? topUsers
        .map((u) => {
          const isActive = filters.userIds.length === 1 && filters.userIds[0] === u.userId;
          const next = new URLSearchParams();
          if (!isActive) next.set('userId', u.userId);
          if (filters.types.length) next.set('type', filters.types.join(','));
          if (filters.scope !== 'all') next.set('scope', filters.scope);
          next.set('from', fromIso.slice(0, 10));
          next.set('to', toIso.slice(0, 10));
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
    : '<p class="muted">No events in the last 7 days.</p>';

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

  // User multi-select (members + SPs). The `name` attr uses
  // "userId" (the API param) so a form-submit GET builds
  // the same URL the API expects. Each user appears as
  // `<option value="id" [selected]>Name (SP?)</option>`.
  const userOptionsHtml = pickerUsers.length
    ? pickerUsers
        .map(
          (u) =>
            `<option value="${escape(u.id)}"${selectedUserSet.has(u.id) ? ' selected' : ''}>${escape(u.name)}${u.kind === 'sp' ? ' (SP)' : ''}</option>`
        )
        .join('')
    : '<option value="" disabled>(no members yet)</option>';

  // Event-type multi-select. Uses the EVENT_LABEL map from
  // lib/activity.ts (single source of truth for the type
  // list — the CSV export in H3b reuses the same map).
  const typeOptionsHtml = ALL_EVENT_TYPES.map(
    (t) =>
      `<option value="${escape(t)}"${selectedTypeSet.has(t) ? ' selected' : ''}>${escape(EVENT_LABEL[t] ?? t)}</option>`
  ).join('');

  // Pagination URLs.
  const buildPageHref = (n: number, cur: string | null): string => {
    const qs = new URLSearchParams();
    if (filters.userIds.length) qs.set('userId', filters.userIds.join(','));
    if (filters.types.length) qs.set('type', filters.types.join(','));
    if (filters.scope !== 'all') qs.set('scope', filters.scope);
    qs.set('from', fromIso.slice(0, 10));
    qs.set('to', toIso.slice(0, 10));
    if (n > 1) qs.set('page', String(n));
    if (cur) qs.set('cursor', cur);
    return `?${qs.toString()}`;
  };
  const prevHref = pageNum > 1 ? buildPageHref(pageNum - 1, null) : null;
  const nextHref = feed.nextCursor ? buildPageHref(pageNum + 1, feed.nextCursor) : null;

  return `<div class="shell team-shell">
      <div class="page-head" style="margin-bottom:8px;">
        <div>
          <span class="eyebrow">Workspace</span>
          <h1 style="margin-top:8px;">Activity</h1>
        </div>
      </div>

      <nav class="team-subnav" aria-label="Team sections">
        <a class="team-subnav-item" href="/app/team/roster">Members</a>
        <a class="team-subnav-item active" href="/app/team/activity">Activity</a>
        <a class="team-subnav-item" href="/app/team/crews">Crews</a>
        <a class="team-subnav-item" href="/app/team/service-providers">Service providers</a>
      </nav>

      <p class="muted" style="margin:16px 0 0;">${lede}</p>

      <h2 style="font-size:16px;margin:24px 0 12px;">Top users this week</h2>
      <div class="user-breakdown-grid">${topUsersHtml}</div>

      <form method="get" class="filter-bar" action="/app/team/activity" style="margin-top:8px;">
        <div>
          <label for="userId">User</label>
          <select name="userId" id="userId" multiple size="1" style="min-width:220px;">
            ${userOptionsHtml}
          </select>
        </div>
        <div>
          <label for="type">Event type</label>
          <select name="type" id="type" multiple size="1" style="min-width:220px;">
            ${typeOptionsHtml}
          </select>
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
        <button type="submit" class="btn btn-primary">Filter</button>
        ${filters.userIds.length || filters.types.length || filters.scope !== 'all'
          ? `<a class="btn btn-ghost" href="/app/team/activity?from=${fromIso.slice(0, 10)}&to=${toIso.slice(0, 10)}">Clear filters</a>`
          : ''}
        <button type="button" class="btn btn-ghost" id="activity-export-csv" data-org-name="${escape(orgName)}" data-from="${escape(fromIso.slice(0, 10))}" data-to="${escape(toIso.slice(0, 10))}">Export to CSV</button>
      </form>

      <div class="cream-section" style="margin-top:16px;">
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
          <span>${total === 0 ? 'No events' : `Showing ${rangeStart}–${rangeEnd} of ${total} event${total === 1 ? '' : 's'}`}</span>
          <span class="activity-pager">
            ${prevHref ? `<a class="btn btn-ghost" href="${escape(prevHref)}">← Prev</a>` : '<span class="muted">← Prev</span>'}
            <span class="muted" style="margin:0 8px;">Page ${pageNum}</span>
            ${nextHref ? `<a class="btn btn-ghost" href="${escape(nextHref)}">Next →</a>` : '<span class="muted">Next →</span>'}
          </span>
        </div>
      </div>
    </div>

    <style>
      .activity-table { width: 100%; border-collapse: collapse; background: #fff;
        border: 1px solid var(--rule); border-radius: 8px; overflow: hidden; }
      .activity-table th { text-align: left; font-size: 12px; font-weight: 600;
        color: rgba(36,21,56,0.6); text-transform: uppercase; letter-spacing: 0.5px;
        padding: 12px 16px; border-bottom: 1px solid var(--rule); background: rgba(255,255,255,0.6); }
      .activity-table td { padding: 12px 16px; font-size: 14px; border-bottom: 1px solid rgba(36,21,56,0.04);
        vertical-align: top; }
      .activity-table tr:last-child td { border-bottom: 0; }
      .activity-table tbody tr:hover { background: rgba(102,51,153,0.04); }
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
      .event-pill-email { background: rgba(20,184,166,0.15); color: #0f766e; }
      .event-pill-default { background: rgba(108,117,125,0.12); color: #6c757d; }
      .col-target .target-label { font-weight: 500; }
      .col-target .target-type { display: block; font-size: 11px; color: rgba(36,21,56,0.5);
        text-transform: uppercase; letter-spacing: 0.5px; margin-top: 2px; }
      .col-target .target-meta { font-family: var(--font-mono, monospace); font-size: 12px;
        color: rgba(36,21,56,0.6); }
      .col-target .target-link { color: var(--primary, #663399); text-decoration: none; }
      .col-target .target-link:hover { text-decoration: underline; }
      .col-meta details summary { cursor: pointer; font-size: 12px; color: var(--primary, #663399); }
      .col-meta pre { font-family: var(--font-mono, monospace); font-size: 11px;
        background: rgba(36,21,56,0.04); padding: 8px; border-radius: 4px;
        margin: 8px 0 0; max-width: 360px; overflow: auto; }
      .activity-footer { display: flex; justify-content: space-between; align-items: center;
        margin-top: 16px; font-size: 13px; color: rgba(36,21,56,0.6); }
      .activity-pager { display: flex; align-items: center; gap: 4px; }
      .empty-state { text-align: center; padding: 48px 16px; color: rgba(36,21,56,0.5); }
      .user-breakdown-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
        gap: 12px; margin-bottom: 8px; }
      .user-breakdown-card { display: flex; gap: 10px; align-items: center;
        background: #fff; border: 1px solid var(--rule); border-radius: 8px;
        padding: 12px; text-decoration: none; color: inherit; transition: transform 0.1s ease, box-shadow 0.1s ease; }
      .user-breakdown-card:hover { transform: translateY(-1px); box-shadow: 0 4px 12px rgba(36,21,56,0.08); }
      .user-breakdown-card.is-active { border-color: var(--primary, #663399); background: rgba(167,139,250,0.06); }
      .user-breakdown-avatar { width: 36px; height: 36px; border-radius: 50%;
        background: rgba(167,139,250,0.22); color: var(--primary-deep, #4F2670); display: flex;
        align-items: center; justify-content: center; font-weight: 600; font-size: 14px; }
      .user-breakdown-meta { flex: 1; min-width: 0; }
      .user-breakdown-name { font-weight: 500; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .user-breakdown-count { font-size: 12px; color: rgba(36,21,56,0.6); }
    </style>

    <script>
      // v2 M2+ H3b (2026-08-16) — activity export to CSV.
      //
      // The server-rendered page can't import modules (per
      // the topbar-JS-trap rule in app/AGENTS.md), so the
      // CSV builder + filename helper are embedded here.
      // The testable copy lives in src/lib/csv.ts; the H3b
      // page test asserts both the module AND the embed
      // are in sync.
      (function () {
        // CSV escape (RFC 4180) — mirrors csvEscape in src/lib/csv.ts.
        function csvEscape(v) {
          if (v === null || v === undefined) return '';
          var s = String(v);
          if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
          return s;
        }
        // Filename builder — mirrors buildExportFilename in src/lib/csv.ts.
        function buildExportFilename(orgName, fromDate, toDate) {
          var safeOrg = (orgName || 'org')
            .replace(/[^A-Za-z0-9._-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 60) || 'org';
          return 'tidy-activity-' + safeOrg + '-' + fromDate + '_to_' + toDate + '.csv';
        }
        // Fetch all events matching the current URL filter,
        // paginating via the API's cursor. Returns the
        // array of ActivityRow shapes.
        async function fetchAllEvents() {
          var params = new URLSearchParams(window.location.search);
          var out = [];
          var nextCursor = null;
          var iter = 0;
          do {
            var qs = new URLSearchParams();
            if (params.get('userId')) qs.set('userId', params.get('userId'));
            if (params.get('type')) qs.set('type', params.get('type'));
            if (params.get('scope')) qs.set('scope', params.get('scope'));
            if (params.get('from')) qs.set('from', params.get('from'));
            if (params.get('to')) qs.set('to', params.get('to'));
            qs.set('limit', '200');
            if (nextCursor) qs.set('cursor', nextCursor);
            var r = await fetch('/app/api/team/activity?' + qs.toString(), { credentials: 'include' });
            if (!r.ok) throw new Error('export fetch failed: ' + r.status);
            var j = await r.json();
            out.push.apply(out, j.events || []);
            nextCursor = j.nextCursor || null;
            iter += 1;
            if (iter > 500) throw new Error('export loop exceeded 500 iterations');
          } while (nextCursor);
          return out;
        }
        // Build a CSV string from the events. Mirrors
        // buildCsv + activityRowToCsvCells in src/lib/csv.ts.
        function buildCsv(events) {
          var header = ['Timestamp (UTC)', 'User', 'Source', 'Event', 'Target', 'Metadata'];
          var lines = [header.map(csvEscape).join(',')];
          for (var i = 0; i < events.length; i++) {
            var e = events[i];
            var cells = [
              new Date(e.timestamp).toISOString(),
              e.userName || e.userId || '',
              e.source || '',
              e.type || '',
              e.targetLabel || e.targetType || '',
              e.metadata ? JSON.stringify(e.metadata) : ''
            ];
            lines.push(cells.map(csvEscape).join(','));
          }
          return lines.join('\r\n') + '\r\n';
        }
        // Trigger a browser download for the given CSV string.
        function triggerDownload(csv, filename) {
          var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          // Defer revoke so the browser has time to start
          // the download (Chrome is finicky about immediate
          // revoke).
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        }
        // The click handler — delegated so the inline-script
        // parse order doesn't matter (the button might not
        // exist at script-eval time if the table is in a
        // different DOM order).
        document.addEventListener('click', function (ev) {
          var t = ev.target;
          if (!(t instanceof Element)) return;
          var btn = t.closest && t.closest('#activity-export-csv');
          if (!btn) return;
          ev.preventDefault();
          // Disable the button + show a "Exporting..." label
          // so the operator doesn't click 5 times.
          var orig = btn.textContent;
          btn.disabled = true;
          btn.textContent = 'Exporting…';
          var orgName = btn.getAttribute('data-org-name') || 'org';
          var fromDate = btn.getAttribute('data-from') || '';
          var toDate = btn.getAttribute('data-to') || '';
          var filename = buildExportFilename(orgName, fromDate, toDate);
          fetchAllEvents()
            .then(function (events) {
              var csv = buildCsv(events);
              triggerDownload(csv, filename);
              if (window.tidyToast) window.tidyToast('Exported ' + events.length + ' events');
            })
            .catch(function (err) {
              if (window.tidyToast) window.tidyToast('Export failed: ' + err.message, 'err');
            })
            .then(function () {
              btn.disabled = false;
              btn.textContent = orig;
            });
        });
      })();
    </script>`;
}

export default appTeamActivity;
