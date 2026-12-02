/**
 * The design notes (2026-08-14) — Prospects Overview at `/app/prospects`.
 *
 * Per docs/DESIGN.md +: the Prospects Overview is the section
 * home for the Prospects flow. It's a curated landing page (NOT
 * user-customizable — that's the Dashboard at `/app`). The page
 * shows:
 *
 *   1. Pipeline funnel (visual) — count of bids in each status
 *      (draft / sent / viewed / won / lost) with a horizontal
 *      bar chart.
 *   2. Active bids by stage — top 5 bids in {draft, sent, viewed}
 *      with the prospect name + total + status pill.
 *   3. Recent activity — the 5 most-recently-updated bids
 *      regardless of status.
 *   4. Quick action — "New bid" CTA (links to the chooser at
 *      /app/prospects/bids/generator).
 *
 * The page is a "thin" handler — it queries the DB once, renders
 * a cream card with the curated widgets, and links out to the
 * subtab destinations.
 */
import { Hono } from 'hono';
import type { Env } from '../lib/env';
import { requireAuth, loadUserOrgs, getTrialState } from '../lib/auth-middleware';
import { getDb } from '../db/client';
import * as schema from '../db/schema';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { escape, renderShell, type SessionUser, type OrgSummary } from '../lib/page';
import { prospectsOverviewRealtimeScript } from '../lib/realtime-client';

// The design notes (2026-08-14): Variables.user is nullable
// (SessionUser | null) to match `loadUserOrgs`'s expected Context
// type. The requireAuth middleware below guarantees user is
// non-null after it runs, but Hono's type system doesn't narrow
// the type across the middleware boundary. The route handler
// checks for null defensively (no-op in production).
const appProspectsOverview = new Hono<{ Bindings: Env; Variables: { user: SessionUser | null } }>();

// The design notes (2026-08-14): middleware scoped to `/` (the sub-app
// Root NOT `*` (all sub-paths). Why: the sub-paths under
// /app/prospects (e.g. /app/prospects/bids, /app/prospects/pipeline)
// Ship in later PRs (through per docs/DESIGN.md). Until
// then, those sub-paths should fall through to the parent app's
// notFound handler and return 404 — NOT enter the Overview's
// auth-gated route stack. If we used `*`, the auth middleware
// would run for every sub-path, including paths the Overview
// doesn't handle, which would 500 on the first auth check
// (missing session in tests) instead of 404.
//
// Production behavior is unchanged: the Overview only has a `GET /`
// route, so `/` is the only path that ever reaches a route
// handler. Sub-paths like /app/prospects/bids 404 from the parent.
appProspectsOverview.use('/', requireAuth);

appProspectsOverview.get('/', async (c) => {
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

  // ----- 1. Pipeline funnel — count of bids by status -----
  // We do a single GROUP BY query to get all status counts in one
  // round trip, then materialize into the 5 buckets the funnel
  // expects. The funnel is rendered as a horizontal stacked bar
  // with status pills.
  const funnelRows = await db
    .select({ status: schema.bids.status, count: sql<number>`count(*)` })
    .from(schema.bids)
    .where(eq(schema.bids.orgId, orgId))
    .groupBy(schema.bids.status);
  const funnelCounts = { draft: 0, sent: 0, viewed: 0, won: 0, lost: 0 } as Record<'draft' | 'sent' | 'viewed' | 'won' | 'lost', number>;
  for (const r of funnelRows) {
    if (r.status in funnelCounts) funnelCounts[r.status as keyof typeof funnelCounts] = Number(r.count);
  }
  const funnelTotal = funnelCounts.draft + funnelCounts.sent + funnelCounts.viewed + funnelCounts.won + funnelCounts.lost;
  const funnelOrder: Array<keyof typeof funnelCounts> = ['draft', 'sent', 'viewed', 'won', 'lost'];
  // The funnel is visualized as a horizontal stacked bar. Each
  // segment width is proportional to its count. The bar is rendered
  // with the cream-card chrome so it matches the rest of the page.
  const funnelSegments = funnelOrder.map((status) => {
    const count = funnelCounts[status];
    const pct = funnelTotal > 0 ? (count / funnelTotal) * 100 : 0;
    const color = funnelStatusColor(status);
    return { status, count, pct, color };
  });

  // ----- 2. Active bids by stage — top 5 in {draft, sent, viewed} -----
  // The "active" set is bids that are still in flight. Joined to
  // the prospects table for the prospect name (the bid may have
  // either prospect_id or customer_id; we filter to prospect_id
  // for the Prospects Overview).
  const activeBids = await db
    .select({
      id: schema.bids.id,
      title: schema.bids.title,
      status: schema.bids.status,
      totalCents: schema.bids.totalCents,
      updatedAt: schema.bids.updatedAt,
      prospectId: schema.bids.prospectId,
    })
    .from(schema.bids)
    .where(
      and(
        eq(schema.bids.orgId, orgId),
        inArray(schema.bids.status, ['draft', 'sent', 'viewed']),
      ),
    )
    .orderBy(desc(schema.bids.updatedAt))
    .limit(5);

  // Pull prospect names for the active bids in one query.
  const prospectIds = Array.from(new Set(activeBids.map((b) => b.prospectId).filter((x): x is string => !!x)));
  const prospectRows = prospectIds.length > 0
    ? await db
        .select({ id: schema.prospects.id, name: schema.prospects.name })
        .from(schema.prospects)
        .where(inArray(schema.prospects.id, prospectIds))
    : [];
  const prospectNameById = new Map(prospectRows.map((p) => [p.id, p.name]));

  // ----- 3. Recent activity — 5 most-recently-updated bids -----
  const recentBids = await db
    .select({
      id: schema.bids.id,
      title: schema.bids.title,
      status: schema.bids.status,
      totalCents: schema.bids.totalCents,
      updatedAt: schema.bids.updatedAt,
      prospectId: schema.bids.prospectId,
    })
    .from(schema.bids)
    .where(eq(schema.bids.orgId, orgId))
    .orderBy(desc(schema.bids.updatedAt))
    .limit(5);

  // ----- Render the page -----
  // Convert Drizzle's Date columns to epoch-ms numbers (the render
  // functions take `updatedAt: number` for formatRelativeTime).
  const activeBidsForRender = activeBids.map((b) => ({
    ...b,
    updatedAt: b.updatedAt instanceof Date ? b.updatedAt.getTime() : Number(b.updatedAt),
  }));
  const recentBidsForRender = recentBids.map((b) => ({
    ...b,
    updatedAt: b.updatedAt instanceof Date ? b.updatedAt.getTime() : Number(b.updatedAt),
  }));
  const funnelHtml = renderFunnel(funnelSegments, funnelTotal);
  const activeBidsHtml = renderActiveBids(activeBidsForRender, prospectNameById);
  const recentHtml = renderRecentBids(recentBidsForRender, prospectNameById);

  const body = `<div class="shell">
    <div class="page-head">
      <div>
        <div class="eyebrow">Prospects</div>
        <h1 style="margin-top:8px;">Prospects Overview</h1>
        <p class="page-sub">The section home for winning new work. ${escape(String(funnelTotal))} bid${funnelTotal === 1 ? '' : 's'} total.</p>
      </div>
      <div class="action-bar">
        ${'' /* v2 M2+ H5.4.1 (2026-08-17) — prospects overview
          realtime status pill. Updated by the inline
          prospectsOverviewRealtimeScript() below as the
          EventSource state changes (connecting / open /
          closed). Per docs/SECURITY-POSTURE.md §5.19 (H5.4.1 spec). */}
        <span class="realtime-status" data-state="connecting" aria-live="polite">○ Connecting…</span>
        <a class="dash-empty-cta" href="/app/prospects/bids/generator">+ New Bid</a>
        <a class="dash-btn-ghost" href="/app/prospects/bids">View All Bids</a>
      </div>
    </div>

    <div class="cream-card overview-card">
      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Pipeline funnel</h2>
            <span class="muted" style="font-size:13px;">${escape(String(funnelTotal))} total bids</span>
          </div>
          ${funnelHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m-3.75 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z"/>
                <path stroke-linecap="round" stroke-linejoin="round" d="M8.25 12h7.5M8.25 15h5.25"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Active bids</h2>
            <a href="/app/prospects/bids?status=draft,sent,viewed" class="overview-section-link">See all →</a>
          </div>
          ${activeBidsHtml}
        </section>
      </div>

      <div class="cream-card-sm">
        <section class="overview-section">
          <div class="overview-section-head">
            <span class="icon-circle" style="width:40px;height:40px;align-self:center;" aria-hidden="true">
              <svg style="width:24px;height:24px;" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/>
              </svg>
            </span>
            <h2 class="overview-section-title" style="margin:0;">Recent activity</h2>
            <a href="/app/prospects/bids" class="overview-section-link">See all →</a>
          </div>
          ${recentHtml}
        </section>
      </div>
    </div>
  </div>

  ${'' /* v2 M2+ H5.4.1 (2026-08-17) — inline the prospects
    overview context (initial funnel counts + active/recent
    bid IDs) so the prospectsOverviewRealtimeScript IIFE
    can read it + update the funnel + lists on bid events.
    Per docs/SECURITY-POSTURE.md §5.19 (H5.4.1 spec). */}
  <script>window.__prospectsOverviewContext = ${JSON.stringify({
    funnelCounts: { draft: funnelCounts.draft, sent: funnelCounts.sent, viewed: funnelCounts.viewed, won: funnelCounts.won, lost: funnelCounts.lost },
    activeBidIds: activeBids.map((b) => b.id),
    recentBidIds: recentBids.map((b) => b.id),
  })};</script>

  ${prospectsOverviewRealtimeScript()}`;

  return c.html(renderShell({
    title: 'Prospects — Tidy',
    body,
    env: 'signed-in',
    user,
    orgs: orgs as OrgSummary[],
    trial,
    currentPath: c.req.path,
  }));
});

/** Status → color hex for the funnel segment + status pill. */
function funnelStatusColor(status: string): string {
  switch (status) {
    case 'draft':  return '#5E5469'; // Muted ink (per DESIGN.md)
    case 'sent':   return '#3B6BA5'; // info blue
    case 'viewed': return '#E8B847'; // amber (per DESIGN.md)
    case 'won':    return '#6B9E6E'; // success green
    case 'lost':   return '#C75A3C'; // danger red
    default:      return '#5E5469';
  }
}

/** Render the pipeline funnel as a horizontal stacked bar + counts. */
function renderFunnel(
  segments: Array<{ status: string; count: number; pct: number; color: string }>,
  total: number,
): string {
  if (total === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No bids yet. Click <strong>+ New Bid</strong> to create your first one.</div>`;
  }
  // The bar is a flex row; each segment is a div with proportional
  // flex-basis. min-width: 0 so very small segments still show.
  // The color comes from funnelStatusColor (locked above).
  const barHtml = segments
    .map((s) => `<div class="funnel-segment" style="flex:${s.pct};background:${s.color};" title="${escape(s.status)}: ${s.count}"></div>`)
    .join('');
  const legendHtml = segments
    .map((s) => `<div class="funnel-legend-item">
      <span class="funnel-swatch" style="background:${s.color};"></span>
      <span class="funnel-legend-label">${escape(s.status)}</span>
      <span class="funnel-legend-count">${s.count}</span>
    </div>`)
    .join('');
  return `<div class="funnel-bar" role="img" aria-label="Pipeline funnel: ${total} total bids">${barHtml}</div>
    <div class="funnel-legend">${legendHtml}</div>`;
}

/** Render the active-bids list (top 5 in {draft, sent, viewed}). */
function renderActiveBids(
  bids: Array<{ id: string; title: string; status: string; totalCents: number; updatedAt: number; prospectId: string | null }>,
  prospectNameById: Map<string, string>,
): string {
  if (bids.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No active bids. All your bids are closed (won or lost) or you haven't created any yet.</div>`;
  }
  const rows = bids.map((b) => {
    const prospectName = b.prospectId ? prospectNameById.get(b.prospectId) ?? 'Unknown' : 'No prospect';
    return `<a class="overview-row" href="/app/prospects/bids?bid=${escape(b.id)}">
      <div class="overview-row-main">
        <div class="overview-row-title">${escape(b.title || 'Untitled')}</div>
        <div class="overview-row-meta">${escape(prospectName)} · ${escape(formatCents(b.totalCents))}</div>
      </div>
      <span class="status-pill status-${escape(b.status)}">${escape(b.status)}</span>
    </a>`;
  }).join('');
  return `<div class="overview-list">${rows}</div>`;
}

/** Render the recent-activity list (5 most-recently-updated bids). */
function renderRecentBids(
  bids: Array<{ id: string; title: string; status: string; totalCents: number; updatedAt: number; prospectId: string | null }>,
  prospectNameById: Map<string, string>,
): string {
  if (bids.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center;">No activity yet.</div>`;
  }
  const rows = bids.map((b) => {
    const prospectName = b.prospectId ? prospectNameById.get(b.prospectId) ?? 'Unknown' : 'No prospect';
    return `<a class="overview-row" href="/app/prospects/bids?bid=${escape(b.id)}">
      <div class="overview-row-main">
        <div class="overview-row-title">${escape(b.title || 'Untitled')}</div>
        <div class="overview-row-meta">${escape(prospectName)} · ${escape(b.status)} · ${escape(formatCents(b.totalCents))}</div>
      </div>
      <span class="overview-row-time">${escape(formatRelativeTime(b.updatedAt))}</span>
    </a>`;
  }).join('');
  return `<div class="overview-list">${rows}</div>`;
}

/** Format integer cents as $X,XXX.XX (matches the existing formatCents in
 * the inline JS — duplicated here for the server-render path). */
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

export default appProspectsOverview;
