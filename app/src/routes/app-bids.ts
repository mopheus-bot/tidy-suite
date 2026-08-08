/**
 * /app/bids — Bid list page.
 *
 * Server-rendered HTML. Lists the user's bids with:
 *   - Text search (title contains q, case-insensitive LIKE)
 *   - Status filter (draft/sent/viewed/won/lost)
 *   - Column sorting (Title / Status / Per visit / Created)
 *     Click a header to toggle ASC → DESC → ASC.
 *
 * URL shape:
 *   /app/bids
 *   /app/bids?q=tower
 *   /app/bids?status=sent
 *   /app/bids?sort=per_visit&dir=desc
 *   /app/bids?q=tower&status=draft&sort=title&dir=asc
 */
import { Hono } from 'hono';
import { and, asc, desc, eq, like, or, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';
import { readListParams, sortTh, searchForm, buildHref, type SortDir } from '../lib/list';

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
const NUMERIC_FIELDS = ['per_visit'] as const;
const DEFAULT_SORT: readonly [SortField, SortDir] = ['created', 'desc'];
const BASE = '/app/bids';

function formatCentsServer(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const d = Math.floor(abs / 100);
  const c = abs - d * 100;
  return `${sign}$${d.toLocaleString('en-US')}.${(c < 10 ? '0' : '') + c}`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function statusBadge(status: BidStatus): string {
  return `<span class="badge badge-${status}">${status}</span>`;
}

function renderBidsList(
  opts: {
    bids: Array<typeof schema.bids.$inferSelect>;
    status: BidStatus | null;
    q: string;
    sort: SortField;
    dir: SortDir;
    qs: URLSearchParams;
  }
): string {
  const { bids, status, q, sort, dir, qs } = opts;

  const filterLinks = [
    `<a href="${buildHref(BASE, qs, { status: null })}"${status === null ? ' class="active"' : ''}>All</a>`,
    ...STATUSES.map((s) => `<a href="${buildHref(BASE, qs, { status: s })}"${status === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`),
  ].join('');

  const thTitle = sortTh('title', 'Title', sort, dir, qs, NUMERIC_FIELDS, 'left', BASE);
  const thStatus = sortTh('status', 'Status', sort, dir, qs, NUMERIC_FIELDS, 'left', BASE);
  const thPerVisit = sortTh('per_visit', 'Per visit', sort, dir, qs, NUMERIC_FIELDS, 'right', BASE);
  const thCreated = sortTh('created', 'Created', sort, dir, qs, NUMERIC_FIELDS, 'left', BASE);

  // The list lives in a card with status filter + search at the top
  // so the filters feel like properties of the table, not separate
  // sections. Same pattern as /app/team.
  const body = bids.length === 0
    ? `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All bids <span class="muted">(0)</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${searchForm(qs, BASE, { placeholder: 'Search title or subtitle…' })}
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
        </div>
      </div>`
    : `<div class="card">
        <div class="filter-bar">
          <h2 style="margin:0;font-size:18px;">All bids <span class="muted">(${bids.length})</span></h2>
          <div class="filter-group">
            <span class="eyebrow">Filter</span>
            ${filterLinks}
          </div>
          ${searchForm(qs, BASE, { placeholder: 'Search title or subtitle…' })}
        </div>
        <table class="table">
        <thead>
          <tr>
            ${thTitle}
            ${thStatus}
            ${thPerVisit}
            ${thCreated}
          </tr>
        </thead>
        <tbody>
          ${bids.map((b) => `
            <tr>
              <td><a href="/app/bids/${escape(b.id)}">${escape(b.title)}</a></td>
              <td>${statusBadge(b.status as BidStatus)}</td>
              <td class="mono" style="text-align:right;">${formatCentsServer(b.totalCents)}</td>
              <td>${formatDate(b.createdAt instanceof Date ? b.createdAt.toISOString() : b.createdAt)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      </div>`;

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

  const body = renderBidsList({ bids, status: validStatus, q, sort, dir, qs });
  const { orgs } = await loadUserOrgs(c, user);
  const trial = await getTrialState(c, orgId);
  return c.html(
    renderShell({
      title: 'Bids · Tidy',
      body,
      env: 'signed-in',
      user,
      topnav: APP_TOPNAV.map((n) => ({ ...n, active: n.label === 'Bids' })),
      orgs: orgs as OrgSummary[],
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBids;
