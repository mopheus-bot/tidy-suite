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
 *   /app/team/schedule?scheduleEntry=<id>    — popup open for an entry
 *
 * Interactions (server-rendered, no JS framework):
 *   - Click an entry card → opens the entity-popup (view mode)
 *   - Click "+ New entry" → opens the entity-popup (create mode)
 *   - Click "‹ Prev" / "Next ›" → shifts the week by 7 days
 *   - Filter dropdown submits via GET to re-render
 *   - The popup's inline-edit PATCH goes to /api/schedule/entries/:id
 *   - The popup's create POST goes to /api/schedule/entries
 *
 * v0.12 polish (2026-08-12): added the shared entity-popup so the
 * week grid + the "New entry" button mirror the prospects / customers
 * pattern. Each entry card is now a `data-entity-card="scheduleEntry"`
 * div (no more <a href>), the "+ New entry" link is
 * `data-entity-new="scheduleEntry"`, and the popup reuses the
 * form-parity helpers (`renderEntityFieldRow`, `renderEntitySelectRow`)
 * for both the view-mode spans and the create-mode inputs.
 *
 * The `name` slot is synthesized as "Building · Time" (e.g.
 * "Empire State Building · 11:20 AM") because schedule entries
 * don't have a primary "name" column — the building+time IS the
 * label. view mode shows the synthesized string; create mode hides
 * the input (the building select + start input together produce the
 * name at render time).
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, renderTabSubnav, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { renderEntityPopup, entityPopupScript, entityPopupCss, renderEntityFieldRow, renderEntitySelectRow, renderEntityNameField, type EntityPopupConfig } from '../lib/entity-popup';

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

/** Format a ms timestamp as a datetime-local string (YYYY-MM-DDTHH:mm)
 *  in UTC. Used for pre-populating the create-mode start/end inputs
 *  and for the entry card's data-entity-startAtLocal / endAtLocal
 *  attrs (the shared popup's PATCH handler reads these to seed
 *  the inline-edit datetime-local inputs). */
function formatDateTimeLocal(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  const da = d.getUTCDate().toString().padStart(2, '0');
  const h = d.getUTCHours().toString().padStart(2, '0');
  const mi = d.getUTCMinutes().toString().padStart(2, '0');
  return `${y}-${mo}-${da}T${h}:${mi}`;
}

function formatDayHeader(d: Date): string {
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()}`;
}

function formatWeekRange(start: Date, end: Date): string {
  const startStr = `${MONTH_NAMES[start.getUTCMonth()]} ${start.getUTCDate()}`;
  const endStr = `${MONTH_NAMES[end.getUTCMonth()]} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
  return `${startStr} – ${endStr}`;
}

// Status pill palette (v0.12 polish 2026-08-12). Pattern: tinted brand
// color background with a DARK text variant of the same color for
// AA contrast on the cream `--paper` surface. Matches the
// `.bid-card-status-*` system in `lib/page.ts` (e.g. won: green bg
// + dark-green text, viewed: lavender bg + dark-purple text).
// Previous fg values were brand-light on tinted brand bg — low
// contrast on cream and off-pattern from the rest of the dashboard.
const STATUS_PILL: Record<string, { label: string; bg: string; fg: string }> = {
  scheduled:    { label: 'Scheduled',   bg: 'rgba(167, 139, 250, 0.40)', fg: '#3d1a7a' },
  in_progress:  { label: 'In progress', bg: 'rgba(232, 184, 71, 0.40)',  fg: '#7A5C0F' },
  completed:    { label: 'Completed',   bg: 'rgba(111, 191, 115, 0.40)', fg: '#1f5a2a' },
  skipped:      { label: 'Skipped',     bg: 'rgba(0, 0, 0, 0.08)',       fg: 'rgba(0, 0, 0, 0.78)' },
  cancelled:    { label: 'Cancelled',   bg: 'rgba(199, 90, 60, 0.28)',   fg: '#6b0000' },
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

  // Build the 7-column grid. Each day is a cream card with the
  // today column highlighted. Status pills use a soft accent
  // palette that reads on cream (the dark page bg stays for
  // the shell; the schedule content lifts onto cream cards
  // to match the rest of the dashboard).
  const todayStart = new Date(todayMs);
  todayStart.setUTCHours(0, 0, 0, 0);

  const dayColumns = days.map(({ date, entries: dayEntries }) => {
    const isToday = date.getTime() === todayStart.getTime();
    const dayLabel = formatDayHeader(date);
    const cards = dayEntries.length === 0
      ? `<div class="day-empty">No jobs</div>`
      : dayEntries.map((e) => {
          const pill = STATUS_PILL[e.status] ?? STATUS_PILL.scheduled!;
          // Synthesized display name: "Building · Time" (e.g.
          // "Empire State Building · 11:20 AM"). The popup's name
          // slot reads from this attr.
          const displayName = `${e.buildingName} · ${formatTime(e.startAt)}`;
          // Datetime-local format: YYYY-MM-DDTHH:mm (in UTC). The
          // shared popup's PATCH handler converts via the fieldMap
          // transform in the config below.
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

  // Crew filter dropdown.
  const crewOptions = [
    `<option value="">All crew</option>`,
    ...crewMembers.map(
      (c) => `<option value="${escapeAttr(c.id)}" ${c.id === crewFilter ? 'selected' : ''}>${escape(c.name)}</option>`
    ),
  ].join('');

  const body = `
    <div class="shell schedule-shell">
      <div class="page-head" style="margin-bottom:16px;">
        <div>
          <span class="eyebrow">Crew</span>
          <h1 style="margin-top:8px;">Schedule</h1>
          <p class="page-sub">${entries.length === 0 ? 'Plan your week, see who&rsquo;s working where.' : `${entries.length} ${entries.length === 1 ? 'job' : 'jobs'} this week.`}</p>
        </div>
        <div class="action-bar">
          <a class="btn btn-primary" href="#" data-entity-new="scheduleEntry">+ New entry</a>
        </div>
      </div>

      ${renderTabSubnav('/app/team/schedule', [
        { href: '/app/team', label: 'Members' },
        { href: '/app/team/schedule', label: 'Schedule' },
        { href: '/app/team/timesheet', label: 'Timesheet' },
      ])}

      <div class="cream-section" style="margin-top:24px;">
        <div class="cream-card-sm" style="margin-bottom:16px;">
          <div class="filter-bar">
            <div class="week-nav">
              <a class="btn btn-ghost btn-icon" href="/app/team/schedule?from=${prevWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Previous week">‹</a>
              <div class="week-range">${escape(formatWeekRange(weekStart, weekEnd))}</div>
              <a class="btn btn-ghost btn-icon" href="/app/team/schedule?from=${nextWeekStart}${crewFilter ? `&crew=${escapeAttr(crewFilter)}` : ''}" aria-label="Next week">›</a>
              <a class="btn btn-ghost btn-today" href="/app/team/schedule${crewFilter ? `?crew=${escapeAttr(crewFilter)}` : ''}">Today</a>
            </div>
            <form class="crew-filter" method="get" action="/app/team/schedule">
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
            <p class="muted" style="margin:0;">You need at least one building before you can schedule a job. <a href="/app/pipeline/customers?new=building" style="color:var(--primary);">Add a building →</a></p>
          </div>
        ` : crewMembers.length === 0 ? `
          <div class="cream-card-sm" style="margin-top:16px;text-align:center;">
            <p class="muted" style="margin:0;">You need at least one crew member before you can schedule. <a href="/app/team" style="color:var(--primary);">Invite crew →</a></p>
          </div>
        ` : ''}
      </div>
    </div>

    ${renderEntityPopup({
      entityName: 'scheduleEntry',
      queryParam: 'scheduleEntry',
      apiPrefix: '/api/schedule/entries',
      entityPlural: 'entries',
      supportsCreate: true,
      // Datetime-local form fields produce strings like
      // "2026-08-12T11:20". The API expects ms-since-epoch.
      // Convert in the PATCH/POST body via these transforms.
      // If the conversion throws (unparseable), the shared
      // script returns null from the transform and aborts
      // the patch — the server never gets a half-converted
      // body. This is the same "no half-state" rule the
      // customers / prospects popups use.
      fieldMap: {
        startAt: {
          apiField: 'startAt',
          transform: (v: unknown) => {
            if (typeof v !== 'string' || v === '') return null;
            const t = new Date(v).getTime();
            if (!Number.isFinite(t)) return null;
            return t;
          },
        },
        endAt: {
          apiField: 'endAt',
          transform: (v: unknown) => {
            if (typeof v !== 'string' || v === '') return null;
            const t = new Date(v).getTime();
            if (!Number.isFinite(t)) return null;
            return t;
          },
        },
      },
      renderBody: ({ mode }) => {
        // The status enum. The labels are pretty for the view-mode
        // pill (the popup's JS swaps the raw enum for the label).
        const STATUS_OPTIONS = [
          { value: 'scheduled', label: 'Scheduled' },
          { value: 'in_progress', label: 'In progress' },
          { value: 'completed', label: 'Completed' },
          { value: 'skipped', label: 'Skipped' },
          { value: 'cancelled', label: 'Cancelled' },
        ];
        if (mode === 'create') {
          return `
            <form class="entity-popup-create-form" id="schedule-entry-create-form" data-entity-popup-form>
              <div class="form-section">
                ${renderEntitySelectRow({
                  field: 'buildingId',
                  label: 'Building',
                  defaultValue: buildings[0]?.id ?? '',
                  required: true,
                  options: buildings.map((b) => ({ value: b.id, label: b.name })),
                })}
                ${renderEntitySelectRow({
                  field: 'crewUserId',
                  label: 'Crew member',
                  defaultValue: crewMembers[0]?.id ?? '',
                  required: true,
                  options: crewMembers.map((c) => ({ value: c.id, label: c.name })),
                })}
              </div>
              <div class="form-grid">
                ${renderEntityFieldRow({ field: 'startAt', label: 'Start', inputType: 'datetime-local', defaultValue: formatDateTimeLocal(weekStart.getTime()), required: true })}
                ${renderEntityFieldRow({ field: 'endAt', label: 'End', inputType: 'datetime-local', defaultValue: formatDateTimeLocal(weekStart.getTime() + 2 * 60 * 60 * 1000), required: true })}
              </div>
              <div class="form-grid">
                ${renderEntitySelectRow({
                  field: 'status',
                  label: 'Status',
                  defaultValue: 'scheduled',
                  required: true,
                  options: STATUS_OPTIONS,
                })}
              </div>
              <div class="form-section">
                ${renderEntityFieldRow({ field: 'notes', label: 'Notes', inputType: 'textarea', defaultValue: '', maxLength: 2000, placeholder: 'What should the crew know?' })}
              </div>
              <div class="form-footer">
                <div class="form-footer-right">
                  <button type="button" class="btn btn-ghost" data-entity-popup-close>Cancel</button>
                  <button type="submit" class="btn btn-primary" id="schedule-entry-submit">Create entry</button>
                </div>
              </div>
            </form>
          `;
        }
        // View mode. The form-parity helpers render BOTH the
        // view-mode span and the create-mode input/select for
        // each row; the shared script shows the right one based
        // on the popup's mode. For schedule entries the building
        // + crew are display-name spans (the IDs aren't useful
        // to operators), so the popup's JS swaps the ID for
        // the name on open. The data-entity-* attrs on the
        // source card carry the IDs AND the names so the JS has
        // both.
        return `
          <div class="schedule-entry-popup-header">
            <div class="schedule-entry-popup-when" data-popup="when">—</div>
            <div class="schedule-entry-popup-status-wrap">
              <span class="schedule-entry-popup-status" data-popup="status-pill"></span>
            </div>
          </div>
          <div class="form-grid">
            ${renderEntityFieldRow({ field: 'buildingId', label: 'Building', value: '' })}
            ${renderEntityFieldRow({ field: 'crewUserId', label: 'Crew member', value: '' })}
            ${renderEntityFieldRow({ field: 'startAt', label: 'Start', inputType: 'datetime-local', value: '' })}
            ${renderEntityFieldRow({ field: 'endAt', label: 'End', inputType: 'datetime-local', value: '' })}
            ${renderEntitySelectRow({
              field: 'status',
              label: 'Status',
              value: '',
              options: STATUS_OPTIONS,
            })}
          </div>
          <div class="form-section">
            ${renderEntityFieldRow({ field: 'notes', label: 'Notes', inputType: 'textarea', value: '' })}
          </div>
          <div class="form-footer">
            <div class="schedule-entry-popup-meta" data-popup="meta"></div>
            <div class="form-footer-right">
              <button class="btn btn-ghost" type="button" data-action="schedule-delete" style="color:var(--danger);">Cancel entry</button>
              <button class="btn btn-ghost" type="button" data-entity-popup-close>Done</button>
            </div>
          </div>
        `;
      },
      renderActions: () => '',
    } satisfies EntityPopupConfig)}

    <style>
      .schedule-shell { max-width: 1400px; margin: 0 auto; }
      /* The filter-bar lives inside a cream-card-sm now (sister
         tab mirrors the timesheet layout). The global .filter-bar
         has 20px margin-bottom which would punch a hole through
         the bottom of the cream-card-sm; zero it so the filter
         bar sits flush against the card edges. */
      .filter-bar { margin-bottom: 0; }
      /* Week card — the cream-card wrapper around the day grid.
         padding:0 (so the day columns touch the card edges,
         like the timesheet's table card); overflow:hidden so the
         day columns' own border-radius is respected at the edges
         instead of poking out. */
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
      /* Crew filter uses the global .form-select (v0.12) but is
         compact — fits inline in the filter bar without the
         full-height pill. Same chevron + same focus ring. */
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
      /* Day columns — brand-aligned cream-card-sm treatment.
         cream (var(--paper)) background, gold rim, soft purple wash,
         14px radius. Matches .cream-card-sm in lib/page.ts (v0.12
         lock) so the schedule reads as part of the same surface
         system as the bids/prospects/customers lists. */
      .day-column {
        background: var(--paper);
        color: var(--ink);
        border: 1px solid #d4af37;
        border-radius: 14px;
        overflow: hidden;
        min-height: 400px;
        display: flex; flex-direction: column;
        /* Lighter wash than the standalone day columns used
           pre-cream-card. The cream-card wrapper provides the
           page-level "lift" now; doubling it on every column
           would be visually noisy. Keep a small drop + wash
           so the columns read as cards, not as border-only
           panels. */
        box-shadow:
          0 0 12px 2px rgba(167, 139, 250, 0.12),
          0 2px 6px rgba(0, 0, 0, 0.18);
      }
      /* Today highlight — purple border + brighter purple wash on top
         of the cream-card-sm base. "Today" is the only column that
         deviates from the standard sub-card treatment, using --primary
         as the brand accent for the active day. */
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
      /* Day name — brand eyebrow treatment (JetBrains Mono, 11px,
         0.18em letter-spacing, uppercase). Was 0.12em + lighter
         color; bumped to brand spec so the schedule matches the
         dashboard's "WHERE YOU ARE RIGHT NOW" / "BIDS" / "ACTIVITY"
         eyebrows on the same surface system. */
      .day-name {
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 11px; font-weight: 500;
        letter-spacing: 0.18em; text-transform: uppercase;
        color: #5a2ca0;
      }
      .day-date { font-size: 22px; font-weight: 600; color: var(--ink); font-family: 'Fraunces', Georgia, serif; line-height: 1; }
      /* Today badge — brand pill. Was 9px which rendered as a tiny
         unreadable mark; bumped to 11px (brand eyebrow) so it reads
         as a real badge, not a rendering artifact. */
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
        font-size: 12px; color: rgba(0, 0, 0, 0.4);
        text-align: center; padding: 16px 8px;
        font-style: italic;
      }
      /* Entry card — white surface inside the cream day column.
         White provides the contrast lift against the cream
         background; the faint dark border keeps it from floating.
         (Gold border here would be gold-on-gold-on-gold — the day
         column is already the cream-card-sm sub-card, the entry is
         a content item inside that sub-card.) */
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
      .entry-time { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; color: rgba(0, 0, 0, 0.55); margin-bottom: 4px; }
      .entry-building { font-size: 14px; font-weight: 500; margin-bottom: 2px; line-height: 1.2; }
      .entry-crew { font-size: 12px; color: rgba(0, 0, 0, 0.55); margin-bottom: 6px; }
      /* Status pill — brand pill style. 10px → 11px to match the
         rest of the dashboard's eyebrow-text pills (10px was below
         the WCAG-recommended min for letter-spaced text on cream). */
      .entry-pill {
        display: inline-block;
        font-family: ui-monospace, 'JetBrains Mono', monospace;
        font-size: 10px; font-weight: 500;
        letter-spacing: 0.10em; text-transform: uppercase;
        padding: 2px 8px; border-radius: 999px;
      }

      /* ---- Schedule entry popup bits ---- */
      /* The popup's body is rendered by the shared entity-popup
         infra; these styles are only for the schedule-specific
         bits (header, status pill colors, meta footer). The
         infra's own CSS is loaded via renderShell's PAGE_CSS. */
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
        font-size: 12px; color: rgba(0, 0, 0, 0.55);
      }
    </style>

    ${entityPopupScript({
      entityName: 'scheduleEntry',
      queryParam: 'scheduleEntry',
      apiPrefix: '/api/schedule/entries',
      entityPlural: 'entries',
      supportsCreate: true,
      fieldMap: {
        startAt: {
          apiField: 'startAt',
          transform: (v: string) => {
            if (typeof v !== 'string' || v === '') return null;
            const t = new Date(v).getTime();
            if (!Number.isFinite(t)) return null;
            return t;
          },
        },
        endAt: {
          apiField: 'endAt',
          transform: (v: string) => {
            if (typeof v !== 'string' || v === '') return null;
            const t = new Date(v).getTime();
            if (!Number.isFinite(t)) return null;
            return t;
          },
        },
      },
      // The script only reads entityName/queryParam/apiPrefix/
      // entityPlural/supportsCreate/fieldMap — the render fields
      // are required by EntityPopupConfig but unused here. The
      // dummies satisfy the type without leaking unused closures
      // into the inline script.
      renderBody: () => '',
      renderActions: () => '',
    } as EntityPopupConfig)}

    <script>
      (function () {
        // ---------------------------------------------------------------
        // Schedule-specific popup bits.
        //
        // The shared entity-popup script handles the open/close,
        // URL state, inline-edit (click [data-entity-field] -> input
        // -> blur -> PATCH /api/schedule/entries/:id), and the
        // create form submit. This page-side script hydrates the
        // bespoke bits: the "When" header, the status pill (color
        // + label), the building/crew ID-to-name swap, the meta
        // footer, the create-form success handler (insert the new
        // card into the right day column + reload to pick up the
        // server-canonical timestamps), and the delete action.
        // ---------------------------------------------------------------
        var popup = document.getElementById('entityPopup_scheduleEntry');
        if (!popup) return;

        var STATUS_LABELS = {
          scheduled: 'Scheduled',
          in_progress: 'In progress',
          completed: 'Completed',
          skipped: 'Skipped',
          cancelled: 'Cancelled',
        };
        var STATUS_BG = {
          scheduled:    'rgba(167, 139, 250, 0.40)',
          in_progress:  'rgba(232, 184, 71, 0.40)',
          completed:    'rgba(111, 191, 115, 0.40)',
          skipped:      'rgba(0, 0, 0, 0.08)',
          cancelled:    'rgba(199, 90, 60, 0.28)',
        };
        var STATUS_FG = {
          scheduled:    '#3d1a7a',
          in_progress:  '#7A5C0F',
          completed:    '#1f5a2a',
          skipped:      'rgba(0, 0, 0, 0.78)',
          cancelled:    '#6b0000',
        };

        // Pretty-print ms-since-epoch as "11:20 AM" in UTC. The
        // week grid uses the same 24h "HH:mm" format for compactness;
        // the popup is wider and benefits from 12h + AM/PM.
        function fmtTime(ms) {
          if (!ms) return '—';
          var d = new Date(Number(ms));
          if (isNaN(d.getTime())) return '—';
          var h = d.getUTCHours();
          var m = d.getUTCMinutes();
          var ampm = h >= 12 ? 'PM' : 'AM';
          var h12 = h % 12;
          if (h12 === 0) h12 = 12;
          return h12 + ':' + (m < 10 ? '0' : '') + m + ' ' + ampm;
        }
        function fmtDayLabel(ms) {
          if (!ms) return '—';
          var d = new Date(Number(ms));
          if (isNaN(d.getTime())) return '—';
          var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
          var MOS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          return DAYS[d.getUTCDay()] + ' ' + MOS[d.getUTCMonth()] + ' ' + d.getUTCDate();
        }
        // Local-time datetime-local string from ms (matches
        // <input type="datetime-local"> format).
        function fmtLocal(ms) {
          if (!ms) return '';
          var d = new Date(Number(ms));
          var y = d.getUTCFullYear();
          var mo = (d.getUTCMonth() + 1);
          if (mo < 10) mo = '0' + mo;
          var da = d.getUTCDate();
          if (da < 10) da = '0' + da;
          var h = d.getUTCHours();
          if (h < 10) h = '0' + h;
          var mi = d.getUTCMinutes();
          if (mi < 10) mi = '0' + mi;
          return y + '-' + mo + '-' + da + 'T' + h + ':' + mi;
        }

        // ----- View-mode hydration (called by the shared script
        // when the popup opens for an existing entry) -----
        popup.addEventListener('entity-popup-opened', function (ev) {
          if (!ev.detail || ev.detail.mode !== 'view') return;
          var card = ev.detail.card;
          if (!card) return;
          var status = card.getAttribute('data-entity-status') || 'scheduled';
          var startMs = card.getAttribute('data-entity-startAt') || '';
          var endMs = card.getAttribute('data-entity-endAt') || '';
          var buildingName = card.getAttribute('data-entity-buildingName') || '';
          var crewName = card.getAttribute('data-entity-crewName') || '';
          var notes = card.getAttribute('data-entity-notes') || '';

          // "When" header: "Mon Aug 12 · 11:20 AM – 12:20 PM"
          var when = popup.querySelector('[data-popup="when"]');
          if (when) {
            when.textContent = fmtDayLabel(startMs) + ' · ' + fmtTime(startMs) + ' – ' + fmtTime(endMs);
          }

          // Status pill
          var statusPill = popup.querySelector('[data-popup="status-pill"]');
          if (statusPill) {
            statusPill.textContent = STATUS_LABELS[status] || status;
            statusPill.className = 'schedule-entry-popup-status ' + status;
            statusPill.style.background = STATUS_BG[status] || '';
            statusPill.style.color = STATUS_FG[status] || '';
          }

          // The form-parity helpers render [data-entity-field]
          // spans; the shared script already sets the textContent
          // to the raw data-entity-* attr value. We need to swap
          // the IDs for human names + format the datetime values
          // + pretty-print the status enum.
          var bId = popup.querySelector('[data-entity-field="buildingId"]');
          if (bId) bId.textContent = buildingName || '—';
          var cId = popup.querySelector('[data-entity-field="crewUserId"]');
          if (cId) cId.textContent = crewName || '—';
          // Start/End: the shared script's hydration sets the view
          // span's textContent to the raw ms. Override with a
          // human-friendly "Aug 13, 11:20 AM" so the popup shows
          // something readable at a glance. The datetime-local
          // input's value (which the inline-edit swap uses) is
          // set below.
          var sSpan = popup.querySelector('[data-entity-field="startAt"]');
          if (sSpan) sSpan.textContent = fmtDayLabel(startMs) + ', ' + fmtTime(startMs);
          var eSpan = popup.querySelector('[data-entity-field="endAt"]');
          if (eSpan) eSpan.textContent = fmtTime(endMs);
          var sInput = popup.querySelector('[data-form-field="startAt"] input');
          if (sInput && !sInput.value) sInput.value = fmtLocal(startMs);
          var eInput = popup.querySelector('[data-form-field="endAt"] input');
          if (eInput && !eInput.value) eInput.value = fmtLocal(endMs);
          // Status: pretty-print the enum (e.g. "in_progress" →
          // "In progress"). The select's current value is already
          // set by the shared script from the card's
          // data-entity-status attr.
          var statusSpan = popup.querySelector('[data-entity-field="status"]');
          if (statusSpan) statusSpan.textContent = STATUS_LABELS[status] || status;

          // Meta footer: notes preview
          var meta = popup.querySelector('[data-popup="meta"]');
          if (meta) {
            meta.textContent = notes
              ? 'Notes: ' + (notes.length > 60 ? notes.slice(0, 60) + '…' : notes)
              : '';
          }
        });

        // ----- Delete action -----
        // The "Cancel entry" button posts DELETE to the API. The
        // shared script doesn't know about this action; we handle
        // it here. After a successful delete, reload the page so
        // the week grid re-renders without the card.
        popup.addEventListener('click', function (ev) {
          var t = ev.target;
          if (!t || !t.getAttribute) return;
          if (t.getAttribute('data-action') !== 'schedule-delete') return;
          if (!confirm('Cancel this scheduled entry?')) return;
          var id = popup.dataset.entityId;
          if (!id) return;
          fetch('/api/schedule/entries/' + encodeURIComponent(id), {
            method: 'DELETE', credentials: 'include',
            headers: { Accept: 'application/json' },
          }).then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            window.location.reload();
          }).catch(function (e) {
            alert('Cancel failed: ' + (e && e.message || 'unknown'));
          });
        });

        // ----- Create form submit -----
        // The shared script handles inline-edit PATCH + create
        // form POST. On a successful create, reload so the
        // new entry renders in the right day column with
        // server-canonical timestamps (ms-since-epoch).
        // The reload also clears the popup's URL state.
        var createForm = popup.querySelector('#schedule-entry-create-form');
        if (createForm) {
          createForm.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var btn = createForm.querySelector('#schedule-entry-submit');
            if (btn) { btn.disabled = true; btn.textContent = 'Creating…'; }
            var fd = new FormData(createForm);
            var body = {};
            fd.forEach(function (v, k) {
              if (typeof v === 'string') body[k] = v;
            });
            // Datetime-local → ms
            if (body.startAt) {
              var t1 = new Date(body.startAt).getTime();
              if (Number.isFinite(t1)) body.startAt = t1; else delete body.startAt;
            }
            if (body.endAt) {
              var t2 = new Date(body.endAt).getTime();
              if (Number.isFinite(t2)) body.endAt = t2; else delete body.endAt;
            }
            fetch('/api/schedule/entries', {
              method: 'POST', credentials: 'include',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify(body),
            }).then(function (r) {
              if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
              return r.json();
            }).then(function (data) {
              // Reload to pick up server-canonical timestamps +
              // the right day-column placement. The popup will
              // open on the new entry via ?scheduleEntry=<id>.
              var newId = data && (data.id || (data.entry && data.entry.id));
              if (newId) {
                window.location.href = '/app/team/schedule?scheduleEntry=' + encodeURIComponent(newId);
              } else {
                window.location.reload();
              }
            }).catch(function (e) {
              if (btn) { btn.disabled = false; btn.textContent = 'Create entry'; }
              alert('Create failed: ' + (e && e.message || 'unknown'));
            });
          });
        }
      })();
    </script>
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
              <a class="btn btn-cta" href="/app/billing" style="display:inline-block;text-decoration:none;">View plans</a>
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
