/**
 * IA-V3 PR-B (2026-08-14) + v2 M1 PR1c (2026-08-14) — Team
 * Overview at `/app/team`.
 *
 * Per archive/IA-V3.md §2 + V2-M1.md §1: the Team Overview is the
 * section home for the Team flow (people + timekeeping +
 * dispatch). It's a curated landing page (NOT user-customizable
 * — that's the Dashboard at `/app`). The page shows:
 *
 *   1. Team stats — active members, pending invites, role
 *      distribution (owners / admins / members). Real since v0.7.x.
 *   2. Clocked in now — top crew members currently on the clock
 *      (time_entries WHERE clockOutAt IS NULL), with the elapsed
 *      time. The count badge + the list update via 30s JS poll
 *      (Q1.1) — the IIFE lives in `app/src/lib/page.ts`
 *      `renderTopbarModalsScript` (topbar JS trap per §0.5.9).
 *      The widget is marked with `data-clock-poll-widget` so
 *      the IIFE finds it.
 *   3. This week — total hours tracked Mon–Sun (sum of
 *      closed time_entries) + pending timesheet approvals
 *      (count of time_entries WHERE approvedAt IS NULL AND
 *      clockOutAt IS NOT NULL). The `time_entries.approvedAt`
 *      column is added in migration 0036 (Q1.2).
 *   4. Roster snapshot — the 5 most-recently-added members.
 *      Real since v0.7.x.
 *   5. Quick action — "Invite teammate" CTA.
 *
 * v2 M1 PR1c applies the dashboard visual identity (per
 * V2-M1.md §0.5.11): 4 × 40×40 `.icon-circle` (one per
 * cream-card-sm child), page-head buttons swapped from
 * `.btn-primary`/`.btn` to `.dash-empty-cta`/`.dash-btn-ghost`.
 * The "Crew + dispatch" placeholder that shipped in v0.7.10
 * is REPLACED by widgets 2 + 3 (Clocked in now + This week).
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { requireAuth, loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';

// IA-V3 PR-B (2026-08-14): Variables.user is nullable
// (SessionUser | null) to match `loadUserOrgs`'s expected Context
// type. The requireAuth() middleware below guarantees user is
// non-null after it runs, but Hono's type system doesn't narrow
// the type across the middleware boundary. The route handler
// checks for null defensively (no-op in production).
const appTeamOverview = new Hono<{ Bindings: Env; Variables: { user: SessionUser | null } }>();

// IA-V3 PR-B (2026-08-14): middleware scoped to `/` (the sub-app
// root) NOT `*` (all sub-paths). Why: the V3 sub-paths under
// /app/team (e.g. /app/team/roster, /app/team/schedule,
// /app/team/timesheet) are registered as separate routes on the
// parent app (not in this sub-app). The Overview only handles
// `GET /`. If we used `*`, the auth middleware would run for
// every sub-path, including /app/team/roster (which has its own
// auth handling), and would 500 on the first auth check.
//
// Production behavior is unchanged: the Overview only has a `GET /`
// route, so `/` is the only path that ever reaches a route
// handler. /app/team/roster is mounted separately on the parent.
appTeamOverview.use('/', requireAuth);

appTeamOverview.get('/', async (c) => {
  const user = c.get('user');
  // requireAuth middleware guarantees user is non-null, but the
  // Hono Variables type is SessionUser | null (see Hono type
  // definition above). The null check is a no-op in production.
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const orgId = activeOrg.id;
  const trial = await getTrialState(c, orgId);

  const db = getDb(c.env.DB);

  // ----- 1. Team stats — count by role + pending invites -----
  // Single GROUP BY query for member counts by role.
  const memberRoleRows = await db
    .select({ role: schema.members.role, count: sql<number>`count(*)` })
    .from(schema.members)
    .where(eq(schema.members.orgId, orgId))
    .groupBy(schema.members.role);
  const roleCounts = { owner: 0, admin: 0, member: 0 };
  for (const r of memberRoleRows) {
    if (r.role === 'owner' || r.role === 'admin' || r.role === 'member') {
      roleCounts[r.role] = Number(r.count);
    }
  }
  const totalActive = roleCounts.owner + roleCounts.admin + roleCounts.member;

  // Pending invites (unaccepted, not expired). The expiry field
  // is on the invites table — we filter to "still valid".
  const now = Date.now();
  const pendingInvitesRows = await db
    .select({ id: schema.orgInvites.id, expiresAt: schema.orgInvites.expiresAt })
    .from(schema.orgInvites)
    .where(
      and(
        eq(schema.orgInvites.orgId, orgId),
        isNull(schema.orgInvites.acceptedAt),
      ),
    );
  // Filter to non-expired in JS (Drizzle's `>` against a date
  // works in the WHERE but we keep it simple here).
  const pendingInvites = pendingInvitesRows.filter((i) => {
    if (!i.expiresAt) return true;
    const exp = i.expiresAt instanceof Date ? i.expiresAt.getTime() : Number(i.expiresAt);
    return exp > now;
  }).length;

  // ----- 2. Roster snapshot — 5 most-recently-joined members -----
  const recentMembers = await db
    .select({
      m: schema.members,
      u: schema.user,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(eq(schema.members.orgId, orgId))
    .orderBy(desc(schema.members.createdAt))
    .limit(5);

  // ----- 2. Clocked in now — time_entries WHERE clockOutAt IS NULL -----
  // Joins to user for the name. The count badge + the list
  // update via 30s JS poll (Q1.1). The widget is marked
  // with data-clock-poll-widget so the IIFE in page.ts finds
  // it; the IIFE updates [data-clock-count] + [data-clock-list].
  const clockedInRows = await db
    .select({
      userId: schema.timeEntries.userId,
      clockInAt: schema.timeEntries.clockInAt,
      userName: schema.user.name,
    })
    .from(schema.timeEntries)
    .innerJoin(schema.user, eq(schema.timeEntries.userId, schema.user.id))
    .where(and(
      eq(schema.timeEntries.orgId, orgId),
      isNull(schema.timeEntries.clockOutAt),
    ))
    .orderBy(schema.timeEntries.clockInAt)
    .limit(5);
  const clockedInCount = clockedInRows.length;

  // ----- 3. This week — total hours + pending approvals -----
  // The week window is Mon 00:00 UTC → next Mon 00:00 UTC
  // (the same definition the Crews page uses — see
  // app-team-crews.ts startOfWeekUtc).
  const weekStart = startOfWeekUtc(now);
  const weekEnd = new Date(weekStart.getTime() + 7 * 24 * 60 * 60 * 1000);
  const weekStartMs = weekStart.getTime();
  const weekEndMs = weekEnd.getTime();
  const weekLabel = `${DAY_NAMES[weekStart.getUTCDay()]} · ${MONTH_NAMES[weekStart.getUTCMonth()]} ${weekStart.getUTCDate()}`;

  // Total hours this week (closed entries only). Sum the
  // (clockOutAt - clockInAt) diff in ms.
  const hoursRow = await db
    .select({
      totalMs: sql<number>`coalesce(sum(${schema.timeEntries.clockOutAt} - ${schema.timeEntries.clockInAt}), 0)`,
    })
    .from(schema.timeEntries)
    .where(and(
      eq(schema.timeEntries.orgId, orgId),
      gte(schema.timeEntries.clockInAt, new Date(weekStartMs)),
      lt(schema.timeEntries.clockInAt, new Date(weekEndMs)),
      sql`${schema.timeEntries.clockOutAt} IS NOT NULL`,
    ));
  const weekHoursMs = Number(hoursRow[0]?.totalMs ?? 0);

  // Pending timesheet approvals (closed but not yet approved).
  // time_entries.approvedAt is the new column from migration
  // 0036 (Q1.2). NULL + clockOutAt IS NOT NULL = needs review.
  const pendingRow = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.timeEntries)
    .where(and(
      eq(schema.timeEntries.orgId, orgId),
      isNull(schema.timeEntries.approvedAt),
      sql`${schema.timeEntries.clockOutAt} IS NOT NULL`,
    ));
  const pendingApprovals = Number(pendingRow[0]?.count ?? 0);

  // ----- Render the page -----
  const statsHtml = renderTeamStats(roleCounts, totalActive, pendingInvites);
  const clockedInHtml = renderClockedInNow(clockedInRows, now);
  const thisWeekHtml = renderThisWeek(weekHoursMs, pendingApprovals, weekLabel);
  const rosterHtml = renderRosterSnapshot(recentMembers);

  const body = `<div class="shell">
    <div class="page-head">
      <div>
        <div class="eyebrow">Team</div>
        <h1 style="margin-top:8px;">Team Overview</h1>
        <p class="page-sub">The section home for people + timekeeping + dispatch. ${escape(String(totalActive))} active member${totalActive === 1 ? '' : 's'}.</p>
      </div>
      <div class="action-bar">
        <a class="dash-empty-cta" href="/app/team/roster?invite=new">+ Invite teammate</a>
        <a class="dash-btn-ghost" href="/app/team/roster">View roster</a>
      </div>
    </div>

    <div class="cream-card overview-card">
      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title">Team</h2>
            <span class="muted" style="font-size:13px;">${escape(String(totalActive))} active · ${escape(String(pendingInvites))} pending</span>
          </div>
          ${statsHtml}
        </section>
      </div>

      <div class="cream-card-sm" data-clock-poll-widget>
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z M15.91 11.672a.375.375 0 0 1 0 .656l-5.603 3.113a.375.375 0 0 1-.557-.328V8.887c0-.286.307-.466.557-.327l5.603 3.112Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title">Clocked in now</h2>
            <span class="muted" style="font-size:13px;" data-clock-count>${escape(String(clockedInCount))}</span>
          </div>
          <div data-clock-list>
            ${clockedInHtml}
          </div>
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title">This week</h2>
            <a href="/app/team/timesheet" class="overview-section-link">Timesheet →</a>
          </div>
          ${thisWeekHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M10 18v-1.5a3 3 0 0 1 3-3h1.5a3 3 0 0 1 3 3V18M10 18h7.5M10 18H6.75A1.5 1.5 0 0 1 5.25 16.5v-1.875a3.375 3.375 0 0 1 3.375-3.375h1.5a3.375 3.375 0 0 1 3.375 3.375M15 7.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm6 3.75h.008v.008H21V11.25Zm-3 0h.008v.008H18V11.25Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Recent members</h2>
            <a href="/app/team/roster" class="overview-section-link">See all →</a>
          </div>
          ${rosterHtml}
        </section>
      </div>
    </div>
  </div>`;

  return c.html(renderShell({
    title: 'Team — Tidy',
    body,
    env: 'signed-in',
    user,
    orgs: orgs as OrgSummary[],
    trial,
    currentPath: c.req.path,
  }));
});

/** Render the team-stats widget: 3 metric cards (active / pending / roles). */
function renderTeamStats(
  roleCounts: { owner: number; admin: number; member: number },
  totalActive: number,
  pendingInvites: number,
): string {
  return `<div class="team-stats-grid">
    <div class="team-stat-cell">
      <div class="team-stat-label">Active members</div>
      <div class="team-stat-value">${escape(String(totalActive))}</div>
    </div>
    <div class="team-stat-cell">
      <div class="team-stat-label">Pending invites</div>
      <div class="team-stat-value" style="color:${pendingInvites > 0 ? 'var(--amber, #E8B847)' : 'inherit'};">${escape(String(pendingInvites))}</div>
    </div>
    <div class="team-stat-cell">
      <div class="team-stat-label">Roles</div>
      <div class="team-stat-value" style="font-size:18px;">${roleCounts.owner} owner · ${roleCounts.admin} admin · ${roleCounts.member} member</div>
    </div>
  </div>`;
}

/** Render the 5 most-recently-joined members. */
function renderRosterSnapshot(
  members: Array<{ m: typeof schema.members.$inferSelect; u: typeof schema.user.$inferSelect | null }>,
): string {
  if (members.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No teammates yet. Click <strong>+ Invite teammate</strong> to add your first one.</div>`;
  }
  const rows = members.map(({ m, u }) => {
    const name = u?.name ?? 'Unknown';
    const email = u?.email ?? '—';
    return `<a class="overview-row" href="/app/team/roster">
      <div class="overview-row-main">
        <div class="overview-row-title">${escape(name)}</div>
        <div class="overview-row-meta">${escape(email)}</div>
      </div>
      <span class="status-pill status-member">${escape(m.role)}</span>
    </a>`;
  }).join('');
  return `<div class="overview-list">${rows}</div>`;
}

/** v2 M1 PR1c — Render the clocked-in-now list. Top 5 crew
 *  members whose most recent time_entry is open
 *  (clockOutAt IS NULL). Each row: name + elapsed time. The
 *  parent cream-card-sm has `data-clock-poll-widget` so the
 *  IIFE in page.ts can re-render the list every 30s (Q1.1).
 *  The IIFE updates the count via [data-clock-count] and the
 *  list via [data-clock-list]. */
function renderClockedInNow(
  rows: Array<{ userId: string; clockInAt: Date | number; userName: string | null }>,
  now: number,
): string {
  if (rows.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No one on the clock yet. <a href="/app/team/timesheet" style="text-decoration:underline;">View timesheet →</a></div>`;
  }
  const list = rows.map((r) => {
    const name = r.userName ?? 'Crew member';
    const startedMs = r.clockInAt instanceof Date ? r.clockInAt.getTime() : Number(r.clockInAt);
    const elapsedMs = Math.max(0, now - startedMs);
    return `<a class="overview-row" href="/app/team/timesheet?member=${escape(r.userId)}">
      <div class="overview-row-main">
        <div class="overview-row-title">${escape(name)}</div>
        <div class="overview-row-meta">Started ${escape(formatHoursMs(elapsedMs))} ago</div>
      </div>
      <span class="overview-row-time">${escape(formatHoursMs(elapsedMs))}</span>
    </a>`;
  }).join('');
  return `<div class="overview-list">${list}</div>`;
}

/** v2 M1 PR1c — Render the this-week summary. 2 metric cells:
 *  total hours tracked Mon–Sun + pending timesheet approvals
 *  (Q1.2, requires the time_entries.approvedAt column from
 *  migration 0036). The "pending approvals" cell uses --amber
 *  for non-zero; the "total hours" cell is always neutral. */
function renderThisWeek(
  totalMs: number,
  pendingApprovals: number,
  weekLabel: string,
): string {
  return `<div class="this-week-grid">
    <div class="this-week-cell">
      <div class="this-week-label">Total hours <span class="muted" style="font-weight:400;">· ${escape(weekLabel)}</span></div>
      <div class="this-week-value">${escape(formatHoursMs(totalMs))}</div>
    </div>
    <div class="this-week-cell">
      <div class="this-week-label">Pending approvals</div>
      <div class="this-week-value" style="color:${pendingApprovals > 0 ? 'var(--amber, #E8B847)' : 'inherit'};">${escape(String(pendingApprovals))}</div>
    </div>
  </div>`;
}

// =============================================================================
// Time helpers (copied from app-team-crews.ts to keep this file
// self-contained; both files use the same Mon–Sun definition).
// =============================================================================

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** Start of the current ISO week (Mon) at 00:00:00.000 UTC. */
function startOfWeekUtc(ms: number): Date {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  const dow = d.getUTCDay(); // 0=Sun
  const daysSinceMon = (dow + 6) % 7; // 0 if Mon, 6 if Sun
  d.setUTCDate(d.getUTCDate() - daysSinceMon);
  return d;
}

/** Format a ms duration as "Xh Ym" (or "—" for 0). */
function formatHoursMs(ms: number): string {
  if (ms <= 0) return '—';
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export default appTeamOverview;
