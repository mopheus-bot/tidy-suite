/**
 * /app/bids/pipeline — Kanban-style bid lifecycle view.
 *
 * Server-rendered HTML. 5 columns: draft, sent, viewed, won, lost. Each
 * column shows the most recent 20 bids in that status (org-scoped), as
 * cards. Click a card → /app/bids/:id for the full detail / status
 * transitions.
 *
 * v0.8 (week 9 polish): first cut. No drag-and-drop — status changes
 * still happen on the bid detail page (one click). v2 can add drag-to-
 * move when there's user demand.
 *
 * "Pipeline" vs "List": the list at /app/bids is filter-pill chronological;
 * the pipeline is grouped-by-status and shows what's stuck where. Two
 * complementary views of the same data.
 */
import { Hono } from 'hono';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import { getDb } from '../db/client';
import { createAuth } from '../lib/auth';
import * as schema from '../db/schema';
import type { Env } from '../lib/env';
import { loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { escape, renderShell, renderTabSubnav, APP_TOPNAV, type SessionUser, type OrgSummary } from '../lib/page';

const appBidsPipeline = new Hono<{
  Bindings: Env;
  Variables: { user: SessionUser | null };
}>();

appBidsPipeline.use('*', async (c, next) => {
  try {
    const ba = createAuth(c.env);
    const session = await ba.api.getSession({ headers: c.req.raw.headers });
    c.set('user', (session?.user as SessionUser) ?? null);
  } catch {
    c.set('user', null);
  }
  await next();
});

const COLUMNS = ['draft', 'sent', 'viewed', 'won', 'lost'] as const;
type PipelineStatus = (typeof COLUMNS)[number];

const COLUMN_META: Record<PipelineStatus, { label: string; tone: string; helper: string }> = {
  draft: { label: 'Drafts', tone: 'var(--paper-2)', helper: 'In progress — not sent yet.' },
  sent: { label: 'Sent', tone: 'var(--amber)', helper: 'Out the door. Awaiting response.' },
  viewed: { label: 'Viewed', tone: 'var(--amber)', helper: 'Customer opened the share link.' },
  won: { label: 'Won', tone: 'var(--success)', helper: 'Closed — auto-converts the prospect.' },
  lost: { label: 'Lost', tone: 'var(--danger)', helper: 'They passed. Worth a re-engage later.' },
};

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
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function renderColumn(
  status: PipelineStatus,
  bids: Array<typeof schema.bids.$inferSelect>,
  customerNameById: Record<string, string>
): string {
  const meta = COLUMN_META[status];
  // Count of bids + up to 5 dot indicators (3 dots for empty, fill in for non-empty)
  // Always show up to 3 dots: filled if there's at least that many bids.
  const count = bids.length;
  const filledDots = Math.min(3, count);
  const dots = Array.from({ length: 3 }).map((_, i) =>
    `<span class="pipeline-col-dot${i < filledDots ? '' : ' pipeline-col-dot-empty'}"></span>`
  ).join('');

  const cards = bids.length === 0
    ? `<div class="pipeline-bid-empty">No ${meta.label.toLowerCase()} yet.</div>`
    : bids.map((b) => {
        const customerName = customerNameById[b.customerId ?? ''] ?? (b.prospectId ? '(prospect)' : '—');
        const visits = b.visitsPerMonth > 1 ? ` · ${b.visitsPerMonth}×/mo` : '';
        return `<a class="pipeline-bid" href="/app/bids/${escape(b.id)}">
          <div class="pipeline-bid-bar pipeline-bid-bar-${escape(status)}"></div>
          <div class="pipeline-bid-body">
            <div class="pipeline-bid-title">${escape(b.title)}</div>
            <div class="pipeline-bid-customer">${escape(customerName)}</div>
            <div class="pipeline-bid-amount">${formatCentsServer(b.totalCents)}${escape(visits)}</div>
          </div>
        </a>`;
      }).join('');

  return `<div class="pipeline-col">
    <div class="pipeline-col-header">
      <div class="pipeline-col-title">${meta.label}</div>
      <div class="pipeline-col-dots" role="img" aria-label="${count} bid${count === 1 ? '' : 's'}">${dots}</div>
    </div>
    <div class="pipeline-col-cards">${cards}</div>
  </div>`;
}

appBidsPipeline.get('/', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/app');

  const db = getDb(c.env.DB);
  const { orgs: userOrgs } = await loadUserOrgs(c, user);
  if (userOrgs.length === 0) return c.redirect('/app');
  const orgId = userOrgs.find((o) => o.isActive)?.id ?? userOrgs[0]!.id;

  // Fetch the most recent 20 bids per status for the active org. v1
  // loads them in a single query then partitions in memory — the dataset
  // is small. v2 can add per-status LIMIT with a UNION.
  const rows = await db
    .select()
    .from(schema.bids)
    .where(eq(schema.bids.orgId, orgId))
    .orderBy(desc(schema.bids.updatedAt))
    .limit(200);

  const byStatus: Record<PipelineStatus, Array<typeof schema.bids.$inferSelect>> = {
    draft: [], sent: [], viewed: [], won: [], lost: [],
  };
  let totalLost = 0;
  for (const b of rows) {
    const s = b.status as PipelineStatus;
    if (byStatus[s] && byStatus[s].length < 20) byStatus[s].push(b);
    if (s === 'lost') totalLost += 1;
  }

  // Customer name lookup (one batched query).
  const customerIds = Array.from(
    new Set(rows.map((b) => b.customerId).filter((id): id is string => Boolean(id)))
  );
  let customerNameById: Record<string, string> = {};
  if (customerIds.length > 0) {
    const customerRows = await db
      .select({ id: schema.customers.id, name: schema.customers.name })
      .from(schema.customers)
      .where(eq(schema.customers.orgId, orgId));
    customerNameById = Object.fromEntries(customerRows.map((c2) => [c2.id, c2.name]));
  }

  const totalBids = rows.length;
  const totalThisWeek = rows.filter((b) => {
    const updated = b.updatedAt instanceof Date ? b.updatedAt : new Date(b.updatedAt);
    return Date.now() - updated.getTime() < 7 * 24 * 60 * 60 * 1000;
  }).length;

  const body = `
    <div class="shell pipeline-shell">
      <div class="page-head">
        <div>
          <span class="eyebrow">${totalBids} ${totalBids === 1 ? 'bid' : 'bids'} · ${totalThisWeek} updated this week</span>
          <h1>Bid pipeline</h1>
          <p class="page-sub">Click a card to open the bid. Status transitions live on the detail page.</p>
        </div>
        <div class="action-bar">
          <a class="btn" href="/app/bids">List view</a>
          <a class="btn" href="/app/import">Import CSV</a>
          <a class="btn btn-primary" href="/app/bids/new">+ New bid</a>
        </div>
      </div>

      ${renderTabSubnav(c.req.path, [
        { href: '/app/pipeline', label: 'Pipeline' },
        { href: '/app/pipeline/bids', label: 'Bids' },
        { href: '/app/pipeline/customers', label: 'Customers' },
        { href: '/app/pipeline/prospects', label: 'Prospects' },
        { href: '/app/pipeline/profiles', label: 'Profiles' },
        { href: '/app/pipeline/lost', label: 'Lost' },
      ])}

      ${totalLost > 0 ? `
      <div class="pipeline-lost-link">
        <span class="muted">${totalLost} ${totalLost === 1 ? 'bid is' : 'bids are'} lost.</span>
        <a class="pipeline-lost-cta" href="/app/bids?status=lost">View lost bids →</a>
        <span class="muted">· lost bids can be reopened as a draft from the bid detail.</span>
      </div>
      ` : ''}
      </div>

      ${totalBids === 0 ? `
      <div class="pipeline-empty-cta">
        <div class="onboard-eyebrow" style="color:var(--amber);">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 1l1.6 4.4L13 7l-4.4 1.6L7 13l-1.6-4.4L1 7l4.4-1.6L7 1z"/></svg>
          Empty pipeline
        </div>
        <h2 style="margin:8px 0 8px; font-size:22px;">Drop in a CSV and watch the columns fill up.</h2>
        <p style="color:var(--paper-2); margin:0 0 20px; max-width:540px;">
          A sample CSV with 12 realistic commercial-cleaning bids lives at
          <code class="mono">app/fixtures/sample-bids.csv</code>. The import auto-creates the customers, buildings, and price profile as it goes.
        </p>
        <div class="action-bar">
          <a class="btn btn-primary" href="/app/import">Import sample data</a>
          <a class="btn" href="/app/bids/new">Or build a bid manually →</a>
        </div>
      </div>
      ` : `
      <div class="pipeline-board">
        ${(['draft', 'sent', 'viewed', 'won'] as const).map((s) => renderColumn(s, byStatus[s], customerNameById)).join('')}
      </div>
      `}
    </div>
  `;

  const { orgs } = await loadUserOrgs(c, user);
  const activeOrgId = orgs.find((o) => o.isActive)?.id ?? orgs[0]?.id;
  const trial = activeOrgId ? await getTrialState(c, activeOrgId) : undefined;
  return c.html(
    renderShell({
      title: 'Pipeline · Tidy',
      body,
      env: 'signed-in',
      user,
      orgs: orgs as OrgSummary[],
      topnav: APP_TOPNAV,
      currentPath: c.req.path,
      trial,
    }),
    200,
    { 'Cache-Control': 'no-store' }
  );
});

export default appBidsPipeline;
