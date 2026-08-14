/**
 * /app/team/crews — Team > Crews (V3 IA).
 *
 * Per IA-V3.md §3.2 + §9.5 (PR-F, 2026-08-14): the V3 Team popup
 * has a `Crews` subtab. This is the **read-only crew directory** —
 * one card per crew member (a member with `members.type = 'crew'`,
 * per V2-M3-SCHEDULING-TIMEKEEPING.md Q2).
 *
 * Scope (locked in IA-V3 §14.7 — PR-F):
 *   - For solo service businesses, each crew member is effectively
 *     their own crew. The "group people into named crews (Crew A /
 *     Crew B)" UX requires a `crews` table that doesn't exist; that
 *     is a v2 M1 feature, not a v1 hack on a non-existent table.
 *   - This page ships the directory so the subtab can leave its
 *     `future: true` flag. The richer crew-building UI lands in
 *     v2 M1 alongside the data model.
 *
 * Per crew member, the card shows:
 *   - Name + email
 *   - Avatar initial (lavender, matches the roster's avatar)
 *   - "Jobs this week" (count from schedule_entries where
 *     crewUserId = this user AND startAt in current Mon–Sun)
 *   - "Hours this week" (sum of clockOutAt - clockInAt from
 *     time_entries in the same window)
 *   - "Last active" (most recent time_entry.clockOutAt, or "—")
 *
 * Tier-gated to Corporate (matches V2-M3 Q1 — same gate as
 * `/api/crew/invite` and `/app/team/dispatch`).
 *
 * Empty state (per IA-V3 §2.1): a single cream card with the
 * standard "no X yet" headline, one-sentence description, and a
 * primary CTA. The CTA opens the existing team-invite popup on
 * the roster page (the crew-invite path lives there as well).
 */
import { Hono } from 'hono';
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { renderUpgradeStub } from '../lib/upgrade-stub';

const appTeamCrews = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-F (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. Same pattern as app-team-dispatch.ts.
appTeamCrews.use('/', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

// =============================================================================
// Time helpers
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

/** Format a ms timestamp as "Mon · Aug 11" (the week-start label). */
function formatWeekStartLabel(d: Date): string {
  return `${DAY_NAMES[d.getUTCDay()]} · ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** Format a relative-time string ("2h ago", "3 days ago", "—"). */
function formatRelative(ms: number | null): string {
  if (!ms) return '—';
  const now = Date.now();
  const diffMs = now - ms;
  if (diffMs < 0) return 'just now';
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} day${day === 1 ? '' : 's'} ago`;
  if (day < 30) return `${Math.floor(day / 7)} week${Math.floor(day / 7) === 1 ? '' : 's'} ago`;
  // Older than a month — show the date.
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Format a ms duration as "Xh Ym" (or "—" for 0). */
function formatDuration(ms: number): string {
  if (ms <= 0) return '—';
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// =============================================================================
// Page renderer (pure — returns HTML string)
// =============================================================================

type CrewCardData = {
  userId: string;
  name: string;
  email: string;
  initials: string;
  jobsThisWeek: number;
  hoursThisWeekMs: number;
  lastActiveMs: number | null;
};

type RenderOpts = {
  user: SessionUser;
  org: { id: string; name: string; role: 'owner' | 'admin' | 'member' };
  orgs: OrgSummary[];
  currentPath: string;
  weekStartLabel: string;
  crews: CrewCardData[];
  trial?: import('../lib/page').TrialState;
};

function renderCrewsPage(opts: RenderOpts): string {
  const { user, org, orgs, currentPath, weekStartLabel, crews, trial } = opts;
  const isOwnerOrAdmin = org.role === 'owner' || org.role === 'admin';

  const statsHtml = renderCrewsStats(crews);
  const cardsHtml = crews.length === 0
    ? renderEmptyState({ isOwnerOrAdmin })
    : renderCrewCards(crews);

  const body = `<div class="shell">
    <div class="page-head">
      <div>
        <div class="eyebrow">Team</div>
        <h1 style="margin-top:8px;">Crew</h1>
        <p class="page-sub">Who's on your crew this week. Week of ${escape(weekStartLabel)}.</p>
      </div>
      <div class="action-bar">
        <a class="btn btn-primary" href="/app/team/roster?invite=1">+ Invite crew member</a>
        <a class="btn" href="/app/team/dispatch">Open dispatch</a>
      </div>
    </div>

    <div class="cream-section" style="margin-bottom:24px;">
      <h2 style="margin-top:0;">This week <span class="muted" style="font-weight:400;font-size:14px;">${escape(weekStartLabel)}</span></h2>
      ${statsHtml}
    </div>

    <div class="cream-section" style="margin-bottom:24px;">
      <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:16px;">
        <h2 style="margin:0;">Your crew <span class="muted" style="font-weight:400;font-size:14px;">(${escape(String(crews.length))})</span></h2>
        <a href="/app/team/roster" style="font-size:13px;">See roster →</a>
      </div>
      ${cardsHtml}
    </div>
  </div>

  <style>
    /* Crews page — reuses the cream-section + cream-card-sm
       primitives from page.ts. The crew card grid is the
       page-specific bit: lavender avatar bubble (matches the
       roster's avatar), monospace numbers for the per-week
       stats, soft purple wash on hover. */
    .crew-cards-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 14px;
    }
    .crew-card {
      position: relative;
      display: grid;
      grid-template-columns: 44px 1fr;
      gap: 14px;
      align-items: start;
      padding: 16px 18px;
      background: rgba(245, 239, 230, 0.4);
      border: 1px solid var(--rule);
      border-radius: 12px;
      text-decoration: none;
      color: inherit;
      transition: background 150ms ease, border-color 150ms ease;
    }
    .crew-card:hover {
      background: rgba(167, 139, 250, 0.10);
      border-color: rgba(102, 51, 153, 0.30);
    }
    .crew-card-avatar {
      width: 44px; height: 44px;
      background: rgba(167, 139, 250, 0.22);
      color: #5a2ca0;
      border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      font-weight: 600; font-size: 16px;
      box-shadow:
        inset 0 -2px 4px rgba(0, 0, 0, 0.08),
        inset 0 2px 3px rgba(255, 255, 255, 0.6);
      flex-shrink: 0;
    }
    .crew-card-body { min-width: 0; }
    .crew-card-name {
      font-size: 15px; font-weight: 500; color: var(--ink);
      font-family: 'Inter', system-ui, sans-serif;
      line-height: 1.3;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .crew-card-email {
      font-size: 12px; color: rgba(0, 0, 0, 0.6);
      margin-top: 2px;
      font-family: 'Inter', system-ui, sans-serif;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .crew-card-stats {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid rgba(0, 0, 0, 0.08);
    }
    .crew-card-stat { display: flex; flex-direction: column; gap: 2px; }
    .crew-card-stat-label {
      font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em;
      color: rgba(0, 0, 0, 0.5);
      font-weight: 500;
    }
    .crew-card-stat-value {
      font-size: 16px; font-weight: 600; color: var(--ink);
      font-family: 'JetBrains Mono', ui-monospace, monospace;
    }
    .crew-card-stat-value.muted { color: rgba(0, 0, 0, 0.4); font-weight: 400; }
    .crew-card-footer {
      grid-column: 1 / -1;
      margin-top: 10px;
      display: flex; align-items: center; justify-content: space-between;
      /* v0.7.6 a11y pass: solid color + bumped size. Previous
       * rgba(0,0,0,0.55) at 12px = 4.6:1 (fails AAA). Solid
       * #4a4458 at 13px = 8.13:1. */
      font-size: 13px; color: #4a4458;
      font-family: 'Inter', system-ui, sans-serif;
    }
    .crew-card-last-active {
      font-family: 'JetBrains Mono', ui-monospace, monospace;
    }
    .crew-card-empty {
      text-align: center;
      padding: 36px 24px;
      /* v0.7.6 a11y pass: solid color. */
      color: #4a4458;
    }
    .crew-card-empty-cta { margin-top: 20px; }
    /* v0.7.6 a11y pass: explicit keyboard focus state for
     * the crew card. The card is an <a>, so the browser's
     * default focus ring applies, but the hover bg (rgba
     * purple wash) can hide a thin focus ring. Use a 2px
     * solid outline that always shows. */
    .crew-card:focus-visible {
      outline: 2px solid var(--primary, #663399);
      outline-offset: 2px;
    }
  </style>`;

  return renderShell({
    title: 'Crew — Tidy',
    body,
    env: 'signed-in',
    user,
    orgs: orgs as OrgSummary[],
    trial,
    currentPath,
  });
}

/** Stats banner: active crew count + jobs this week + hours this week. */
function renderCrewsStats(crews: CrewCardData[]): string {
  const totalCrew = crews.length;
  const totalJobs = crews.reduce((s, c) => s + c.jobsThisWeek, 0);
  const totalMs = crews.reduce((s, c) => s + c.hoursThisWeekMs, 0);
  return `<div class="team-stats-grid">
    <div class="team-stat-cell">
      <div class="team-stat-label">Crew members</div>
      <div class="team-stat-value">${escape(String(totalCrew))}</div>
    </div>
    <div class="team-stat-cell">
      <div class="team-stat-label">Jobs this week</div>
      <div class="team-stat-value">${escape(String(totalJobs))}</div>
    </div>
    <div class="team-stat-cell">
      <div class="team-stat-label">Hours this week</div>
      <div class="team-stat-value">${escape(formatDuration(totalMs))}</div>
    </div>
  </div>`;
}

/** Render the crew cards grid. */
function renderCrewCards(crews: CrewCardData[]): string {
  return `<div class="crew-cards-grid">${crews.map((c) => renderCrewCard(c)).join('')}</div>`;
}

function renderCrewCard(c: CrewCardData): string {
  const hours = formatDuration(c.hoursThisWeekMs);
  return `<a class="crew-card" href="/app/team/roster?member=${escapeAttr(c.userId)}" aria-label="View ${escapeAttr(c.name)}'s details">
    <span class="crew-card-avatar" aria-hidden="true">${escape(c.initials)}</span>
    <div class="crew-card-body">
      <div class="crew-card-name">${escape(c.name)}</div>
      <div class="crew-card-email">${escape(c.email)}</div>
      <div class="crew-card-stats">
        <div class="crew-card-stat">
          <span class="crew-card-stat-label">Jobs this wk</span>
          <span class="crew-card-stat-value">${escape(String(c.jobsThisWeek))}</span>
        </div>
        <div class="crew-card-stat">
          <span class="crew-card-stat-label">Hours this wk</span>
          <span class="crew-card-stat-value${c.hoursThisWeekMs === 0 ? ' muted' : ''}">${escape(hours)}</span>
        </div>
      </div>
      <div class="crew-card-footer">
        <span>Last active</span>
        <span class="crew-card-last-active">${escape(formatRelative(c.lastActiveMs))}</span>
      </div>
    </div>
  </a>`;
}

/** Empty state — per IA-V3 §2.1 (single cream card, headline + description + CTA). */
function renderEmptyState(opts: { isOwnerOrAdmin: boolean }): string {
  const cta = opts.isOwnerOrAdmin
    ? `<a class="btn btn-primary crew-card-empty-cta" href="/app/team/roster?invite=1">+ Invite your first crew member</a>`
    : `<p class="muted" style="margin-top:12px;font-size:13px;">Ask your org owner to invite a crew member.</p>`;
  return `<div class="cream-card-sm crew-card-empty">
    <h3 style="margin:0 0 8px;font-size:20px;">No crew members yet</h3>
    <p style="margin:0 0 4px;font-size:15px;">Crew members get a magic-link sign-in to Tidy Crew — no password needed.</p>
    <p class="muted" style="margin:0;font-size:13px;">They clock in from their phone, you see hours and jobs here.</p>
    ${cta}
  </div>`;
}

// =============================================================================
// Route handler
// =============================================================================

appTeamCrews.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const orgId = activeOrg.id;
  const trial = await getTrialState(c, orgId);

  const db = getDb(c.env.DB);

  // ----- Tier gate (Corporate-only per V2-M3 Q1) -----
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, orgId))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'corporate')) {
    return c.html(
      renderShell({
        title: `Crew · ${activeOrg.name}`,
        body: `
          <div class="shell" style="max-width:720px;margin:0 auto;">
            <div class="page-head" style="margin-bottom:16px;">
              <div>
                <span class="eyebrow">Team</span>
                <h1 style="margin-top:8px;">Crew</h1>
              </div>
            </div>
            ${renderUpgradeStub({
              featureName: 'Crew',
              requiredTier: 'corporate',
              pitch: 'Upgrade to Corporate to add crew members and see who is working what this week.',
            })}
          </div>
        `,
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs: orgs as OrgSummary[],
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' },
    );
  }

  // ----- Week window (Mon 00:00 UTC → next Mon 00:00 UTC) -----
  const anchor = Date.now();
  const weekStart = startOfWeekUtc(anchor);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const weekStartMs = weekStart.getTime();
  const weekEndMs = weekEnd.getTime();
  const weekStartLabel = formatWeekStartLabel(weekStart);

  // ----- 1. List crew members -----
  // members with type='crew' (per V2-M3 Q2) joined to user. Sorted
  // by name so the order is stable across page loads.
  const memberRows = await db
    .select({
      m: schema.members,
      u: schema.user,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(
      and(
        eq(schema.members.orgId, orgId),
        eq(schema.members.type, 'crew'),
      ),
    )
    .orderBy(schema.user.name);

  if (memberRows.length === 0) {
    return c.html(
      renderCrewsPage({
        user,
        org: activeOrg,
        orgs: orgs as OrgSummary[],
        currentPath: c.req.path,
        weekStartLabel,
        crews: [],
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' },
    );
  }

  // ----- 2. Per-crew jobs-this-week + hours-this-week + last-active -----
  // Three indexed queries, all scoped to the org + this week +
  // the crew-type user set we just resolved. Each returns a row
  // per user; we zip in JS. Indexes used:
  //   - schedule_entries: idx_schedule_entries_crew (crewUserId, startAt)
  //   - time_entries:     idx_time_entries_org_user (orgId, userId, clockInAt)
  const userIds = memberRows.map((r) => r.u!.id);
  const userIdSet = new Set(userIds);

  // Jobs this week per crew member. `status` filter excludes
  // `cancelled` and `skipped` — those don't count as real work.
  const jobRows = await db
    .select({
      crewUserId: schema.scheduleEntries.crewUserId,
      count: sql<number>`count(*)`,
    })
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, orgId),
        gte(schema.scheduleEntries.startAt, new Date(weekStartMs)),
        lt(schema.scheduleEntries.startAt, new Date(weekEndMs)),
        sql`${schema.scheduleEntries.status} NOT IN ('cancelled', 'skipped')`,
      ),
    )
    .groupBy(schema.scheduleEntries.crewUserId);
  const jobsByUser = new Map<string, number>();
  for (const r of jobRows) {
    if (userIdSet.has(r.crewUserId)) {
      jobsByUser.set(r.crewUserId, Number(r.count));
    }
  }

  // Hours this week per crew member. Sum the (clockOutAt - clockInAt)
  // for closed entries in the window. Open entries (clockOutAt IS
  // NULL) are NOT counted — we don't know their duration yet. The
  // time_entries schema stores both timestamps as ms, so the diff
  // is in ms.
  const hourRows = await db
    .select({
      userId: schema.timeEntries.userId,
      totalMs: sql<number>`coalesce(sum(${schema.timeEntries.clockOutAt} - ${schema.timeEntries.clockInAt}), 0)`,
    })
    .from(schema.timeEntries)
    .where(
      and(
        eq(schema.timeEntries.orgId, orgId),
        gte(schema.timeEntries.clockInAt, new Date(weekStartMs)),
        lt(schema.timeEntries.clockInAt, new Date(weekEndMs)),
        sql`${schema.timeEntries.clockOutAt} IS NOT NULL`,
      ),
    )
    .groupBy(schema.timeEntries.userId);
  const hoursByUser = new Map<string, number>();
  for (const r of hourRows) {
    if (userIdSet.has(r.userId)) {
      hoursByUser.set(r.userId, Number(r.totalMs));
    }
  }

  // Last active per crew member — most recent clockOutAt (or
  // clockInAt for still-open entries). We use MAX in SQL so we
  // don't have to fetch every row.
  const lastActiveRows = await db
    .select({
      userId: schema.timeEntries.userId,
      lastMs: sql<number>`max(coalesce(${schema.timeEntries.clockOutAt}, ${schema.timeEntries.clockInAt}))`,
    })
    .from(schema.timeEntries)
    .where(
      and(
        eq(schema.timeEntries.orgId, orgId),
        sql`${schema.timeEntries.userId} IN (${sql.join(userIds.map((u) => sql`${u}`), sql`, `)})`,
      ),
    )
    .groupBy(schema.timeEntries.userId);
  const lastActiveByUser = new Map<string, number>();
  for (const r of lastActiveRows) {
    lastActiveByUser.set(r.userId, Number(r.lastMs));
  }

  // ----- 3. Build the per-crew card data -----
  const crews: CrewCardData[] = memberRows.map(({ u }) => {
    const name = u!.name || u!.email || 'Crew member';
    const initials = (name.trim().charAt(0) || '?').toUpperCase();
    return {
      userId: u!.id,
      name,
      email: u!.email,
      initials,
      jobsThisWeek: jobsByUser.get(u!.id) ?? 0,
      hoursThisWeekMs: hoursByUser.get(u!.id) ?? 0,
      lastActiveMs: lastActiveByUser.get(u!.id) ?? null,
    };
  });

  return c.html(
    renderCrewsPage({
      user,
      org: activeOrg,
      orgs: orgs as OrgSummary[],
      currentPath: c.req.path,
      weekStartLabel,
      crews,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
});

export default appTeamCrews;
