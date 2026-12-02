/**
 * /app/schedule — the unified Schedule page (V3 IA, M3.5 PR 3).
 *
 * Per the 2026-08-19 author direction: the V3 customer-side
 * `/app/customers/schedule` + the V3 team-side `/app/team/dispatch`
 * collapse into ONE page. The unified URL is `/app/schedule` with
 * `?view=week` (default, the customer-side summary) and `?view=day`
 * (the team-side detail, the dispatch dnd). Both views render the
 * same data (schedule_entries) — different lenses, same backend.
 *
 * v2 M3.5 (2026-08-19) — Day view + drag-and-drop.
 *
 * The page now ships in TWO views:
 *   - Day view (reached via /app/schedule?view=day, the
 *     Team > Dispatch subtab). 6am-10pm hourly buckets, columns =
 *     one crew per column + one unassigned column at the front (per
 *     v0.10.22 2026-08-20 update; the previous per-member layout
 *     + top-row swimlane is preserved as a fallback when crewsForDay
 *     isn't wired). Drag-and-drop reassigns + time-shifts jobs.
 *     Drop on a crew column → set crewId. Drop on the unassigned
 *     column → clear crewId.
 *   - Week view (default, ?view=week, the customer-side summary).
 *     7-day window with day columns + stacked entry cards. No
 *     drag-and-drop on the week view (the day view is the
 *     assignment surface).
 *
 * Drag-and-drop (M3.5 Task #3):
 *   - drag source: any entry card OR any unassigned job card
 *   - drop target: another crew column (reassigns), a different hour
 *     bucket (time-shifts), or another entry card (assigns the
 *     source onto the target's slot)
 *   - vanilla JS, HTML5 native drag + a touch shim for mobile
 *   - POSTs to PATCH /api/schedule/entries/:id with the new
 *     crewUserId + startAt/endAt
 *   - 409 on overlap → toast + revert; 200 → optimistic UI update
 *     + Realtime broadcast
 *
 * The popup (entry detail / create) is shared with
 * `/app/customers/schedule` + `/app/team/dispatch` via `lib/schedule-popup.ts`.
 *
 * Tier-gated to Business+ per M3.5-Q12 (was Corporate-only pre-M3.5; the
 * schedule page's old Corporate gate is dropped per the M3.5 PR 3
 * fusion — both views share the Business+ gate).
 */
import { Hono } from 'hono';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier, type Role } from '../lib/auth-middleware';
import { getOrgFeatures } from '../lib/org-features';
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

const appSchedule = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// IA-V3 PR-B (2026-08-14): sub-app middleware scoped to `/` (not
// `*`) so V3 sub-paths under this surface fall through to the
// parent's notFound handler. See archive/IA-V3.md §14.3 for the rationale.
appSchedule.use('/', async (c, next) => {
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

/** v2 M3.5 — Day view covers 6am–10pm (16 hourly buckets). Crews
 *  work normal business hours; out-of-window jobs are clipped (the
 *  card still shows, just sized to the visible window). */
const DAY_START_HOUR = 6;
const DAY_END_HOUR = 22;
const DAY_HOURS = DAY_END_HOUR - DAY_START_HOUR;

/** Start-of-day for the page's anchor date in UTC. */
function startOfDayUtc(ms: number): Date {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** The week containing the anchor, Mon 00:00 UTC. Kept for the
 *  legacy week view (?view=week). */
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

/** Pretty date for the day-view header — e.g. "Tue, Aug 19". */
function formatDayHeader(d: Date): string {
  return `${DAY_NAMES[d.getUTCDay()]}, ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** YYYY-MM-DD in UTC, used for the ?date= query param. */
function isoDateUtc(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  const da = d.getUTCDate().toString().padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/** Parse the ?date= query param. Accepts:
 *  - YYYY-MM-DD (preferred)
 *  - a number (epoch ms, the legacy `from` shape)
 *  - empty / unparseable → today
 */
function parseDateQuery(raw: string | null): number {
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const t = new Date(raw + 'T00:00:00Z').getTime();
    if (Number.isFinite(t)) return t;
  }
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return Date.now();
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
  /** v2 M3.5 — crewId (nullable) is the new "which crew is assigned"
   *  field. crewUserId (NOT NULL) is the lead member. The day view
   *  uses crewUserId for the column. The "Unassigned" swimlane is
   *  entries where crewId IS NULL. Per the schema comment: a job
   *  can have crewId set + crewUserId set (named crew + named lead),
   *  crewId set + crewUserId set (solo job), or crewId null +
   *  crewUserId set (legacy assignment). The day view shows EVERY
   *  schedule entry for the day, grouped by crewUserId. */
  crewId: string | null;
  startAt: number;
  endAt: number;
  status: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
  notes: string | null;
  buildingName: string;
  crewName: string;
  /** v2 M3.5 §12.3 / Task #12 (2026-08-20) — the recurring rule
   *  id (null for one-off entries). When set, the entry card
   *  shows a 🔁 badge that links to /app/team/recurring/:ruleId. */
  recurringRuleId: string | null;
};

// =============================================================================
// Page renderer
// =============================================================================

export function renderSchedulePage(opts: {
  user: SessionUser;
  org: { id: string; name: string; role: Role };
  orgs: OrgSummary[];
  currentPath: string;
  /**
   * Per the 2026-08-20 fix: the active-subtab matching on
   * /app/schedule reads ?view= to pick Customers > Schedule vs
   * Team > Dispatch. The GET handler extracts this from c.req.url
   * and passes it through renderSchedulePage → renderWeekView /
   * renderDayView → renderShell → renderTopbarV3. Optional — when
   * missing, the topbar falls back to longest-prefix-only (which
   * lights Customers > Schedule for any /app/schedule path).
   */
  currentQuery?: string;
  view: 'day' | 'week';
  dayMs: number;
  weekStart: Date;
  weekEnd: Date;
  prevWeekStart: number;
  nextWeekStart: number;
  prevDayMs: number;
  nextDayMs: number;
  todayMs: number;
  entries: ScheduleEntry[];
  buildings: Array<{ id: string; name: string }>;
  crewMembers: Array<{ id: string; name: string }>;
  crews: Array<{ id: string; name: string; color: string | null }>;
  /**
   * v0.10.22 (2026-08-20) — crews-as-columns data. One record per
   * crew (capped at the org's crew list), with the members array
   * embedded for the column header. Built by the GET handler via
   * LEFT JOIN so crews with 0 members still render. The lead
   * (first 'lead' member, else first member) is the column's
   * primary contact for the GPS badge + Maps handoff.
   *
   * Optional — renderDayView falls back to a synthesized per-member
   * shape when this is missing, so legacy tests that don't wire it
   * still pass.
   */
  crewsForDay?: Array<{
    id: string;
    name: string;
    color: string | null;
    sizeOverride: number;
    members: Array<{ id: string; name: string; role: 'lead' | 'member' }>;
  }>;
  crewFilter: string;
  fromQuery: number | null;
  // M3.5 future polish 12.1 (2026-08-19) — extendable week view.
  // The window size is a display preference (1w / 2w / 3w / 4w).
  // The renderer renders `weeks * 7` day columns. The data layer
  // already covers the wider range (idx_schedule_entries_org_date).
  weeks: number;
  // M3.5 future polish 12.5 (2026-08-19) — the bid pipeline's
  // "view schedule" cross-link. When set, the matching card gets a
  // 3-second yellow glow on page load. Bounded by the entry's
  // existence.
  highlightEntry: string | null;
  trial?: import('../lib/page').TrialState;
  /** v2 M3.5 Task #6 — org features for the popup's photos-required
   *  soft warning. Read once by the GET handler + passed through. */
  /** v2 M3.5 Task #6 — org features for the popup's photos-required
   *  soft warning. Read once by the GET handler + passed through. */
  orgFeatures?: import('../lib/org-features').OrgFeatures;
  /** v2 M3.5 Task #7 — per-card GPS badge state. Map keyed by
   *  crew user id; the renderEntryCard lookups by e.crewUserId. */
  clockedInByUser?: Array<{
    userId: string;
    timeEntryId: string;
    buildingId: string | null;
    buildingName: string | null;
    geofencePass: number | null;
    clockInAt: number;
  }>;
}): string {
  const {
    user, org, orgs, currentPath, currentQuery = '',
    view, dayMs, weekStart, weekEnd, prevWeekStart, nextWeekStart, prevDayMs, nextDayMs, todayMs,
    entries, buildings, crewMembers, crews, crewFilter, fromQuery, weeks, highlightEntry, trial,
    orgFeatures,
    crewsForDay,
    clockedInByUser = [],
  } = opts;

  const basePath = '/app/schedule';

  // Week view: keep the pre-M3.5 week-grid layout. Day view: each
  // entry is positioned absolutely within its crew column by start
  // hour (6am at top, 10pm at bottom).
  return view === 'day'
    ? renderDayView({
        user, org, orgs, currentPath, currentQuery, basePath,
        dayMs, prevDayMs, nextDayMs, todayMs,
        entries, buildings, crewMembers, crews, crewFilter, weeks, highlightEntry, trial,
        orgFeatures,
        crewsForDay,
        clockedInByUser: opts.clockedInByUser,
      })
    : renderWeekView({
        user, org, orgs, currentPath, currentQuery, basePath,
        weekStart, weekEnd, prevWeekStart, nextWeekStart, todayMs,
        entries, buildings, crewMembers, crews, crewFilter, fromQuery, weeks, highlightEntry, trial,
        orgFeatures,
        clockedInByUser: opts.clockedInByUser,
      });
}

// -----------------------------------------------------------------------------
// Day view (M3.5 default)
// -----------------------------------------------------------------------------

function renderDayView(opts: {
  user: SessionUser;
  org: { id: string; name: string; role: Role };
  orgs: OrgSummary[];
  currentPath: string;
  /**
   * Per the 2026-08-20 fix: the GET handler extracts the URL query
   * string and passes it through so renderShell → renderTopbarV3
   * can pick Customers > Schedule vs Team > Dispatch on /app/schedule
   * (the schedule/dispatch fusion) based on ?view=day.
   */
  currentQuery?: string;
  basePath: string;
  dayMs: number;
  prevDayMs: number;
  nextDayMs: number;
  todayMs: number;
  entries: ScheduleEntry[];
  buildings: Array<{ id: string; name: string }>;
  crewMembers: Array<{ id: string; name: string }>;
  crews: Array<{ id: string; name: string; color: string | null }>;
  /**
   * v0.10.22 (2026-08-20) — crews-as-columns data. One record per
   * crew, with the members array embedded for the column header.
   * When set, the day view's column layout switches from per-member
   * to per-crew (the M3.5 PR-C canonical shape). When unset, the
   * legacy per-member layout is rendered (backwards compat for the
   * existing tests that don't wire the new shape).
   */
  crewsForDay?: Array<{
    id: string;
    name: string;
    color: string | null;
    sizeOverride: number;
    members: Array<{ id: string; name: string; role: 'lead' | 'member' }>;
  }>;
  crewFilter: string;
  weeks: number;
  highlightEntry: string | null;
  trial?: import('../lib/page').TrialState;
  /** v2 M3.5 Task #6 — org features for the popup's photos-required
   *  soft warning. Read once by the GET handler + passed through. */
  /** v2 M3.5 Task #6 — org features for the popup's photos-required
   *  soft warning. Read once by the GET handler + passed through. */
  orgFeatures?: import('../lib/org-features').OrgFeatures;
  /** v2 M3.5 Task #7 — per-card GPS badge state. Map keyed by
   *  crew user id; the renderEntryCard lookups by e.crewUserId. */
  clockedInByUser?: Array<{
    userId: string;
    timeEntryId: string;
    buildingId: string | null;
    buildingName: string | null;
    geofencePass: number | null;
    clockInAt: number;
  }>;
}): string {
  const {
    user, org, orgs, currentPath, currentQuery = '', basePath,
    dayMs, prevDayMs, nextDayMs, todayMs,
    entries, buildings, crewMembers, crews, crewFilter, trial,
    orgFeatures,
    crewsForDay,
    clockedInByUser = [],
  } = opts;

  const dayStart = startOfDayUtc(dayMs);
  const dayEnd = dayStart.getTime() + 24 * 60 * 60 * 1000;
  const dayEntries = entries
    .filter((e) => e.startAt >= dayStart.getTime() && e.startAt < dayEnd)
    .sort((a, b) => a.startAt - b.startAt);

  // Entries for the day, grouped by crewUserId. The "Unassigned"
  // swimlane is entries where crewId IS NULL — they live at the
  // top of the board regardless of which crew_user_id carried the
  // job at schedule time. The office drags an unassigned job onto
  // a crew column to assign them.
  const isUnassigned = (e: ScheduleEntry): boolean => e.crewId === null;
  const unassignedEntries = dayEntries.filter(isUnassigned);
  const assignedEntries = dayEntries.filter((e) => !isUnassigned(e));

  // v2 M3.5 Task #7 — pre-build a crewUserId → latest open time
  // entry map so renderEntryCard can look up the clock-in state
  // in O(1). The clockInByUser is keyed by userId (a crew
  // member). The entriesByCrewId + entriesByCrewUserId maps below
  // are keyed by the column's grouping (the new shape uses crewId).
  const clockInByUserMap = new Map<string, {
    timeEntryId: string;
    buildingId: string | null;
    buildingName: string | null;
    geofencePass: number | null;
    clockInAt: number;
  }>();
  for (const t of clockedInByUser ?? []) {
    clockInByUserMap.set(t.userId, {
      timeEntryId: t.timeEntryId,
      buildingId: t.buildingId,
      buildingName: t.buildingName,
      geofencePass: t.geofencePass,
      clockInAt: t.clockInAt,
    });
  }

  // Hour-bucket column on the left. Each hour is a 60px-tall cell
  // (the dispatch board height = 16 hours * 60px = 960px). The
  // "now" indicator is a thin horizontal line at the current time.
  const nowMs = Math.max(todayMs, dayStart.getTime());
  const showNowLine = nowMs >= dayStart.getTime() && nowMs < dayEnd;
  const nowOffsetPx = showNowLine
    ? Math.round(((nowMs - dayStart.getTime()) / (60 * 60 * 1000)) * 60) - (DAY_START_HOUR * 60)
    : -1;
  const nowVisible = nowOffsetPx >= 0 && nowOffsetPx <= DAY_HOURS * 60;

  const hourLabels = [];
  for (let h = DAY_START_HOUR; h < DAY_END_HOUR; h++) {
    const label = `${h.toString().padStart(2, '0')}:00`;
    hourLabels.push(`<div class="dispatch-hour-label">${label}</div>`);
  }

  // Render an entry card. The position is computed from the
  // startAt (clamped to the visible window) and the duration (also
  // clamped). The card carries data-* attrs the JS reads for drag.
  const dayStartHour = DAY_START_HOUR * 60 * 60 * 1000;
  const viewableStart = dayStart.getTime() + dayStartHour;
  const viewableEnd = dayStart.getTime() + DAY_END_HOUR * 60 * 60 * 1000;
  const renderEntryCard = (e: ScheduleEntry, opts: { inUnassigned?: boolean; highlightEntry?: string | null } = {}): string => {
    const pill = SCHEDULE_STATUS_PILL[e.status] ?? SCHEDULE_STATUS_PILL.scheduled!;
    const displayName = `${e.buildingName} · ${formatTime(e.startAt)}`;
    const startLocal = formatDateTimeLocal(e.startAt);
    const endLocal = formatDateTimeLocal(e.endAt);
    const isVisible = e.endAt > viewableStart && e.startAt < viewableEnd;
    if (!isVisible) {
      // Out-of-window jobs render as a small chip at the top/bottom
      // of the column so the office sees they exist + can drag
      // them on-screen.
      const before = e.startAt < viewableStart;
      return `
        <div class="entry-card entry-card-clipped status-${e.status}${opts.highlightEntry && e.id === opts.highlightEntry ? ' highlight' : ''} ${opts.inUnassigned ? 'entry-card-unassigned' : ''}"
             data-entity-card="scheduleEntry" data-entity-id="${escapeAttr(e.id)}"
             data-entity-name="${escapeAttr(displayName)}"
             data-entity-buildingId="${escapeAttr(e.buildingId)}"
             data-entity-buildingName="${escapeAttr(e.buildingName)}"
             data-entity-crewUserId="${escapeAttr(e.crewUserId)}"
             data-entity-crewName="${escapeAttr(e.crewName)}"
             data-entity-crewId="${escapeAttr(e.crewId ?? '')}"
             data-entity-startAt="${escapeAttr(String(e.startAt))}"
             data-entity-endAt="${escapeAttr(String(e.endAt))}"
             data-entity-startAtLocal="${escapeAttr(startLocal)}"
             data-entity-endAtLocal="${escapeAttr(endLocal)}"
             data-entity-status="${escapeAttr(e.status)}"
             data-entity-notes="${escapeAttr(e.notes ?? '')}"
             data-entity-unassigned="${opts.inUnassigned ? '1' : '0'}"
             data-entity-recurring-rule-id="${escapeAttr(e.recurringRuleId ?? '')}"
             data-drag-source="1"
             draggable="true">
          <div class="entry-time">${before ? '← ' : '→ '}${escape(formatTime(e.startAt))}–${escape(formatTime(e.endAt))}</div>
          <div class="entry-building">${escape(e.buildingName)}</div>
        </div>`;
    }
    const top = Math.max(0, (e.startAt - viewableStart) / (60 * 1000));
    const bottom = Math.min(DAY_HOURS * 60, (e.endAt - viewableStart) / (60 * 1000));
    const height = Math.max(28, bottom - top - 2);
    const topPx = Math.round(top);
    const heightPx = Math.round(height);
    return `
      <div class="entry-card status-${e.status}${opts.highlightEntry && e.id === opts.highlightEntry ? ' highlight' : ''} ${opts.inUnassigned ? 'entry-card-unassigned' : ''}"
           style="top:${topPx}px;height:${heightPx}px;"
           data-entity-card="scheduleEntry" data-entity-id="${escapeAttr(e.id)}"
           data-entity-name="${escapeAttr(displayName)}"
           data-entity-buildingId="${escapeAttr(e.buildingId)}"
           data-entity-buildingName="${escapeAttr(e.buildingName)}"
           data-entity-crewUserId="${escapeAttr(e.crewUserId)}"
           data-entity-crewName="${escapeAttr(e.crewName)}"
           data-entity-crewId="${escapeAttr(e.crewId ?? '')}"
           data-entity-startAt="${escapeAttr(String(e.startAt))}"
           data-entity-endAt="${escapeAttr(String(e.endAt))}"
           data-entity-startAtLocal="${escapeAttr(startLocal)}"
           data-entity-endAtLocal="${escapeAttr(endLocal)}"
           data-entity-status="${escapeAttr(e.status)}"
           data-entity-notes="${escapeAttr(e.notes ?? '')}"
           data-entity-unassigned="${opts.inUnassigned ? '1' : '0'}"
           data-entity-recurring-rule-id="${escapeAttr(e.recurringRuleId ?? '')}"
           data-drag-source="1"
           draggable="true">
        <div class="entry-time">${escape(formatTime(e.startAt))}–${escape(formatTime(e.endAt))}</div>
        <div class="entry-building">${escape(e.buildingName)}</div>
        <div class="entry-pill" style="background:${pill.bg};color:${pill.fg};">${escape(pill.label)}</div>
        ${e.recurringRuleId
          ? `<a class="entry-recurring-badge" href="/app/team/recurring/${escapeAttr(e.recurringRuleId)}" title="View recurring series" data-recurring-badge-for="${escapeAttr(e.id)}" onclick="event.stopPropagation();">↻ Recurring</a>`
          : ''}
        <!-- v2 M3.5 Task #6 — photo-count badge. The dispatchRealtimeScript
             JS updates this in place on schedule_entry_photo_added / _removed
             events. Empty (display:none) until the first photo is added. -->
        <div class="entry-photo-badge zero" data-photo-badge-for="${escapeAttr(e.id)}" style="display:none">📷 0/0</div>
        <!-- v2 M3.5 Task #7 — GPS / clock-in badge. Green when the
                     crew member is clocked in (geofence_pass=1), yellow when
                     clocked in but the geofence didn't pass (soft warning),
                     red when GPS was denied (geofence_pass=null). Hidden by
                     default; the dispatchRealtimeScript bumps the badge in
                     place on crew_clock_in / crew_clock_out events. -->
                <div class="entry-clock-badge${clockInByUserMap.has(e.crewUserId) ? ' ' + (
                  clockInByUserMap.get(e.crewUserId)?.geofencePass === 1 ? '' :
                  clockInByUserMap.get(e.crewUserId)?.geofencePass === 0 ? ' soft' :
                  ' denied'
                ) : ''}" data-clock-badge-for="${escapeAttr(e.id)}"${clockInByUserMap.has(e.crewUserId) ? '' : ' style="display:none"'}>${clockInByUserMap.get(e.crewUserId) ? '🟢 Clocked in' : ''}</div>
                <!-- v2 M3.5 §1.7 Task #7 — Maps handoff (2026-08-20).
                     Per-card "Start route" button. Click → fetches
                     /api/schedule/route?crewUserId=...&date=YYYY-MM-DD
                     (the day's ordered stops + the device-appropriate URL),
                     then opens the URL. Hidden when the entry's crew has
                     no other stops for the day (single-job days → the
                     button is the same as tapping the address; we still
                     show it so the operator has a consistent surface).
                     The dispatchRealtimeScript's mapsButtonScript handler
                     wires the click (declared inline below). -->
                <button type="button" class="entry-maps-btn" data-maps-btn-for="${escapeAttr(e.id)}" data-crew-user-id="${escapeAttr(e.crewUserId)}" title="Open route in Maps">
                  🗺️ <span>Start route</span>
                </button>
              </div>`;
          };

  // v0.10.22 (2026-08-20) — crews-as-columns rendering.
  // The day view's column layout switches from per-member to
  // per-crew. The columns = one per crew + one unassigned column at
  // the front. Each crew column header shows the crew name (large)
  // + the member chips (small, lead first). The unassigned column is
  // a separate column (we're using Option A — unassigned becomes its
  // own column, not the previous swimlane-on-top shape).
  //
  // The dnd semantics: drop a card on a crew column → sets
  // e.crewId (preserves e.crewUserId). The drop target's
  // data-entity-crewId is the crew row id (the actual FK target).
  // The data-entity-crewUserId is the FIRST LEAD member's id
  // (used by the JS to seed the lead when the column has no
  // existing job for the day).
  //
  // When crewsForDay is not provided (legacy tests that don't wire
  // the new shape), we fall back to the per-member shape with a
  // synthesized entry per crew member — same as before.
  const useCrewsAsColumns = Array.isArray(crewsForDay) && crewsForDay.length > 0;

  // Group assigned entries by crewId (the new shape) or by
  // crewUserId (the legacy shape). The grid below picks the right
  // bucket.
  const entriesByCrewId = new Map<string, ScheduleEntry[]>();
  const entriesByCrewUserId = new Map<string, ScheduleEntry[]>();
  for (const e of assignedEntries) {
    if (e.crewId) {
      const list = entriesByCrewId.get(e.crewId) ?? [];
      list.push(e);
      entriesByCrewId.set(e.crewId, list);
    }
    const userList = entriesByCrewUserId.get(e.crewUserId) ?? [];
    userList.push(e);
    entriesByCrewUserId.set(e.crewUserId, userList);
  }

  // Helper: render the crew column header (crew name + size badge
  // + member chip row). The members are sorted by role (lead first)
  // then by name in the GET handler.
  const renderCrewColumnHeader = (crew: {
    id: string;
    name: string;
    color: string | null;
    sizeOverride: number;
    members: Array<{ id: string; name: string; role: 'lead' | 'member' }>;
  }): string => {
    const overCap = crew.members.length > 5;
    const sizeBadge = crew.sizeOverride === 1
      ? `<span class="dispatch-col-size-badge override" title="Size cap lifted — crew has > 5 members">${crew.members.length} (override)</span>`
      : `<span class="dispatch-col-size-badge" title="${crew.members.length} member${crew.members.length === 1 ? '' : 's'}${overCap ? ' (over cap)' : ''}">${crew.members.length}</span>`;
    const membersRow = crew.members.length === 0
      ? `<div class="dispatch-col-members-empty">No members yet</div>`
      : `<div class="dispatch-col-members">
          ${crew.members.map((m) => `<span class="dispatch-col-member-chip ${m.role === 'lead' ? 'is-lead' : ''}" title="${escapeAttr(m.name)} (${m.role})">${escape(m.name)}${m.role === 'lead' ? ' ★' : ''}</span>`).join('')}
        </div>`;
    const colorDot = crew.color
      ? `<span class="dispatch-col-color-dot" style="background:${escapeAttr(crew.color)};"></span>`
      : '';
    // Pick the lead user id (first 'lead' member, else first member)
    // for the dnd JS seed. May be empty for a crew with no members.
    const leadUserId = crew.members.find((m) => m.role === 'lead')?.id
      ?? crew.members[0]?.id
      ?? '';
    const leadName = crew.members.find((m) => m.role === 'lead')?.name
      ?? crew.members[0]?.name
      ?? '';
    return `
      <div class="dispatch-col-header">
        <div class="dispatch-col-header-top">
          ${colorDot}
          <span class="dispatch-col-header-name">${escape(crew.name)}</span>
          ${sizeBadge}
        </div>
        ${membersRow}
        <button type="button"
          class="dispatch-optimize-btn"
          data-optimize-crew="${escapeAttr(crew.id)}"
          data-optimize-crew-name="${escapeAttr(crew.name)}"
          data-optimize-date="${escapeAttr(isoDateUtc(dayMs))}"
          data-optimize-mode="preview"
          title="Preview the optimized order for this crew (modal preview + Apply/Discard)">Preview</button>
      </div>`;
  };

  // Helper: render the gap lines (travel-time gaps between
  // consecutive entries in the same column). Same logic as before,
  // factored out so both the legacy + new shape use it.
  const renderGapLines = (colEntries: ScheduleEntry[]): string => {
    const gapLines: Array<{ y: number; minutes: number }> = [];
    for (let gi = 1; gi < colEntries.length; gi++) {
      const prev = colEntries[gi - 1]!;
      const next = colEntries[gi]!;
      const prevEnd = Number(prev.endAt);
      const nextStart = Number(next.startAt);
      const gapMs = nextStart - prevEnd;
      if (gapMs > 0) {
        const gapMinutes = Math.round(gapMs / 60000);
        if (gapMinutes > 0) {
          const hour = new Date(prevEnd).getUTCHours();
          const minute = new Date(prevEnd).getUTCMinutes();
          const yPx = Math.max(0, (hour - 6) * 60 + minute);
          gapLines.push({ y: yPx, minutes: gapMinutes });
        }
      }
    }
    return gapLines
      .map((g) => `<div class="dispatch-gap-line" style="top:${g.y}px;" title="${g.minutes} min between jobs"></div>`)
      .join('');
  };

  // Render the column list. The unassigned column is FIRST (per
  // the user's Option A direction), then one column per crew.
  const columnEntries: Array<{
    kind: 'unassigned' | 'crew' | 'legacy-member';
    id: string;          // column id for the dnd data-entity-id
    name: string;        // column header name
    crewId: string | null; // null for unassigned + legacy-member
    crewUserId: string | null; // null for unassigned; the member's id for legacy
    headerHtml: string;
    bodyHtml: string;
  }> = [];

  if (useCrewsAsColumns) {
    // Unassigned column (front).
    const unassignedSorted = unassignedEntries.slice().sort((a, b) => a.startAt - b.startAt);
    columnEntries.push({
      kind: 'unassigned',
      id: 'unassigned',
      name: 'Unassigned',
      crewId: null,
      crewUserId: null,
      headerHtml: `
        <div class="dispatch-col-header dispatch-col-header-unassigned">
          <div class="dispatch-col-header-top">
            <span class="dispatch-col-header-name">Unassigned</span>
            <span class="dispatch-col-size-badge" title="${unassignedEntries.length} job${unassignedEntries.length === 1 ? '' : 's'} without a crew">${unassignedEntries.length}</span>
          </div>
          <div class="dispatch-col-hint">Drop a job onto a crew to assign</div>
        </div>`,
      bodyHtml: `${renderGapLines(unassignedSorted)}${unassignedSorted.length === 0 ? `<div class="dispatch-col-empty">No unassigned jobs</div>` : unassignedSorted.map((e) => renderEntryCard(e, { inUnassigned: true })).join('')}`,
    });

    // One column per crew.
    for (const crew of crewsForDay) {
      const colEntries = (entriesByCrewId.get(crew.id) ?? []).slice().sort((a, b) => a.startAt - b.startAt);
      const cards = colEntries.map((e) => renderEntryCard(e)).join('');
      const leadUserId = crew.members.find((m) => m.role === 'lead')?.id
        ?? crew.members[0]?.id
        ?? '';
      const leadName = crew.members.find((m) => m.role === 'lead')?.name
        ?? crew.members[0]?.name
        ?? '';
      columnEntries.push({
        kind: 'crew',
        id: crew.id,
        name: crew.name,
        crewId: crew.id,
        crewUserId: leadUserId || null,
        headerHtml: renderCrewColumnHeader(crew),
        bodyHtml: `${renderGapLines(colEntries)}${cards || `<div class="dispatch-col-empty">Drop a job here</div>`}`,
      });
    }
  } else {
    // Legacy per-member layout (backwards compat for tests that
    // don't wire crewsForDay). Synthesize a one-member "crew" per
    // member so the column HTML is reusable.
    for (const m of crewMembers) {
      const colEntries = (entriesByCrewUserId.get(m.id) ?? []).slice().sort((a, b) => a.startAt - b.startAt);
      const cards = colEntries.map((e) => renderEntryCard(e)).join('');
      columnEntries.push({
        kind: 'legacy-member',
        id: m.id,
        name: m.name,
        crewId: null,
        crewUserId: m.id,
        headerHtml: `
          <div class="dispatch-col-header">
            <span class="dispatch-col-header-name">${escape(m.name)}</span>
            <button type="button"
              class="dispatch-optimize-btn"
              data-optimize-crew="${escapeAttr(m.id)}"
              data-optimize-date="${escapeAttr(isoDateUtc(dayMs))}"
              data-optimize-mode="preview"
              title="Preview the optimized order for this crew (modal preview + Apply/Discard)">Preview</button>
          </div>`,
        bodyHtml: `${renderGapLines(colEntries)}${cards || `<div class="dispatch-col-empty">Drop a job here</div>`}`,
      });
    }
  }

  // Render the column list HTML. Each column carries the data-entity
  // attrs the dnd JS reads on drop.
  const crewColumns = columnEntries.map((col) => {
    const dataAttrs = col.kind === 'unassigned'
      ? `data-entity-id="unassigned" data-entity-crewId="" data-entity-crewUserId=""`
      : col.kind === 'crew'
      ? `data-entity-id="${escapeAttr(col.id)}" data-entity-crewId="${escapeAttr(col.id)}" data-entity-crewUserId="${escapeAttr(col.crewUserId ?? '')}"`
      : `data-entity-id="${escapeAttr(col.id)}" data-entity-crewId="" data-entity-crewUserId="${escapeAttr(col.crewUserId ?? '')}"`;
    return `
      <div class="dispatch-col dispatch-col-${col.kind}" ${dataAttrs} data-drop-target="1">
        ${col.headerHtml}
        <div class="dispatch-col-body">
          ${col.bodyHtml}
        </div>
      </div>`;
  }).join('');

  // Day header with date + prev/next/today + the week-view toggle.
  const isToday = dayStart.getTime() === startOfDayUtc(todayMs).getTime();
  const dayHeader = `
    <div class="day-nav">
      <a class="btn btn-ghost btn-icon" href="${basePath}?date=${isoDateUtc(prevDayMs)}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Previous day">‹</a>
      <div class="day-range">${escape(formatDayHeader(dayStart))}${isToday ? ' · <span class="day-today-inline">Today</span>' : ''}</div>
      <a class="btn btn-ghost btn-icon" href="${basePath}?date=${isoDateUtc(nextDayMs)}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Next day">›</a>
      <a class="btn btn-ghost btn-today" href="${basePath}${crewFilter ? `?crew=${escapeAttr(crewFilter)}` : ''}">Today</a>
      <a class="btn btn-ghost" href="${basePath}?view=week${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}">Week view</a>
      <button type="button" class="btn btn-ghost btn-icon-only" data-optimize-all="1" data-optimize-date="${escapeAttr(isoDateUtc(dayMs))}" title="Optimize every crew on this day (one-click)" aria-label="Optimize all crews">Optimize all</button>
    </div>
  `;

  // v0.10.22 (2026-08-20) — grid template uses the new
  // columnEntries length (unassigned + one per crew). The legacy
  // per-member layout synthesizes one column per crew member. The
  // unassigned column gets a slightly narrower min-width (140px)
  // so the crew columns stay readable when there are 5+ crews.
  const gridTemplateColumns = `64px ${columnEntries.map((col) =>
    col.kind === 'unassigned' ? 'minmax(140px, 0.7fr)' : 'minmax(180px, 1fr)'
  ).join(' ')}`;

  const body = `
    <div class="shell dispatch-shell">
      <div class="page-head" style="margin-bottom:16px;">
        <div>
          <span class="eyebrow">Team</span>
          <h1 style="margin-top:8px;">Dispatch</h1>
          <p class="page-sub">${dayEntries.length === 0 ? 'No jobs for this day.' : `${dayEntries.length} ${dayEntries.length === 1 ? 'job' : 'jobs'} ${isToday ? 'today' : 'scheduled'} · ${unassignedEntries.length === 0 ? 'all assigned' : `${unassignedEntries.length} unassigned`}.`}</p>
        </div>
        <div class="action-bar">
          <span class="realtime-status" data-state="connecting" aria-live="polite">○ Connecting…</span>
          <a class="btn btn-primary" href="${basePath}?date=${isoDateUtc(dayMs)}&new=1" data-entity-new="scheduleEntry">+ New entry</a>
        </div>
      </div>

      <div class="cream-section" style="margin-top:24px;">
        <div class="cream-card-sm" style="margin-bottom:16px;">
          <div class="filter-bar">
            ${dayHeader}
            ${crews.length > 0 ? `
            <form method="get" action="${basePath}" class="dispatch-crew-filter">
              <input type="hidden" name="date" value="${isoDateUtc(dayMs)}" />
              <label for="dispatch-crew-select" class="dispatch-crew-filter-label">Filter by crew</label>
              <select id="dispatch-crew-select" name="crew" class="dispatch-crew-select" onchange="this.form.submit()">
                <option value="">All crews</option>
                ${crews.map((c) => `<option value="${escapeAttr(c.id)}"${c.id === crewFilter ? ' selected' : ''}>${escape(c.name)}</option>`).join('')}
              </select>
              ${crewFilter ? `<a class="dispatch-crew-clear" href="${basePath}?date=${isoDateUtc(dayMs)}">Clear</a>` : ''}
            </form>
            ` : ''}
          </div>
        </div>

        <div class="cream-card dispatch-day-card">
          ${columnEntries.length === 0 ? `
            <div style="padding:32px;text-align:center;color: #4a4458;">
              No crews yet. <a href="/app/team/roster?invite=1" style="color:var(--primary);text-decoration:underline;">Invite your first crew member →</a>
            </div>
          ` : `
            <div class="dispatch-day-grid" style="grid-template-columns:${escapeAttr(gridTemplateColumns)};">
              <div class="dispatch-hour-col">
                <div class="dispatch-hour-col-spacer"></div>
                ${hourLabels.join('')}
              </div>
              ${crewColumns}
              ${nowVisible ? `<div class="dispatch-now-line" style="top:${nowOffsetPx}px;"><span class="dispatch-now-line-label">Now · ${escape(formatTime(nowMs))}</span></div>` : ''}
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
      defaultStartMs: dayMs,
      orgFeatures,
    }))}

    <style>
      .dispatch-shell { max-width: 1600px; margin: 0 auto; }
      .filter-bar { margin-bottom: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .dispatch-day-card { padding: 0; overflow: hidden; }
      .day-nav { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .day-range { font-size: 16px; font-weight: 500; min-width: 180px; text-align: center; color: var(--ink); }
      .day-today-inline { font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; background: var(--primary); color: #fff; padding: 3px 10px; border-radius: 999px; vertical-align: middle; margin-left: 6px; }
      .btn-icon { width: 36px; height: 36px; padding: 0; display: inline-flex; align-items: center; justify-content: center; font-size: 18px; line-height: 1; border-radius: 8px; }
      .btn-today { font-size: 13px; }
      .dispatch-crew-filter { display: flex; align-items: center; gap: 8px; margin: 0; }
      .dispatch-crew-filter-label { font-size: 12px; font-weight: 500; color: var(--ink-soft, #5e5469); text-transform: uppercase; letter-spacing: 0.06em; }
      .dispatch-crew-select { font-family: inherit; font-size: 13px; padding: 7px 12px; border-radius: 8px; border: 1px solid rgba(102, 51, 153, 0.30); background: var(--paper, #F5EFE6); color: var(--ink, #241538); cursor: pointer; }
      .dispatch-crew-select:focus { outline: none; border-color: var(--primary, #663399); box-shadow: 0 0 0 3px rgba(102, 51, 153, 0.15); }
      .dispatch-crew-clear { font-size: 12px; color: var(--ink-soft, #5e5469); text-decoration: underline; }

      /* v0.10.22 (2026-08-20) — Unassigned column styling. The
         unassigned column lives at the FRONT of the dispatch grid
         (replacing the old top-row swimlane). The header has a
         different background (warm orange) to distinguish it from
         the crew columns. The cards inside are dashed-bordered
         (the entry-card-unassigned class). */
      .dispatch-col-unassigned { background: rgba(199, 90, 60, 0.04); }
      .dispatch-col-header-unassigned { background: rgba(199, 90, 60, 0.10); color: #6b0000; }
      .dispatch-col-header-unassigned .dispatch-col-header-name { color: #6b0000; }
      .dispatch-col-hint { font-size: 10px; font-weight: 400; color: #6b0000; opacity: 0.7; margin-top: 2px; text-transform: none; letter-spacing: 0.02em; }
      .dispatch-col-unassigned.drag-over { background: rgba(199, 90, 60, 0.14); outline: 2px dashed #c75a3c; outline-offset: -4px; }

      /* Day grid — 1 hour-column + N day columns (unassigned + crew). */
      .dispatch-day-grid { display: grid; position: relative; }
      .dispatch-hour-col { display: flex; flex-direction: column; border-right: 1px solid rgba(0, 0, 0, 0.06); }
      .dispatch-hour-col-spacer { height: 56px; background: rgba(102, 51, 153, 0.05); border-bottom: 1px solid rgba(0, 0, 0, 0.10); }
      .dispatch-hour-label { height: 60px; padding: 4px 8px; font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; color: #5a2ca0; border-bottom: 1px solid rgba(0, 0, 0, 0.04); text-align: right; }

      .dispatch-col { display: flex; flex-direction: column; border-right: 1px solid rgba(0, 0, 0, 0.06); min-height: 1000px; }
      .dispatch-col:last-child { border-right: 0; }
      /* v0.10.22 (2026-08-20) — the column header is taller now
         (56px vs the old 40px) to fit the new top row (color dot +
         crew name + size badge) + the members chip row. The
         .dispatch-hour-col-spacer above is the same height so the
         hour labels align with the column body. */
      .dispatch-col-header { height: 56px; padding: 8px 10px; background: rgba(102, 51, 153, 0.05); border-bottom: 1px solid rgba(0, 0, 0, 0.10); font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #5a2ca0; display: flex; flex-direction: column; gap: 4px; position: relative; }
      .dispatch-col-header-top { display: flex; align-items: center; gap: 6px; }
      .dispatch-col-header-name { flex: 1; text-align: left; overflow: hidden; text-overflow: ellipsis; font-size: 12px; font-weight: 700; }
      .dispatch-col-size-badge { font-family: 'JetBrains Mono', monospace; font-size: 9px; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: rgba(102, 51, 153, 0.15); color: #4a2e8c; letter-spacing: 0.04em; }
      .dispatch-col-size-badge.override { background: rgba(232, 184, 71, 0.30); color: #7A5C0F; }
      .dispatch-col-color-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; flex: 0 0 auto; }
      .dispatch-col-members { display: flex; flex-wrap: wrap; gap: 3px; line-height: 1; }
      .dispatch-col-member-chip { font-family: 'JetBrains Mono', monospace; font-size: 9px; font-weight: 500; padding: 2px 6px; border-radius: 999px; background: rgba(102, 51, 153, 0.10); color: #4a2e8c; letter-spacing: 0.02em; text-transform: none; }
      .dispatch-col-member-chip.is-lead { background: rgba(102, 51, 153, 0.85); color: #fff; font-weight: 600; }
      .dispatch-col-members-empty { font-family: 'JetBrains Mono', monospace; font-size: 9px; font-weight: 400; color: rgba(74, 46, 140, 0.6); text-transform: none; letter-spacing: 0.02em; opacity: 0.7; }
      .dispatch-col-header .dispatch-optimize-btn { position: absolute; top: 4px; right: 4px; padding: 2px 6px; font-size: 9px; }
      .dispatch-optimize-btn { font-family: inherit; font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding: 4px 8px; border-radius: 6px; border: 1px solid rgba(102, 51, 153, 0.30); background: rgba(102, 51, 153, 0.08); color: #5a2ca0; cursor: pointer; transition: background 0.12s, transform 0.06s; }
      .dispatch-optimize-btn:hover { background: rgba(102, 51, 153, 0.18); }
      .dispatch-optimize-btn:active { transform: scale(0.97); }
      .dispatch-optimize-btn[data-working="1"] { opacity: 0.6; pointer-events: none; }
      /* v2 M3.5 (2026-08-20) — undo banner. Fixed bottom-center,
         30s auto-dismiss. The Undo button calls /optimize/revert
         + reload. The banner is keyboard-accessible (Esc dismisses
         → reload). */
      .dispatch-undo-toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); background: var(--primary, #663399); color: #fff; padding: 12px 18px; border-radius: 999px; box-shadow: 0 8px 24px rgba(0,0,0,0.18); display: flex; align-items: center; gap: 14px; font-size: 14px; font-weight: 500; z-index: 9999; }
      .dispatch-undo-toast-msg { white-space: nowrap; }
      .dispatch-undo-toast-btn { font-family: inherit; font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding: 6px 12px; border-radius: 999px; border: 0; background: rgba(255,255,255,0.20); color: #fff; cursor: pointer; }
      .dispatch-undo-toast-btn:hover { background: rgba(255,255,255,0.30); }
      .dispatch-undo-toast-btn:disabled { opacity: 0.6; cursor: not-allowed; }
      /* v2 M3.5 §12.4 (2026-08-20) — preview modal. The modal is the
         §12.4 polish surface for the Optimize button: the operator
         sees the proposed schedule + savings estimate + Apply/Discard
         before committing. ESC closes; click-outside closes; the
         Apply button commits via /optimize. */
      .dispatch-preview-modal-wrap { position: fixed; inset: 0; background: rgba(36, 21, 56, 0.55); display: flex; align-items: center; justify-content: center; z-index: 9998; padding: 24px; }
      .dispatch-preview-modal { background: var(--paper, #F5EFE6); border-radius: 14px; max-width: 720px; width: 100%; max-height: 80vh; overflow: hidden; display: flex; flex-direction: column; box-shadow: 0 20px 60px rgba(0,0,0,0.30); }
      .dispatch-preview-modal-head { display: flex; align-items: center; justify-content: space-between; padding: 18px 22px; border-bottom: 1px solid rgba(36,21,56,0.10); }
      .dispatch-preview-modal-head h2 { margin: 0; font-size: 18px; font-weight: 700; color: var(--ink, #241538); }
      .dispatch-preview-modal-close { font-size: 22px; line-height: 1; width: 32px; height: 32px; border: 0; background: transparent; cursor: pointer; color: var(--ink, #241538); border-radius: 6px; }
      .dispatch-preview-modal-close:hover { background: rgba(36,21,56,0.08); }
      .dispatch-preview-modal-body { padding: 18px 22px; overflow-y: auto; flex: 1; color: var(--ink, #241538); font-size: 13px; }
      .dispatch-preview-modal-body .preview-loading { color: var(--ink-3, #38234f); font-style: italic; }
      .dispatch-preview-modal-body .preview-section { margin-bottom: 22px; }
      .dispatch-preview-modal-body .preview-section:last-child { margin-bottom: 0; }
      .dispatch-preview-modal-body .preview-section h3 { margin: 0 0 8px; font-size: 15px; font-weight: 700; color: var(--ink, #241538); }
      .dispatch-preview-modal-body .preview-msg { margin: 0 0 10px; color: var(--ink-2, #2e1a45); }
      .dispatch-preview-modal-body .preview-error-msg { color: #c0392b; }
      .dispatch-preview-modal-body .preview-error-code { font-family: 'JetBrains Mono', monospace; font-size: 11px; opacity: 0.7; }
      .dispatch-preview-modal-body .preview-section.preview-error { padding: 10px 12px; border-radius: 8px; background: rgba(199, 90, 60, 0.08); border: 1px solid rgba(199, 90, 60, 0.20); }
      .dispatch-preview-modal-body .preview-table { width: 100%; border-collapse: collapse; font-size: 12px; }
      .dispatch-preview-modal-body .preview-table th { text-align: left; padding: 6px 8px; border-bottom: 1px solid rgba(36,21,56,0.15); font-weight: 600; color: var(--ink-3, #38234f); text-transform: uppercase; letter-spacing: 0.05em; font-size: 10px; }
      .dispatch-preview-modal-body .preview-table td { padding: 8px; border-bottom: 1px solid rgba(36,21,56,0.06); }
      .dispatch-preview-modal-body .preview-order { font-weight: 600; width: 32px; color: var(--ink-2, #2e1a45); }
      .dispatch-preview-modal-body .preview-building { font-weight: 500; }
      .dispatch-preview-modal-body .preview-time { font-family: 'JetBrains Mono', monospace; font-size: 11px; color: var(--ink-3, #38234f); white-space: nowrap; }
      .dispatch-preview-modal-body .preview-delta { text-align: right; font-family: 'JetBrains Mono', monospace; font-size: 11px; padding-left: 12px; white-space: nowrap; }
      .dispatch-preview-modal-body .preview-delta-pos { color: #6fbf73; }
      .dispatch-preview-modal-body .preview-delta-neg { color: #c0392b; }
      .dispatch-preview-modal-body .preview-delta-zero { color: rgba(36,21,56,0.40); }
      .dispatch-preview-modal-foot { display: flex; justify-content: flex-end; gap: 10px; padding: 14px 22px; border-top: 1px solid rgba(36,21,56,0.10); }
      .dispatch-preview-modal-foot button { font-family: inherit; font-size: 13px; font-weight: 600; padding: 8px 16px; border-radius: 8px; cursor: pointer; border: 0; }
      .dispatch-preview-modal-foot .dispatch-preview-modal-discard { background: transparent; color: var(--ink, #241538); border: 1px solid rgba(36,21,56,0.20); }
      .dispatch-preview-modal-foot .dispatch-preview-modal-discard:hover { background: rgba(36,21,56,0.05); }
      .dispatch-preview-modal-foot .dispatch-preview-modal-apply { background: var(--primary, #663399); color: #fff; }
      .dispatch-preview-modal-foot .dispatch-preview-modal-apply:hover { background: var(--primary-deep, #4F2670); }
      .dispatch-preview-modal-foot .dispatch-preview-modal-apply:disabled { opacity: 0.5; cursor: not-allowed; }
      .dispatch-col-body { flex: 1; position: relative; }
      .dispatch-col-body .entry-card { position: absolute; left: 4px; right: 4px; }
      .dispatch-col-empty { position: absolute; top: 12px; left: 0; right: 0; text-align: center; color: #6b548a; font-size: 12px; font-style: italic; pointer-events: none; }
      /* M3.5 (M3.5-FIELD-OPS.md §1.2 + Q9) — travel-time gap line.
         Drawn between consecutive entries in the same crew column.
         2px tall, lavender, with a tooltip on hover showing the
         exact minutes. The renderer sets the top: <y>px style
         based on the previous entry's endAt (see the gapLines
         computation in the staff column rendering). */
      .dispatch-gap-line { position: absolute; left: 8px; right: 8px; height: 2px; background: rgba(167, 139, 250, 0.55); border-radius: 1px; z-index: 1; pointer-events: auto; cursor: help; }
      .dispatch-col.drag-over .dispatch-col-body { background: rgba(167, 139, 250, 0.10); }
      .dispatch-col.drag-over .dispatch-col-empty { color: var(--primary); font-weight: 500; }

      /* "Now" indicator — a thin horizontal line across the day
         grid at the current time. Shown only when today is the
         selected day. */
      .dispatch-now-line { position: absolute; left: 64px; right: 0; height: 0; border-top: 2px solid var(--primary); z-index: 2; pointer-events: none; }
      .dispatch-now-line-label { position: absolute; right: 8px; top: -10px; background: var(--primary); color: #fff; font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 10px; font-weight: 600; letter-spacing: 0.10em; text-transform: uppercase; padding: 2px 8px; border-radius: 999px; }

      /* Entry card — absolutely positioned inside the crew column. */
      .entry-card {
        display: block;
        background: #fff;
        border: 1px solid rgba(0, 0, 0, 0.10);
        border-radius: 8px;
        padding: 6px 8px;
        text-decoration: none;
        color: var(--ink);
        overflow: hidden;
        cursor: grab;
        transition: background 150ms ease, border-color 150ms ease, transform 150ms ease, box-shadow 150ms ease;
        z-index: 1;
      }
      .entry-card:hover { background: rgba(167, 139, 250, 0.10); border-color: var(--primary); transform: translateY(-1px); box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08); }
      .entry-card:active { cursor: grabbing; }
      .entry-card.dragging { opacity: 0.4; }
      .entry-card.status-cancelled .entry-time,
      .entry-card.status-cancelled .entry-building,
      .entry-card.status-cancelled .entry-crew,
      .entry-card.status-cancelled .entry-pill { text-decoration: line-through; }
      .entry-card.status-cancelled .entry-card-status { text-decoration: none; }
      .entry-card.status-completed { background: rgba(111, 191, 115, 0.10); }
      .entry-card.entry-card-unassigned { position: relative; left: 0; right: 0; top: 0; height: auto; background: rgba(255, 255, 255, 0.85); border-color: rgba(199, 90, 60, 0.40); border-style: dashed; }
      .entry-card.entry-card-unassigned:hover { background: #fff; }
      .entry-card.entry-card-clipped { position: relative; left: 0; right: 0; top: 0; height: auto; background: rgba(0, 0, 0, 0.04); border-style: dashed; font-size: 11px; padding: 4px 6px; }
      .entry-time { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 10px; color: #4a4458; margin-bottom: 2px; }
      .entry-building { font-size: 12px; font-weight: 500; margin-bottom: 2px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .entry-pill { display: inline-block; font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 9px; font-weight: 500; letter-spacing: 0.10em; text-transform: uppercase; padding: 1px 6px; border-radius: 999px; }

      /* ---- Schedule entry popup bits (shared) ---- */
      .schedule-entry-popup-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; padding-bottom: 14px; border-bottom: 1px solid rgba(0, 0, 0, 0.08); }
      .schedule-entry-popup-when { font-family: 'Fraunces', Georgia, serif; font-size: 18px; font-weight: 500; color: var(--ink); letter-spacing: -0.01em; }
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
      .schedule-entry-popup-meta { font-size: 12px; color: #4a4458; }
      /* v2 M3.5 §1.7 Task #7 — Maps handoff link in the entry
         popup header. Lives next to the status pill. */
      .schedule-entry-popup-maps-link {
        font-size: 12px;
        color: var(--accent, #4a4458);
        text-decoration: none;
        padding: 2px 8px;
        border-radius: 6px;
        border: 1px solid var(--rule, #c8c1d6);
        background: rgba(255,255,255,0.5);
      }
      .schedule-entry-popup-maps-link:hover { background: rgba(255,255,255,0.9); }
      .schedule-entry-popup-maps-link[hidden] { display: none; }

      /* v2 M3.5 §12.3 / Task #12 (shipped 2026-08-20) — Recurrence
         picker UI. Sits inside the create-mode form, hidden by
         default (the operator flips the "Repeat weekly" toggle
         to reveal it). The day strip + weeks input + toggle
         button styling. */
      .recurring-toggle { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; cursor: pointer; }
      .recurring-toggle-label { font-weight: 500; }
      .recurring-options { margin-top: 10px; padding: 10px 12px; border-radius: 8px; background: rgba(102, 51, 153, 0.04); border: 1px solid rgba(102, 51, 153, 0.12); display: flex; flex-direction: column; gap: 10px; }
      .recurring-options[hidden] { display: none; }
      .recurring-days { display: flex; gap: 6px; flex-wrap: wrap; }
      .recurring-day-btn {
        font-family: inherit; font-size: 12px; font-weight: 600;
        padding: 6px 10px; min-width: 44px;
        border-radius: 8px;
        border: 1px solid var(--rule, #c8c1d6);
        background: #ffffff; color: var(--ink-2, #4a4458);
        cursor: pointer;
        transition: background 100ms ease, border-color 100ms ease;
      }
      .recurring-day-btn:hover { border-color: rgba(102, 51, 153, 0.4); }
      .recurring-day-btn.is-on,
      .recurring-day-btn[aria-pressed="true"] {
        background: rgba(102, 51, 153, 0.85);
        color: #ffffff;
        border-color: rgba(102, 51, 153, 1);
      }
      .recurring-weeks { display: flex; align-items: center; gap: 8px; }
      .recurring-weeks-input { width: 64px; }
      .recurring-help { font-size: 12px; color: var(--ink-3, #6a607a); }

      /* v2 M3.5 §12.3 / Task #12 (shipped 2026-08-20) — Recurring
         badge on the entry card. Anchored top-right (under the
         clock-in badge). Pure <a> → right-click + middle-click
         work to open the series detail in a new tab. The
         onclick stopPropagation prevents the entry-card's
         click-to-open-popup handler from firing. */
      .entry-recurring-badge {
        position: absolute;
        top: 4px;
        right: 4px;
        font-family: 'JetBrains Mono', monospace;
        font-size: 9px;
        font-weight: 700;
        padding: 2px 6px;
        border-radius: 999px;
        background: rgba(102, 51, 153, 0.18);
        color: #4a2e8c;
        text-decoration: none;
        line-height: 1;
        z-index: 1;
      }
      .entry-recurring-badge:hover { background: rgba(102, 51, 153, 0.32); color: #2a1854; }

      /* v2 M3.5 Task #6 (2026-08-20) — before/after photos section.
         The popup renders a thumbnail grid per kind (before /
         after), with capture buttons + a soft warning when the
         org has photos_required enabled. */
      .schedule-entry-photos { display: flex; flex-direction: column; gap: 14px; margin-top: 4px; }
      .schedule-entry-photos-section { padding: 10px 12px; border-radius: 8px; background: rgba(36,21,56,0.03); border: 1px solid rgba(36,21,56,0.08); }
      .schedule-entry-photos-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
      .schedule-entry-photos-label { font-size: 12px; font-weight: 600; color: var(--ink-2); text-transform: uppercase; letter-spacing: 0.05em; }
      .schedule-entry-photos-count { font-family: 'JetBrains Mono', monospace; font-size: 11px; color: var(--ink-3); padding: 2px 8px; border-radius: 999px; background: rgba(111,191,115,0.15); }
      .schedule-entry-photos-count.required-short { background: rgba(199,90,60,0.20); color: #c0392b; }
      .schedule-entry-photos-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(80px, 1fr)); gap: 6px; min-height: 80px; padding: 4px; background: rgba(255,255,255,0.5); border-radius: 6px; }
      .schedule-entry-photo-tile { position: relative; aspect-ratio: 1; border-radius: 6px; overflow: hidden; background: rgba(36,21,56,0.08); display: flex; align-items: center; justify-content: center; font-size: 10px; color: var(--ink-3); }
      .schedule-entry-photo-tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .schedule-entry-photo-tile.pending { background: rgba(167,139,250,0.20); animation: pulse 1.4s ease-in-out infinite; }
      .schedule-entry-photo-tile.failed { background: rgba(199,90,60,0.20); color: #c0392b; }
      @keyframes pulse { 0%, 100% { opacity: 0.5; } 50% { opacity: 1; } }
      .schedule-entry-photo-delete { position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; padding: 0; line-height: 1; font-size: 16px; border: 0; border-radius: 50%; background: rgba(0,0,0,0.7); color: #fff; cursor: pointer; opacity: 0; transition: opacity 0.12s; }
      .schedule-entry-photo-tile:hover .schedule-entry-photo-delete { opacity: 1; }
      .schedule-entry-photos-actions { display: flex; gap: 6px; margin-top: 8px; }
      .schedule-entry-photos-actions .btn-sm { font-size: 11px; padding: 4px 10px; }
      .schedule-entry-photos-warning { padding: 8px 10px; border-radius: 6px; background: rgba(232,184,71,0.20); border: 1px solid rgba(232,184,71,0.45); color: #7A5C0F; font-size: 12px; }

      /* v2 M3.5 Task #6 — lightbox (full-size photo viewer). */
      .photo-lightbox-wrap { position: fixed; inset: 0; background: rgba(36,21,56,0.92); display: flex; align-items: center; justify-content: center; z-index: 9999; padding: 24px; }
      .photo-lightbox { position: relative; max-width: 90vw; max-height: 90vh; display: flex; flex-direction: column; align-items: center; gap: 12px; }
      .photo-lightbox-img { max-width: 90vw; max-height: 70vh; object-fit: contain; border-radius: 8px; background: #000; }
      .photo-lightbox-close, .photo-lightbox-prev, .photo-lightbox-next { position: absolute; top: -8px; background: rgba(255,255,255,0.15); color: #fff; border: 0; width: 36px; height: 36px; border-radius: 50%; cursor: pointer; font-size: 18px; }
      .photo-lightbox-close { right: -8px; }
      .photo-lightbox-prev { left: -50px; top: 50%; transform: translateY(-50%); }
      .photo-lightbox-next { right: -50px; top: 50%; transform: translateY(-50%); }
      .photo-lightbox-meta { color: rgba(255,255,255,0.85); font-size: 12px; }
      .photo-lightbox-delete { margin-top: 8px; }

      /* v2 M3.5 Task #6 — camera capture modal. */
      .photo-camera-wrap { position: fixed; inset: 0; background: rgba(36,21,56,0.92); display: flex; align-items: center; justify-content: center; z-index: 9999; padding: 24px; }
      .photo-camera { background: #000; border-radius: 12px; overflow: hidden; max-width: 90vw; }
      .photo-camera video { width: 100%; max-width: 640px; height: auto; display: block; }
      .photo-camera-actions { display: flex; gap: 10px; padding: 12px; justify-content: center; }
      .photo-camera-actions .btn { background: rgba(255,255,255,0.95); color: #000; }

      /* v2 M3.5 Task #6 — dispatch board photo-count badge. The
         card renders the badge in the top-right corner when at
         least one photo exists; the JS updates the count on
         realtime events. */
      .entry-photo-badge { position: absolute; top: 4px; right: 4px; font-family: 'JetBrains Mono', monospace; font-size: 9px; font-weight: 700; padding: 2px 6px; border-radius: 999px; background: rgba(111,191,115,0.20); color: #1f5a2a; line-height: 1; pointer-events: none; }
      .entry-photo-badge.zero { background: rgba(0,0,0,0.10); color: #4a4458; }
      .entry-photo-badge.short { background: rgba(232,184,71,0.30); color: #7A5C0F; }
      .entry-photo-badge.missing { background: rgba(199,90,60,0.30); color: #c0392b; }

      /* v2 M3.5 Task #7 (2026-08-20) — per-card GPS / clock-in badge.
         The badge is server-rendered for entries whose assigned crew
         member is currently clocked in (per the clockInByUserMap).
         The dispatchRealtimeScript flips the badge in place on
         crew_clock_in / crew_clock_out events. */
      .entry-clock-badge { position: absolute; top: 4px; left: 4px; font-family: 'JetBrains Mono', monospace; font-size: 9px; font-weight: 700; padding: 2px 6px; border-radius: 999px; background: rgba(111,191,115,0.30); color: #1f5a2a; line-height: 1; pointer-events: none; }
      .entry-clock-badge.soft { background: rgba(232,184,71,0.30); color: #7A5C0F; }
      .entry-clock-badge.denied { background: rgba(199,90,60,0.30); color: #c0392b; }
      /* v2 M3.5 §1.7 Task #7 — Maps handoff button (2026-08-20).
         Anchored bottom-right of the entry card; the icon + label
         stay readable on the lavender "Scheduled" pill background. */
      .entry-maps-btn {
        position: absolute;
        right: 6px;
        bottom: 4px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-family: inherit;
        font-size: 10px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 6px;
        border: 1px solid #c8c1d6;
        background: rgba(255,255,255,0.92);
        color: #1f1530;
        cursor: pointer;
        line-height: 1;
      }
      .entry-maps-btn:hover { background: #ffffff; }
      .entry-maps-btn:disabled { opacity: 0.5; cursor: progress; }
    </style>

    ${schedulePopupScript()}
    ${schedulePopupPageScript({ targetPath: basePath })}
    <script>window.__scheduleStatusPill = ${JSON.stringify(SCHEDULE_STATUS_PILL)};</script>
    <script>window.__scheduleDate = ${JSON.stringify(isoDateUtc(dayMs))};</script>
    ${dispatchRealtimeScript()}
    ${dispatchDragDropScript()}
    ${mapsButtonScript()}
  `;

  return renderShell({
    title: `Schedule · ${org.name}`,
    body,
    env: 'signed-in',
    user,
    currentPath,
    // Per the 2026-08-20 fix: pass the query string through so
    // renderTopbarV3 can read ?view=day to light Team > Dispatch
    // (vs Customers > Schedule on the week view).
    currentQuery,
    orgs,
    trial,
  });
}

// -----------------------------------------------------------------------------
// Week view — the customer-side weekly summary (M3.5 task 5 / 2026-08-20 fix)
// -----------------------------------------------------------------------------

function renderWeekView(opts: {
  user: SessionUser;
  org: { id: string; name: string; role: Role };
  orgs: OrgSummary[];
  currentPath: string;
  /**
   * Per the 2026-08-20 fix: passed through to renderShell →
   * renderTopbarV3 so the active-subtab logic can read ?view= to
   * pick Customers > Schedule (week) vs Team > Dispatch (day) on
   * /app/schedule. The week view itself doesn't read this (the
   * rendering is path-agnostic); only the topbar does.
   */
  currentQuery?: string;
  basePath: string;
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
  weeks: number;
  highlightEntry: string | null;
  trial?: import('../lib/page').TrialState;
  /** v2 M3.5 Task #6 — org features for the popup's photos-required
   *  soft warning. Read once by the GET handler + passed through. */
  /** v2 M3.5 Task #6 — org features for the popup's photos-required
   *  soft warning. Read once by the GET handler + passed through. */
  orgFeatures?: import('../lib/org-features').OrgFeatures;
  /** v2 M3.5 Task #7 — per-card GPS badge state. Map keyed by
   *  crew user id; the renderEntryCard lookups by e.crewUserId. */
  clockedInByUser?: Array<{
    userId: string;
    timeEntryId: string;
    buildingId: string | null;
    buildingName: string | null;
    geofencePass: number | null;
    clockInAt: number;
  }>;
}): string {
  const {
    user, org, orgs, currentPath, currentQuery = '', basePath,
    weekStart, weekEnd, prevWeekStart, nextWeekStart, todayMs,
    entries, buildings, crewMembers, crewFilter, fromQuery, weeks, highlightEntry, trial,
    orgFeatures,
    clockedInByUser = [],
  } = opts;

  // Per the 2026-08-20 fix: the V3 week view is CUSTOMER-GROUPED
  // (columns = days, cells = stacked entry cards). NO crew columns.
  // The crew is shown per-card on the entry itself (text label only;
  // crew *assignment* is the day-view's job). The drag-and-drop is
  // across day-columns: drop a card on another day → PATCH the
  // entry's startAt (preserves duration). Server enforces overlap
  // (409 → revert + toast).
  // (Note: the `crews` prop is intentionally unused on the week view —
  // week shows customer visits, day view shows crew assignment. The
  // unused prop is preserved in the opts signature for future-proofing
  // the caller; it would be type-checked as a compile warning if we
  // opted into noUnusedParameters.)
  // `crews` unused by design (week = customer; day = crew dispatch).

  // Group entries by day (UTC).
  const days: Array<{ date: Date; entries: ScheduleEntry[] }> = [];
  for (let i = 0; i < weeks * 7; i++) {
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

  // v2 M3.5 Task #7 — per-card GPS badge lookup for the week view.
  // Build the userId → clock-in map (same shape as renderDayView's
  // map; the data came from the GET handler's pre-aggregated query).
  const clockInByUserMap = new Map<string, {
    timeEntryId: string;
    buildingId: string | null;
    buildingName: string | null;
    geofencePass: number | null;
    clockInAt: number;
  }>();
  for (const t of clockedInByUser ?? []) {
    clockInByUserMap.set(t.userId, {
      timeEntryId: t.timeEntryId,
      buildingId: t.buildingId,
      buildingName: t.buildingName,
      geofencePass: t.geofencePass,
      clockInAt: t.clockInAt,
    });
  }

  const crewOptions = [
    `<option value="">All crew</option>`,
    ...crewMembers.map(
      (c) => `<option value="${escapeAttr(c.id)}" ${c.id === crewFilter ? 'selected' : ''}>${escape(c.name)}</option>`
    ),
  ].join('');

  const dayColumns = days.map(({ date, entries: dayEntries }) => {
    const isToday = date.getTime() === todayStart.getTime();
    const cards = dayEntries.length === 0
      ? `<div class="week-day-empty">No jobs</div>`
      : dayEntries.map((e) => {
          const pill = SCHEDULE_STATUS_PILL[e.status] ?? SCHEDULE_STATUS_PILL.scheduled!;
          const displayName = `${e.buildingName} \u00b7 ${formatTime(e.startAt)}`;
          const startLocal = formatDateTimeLocal(e.startAt);
          const endLocal = formatDateTimeLocal(e.endAt);
          return `
            <div class="week-entry-card status-${e.status}${highlightEntry && e.id === highlightEntry ? ' highlight' : ''}" data-entity-card="scheduleEntry" data-entity-id="${escapeAttr(e.id)}"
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
                 data-entity-notes="${escapeAttr(e.notes ?? '')}"
                 draggable="true" data-drag-source="1">
              <div class="entry-time">${escape(formatTime(e.startAt))}\u2013${escape(formatTime(e.endAt))}</div>
              <div class="entry-building">${escape(e.buildingName)}</div>
              <div class="entry-crew">${escape(e.crewName)}</div>
              <div class="entry-pill" style="background:${pill.bg};color:${pill.fg};">${escape(pill.label)}</div>
              <div class="entry-clock-badge${clockInByUserMap.has(e.crewUserId) ? ' ' + (
                clockInByUserMap.get(e.crewUserId)?.geofencePass === 1 ? '' :
                clockInByUserMap.get(e.crewUserId)?.geofencePass === 0 ? ' soft' :
                ' denied'
              ) : ''}" data-clock-badge-for="${escapeAttr(e.id)}"${clockInByUserMap.has(e.crewUserId) ? '' : ' style="display:none"'}>${clockInByUserMap.has(e.crewUserId) ? '🟢' : ''}</div>
            </div>`;
        }).join('');
    return `
      <div class="week-day-column ${isToday ? 'week-day-today' : ''}" data-entity-week-day="${escapeAttr(isoDateUtc(date.getTime()))}" data-drop-target="1" data-day-ms="${date.getTime()}">
        <div class="week-day-header">
          <a class="week-day-header-link" href="${basePath}?view=day&date=${escapeAttr(isoDateUtc(date.getTime()))}" data-week-day-link="${escapeAttr(isoDateUtc(date.getTime()))}" title="Open ${escape(DAY_NAMES[date.getUTCDay()]!)} ${date.getUTCDate()} dispatch view">
            <div class="week-day-header-inner">
              <div class="week-day-name">${escape(DAY_NAMES[date.getUTCDay()]!)}</div>
              <div class="week-day-date">${date.getUTCDate()}</div>
              ${isToday ? '<div class="week-day-today-badge">Today</div>' : ''}
            </div>
          </a>
        </div>
        <div class="week-day-entries">${cards}</div>
      </div>`;
  }).join('');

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
              <a class="btn btn-ghost btn-icon" href="${basePath}?from=${prevWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}&weeks=${weeks}" aria-label="Previous week">\u2039</a>
              <div class="week-range">${escape(formatWeekRange(weekStart, weekEnd))}</div>
              <a class="btn btn-ghost btn-icon" href="${basePath}?from=${nextWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}&weeks=${weeks}" aria-label="Next week">\u203a</a>
              <a class="btn btn-ghost btn-today" href="${basePath}${crewFilter ? `?crew=${escapeAttr(crewFilter)}` : ''}&weeks=${weeks}">Today</a>
              <select class="form-select weeks-select" id="weeks-select" name="weeks" aria-label="Window size"
                onchange="window.location='${basePath}?from=${weekStart.getTime()}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}&weeks=' + encodeURIComponent(this.value)">
                <option value="1"${weeks === 1 ? ' selected' : ''}>1 week</option>
                <option value="2"${weeks === 2 ? ' selected' : ''}>2 weeks</option>
                <option value="3"${weeks === 3 ? ' selected' : ''}>3 weeks</option>
                <option value="4"${weeks === 4 ? ' selected' : ''}>4 weeks</option>
              </select>
              <form class="week-jump" method="get" action="${basePath}">
                <input type="hidden" name="weeks" value="${weeks}" />
                ${crewFilter ? `<input type="hidden" name="crew" value="${escapeAttr(crewFilter)}" />` : ''}
                <input type="date" class="form-input week-jump-input" name="jump" value="${escapeAttr(isoDateUtc(weekStart.getTime() + 24 * 60 * 60 * 1000))}" aria-label="Jump to date" />
                <button type="submit" class="btn btn-ghost btn-jump">Go</button>
              </form>
            </div>
            <form class="week-crew-filter" method="get" action="${basePath}">
              <input type="hidden" name="from" value="${fromQuery ?? ''}"/>
              <input type="hidden" name="weeks" value="${weeks}" />
              <label class="muted" for="week-crew-filter">Crew:</label>
              <select class="form-select" id="week-crew-filter" name="crew" onchange="this.form.submit()">${crewOptions}</select>
            </form>
          </div>
        </div>

        <div class="cream-card week-card">
          <div class="week-grid weeks-${weeks}">
            ${dayColumns}
          </div>
        </div>

        ${buildings.length === 0 ? `
          <div class="cream-card-sm" style="margin-top:16px;text-align:center;">
            <p class="muted" style="margin:0;">You need at least one building before you can schedule a job. <a href="/app/customers/list?new=1" style="color:var(--primary);">Add a customer (with a building) \u2192</a></p>
          </div>
        ` : crewMembers.length === 0 ? `
          <div class="cream-card-sm" style="margin-top:16px;text-align:center;">
            <p class="muted" style="margin:0;">You need at least one crew member before you can schedule. <a href="/app/team/roster?invite=1" style="color:var(--primary);text-decoration:underline;">Invite crew →</a></p>
          </div>
        ` : ''}
      </div>
    </div>

    ${renderEntityPopup(buildScheduleEntryPopupConfig({
      buildings,
      crewMembers,
      defaultStartMs: weekStart.getTime(),
      orgFeatures,
    }))}

    <style>
      .schedule-shell { max-width: 1400px; margin: 0 auto; }
      .filter-bar { margin-bottom: 0; }
      .week-card { padding: 0; overflow: hidden; }
      .week-nav { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .week-range { font-size: 16px; font-weight: 500; min-width: 180px; text-align: center; color: var(--ink); }
      /* v0.10.25 (M3.5 polish 12.1) — window-size + jump-to-date.
         The dropdown + date input sit inline with the prev/next/today
         buttons. The week-jump form is a flex row so the date input
         and the Go button stay on one line; the form submits via GET
         (the same /app/schedule URL) with hidden weeks + crew
         (when set) to preserve the operator context. */
      .weeks-select { font-size: 13px; padding: 6px 32px 6px 12px; min-width: 110px; }
      .week-jump { display: flex; align-items: center; gap: 6px; margin: 0; }
      .week-jump-input { font-size: 13px; padding: 6px 10px; width: 150px; }
      .btn-jump { font-size: 13px; padding: 6px 12px; }
      .btn-icon {
        width: 36px; height: 36px; padding: 0; display: inline-flex; align-items: center; justify-content: center;
        font-size: 18px; line-height: 1; border-radius: 8px;
      }
      .btn-today { font-size: 13px; }
      .week-crew-filter { display: flex; align-items: center; gap: 8px; }
      .week-crew-filter label { font-size: 13px; font-weight: 500; }
      .week-crew-filter .form-select {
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
      .week-grid.weeks-2 { grid-template-columns: repeat(14, minmax(0, 1fr)); }
      .week-grid.weeks-3 { grid-template-columns: repeat(21, minmax(0, 1fr)); }
      .week-grid.weeks-4 { grid-template-columns: repeat(28, minmax(0, 1fr)); }
      .week-day-column {
        background: var(--paper);
        color: var(--ink);
        border: 1px solid #d4af37;
        border-radius: 14px;
        overflow: hidden;
        min-height: 400px;
        display: flex; flex-direction: column;
        box-shadow:
          0 0 12px 2px rgba(167, 139, 250, 0.12),
          0 2px 8px rgba(0, 0, 0, 0.18);
        transition: box-shadow 150ms ease, transform 150ms ease;
      }
      .week-day-column.week-day-drop-hover {
        border-color: var(--primary);
        box-shadow:
          0 0 0 1px var(--primary),
          0 0 24px 6px rgba(167, 139, 250, 0.28),
          0 4px 12px rgba(0, 0, 0, 0.30);
        transform: translateY(-2px);
      }
      .week-day-column.week-day-today {
        border-color: var(--primary);
        box-shadow:
          0 0 0 1px var(--primary),
          0 0 36px 8px rgba(167, 139, 250, 0.32),
          0 6px 16px rgba(0, 0, 0, 0.35);
      }
      .week-day-header {
        padding: 12px 14px 10px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.10);
        background: rgba(102, 51, 153, 0.05);
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      /* v0.10.24 (2026-08-21) — the entire day-header is a link to
         the day view. The <a> wraps the name + date + (when today)
         the badge. The .week-day-header is the existing flexbox
         that lays out the name + date + badge horizontally; the
         <a> inside it takes width: 100% + display: flex so the
         entire header is the click target. The badge stays
         visually distinct inside the link (the link's hover
         background tint doesn't bleed onto the badge).

         The standalone "Day view" button from the action bar
         (the one that used to take the operator to the dispatch
         board) was removed per the author direction 2026-08-21:
         "instead of a dedicated 'Day View' button, we need each
         day card's header to be clickable ... that brings up that
         day's daily dispatch view." The day-card header is the
         only path from the week view to the day view now.

         The entry cards inside the column body stay independently
         clickable (for the popup) + draggable (for the cross-day
         dnd) — the link click is a navigation, the card click is
         a popup, no overlap. */
      .week-day-header-link {
        display: flex; flex: 1; align-items: center; gap: 8px;
        text-decoration: none; color: inherit;
        padding: 4px 6px; border-radius: 6px;
        margin: -4px -6px;
        transition: background 0.12s, color 0.12s;
      }
      .week-day-header-inner {
        display: flex; align-items: center; gap: 8px;
        flex: 1; min-width: 0;
      }
      .week-day-header-link:hover {
        background: rgba(102, 51, 153, 0.12);
        color: var(--primary);
      }
      .week-day-header-link:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: 2px;
      }
      .week-day-column:hover .week-day-header-link {
        color: var(--primary);
      }
      .week-day-name {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 500;
        letter-spacing: 0.18em; text-transform: uppercase;
        color: #5a2ca0;
      }
      .week-day-date { font-size: 22px; font-weight: 600; color: var(--ink); font-family: 'Fraunces', Georgia, serif; line-height: 1; }
      .week-day-today-badge {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 600;
        letter-spacing: 0.18em; text-transform: uppercase;
        background: var(--primary); color: #fff;
        padding: 3px 10px; border-radius: 999px;
        margin-left: auto;
      }
      .week-day-entries {
        display: flex; flex-direction: column; gap: 6px;
        padding: 10px;
        flex: 1;
        min-height: 320px;
      }
      .week-day-empty {
        font-size: 12px; color: #4a4458;
        text-align: center; padding: 16px 8px;
        font-style: italic;
      }
      .week-entry-card {
        display: block;
        background: #fff;
        border: 1px solid rgba(0, 0, 0, 0.10);
        border-radius: 10px;
        padding: 8px 10px;
        text-decoration: none;
        color: var(--ink);
        cursor: grab;
        transition: background 150ms ease, border-color 150ms ease, transform 150ms ease, box-shadow 150ms ease, opacity 150ms ease;
      }
      .week-entry-card:active { cursor: grabbing; }
      .week-entry-card.dragging { opacity: 0.4; transform: scale(0.97); }
      .week-entry-card:hover {
        background: rgba(167, 139, 250, 0.10);
        border-color: var(--primary);
        transform: translateY(-1px);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
      }
      .week-entry-card.status-cancelled .entry-time,
      .week-entry-card.status-cancelled .entry-building,
      .week-entry-card.status-cancelled .entry-crew,
      .week-entry-card.status-cancelled .entry-pill { text-decoration: line-through; }
      .week-entry-card.status-cancelled .entry-card-status { text-decoration: none; }
      .week-entry-card.status-completed { background: rgba(111, 191, 115, 0.10); }
      .week-entry-card.highlight { animation: week-card-glow 3s ease-out; }
      @keyframes week-card-glow {
        0%   { box-shadow: 0 0 0 4px #f6c945, 0 0 24px 6px #f6c945; }
        100% { box-shadow: 0 0 0 0px rgba(246, 201, 69, 0); }
      }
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
    </style>

    ${weekDragDropScript()}
    ${schedulePopupScript()}
    ${schedulePopupPageScript({ targetPath: basePath })}
    ${weekHighlightScript(highlightEntry)}
  `;

  return renderShell({
    title: `Schedule \u00b7 ${org.name}`,
    body,
    env: 'signed-in',
    user,
    currentPath,
    orgs,
    trial,
  });
}

/**
 * Week-view highlight script (M3.5 future polish 12.5 / 2026-08-19).
 *
 * The page accepts ?highlight_entry=<id>. When set, the matching
 * entry card gets the `.highlight` class which triggers a 3-second
 * yellow-glow keyframe animation (see `.week-entry-card.highlight` +
 * `@keyframes week-card-glow` in the week-view `<style>` block).
 *
 * The script:
 *   1. Bails when `highlightEntry` is null (no class on cards → no work).
 *   2. Scrolls the highlighted card into view (block: center).
 *   3. Strips the class after 3.1s so a reload that re-renders the
 *      same card doesn't replay the animation (the class would still
 *      be present + the animation would fire on every nav).
 *
 * Only runs on the week view (the day view has its own highlight
 * path via `dispatchRealtimeScript`).
 */
function weekHighlightScript(highlightEntry: string | null): string {
  if (!highlightEntry) return '';
  return `<script>
(function () {
  if (typeof window === 'undefined') return;
  if (!document.querySelector('.week-grid')) return;
  if (window.__tidy_week_highlight__) return;
  window.__tidy_week_highlight__ = 1;
  // Find the highlighted card by data-entity-id (matches the
  // card's data-entity-id attribute which is the schedule_entry.id).
  var card = document.querySelector('.week-entry-card.highlight');
  if (!card) return;
  // scrollIntoView is a no-op when the card is already on-screen,
  // but for deep windows (4-week view) the user often lands on a
  // card far from the top. Block:center keeps the glow centered.
  try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* older browsers: ignore */ }
  // Strip the class after 3.1s (the animation is 3s; the 100ms buffer
  // ensures the fade-out completes before we strip). The next / same
  // nav to this card won't re-trigger the glow unless
  // ?highlight_entry=<id> is set again (the page reloads on the
  // navigation, which re-runs this script with a fresh class).
  setTimeout(function () { try { card.classList.remove('highlight'); } catch (e) {} }, 3100);
})();
</script>`;
}

/**
 * Week-view drag-and-drop (2026-08-20). The week view is the
 * CUSTOMER view — the only thing on it that can be dragged is the
 * entry card itself (no crew cards, no unassigned swimlane). Drop a
 * card on a different day-column to reschedule. PATCH
 * /api/schedule/entries/:id with the new start_at (preserves the
 * entry's duration by computing end_at = start_at + duration).
 *
 * Overlap protection (per M3.5 spec §1.2 + Q8): hard block on the
 * same crew being scheduled on two entries at overlapping times.
 * The server enforces overlap on the new entry's start_at + end_at;
 * client does a fast pre-check on the drop and shows a toast + revert
 * on 409.
 */
function weekDragDropScript(): string {
  return `<script>
(function () {
  if (typeof window === 'undefined') return;
  // Bail if the day view is rendered (this script only runs on
  // the week view \u2014 the page includes the day view's dispatchDragDropScript
  // unconditionally, so the week view will see two scripts and we
  // need to gate to avoid double-binding).
  if (!document.querySelector('.week-grid')) return;
  // Avoid double-binding if the script is loaded twice (the page shell
  // includes both day-view + week-view scripts; the week view doesn't
  // have .week-grid when the day-view's grid is the only one).
  if (window.__tidy_week_dnd__) return;
  window.__tidy_week_dnd__ = 1;

  // Per M3.5 \u00a71.2: 1px hover-ring + lavender glow when a drop target is
  // active. Use CSS class .week-day-drop-hover.
  function setHover(on, col) {
    if (!col) return;
    col.classList.toggle('week-day-drop-hover', !!on);
  }

  document.addEventListener('dragstart', function (e) {
    var card = e.target && e.target.closest && e.target.closest('.week-entry-card');
    if (!card) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-tidy-week-entry', card.getAttribute('data-entity-id') || '');
    // Also set the standard 'text/plain' so the browser-native drag
    // ghost shows up (some browsers ignore drag without a 'text/plain').
    try { e.dataTransfer.setData('text/plain', card.getAttribute('data-entity-id') || ''); } catch (err) { /* ignore */ }
    card.classList.add('dragging');
  });
  document.addEventListener('dragend', function (e) {
    var card = e.target && e.target.closest && e.target.closest('.week-entry-card');
    if (card) card.classList.remove('dragging');
    // Clear any lingering drop hover.
    var cols = document.querySelectorAll('.week-day-column.week-day-drop-hover');
    for (var i = 0; i < cols.length; i++) cols[i].classList.remove('week-day-drop-hover');
  });

  document.addEventListener('dragover', function (e) {
    var col = e.target && e.target.closest && e.target.closest('.week-day-column');
    if (!col) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setHover(true, col);
  });
  document.addEventListener('dragleave', function (e) {
    var col = e.target && e.target.closest && e.target.closest('.week-day-column');
    if (!col) return;
    // Only clear if we're leaving the column itself (not crossing a child).
    var related = e.relatedTarget;
    if (!related || !col.contains(related)) setHover(false, col);
  });

  document.addEventListener('drop', function (e) {
    var col = e.target && e.target.closest && e.target.closest('.week-day-column');
    if (!col) return;
    e.preventDefault();
    setHover(false, col);
    var entryId = e.dataTransfer.getData('text/x-tidy-week-entry');
    if (!entryId) return;

    var dayMs = Number(col.getAttribute('data-day-ms'));
    if (!Number.isFinite(dayMs)) return;
    // Find the card we just dragged so we can read the current duration.
    var card = document.querySelector('.week-entry-card.dragging') ||
               document.querySelector('.week-entry-card[data-entity-id="' + cssEscape(entryId) + '"]');
    var startMs = Number(card ? card.getAttribute('data-entity-startAt') : 0);
    var endMs = Number(card ? card.getAttribute('data-entity-endAt') : 0);
    var duration = endMs - startMs;
    if (!Number.isFinite(duration) || duration <= 0) duration = 60 * 60 * 1000; // 1h default

    // Preserve time-of-day: drop at the SAME hours/minutes as the
    // source entry, just on the new day. (M3.5 PR 4 + future polish
    // 12.2: "drop on a different day column preserves the time-of-day".)
    var srcHour = new Date(startMs).getUTCHours();
    var srcMin = new Date(startMs).getUTCMinutes();
    var newStart = dayMs + srcHour * 60 * 60 * 1000 + srcMin * 60 * 1000;
    var newEnd = newStart + duration;

    // Client-side fast-path overlap check (the server is
    // authoritative). If the target day already has an entry whose
    // [startAt, endAt) overlaps [newStart, newEnd), warn the user.
    // (We use the same crewUserId as the source entry.)
    var overlappingCard = null;
    var cols = document.querySelectorAll('.week-entry-card');
    var src = card;
    if (src) {
      var srcCrewId = src.getAttribute('data-entity-crewUserId');
      for (var i = 0; i < cols.length; i++) {
        var c = cols[i];
        if (c.getAttribute('data-entity-id') === entryId) continue;
        if (srcCrewId && c.getAttribute('data-entity-crewUserId') !== srcCrewId) continue;
        var cs = Number(c.getAttribute('data-entity-startAt'));
        var ce = Number(c.getAttribute('data-entity-endAt'));
        if (Number.isFinite(cs) && Number.isFinite(ce) && cs < newEnd && ce > newStart) {
          overlappingCard = c;
          break;
        }
      }
    }

    if (overlappingCard) {
      var prev = overlappingCard.getAttribute('data-entity-name');
      var accept = window.confirm(
        'This slot conflicts with "' + (prev || 'another job') + '" (same crew, overlapping time). Move anyway?'
      );
      if (!accept) {
        // User cancelled. Restore source to original position (the
        // drop wasn't actually applied yet \u2014 just optimistically rewind).
        toast('Move cancelled \u2014 overlapping job', 'error');
        return;
      }
    }

    // Optimistic UI: rebuild the card with the new startAt/endAt and
    // move it into the target column. The realtime event will confirm
    // (or revert) shortly.
    if (card) {
      card.setAttribute('data-entity-startAt', String(newStart));
      card.setAttribute('data-entity-endAt', String(newEnd));
      var entries = col.querySelector('.week-day-entries');
      if (entries) entries.appendChild(card);
      card.classList.add('dragging');
      // Re-render the time display immediately.
      var t = card.querySelector('.entry-time');
      if (t) t.textContent = padTime(srcHour) + ':' + padTime(srcMin) + '\u2013' + padTime(new Date(newEnd).getUTCHours()) + ':' + padTime(new Date(newEnd).getUTCMinutes());
    }

    fetch('/api/schedule/entries/' + encodeURIComponent(entryId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_at: newStart, end_at: newEnd }),
    }).then(function (resp) {
      if (!resp.ok) {
        // Server said no (overlap, 409, or some other gate). Reload to revert.
        resp.json().then(function (body) {
          toast((body && body.message) || ('Could not reschedule (' + resp.status + ').'), 'error');
        }).catch(function () {
          toast('Could not reschedule (' + resp.status + ').', 'error');
        });
        window.location.reload();
        return null;
      }
      return null;
    }).catch(function (err) {
      toast('Network error: ' + (err && err.message ? err.message : err), 'error');
      window.location.reload();
    });
  });

  function padTime(n) { return String(n).padStart(2, '0'); }

  function toast(msg, kind) {
    if (typeof window.tidyToast === 'function') {
      window.tidyToast(msg, kind || 'info');
    } else {
      // No global toast helper wired (the day view's dispatcher publishes
      // into tidyToast; if that script didn't load, fall back to alert).
      // eslint-disable-next-line no-alert
      try { window.alert((kind === 'error' ? 'Error: ' : '') + msg); } catch (e) {}
    }
  }

  // cssEscape polyfill (Firefox pre-103 doesn't support it). The
  // selector 'data-entity-id="<id>"' is used to find the source card
  // after the dnd lifecycle has cleared the .dragging class.
  function cssEscape(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, function (c) {
      return '\\' + c.charCodeAt(0).toString(16) + ' ';
    });
  }
})();
</script>`;
}

// =============================================================================
// v2 M3.5 — Dispatch drag-and-drop inline script
// =============================================================================
//
// The script wires HTML5 native drag-and-drop on the day view +
// a touch shim for mobile (HTML5 native DnD doesn't fire on
// touch). The flow on a successful drop:
//
//   1. Resolve the drop target (crew column OR unassigned swimlane
//      OR entry card) → the new crewUserId + crewId.
//   2. Resolve the drop position (within a crew column, the drop
//      Y-coordinate → the new startAt at the snap-to-hour grid).
//   3. Compute the entry's new startAt/endAt (preserve duration).
//   4. PATCH /api/schedule/entries/:id with { crewUserId,
//      startAt, endAt, crewId }.
//   5. On success: optimistic UI update + visual pulse. The
//      realtime `schedule_entry_updated` event fires anyway, so
//      other dispatch viewers see the change too.
//   6. On 409 (overlap): toast + revert (the card snaps back to
//      its original column).
//
// Drop validation (overlap): the SERVER enforces overlap. The
// client does a quick overlap check for fast UX feedback (the
// PATCH 409 is the authoritative answer). Per the M3.5 spec
// §1.2 + Q8: hard block on overlap, soft warning on travel time.
// Travel-time validation lives in a follow-up PR (depends on the
// geocoded `buildings.lat/lng` columns from migration 0072).
//
// Library: zero. Vanilla JS. HTML5 native + a touch shim. Matches
// the existing `app-import.ts` file-dropzone pattern. The script
// is a self-contained IIFE so it doesn't pollute the global scope.

function dispatchDragDropScript(): string {
  return `
<script>
(function () {
  // v2 M3.5 (2026-08-19) — Dispatch drag-and-drop.
  // Vanilla JS + HTML5 native DnD + touch shim. The PATCH
  // endpoint is /api/schedule/entries/:id. Success → optimistic
  // UI + visual pulse. 409 (overlap) → toast + revert.
  if (typeof window === 'undefined') return;

  var HOUR_MS = 60 * 60 * 1000;
  var DAY_START_HOUR = 6;
  var DAY_END_HOUR = 22;
  var VIEW_MS = (DAY_END_HOUR - DAY_START_HOUR) * HOUR_MS;
  var SNAP_MIN = 15; // snap to 15-minute grid
  var SNAP_MS = SNAP_MIN * 60 * 1000;

  // Find the day-view grid + the unassigned swimlane. The script
  // bails out if the day view isn't rendered (e.g. the week view).
  var dayGrid = document.querySelector('.dispatch-day-grid');
  var unassigned = document.querySelector('.dispatch-unassigned');
  if (!dayGrid || !unassigned) return;

  function toast(msg, kind) {
    if (typeof window.tidyToast === 'function') {
      window.tidyToast(msg, kind || 'info');
    }
  }

  // v2 M3.5 §12.4 (2026-08-20) — Optimize button handler.
  //   Per-crew "Preview" button (column header) → opens modal with
  //   the proposed schedule + savings estimate → operator clicks
  //   "Apply" to commit or "Discard" to close. The /preview endpoint
  //   does the optimizer math WITHOUT writing; the existing /optimize
  //   endpoint commits when Apply is clicked.
  //   Day-header "Optimize all" button → opens a wider modal showing
  //   the proposed schedules for every crew on the day; "Apply all"
  //   commits each in sequence.
  (function () {
    var buttons = document.querySelectorAll('[data-optimize-crew]');
    buttons.forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        if (btn.dataset.working === '1') return; // prevent double-click
        var crewId = btn.getAttribute('data-optimize-crew');
        var date = btn.getAttribute('data-optimize-date');
        if (!crewId || !date) return;
        var column = btn.closest('.dispatch-col');
        var crewName = column
          ? (column.querySelector('.dispatch-col-header-name')?.textContent || crewId)
          : crewId;
        openPreviewModal({ mode: 'single', crewId: crewId, crewName: crewName, date: date, sourceButton: btn });
      });
    });

    var allBtn = document.querySelector('[data-optimize-all]');
    if (allBtn) {
      allBtn.addEventListener('click', function (e) {
        e.preventDefault();
        if (allBtn.dataset.working === '1') return;
        var date = allBtn.getAttribute('data-optimize-date');
        if (!date) return;
        // Collect all crew columns that have ≥2 cards (skip the ones
        // that wouldn't optimize anyway — the modal would just show
        // "nothing to optimize" for each one).
        //
        // v0.10.22 (2026-08-20) — the column reads
        //   data-entity-crewId (the crew row id, set on the new crew
        // columns) OR data-entity-crewUserId (the legacy per-member
        // columns). The optimize API expects the crew id, so we
        // prefer crewId + fall back to crewUserId for the legacy
        // shape.
        var columns = Array.from(document.querySelectorAll('.dispatch-col'));
        var crews = [];
        columns.forEach(function (col) {
          if (col.classList.contains('dispatch-col-unassigned')) return;
          var crewId = col.getAttribute('data-entity-crewId');
          var crewUserId = col.getAttribute('data-entity-crewUserId');
          var apiId = crewId || crewUserId; // prefer crewId for the new shape
          if (!apiId) return;
          var cards = col.querySelectorAll('[data-drag-source="1"]').length;
          if (cards < 2) return;
          var nameEl = col.querySelector('.dispatch-col-header-name');
          var name = nameEl ? nameEl.textContent : apiId;
          crews.push({ crewId: apiId, crewName: name });
        });
        if (crews.length === 0) {
          toast('Nothing to optimize (no crew has ≥2 jobs).', 'info');
          return;
        }
        openPreviewModal({ mode: 'all', crews: crews, date: date, sourceButton: allBtn });
      });
    }
  })();

  // Modal-driven Preview → Apply/Discard flow.
  // Fetches /api/schedule/optimize/preview, renders the proposed
  // schedule in a modal, and (on Apply) calls /api/schedule/optimize
  // to commit. For "all" mode, the modal aggregates per-crew previews
  // and calls /api/schedule/optimize for each crew in sequence.
  function openPreviewModal(opts) {
    var mode = opts.mode; // 'single' | 'all'
    var date = opts.date;
    var sourceButton = opts.sourceButton;
    var modal = buildPreviewModal();
    document.body.appendChild(modal.el);

    // ESC closes the modal.
    function onKey(e) {
      if (e.key === 'Escape') closeModal(modal, onKey);
    }
    document.addEventListener('keydown', onKey);

    // Fetch previews — one per crew for 'all', one for 'single'.
    var targets = mode === 'all'
      ? opts.crews.map(function (c) { return { crewId: c.crewId, crewName: c.crewName }; })
      : [{ crewId: opts.crewId, crewName: opts.crewName }];

    var fetches = targets.map(function (t) {
      return fetch('/api/schedule/optimize/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crewId: t.crewId, date: date }),
      }).then(function (resp) {
        return resp.json().then(function (body) { return { target: t, status: resp.status, body: body }; });
      });
    });

    Promise.all(fetches).then(function (results) {
      // Render results into the modal body.
      var anyError = false;
      var anyOk = false;
      var html = '';
      results.forEach(function (r) {
        var crewName = escapeHtml(r.target.crewName);
        if (r.status !== 200 || !r.body || !r.body.ok) {
          anyError = true;
          var msg = (r.body && r.body.message) ? r.body.message : 'Could not preview.';
          var code = (r.body && r.body.error) ? r.body.error : 'error';
          html += '<section class="preview-section preview-error">';
          html += '<h3>' + crewName + '</h3>';
          html += '<p class="preview-error-msg">' + escapeHtml(msg) + ' <span class="preview-error-code">(' + escapeHtml(code) + ')</span></p>';
          html += '</section>';
          return;
        }
        anyOk = true;
        var mins = Math.round((r.body.savingsSeconds || 0) / 60);
        var msg = mins > 0
          ? 'Saves ~' + mins + ' min (from ' + Math.round((r.body.beforeTotalSeconds || 0) / 60) + ' min to ' + Math.round((r.body.afterTotalSeconds || 0) / 60) + ' min).'
          : 'No time saved — the current order is already optimal.';
        html += '<section class="preview-section">';
        html += '<h3>' + crewName + '</h3>';
        html += '<p class="preview-msg">' + escapeHtml(msg) + '</p>';
        html += renderPreviewTable(r.body);
        html += '</section>';
      });

      modal.body.innerHTML = html;

      // Hide Apply if nothing succeeded; show only Discard.
      if (!anyOk) {
        modal.applyBtn.style.display = 'none';
      }
      // If single mode + succeeded, Apply commits via /optimize.
      // If all mode + any succeeded, Apply commits each in sequence.
      if (mode === 'single') {
        modal.applyBtn.onclick = function () {
          var target = results[0].target;
          commitSingle(modal, sourceButton, target.crewId, date);
        };
      } else {
        modal.applyBtn.onclick = function () {
          commitAll(modal, sourceButton, results.filter(function (r) { return r.status === 200 && r.body && r.body.ok; }), date);
        };
      }
    }).catch(function (err) {
      modal.body.innerHTML = '<p class="preview-error-msg">Network error: ' + escapeHtml(err && err.message ? err.message : String(err)) + '</p>';
      modal.applyBtn.style.display = 'none';
    });
  }

  function renderPreviewTable(body) {
    // Build a per-entry table: current start/end, proposed start/end, delta.
    var byId = {};
    (body.orderedEntryIds || []).forEach(function (id, i) {
      byId[id] = { order: i + 1 };
    });
    (body.proposedSchedule || []).forEach(function (p) {
      if (byId[p.entryId]) byId[p.entryId].proposed = p;
    });
    // We need the original startAt to show the delta. The preview
    // response doesn't include it (it's not needed for the commit).
    // For the modal, we look up the original startAt from the cards
    // currently in the DOM (the cards have data-entity-startAt).
    var rows = '';
    Object.keys(byId).forEach(function (entryId) {
      var card = document.querySelector('.entry-card[data-entity-id="' + entryId + '"]');
      var originalStart = card ? Number(card.getAttribute('data-entity-startAt')) : null;
      var originalEnd = card ? Number(card.getAttribute('data-entity-endAt')) : null;
      var building = card ? (card.getAttribute('data-entity-buildingName') || entryId) : entryId;
      var proposed = byId[entryId].proposed;
      var proposedStart = proposed ? proposed.startAt : originalStart;
      var deltaMs = (originalStart != null && proposedStart != null) ? (proposedStart - originalStart) : 0;
      var deltaStr = deltaMs === 0
        ? '·'
        : (deltaMs > 0 ? '+' + Math.round(deltaMs / 60000) + ' min' : Math.round(deltaMs / 60000) + ' min');
      var deltaClass = deltaMs === 0 ? 'preview-delta-zero' : (deltaMs > 0 ? 'preview-delta-pos' : 'preview-delta-neg');
      rows += '<tr>';
      rows += '<td class="preview-order">' + byId[entryId].order + '</td>';
      rows += '<td class="preview-building">' + escapeHtml(building) + '</td>';
      rows += '<td class="preview-time">' + (originalStart != null ? formatTime(originalStart) : '—') + '–' + (originalEnd != null ? formatTime(originalEnd) : '—') + '</td>';
      rows += '<td class="preview-time">' + (proposed ? formatTime(proposed.startAt) + '–' + formatTime(proposed.endAt) : '—') + '</td>';
      rows += '<td class="preview-delta ' + deltaClass + '">' + deltaStr + '</td>';
      rows += '</tr>';
    });
    return (
      '<table class="preview-table">' +
      '<thead><tr><th>#</th><th>Building</th><th>Now</th><th>Proposed</th><th>Δ</th></tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
      '</table>'
    );
  }

  function buildPreviewModal() {
    var el = document.createElement('div');
    el.className = 'dispatch-preview-modal-wrap';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Optimize preview');
    el.innerHTML =
      '<div class="dispatch-preview-modal">' +
      '<header class="dispatch-preview-modal-head">' +
      '<h2>Optimize preview</h2>' +
      '<button type="button" class="dispatch-preview-modal-close" aria-label="Close">×</button>' +
      '</header>' +
      '<div class="dispatch-preview-modal-body"><p class="preview-loading">Loading…</p></div>' +
      '<footer class="dispatch-preview-modal-foot">' +
      '<button type="button" class="dispatch-preview-modal-discard btn-ghost">Discard</button>' +
      '<button type="button" class="dispatch-preview-modal-apply btn-primary">Apply</button>' +
      '</footer>' +
      '</div>';
    var body = el.querySelector('.dispatch-preview-modal-body');
    var applyBtn = el.querySelector('.dispatch-preview-modal-apply');
    var discardBtn = el.querySelector('.dispatch-preview-modal-discard');
    var closeBtn = el.querySelector('.dispatch-preview-modal-close');
    var onKey = function () {};
    function close() { closeModal({ el: el, body: body, applyBtn: applyBtn }, onKey); }
    discardBtn.addEventListener('click', close);
    closeBtn.addEventListener('click', close);
    // Click outside the modal body to close.
    el.addEventListener('click', function (e) {
      if (e.target === el) close();
    });
    return { el: el, body: body, applyBtn: applyBtn, discardBtn: discardBtn, closeBtn: closeBtn };
  }

  function closeModal(modal, onKey) {
    if (modal.el && modal.el.parentNode) modal.el.parentNode.removeChild(modal.el);
    document.removeEventListener('keydown', onKey);
  }

  function commitSingle(modal, sourceButton, crewId, date) {
    modal.applyBtn.disabled = true;
    modal.applyBtn.textContent = 'Applying…';
    fetch('/api/schedule/optimize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crewId: crewId, date: date }),
    })
      .then(function (resp) {
        return resp.json().then(function (body) { return { status: resp.status, body: body }; });
      })
      .then(function (res) {
        if (res.status === 200 && res.body && res.body.ok) {
          var mins = Math.round((res.body.savingsSeconds || 0) / 60);
          var msg = mins > 0 ? 'Optimized. Saves ~' + mins + ' min.' : 'Optimized. No time saved.';
          // Reload via the standard 30s undo toast flow.
          showUndoToast(crewId, date, msg);
          // Remove the modal so the toast isn't blocked.
          if (modal.el && modal.el.parentNode) modal.el.parentNode.removeChild(modal.el);
        } else if (res.status === 422 && res.body && res.body.error === 'missing_geocodes') {
          modal.applyBtn.disabled = false;
          modal.applyBtn.textContent = 'Apply';
          toast(res.body.message || 'Some buildings are not yet geocoded.', 'error');
        } else {
          modal.applyBtn.disabled = false;
          modal.applyBtn.textContent = 'Apply';
          var errMsg = (res.body && res.body.message) ? res.body.message : 'Could not optimize.';
          toast(errMsg, 'error');
        }
      })
      .catch(function (err) {
        modal.applyBtn.disabled = false;
        modal.applyBtn.textContent = 'Apply';
        toast('Network error: ' + (err && err.message ? err.message : String(err)), 'error');
      });
  }

  function commitAll(modal, sourceButton, successResults, date) {
    if (successResults.length === 0) return;
    var queue = successResults.slice();
    var totalMins = 0;
    modal.applyBtn.disabled = true;
    modal.applyBtn.textContent = 'Applying 1/' + queue.length + '…';

    function next() {
      if (queue.length === 0) {
        // All applied — show a single combined undo toast.
        var msg = totalMins > 0
          ? 'Optimized ' + successResults.length + ' crew(s). Saves ~' + totalMins + ' min total.'
          : 'Optimized ' + successResults.length + ' crew(s). No time saved.';
        // For multi-crew undo, the showUndoToast only handles one crew.
        // We refresh the page instead — the office can re-Optimize if
        // they don't like the result. The audit log has the snapshot.
        if (modal.el && modal.el.parentNode) modal.el.parentNode.removeChild(modal.el);
        toast(msg, 'success');
        setTimeout(function () { window.location.reload(); }, 500);
        return;
      }
      var r = queue.shift();
      var idx = successResults.length - queue.length;
      modal.applyBtn.textContent = 'Applying ' + idx + '/' + successResults.length + '…';
      fetch('/api/schedule/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crewId: r.target.crewId, date: date }),
      })
        .then(function (resp) {
          return resp.json().then(function (body) { return { status: resp.status, body: body }; });
        })
        .then(function (res) {
          if (res.status === 200 && res.body && res.body.ok) {
            totalMins += Math.round((res.body.savingsSeconds || 0) / 60);
          }
          next();
        })
        .catch(function () {
          // Skip the failing crew and continue.
          next();
        });
    }
    next();
  }

  function formatTime(ms) {
    // YYYY-MM-DD HH:MM in UTC.
    var d = new Date(ms);
    var yyyy = d.getUTCFullYear();
    var mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    var dd = String(d.getUTCDate()).padStart(2, '0');
    var hh = String(d.getUTCHours()).padStart(2, '0');
    var mi = String(d.getUTCMinutes()).padStart(2, '0');
    return yyyy + '-' + mm + '-' + dd + ' ' + hh + ':' + mi;
  }

  // 30-second Undo toast. Reuses the global toast helper if it exposes
  // a way to make the toast clickable; falls back to a fixed bottom
  // banner with an Undo button. Hardcoded 30s = Gmail/Google Docs
  // pattern (long enough for the office to notice, short enough that
  // the page doesn't linger).
  function showUndoToast(crewId, date, msg) {
    var toastEl = document.createElement('div');
    toastEl.className = 'dispatch-undo-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.innerHTML =
      '<span class="dispatch-undo-toast-msg">' + escapeHtml(msg) + '</span>' +
      '<button type="button" class="dispatch-undo-toast-btn">Undo</button>';
    document.body.appendChild(toastEl);

    var timer = setTimeout(function () {
      // 30s elapsed → reload the page (the optimize is the new state).
      window.location.reload();
    }, 30000);

    var undoBtn = toastEl.querySelector('.dispatch-undo-toast-btn');
    if (undoBtn) {
      undoBtn.addEventListener('click', function () {
        clearTimeout(timer);
        undoBtn.textContent = 'Undoing…';
        undoBtn.disabled = true;
        fetch('/api/schedule/optimize/revert', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ crewId: crewId, date: date }),
        })
          .then(function (resp) {
            return resp.json().then(function (body) { return { status: resp.status, body: body }; });
          })
          .then(function (res) {
            if (res.status === 200) {
              window.location.reload();
            } else {
              var m = (res.body && res.body.message) ? res.body.message : 'Could not undo.';
              toast(m, 'error');
              // Leave the banner up so the office can retry manually.
            }
          })
          .catch(function (err) {
            toast('Network error: ' + (err && err.message ? err.message : String(err)), 'error');
          });
      });
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Resolve the entry card's data-* attrs back into a plain object.
  function readCard(card) {
    return {
      id: card.getAttribute('data-entity-id'),
      name: card.getAttribute('data-entity-name'),
      buildingId: card.getAttribute('data-entity-buildingId'),
      buildingName: card.getAttribute('data-entity-buildingName'),
      crewUserId: card.getAttribute('data-entity-crewUserId'),
      crewName: card.getAttribute('data-entity-crewName'),
      crewId: card.getAttribute('data-entity-crewId') || null,
      startAt: Number(card.getAttribute('data-entity-startAt')),
      endAt: Number(card.getAttribute('data-entity-endAt')),
      status: card.getAttribute('data-entity-status'),
      notes: card.getAttribute('data-entity-notes') || '',
      unassigned: card.getAttribute('data-entity-unassigned') === '1',
    };
  }

  // Read the day-grid's start time (the viewport's start = the day
  // anchor at 06:00 UTC). The dayStart is the route's ?date=
  // anchor at 00:00 UTC; the viewport starts at dayStart + 6h.
  function getViewportStart() {
    var firstCol = dayGrid.querySelector('.dispatch-col');
    if (!firstCol) return Date.now();
    var firstCard = firstCol.querySelector('.entry-card');
    if (!firstCard) return Date.now();
    return Number(firstCard.getAttribute('data-entity-startAt')) - (Number(firstCard.getAttribute('data-entity-startAt')) % HOUR_MS) - (DAY_START_HOUR * HOUR_MS);
  }

  // Compute the drop target from a (column OR unassigned) + a Y
  // coordinate. Returns { crewUserId: string, crewId: string | null,
  // startAt: number }. For the unassigned column, the startAt is
  // null (the server uses the existing crewUserId of the entry
  // after the drop — the entry stays on the existing crew_user_id
  // but crewId is cleared to null).
  //
  // v0.10.22 (2026-08-20) — the dnd now reads BOTH
  // data-entity-crewId (the crew row id, on the new crew columns)
  // AND data-entity-crewUserId (the lead user id, on legacy
  // per-member columns). The PATCH /api/schedule/entries/:id body
  // sends both crewId + crewUserId (the server's logic at
  // schedule.ts:crewIdChanged handles either).
  function resolveDrop(target, clientY) {
    var crewUserId = target.getAttribute('data-entity-crewUserId') || '';
    var crewId = target.getAttribute('data-entity-crewId') || null;
    // The .dispatch-col elements carry the crewId + crewUserId (the
    // legacy per-member columns have crewId=null). The unassigned
    // column carries empty values for both (so the entry becomes
    // unassigned after the drop).
    if (target.classList.contains('dispatch-col-unassigned')) {
      // Drop on the unassigned column → clear crewId + crewUserId.
      crewUserId = '';
      crewId = null;
    } else if (target.classList.contains('dispatch-col-crew')) {
      // Drop on a crew column → keep the crewId (the column's id)
      // + the column's lead user id. The server preserves the
      // existing crewUserId when the new crewId matches.
      // (The attrs above already read the right values.)
    } else if (target.classList.contains('entry-card')) {
      // Dropped ON a card → that card's crewUserId + that card's
      // startAt (the office clicks the new slot by clicking the
      // card already in it).
      var cardData = readCard(target);
      crewUserId = cardData.crewUserId;
      crewId = cardData.crewId;
      // The drop's startAt comes from the Y coordinate on the
      // column body, not the card's startAt; fall through to
      // the resolveFromY path with the card's column.
      var colBody = target.closest('.dispatch-col-body');
      if (colBody) {
        return resolveDrop(colBody, clientY);
      }
    }
    if (!crewUserId && !target.classList.contains('dispatch-col-unassigned')) {
      return null;
    }
    // Compute the new startAt from the Y coordinate relative to
    // the column body's top. Snap to the 15-min grid.
    var body = target.classList.contains('entry-card')
      ? target.closest('.dispatch-col-body')
      : (target.classList.contains('dispatch-col') ? target.querySelector('.dispatch-col-body') : target);
    if (!body) {
      return { crewUserId: crewUserId, startAt: null, crewId: crewId };
    }
    var rect = body.getBoundingClientRect();
    var offsetY = clientY - rect.top;
    var minutes = (offsetY / 60) * 60; // 60px = 1 hour
    var snappedMinutes = Math.round(minutes / SNAP_MIN) * SNAP_MIN;
    var startAt = getViewportStart() + snappedMinutes * 60 * 1000;
    return { crewUserId: crewUserId, startAt: startAt, crewId: crewId };
  }

  // Find the deepest drop target at a point. If the point is on
  // an entry card, returns the card (the office is dropping the
  // source onto that card's slot). Else if on a column body,
  // returns the column. Else null.
  //
  // v0.10.22 (2026-08-20) — the .dispatch-unassigned swimlane is
  // gone; the unassigned is now a dispatch-col-unassigned column.
  // The single .dispatch-col selector catches every kind.
  function deepestFromPoint(x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el) return null;
    var card = el.closest('.entry-card');
    if (card && card.getAttribute('data-drag-source') === '1') {
      // Don't drop on yourself (the source card).
      return null;
    }
    if (card && card.hasAttribute('data-entity-id')) return card;
    var col = el.closest('.dispatch-col');
    if (col) return col;
    return null;
  }

  // Visual: mark the prospective drop target during drag.
  function clearOver() {
    var overs = document.querySelectorAll('.drag-over');
    for (var i = 0; i < overs.length; i++) overs[i].classList.remove('drag-over');
  }
  function markOver(target) {
    clearOver();
    if (target.classList.contains('dispatch-col')) target.classList.add('drag-over');
  }

  // Persist the drag via PATCH. Returns { ok: true } or
  // { ok: false, error: string, message: string }.
  async function persistDrop(entryId, body) {
    try {
      var res = await fetch('/api/schedule/entries/' + encodeURIComponent(entryId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        return { ok: true };
      }
      var err = await res.json().catch(function () { return {}; });
      return {
        ok: false,
        error: err.error || 'unknown',
        message: err.message || ('HTTP ' + res.status),
        status: res.status,
        // M3.5 (M3.5-FIELD-OPS.md §1.2) — the success response may
        // include a travelTimeWarning (the soft warning). Pass it
        // through so the dispatch UI can surface it.
        travelTimeWarning: err.travelTimeWarning || null,
      };
    } catch (e) {
      return { ok: false, error: 'network', message: (e && e.message) || 'Network error' };
    }
  }

  // ========================================================================
  // HTML5 native DnD (mouse + desktop)
  // ========================================================================

  var sources = document.querySelectorAll('[data-drag-source="1"]');
  for (var i = 0; i < sources.length; i++) {
    sources[i].addEventListener('dragstart', function (ev) {
      var card = ev.currentTarget;
      var data = readCard(card);
      try {
        ev.dataTransfer.setData('application/x-tidy-entry', JSON.stringify(data));
        ev.dataTransfer.setData('text/plain', data.id || '');
        ev.dataTransfer.effectAllowed = 'move';
      } catch (_) { /* noop */ }
      card.classList.add('dragging');
    });
    sources[i].addEventListener('dragend', function (ev) {
      ev.currentTarget.classList.remove('dragging');
      clearOver();
    });
  }

  // Drop targets: every .dispatch-col (unassigned + crew + legacy-member).
  // v0.10.22 (2026-08-20) — the .dispatch-unassigned SWIMLANE is gone;
  // the unassigned is now its own column at the front of the grid
  // (see the dispatch-col-unassigned class). All drop targets are
  // .dispatch-col regardless of kind.
  var cols = document.querySelectorAll('.dispatch-col');
  for (var j = 0; j < cols.length; j++) {
    (function (target) {
      target.addEventListener('dragover', function (ev) {
        if (!ev.dataTransfer) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'move';
        markOver(target);
      });
      target.addEventListener('dragleave', function (ev) {
        // Only clear when the leave target is the same element (avoid
        // the dragover of a child clearing the parent).
        if (ev.target === target) target.classList.remove('drag-over');
      });
      target.addEventListener('drop', function (ev) {
        ev.preventDefault();
        clearOver();
        var raw = ev.dataTransfer.getData('application/x-tidy-entry');
        if (!raw) return;
        var data;
        try { data = JSON.parse(raw); } catch (_) { return; }
        var drop = resolveDrop(target, ev.clientY);
        if (!drop) return;
        handleDrop(data, drop, target);
      });
    })(cols[j]);
  }

  // ========================================================================
  // Touch shim (mobile — HTML5 native DnD doesn't fire on touch)
  // ========================================================================
  // The shim captures touchstart / touchmove / touchend, translates
  // the touch point to a drop target + Y, and calls handleDrop.
  // We render a small ghost at the touch point so the operator
  // sees what they're dragging.

  var touchState = null;
  function onTouchStart(ev) {
    var card = ev.target.closest && ev.target.closest('.entry-card');
    if (!card || card.getAttribute('data-drag-source') !== '1') return;
    var t = ev.touches[0];
    if (!t) return;
    var data = readCard(card);
    touchState = {
      card: card,
      data: data,
      startX: t.clientX,
      startY: t.clientY,
      ghost: null,
    };
    // Use a long-press to begin dragging (otherwise tapping a card
    // would always start a drag). ~150ms is enough to feel responsive
    // without conflicting with quick taps.
    touchState.longPressTimer = window.setTimeout(function () {
      if (!touchState) return;
      touchState.active = true;
      card.classList.add('dragging');
      // Create a ghost.
      var ghost = card.cloneNode(true);
      ghost.style.position = 'fixed';
      ghost.style.left = (t.clientX - 30) + 'px';
      ghost.style.top = (t.clientY - 20) + 'px';
      ghost.style.width = '180px';
      ghost.style.pointerEvents = 'none';
      ghost.style.opacity = '0.85';
      ghost.style.zIndex = '9999';
      ghost.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.20)';
      ghost.classList.add('drag-ghost');
      document.body.appendChild(ghost);
      touchState.ghost = ghost;
      // Prevent the page from scrolling while dragging.
      try { ev.preventDefault(); } catch (_) { /* noop */ }
    }, 150);
    try { ev.preventDefault(); } catch (_) { /* noop */ }
  }
  function onTouchMove(ev) {
    if (!touchState) return;
    var t = ev.touches[0];
    if (!t) return;
    if (!touchState.active) {
      // If the user moved more than 8px before the long-press fired,
      // cancel the long-press (they were scrolling, not dragging).
      var dx = t.clientX - touchState.startX;
      var dy = t.clientY - touchState.startY;
      if (dx * dx + dy * dy > 64) {
        clearTimeout(touchState.longPressTimer);
        touchState = null;
      }
      return;
    }
    try { ev.preventDefault(); } catch (_) { /* noop */ }
    if (touchState.ghost) {
      touchState.ghost.style.left = (t.clientX - 30) + 'px';
      touchState.ghost.style.top = (t.clientY - 20) + 'px';
    }
    var target = deepestFromPoint(t.clientX, t.clientY);
    if (target) markOver(target); else clearOver();
  }
  function onTouchEnd(ev) {
    if (!touchState) return;
    if (touchState.longPressTimer) clearTimeout(touchState.longPressTimer);
    if (!touchState.active) {
      // The user tapped, not dragged. Let the tap fire (the card
      // click → popup opens via the shared popup script).
      touchState = null;
      return;
    }
    try { ev.preventDefault(); } catch (_) { /* noop */ }
    var t = (ev.changedTouches && ev.changedTouches[0]) || null;
    var target = t ? deepestFromPoint(t.clientX, t.clientY) : null;
    clearOver();
    if (touchState.ghost) {
      try { document.body.removeChild(touchState.ghost); } catch (_) { /* noop */ }
    }
    touchState.card.classList.remove('dragging');
    if (target) {
      var drop = resolveDrop(target, t ? t.clientY : 0);
      if (drop) handleDrop(touchState.data, drop, target);
    }
    touchState = null;
  }

  document.addEventListener('touchstart', onTouchStart, { passive: false });
  document.addEventListener('touchmove', onTouchMove, { passive: false });
  document.addEventListener('touchend', onTouchEnd, { passive: false });
  document.addEventListener('touchcancel', onTouchEnd, { passive: false });

  // ========================================================================
  // The drop handler — called by both HTML5 native and touch paths.
  // ========================================================================

  function handleDrop(sourceData, drop, target) {
    // Build the PATCH body. Preserve the existing duration. The
    // server enforces overlap (409) + validates the crewUserId
    // is a member of the org.
    //
    // v0.10.22 (2026-08-20) — the body now sends BOTH crewId +
    // crewUserId. The server logic at schedule.ts:crewIdChanged +
    // :crewUserIdChanged picks the right update per-field.
    //   - dispatch-col-unassigned drop → crewId=null, crewUserId=''
    //     (clears the crew assignment; the entry goes to the
    //     unassigned column).
    //   - dispatch-col-crew drop → crewId=the column's crew id,
    //     crewUserId=the column's lead user id (the server preserves
    //     the existing lead when the new crewId matches).
    //   - dispatch-col-legacy-member drop → crewId=null,
    //     crewUserId=the member's id (the legacy per-member shape;
    //     preserved for backwards compat with the legacy layout).
    var duration = sourceData.endAt - sourceData.startAt;
    var newStartAt = drop.startAt;
    var newEndAt = newStartAt + duration;
    var body = {
      crewUserId: drop.crewUserId || sourceData.crewUserId, // '' would be invalid; keep the lead
      startAt: newStartAt,
      endAt: newEndAt,
    };
    // The new crews-as-columns layout sets crewId on the column
    // attrs (the legacy per-member layout always has crewId=null).
    if (target.classList.contains('dispatch-col-unassigned')) {
      body.crewId = null;
    } else if (target.classList.contains('dispatch-col-crew')) {
      body.crewId = drop.crewId || null;
    } else if (target.classList.contains('dispatch-col-legacy-member')) {
      body.crewId = null; // legacy per-member shape: no crewId
    }
    // Optimistic: mark the source card as "saving" (subtle opacity).
    var card = document.querySelector('[data-entity-id="' + sourceData.id + '"]');
    if (card) card.classList.add('saving');
    persistDrop(sourceData.id, body).then(function (res) {
      if (card) card.classList.remove('saving');
      if (res.ok) {
        // M3.5 (M3.5-FIELD-OPS.md §1.2) — surface the travel-time
        // warning BEFORE the page reloads. The warning is a soft
        // advisory (the write succeeded). The operator can ignore
        // it (Assign anyway, the reload proceeds) or pick "Push to
        // next slot" (re-PATCH with the suggested startAt).
        //
        // The toast shows the warning text + the suggested start.
        // If the operator clicks "Push to next slot" (the toast has
        // a click handler), we re-PATCH with the suggested startAt.
        // Otherwise the page reloads after 4s and the warning is
        // gone (the warning is informational, not blocking).
        if (res.travelTimeWarning) {
          var w = res.travelTimeWarning;
          var msg = 'Crew needs ' + w.travelTimeMinutes + ' min to drive from ' +
            w.previousBuildingName + ' to ' + w.targetBuildingName +
            '. Suggested start: ' + new Date(w.suggestedStartAt).toLocaleTimeString() +
            '. Or push to next slot.';
          var toastEl = toast(msg, 'warn');
          if (toastEl) {
            toastEl.style.cursor = 'pointer';
            toastEl.title = 'Click to push to next slot';
            toastEl.onclick = function () {
              // Re-PATCH with the suggested startAt (the new endAt
              // is the same startAt + duration).
              var newBody = Object.assign({}, body, {
                startAt: w.suggestedStartAt,
                endAt: w.suggestedStartAt + (body.endAt - body.startAt),
              });
              persistDrop(sourceData.id, newBody).then(function () {
                window.location.reload();
              });
            };
          }
          // Delay the reload so the operator can click the toast.
          setTimeout(function () { window.location.reload(); }, 4000);
          return;
        }
        toast('Job updated', 'success');
        // Refetch the page to recompute the grid (the new column +
        // the new time). Cheap SSR fetch + replace the dispatch
        // section. The Realtime event will also fire for other
        // viewers (this one was the author).
        // The simplest reliable approach: full-page reload. The
        // dispatch page is fast to render (single D1 query, no
        // complex joins). A partial DOM diff is a future polish.
        setTimeout(function () { window.location.reload(); }, 250);
        return;
      }
      if (res.status === 409 && res.error === 'crew_conflict') {
        toast('Conflict: ' + (res.message || 'the crew is already assigned at that time.'), 'error');
      } else if (res.status === 409) {
        toast(res.message || 'Could not assign this job.', 'error');
      } else if (res.status === 422) {
        toast(res.message || 'Invalid drop target.', 'error');
      } else {
        toast('Could not update this job. Please try again.', 'error');
      }
    });
  }
})();
</script>
`.trim();
}

// =============================================================================
// v2 M3.5 §1.7 / Task #7 — Maps handoff button script (2026-08-20).
//
// One-click Maps handoff from the dispatch day view entry card.
// Click the "🗺️ Start route" button on any entry card → fetch
// /api/schedule/route?crewUserId=...&date=YYYY-MM-DD (the day's
// ordered stops + the device-appropriate URL), then open the URL
// in a new tab (window.open so the office tab stays in focus).
//
// Edge cases:
//   - Empty day (no_routes 404): toast + no nav.
//   - All stops missing geocode (hasMissingGeocode=true): toast
//     "Some addresses are missing coordinates" + no nav.
//   - Tier downgrade between page load + click: 402 from the API
//     → toast "Your plan no longer includes Maps" + no nav.
//   - Date lives in the page data (rendered as window.__scheduleDate)
//     so the button doesn't need to re-parse the URL.
// =============================================================================
function mapsButtonScript(): string {
  return `
<script>
(function () {
  if (typeof window === 'undefined') return;
  // Bail out if we're not on the day view (the week view doesn't
  // have entry cards with the maps button).
  var btns = document.querySelectorAll('[data-maps-btn-for]');
  if (!btns.length) return;

  var todayIso = (typeof window.__scheduleDate === 'string') ? window.__scheduleDate : '';
  if (!todayIso) {
    // The server forgot to expose the date — disable the buttons
    // so the operator sees a clear "not available" state.
    btns.forEach(function (b) { b.disabled = true; b.title = 'Date not available'; });
    return;
  }

  function toast(msg, kind) {
    if (typeof window.tidyToast === 'function') {
      window.tidyToast(msg, kind || 'info');
    }
  }

  btns.forEach(function (btn) {
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation(); // don't bubble to the entry card's popup trigger
      if (btn.disabled) return;
      var crewUserId = btn.getAttribute('data-crew-user-id');
      if (!crewUserId) {
        toast('No crew member on this entry.', 'error');
        return;
      }
      btn.disabled = true;
      var url = '/api/schedule/route?crewUserId=' + encodeURIComponent(crewUserId) +
                '&date=' + encodeURIComponent(todayIso);
      fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } })
        .then(function (r) {
          if (r.status === 401) { return { error: 'sign_in_required' }; }
          if (r.status === 402) { return { error: 'insufficient_tier' }; }
          if (r.status === 404) { return { error: 'no_routes' }; }
          return r.json().then(function (j) { return { ok: r.ok, body: j }; });
        })
        .then(function (res) {
          btn.disabled = false;
          if (!res) {
            toast('Could not open Maps. Please try again.', 'error');
            return;
          }
          if (res.error === 'sign_in_required') {
            toast('Please sign in first.', 'error');
            return;
          }
          if (res.error === 'insufficient_tier') {
            toast('Your plan no longer includes Maps. Upgrade to Business+ to enable it.', 'error');
            return;
          }
          if (res.error === 'no_routes') {
            toast('No active routes for this crew today.', 'error');
            return;
          }
          if (!res.ok || !res.body) {
            toast('Could not open Maps. Please try again.', 'error');
            return;
          }
          var body = res.body;
          if (!body.url) {
            // hasMissingGeocode is true OR the API just returned no URL.
            // We toast the operator + don't navigate.
            if (body.hasMissingGeocode) {
              toast('Some addresses are missing coordinates — geocode in progress.', 'error');
            } else {
              toast('No route available for this crew today.', 'error');
            }
            return;
          }
          // Open in a new tab so the dispatch tab stays focused. The
          // browser handles the deep-link scheme (Google Maps app on
          // Android, Apple Maps on iOS, web URL on desktop).
          window.open(body.url, '_blank', 'noopener,noreferrer');
        })
        .catch(function () {
          btn.disabled = false;
          toast('Network error — could not open Maps.', 'error');
        });
    });
  });
})();
</script>
`.trim();
}

// =============================================================================
// GET /
// =============================================================================

appSchedule.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);
  // v2 M3.5 Task #6 (2026-08-20) — load the org's feature flags so
  // the schedule entry popup can render the photos-required
  // policy (soft warning when the job is completed without
  // required photos). Cheap read (1 D1 row, no joins).
  const orgFeatures = await getOrgFeatures(getDb(c.env.DB), org.id);

  const db = getDb(c.env.DB);

  // v2 M3.5 (2026-08-19) — tier gate: Business + Corporate.
  // Per M3.5-Q12. Was Corporate-only pre-M3.5 (tier gate flipped in
  // the same PR as the day-view reshape).
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'business')) {
    return c.html(
      renderShell({
        title: `Schedule · ${org.name}`,
        body: `
          <div class="shell" style="max-width:720px;margin:0 auto;">
            <div class="page-head" style="margin-bottom:16px;">
              <div>
                <span class="eyebrow">Team</span>
                <h1 style="margin-top:8px;">Dispatch</h1>
              </div>
            </div>
            ${renderUpgradeStub({
              featureName: 'Schedule',
              requiredTier: 'business',
              pitch: "Upgrade to Business to schedule jobs, see when visits happen, and run timesheets.",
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

  // v2 M3.5 (2026-08-19) — view toggle. `?view=day` is the day
  // view (the team-side dispatch surface with drag-and-drop).
  // v0.10.22 (2026-08-20) — the default is the week view (the
  // customer-side summary). The day view is the team-side dispatch
  // surface, reached via /app/schedule?view=day (the Team > Dispatch
  // subtab). The 2026-08-19 PR 3 had this inverted (defaulted to day),
  // which meant clicking Customers > Schedule landed on the dispatch
  // board instead of the customer-week view. The 2026-08-20 fix
  // flips it back to the week default that the subtab wiring
  // (CUSTOMERS_SUBTABS Schedule href = '/app/schedule') assumes.
  const view: 'day' | 'week' = c.req.query('view') === 'day' ? 'day' : 'week';

  // v2 M1 PR3 — "Filter by crew" query param. When set, only
  // show that crew's schedule. Empty string = no filter (all
  // crews). Per V2-M1.md §4.4.
  const crewFilter = c.req.query('crew') ?? '';

  // Date / week window. The day view uses ?date=YYYY-MM-DD (the
  // preferred shape). The week view uses ?from=<ms> (the legacy
  // anchor). Both shapes are accepted on each view (the legacy
  // shape is preserved for backwards compatibility).
  const todayMs = Date.now();
  const dayMs = parseDateQuery(c.req.query('date') ?? null);
  const dayStart = startOfDayUtc(dayMs);
  // M3.5 future polish (12.1, 2026-08-19) — extendable week view.
  // The operator picks a window size (1w / 2w / 3w / 4w) and the
  // page renders that many day columns. Prev/Next still jump by ONE
  // week (the user-stated cadence). The data layer is unchanged.
  const weeksRaw = Number(c.req.query('weeks'));
  const weeks = [1, 2, 3, 4].includes(weeksRaw) ? weeksRaw : 1;

  // ?highlight_entry=<id> — when set, the matching card gets a 3-second
  // yellow glow on page load. Used by the bid detail page's "view
  // schedule" link (per M3.5 future polish 12.5). Bounded by the
  // existence of the entry — no limit issue.
  const highlightEntry = (c.req.query('highlight_entry') ?? '').trim() || null;

  // ?jump=YYYY-MM-DD — the week-nav date input's form target. When
  // the operator picks a date and clicks "Go" (or presses Enter),
  // we translate the date into the Monday of that week so the week
  // view anchors to it. Empty / malformed values fall back to "now".
  // (M3.5 future polish 12.1 / 2026-08-19.)
  const jumpRaw = (c.req.query('jump') ?? '').trim();
  const fromQueryRaw = Number(c.req.query('from'));
  const jumpMs = jumpRaw ? parseDateQuery(jumpRaw) : NaN;
  const anchor = Number.isFinite(fromQueryRaw)
    ? fromQueryRaw
    : Number.isFinite(jumpMs)
      ? jumpMs
      : dayMs;
  const fromQuery: number | null = Number.isFinite(fromQueryRaw)
    ? fromQueryRaw
    : null;
  const weekStart = startOfWeekUtc(anchor);
  // Window end = start + weeks * 7 days. The renderer slices the
  // entries by this range.
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + weeks * 7);

  // Entries — the same data for both views; the renderer slices
  // them by day or by week as appropriate.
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

  const rangeStart = view === 'day' ? dayStart.getTime() : weekStart.getTime();
  const rangeEnd = view === 'day'
    ? dayStart.getTime() + 24 * 60 * 60 * 1000
    : weekStart.getTime() + weeks * 7 * 24 * 60 * 60 * 1000;

  const entries = entryRows
    .filter((r) => {
      const startMs = r.e.startAt instanceof Date ? r.e.startAt.getTime() : Number(r.e.startAt);
      if (startMs < rangeStart || startMs >= rangeEnd) return false;
      if (crewFilter && r.e.crewId !== crewFilter) return false;
      return true;
    })
    .map<ScheduleEntry>((r) => ({
      id: r.e.id,
      buildingId: r.e.buildingId,
      crewUserId: r.e.crewUserId,
      crewId: r.e.crewId ?? null,
      startAt: r.e.startAt instanceof Date ? r.e.startAt.getTime() : Number(r.e.startAt),
      endAt: r.e.endAt instanceof Date ? r.e.endAt.getTime() : Number(r.e.endAt),
      status: r.e.status,
      notes: r.e.notes,
      buildingName: r.b.name,
      crewName: r.u.name,
      // v2 M3.5 §12.3 / Task #12 (2026-08-20) — the recurring
      // rule id (null for one-off entries). The entry card shows
      // a 🔁 badge when set.
      recurringRuleId: r.e.recurringRuleId,
    }))
    .sort((a, b) => a.startAt - b.startAt);

  // v2 M3.5 Task #7 (2026-08-20) — clock-in state per crew.
  // For the dispatch board's per-card GPS badge, query the
  // most-recent open time_entry per crew user in this org.
  // Single query, indexed by (org_id, user_id, clock_in_at)
  // via idx_time_entries_org_user.
  const openTimeEntries = await db
    .select({
      id: schema.timeEntries.id,
      userId: schema.timeEntries.userId,
      buildingId: schema.timeEntries.buildingId,
      buildingName: schema.buildings.name,
      geofencePass: schema.timeEntries.geofencePass,
      clockInAt: schema.timeEntries.clockInAt,
    })
    .from(schema.timeEntries)
    .leftJoin(
      schema.buildings,
      eq(schema.buildings.id, schema.timeEntries.buildingId)
    )
    .where(
      and(
        eq(schema.timeEntries.orgId, org.id),
        isNull(schema.timeEntries.clockOutAt)
      )
    );
  // Map: userId -> latest open time entry (the query may return
  // multiple per user if they have stale rows; we pick the most
  // recent by clock_in_at).
  const clockedInByUser = new Map<string, {
    timeEntryId: string;
    buildingId: string | null;
    buildingName: string | null;
    geofencePass: number | null;
    clockInAt: number;
  }>();
  for (const t of openTimeEntries) {
    const uId = t.userId;
    const existing = clockedInByUser.get(uId);
    const tMs = t.clockInAt instanceof Date ? t.clockInAt.getTime() : Number(t.clockInAt);
    if (!existing || (existing.clockInAt < tMs)) {
      clockedInByUser.set(uId, {
        timeEntryId: t.id,
        buildingId: t.buildingId,
        buildingName: t.buildingName,
        geofencePass: t.geofencePass,
        clockInAt: tMs,
      });
    }
  }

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

  // v0.10.22 (2026-08-20) — crews-as-columns data. The dispatch
  // day view renders one column per crew (not per member). For each
  // crew in the org, we return the crew row + the embedded members
  // (id, name, role: 'lead'|'member'). LEFT JOIN on crew_members so
  // crews with 0 members still render as an empty column. The lead
  // (first 'lead' member, else first member, else the crew's
  // default_lead_user_id as a fallback) is surfaced both for the
  // schedule entry's crewUserId and for the GPS badge lookup.
  const crewForDayRows = await db
    .select({
      crewId: schema.crews.id,
      crewName: schema.crews.name,
      crewColor: schema.crews.color,
      sizeOverride: schema.crews.sizeOverride,
      memberUserId: schema.user.id,
      memberUserName: schema.user.name,
      memberRole: schema.crewMembers.role,
    })
    .from(schema.crews)
    .leftJoin(
      schema.crewMembers,
      and(
        eq(schema.crewMembers.crewId, schema.crews.id),
        eq(schema.crewMembers.orgId, org.id),
      )
    )
    .leftJoin(schema.user, eq(schema.user.id, schema.crewMembers.userId))
    .where(eq(schema.crews.orgId, org.id))
    .orderBy(asc(schema.crews.name), asc(schema.user.name));

  // Group the flat rows into the `crewsForDay` shape the renderer
  // expects: one record per crew, with the members array embedded.
  // The members are sorted by role (lead first) then by name for a
  // stable display order.
  const crewsForDayMap = new Map<string, {
    id: string;
    name: string;
    color: string | null;
    sizeOverride: number;
    members: Array<{ id: string; name: string; role: 'lead' | 'member' }>;
  }>();
  for (const r of crewForDayRows) {
    let crew = crewsForDayMap.get(r.crewId);
    if (!crew) {
      crew = {
        id: r.crewId,
        name: r.crewName,
        color: r.crewColor,
        sizeOverride: r.sizeOverride,
        members: [],
      };
      crewsForDayMap.set(r.crewId, crew);
    }
    if (r.memberUserId && r.memberUserName) {
      crew.members.push({
        id: r.memberUserId,
        name: r.memberUserName,
        role: (r.memberRole as 'lead' | 'member') ?? 'member',
      });
    }
  }
  // Stable member order: leads first, then alphabetical by name.
  // The first lead is the column's "primary" lead (used by the
  // Google/Apple Maps handoff + the GPS badge lookup).
  const ROLE_RANK: Record<'lead' | 'member', number> = { lead: 0, member: 1 };
  for (const crew of crewsForDayMap.values()) {
    crew.members.sort((a, b) => {
      const rank = ROLE_RANK[a.role] - ROLE_RANK[b.role];
      if (rank !== 0) return rank;
      return a.name.localeCompare(b.name);
    });
  }
  const crewsForDay = Array.from(crewsForDayMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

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
    renderSchedulePage({
      user,
      org,
      orgs,
      currentPath: c.req.path,
      // Per the 2026-08-20 fix: extract the query string from c.req.url
      // so the topbar's active-subtab logic can read ?view= to light
      // Team > Dispatch (vs Customers > Schedule) on the dispatch view.
      // For the week view this is empty (no ?view=); for the day view
      // it's "view=day" (which is what c.req.url.search returns).
      currentQuery: c.req.url.replace(/^[^?]*\?/, ''),
      view,
      dayMs,
      weekStart,
      weekEnd,
      // M3.5 future polish 12.1 — prev/next stays ±7 days (the
      // "Previous Week" / "Next Week" cadence). The window size is
      // a display preference, not a navigation unit.
      prevWeekStart: weekStart.getTime() - 7 * 24 * 60 * 60 * 1000,
      nextWeekStart: weekStart.getTime() + 7 * 24 * 60 * 60 * 1000,
      prevDayMs: dayStart.getTime() - 24 * 60 * 60 * 1000,
      nextDayMs: dayStart.getTime() + 24 * 60 * 60 * 1000,
      todayMs,
      entries,
      buildings: buildingRows,
      crewMembers: crewRows,
      crews: crewListRows,
      // v0.10.22 (2026-08-20) — crews-as-columns data. Drives the
      // day view's per-crew column layout (with the members array
      // embedded in the column header). The week view ignores it.
      crewsForDay,
      crewFilter,
      fromQuery: Number.isFinite(fromQuery) ? fromQuery : null,
      weeks,
      highlightEntry,
      trial,
      orgFeatures,
      // v2 M3.5 Task #7 — per-card GPS badge needs the latest
      // open time_entry per crew user. Pre-computed above
      // (single query) so the renderer just looks up by user id.
      clockedInByUser: Array.from(clockedInByUser.entries()).map(([userId, v]) => ({ userId, ...v })),
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appSchedule;
