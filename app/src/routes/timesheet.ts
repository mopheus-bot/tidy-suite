/**
 * /app/team/timesheet + /app/team/timesheet.csv + /api/timesheet —
 * M3 office-side timesheet view.
 *
 * Per NAV-RESTRUCTURE PR 4 (2026-08-11), the office-side M3
 * surfaces moved from /app/timesheet to /app/team/timesheet.
 * The crew surface (magic-link auth) stays at /app/crew.
 *
 * Office view of crew time entries. Filter by date range, crew
 * member, building. Totals row at the bottom. CSV export at
 * /app/team/timesheet.csv.
 *
 * URL shape (HTML):
 *   /app/team/timesheet                                — this week, all crew
 *   /app/team/timesheet?from=&to=&crew=&building=     — filtered
 *
 * URL shape (CSV):
 *   /app/team/timesheet.csv?from=&to=&crew=&building=  — same filters
 *
 * Cost calculation: hours × wage. Wage comes from the org's
 * default price profile (`priceProfiles.wagePerHourCents`).
 * Fallback: $20/hr (2000 cents) if no default profile.
 *
 * Tier gate: corporate only. Below corporate: upsell card.
 *
 * v0.9.1 brand: cream cards + ink table on a dark page (matches
 * the schedule week view). Search/sort/filter bar at the top.
 * Totals row sticky at the bottom of the table.
 */
import { Hono } from 'hono';
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState, hasTierAtLeast, type Tier } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, buildHref, type SortDir, sortDropdown as sharedSortDropdown } from '../lib/list';

const appTimesheet = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appTimesheet.use('*', async (c, next) => {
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

function startOfWeekUtc(ms: number): Date {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  const dow = d.getUTCDay();
  const daysSinceMon = (dow + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMon);
  return d;
}

function formatTime(ms: number | null | undefined): string {
  if (ms == null) return '—';
  const d = new Date(ms);
  return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}`;
}

function formatDateUtc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const c = abs - dollars * 100;
  return `${sign}$${dollars.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function escapeAttr(s: string): string {
  return s.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeCsv(s: string | number | null | undefined): string {
  if (s == null) return '';
  const str = String(s);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

type Row = {
  id: string;
  dateUtc: string;
  crewId: string;
  crewName: string;
  buildingId: string | null;
  buildingName: string;
  clockInAt: number;
  clockOutAt: number | null;
  hours: number; // decimal hours
  costCents: number;
  geofencePass: number | null; // 1/0/null
  forced: boolean;
};

async function loadTimesheetRows(opts: {
  db: ReturnType<typeof getDb>;
  orgId: string;
  fromMs: number;
  toMs: number;
  crewId: string | null;
  buildingId: string | null;
  wagePerHourCents: number;
}): Promise<{ rows: Row[]; totals: { hours: number; costCents: number; count: number; forced: number; geofenceFail: number } }> {
  const { db, orgId, fromMs, toMs, crewId, buildingId, wagePerHourCents } = opts;

  // Fetch time entries in the window.
  const filterConds = [
    eq(schema.timeEntries.orgId, orgId),
    gte(schema.timeEntries.clockInAt, new Date(fromMs)),
    lte(schema.timeEntries.clockInAt, new Date(toMs)),
  ];
  if (crewId) filterConds.push(eq(schema.timeEntries.userId, crewId));
  if (buildingId) filterConds.push(eq(schema.timeEntries.buildingId, buildingId));

  const entries = await db
    .select({
      t: schema.timeEntries,
      u: schema.user,
      b: schema.buildings,
    })
    .from(schema.timeEntries)
    .innerJoin(schema.user, eq(schema.timeEntries.userId, schema.user.id))
    .leftJoin(schema.buildings, eq(schema.timeEntries.buildingId, schema.buildings.id))
    .where(and(...filterConds))
    .orderBy(schema.timeEntries.clockInAt);

  const rows: Row[] = entries.map((r) => {
    const inMs = r.t.clockInAt instanceof Date ? r.t.clockInAt.getTime() : Number(r.t.clockInAt);
    const outMs = r.t.clockOutAt
      ? r.t.clockOutAt instanceof Date ? r.t.clockOutAt.getTime() : Number(r.t.clockOutAt)
      : null;
    // For still-open entries, the cost calculation treats the
    // open interval as continuing up to "now" so the timesheet
    // shows a live running total. The office sees the entry as
    // "in progress" via the missing clockOutAt.
    const endMs = outMs ?? Date.now();
    const hoursRaw = (endMs - inMs) / (1000 * 60 * 60);
    // Round to 2 decimals for display.
    const hours = Math.round(hoursRaw * 100) / 100;
    const costCents = Math.round(hoursRaw * wagePerHourCents);
    return {
      id: r.t.id,
      dateUtc: formatDateUtc(inMs),
      crewId: r.t.userId,
      crewName: r.u.name,
      buildingId: r.t.buildingId,
      buildingName: r.b?.name ?? '(no building)',
      clockInAt: inMs,
      clockOutAt: outMs,
      hours,
      costCents,
      geofencePass: r.t.geofencePass,
      forced: r.t.geofencePass === 0,
    };
  });

  const totals = rows.reduce(
    (acc, r) => {
      acc.hours += r.hours;
      acc.costCents += r.costCents;
      acc.count += 1;
      if (r.forced) acc.forced += 1;
      if (r.geofencePass === 0) acc.geofenceFail += 1;
      return acc;
    },
    { hours: 0, costCents: 0, count: 0, forced: 0, geofenceFail: 0 }
  );
  totals.hours = Math.round(totals.hours * 100) / 100;

  return { rows, totals };
}

// =============================================================================
// GET /app/team/timesheet  (mounted at /app/team/timesheet, see src/index.ts:192)
// =============================================================================

appTimesheet.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/');

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.redirect('/');
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };
  const trial = await getTrialState(c, org.id);

  const db = getDb(c.env.DB);

  // Corporate-only gate.
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'corporate')) {
    return c.html(
      renderShell({
        title: `Timesheet · ${org.name}`,
        body: `
          <div class="shell" style="max-width:720px;margin:0 auto;">
            <div class="page-head" style="margin-bottom:16px;">
              <div>
                <span class="eyebrow">Crew</span>
                <h1 style="margin-top:8px;">Timesheet</h1>
              </div>
            </div>
            <div class="cream-card" style="padding:32px;text-align:center;">
              <h2 style="margin:0 0 8px;font-size:22px;">Timesheet is a Corporate feature</h2>
              <p style="margin:0 0 20px;color:rgba(0,0,0,0.65);">Upgrade to Corporate to see your crew's hours, total cost, and export to CSV for payroll.</p>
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

  // Filters.
  const fromQuery = Number(c.req.query('from'));
  const toQuery = Number(c.req.query('to'));
  const crewQuery = c.req.query('crew') ?? '';
  const buildingQuery = c.req.query('building') ?? '';

  const weekStart = startOfWeekUtc(Date.now());
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  const fromMs = Number.isFinite(fromQuery) ? fromQuery : weekStart.getTime();
  const toMs = Number.isFinite(toQuery) ? toQuery : weekEnd.getTime();

  // Wage = default price profile's wagePerHourCents. Fallback 2000.
  const wageRow = await db
    .select({ wage: schema.priceProfiles.wagePerHourCents })
    .from(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.orgId, org.id), eq(schema.priceProfiles.isDefault, true)))
    .limit(1);
  const wagePerHourCents = wageRow[0]?.wage ?? 2000;

  const { rows, totals } = await loadTimesheetRows({
    db,
    orgId: org.id,
    fromMs,
    toMs,
    crewId: crewQuery || null,
    buildingId: buildingQuery || null,
    wagePerHourCents,
  });

  // Filter dropdowns.
  const crewRows = await db
    .select({ id: schema.user.id, name: schema.user.name })
    .from(schema.members)
    .innerJoin(schema.user, eq(schema.members.userId, schema.user.id))
    .where(and(eq(schema.members.orgId, org.id), eq(schema.members.type, 'crew')))
    .orderBy(schema.user.name);
  const buildingRows = await db
    .select({ id: schema.buildings.id, name: schema.buildings.name })
    .from(schema.buildings)
    .where(eq(schema.buildings.orgId, org.id))
    .orderBy(schema.buildings.name);

  const crewOptions = [
    `<option value="">All crew</option>`,
    ...crewRows.map((c) => `<option value="${escapeAttr(c.id)}" ${c.id === crewQuery ? 'selected' : ''}>${escape(c.name)}</option>`),
  ].join('');
  const buildingOptions = [
    `<option value="">All buildings</option>`,
    ...buildingRows.map((b) => `<option value="${escapeAttr(b.id)}" ${b.id === buildingQuery ? 'selected' : ''}>${escape(b.name)}</option>`),
  ].join('');

  // Geofence status icon helper.
  const geoIcon = (row: Row) => {
    if (row.forced) return `<span class="geo geo-forced" title="Office force-clock-in (GPS not verified)">!</span>`;
    if (row.geofencePass === 1) return `<span class="geo geo-pass" title="GPS verified, inside geofence">✓</span>`;
    if (row.geofencePass === 0) return `<span class="geo geo-fail" title="Outside geofence">✗</span>`;
    return `<span class="geo geo-na" title="No GPS check (radius=0 or no building)">—</span>`;
  };

  const body = `
    <div class="shell timesheet-shell">
      <div class="page-head" style="margin-bottom:16px;">
        <div>
          <span class="eyebrow">Crew</span>
          <h1 style="margin-top:8px;">Timesheet</h1>
        </div>
        <div class="action-bar">
          <a class="btn btn-ghost" href="/app/team/timesheet.csv?from=${fromMs}&to=${toMs}${crewQuery ? `&crew=${escapeAttr(crewQuery)}` : ''}${buildingQuery ? `&building=${escapeAttr(buildingQuery)}` : ''}">Export CSV</a>
        </div>
      </div>

      <form class="filter-bar" method="get" action="/app/team/timesheet">
        <div class="filter-field">
          <label for="from">From</label>
          <input id="from" name="from" type="date" value="${formatDateUtc(fromMs)}" />
        </div>
        <div class="filter-field">
          <label for="to">To</label>
          <input id="to" name="to" type="date" value="${formatDateUtc(toMs - 24 * 60 * 60 * 1000)}" />
        </div>
        <div class="filter-field">
          <label for="crew">Crew</label>
          <select id="crew" name="crew">${crewOptions}</select>
        </div>
        <div class="filter-field">
          <label for="building">Building</label>
          <select id="building" name="building">${buildingOptions}</select>
        </div>
        <div class="filter-actions">
          <button class="btn-amber" type="submit">Apply</button>
          <a class="btn btn-ghost" href="/app/team/timesheet">Reset</a>
        </div>
      </form>

      <div class="cream-card" style="padding:0;overflow:hidden;">
        ${rows.length === 0 ? `
          <div style="padding:40px 20px;text-align:center;color:rgba(0,0,0,0.6);">
            <p style="margin:0;">No time entries in this date range.</p>
            <p class="muted" style="margin:6px 0 0;font-size:13px;">Once your crew clocks in, their hours will show up here.</p>
          </div>
        ` : `
          <table class="timesheet-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Crew</th>
                <th>Building</th>
                <th>Clock in</th>
                <th>Clock out</th>
                <th class="num">Hours</th>
                <th class="num">Cost</th>
                <th>GPS</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((r) => `
                <tr data-row-id="${escapeAttr(r.id)}">
                  <td>${escape(r.dateUtc)}</td>
                  <td>${escape(r.crewName)}</td>
                  <td>${escape(r.buildingName)}</td>
                  <td class="mono">${escape(formatTime(r.clockInAt))}</td>
                  <td class="mono">${r.clockOutAt ? escape(formatTime(r.clockOutAt)) : '<span class="muted">in progress</span>'}</td>
                  <td class="num">${r.hours.toFixed(2)}</td>
                  <td class="num">${escape(formatCents(r.costCents))}</td>
                  <td>${geoIcon(r)}</td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="5" class="totals-label">Totals (${totals.count} ${totals.count === 1 ? 'entry' : 'entries'})</td>
                <td class="num"><strong>${totals.hours.toFixed(2)}</strong></td>
                <td class="num"><strong>${escape(formatCents(totals.costCents))}</strong></td>
                <td class="muted" style="font-size:11px;">${totals.forced > 0 ? `${totals.forced} forced` : ''}</td>
              </tr>
            </tfoot>
          </table>
        `}
      </div>
    </div>

    <style>
      .timesheet-shell { max-width: 1200px; margin: 0 auto; }
      .filter-bar {
        display: flex; align-items: end; gap: 12px;
        margin-bottom: 20px; flex-wrap: wrap;
        background: var(--ink-2);
        border: 1px solid var(--rule);
        border-radius: 12px;
        padding: 16px 20px;
      }
      .filter-field { display: flex; flex-direction: column; gap: 4px; }
      .filter-field label { font-size: 12px; color: var(--paper-3); font-family: 'JetBrains Mono', ui-monospace, monospace; letter-spacing: 0.04em; text-transform: uppercase; }
      .filter-field input, .filter-field select {
        background: rgba(255, 255, 255, 0.06); color: var(--paper);
        border: 1px solid var(--rule); border-radius: 8px;
        padding: 8px 12px; font-family: inherit; font-size: 14px;
        outline: none;
      }
      .filter-field input:focus, .filter-field select:focus {
        border-color: var(--primary);
      }
      .filter-actions { display: flex; gap: 8px; margin-left: auto; }
      .timesheet-table {
        width: 100%; border-collapse: collapse;
        font-size: 14px;
      }
      .timesheet-table th, .timesheet-table td {
        text-align: left;
        padding: 12px 16px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.08);
      }
      .timesheet-table th {
        font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase;
        color: rgba(0, 0, 0, 0.55);
        font-family: 'JetBrains Mono', ui-monospace, monospace;
        font-weight: 500;
        background: rgba(0, 0, 0, 0.02);
      }
      .timesheet-table .num { text-align: right; font-family: 'JetBrains Mono', ui-monospace, monospace; }
      .timesheet-table .mono { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 13px; }
      .timesheet-table tbody tr:hover { background: rgba(0, 0, 0, 0.02); }
      .timesheet-table tfoot td {
        border-top: 2px solid rgba(0, 0, 0, 0.12);
        border-bottom: 0;
        background: rgba(0, 0, 0, 0.04);
        font-weight: 500;
      }
      .timesheet-table .totals-label { text-align: right; color: rgba(0, 0, 0, 0.7); }
      .geo { display: inline-block; width: 22px; height: 22px; line-height: 22px; text-align: center; border-radius: 50%; font-size: 13px; font-weight: 600; }
      .geo-pass { background: rgba(107, 158, 110, 0.2); color: #2f5d33; }
      .geo-fail { background: rgba(199, 90, 60, 0.2); color: #6b2a18; }
      .geo-forced { background: rgba(232, 184, 71, 0.2); color: #8b6914; }
      .geo-na { background: rgba(139, 126, 112, 0.18); color: #4a4135; }
    </style>
  `;

  return c.html(
    renderShell({
      title: `Timesheet · ${org.name}`,
      body,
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
});

// =============================================================================
// GET /app/team/timesheet.csv — CSV export (mounted at /app/team/timesheet.csv,
// separate sub-app so the path with .csv suffix parses correctly)
// matches the URL the user actually hits).
// =============================================================================

const appTimesheetCsv = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appTimesheetCsv.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

appTimesheetCsv.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.text('Sign in first.', 401);

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrg = orgs.find((o) => o.isActive) ?? orgs[0];
  if (!activeOrg) return c.text('No active org.', 400);
  const org = { id: activeOrg.id, name: activeOrg.name, role: activeOrg.role };

  const db = getDb(c.env.DB);

  // Tier gate.
  const tierRow = await db
    .select({ tier: schema.organizations.tier })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, org.id))
    .limit(1);
  const tier = (tierRow[0]?.tier ?? 'free') as Tier;
  if (!hasTierAtLeast(tier, 'corporate')) {
    return c.text('Timesheet is a Corporate feature.', 402);
  }

  const fromQuery = Number(c.req.query('from'));
  const toQuery = Number(c.req.query('to'));
  const crewQuery = c.req.query('crew') ?? '';
  const buildingQuery = c.req.query('building') ?? '';

  const weekStart = startOfWeekUtc(Date.now());
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  const fromMs = Number.isFinite(fromQuery) ? fromQuery : weekStart.getTime();
  const toMs = Number.isFinite(toQuery) ? toQuery : weekEnd.getTime();

  const wageRow = await db
    .select({ wage: schema.priceProfiles.wagePerHourCents })
    .from(schema.priceProfiles)
    .where(and(eq(schema.priceProfiles.orgId, org.id), eq(schema.priceProfiles.isDefault, true)))
    .limit(1);
  const wagePerHourCents = wageRow[0]?.wage ?? 2000;

  const { rows, totals } = await loadTimesheetRows({
    db, orgId: org.id, fromMs, toMs,
    crewId: crewQuery || null, buildingId: buildingQuery || null,
    wagePerHourCents,
  });

  // CSV body. One row per entry, plus a Totals row.
  const lines: string[] = [];
  lines.push([
    'date', 'crew', 'building', 'clock_in', 'clock_out', 'hours', 'cost_cents', 'gps',
  ].map(escapeCsv).join(','));
  for (const r of rows) {
    const gps = r.forced ? 'forced' : r.geofencePass === 1 ? 'pass' : r.geofencePass === 0 ? 'fail' : 'na';
    lines.push([
      r.dateUtc,
      r.crewName,
      r.buildingName,
      formatTime(r.clockInAt),
      r.clockOutAt ? formatTime(r.clockOutAt) : 'in_progress',
      r.hours.toFixed(2),
      r.costCents,
      gps,
    ].map(escapeCsv).join(','));
  }
  lines.push([
    'TOTAL', `${totals.count} entries`, '', '', '',
    totals.hours.toFixed(2), totals.costCents,
    `${totals.forced} forced`,
  ].map(escapeCsv).join(','));

  const body = lines.join('\n') + '\n';
  const fromDate = formatDateUtc(fromMs);
  const toDate = formatDateUtc(toMs - 24 * 60 * 60 * 1000);
  const filename = `tidy-timesheet-${fromDate}-to-${toDate}.csv`;

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
    },
  });
});

export default appTimesheet;
export { appTimesheetCsv };
