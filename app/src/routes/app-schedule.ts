/**
 * /app/team/schedule — Office schedule week view (M3).
 *
 * Server-rendered HTML. Mounted at /app/team/schedule (the people
 * surface) since NAV-RESTRUCTURE PR 4 (2026-08-11). Legacy
 * /app/schedule and /app/schedule/* requests 301 to the new path
 * (see src/index.ts:332-334).
 *
 * Shows the schedule for a 7-day window (default: this week,
 * Mon–Sun) as a 7-column grid. Each column is a day; entries are
 * cards within the column.
 *
 * URL shape:
 *   /app/team/schedule                       — this week
 *   /app/team/schedule?from=<epoch_ms>       — week containing that date
 *   /app/team/schedule?crew=<user_id>        — filter by crew member
 *
 * Interactions (server-rendered, no JS framework):
 *   - Click an entry card → /app/team/schedule/:id (edit)
 *   - Click "+ New" → /app/team/schedule/new
 *   - Click "‹ Prev" / "Next ›" → shifts the week by 7 days
 *   - Filter dropdown submits via GET to re-render
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appSchedule = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appSchedule.use('*', async (c, next) => {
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
// Helpers
// =============================================================================

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const DAY_NAMES_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function startOfWeekUtc(ms: number): Date {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  const dow = d.getUTCDay(); // 0=Sun
  const daysSinceMon = (dow + 6) % 7; // 0 if Mon, 6 if Sun
  d.setUTCDate(d.getUTCDate() - daysSinceMon);
  return d;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}

function formatDayHeader(d: Date): string {
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()}`;
}

function formatWeekRange(start: Date, end: Date): string {
  const startStr = `${MONTH_NAMES[start.getUTCMonth()]} ${start.getUTCDate()}`;
  const endStr = `${MONTH_NAMES[end.getUTCMonth()]} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  return `${startStr} – ${endStr}`;
}

const STATUS_PILL: Record<string, { label: string; bg: string; fg: string }> = {
  scheduled: { label: 'Scheduled', bg: 'rgba(102, 51, 153, 0.18)', fg: '#a78bfa' },
  in_progress: { label: 'In progress', bg: 'rgba(232, 184, 71, 0.22)', fg: '#E8B847' },
  completed: { label: 'Completed', bg: 'rgba(107, 158, 110, 0.22)', fg: '#6B9E6E' },
  skipped: { label: 'Skipped', bg: 'rgba(139, 126, 112, 0.22)', fg: '#8B7E70' },
  cancelled: { label: 'Cancelled', bg: 'rgba(199, 90, 60, 0.18)', fg: '#C75A3C' },
};

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// =============================================================================
// Page renderer
// =============================================================================

function renderSchedulePage(opts: {
  user: SessionUser;
  org: { id: string; name: string; role: 'owner' | 'admin' | 'member' };
  orgs: OrgSummary[];
  currentPath: string;
  weekStart: Date;
  weekEnd: Date;
  prevWeekStart: number;
  nextWeekStart: number;
  todayMs: number;
  entries: Array<{
    id: string;
    buildingId: string;
    crewUserId: string;
    startAt: number;
    endAt: number;
    status: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
    notes: string | null;
    buildingName: string;
    crewName: string;
  }>;
  buildings: Array<{ id: string; name: string }>;
  crewMembers: Array<{ id: string; name: string }>;
  crewFilter: string;
  trial?: import('../lib/page').TrialState;
}): string {
  const { user, org, orgs, currentPath, weekStart, weekEnd, prevWeekStart, nextWeekStart, todayMs, entries, buildings, crewMembers, crewFilter, trial } = opts;

  // Group entries by day (UTC).
  const days: Array<{ date: Date; entries: typeof entries }> = [];
  for (let i = 0; i < 7; i++) {
    const dayDate = new Date(weekStart);
    dayDate.setUTCDate(weekStart.getUTCDate() + i);
    const dayStart = dayDate.getTime();
    const dayEnd = dayStart + 24 * 60 * 60 * 1000;
    const dayEntries = entries
      .filter((e) => e.startAt >= dayStart && e.startAt < dayEnd)
      .sort((a, b) => a.startAt - b.startAt);
    days.push({ date: dayDate, entries: dayEntries });
  }

  // Build the 7-column grid.
  const todayStart = new Date(todayMs);
  todayStart.setUTCHours(0, 0, 0, 0);

  const dayColumns = days.map(({ date, entries: dayEntries }) => {
    const isToday = date.getTime() === todayStart.getTime();
    const dayLabel = formatDayHeader(date);
    const cards = dayEntries.length === 0
      ? `<div class="day-empty">No jobs</div>`
      : dayEntries.map((e) => {
          const pill = STATUS_PILL[e.status] ?? STATUS_PILL.scheduled!;
          return `
            <a class="entry-card status-${e.status}" href="/app/team/schedule/${escapeAttr(e.id)}" data-entry-id="${escapeAttr(e.id)}">
              <div class="entry-time">${escape(formatTime(e.startAt))}–${escape(formatTime(e.endAt))}</div>
              <div class="entry-building">${escape(e.buildingName)}</div>
              <div class="entry-crew">${escape(e.crewName)}</div>
              <div class="entry-pill" style="background:${pill.bg};color:${pill.fg};">${escape(pill.label)}</div>
            </a>`;
        }).join('');
    return `
      <div class="day-column ${isToday ? 'day-today' : ''}">
        <div class="day-header">
          <div class="day-name">${escape(DAY_NAMES[date.getUTCDay()]!)}</div>
          <div class="day-date">${date.getUTCDate()}</div>
          ${isToday ? '<div class="day-today-badge">Today</div>' : ''}
        </div>
        <div class="day-entries">
          ${cards}
        </div>
      </div>`;
  }).join('');

  // Crew filter dropdown.
  const crewOptions = [
    `<option value="">All crew</option>`,
    ...crewMembers.map(
      (c) => `<option value="${escapeAttr(c.id)}" ${c.id === crewFilter ? 'selected' : ''}>${escape(c.name)}</option>`
    ),
  ].join('');

  const body = `
    <div class="shell schedule-shell">
      <div class="page-head" style="margin-bottom:24px;">
        <div>
          <span class="eyebrow">Crew</span>
          <h1 style="margin-top:8px;">Schedule</h1>
        </div>
        <div class="action-bar">
          <a class="btn btn-amber" href="/app/team/schedule/new">+ New entry</a>
        </div>
      </div>

      <div class="schedule-toolbar">
        <div class="week-nav">
          <a class="btn btn-ghost btn-icon" href="/app/team/schedule?from=${prevWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Previous week">‹</a>
          <div class="week-range">${escape(formatWeekRange(weekStart, weekEnd))}</div>
          <a class="btn btn-ghost btn-icon" href="/app/team/schedule?from=${nextWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Next week">›</a>
          <a class="btn btn-ghost btn-today" href="/app/team/schedule${crewFilter ? `?crew=${escapeAttr(crewFilter)}` : ''}">Today</a>
        </div>
        <form class="crew-filter" method="get" action="/app/team/schedule">
          <label class="muted" for="crew-filter">Crew:</label>
          <select id="crew-filter" name="crew" onchange="this.form.submit()">${crewOptions}</select>
        </form>
      </div>

      <div class="week-grid">
        ${dayColumns}
      </div>

      ${buildings.length === 0 ? `
        <div class="cream-card-sm" style="margin-top:24px;text-align:center;">
          <p class="muted" style="margin:0;">You need at least one building before you can schedule a job. <a href="/app/buildings" style="color:var(--primary);">Add a building →</a></p>
        </div>
      ` : crewMembers.length === 0 ? `
        <div class="cream-card-sm" style="margin-top:24px;text-align:center;">
          <p class="muted" style="margin:0;">You need at least one crew member before you can schedule. <a href="/app/team" style="color:var(--primary);">Invite crew →</a></p>
        </div>
      ` : ''}
    </div>

    <style>
      .schedule-shell { max-width: 1400px; margin: 0 auto; }
      .schedule-toolbar {
        display: flex; align-items: center; justify-content: space-between;
        gap: 16px; margin-bottom: 16px; flex-wrap: wrap;
      }
      .week-nav { display: flex; align-items: center; gap: 8px; }
      .week-range { font-size: 16px; font-weight: 500; min-width: 180px; text-align: center; }
      .btn-icon {
        width: 36px; height: 36px; padding: 0; display: inline-flex; align-items: center; justify-content: center;
        font-size: 18px; line-height: 1; border-radius: 8px;
      }
      .btn-today { font-size: 13px; }
      .crew-filter { display: flex; align-items: center; gap: 8px; }
      .crew-filter label { font-size: 14px; }
      .crew-filter select {
        background: rgba(255, 255, 255, 0.06); color: var(--paper);
        border: 1px solid var(--rule); border-radius: 8px; padding: 8px 12px;
        font-family: inherit; font-size: 14px;
      }
      .week-grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 8px;
      }
      .day-column {
        background: var(--ink-2);
        border: 1px solid var(--rule);
        border-radius: 12px;
        overflow: hidden;
        min-height: 400px;
        display: flex; flex-direction: column;
      }
      .day-column.day-today {
        border-color: var(--primary);
        box-shadow: 0 0 0 1px var(--primary), 0 0 24px rgba(102, 51, 153, 0.25);
      }
      .day-header {
        padding: 12px 12px 10px;
        border-bottom: 1px solid var(--rule);
        background: rgba(102, 51, 153, 0.08);
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      .day-name { font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--paper-3); font-family: 'JetBrains Mono', ui-monospace, monospace; }
      .day-date { font-size: 22px; font-weight: 600; color: var(--paper); font-family: 'Fraunces', Georgia, serif; line-height: 1; }
      .day-today-badge {
        font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase;
        background: var(--primary); color: var(--paper);
        padding: 3px 8px; border-radius: 999px; font-weight: 600;
        margin-left: auto;
      }
      .day-entries {
        display: flex; flex-direction: column; gap: 6px;
        padding: 8px;
        flex: 1;
      }
      .day-empty {
        font-size: 12px; color: var(--paper-3);
        text-align: center; padding: 16px 8px;
        font-style: italic;
      }
      .entry-card {
        display: block;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid var(--rule);
        border-radius: 8px;
        padding: 8px 10px;
        text-decoration: none;
        color: var(--paper);
        transition: background 150ms ease, border-color 150ms ease, transform 150ms ease;
      }
      .entry-card:hover {
        background: rgba(102, 51, 153, 0.18);
        border-color: var(--primary);
        transform: translateY(-1px);
      }
      .entry-card.status-cancelled { opacity: 0.5; }
      .entry-card.status-completed { background: rgba(107, 158, 110, 0.08); }
      .entry-time { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; color: var(--paper-2); margin-bottom: 4px; }
      .entry-building { font-size: 14px; font-weight: 500; margin-bottom: 2px; line-height: 1.2; }
      .entry-crew { font-size: 12px; color: var(--paper-2); margin-bottom: 6px; }
      .entry-pill {
        display: inline-block;
        font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase;
        padding: 2px 6px; border-radius: 999px;
        font-weight: 500;
      }
    </style>
  `;

  return renderShell({
    title: `Schedule · ${org.name}`,
    body,
    env: 'signed-in',
    user,
    topnav: APP_TOPNAV,
    currentPath,
    orgs,
    trial,
  });
}

// =============================================================================
// GET /app/team/schedule  (mounted at /app/team/schedule, see src/index.ts:179)
// =============================================================================

appSchedule.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);

  const db = getDb(c.env.DB);

  // Corporate-only gate. Below corporate: show the upsell card.
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'corporate')) {
    return c.html(
      renderShell({
        title: `Schedule · ${org.name}`,
        body: `
          <div class="shell" style="max-width:720px;margin:0 auto;">
            <div class="page-head" style="margin-bottom:16px;">
              <div>
                <span class="eyebrow">Crew</span>
                <h1 style="margin-top:8px;">Schedule</h1>
              </div>
            </div>
            <div class="cream-card" style="padding:32px;text-align:center;">
              <h2 style="margin:0 0 8px;font-size:22px;">Schedule is a Corporate feature</h2>
              <p style="margin:0 0 20px;color:rgba(0,0,0,0.65);">Upgrade to Corporate to schedule jobs for your crew, see who's working where, and run timesheets.</p>
              <a class="btn-amber" href="/app/billing" style="display:inline-block;text-decoration:none;">View plans</a>
            </div>
          </div>
        `,
        env: 'signed-in',
        user,
        topnav: APP_TOPNAV,
        currentPath: c.req.path,
        orgs,
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  // Compute the week window. `from` is the anchor (any date in the
  // desired week). Default: today.
  const fromQuery = Number(c.req.query('from'));
  const anchor = Number.isFinite(fromQuery) ? fromQuery : Date.now();
  const weekStart = startOfWeekUtc(anchor);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  const crewFilter = c.req.query('crew') ?? '';

  // Fetch schedule entries for the week.
  const entryRows = await db
    .select({
      e: schema.scheduleEntries,
      b: schema.buildings,
      u: schema.user,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.scheduleEntries.buildingId, schema.buildings.id))
    .innerJoin(schema.user, eq(schema.scheduleEntries.crewUserId, schema.user.id))
    .where(
      and(
        eq(schema.scheduleEntries.orgId, org.id),
        crewFilter ? eq(schema.scheduleEntries.crewUserId, crewFilter) : undefined
      )
    );

  const entries = entryRows
    .filter((r) => {
      const startMs = r.e.startAt instanceof Date ? r.e.startAt.getTime() : Number(r.e.startAt);
      return startMs >= weekStart.getTime() && startMs < weekEnd.getTime();
    })
    .map((r) => ({
      id: r.e.id,
      buildingId: r.e.buildingId,
      crewUserId: r.e.crewUserId,
      startAt: r.e.startAt instanceof Date ? r.e.startAt.getTime() : Number(r.e.startAt),
      endAt: r.e.endAt instanceof Date ? r.e.endAt.getTime() : Number(r.e.endAt),
      status: r.e.status,
      notes: r.e.notes,
      buildingName: r.b.name,
      crewName: r.u.name,
    }))
    .sort((a, b) => a.startAt - b.startAt);

  // Fetch buildings + crew members for the filter dropdown (only
  // if the user has buildings/crew — otherwise the empty state
  // shows).
  const buildingRows = await db
    .select({ id: schema.buildings.id, name: schema.buildings.name })
    .from(schema.buildings)
    .where(eq(schema.buildings.orgId, org.id))
    .orderBy(schema.buildings.name);

  const crewRows = await db
    .select({ id: schema.user.id, name: schema.user.name })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(and(eq(schema.members.orgId, org.id), eq(schema.members.type, 'crew')))
    .orderBy(schema.user.name);

  return c.html(
    renderSchedulePage({
      user,
      org,
      orgs,
      currentPath: c.req.path,
      weekStart,
      weekEnd,
      prevWeekStart: weekStart.getTime() - 7 * 24 * 60 * 60 * 1000,
      nextWeekStart: weekStart.getTime() + 7 * 24 * 60 * 60 * 1000,
      todayMs: Date.now(),
      entries,
      buildings: buildingRows,
      crewMembers: crewRows,
      crewFilter,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appSchedule;
