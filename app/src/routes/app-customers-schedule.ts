/**
 * /app/customers/schedule — Customers > Schedule (V3 IA).
 *
 * Per IA-V3.md §3.2 + §9.5 PR-C (2026-08-14): the V2
 * `/app/team/schedule` week view splits into two V3 surfaces. This
 * is the **customer-side** view — "when visits happen" (the
 * schedule from the customer's lens). The **team-side** view at
 * `/app/team/dispatch` is "which crew is assigned" (the same data,
 * crew-grouped).
 *
 * Layout: 7 day columns (Mon–Sun) for a 7-day window (default:
 * this week, navigable via Prev/Next/Today). Each cell renders the
 * entries for that day, sorted by start time. Today is highlighted.
 *
 * Popup pattern (per IA-V3.md §3, §7.1):
 *   - `?entry=<id>` opens the entry detail popup (view mode, inline-
 *     editable).
 *   - `?new=1` opens the create popup.
 *
 * The popup is shared with `/app/team/dispatch` via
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

const appCustomersSchedule = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. Future V3 sub-paths (e.g. a recurring
// rules UI) will register their own sub-routes. See IA-V3.md
// §14.3 for the rationale.
appCustomersSchedule.use('/', async (c, next) => {
  // IA-V3 PR-0A: pre-launch tier-gate fix (2026-08-14). The
  // original middleware read `c.get('user')` without first
  // setting it — every request hit a 302 → `/` because the user
  // context was never populated. Fixed by reading the session
  // from the cookie and setting it on the context (same pattern
  // as app-customers.ts, app-prospects.ts, etc.). The sub-app
  // middleware stays scoped to `/` (not `*`) per IA-V3 §14.3 so
  // V3 sub-paths fall through to the parent's notFound handler.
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

function renderCustomersSchedulePage(opts: {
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
  crewFilter: string;
  trial?: import('../lib/page').TrialState;
}): string {
  const {
    user, org, orgs, currentPath,
    weekStart, weekEnd, prevWeekStart, nextWeekStart, todayMs,
    entries, buildings, crewMembers, crewFilter, trial,
  } = opts;

  // Group entries by day (UTC).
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

  const dayColumns = days.map(({ date, entries: dayEntries }) => {
    const isToday = date.getTime() === todayStart.getTime();
    const cards = dayEntries.length === 0
      ? `<div class="day-empty">No jobs</div>`
      : dayEntries.map((e) => {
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
              <div class="entry-crew">${escape(e.crewName)}</div>
              <div class="entry-pill" style="background:${pill.bg};color:${pill.fg};">${escape(pill.label)}</div>
            </div>`;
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

  const crewOptions = [
    `<option value="">All crew</option>`,
    ...crewMembers.map(
      (c) => `<option value="${escapeAttr(c.id)}" ${c.id === crewFilter ? 'selected' : ''}>${escape(c.name)}</option>`
    ),
  ].join('');

  const basePath = '/app/customers/schedule';

  const body = `
    <div class="shell schedule-shell">
      <div class="page-head" style="margin-bottom:16px;">
        <div>
          <span class="eyebrow">Customers</span>
          <h1 style="margin-top:8px;">Schedule</h1>
          <p class="page-sub">${entries.length === 0 ? 'When your visits happen.' : `${entries.length} ${entries.length === 1 ? 'job' : 'jobs'} this week.`}</p>
        </div>
        <div class="action-bar">
          <a class="btn btn-primary" href="${basePath}?new=1" data-entity-new="scheduleEntry">+ New entry</a>
        </div>
      </div>

      <div class="cream-section" style="margin-top:24px;">
        <div class="cream-card-sm" style="margin-bottom:16px;">
          <div class="filter-bar">
            <div class="week-nav">
              <a class="btn btn-ghost btn-icon" href="${basePath}?from=${prevWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Previous week">‹</a>
              <div class="week-range">${escape(formatWeekRange(weekStart, weekEnd))}</div>
              <a class="btn btn-ghost btn-icon" href="${basePath}?from=${nextWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Next week">›</a>
              <a class="btn btn-ghost btn-today" href="${basePath}${crewFilter ? `?crew=${escapeAttr(crewFilter)}` : ''}">Today</a>
            </div>
            <form class="crew-filter" method="get" action="${basePath}">
              <label class="muted" for="crew-filter">Crew:</label>
              <select class="form-select" id="crew-filter" name="crew" onchange="this.form.submit()">${crewOptions}</select>
            </form>
          </div>
        </div>

        <div class="cream-card week-card">
          <div class="week-grid">
            ${dayColumns}
          </div>
        </div>

        ${buildings.length === 0 ? `
          <div class="cream-card-sm" style="margin-top:16px;text-align:center;">
            <p class="muted" style="margin:0;">You need at least one building before you can schedule a job. <a href="/app/customers/list?new=1" style="color:var(--primary);">Add a customer (with a building) →</a></p>
          </div>
        ` : crewMembers.length === 0 ? `
          <div class="cream-card-sm" style="margin-top:16px;text-align:center;">
            <p class="muted" style="margin:0;">You need at least one crew member before you can schedule. <a href="/app/team/roster?invite=1" style="color:var(--primary);">Invite crew →</a></p>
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
      .schedule-shell { max-width: 1400px; margin: 0 auto; }
      .filter-bar { margin-bottom: 0; }
      .week-card { padding: 0; overflow: hidden; }
      .week-nav { display: flex; align-items: center; gap: 8px; }
      .week-range { font-size: 16px; font-weight: 500; min-width: 180px; text-align: center; color: var(--ink); }
      .btn-icon {
        width: 36px; height: 36px; padding: 0; display: inline-flex; align-items: center; justify-content: center;
        font-size: 18px; line-height: 1; border-radius: 8px;
      }
      .btn-today { font-size: 13px; }
      .crew-filter { display: flex; align-items: center; gap: 8px; }
      .crew-filter label { font-size: 13px; font-weight: 500; }
      .crew-filter .form-select {
        width: auto;
        min-width: 160px;
        font-size: 14px;
        padding: 6px 36px 6px 14px;
        background-position: right 14px center;
      }
      .week-grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 10px;
        padding: 18px;
      }
      .day-column {
        background: var(--paper);
        color: var(--ink);
        border: 1px solid #d4af37;
        border-radius: 14px;
        overflow: hidden;
        min-height: 400px;
        display: flex; flex-direction: column;
        box-shadow:
          0 0 12px 2px rgba(167, 139, 250, 0.12),
          0 2px 6px rgba(0, 0, 0, 0.18);
      }
      .day-column.day-today {
        border-color: var(--primary);
        box-shadow:
          0 0 0 1px var(--primary),
          0 0 36px 8px rgba(167, 139, 250, 0.32),
          0 6px 16px rgba(0, 0, 0, 0.35);
      }
      .day-header {
        padding: 12px 14px 10px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.10);
        background: rgba(102, 51, 153, 0.05);
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      .day-name {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 500;
        letter-spacing: 0.18em; text-transform: uppercase;
        color: #5a2ca0;
      }
      .day-date { font-size: 22px; font-weight: 600; color: var(--ink); font-family: 'Fraunces', Georgia, serif; line-height: 1; }
      .day-today-badge {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 600;
        letter-spacing: 0.18em; text-transform: uppercase;
        background: var(--primary); color: #fff;
        padding: 3px 10px; border-radius: 999px;
        margin-left: auto;
      }
      .day-entries {
        display: flex; flex-direction: column; gap: 6px;
        padding: 10px;
        flex: 1;
      }
      .day-empty {
        font-size: 12px; color: #4a4458;
        text-align: center; padding: 16px 8px;
        font-style: italic;
      }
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
      .entry-building { font-size: 14px; font-weight: 500; margin-bottom: 2px; line-height: 1.2; }
      .entry-crew { font-size: 12px; color: #4a4458; margin-bottom: 6px; }
      .entry-pill {
        display: inline-block;
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 10px; font-weight: 500;
        letter-spacing: 0.10em; text-transform: uppercase;
        padding: 2px 8px; border-radius: 999px;
      }

      /* ---- Schedule entry popup bits ---- */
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

    <script>window.__scheduleStatusPill = ${JSON.stringify(SCHEDULE_STATUS_PILL)};</script>
    ${dispatchRealtimeScript()}
  `;

  return renderShell({
    title: `Schedule · ${org.name}`,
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

appCustomersSchedule.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);

  const db = getDb(c.env.DB);

  // Corporate-only gate (per V2-M3 Q1, IA-V3 §9.5 PR-C).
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
                <span class="eyebrow">Customers</span>
                <h1 style="margin-top:8px;">Schedule</h1>
              </div>
            </div>
            ${renderUpgradeStub({
              featureName: 'Schedule',
              requiredTier: 'corporate',
              pitch: 'Upgrade to Corporate to schedule jobs, see when visits happen, and run timesheets.',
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

  return c.html(
    renderCustomersSchedulePage({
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

export default appCustomersSchedule;
