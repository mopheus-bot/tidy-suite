/**
 * IA-V3 PR-B (2026-08-14) + v2 M1 PR1b (2026-08-14) — Customers
 * Overview at `/app/customers`.
 *
 * Per archive/IA-V3.md §2 + V2-M1.md §2.2 + §2.6: the Customers Overview
 * is the section home for the Customers flow (post-sale
 * relationships). It's a curated landing page (NOT user-
 * customizable — that's the Dashboard at `/app`). The page shows:
 *
 *   1. Outstanding invoices (aging buckets: 0-30 / 31-60 / 61-90
 *      / 90+ days overdue). Real, since v0.7.x.
 *   2. Active visits this week — `schedule_entries` in the next
 *      7 days, top 3 with customer + day. Real since v2 M1 PR1b
 *      (replaces the v0.7.10-era "Recent customers" placeholder).
 *   3. Recent communications — `email_log` WHERE customerId IS
 *      NOT NULL, top 3 with subject + recipient + relative time.
 *      Real since v2 M1 PR1b (fills the v0.7.10-era placeholder).
 *   4. Top customers by revenue — top 5 customers by
 *      `sum(invoices.total_cents)`, rendered as a horizontal bar
 *      chart. Per V2-M1.md §10.0 (locked Q2.3) — the user
 *      picked this over the original "Active contracts" placeholder.
 *   5. Quick action — "Add customer" CTA.
 *
 * v2 M1 PR1b applies the dashboard visual identity (per
 * V2-M1.md §0.5.11): 4 × 40×40 `.icon-circle` (one per
 * cream-card-sm child), page-head buttons swapped from
 * `.btn-primary`/`.btn` to `.dash-empty-cta`/`.dash-btn-ghost`.
 * The 3 new widget render functions add ~120 lines; the
 * page-head + 4 icon-circles are inline SVG with the
 * `.icon-circle` class + 24×24 Heroicons paths.
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { requireAuth, loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';

// IA-V3 PR-B (2026-08-14): Variables.user is nullable
// (SessionUser | null) to match `loadUserOrgs`'s expected Context
// type. The requireAuth() middleware below guarantees user is
// non-null after it runs, but Hono's type system doesn't narrow
// the type across the middleware boundary. The route handler
// checks for null defensively (no-op in production).
const appCustomersOverview = new Hono<{ Bindings: Env; Variables: { user: SessionUser | null } }>();

// IA-V3 PR-B (2026-08-14): middleware scoped to `/` (the sub-app
// root) NOT `*` (all sub-paths). Why: the V3 sub-paths under
// /app/customers (e.g. /app/customers/list, /app/customers/invoices)
// ship in later PRs (PR-C through PR-G per archive/IA-V3.md §9.5). Until
// then, those sub-paths should fall through to the parent app's
// notFound handler and return 404 — NOT enter the Overview's
// auth-gated route stack. If we used `*`, the auth middleware
// would run for every sub-path, including paths the Overview
// doesn't handle, which would 500 on the first auth check
// (missing session in tests) instead of 404.
//
// Production behavior is unchanged: the Overview only has a `GET /`
// route, so `/` is the only path that ever reaches a route
// handler. Sub-paths like /app/customers/list 404 from the parent.
appCustomersOverview.use('/', requireAuth);

appCustomersOverview.get('/', async (c) => {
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

  // ----- 1. Customer count + recent customers -----
  const totalCustomersRow = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId));
  const totalCustomers = Number(totalCustomersRow[0]?.count ?? 0);

  // ----- 2. Outstanding invoices by aging bucket -----
  // Aging buckets (per archive/IA-V3.md §2):
  //   0-30  : not yet overdue, due in the next 30 days OR just past due
  //   31-60 : 1-30 days overdue
  //   61-90 : 31-60 days overdue
  //   90+   : 60+ days overdue
  //
  // We compute the age as (now - due_date) in days. Invoices with
  // status 'paid' are excluded. We do a single query that returns
  // the sum + count per bucket.
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const outstandingInvoices = await db
    .select({
      id: schema.invoices.id,
      number: schema.invoices.invoiceNumber,
      totalCents: schema.invoices.totalCents,
      dueDate: schema.invoices.dueDate,
      customerId: schema.invoices.customerId,
    })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.orgId, orgId),
        // Exclude paid + void. Sent + overdue are the live set.
        sql`${schema.invoices.status} IN ('sent', 'overdue')`,
      ),
    )
    .orderBy(schema.invoices.dueDate);
  const aging = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  let agingTotalCents = 0;
  for (const inv of outstandingInvoices) {
    // Invoices with no due date fall in the 0-30 bucket (treat as
    // "not yet overdue, no date set"). This is the friendliest
    // default — the user can see the total and drill in to fix.
    const daysOverdue = inv.dueDate ? Math.floor((now - inv.dueDate.getTime()) / day) : 0;
    let bucket: keyof typeof aging;
    if (daysOverdue <= 30) bucket = '0-30';
    else if (daysOverdue <= 60) bucket = '31-60';
    else if (daysOverdue <= 90) bucket = '61-90';
    else bucket = '90+';
    aging[bucket] += inv.totalCents;
    agingTotalCents += inv.totalCents;
  }

  // ----- 3. (v2 M1 PR1b) Active visits this week + recent comms + top customers -----
  // All 3 widgets are REAL as of v2 M1 PR1b. The placeholders
  // that shipped in v0.7.10 ("Recent customers" + "Upcoming visits"
  // + "Recent communications") are replaced with these reads.
  // schedule_entries + email_log are the relevant tables.
  // The Top customers by revenue chart is a new aggregation
  // query on `invoices.total_cents` grouped by `customer_id`.
  //
  // ----- Render the page -----
  const agingHtml = renderAging(aging, agingTotalCents);
  const activeVisitsHtml = await renderActiveVisitsThisWeek(db, orgId, now, day);
  const recentCommsHtml = await renderRecentComms(db, orgId, now);
  const topCustomersHtml = await renderTopCustomersByRevenue(db, orgId);

  const body = `<div class="shell">
    <div class="page-head">
      <div>
        <div class="eyebrow">Customers</div>
        <h1 style="margin-top:8px;">Customers Overview</h1>
        <p class="page-sub">The section home for active client relationships. ${escape(String(totalCustomers))} customer${totalCustomers === 1 ? '' : 's'}.</p>
      </div>
      <div class="action-bar">
        <a class="dash-empty-cta" href="/app/customers/list?new=1">+ Add customer</a>
        <a class="dash-btn-ghost" href="/app/customers/list">View all customers</a>
      </div>
    </div>

    <div class="cream-card overview-card">
      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m-3.75 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z"/>
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 13.5h6M9 16.5h4.5M14.25 8.25h1.875a.375.375 0 0 1 .375.375v.375c0 .207-.168.375-.375.375H14.25v1.5h1.875a.375.375 0 0 1 .375.375v.375a.375.375 0 0 1-.375.375H14.25v1.5"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Outstanding invoices</h2>
            <a href="/app/customers/invoices?status=sent,overdue" class="overview-section-link">See all →</a>
          </div>
          ${agingHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5m-9-6h.008v.008H12v-.008ZM12 15h.008v.008H12V15Zm0 2.25h.008v.008H12v-.008ZM9.75 15h.008v.008H9.75V15Zm0 2.25h.008v.008H9.75v-.008ZM7.5 15h.008v.008H7.5V15Zm0 2.25h.008v.008H7.5v-.008Zm6.75-4.5h.008v.008h-.008v-.008Zm0 2.25h.008v.008h-.008V15Zm0 2.25h.008v.008h-.008v-.008Zm2.25-4.5h.008v.008H16.5v-.008Zm0 2.25h.008v.008H16.5V15Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Active visits this week</h2>
            <a href="/app/customers/schedule" class="overview-section-link">Schedule →</a>
          </div>
          ${activeVisitsHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0v.243a2.25 2.25 0 0 1-1.07 1.916l-7.5 4.615a2.25 2.25 0 0 1-2.36 0L3.32 8.91a2.25 2.25 0 0 1-1.07-1.916V6.75"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Recent communications</h2>
            <a href="/app/customers/comms" class="overview-section-link">Comms →</a>
          </div>
          ${recentCommsHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Top customers by revenue</h2>
            <a href="/app/customers/invoices" class="overview-section-link">Invoices →</a>
          </div>
          ${topCustomersHtml}
        </section>
      </div>
    </div>
  </div>`;

  return c.html(renderShell({
    title: 'Customers — Tidy',
    body,
    env: 'signed-in',
    user,
    orgs: orgs as OrgSummary[],
    trial,
    currentPath: c.req.path,
  }));
});

/** Render the aging-buckets widget as a 4-column grid. */
function renderAging(
  aging: { '0-30': number; '31-60': number; '61-90': number; '90+': number },
  totalCents: number,
): string {
  if (totalCents === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No outstanding invoices. All your customers are paid up. 🎉</div>`;
  }
  const buckets: Array<[keyof typeof aging, string, string]> = [
    ['0-30', '0-30 days', 'aging-cell-label-current'],
    ['31-60', '31-60 days', 'aging-cell-label-warning'],
    ['61-90', '61-90 days', 'aging-cell-label-danger-mid'],
    ['90+', '90+ days', 'aging-cell-label-danger'],
  ];
  const cells = buckets.map(([key, label, cls]) => {
    const cents = aging[key];
    return `<div class="aging-cell">
      <div class="aging-cell-label ${cls}">${escape(label)}</div>
      <div class="aging-cell-value">${escape(formatCents(cents))}</div>
    </div>`;
  }).join('');
  return `<div class="aging-grid">${cells}</div>
    <div style="margin-top:12px;font-size:13px;color: #4a4458;">Total outstanding: <strong>${escape(formatCents(totalCents))}</strong></div>`;
}

/** v2 M1 PR1b — Render the next 3 visits in the next 7 days.
 *  Joins schedule_entries → buildings → customers to surface
 *  the customer name. The day label uses the same monospace
 *  format as the rest of the Overview's date displays. The
 *  widget's empty state links to the create-visit form. */
async function renderActiveVisitsThisWeek(
  db: ReturnType<typeof getDb>,
  orgId: string,
  now: number,
  day: number,
): Promise<string> {
  const weekFromNow = new Date(now + 7 * day);
  const visits = await db
    .select({
      id: schema.scheduleEntries.id,
      startAt: schema.scheduleEntries.startAt,
      buildingAddress: schema.buildings.address,
      customerName: schema.customers.name,
      customerId: schema.customers.id,
    })
    .from(schema.scheduleEntries)
    .innerJoin(schema.buildings, eq(schema.scheduleEntries.buildingId, schema.buildings.id))
    .innerJoin(schema.customers, eq(schema.buildings.customerId, schema.customers.id))
    .where(and(
      eq(schema.scheduleEntries.orgId, orgId),
      gte(schema.scheduleEntries.startAt, new Date(now)),
      lt(schema.scheduleEntries.startAt, weekFromNow),
      sql`${schema.scheduleEntries.status} NOT IN ('cancelled', 'skipped')`,
    ))
    .orderBy(schema.scheduleEntries.startAt)
    .limit(3);
  if (visits.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No visits scheduled this week. <a href="/app/customers/schedule?new=1">Schedule the first visit →</a></div>`;
  }
  const rows = visits.map((v) => {
    const startMs = v.startAt instanceof Date ? v.startAt.getTime() : Number(v.startAt);
    const dayLabel = formatVisitDay(startMs, now);
    return `<a class="overview-row" href="/app/customers/schedule?entry=${escape(v.id)}">
      <div class="overview-row-main">
        <div class="overview-row-title">${escape(v.customerName)}</div>
        <div class="overview-row-meta">${escape(v.buildingAddress || '—')}</div>
      </div>
      <span class="active-visits-day">${escape(dayLabel)}</span>
    </a>`;
  }).join('');
  return `<div class="overview-list">${rows}</div>`;
}

/** v2 M1 PR1b — Render the 3 most-recent customer emails.
 *  Reads email_log WHERE customerId IS NOT NULL, joins to
 *  customers for the recipient name. The opened icon (✓)
 *  shows when the email was opened (emailLog.openedAt IS NOT NULL).
 *  This is the v2 M1 fix for the "Recent communications"
 *  placeholder that shipped in v0.7.10. */
async function renderRecentComms(
  db: ReturnType<typeof getDb>,
  orgId: string,
  now: number,
): Promise<string> {
  const comms = await db
    .select({
      id: schema.emailLog.id,
      subject: schema.emailLog.subject,
      type: schema.emailLog.type,
      sentAt: schema.emailLog.sentAt,
      openedAt: schema.emailLog.openedAt,
      customerName: schema.customers.name,
      customerId: schema.customers.id,
    })
    .from(schema.emailLog)
    .innerJoin(schema.customers, eq(schema.emailLog.customerId, schema.customers.id))
    .where(and(
      eq(schema.emailLog.orgId, orgId),
      sql`${schema.emailLog.customerId} IS NOT NULL`,
    ))
    .orderBy(desc(schema.emailLog.sentAt))
    .limit(3);
  if (comms.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No customer emails yet. <a href="/app/customers/comms?new=1">Send the first one →</a></div>`;
  }
  const rows = comms.map((c) => {
    const sentMs = c.sentAt instanceof Date ? c.sentAt.getTime() : Number(c.sentAt);
    const opened = c.openedAt ? '<span class="recent-comms-opened" title="Opened">✓</span>' : '';
    return `<a class="overview-row" href="/app/customers/list?customer=${escape(c.customerId)}">
      <div class="overview-row-main">
        <div class="overview-row-title">${escape(c.subject)}${opened}</div>
        <div class="overview-row-meta">to ${escape(c.customerName)} · ${escape(c.type)}</div>
      </div>
      <span class="overview-row-time">${escape(formatRelativeTime(sentMs, now))}</span>
    </a>`;
  }).join('');
  return `<div class="overview-list">${rows}</div>`;
}

/** v2 M1 PR1b — Render the top 5 customers by total invoice
 *  revenue. Aggregation query on `invoices.total_cents` grouped
 *  by `customer_id`, joined to `customers` for names. Rendered
 *  as a horizontal bar chart (5 rows, brand-purple fills,
 *  proportional to the top customer's revenue). Per V2-M1.md
 *  §10.0 (locked Q2.3) — replaces the "Active contracts"
 *  placeholder I had originally proposed. */
async function renderTopCustomersByRevenue(
  db: ReturnType<typeof getDb>,
  orgId: string,
): Promise<string> {
  const result = await db
    .select({
      customerId: schema.invoices.customerId,
      customerName: schema.customers.name,
      revenue: sql<number>`sum(${schema.invoices.totalCents})`,
    })
    .from(schema.invoices)
    .innerJoin(schema.customers, eq(schema.invoices.customerId, schema.customers.id))
    .where(and(
      eq(schema.invoices.orgId, orgId),
      sql`${schema.invoices.status} != 'void'`,
    ))
    .groupBy(schema.invoices.customerId, schema.customers.name)
    .orderBy(desc(sql`sum(${schema.invoices.totalCents})`))
    .limit(5);
  if (result.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No revenue yet. <a href="/app/customers/invoices?new=1">Send an invoice →</a> to see the top customers here.</div>`;
  }
  const maxRevenue = Number(result[0]?.revenue ?? 0);
  const rows = result.map((r) => {
    const revenue = Number(r.revenue);
    const pct = maxRevenue > 0 ? (revenue / maxRevenue) * 100 : 0;
    return `<a class="top-customer-row" href="/app/customers/list?customer=${escape(r.customerId)}">
      <div class="top-customer-name">${escape(r.customerName)}</div>
      <div class="top-customer-bar"><div class="top-customer-bar-fill" style="width:${pct.toFixed(1)}%;"></div></div>
      <div class="top-customer-revenue">${escape(formatCents(revenue))}</div>
    </a>`;
  }).join('');
  return `<div class="top-customers-list">${rows}</div>`;
}


/** Format integer cents as $X,XXX.XX. */
function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return sign + '$' + d.toLocaleString('en-US') + '.' + (c < 10 ? '0' : '') + c;
}

/** Format an epoch-ms timestamp as a relative-time string.
 *  `now` is optional (defaults to Date.now()) — the recent-comms
 *  widget passes the same `now` the page used at render time,
 *  so all 3 widget rows agree on the relative time string. */
function formatRelativeTime(epochMs: number, now: number = Date.now()): string {
  const diff = now - epochMs;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const date = new Date(epochMs);
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Format a future visit's epoch-ms as a day label: "Today 2:30 PM",
 *  "Tomorrow 9:00 AM", or "Mon 2:30 PM" for 2-6 days out. The
 *  active-visits widget shows visits in the next 7 days so all
 *  3 day buckets are reachable. */
function formatVisitDay(epochMs: number, now: number): string {
  const d = new Date(epochMs);
  const days = Math.floor((epochMs - now) / (24 * 60 * 60 * 1000));
  const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (days <= 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  return `${dayName} ${time}`;
}

export default appCustomersOverview;
