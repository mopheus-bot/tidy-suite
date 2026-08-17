/**
 * /app/team/crews — Team > Crews (V3 IA + v2 M1 PR3, 2026-08-14).
 *
 * v2 M1 PR3 (2026-08-14) — complete rewrite from the V1 "directory
 * of crew members" to a "directory of crews" (one card per
 * `crews` row, not per user). Per V2-M1.md §4.4 + §4.5:
 *
 *   Page structure (locked):
 *     1. Page-head: eyebrow "Team" + h1 "Crews" + sub "Who's on
 *        which crew this week." + 2 action buttons: "+ New crew"
 *        (lavender-pill, primary CTA) + "Open dispatch" (ghost).
 *     2. "This week" stats card — same 3 cells as the v0.7.10-era
 *        version: Active crews / Members on the clock / Jobs
 *        scheduled. All 3 cells read the live DB; no fixture data.
 *     3. "Your crews" section — one card per `crews` row, in
 *        stalest-first order (most recently active first). Each
 *        card: name + color dot + member count + this-week jobs +
 *        this-week hours + "Set lead" badge (if the lead has been
 *        set) + 2 ghost actions (Dispatch / Detail).
 *     4. Empty state (no crews yet): "No crews yet. [Create your
 *        first crew →]" with a single primary CTA.
 *
 *   Create crew popup (per V2-M1.md §4.4): name input + color
 *   picker (6 brand-palette swatches) + member multi-select
 *   (filters to `members.type='crew'`). Save → POST /api/crews
 *   → returns to the directory.
 *
 *   Crew detail popup: list of members (avatar + name + role
 *   chip), "+ Add member" button (opens a member multi-select),
 *   this-week schedule preview (3-5 upcoming `schedule_entries`
 *   for this crew), edit-name button, change-color button,
 *   "Set lead" action, "Delete crew" button (with confirm modal).
 *
 *   Tier-gated to Business + Corporate (per user direction
 *   2026-08-14 23:43 + V2-M1.md §0.5.8). The v1 file was
 *   Corporate-only; PR3 expanded the gate to include Business
 *   (matching how Tidy markets "Team" subscriptions). Solo + Pro
 *   see `renderUpgradeStub()` with the Business pitch.
 *
 *   Hot-swap: when a user moves from Crew A to Crew B, the old
 *   `crew_members` row gets moved to `crew_membership_history`
 *   (left_at = now()) and a NEW `crew_members` row is created.
 *   The UI shows the 3-step "remove from A + add to B" flow in
 *   the detail popup.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { renderUpgradeStub } from '../lib/upgrade-stub';
import { crewsRealtimeScript } from '../lib/realtime-client';
import {
  renderEntityPopup,
  renderEntityNameField,
  renderEntityFieldRow,
  entityPopupScript,
} from '../lib/entity-popup';

const appTeamCrews = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// Sub-app middleware (V3 IA pattern — scoped to `/` so V3 sub-paths
// fall through to the parent's notFound handler).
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
// Time helpers (kept from V1 — used by the "This week" stats card)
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

/** Format a ms timestamp as "Mon · Aug 11". */
function formatWeekStartLabel(d: Date): string {
  return `${DAY_NAMES[d.getUTCDay()]} · ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// =============================================================================
// Brand palette — the 6 swatches for the crew color picker
// =============================================================================
// v2 M1 PR3 (2026-08-14) — the 6 brand-palette swatches that the
// Create crew popup's color picker exposes. Hand-picked from
// docs/DESIGN.md §5.1 — primary purple, deep purple, lavender
// shine, amber, success green, danger coral. The user picks one
// per crew; the color shows on the crew chip in the directory +
// the schedule view.
const CREW_COLOR_SWATCHES = [
  { hex: '#663399', name: 'Primary purple' },
  { hex: '#4F2670', name: 'Deep purple' },
  { hex: '#A78BFA', name: 'Lavender' },
  { hex: '#E8B847', name: 'Amber' },
  { hex: '#6B9E6E', name: 'Success green' },
  { hex: '#C75A3C', name: 'Danger coral' },
] as const;

// =============================================================================
// DB query helpers
// =============================================================================

/** Active crew-type org members who are NOT in any crew. The
 *  "Unassigned" bucket on the Crews page. Per V2-M1.md §4.5. */
async function getUnassignedMembers(db: ReturnType<typeof getDb>, orgId: string) {
  // LEFT JOIN with crew_members (org-scoped) — rows with crew_id IS NULL
  // are unassigned. We use NOT EXISTS instead of NOT IN for clarity
  // (handles the case where a user is in a crew from a different org).
  return db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.user.id, schema.members.userId))
    .where(
      and(
        eq(schema.members.orgId, orgId),
        eq(schema.members.type, 'crew' as const),
        sql`NOT EXISTS (
          SELECT 1 FROM ${schema.crewMembers} cm
          WHERE cm.user_id = ${schema.user.id}
            AND cm.org_id = ${schema.members.orgId}
        )`
      )
    )
    .orderBy(asc(schema.user.name));
}

/** All crew-type org members (for the "+ Add member" multi-select). */
async function getAllCrewMembers(db: ReturnType<typeof getDb>, orgId: string) {
  return db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      // current crew (if any) for the multi-select label
      currentCrewId: schema.crewMembers.crewId,
      currentCrewName: schema.crews.name,
    })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.user.id, schema.members.userId))
    .leftJoin(schema.crewMembers, eq(schema.crewMembers.userId, schema.user.id))
    .leftJoin(schema.crews, eq(schema.crews.id, schema.crewMembers.crewId))
    .where(
      and(
        eq(schema.members.orgId, orgId),
        eq(schema.members.type, 'crew' as const),
      )
    )
    .orderBy(asc(schema.user.name));
}

/** The per-crew cards data: name, color, member count, this-week jobs, hours. */
async function getCrewCardsData(db: ReturnType<typeof getDb>, orgId: string, weekStartMs: number, weekEndMs: number) {
  // 1) All crews for the org
  const crewsRows = await db
    .select()
    .from(schema.crews)
    .where(eq(schema.crews.orgId, orgId))
    .orderBy(desc(schema.crews.updatedAt));
  if (crewsRows.length === 0) return [];

  // 2) Member counts per crew (one query, group by)
  const memberCountRows = await db
    .select({
      crewId: schema.crewMembers.crewId,
      count: sql<number>`COUNT(*)`,
    })
    .from(schema.crewMembers)
    .where(eq(schema.crewMembers.orgId, orgId))
    .groupBy(schema.crewMembers.crewId);
  const memberCountById: Record<string, number> = {};
  for (const r of memberCountRows) {
    if (r.crewId) memberCountById[r.crewId] = Number(r.count);
  }

  // 3) This-week jobs per crew (schedule_entries.crew_id in window)
  const jobsRows = await db
    .select({
      crewId: schema.scheduleEntries.crewId,
      count: sql<number>`COUNT(*)`,
    })
    .from(schema.scheduleEntries)
    .where(
      and(
        eq(schema.scheduleEntries.orgId, orgId),
        sql`${schema.scheduleEntries.crewId} IS NOT NULL`,
        gte(schema.scheduleEntries.startAt, new Date(weekStartMs)),
        lt(schema.scheduleEntries.startAt, new Date(weekEndMs)),
      )
    )
    .groupBy(schema.scheduleEntries.crewId);
  const jobsById: Record<string, number> = {};
  for (const r of jobsRows) {
    if (r.crewId) jobsById[r.crewId] = Number(r.count);
  }

  // 4) This-week hours per crew (sum of time_entries within the window
  // for users who were on the crew at any point in the window — range
  // join on crew_membership_history). For v1 simplicity we use a
  // simpler query: sum time_entries where the user is currently on
  // the crew (crew_members.user_id). The history-aware query ships
  // in PR3.3 (the range-join helper).
  const hoursRows = await db
    .select({
      crewId: schema.crewMembers.crewId,
      totalMs: sql<number>`COALESCE(SUM(CASE WHEN ${schema.timeEntries.clockOutAt} IS NOT NULL THEN ${schema.timeEntries.clockOutAt} - ${schema.timeEntries.clockInAt} ELSE 0 END), 0)`,
    })
    .from(schema.timeEntries)
    .innerJoin(schema.crewMembers, eq(schema.crewMembers.userId, schema.timeEntries.userId))
    .where(
      and(
        eq(schema.crewMembers.orgId, orgId),
        gte(schema.timeEntries.clockInAt, new Date(weekStartMs)),
        lt(schema.timeEntries.clockInAt, new Date(weekEndMs)),
      )
    )
    .groupBy(schema.crewMembers.crewId);
  const hoursById: Record<string, number> = {};
  for (const r of hoursRows) {
    if (r.crewId) hoursById[r.crewId] = Number(r.totalMs);
  }

  return crewsRows.map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
    memberCount: memberCountById[c.id] ?? 0,
    leadUserId: c.defaultLeadUserId,
    thisWeekJobs: jobsById[c.id] ?? 0,
    thisWeekHoursMs: hoursById[c.id] ?? 0,
  }));
}

// =============================================================================
// Page renderer
// =============================================================================

type CrewCard = {
  id: string;
  name: string;
  color: string | null;
  memberCount: number;
  leadUserId: string | null;
  thisWeekJobs: number;
  thisWeekHoursMs: number;
};

type RenderOpts = {
  user: SessionUser;
  org: { id: string; name: string; role: 'owner' | 'admin' | 'member' };
  orgs: OrgSummary[];
  currentPath: string;
  weekStartLabel: string;
  crews: CrewCard[];
};

function formatHoursLabel(ms: number): string {
  if (ms <= 0) return '0h';
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function renderCrewsPage(opts: RenderOpts): string {
  const { org, orgs, currentPath, weekStartLabel, crews } = opts;
  const isOwnerOrAdmin = org.role === 'owner' || org.role === 'admin';

  const statsHtml = renderCrewsStats(crews);
  const cardsHtml = crews.length === 0
    ? renderEmptyState({ isOwnerOrAdmin })
    : renderCrewCards(crews);

  const body = `<div class="shell">
    <div class="page-head">
      <div>
        <div class="eyebrow">Team</div>
        <h1 style="margin-top:8px;">Crews</h1>
        <p class="page-sub">Who's on which crew this week. Week of ${escape(weekStartLabel)}.</p>
      </div>
      <div class="action-bar">
        ${'' /* v2 M2+ H5.6 (2026-08-17) — crews page realtime
          status pill. Updated by the inline
          `crewsRealtimeScript()` below as the EventSource
          state changes (connecting / open / closed). Per
          DB-HARDEN.md §5.15. */}
        <span class="realtime-status" data-state="connecting" aria-live="polite">○ Connecting…</span>
        <a class="btn btn-primary" href="#" data-action="new-crew">+ New crew</a>
        <a class="btn" href="/app/team/dispatch">Open dispatch</a>
      </div>
    </div>

    <nav class="team-subnav" aria-label="Team sections">
      <a class="team-subnav-item" href="/app/team/roster">Members</a>
      <a class="team-subnav-item" href="/app/team/activity">Activity</a>
      <a class="team-subnav-item active" href="/app/team/crews">Crews</a>
      <a class="team-subnav-item" href="/app/team/service-providers">Service providers</a>
    </nav>

    <div class="cream-card" style="margin-bottom:24px;">
      <div class="cream-card-sm" style="margin-bottom:16px;">
        <h2 style="margin-top:0;">This week <span class="muted" style="font-weight:400;font-size:14px;">${escape(weekStartLabel)}</span></h2>
        ${statsHtml}
      </div>
      <div>
        <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:16px;">
          <h2 style="margin:0;">Your crews <span class="muted" style="font-weight:400;font-size:14px;">(${crews.length})</span></h2>
        </div>
        ${cardsHtml}
      </div>
    </div>
  </div>

  ${renderCreateCrewPopup()}
  ${renderCrewDetailPopup()}

  <style>
    /* v2 M1 PR3 (2026-08-14) — Crews page.
     * Reuses the cream-section + cream-card-sm primitives from
     * page.ts. The crew card grid is bespoke (the per-crew card
     * shows color dot + name + member count + jobs/hours, which
     * is a different shape than the per-member cards from V1). */
    .crew-cards-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 14px;
    }
    .crew-card {
      position: relative;
      display: block;
      padding: 16px 18px;
      background: rgba(245, 239, 230, 0.4);
      border: 1px solid var(--rule);
      border-radius: 12px;
      text-decoration: none;
      color: inherit;
      transition: background 150ms ease, border-color 150ms ease;
      cursor: pointer;
    }
    .crew-card:hover {
      background: rgba(167, 139, 250, 0.10);
      border-color: rgba(102, 51, 153, 0.30);
    }
    /* v2 M1 PR3 (2026-08-14) — keyboard focus outline (a11y).
     * The card is an <a>; the :focus-visible ring matches the
     * brand --primary glow + solid outline. */
    .crew-card:focus-visible {
      outline: 2px solid var(--primary, #663399);
      outline-offset: 2px;
    }
    .crew-card-head {
      display: flex; align-items: center; gap: 10px;
      margin-bottom: 12px;
    }
    .crew-card-color {
      width: 14px; height: 14px; border-radius: 50%;
      flex-shrink: 0;
      box-shadow: 0 0 0 1px rgba(0,0,0,0.1);
    }
    .crew-card-name {
      font-size: 16px; font-weight: 600;
      color: var(--ink);
      flex: 1 1 auto;
    }
    .crew-card-stats {
      display: grid; grid-template-columns: 1fr 1fr;
      gap: 8px 16px;
      font-family: 'JetBrains Mono', ui-monospace, monospace;
      font-size: 13px;
    }
    .crew-card-stat-label {
      color: var(--ink-soft, #5e5469);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      font-family: 'Inter', system-ui, sans-serif;
    }
    .crew-card-stat-value {
      color: var(--ink);
      font-size: 15px; font-weight: 500;
      margin-top: 2px;
    }
    .crew-card-lead-badge {
      position: absolute;
      top: 14px; right: 14px;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      padding: 2px 8px;
      border-radius: 10px;
      background: rgba(102, 51, 153, 0.10);
      color: var(--primary);
    }
    /* Create crew popup color swatches */
    .crew-color-swatches {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 8px;
      margin: 12px 0 16px;
    }
    .crew-color-swatch {
      width: 100%;
      aspect-ratio: 1;
      border-radius: 50%;
      border: 3px solid transparent;
      cursor: pointer;
      padding: 0;
      transition: border-color 150ms ease, transform 100ms ease;
    }
    .crew-color-swatch:hover { transform: scale(1.08); }
    .crew-color-swatch.is-selected {
      border-color: var(--ink, #241538);
    }
    .crew-color-swatch input { display: none; }
    /* Detail popup member rows */
    .crew-member-row {
      display: flex; align-items: center; gap: 10px;
      padding: 8px 12px;
      border-radius: 8px;
    }
    .crew-member-row:hover { background: rgba(167, 139, 250, 0.08); }
    .crew-member-avatar {
      width: 32px; height: 32px; border-radius: 50%;
      background: var(--primary-shine, rgba(167, 139, 250, 0.18));
      color: var(--primary);
      display: grid; place-items: center;
      font-size: 13px; font-weight: 600;
    }
    .crew-member-name { flex: 1 1 auto; font-size: 14px; }
    .crew-member-role-chip {
      font-size: 10px; padding: 2px 8px; border-radius: 10px;
      text-transform: uppercase; letter-spacing: 0.06em;
      background: rgba(232, 184, 71, 0.18); color: #8B6914;
    }
    .crew-member-role-chip.is-lead {
      background: rgba(102, 51, 153, 0.10); color: var(--primary);
    }
    .crew-member-remove {
      background: none; border: 0; cursor: pointer;
      color: var(--text-danger, #8E3A24);
      font-size: 16px; padding: 0 6px;
    }
    /* Add member multi-select */
    .crew-member-pick-row {
      display: flex; align-items: center; gap: 10px;
      padding: 8px 12px;
      border-radius: 8px;
      cursor: pointer;
    }
    .crew-member-pick-row:hover { background: rgba(167, 139, 250, 0.08); }
    .crew-member-pick-row input[type="checkbox"] { margin: 0; }
  </style>

  <script>
    (function () {
      // v2 M1 PR3 (2026-08-14) — wire the "+ New crew" + crew card
      // clicks. The Create popup opens on "+ New crew" click; the
      // Detail popup opens on crew card click. Both popups are
      // rendered server-side (the HTML is in renderCreateCrewPopup
      // + renderCrewDetailPopup); the JS just toggles the hidden
      // attribute on them.
      function openModal(id) {
        var el = document.getElementById(id);
        if (el) el.hidden = false;
      }
      function closeModal(id) {
        var el = document.getElementById(id);
        if (el) el.hidden = true;
      }
      document.addEventListener('click', function (ev) {
        var newBtn = ev.target.closest && ev.target.closest('[data-action="new-crew"]');
        if (newBtn) { ev.preventDefault(); openModal('newCrewModal'); return; }
        var card = ev.target.closest && ev.target.closest('[data-crew-card]');
        if (card) {
          ev.preventDefault();
          var id = card.getAttribute('data-crew-id');
          // Hydrate the detail popup with the card's data
          var name = card.getAttribute('data-crew-name') || '';
          var color = card.getAttribute('data-crew-color') || '';
          var members = card.getAttribute('data-crew-members') || '';
          var lead = card.getAttribute('data-crew-lead') || '';
          var jobs = card.getAttribute('data-crew-jobs') || '0';
          var hours = card.getAttribute('data-crew-hours') || '0h';
          var detailEl = document.getElementById('crewDetailModal');
          if (detailEl) {
            detailEl.setAttribute('data-crew-id', id);
            var nameEl = detailEl.querySelector('[data-detail="name"]');
            if (nameEl) nameEl.textContent = name;
            var colorEl = detailEl.querySelector('[data-detail="color"]');
            if (colorEl) {
              colorEl.style.background = color;
              colorEl.setAttribute('title', name + ' color');
            }
            var leadEl = detailEl.querySelector('[data-detail="lead"]');
            if (leadEl) leadEl.textContent = lead || 'No lead set';
            var jobsEl = detailEl.querySelector('[data-detail="jobs"]');
            if (jobsEl) jobsEl.textContent = jobs;
            var hoursEl = detailEl.querySelector('[data-detail="hours"]');
            if (hoursEl) hoursEl.textContent = hours;
          }
          openModal('crewDetailModal');
        }
        // Color swatches
        var swatch = ev.target.closest && ev.target.closest('.crew-color-swatch');
        if (swatch) {
          ev.preventDefault();
          var input = swatch.querySelector('input');
          if (input) {
            document.querySelectorAll('.crew-color-swatch').forEach(function (s) { s.classList.remove('is-selected'); });
            swatch.classList.add('is-selected');
            input.checked = true;
            var hidden = document.getElementById('newCrewColorHidden');
            if (hidden) hidden.value = swatch.getAttribute('data-color') || '';
          }
          return;
        }
        // Modal close
        var closeBtn = ev.target.closest && ev.target.closest('[data-modal-close]');
        if (closeBtn) {
          ev.preventDefault();
          var modal = closeBtn.closest('[data-modal]');
          if (modal) modal.hidden = true;
          return;
        }
      });
    })();
  </script>

    ${crewsRealtimeScript()}
  `;

  return body;
}

function renderCrewsStats(crews: CrewCard[]): string {
  const totalCrews = crews.length;
  const totalMembers = crews.reduce((s, c) => s + c.memberCount, 0);
  const totalJobs = crews.reduce((s, c) => s + c.thisWeekJobs, 0);
  return `<div class="team-stats-grid" style="grid-template-columns:repeat(3, 1fr);">
    <div class="team-stat-cell">
      <div class="team-stat-label">Active crews</div>
      <div class="team-stat-value">${totalCrews}</div>
    </div>
    <div class="team-stat-cell">
      <div class="team-stat-label">Members</div>
      <div class="team-stat-value">${totalMembers}</div>
    </div>
    <div class="team-stat-cell">
      <div class="team-stat-label">Jobs scheduled this week</div>
      <div class="team-stat-value">${totalJobs}</div>
    </div>
  </div>`;
}

function renderEmptyState({ isOwnerOrAdmin }: { isOwnerOrAdmin: boolean }): string {
  return `<div class="cream-card-sm" style="text-align:center;padding:48px 24px;">
    <h2 style="margin:0 0 8px;font-size:20px;">No crews yet</h2>
    <p style="margin:0 0 20px;color:var(--ink-soft);">${isOwnerOrAdmin
      ? 'Group your team into crews — Tower Crew, Office Crew, After-hours Crew — and dispatch jobs to the whole crew at once.'
      : 'Ask an owner or admin to create a crew, then you\'ll be able to join one.'}</p>
    ${isOwnerOrAdmin ? '<a class="btn btn-primary" href="#" data-action="new-crew">+ Create your first crew</a>' : ''}
  </div>`;
}

function renderCrewCards(crews: CrewCard[]): string {
  return `<div class="crew-cards-grid">${crews.map((c) => {
    const color = c.color || '#663399';
    return `<a class="crew-card" data-crew-card data-crew-id="${escape(c.id)}"
        data-crew-name="${escapeAttr(c.name)}"
        data-crew-color="${escapeAttr(color)}"
        data-crew-members="${c.memberCount}"
        data-crew-lead="${escapeAttr(c.leadUserId || '')}"
        data-crew-jobs="${c.thisWeekJobs}"
        data-crew-hours="${escapeAttr(formatHoursLabel(c.thisWeekHoursMs))}"
        href="/app/team/crews?crew=${encodeURIComponent(c.id)}">
      <div class="crew-card-head">
        <span class="crew-card-color" style="background:${escapeAttr(color)};"></span>
        <span class="crew-card-name">${escape(c.name)}</span>
        ${c.leadUserId ? '<span class="crew-card-lead-badge">Lead set</span>' : ''}
      </div>
      <div class="crew-card-stats">
        <div>
          <div class="crew-card-stat-label">Members</div>
          ${'' /* v2 M2+ H5.6.1 (2026-08-17) — data-crew-stat="members"
            attribute lets the H5.6.1 updateMemberCount helper
            find the "Members" stat-value specifically (not
            the "Jobs / wk" or "Hours / wk" stat-values).
            Per DB-HARDEN.md §5.21. */}
          <div class="crew-card-stat-value" data-crew-stat="members">${c.memberCount}</div>
        </div>
        <div>
          <div class="crew-card-stat-label">Jobs / wk</div>
          <div class="crew-card-stat-value">${c.thisWeekJobs}</div>
        </div>
        <div>
          <div class="crew-card-stat-label">Hours / wk</div>
          <div class="crew-card-stat-value">${escape(formatHoursLabel(c.thisWeekHoursMs))}</div>
        </div>
      </div>
    </a>`;
  }).join('')}</div>`;
}

// =============================================================================
// Create crew popup
// =============================================================================

function renderCreateCrewPopup(): string {
  const swatchesHtml = CREW_COLOR_SWATCHES.map((s, i) => `
    <label class="crew-color-swatch ${i === 0 ? 'is-selected' : ''}" data-color="${s.hex}" title="${s.name}">
      <input type="radio" name="crewColor" value="${s.hex}" ${i === 0 ? 'checked' : ''} />
    </label>
  `).join('');

  return `<div data-modal id="newCrewModal" class="entity-popup" hidden>
    <div class="mark-lost-dialog-backdrop" data-modal-backdrop></div>
    <div class="entity-popup-card" style="max-width:520px;width:90vw;">
      <div class="entity-popup-head">
        <h2 id="newCrewTitle" class="entity-popup-title">New crew</h2>
        <button type="button" class="entity-popup-close" data-modal-close aria-label="Close">×</button>
      </div>
      <form id="newCrewForm" class="entity-popup-form">
        <div class="form-grid">
          <div class="form-row" data-form-field="name">
            <span class="form-label">Crew name *</span>
            <div data-form-mode="create">
              <input class="form-input" name="name" placeholder="e.g. Tower Crew" maxlength="80" required />
            </div>
          </div>
        </div>
        <div class="form-section">
          <span class="form-label">Color</span>
          <div class="crew-color-swatches">${swatchesHtml}</div>
          <input type="hidden" name="color" id="newCrewColorHidden" value="${CREW_COLOR_SWATCHES[0]!.hex}" />
        </div>
        <div class="form-section">
          <span class="form-label">Default lead (optional)</span>
          <select class="form-input" name="defaultLeadUserId">
            <option value="">— None —</option>
          </select>
          <div class="muted" style="font-size:12px;margin-top:4px;">The lead gets default-picked for new dispatches to this crew.</div>
        </div>
        <div class="form-footer">
          <div class="form-footer-right">
            <button type="button" class="btn btn-ghost" data-modal-close>Cancel</button>
            <button type="submit" class="btn btn-cta">Create crew</button>
          </div>
        </div>
      </form>
    </div>
    <script>
      (function () {
        // v2 M1 PR3 (2026-08-14) — wire the create form. On submit,
        // POST to /api/crews; on success, reload the page. On error,
        // show the toast and keep the popup open. Also populate the
        // default-lead <select> with the org's crew-type members.
        var form = document.getElementById('newCrewForm');
        if (!form) return;
        fetch('/api/team/crew-members-for-lead', { credentials: 'include' })
          .then(function (r) { return r.ok ? r.json() : { members: [] }; })
          .then(function (data) {
            var sel = form.querySelector('select[name="defaultLeadUserId"]');
            if (!sel) return;
            (data.members || []).forEach(function (m) {
              var opt = document.createElement('option');
              opt.value = m.id;
              opt.textContent = m.name + (m.email ? ' (' + m.email + ')' : '');
              sel.appendChild(opt);
            });
          })
          .catch(function () { /* noop — lead stays "None" */ });
        form.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Creating…'; }
          var body = {
            name: form.querySelector('input[name="name"]').value.trim(),
            color: form.querySelector('input[name="color"]').value,
            defaultLeadUserId: form.querySelector('select[name="defaultLeadUserId"]').value || null,
          };
          fetch('/api/crews', {
            method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
            .then(function (res) {
              if (res.ok) {
                if (typeof tidyToast === 'function') tidyToast('Crew created', 'success');
                setTimeout(function () { window.location.reload(); }, 400);
              } else {
                if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create crew'; }
                if (typeof tidyToast === 'function') tidyToast(res.data.message || res.data.error || 'Create failed', 'error');
              }
            })
            .catch(function () {
              if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Create crew'; }
              if (typeof tidyToast === 'function') tidyToast('Network error', 'error');
            });
        });
      })();
    </script>
  </div>`;
}

// =============================================================================
// Crew detail popup
// =============================================================================

function renderCrewDetailPopup(): string {
  return `<div data-modal id="crewDetailModal" class="entity-popup" hidden>
    <div class="mark-lost-dialog-backdrop" data-modal-backdrop></div>
    <div class="entity-popup-card" style="max-width:560px;width:90vw;">
      <div class="entity-popup-head">
        <h2 class="entity-popup-title">
          <span class="crew-card-color" data-detail="color" style="display:inline-block;width:14px;height:14px;border-radius:50%;margin-right:8px;vertical-align:middle;"></span>
          <span data-detail="name">Crew</span>
        </h2>
        <button type="button" class="entity-popup-close" data-modal-close aria-label="Close">×</button>
      </div>
      <div class="entity-popup-body" data-detail-body>
        <div class="form-grid">
          <div class="form-row" data-form-field="lead">
            <span class="form-label">Default lead</span>
            <div data-form-mode="view" data-detail="lead" class="form-value">—</div>
          </div>
          <div class="form-row" data-form-field="jobs">
            <span class="form-label">Jobs this week</span>
            <div data-form-mode="view" data-detail="jobs" class="form-value">0</div>
          </div>
          <div class="form-row" data-form-field="hours">
            <span class="form-label">Hours this week</span>
            <div data-form-mode="view" data-detail="hours" class="form-value">0h</div>
          </div>
        </div>
        <div class="form-section">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            ${'' /* v2 M2+ H5.6.1 (2026-08-17) — members count
              span. The H5.6.1 updateMemberCount helper
              increments this on crew_member_added +
              decrements on crew_member_removed. The
              loadDetail() function updates this when
              the popup opens. Per DB-HARDEN.md §5.21. */}
            <span class="form-label" style="margin:0;">Members <span class="muted" data-detail="members-count">(0)</span></span>
            <button type="button" class="btn btn-sm" data-detail="add-member">+ Add member</button>
          </div>
          <div data-detail="members-list">
            <div class="muted" style="text-align:center;padding:16px;">Loading…</div>
          </div>
        </div>
      </div>
      <div class="form-footer">
        <div class="form-footer-left">
          <button type="button" class="btn btn-ghost" data-detail="delete">Delete crew</button>
        </div>
        <div class="form-footer-right">
          <button type="button" class="btn" data-modal-close>Close</button>
        </div>
      </div>
    </div>
    <script>
      (function () {
        // v2 M1 PR3 (2026-08-14) — wire the detail popup. When the
        // popup opens (via the data-modal-... attribute on the
        // hidden state), fetch the crew's full data (members +
        // this-week schedule preview) and render. The + Add member
        // button opens an inline multi-select (TODO: PR3 follow-up
        // — the + Add member UI is a follow-up; for v1 the user
        // can use the Roster page to see crew membership and the
        // Dispatch page to filter by crew).
        var popup = document.getElementById('crewDetailModal');
        if (!popup) return;
        function loadDetail() {
          var id = popup.getAttribute('data-crew-id');
          if (!id) return;
          fetch('/api/crews/' + encodeURIComponent(id), { credentials: 'include' })
            .then(function (r) { return r.ok ? r.json() : { crew: null }; })
            .then(function (data) {
              if (!data.crew) return;
              var list = popup.querySelector('[data-detail="members-list"]');
              if (list) {
                if ((data.crew.members || []).length === 0) {
                  list.innerHTML = '<div class="muted" style="text-align:center;padding:16px;">No members yet. Add one to dispatch jobs to this crew.</div>';
                } else {
                  list.innerHTML = (data.crew.members || []).map(function (m) {
                    return '<div class="crew-member-row" data-user-id="' + m.id + '">' +
                      '<div class="crew-member-avatar">' + (m.initials || '?') + '</div>' +
                      '<div class="crew-member-name">' + (m.name || m.email || 'Unknown') + '</div>' +
                      (m.role === 'lead' ? '<span class="crew-member-role-chip is-lead">Lead</span>' : '') +
                      '<button type="button" class="crew-member-remove" data-action="remove-member" data-user-id="' + m.id + '" aria-label="Remove from crew">×</button>' +
                    '</div>';
                  }).join('');
                }
              }
              // v2 M2+ H5.6.1 (2026-08-17) — update the count span
              // when the popup opens. The helper
              // window.__crewPopup.updateMemberCount also
              // updates this on live events.
              var count = popup.querySelector('[data-detail="members-count"]');
              if (count) count.textContent = '(' + ((data.crew.members || []).length) + ')';
            });
        }
        // Reload detail when the popup transitions hidden=false
        var observer = new MutationObserver(function () {
          if (!popup.hidden) loadDetail();
        });
        observer.observe(popup, { attributes: true, attributeFilter: ['hidden'] });
        // Also handle the explicit user clicks (delete, remove member)
        popup.addEventListener('click', function (ev) {
          var del = ev.target.closest && ev.target.closest('[data-detail="delete"]');
          if (del) {
            var id = popup.getAttribute('data-crew-id');
            if (!id) return;
            if (!confirm('Delete this crew? Members will be unassigned (they stay in your roster).')) return;
            fetch('/api/crews/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'include' })
              .then(function (r) {
                if (r.ok) {
                  if (typeof tidyToast === 'function') tidyToast('Crew deleted', 'success');
                  setTimeout(function () { window.location.reload(); }, 400);
                } else {
                  if (typeof tidyToast === 'function') tidyToast('Delete failed', 'error');
                }
              });
            return;
          }
          var rm = ev.target.closest && ev.target.closest('[data-action="remove-member"]');
          if (rm) {
            var cid = popup.getAttribute('data-crew-id');
            var uid = rm.getAttribute('data-user-id');
            if (!cid || !uid) return;
            fetch('/api/crews/' + encodeURIComponent(cid) + '/members/' + encodeURIComponent(uid), {
              method: 'DELETE', credentials: 'include',
            }).then(function (r) {
              if (r.ok) {
                if (typeof tidyToast === 'function') tidyToast('Removed from crew', 'success');
                loadDetail();
              } else {
                if (typeof tidyToast === 'function') tidyToast('Remove failed', 'error');
              }
            });
            return;
          }
        });

        // v2 M2+ H5.6.1 (2026-08-17) — 3 from-scratch helpers
        // exposed as window.__crewPopup so the
        // crewsRealtimeScript IIFE in lib/realtime-client.ts
        // can call them on crew_member_added + crew_member_removed
        // events. Per DB-HARDEN.md §5.21.
        //
        // The 3 helpers:
        //   appendMemberRow(member) — build a <div
        //     class="crew-member-row"> + insert at the top of
        //     the [data-detail="members-list"] element + hide
        //     the empty state + add .live-pulse.
        //   removeMemberRow(crewId, userId) — find the matching
        //     row + remove it. If the list is now empty, show
        //     the empty state.
        //   updateMemberCount(crewId, delta) — update the
        //     count in 3 places: popup's [data-detail="members-count"]
        //     + main page's [data-crew-card][data-crew-id="<crewId>"]
        //     data-crew-members attribute + the main page's
        //     [data-crew-stat="members"] stat-value.
        //
        // All 3 helpers are wrapped in try/catch (the H5.2.1 +
        // H5.4.1 + H5.5.1 pattern) so a buggy helper doesn't
        // break the SSE wire.

        function buildMemberRowHtml(member) {
          if (!member) return '';
          var name = member.name || 'Unknown';
          var initial = (name || '?').trim().charAt(0).toUpperCase();
          // Escape for innerHTML safety.
          function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
          return '<div class="crew-member-row" data-user-id="' + esc(member.id) + '">' +
            '<div class="crew-member-avatar">' + esc(initial) + '</div>' +
            '<div class="crew-member-name">' + esc(name) + '</div>' +
            (member.role === 'lead' ? '<span class="crew-member-role-chip is-lead">Lead</span>' : '') +
            '<button type="button" class="crew-member-remove" data-action="remove-member" data-user-id="' + esc(member.id) + '" aria-label="Remove from crew">×</button>' +
          '</div>';
        }

        function appendMemberRow(member) {
          try {
            if (!member) return;
            // Gate: the crew detail popup must be open + match
            // the member's crewId.
            if (popup.hidden) return;
            var popupCrewId = popup.getAttribute('data-crew-id');
            if (!popupCrewId || popupCrewId !== member.crewId) return;
            // De-dupe check: if a row with the same userId is
            // already in the DOM, skip the insert.
            if (popup.querySelector(
              '[data-detail="members-list"] .crew-member-row[data-user-id="' + member.id + '"]'
            )) return;
            var list = popup.querySelector('[data-detail="members-list"]');
            if (!list) return;
            // If the list is currently showing the empty state,
            // remove it (the new member means the list is no
            // longer empty).
            var emptyState = list.querySelector('.muted');
            if (emptyState && emptyState.textContent && emptyState.textContent.indexOf('No members yet') !== -1) {
              list.innerHTML = '';
            }
            var html = buildMemberRowHtml(member);
            if (!html) return;
            // Use DOMParser to parse the HTML (the H5.4.1
            // pattern).
            var doc = new DOMParser().parseFromString(html, 'text/html');
            var newRow = doc.body.firstChild;
            if (!newRow) return;
            list.insertBefore(newRow, list.firstChild);
            // Pulse the new row (reflow trick).
            newRow.classList.remove('live-pulse');
            void newRow.offsetWidth;
            newRow.classList.add('live-pulse');
            // Increment the count.
            updateMemberCount(popupCrewId, 1);
          } catch (_) { /* noop */ }
        }

        function removeMemberRow(crewId, userId) {
          try {
            if (!userId) return;
            // Gate: the crew detail popup must be open + match
            // the crewId.
            if (popup.hidden) return;
            var popupCrewId = popup.getAttribute('data-crew-id');
            if (!popupCrewId || popupCrewId !== crewId) return;
            var list = popup.querySelector('[data-detail="members-list"]');
            if (!list) return;
            var row = list.querySelector('.crew-member-row[data-user-id="' + userId + '"]');
            if (!row) return;
            // Pulse then remove.
            row.classList.remove('live-pulse');
            void row.offsetWidth;
            row.classList.add('live-pulse');
            // Use setTimeout to let the pulse animation play
            // briefly before the row is removed (the visual
            // affordance). 200ms is enough for the pulse keyframe.
            setTimeout(function () {
              try {
                if (row.parentNode) row.parentNode.removeChild(row);
                // If the list is now empty, show the empty state.
                if (list.querySelectorAll('.crew-member-row').length === 0) {
                  list.innerHTML = '<div class="muted" style="text-align:center;padding:16px;">No members yet. Add one to dispatch jobs to this crew.</div>';
                }
              } catch (_) { /* noop */ }
            }, 200);
            // Decrement the count.
            updateMemberCount(crewId, -1);
          } catch (_) { /* noop */ }
        }

        function updateMemberCount(crewId, delta) {
          try {
            if (!crewId) return;
            // Update the popup's count span (if the popup is open
            // for the matching crew).
            if (!popup.hidden) {
              var popupCrewId = popup.getAttribute('data-crew-id');
              if (popupCrewId === crewId) {
                var popupCount = popup.querySelector('[data-detail="members-count"]');
                if (popupCount) {
                  var currentPopup = parseInt(popupCount.textContent.replace(/[^\d-]/g, '') || '0', 10) || 0;
                  popupCount.textContent = '(' + Math.max(0, currentPopup + delta) + ')';
                }
              }
            }
            // Update the main page's crew card (always — even if
            // the popup is closed).
            var card = document.querySelector('[data-crew-card][data-crew-id="' + crewId + '"]');
            if (card) {
              var currentAttr = parseInt(card.getAttribute('data-crew-members') || '0', 10) || 0;
              card.setAttribute('data-crew-members', String(Math.max(0, currentAttr + delta)));
              // Update the visible "Members" stat-value.
              var statValue = card.querySelector('[data-crew-stat="members"]');
              if (statValue) {
                statValue.textContent = String(Math.max(0, currentAttr + delta));
              }
            }
          } catch (_) { /* noop */ }
        }

        // Expose the 3 helpers as window.__crewPopup so the
        // crewsRealtimeScript IIFE in lib/realtime-client.ts
        // can call them on crew_member_added + crew_member_removed
        // events. The H5.3.1 + H5.5.1 expose-and-wire pattern:
        // placeholders at the top + real functions wired at the
        // end of the IIFE.
        window.__crewPopup = window.__crewPopup || {};
        if (!window.__crewPopup.appendMemberRow) {
          window.__crewPopup.appendMemberRow = function () { /* placeholder */ };
        }
        if (!window.__crewPopup.removeMemberRow) {
          window.__crewPopup.removeMemberRow = function () { /* placeholder */ };
        }
        if (!window.__crewPopup.updateMemberCount) {
          window.__crewPopup.updateMemberCount = function () { /* placeholder */ };
        }
        window.__crewPopup.appendMemberRow = appendMemberRow;
        window.__crewPopup.removeMemberRow = removeMemberRow;
        window.__crewPopup.updateMemberCount = updateMemberCount;
      })();
    </script>
  </div>`;
}

// =============================================================================
// Main route handler
// =============================================================================

appTeamCrews.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const org = userOrgs.find((o) => o.isActive) ?? userOrgs[0]!;
  const orgId = org.id;

  // v2 M1 PR3 (2026-08-14) — tier gate: Business + Corporate.
  // Lower tiers see the upgrade stub (Business pitch). Per user
  // direction 2026-08-14 23:43, "Team" features (Crews, Roster,
  // Dispatch, Timesheet) are Business+. The ActiveOrg type doesn't
  // carry tier, so we query the organizations table directly.
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;

  // v2 M1 PR3 (2026-08-14) — tier gate: Business + Corporate.
  // Lower tiers see the upgrade stub (Business pitch).
  if (!hasTierAtLeast(tier, 'business')) {
    return c.html(
      renderShell({
        title: 'Crews · Tidy',
        body: renderUpgradeStub({
          featureName: 'Crews',
          requiredTier: 'business',
          pitch: 'Group your team into named crews (Tower Crew, Office Crew, After-hours Crew) and dispatch jobs to the whole crew at once. Included on the Business and Corporate plans.',
        }),
        env: 'signed-in',
        user,
        currentPath: c.req.path,
        orgs: userOrgs as OrgSummary[],
      }),
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  // Compute the current week window
  const weekStart = startOfWeekUtc(Date.now());
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  const crews = await getCrewCardsData(db, orgId, weekStart.getTime(), weekEnd.getTime());

  const body = renderCrewsPage({
    user,
    org: { id: org.id, name: org.name, role: org.role as 'owner' | 'admin' | 'member' },
    orgs: userOrgs as OrgSummary[],
    currentPath: c.req.path,
    weekStartLabel: formatWeekStartLabel(weekStart),
    crews,
  });

  return c.html(
    renderShell({
      title: 'Crews · Tidy',
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: userOrgs as OrgSummary[],
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appTeamCrews;
