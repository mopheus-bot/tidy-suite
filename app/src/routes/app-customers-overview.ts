/**
 * IA-V3 PR-B (2026-08-14) — Customers Overview at `/app/customers`.
 *
 * Per IA-V3.md §2 + §9.8: the Customers Overview is the section
 * home for the Customers flow (post-sale relationships). It's a
 * curated landing page (NOT user-customizable — that's the
 * Dashboard at `/app`). The page shows:
 *
 *   1. Active customers count + quick links to the data table.
 *   2. Outstanding invoices (aging buckets: 0-30 / 31-60 / 61-90
 *      / 90+ days overdue).
 *   3. (Future) Upcoming visits + recent comms — those tables
 *      don't ship until PR-C (schedule) + PR-D (comms). The
 *      widgets are placeholder for now.
 *   4. Quick action — "Add customer" CTA.
 *
 * The page is a "thin" handler — it queries the DB once (customers
 * + invoices for the aging buckets), renders a cream card with
 * the curated widgets, and links out to the subtab destinations.
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { requireAuth, loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { and, desc, eq, sql } from 'drizzle-orm';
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
// ship in later PRs (PR-C through PR-G per IA-V3.md §9.5). Until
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
  // Aging buckets (per IA-V3.md §2):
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

  // ----- 3. (Future) Upcoming visits + recent comms -----
  // schedule_entries + email_log are the relevant tables. Both
  // are part of PR-C (schedule) and PR-D (comms). For PR-B the
  // widgets are placeholders that link to the eventual subtab
  // destinations.
  //
  // ----- Render the page -----
  const agingHtml = renderAging(aging, agingTotalCents);
  const recentCustomersHtml = await renderRecentCustomers(db, orgId);
  // The future widgets (Upcoming visits / Recent comms) are
  // inlined into the cream-card above (v0.7.10). The previous
  // renderFutureWidgets() helper is gone — placeholders are now
  // their own .overview-section inside the parent card.

  const body = `<div class="shell">
    <div class="page-head">
      <div>
        <div class="eyebrow">Customers</div>
        <h1 style="margin-top:8px;">Customers Overview</h1>
        <p class="page-sub">The section home for active client relationships. ${escape(String(totalCustomers))} customer${totalCustomers === 1 ? '' : 's'}.</p>
      </div>
      <div class="action-bar">
        <a class="btn btn-primary" href="/app/customers/list?new=1">+ Add customer</a>
        <a class="btn" href="/app/customers/list">View all customers</a>
      </div>
    </div>

    <div class="cream-card overview-card">
      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <h2 class="overview-section-title" style="margin:0;">Outstanding invoices</h2>
            <a href="/app/customers/invoices?status=sent,overdue" class="overview-section-link">See all →</a>
          </div>
          ${agingHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <h2 class="overview-section-title" style="margin:0;">Recent customers</h2>
            <a href="/app/customers/list" class="overview-section-link">See all →</a>
          </div>
          ${recentCustomersHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <h2 class="overview-section-title" style="margin:0;">Upcoming visits</h2>
            <a href="/app/customers/schedule" class="overview-section-link">Schedule →</a>
          </div>
          <div class="overview-section-placeholder">Schedule ships in PR-C. <a href="/app/team/schedule">See the office schedule (V2) →</a></div>
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <h2 class="overview-section-title" style="margin:0;">Recent communications</h2>
            <a href="/app/customers/comms" class="overview-section-link">Comms →</a>
          </div>
          <div class="overview-section-placeholder">Comms ships in PR-D. For now, see the V2 <a href="/app/outbound">Outbound</a> page.</div>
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
    ['0-30', '0-30 days', '#3B6BA5'],
    ['31-60', '31-60 days', '#E8B847'],
    ['61-90', '61-90 days', '#D88A3A'],
    ['90+', '90+ days', '#C75A3C'],
  ];
  const cells = buckets.map(([key, label, color]) => {
    const cents = aging[key];
    return `<div class="aging-cell">
      <div class="aging-cell-label" style="color:${color};">${escape(label)}</div>
      <div class="aging-cell-value">${escape(formatCents(cents))}</div>
    </div>`;
  }).join('');
  return `<div class="aging-grid">${cells}</div>
    <div style="margin-top:12px;font-size:13px;color: #4a4458;">Total outstanding: <strong>${escape(formatCents(totalCents))}</strong></div>`;
}

/** Render the 5 most-recently-created customers. */
async function renderRecentCustomers(db: ReturnType<typeof getDb>, orgId: string): Promise<string> {
  const recent = await db
    .select({
      id: schema.customers.id,
      name: schema.customers.name,
      address: schema.customers.address,
      contactEmail: schema.customers.contactEmail,
      createdAt: schema.customers.createdAt,
    })
    .from(schema.customers)
    .where(eq(schema.customers.orgId, orgId))
    .orderBy(desc(schema.customers.createdAt))
    .limit(5);
  if (recent.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No customers yet. Click <strong>+ Add customer</strong> to add your first one.</div>`;
  }
  const rows = recent.map((c) => {
    const sub = c.address || c.contactEmail || '—';
    return `<a class="overview-row" href="/app/customers/list?customer=${escape(c.id)}">
      <div class="overview-row-main">
        <div class="overview-row-title">${escape(c.name)}</div>
        <div class="overview-row-meta">${escape(sub)}</div>
      </div>
      <span class="overview-row-time">${escape(formatRelativeTime(c.createdAt instanceof Date ? c.createdAt.getTime() : Number(c.createdAt)))}</span>
    </a>`;
  }).join('');
  return `<div class="overview-list">${rows}</div>`;
}

/** Placeholder for the upcoming visits + recent comms widgets
 *  inlined into the parent cream-card (v0.7.10) — these land in
 *  PR-C (schedule) + PR-D (comms). The skeletons link to the
 *  eventual subtabs via the .overview-section-link / .overview-
 *  section-placeholder markup. The .muted style that lived on
 *  the placeholders is gone; the placeholders are now their own
 *  cream-on-cream surface (border + dashed outline). */


/** Format integer cents as $X,XXX.XX. */
function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return sign + '$' + d.toLocaleString('en-US') + '.' + (c < 10 ? '0' : '') + c;
}

/** Format an epoch-ms timestamp as a relative-time string. */
function formatRelativeTime(epochMs: number): string {
  const diff = Date.now() - epochMs;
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

export default appCustomersOverview;
