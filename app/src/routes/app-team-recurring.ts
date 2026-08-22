/**
 * /app/team/recurring — recurring schedule rules index page
 * (v2 M3.5 §12.3, Task #12, shipped 2026-08-20).
 *
 * Lists every active recurring series for the active org. Each row
 * shows the building + crew member + the cadence (days of week) +
 * the materialization horizon (first + next entry dates) +
 * quick-action buttons:
 *   - "View" → /app/team/recurring/:ruleId (detail page with upcoming
 *     entries + extend/cancel)
 *
 * The page is part of the Team popup (added to TEAM_SUBTABS). It
 * mirrors the dispatch day-view pattern: read the active series
 * via GET /api/recurring-rules, render a list with cream-card
 * styling, link out to the detail page.
 *
 * Tier gate: Business+ (matches /api/recurring-rules).
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { createAuth } from '../lib/auth';
import {
  escape,
  renderShell,
  type SessionUser,
  type OrgSummary,
} from '../lib/page';
import {
  loadUserOrgs,
  getTrialState,
  type AppContext,
} from '../lib/auth-middleware';
import { listRecurringSeries } from '../lib/schedule';

const appTeamRecurring = new Hono<{
  Bindings: AppContext['Bindings'];
  Variables: { user: SessionUser | null };
}>();

appTeamRecurring.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function fmtDateUtc(ms: number | null): string {
  if (ms === null) return '—';
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${h}:${mi} UTC`;
}

function fmtDays(days: number[]): string {
  if (days.length === 0) return '—';
  return days.map((d) => DAY_NAMES[d] ?? '?').join(' · ');
}

/**
 * GET /app/team/recurring
 *
 * Lists all active recurring series. Empty state when no
 * recurring rules exist (the operator hasn't created one yet via
 * the schedule page's recurrence picker).
 */
appTeamRecurring.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');
  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/app');
  const trial = await getTrialState(c, activeOrg.id);

  const db = getDb(c.env.DB);
  // Look up building + crew names so we can render the list
  // without the client having to fan out N+1 queries.
  const series = await listRecurringSeries(db, activeOrg.id);

  // Build a name lookup map. One query for all buildings + one for
  // all crew members referenced by the series — keeps the page
  // render snappy.
  const buildingIds = [...new Set(series.map((s) => s.buildingId))];
  const crewUserIds = [...new Set(series.map((s) => s.crewUserId))];
  const buildingNameById = new Map<string, string>();
  const crewNameById = new Map<string, string>();
  if (buildingIds.length > 0) {
    const bRows = await db
      .select({ id: schema.buildings.id, name: schema.buildings.name })
      .from(schema.buildings);
    for (const r of bRows) buildingNameById.set(r.id, r.name);
  }
  if (crewUserIds.length > 0) {
    const cRows = await db
      .select({ id: schema.user.id, name: schema.user.name })
      .from(schema.user);
    for (const r of cRows) crewNameById.set(r.id, r.name);
  }

  const rows = series.length === 0
    ? `<div class="cream-card" style="padding:32px;text-align:center;">
        <div style="font-size:32px;color:#a78bfa;margin-bottom:8px;" aria-hidden="true">↻</div>
        <h2 style="margin:0 0 8px;font-size:18px;">No recurring schedules yet</h2>
        <p style="margin:0 0 16px;color:#4a4458;">
          Open a date on the schedule page + click "New entry" + enable
          "Repeat weekly" + pick the days. The system materializes
          the entries + extends the horizon nightly so the operator
          always sees 30+ days of upcoming jobs.
        </p>
        <a class="btn-cta" href="/app/schedule?new=1" style="display:inline-block;text-decoration:none;">
          Open the schedule page
        </a>
      </div>`
    : `<div class="cream-card" style="margin-bottom:16px;">
        <table class="recurring-list-table" style="width:100%;border-collapse:collapse;">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid #e7e1ec;">
              <th style="padding:10px 12px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Building</th>
              <th style="padding:10px 12px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Crew</th>
              <th style="padding:10px 12px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Days</th>
              <th style="padding:10px 12px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;text-align:right;">Entries</th>
              <th style="padding:10px 12px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">First</th>
              <th style="padding:10px 12px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;">Next</th>
              <th style="padding:10px 12px;font-size:12px;letter-spacing:0.04em;text-transform:uppercase;color:#6a607a;text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${series.map((s) => {
              const buildingName = buildingNameById.get(s.buildingId) ?? '(missing building)';
              const crewName = crewNameById.get(s.crewUserId) ?? '(missing crew)';
              const nextLabel = s.nextStartAt ? fmtDateUtc(s.nextStartAt) : '— (cancelled or exhausted)';
              return `<tr style="border-bottom:1px solid rgba(36,21,56,0.06);" data-rule-id="${escapeAttr(s.ruleId)}">
                <td style="padding:12px;font-weight:500;">${escape(buildingName)}</td>
                <td style="padding:12px;color:#4a4458;">${escape(crewName)}</td>
                <td style="padding:12px;color:#4a4458;">${escape(fmtDays(s.daysOfWeek))}</td>
                <td style="padding:12px;text-align:right;color:#4a4458;">${s.activeEntryCount}<span style="color:rgba(36,21,56,0.72);">/${s.entryCount}</span></td>
                <td style="padding:12px;color:#4a4458;font-size:13px;">${fmtDateUtc(s.firstStartAt)}</td>
                <td style="padding:12px;color:#4a4458;font-size:13px;">${escape(nextLabel)}</td>
                <td style="padding:12px;text-align:right;">
                  <a class="btn-ghost btn-sm" href="/app/team/recurring/${escapeAttr(s.ruleId)}" style="text-decoration:none;">View</a>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;

  const body = `
    <div style="max-width:880px;">
      <h1 style="margin:0 0 8px;font-size:24px;font-weight:600;">Recurring schedules</h1>
      <p style="margin:0 0 24px;color:#4a4458;">
        Every active recurring series for ${escape(activeOrg.name)}.
        The nightly cron extends the materialization horizon by 2 weeks
        for any rule with future entries.
      </p>
      ${rows}
    </div>
    <style>
      .recurring-list-table tbody tr:hover { background: rgba(102, 51, 153, 0.04); }
      .btn-ghost.btn-sm { padding: 6px 10px; border: 1px solid #c8c1d6; border-radius: 6px; font-size: 13px; color: #1f1530; background: #ffffff; }
      .btn-ghost.btn-sm:hover { background: #f4f1f8; }
    </style>
  `;

  return c.html(
    renderShell({
      title: `Recurring schedules · ${activeOrg.name}`,
      body,
      env: 'signed-in',
      user,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' },
  );
});

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export default appTeamRecurring;