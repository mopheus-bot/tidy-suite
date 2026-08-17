/**
 * /app/team/dispatch — Team > Dispatch (V3 IA).
 *
 * Per IA-V3.md §3.2 + §9.5 PR-C (2026-08-14): the V2
 * `/app/team/schedule` week view splits into two V3 surfaces. This
 * is the **team-side** view — "which crew is assigned" (the schedule
 * from the crew's lens). The **customer-side** view at
 * `/app/customers/schedule` is "when visits happen" (the same data,
 * day-grouped).
 *
 * Layout: 7 day rows (Mon–Sun) × N crew columns. Each cell renders
 * the entries for that crew-day, sorted by start time. The today
 * row is highlighted. This is the operator's "planning the week"
 * view — who is doing what, where, and when.
 *
 * Popup pattern (per IA-V3.md §3, §7.1):
 *   - `?entry=<id>` opens the entry detail popup (view mode, inline-
 *     editable).
 *   - `?new=1` opens the create popup.
 *
 * The popup is shared with `/app/customers/schedule` via
 * `lib/schedule-popup.ts` so the two views stay in lock-step.
 *
 * Tier-gated to Corporate per V2-M3 Q1.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier, type Role } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { renderEntityPopup } from '../lib/entity-popup';
import { renderUpgradeStub } from '../lib/upgrade-stub';
import { dispatchRealtimeScript } from '../lib/realtime-client';
import {
  buildScheduleEntryPopupConfig,
  schedulePopupScript,
  schedulePopupPageScript,
  SCHEDULE_STATUS_PILL,
} from '../lib/schedule-popup';

const appTeamDispatch = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See IA-V3.md §14.3 for the rationale.
appTeamDispatch.use('/', async (c, next) => {
  // IA-V3 PR-0A: pre-launch tier-gate fix (2026-08-14). Same
  // pattern as app-customers-schedule.ts — read the session from
  // the cookie and set `c.set('user', ...)` so the route handler
  // can read it. Without this, the original `c.get('user')` was
  // always null and the middleware 302'd to `/`.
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
// Constants + helpers
// =============================================================================

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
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

/** Format a ms timestamp as a datetime-local string (YYYY-MM-DDTHH:mm)
 *  in UTC. Used for the entry card's data-entity-startAtLocal /
 *  endAtLocal attrs (the shared popup reads these to seed the
 *  inline-edit datetime-local inputs). */
function formatDateTimeLocal(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  const da = d.getUTCDate().toString().padStart(2, '0');
  const h = d.getUTCHours().toString().padStart(2, '0');
  const mi = d.getUTCMinutes().toString().padStart(2, '0');
  return `${y}-${mo}-${da}T${h}:${mi}`;
}

function formatWeekRange(start: Date, end: Date): string {
  const startStr = `${MONTH_NAMES[start.getUTCMonth()]} ${start.getUTCDate()}`;
  const endStr = `${MONTH_NAMES[end.getUTCMonth()]} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  return `${startStr} – ${endStr}`;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

type ScheduleEntry = {
  id: string;
  buildingId: string;
  crewUserId: string;
  startAt: number;
  endAt: number;
  status: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
  notes: string | null;
  buildingName: string;
  crewName: string;
};

// =============================================================================
// Page renderer
// =============================================================================

function renderTeamDispatchPage(opts: {
  user: SessionUser;
  org: { id: string; name: string; role: Role };
  orgs: OrgSummary[];
  currentPath: string;
  weekStart: Date;
  weekEnd: Date;
  prevWeekStart: number;
  nextWeekStart: number;
  todayMs: number;
  entries: ScheduleEntry[];
  buildings: Array<{ id: string; name: string }>;
  crewMembers: Array<{ id: string; name: string }>;
  crews: Array<{ id: string; name: string; color: string | null }>;
  crewFilter: string;
  fromQuery: number | null;
  trial?: import('../lib/page').TrialState;
}): string {
  const {
    user, org, orgs, currentPath,
    weekStart, weekEnd, prevWeekStart, nextWeekStart, todayMs,
    entries, buildings, crewMembers, crews, crewFilter, fromQuery, trial,
  } = opts;

  // 7 day rows (Mon–Sun) × N crew columns. If a crew has no entries
  // for the day, the cell shows "—" (no jobs). The crew list is
  // sorted alphabetically; today's row is highlighted.
  const days: Array<{ date: Date; entries: ScheduleEntry[] }> = [];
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

  const todayStart = new Date(todayMs);
  todayStart.setUTCHours(0, 0, 0, 0);

  // Crew column header. Each column is one crew member. Empty crews
  // are still listed (so the operator sees "no jobs for this person"
  // rather than wondering where they went).
  const crewHeaderCells = crewMembers.map(
    (c) => `<div class="crew-col-header">${escape(c.name)}</div>`
  ).join('');

  // Day rows. Each row = 1 day × N crew cells.
  const dayRows = days.map(({ date, entries: dayEntries }) => {
    const isToday = date.getTime() === todayStart.getTime();
    const cells = crewMembers.map((c) => {
      const crewDayEntries = dayEntries.filter((e) => e.crewUserId === c.id);
      if (crewDayEntries.length === 0) {
        return `<div class="crew-cell crew-cell-empty">—</div>`;
      }
      const cards = crewDayEntries.map((e) => {
        const pill = SCHEDULE_STATUS_PILL[e.status] ?? SCHEDULE_STATUS_PILL.scheduled!;
        const displayName = `${e.buildingName} · ${formatTime(e.startAt)}`;
        const startLocal = formatDateTimeLocal(e.startAt);
        const endLocal = formatDateTimeLocal(e.endAt);
        return `
          <div class="entry-card status-${e.status}" data-entity-card="scheduleEntry" data-entity-id="${escapeAttr(e.id)}"
               data-entity-name="${escapeAttr(displayName)}"
               data-entity-buildingId="${escapeAttr(e.buildingId)}"
               data-entity-buildingName="${escapeAttr(e.buildingName)}"
               data-entity-crewUserId="${escapeAttr(e.crewUserId)}"
               data-entity-crewName="${escapeAttr(e.crewName)}"
               data-entity-startAt="${escapeAttr(String(e.startAt))}"
               data-entity-endAt="${escapeAttr(String(e.endAt))}"
               data-entity-startAtLocal="${escapeAttr(startLocal)}"
               data-entity-endAtLocal="${escapeAttr(endLocal)}"
               data-entity-status="${escapeAttr(e.status)}"
               data-entity-notes="${escapeAttr(e.notes ?? '')}">
            <div class="entry-time">${escape(formatTime(e.startAt))}–${escape(formatTime(e.endAt))}</div>
            <div class="entry-building">${escape(e.buildingName)}</div>
            <div class="entry-pill" style="background:${pill.bg};color:${pill.fg};">${escape(pill.label)}</div>
          </div>`;
      }).join('');
      return `<div class="crew-cell">${cards}</div>`;
    }).join('');

    return `
      <div class="day-row ${isToday ? 'day-row-today' : ''}">
        <div class="day-label">
          <div class="day-name">${escape(DAY_NAMES[date.getUTCDay()]!)}</div>
          <div class="day-date">${date.getUTCDate()}</div>
          ${isToday ? '<div class="day-today-badge">Today</div>' : ''}
        </div>
        ${cells}
      </div>`;
  }).join('');

  const basePath = '/app/team/dispatch';
  // Grid uses a CSS grid with 1 (day label) + N (crews) columns.
  // Inline the column count so the grid template matches the
  // crew-member count.
  const gridTemplateColumns = `120px repeat(${crewMembers.length}, minmax(0, 1fr))`;

  const body = `
    <div class="shell dispatch-shell">
      <div class="page-head" style="margin-bottom:16px;">
        <div>
          <span class="eyebrow">Team</span>
          <h1 style="margin-top:8px;">Dispatch</h1>
          <p class="page-sub">${entries.length === 0 ? 'See who&rsquo;s working where.' : `${entries.length} ${entries.length === 1 ? 'job' : 'jobs'} this week across ${crewMembers.length} ${crewMembers.length === 1 ? 'crew member' : 'crew members'}.`}</p>
        </div>
        <div class="action-bar">
          ${'' /* v2 M2+ H5.2 (2026-08-17) — dispatch board realtime status
            pill. The pill is updated by the inline
            `dispatchRealtimeScript()` below as the EventSource
            state changes (connecting / open / closed). Per
            DB-HARDEN.md §5.11. The topbar-wide "Live" pill is
            H5.7 polish. */}
          <span class="realtime-status" data-state="connecting" aria-live="polite">○ Connecting…</span>
          <a class="btn btn-primary" href="${basePath}?new=1" data-entity-new="scheduleEntry">+ New entry</a>
        </div>
      </div>

      <div class="cream-section" style="margin-top:24px;">
        <div class="cream-card-sm" style="margin-bottom:16px;">
          <div class="filter-bar">
            <div class="week-nav">
              <a class="btn btn-ghost btn-icon" href="${basePath}?from=${prevWeekStart}" aria-label="Previous week">‹</a>
              <div class="week-range">${escape(formatWeekRange(weekStart, weekEnd))}</div>
              <a class="btn btn-ghost btn-icon" href="${basePath}?from=${nextWeekStart}" aria-label="Next week">›</a>
              <a class="btn btn-ghost btn-today" href="${basePath}">Today</a>
            </div>
            ${crews.length > 0 ? `
            <form method="get" action="${basePath}" class="dispatch-crew-filter">
              <label for="dispatch-crew-select" class="dispatch-crew-filter-label">Filter by crew</label>
              <select id="dispatch-crew-select" name="crew" class="dispatch-crew-select" onchange="this.form.submit()">
                <option value="">All crews</option>
                ${crews.map((c) => `<option value="${escapeAttr(c.id)}"${c.id === crewFilter ? ' selected' : ''}>${escape(c.name)}</option>`).join('')}
              </select>
              ${crewFilter ? `<a class="dispatch-crew-clear" href="${basePath}">Clear</a>` : ''}
              ${fromQuery !== null ? `<input type="hidden" name="from" value="${fromQuery}" />` : ''}
            </form>
            ` : ''}
          </div>
        </div>

        <div class="cream-card week-card">
          ${crewMembers.length === 0 ? `
            <div style="padding:32px;text-align:center;color: #4a4458;">
              No crew members yet. <a href="/app/team/roster?invite=1" style="color:var(--primary);">Invite your first crew member →</a>
            </div>
          ` : `
            <div class="dispatch-grid" style="grid-template-columns:${escapeAttr(gridTemplateColumns)};">
              <div class="crew-col-header crew-col-header-spacer"></div>
              ${crewHeaderCells}
              ${dayRows}
            </div>
          `}
        </div>

        ${buildings.length === 0 ? `
          <div class="cream-card-sm" style="margin-top:16px;text-align:center;">
            <p class="muted" style="margin:0;">You need at least one building before you can dispatch a job. <a href="/app/customers/list?new=1" style="color:var(--primary);">Add a customer (with a building) →</a></p>
          </div>
        ` : ''}
      </div>
    </div>

    ${renderEntityPopup(buildScheduleEntryPopupConfig({
      buildings,
      crewMembers,
      defaultStartMs: weekStart.getTime(),
    }))}

    <style>
      .dispatch-shell { max-width: 1600px; margin: 0 auto; }
      .filter-bar { margin-bottom: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .week-card { padding: 0; overflow: hidden; }
      .week-nav { display: flex; align-items: center; gap: 8px; }
      .week-range { font-size: 16px; font-weight: 500; min-width: 180px; text-align: center; color: var(--ink); }
      .btn-icon {
        width: 36px; height: 36px; padding: 0; display: inline-flex; align-items: center; justify-content: center;
        font-size: 18px; line-height: 1; border-radius: 8px;
      }
      .btn-today { font-size: 13px; }
      /* v2 M1 PR3 (2026-08-14) — "Filter by crew" dropdown.
       * A small form-group on the right of the filter bar. The
       * dropdown is a native <select> (so it works without JS);
       * the "Clear" link appears when a crew is selected. */
      .dispatch-crew-filter {
        display: flex; align-items: center; gap: 8px;
        margin: 0;
      }
      .dispatch-crew-filter-label {
        font-size: 12px; font-weight: 500;
        color: var(--ink-soft, #5e5469);
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      .dispatch-crew-select {
        font-family: inherit;
        font-size: 13px;
        padding: 7px 12px;
        border-radius: 8px;
        border: 1px solid rgba(102, 51, 153, 0.30);
        background: var(--paper, #F5EFE6);
        color: var(--ink, #241538);
        cursor: pointer;
      }
      .dispatch-crew-select:focus {
        outline: none;
        border-color: var(--primary, #663399);
        box-shadow: 0 0 0 3px rgba(102, 51, 153, 0.15);
      }
      .dispatch-crew-clear {
        font-size: 12px;
        color: var(--ink-soft, #5e5469);
        text-decoration: underline;
      }

      /* Dispatch grid — 1 (day label) + N (crew) columns × 7 day
         rows. The day label is a sticky left column. Today row
         gets a primary wash. */
      .dispatch-grid {
        display: grid;
        grid-auto-rows: minmax(120px, auto);
        gap: 0;
      }
      .crew-col-header {
        padding: 12px 14px 10px;
        background: rgba(102, 51, 153, 0.05);
        border-bottom: 1px solid rgba(0, 0, 0, 0.10);
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 600;
        letter-spacing: 0.18em; text-transform: uppercase;
        color: #5a2ca0;
        text-align: center;
        position: sticky; top: 0; z-index: 1;
      }
      .crew-col-header-spacer { background: rgba(102, 51, 153, 0.10); }
      .day-row {
        display: contents;
      }
      .day-row .day-label {
        padding: 12px 14px 10px;
        background: var(--paper);
        border-right: 1px solid rgba(0, 0, 0, 0.06);
        border-bottom: 1px solid rgba(0, 0, 0, 0.06);
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
        min-height: 120px;
      }
      .day-row-today .day-label {
        background: rgba(167, 139, 250, 0.10);
        box-shadow: inset 3px 0 0 var(--primary);
      }
      .day-row .day-label .day-name {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 500;
        letter-spacing: 0.18em; text-transform: uppercase;
        color: #5a2ca0;
      }
      .day-row .day-label .day-date {
        font-size: 22px; font-weight: 600; color: var(--ink); font-family: 'Fraunces', Georgia, serif; line-height: 1;
      }
      .day-row .day-label .day-today-badge {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 600;
        letter-spacing: 0.18em; text-transform: uppercase;
        background: var(--primary); color: #fff;
        padding: 3px 10px; border-radius: 999px;
        margin-left: auto;
      }
      .crew-cell {
        padding: 8px;
        border-right: 1px solid rgba(0, 0, 0, 0.06);
        border-bottom: 1px solid rgba(0, 0, 0, 0.06);
        display: flex; flex-direction: column; gap: 6px;
        background: var(--paper);
        min-height: 120px;
      }
      .day-row-today .crew-cell {
        background: rgba(167, 139, 250, 0.04);
      }
      .crew-cell-empty {
        color: #4a4458;
        text-align: center; font-size: 18px;
        align-items: center; justify-content: center;
      }

      /* Entry card — same shape as Customers > Schedule (the two
         pages render the same data). Slight tweak: no crew name
         line (the cell already says which crew it is). */
      .entry-card {
        display: block;
        background: #fff;
        border: 1px solid rgba(0, 0, 0, 0.10);
        border-radius: 10px;
        padding: 8px 10px;
        text-decoration: none;
        color: var(--ink);
        transition: background 150ms ease, border-color 150ms ease, transform 150ms ease, box-shadow 150ms ease;
      }
      .entry-card:hover {
        background: rgba(167, 139, 250, 0.10);
        border-color: var(--primary);
        transform: translateY(-1px);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
      }
      .entry-card.status-cancelled { opacity: 0.5; }
      .entry-card.status-completed { background: rgba(111, 191, 115, 0.10); }
      .entry-time { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; color: #4a4458; margin-bottom: 4px; }
      .entry-building { font-size: 14px; font-weight: 500; margin-bottom: 4px; line-height: 1.2; }
      .entry-pill {
        display: inline-block;
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 10px; font-weight: 500;
        letter-spacing: 0.10em; text-transform: uppercase;
        padding: 2px 8px; border-radius: 999px;
      }

      /* ---- Schedule entry popup bits (shared) ---- */
      .schedule-entry-popup-header {
        display: flex; align-items: center; justify-content: space-between;
        gap: 12px; margin-bottom: 14px; padding-bottom: 14px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.08);
      }
      .schedule-entry-popup-when {
        font-family: 'Fraunces', Georgia, serif;
        font-size: 18px; font-weight: 500;
        color: var(--ink);
        letter-spacing: -0.01em;
      }
      .schedule-entry-popup-status-wrap { display: inline-flex; align-items: center; gap: 6px; }
      .schedule-entry-popup-status {
        display: inline-block;
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 600;
        letter-spacing: 0.18em; text-transform: uppercase;
        padding: 3px 10px; border-radius: 999px;
      }
      .schedule-entry-popup-status.scheduled { background: rgba(167, 139, 250, 0.40); color: #3d1a7a; }
      .schedule-entry-popup-status.in_progress { background: rgba(232, 184, 71, 0.40); color: #7A5C0F; }
      .schedule-entry-popup-status.completed { background: rgba(111, 191, 115, 0.40); color: #1f5a2a; }
      .schedule-entry-popup-status.skipped { background: rgba(0, 0, 0, 0.08); color: rgba(0, 0, 0, 0.78); }
      .schedule-entry-popup-status.cancelled { background: rgba(199, 90, 60, 0.28); color: #6b0000; }
      .schedule-entry-popup-meta {
        font-size: 12px; color: #4a4458;
      }
    </style>

    ${schedulePopupScript()}
    ${schedulePopupPageScript({ targetPath: basePath })}
    ${'' /* v2 M2+ H5.2.1 (2026-08-17) — dispatch row update. The
      dispatchRealtimeScript needs the status pill palette
      (label + bg + fg per status) to flip the pill on
      clock-in/out. Inline the SCHEDULE_STATUS_PILL map as a
      JSON global on the page so the script can read it. The
      JSON is small (~250 bytes). Per DB-HARDEN.md §5.17. */}
    <script>window.__scheduleStatusPill = ${JSON.stringify(SCHEDULE_STATUS_PILL)};</script>
    ${dispatchRealtimeScript()}
  `;

  return renderShell({
    title: `Dispatch · ${org.name}`,
    body,
    env: 'signed-in',
    user,
    currentPath,
    orgs,
    trial,
  });
}

// =============================================================================
// GET /
// =============================================================================

appTeamDispatch.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);

  const db = getDb(c.env.DB);

  // v2 M1 PR3 (2026-08-14) — tier gate: Business + Corporate
  // (per user direction 2026-08-14 23:43 — "Team" features are
  // Business+). Was Corporate-only pre-PR3.
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'business')) {
    return c.html(
      renderShell({
        title: `Dispatch · ${org.name}`,
        body: `
          <div class="shell" style="max-width:720px;margin:0 auto;">
            <div class="page-head" style="margin-bottom:16px;">
              <div>
                <span class="eyebrow">Team</span>
                <h1 style="margin-top:8px;">Dispatch</h1>
              </div>
            </div>
            ${renderUpgradeStub({
              featureName: 'Dispatch',
              requiredTier: 'business',
              pitch: "Upgrade to Business to see who's working where and dispatch jobs to your crew.",
            })}
          </div>
        `,
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs,
        trial,
      }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  // Week window. `from` is the anchor (any date in the desired week).
  // Default: today.
  const fromQuery = Number(c.req.query('from'));
  const anchor = Number.isFinite(fromQuery) ? fromQuery : Date.now();
  const weekStart = startOfWeekUtc(anchor);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  // v2 M1 PR3 (2026-08-14) — "Filter by crew" query param. When
  // set, only show that crew's schedule for the week. Empty
  // string = no filter (all crews). Per V2-M1.md §4.4: "Dispatch
  // page — add a 'Filter by crew' dropdown to the existing filter
  // row. Filtered view shows only that crew's schedule for the day."
  const crewFilter = c.req.query('crew') ?? '';

  const entryRows = await db
    .select({
      e: schema.scheduleEntries,
      b: schema.buildings,
      u: schema.user,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.scheduleEntries.buildingId, schema.buildings.id))
    .innerJoin(schema.user, eq(schema.scheduleEntries.crewUserId, schema.user.id))
    .where(eq(schema.scheduleEntries.orgId, org.id));

  const entries = entryRows
    .filter((r) => {
      const startMs = r.e.startAt instanceof Date ? r.e.startAt.getTime() : Number(r.e.startAt);
      if (startMs < weekStart.getTime() || startMs >= weekEnd.getTime()) return false;
      // v2 M1 PR3 — when crewFilter is set, scope to entries
      // assigned to that crew (crewId matches). When unset, show
      // all entries.
      if (crewFilter && r.e.crewId !== crewFilter) return false;
      return true;
    })
    .map<ScheduleEntry>((r) => ({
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

  // v2 M1 PR3 — list of all crews (for the "Filter by crew"
  // dropdown). The dropdown includes an "All crews" option
  // (empty value) + one option per crew (color dot + name).
  const crewListRows = await db
    .select({
      id: schema.crews.id,
      name: schema.crews.name,
      color: schema.crews.color,
    })
    .from(schema.crews)
    .where(eq(schema.crews.orgId, org.id))
    .orderBy(schema.crews.name);

  return c.html(
    renderTeamDispatchPage({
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
      crews: crewListRows,
      crewFilter,
      fromQuery: Number.isFinite(fromQuery) ? fromQuery : null,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appTeamDispatch;
