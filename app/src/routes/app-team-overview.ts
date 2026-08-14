/**
 * IA-V3 PR-B (2026-08-14) — Team Overview at `/app/team`.
 *
 * Per IA-V3.md §2 + §9.8: the Team Overview is the section home
 * for the Team flow (people + timekeeping + dispatch). It's a
 * curated landing page (NOT user-customizable — that's the
 * Dashboard at `/app`). The page shows:
 *
 *   1. Team stats — active members, pending invites, role
 *      distribution (owners / admins / members).
 *   2. Roster snapshot — the 5 most-recently-added members with
 *      their role.
 *   3. (Future) Clocked-in crews + pending timesheets — land in
 *      a follow-up PR when the timekeeping UI is more mature.
 *   4. Quick action — "Invite teammate" CTA.
 *
 * Per IA-V3.md §9.5.1: the V2 /app/team page (members + invites)
 * moves to /app/team/roster. The V2→V3 redirect for /app/team
 * → /app/team/roster ships in this PR.
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { requireAuth, loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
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

  // ----- Render the page -----
  const statsHtml = renderTeamStats(roleCounts, totalActive, pendingInvites);
  const rosterHtml = renderRosterSnapshot(recentMembers);

  const body = `<div class="shell">
    <div class="page-head">
      <div>
        <div class="eyebrow">Team</div>
        <h1 style="margin-top:8px;">Team Overview</h1>
        <p class="page-sub">The section home for people + timekeeping + dispatch. ${escape(String(totalActive))} active member${totalActive === 1 ? '' : 's'}.</p>
      </div>
      <div class="action-bar">
        <a class="btn btn-primary" href="/app/team/roster?invite=1">+ Invite teammate</a>
        <a class="btn" href="/app/team/roster">View roster</a>
      </div>
    </div>

    <div class="cream-card overview-card">
      <div class="cream-card-sm">
        <section class="overview-section">
          <h2 class="overview-section-title">Team</h2>
          ${statsHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <h2 class="overview-section-title" style="margin:0;">Recent members</h2>
            <a href="/app/team/roster" class="overview-section-link">See all →</a>
          </div>
          ${rosterHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <h2 class="overview-section-title">Crew + dispatch</h2>
          <div class="overview-section-placeholder">Crew building + dispatch + timesheets ship with the V3 M3 follow-ups. For now, the V2 <a href="/app/team/timesheet">timesheet</a> + <a href="/app/team/schedule">schedule</a> still work.</div>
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

export default appTeamOverview;
