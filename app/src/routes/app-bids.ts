/**
 * /app/bids — Bid list (cream cards).
 *
 * Server-rendered HTML. List of bids with:
 *   - Text search (title contains q, case-insensitive LIKE)
 *   - Status filter (draft/sent/viewed/won/lost)
 *   - Sort (Newest / Oldest / Title A–Z / Title Z–A / Highest / Lowest)
 *
 * URL shape:
 *   /app/bids
 *   /app/bids?q=tower
 *   /app/bids?status=sent
 *   /app/bids?sort=title&dir=asc
 *   /app/bids?q=tower&status=draft&sort=title&dir=asc
 *
 * v0.9: redesigned from a sortable table to cream cards to match the
 * rest of the dashboard. Sort moved to a dropdown in the filter bar.
 * The card click opens the bid detail — same affordance as the
 * prospects/customers/profiles cards.
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, searchForm, buildHref, type SortDir, sortDropdown as sharedSortDropdown } from '../lib/list';

const appBids = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBids.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

type BidStatus = 'draft' | 'sent' | 'viewed' | 'won' | 'lost';
type SortField = 'title' | 'status' | 'per_visit' | 'created';

const STATUSES: BidStatus[] = ['draft', 'sent', 'viewed', 'won', 'lost'];
const SORT_FIELDS = ['title', 'status', 'per_visit', 'created'] as const;
const DEFAULT_SORT: readonly [SortField, SortDir] = ['created', 'desc'];
const BASE = '/app/bids';

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const now = Date.now();
  const diff = now - d.getTime();
  const day = 24 * 60 * 60 * 1000;
  if (diff < 0) {
    const future = Math.abs(diff);
    if (future < day) return 'in a few hours';
    if (future < 7 * day) return `in ${Math.floor(future / day)}d`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  if (diff < 60 * 60 * 1000) return 'just now';
  if (diff < day) return `${Math.floor(diff / (60 * 60 * 1000))}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  if (diff < 30 * day) return `${Math.floor(diff / (7 * day))}w ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatAbsoluteDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Sort options for /app/bids. The dropdown is the standard one from
 * `lib/list.sortDropdown` — this list just enumerates which category
 * fields the bids table allows sorting on, paired with the direction
 * that makes sense for each.
 *
 *   created-desc (newest, default)   → sort=created, dir=desc
 *   created-asc  (oldest)            → sort=created, dir=asc
 *   title-asc    (A–Z)               → sort=title,   dir=asc
 *   title-desc   (Z–A)               → sort=title,   dir=desc
 *   per_visit-desc (highest)         → sort=per_visit, dir=desc
 *   per_visit-asc  (lowest)          → sort=per_visit, dir=asc
 */
const BID_SORT_OPTIONS = [
  { value: 'created-desc', label: 'Newest first' },
  { value: 'created-asc', label: 'Oldest first' },
  { value: 'title-asc', label: 'Title A–Z' },
  { value: 'title-desc', label: 'Title Z–A' },
  { value: 'per_visit-desc', label: 'Highest amount' },
  { value: 'per_visit-asc', label: 'Lowest amount' },
] as const;
const BID_SORT_DEFAULT = 'created-desc';

function sortDropdown(qs: URLSearchParams, base: string): string {
  return sharedSortDropdown(qs, base, BID_SORT_OPTIONS, BID_SORT_DEFAULT);
}

function renderBidsList(
  opts: {
    bids: Array<typeof schema.bids.$inferSelect>;
    status: BidStatus | null;
    q: string;
    sort: SortField;
    dir: SortDir;
    qs: URLSearchParams;
    customerNameById: Record<string, string>;
    prospectNameById: Record<string, string>;
  }
): string {
  const { bids, status, q, qs, customerNameById, prospectNameById } = opts;

  const filterLinks = [
    `<a href="${buildHref(BASE, qs, { status: null })}"${status === null ? ' class="active"' : ''}>All</a>`,
    ...STATUSES.map((s) => `<a href="${buildHref(BASE, qs, { status: s })}"${status === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`),
  ].join('');

  const body = bids.length === 0
    ? `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All bids <span class="muted">(0)</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${sortDropdown(qs, BASE)}
          ${searchForm(qs, BASE, { placeholder: 'Search title or subtitle…' })}
        </div>
      </div>
      <div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">${q ? 'No matches' : (status ? `No ${status} bids` : 'No bids yet')}</h2>
        <p style="margin:0 0 20px;">${q
          ? `Nothing matches &ldquo;${escape(q)}&rdquo;${status ? ` in ${status}` : ''}.`
          : 'Build your first bid to see it here — or import a sample CSV to see the full pipeline populate.'}</p>
        <div class="action-bar" style="justify-content:center;">
          <a class="btn btn-primary" href="/app/bids/new">+ New bid</a>
          <a class="btn" href="/app/import">Import CSV</a>
          ${status === null && !q ? '<a class="btn" href="/app/pipeline">View pipeline</a>' : ''}
          ${q || status ? `<a class="btn" href="${BASE}">Clear filters</a>` : ''}
        </div>
        <p class="field-hint" style="margin-top:14px;">Sample CSV: <code class="mono">app/fixtures/sample-bids.csv</code> · 12 realistic commercial-cleaning bids across all 5 statuses.</p>
      </div>`
    : `<div class="cream-card-sm" style="margin-bottom:16px;">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All bids <span class="muted">(${bids.length})</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${sortDropdown(qs, BASE)}
          ${searchForm(qs, BASE, { placeholder: 'Search title or subtitle…' })}
        </div>
      </div>
      <ul class="bid-list" aria-label="Bids">
          ${bids.map((b) => {
            const bidStatus = b.status as BidStatus;
            const visits = b.visitsPerMonth > 1 ? ` · ${b.visitsPerMonth}×/mo` : '';
            const partyName = b.customerId
              ? (customerNameById[b.customerId] ?? '—')
              : b.prospectId
                ? `${prospectNameById[b.prospectId] ?? '—'} (prospect)`
                : '—';
            // PR F (§view-tracking) — surface the "viewed" timestamp on the
            // bid list. The date on the card is "updated" (most recent write);
            // viewing a bid also bumps updatedAt, so the two would race.
            // We want a distinct "Last viewed" line so the operator can
            // tell at-a-glance whether the customer has actually opened
            // the proposal. Rendered as a small amber-tinged line
            // below the date when the bid has been viewed at least once.
            const viewedAtIso = b.viewedAt
              ? (b.viewedAt instanceof Date ? b.viewedAt.toISOString() : b.viewedAt)
              : null;
            const viewedLine = viewedAtIso
              ? `<div class="bid-card-viewed" title="Last viewed ${escape(formatAbsoluteDate(viewedAtIso))}">👁 viewed ${escape(formatRelativeDate(viewedAtIso))}</div>`
              : '';
            return `<li><a class="bid-card" href="/app/bids/${escape(b.id)}" aria-label="Open ${escape(b.title)}">
              <div class="bid-card-info">
                <div class="bid-card-title">${escape(b.title)}</div>
                <div class="bid-card-customer">${escape(partyName)}${escape(visits)}</div>
              </div>
              <span class="bid-card-status bid-card-status-${escape(bidStatus)}">${bidStatus}</span>
              <div>
                <div class="bid-card-money">${formatCentsServer(b.totalCents)}</div>
                <div class="bid-card-date" title="${escape(formatAbsoluteDate(b.updatedAt instanceof Date ? b.updatedAt.toISOString() : b.updatedAt))}">${escape(formatRelativeDate(b.updatedAt instanceof Date ? b.updatedAt.toISOString() : b.updatedAt))}</div>
                ${viewedLine}
              </div>
            </a></li>`;
          }).join('')}
        </ul>`;

  return `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${bids.length} ${bids.length === 1 ? 'bid' : 'bids'}${q ? ` matching &ldquo;${escape(q)}&rdquo;` : ''}${status ? ` · ${status}` : ''}</span>
          <h1>Bids</h1>
          <p class="page-sub">Build, save, and send bids to prospects.</p>
        </div>
        <div class="action-bar">
          <a class="btn btn-primary" href="/app/bids/new">+ New bid</a>
          <a class="btn" href="/app/import">Import CSV</a>
          <a class="btn" href="/app/pipeline">Pipeline</a>
        </div>
      </div>

      ${body}
    </div>
  `;
}

appBids.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const qs = new URL(c.req.url).searchParams;
  const statusRaw = qs.get('status');
  const validStatus = statusRaw && (STATUSES as string[]).includes(statusRaw) ? (statusRaw as BidStatus) : null;
  const { q, sort, dir } = readListParams(qs, SORT_FIELDS, DEFAULT_SORT);

  const filters: SQL[] = [eq(schema.bids.orgId, orgId)];
  if (validStatus) filters.push(eq(schema.bids.status, validStatus));
  if (q) {
    // Search across title + coverSubtitle. Both are operator-typed text
    // the user might search for ("Q3 2026 refresh" lives in the
    // subtitle). Status has its own filter pills.
    filters.push(
      or(
        like(schema.bids.title, `%${q}%`),
        like(schema.bids.coverSubtitle, `%${q}%`),
      )!
    );
  }

  const sortCol =
    sort === 'title' ? schema.bids.title :
    sort === 'status' ? schema.bids.status :
    sort === 'per_visit' ? schema.bids.totalCents :
    schema.bids.createdAt;
  const order = dir === 'asc' ? asc(sortCol) : desc(sortCol);

  const bids = await db
    .select()
    .from(schema.bids)
    .where(and(...filters))
    .orderBy(order)
    .limit(100);

  // Customer + prospect name lookup (batched) so the cards show real
  // names instead of "(prospect)" or "—".
  const customerIds = Array.from(
    new Set(bids.map((b) => b.customerId).filter((id): id is string => Boolean(id)))
  );
  const prospectIds = Array.from(
    new Set(bids.map((b) => b.prospectId).filter((id): id is string => Boolean(id)))
  );
  const customerNameById: Record<string, string> = {};
  const prospectNameById: Record<string, string> = {};
  if (customerIds.length > 0 || prospectIds.length > 0) {
    if (customerIds.length > 0) {
      const cRows = await db
        .select({ id: schema.customers.id, name: schema.customers.name })
        .from(schema.customers)
        .where(eq(schema.customers.orgId, orgId));
      for (const c2 of cRows) customerNameById[c2.id] = c2.name;
    }
    if (prospectIds.length > 0) {
      const pRows = await db
        .select({ id: schema.prospects.id, name: schema.prospects.name })
        .from(schema.prospects)
        .where(eq(schema.prospects.orgId, orgId));
      for (const p of pRows) prospectNameById[p.id] = p.name;
    }
  }

  const body = renderBidsList({ bids, status: validStatus, q, sort, dir, qs, customerNameById, prospectNameById });
  const { orgs } = await loadUserOrgs(c, user);
  const trial = await getTrialState(c, orgId);
  return c.html(
    renderShell({
      title: 'Bids · Tidy',
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBids;
