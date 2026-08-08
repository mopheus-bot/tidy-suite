/**
 * /app/bids — Bid list page.
 *
 * Server-rendered HTML. Lists the user's bids with status filters. Each
 * row links to /app/bids/:id. The "+ New bid" button goes to /app/bids/new.
 */
import { Hono } from 'hono';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appBids = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

// Resolve session once.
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

const STATUSES: BidStatus[] = ['draft', 'sent', 'viewed', 'won', 'lost'];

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

function renderBidsList(user: SessionUser, opts: {
  bids: Array<typeof schema.bids.$inferSelect>;
  status: BidStatus | null;
}): string {
  const { bids, status } = opts;

  const filterLinks = [
    `<a href="/app/bids"${status === null ? ' class="active"' : ''}>All</a>`,
    ...STATUSES.map(
      (s) => `<a href="/app/bids?status=${s}"${status === s ? ' class="active"' : ''}>${s.charAt(0).toUpperCase() + s.slice(1)}</a>`
    ),
  ].join('');

  const body = bids.length === 0
    ? `<div class="table-empty">
        <h2 style="margin:0 0 8px;font-size:20px;">No bids yet</h2>
        <p style="margin:0 0 20px;">${status ? `No ${status} bids.` : 'Build your first bid to see it here — or import a sample CSV to see the full pipeline populate.'}</p>
        <div class="action-bar" style="justify-content:center;">
          <a class="btn btn-primary" href="/app/bids/new">+ New bid</a>
          <a class="btn" href="/app/import">Import CSV</a>
          ${status === null ? '<a class="btn" href="/app/bids/pipeline">View pipeline</a>' : ''}
        </div>
        <p class="field-hint" style="margin-top:14px;">Sample CSV: <code class="mono">app/fixtures/sample-bids.csv</code> · 12 realistic commercial-cleaning bids across all 5 statuses.</p>
      </div>`
    : `<table class="table">
        <thead>
          <tr>
            <th>Title</th>
            <th>Status</th>
            <th>Per visit</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          ${bids.map((b) => `
            <tr>
              <td><a href="/app/bids/${escape(b.id)}">${escape(b.title)}</a></td>
              <td>${statusBadge(b.status as BidStatus)}</td>
              <td class="mono">${formatCentsServer(b.totalCents)}</td>
              <td>${formatDate(b.createdAt instanceof Date ? b.createdAt.toISOString() : b.createdAt)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>`;

  return `
    <div class="shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${bids.length} ${bids.length === 1 ? 'bid' : 'bids'}</span>
          <h1>Bids</h1>
          <p class="page-sub">Build, save, and send bids to prospects.</p>
        </div>
        <div class="action-bar">
          <a class="btn btn-primary" href="/app/bids/new">+ New bid</a>
          <a class="btn" href="/app/import">Import CSV</a>
          <a class="btn" href="/app/bids/pipeline">Pipeline</a>
        </div>
      </div>

      <div style="display:flex;gap:8px;margin-bottom:20px;font-size:13px;">
        <span class="eyebrow" style="margin-right:4px;">Filter</span>
        ${filterLinks}
      </div>

      ${body}
    </div>
  `;
}

appBids.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  // Resolve active org.
  const ba = createAuth(c.env);
  const session = await ba.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.redirect('/app');

  const db = getDb(c.env.DB);
  // Resolve the active org (cookie-driven, so the user can switch between
  // orgs and see the right bids). Falls back to the first membership.
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  const status = c.req.query('status');
  const validStatus = status && (STATUSES as string[]).includes(status) ? (status as BidStatus) : null;

  const filters: SQL[] = [eq(schema.bids.orgId, orgId)];
  if (validStatus) filters.push(eq(schema.bids.status, validStatus));

  const bids = await db
    .select()
    .from(schema.bids)
    .where(and(...filters))
    .orderBy(desc(schema.bids.createdAt))
    .limit(100);

  const body = renderBidsList(user, { bids, status: validStatus });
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
