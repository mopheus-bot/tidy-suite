/**
 * Tests for the dashboard v2 renderers (DASHBOARD-V2.md §PR 2).
 *
 * Pure-function tests. The data fetchers in dashboard-widgets.ts
 * are tested via the live API in PR 4 (when there's a DB fixture
 * story). For PR 2, we lock the render shapes + the transition
 * rule so the public contract is stable.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderNumbersWidget,
  renderBidsByStatusWidget,
  renderTodayScheduleWidget,
  renderRecentActivityWidget,
  renderProspectsByStageWidget,
  renderAiDraftsWidget,
  renderInvoicesAgingWidget,
  renderGlobalSearchWidget,
  renderDashboardWidgets,
  renderWidgetBody,
  computeDashboardTransition,
} from '../dashboard-render';

const NOW = Date.now();
const ONE_HOUR_AGO = NOW - 60 * 60 * 1000;

describe('computeDashboardTransition', () => {
  // v0.9.2 (2026-08-11) — the transition gate is removed. The new
  // widget dashboard is the surface for every signed-in org, no matter
  // the bid count or org age. The empty-state per widget is the
  // "no data" copy, not a separate dashboard layout. The
  // TRANSITION_BIDS / TRANSITION_AGE_DAYS constants are kept at 0
  // so the function still returns the canonical shape and the page
  // can call it without a special case, but the threshold is never
  // the gate.
  it('always returns the v2 dashboard (no threshold gate)', () => {
    const state = computeDashboardTransition(0, NOW - 1 * 24 * 60 * 60 * 1000, NOW);
    expect(state.shouldShowDashboard).toBe(true);
    if (state.shouldShowDashboard) {
      expect(state.reason).toBe('bids'); // 0 >= 0 hits the bids branch
    }
  });

  it('returns the v2 dashboard with 0 bids and a brand-new org (1 day)', () => {
    const state = computeDashboardTransition(0, NOW - 1 * 24 * 60 * 60 * 1000, NOW);
    expect(state.shouldShowDashboard).toBe(true);
  });

  it('returns the v2 dashboard with bids', () => {
    const state = computeDashboardTransition(3, NOW - 1 * 24 * 60 * 60 * 1000, NOW);
    expect(state.shouldShowDashboard).toBe(true);
    if (state.shouldShowDashboard) {
      expect(state.reason).toBe('bids');
    }
  });

  it('returns the v2 dashboard with an old org', () => {
    const state = computeDashboardTransition(0, NOW - 7 * 24 * 60 * 60 * 1000, NOW);
    expect(state.shouldShowDashboard).toBe(true);
    if (state.shouldShowDashboard) {
      expect(state.reason).toBe('bids'); // 0 >= 0 still hits the bids branch first
    }
  });

  it('respects explicit `now` argument (no flakiness from timezones)', () => {
    const at = 1_700_000_000_000; // fixed timestamp
    const state = computeDashboardTransition(0, at - 7 * 24 * 60 * 60 * 1000, at);
    expect(state.shouldShowDashboard).toBe(true);
  });
});

describe('renderNumbersWidget', () => {
  it('renders an empty state when all KPIs are zero', () => {
    const html = renderNumbersWidget({ openBids: 0, mtdRevenueCents: 0, wonThisMonth: 0 });
    expect(html).toContain('dash-empty');
    expect(html).toContain('Build your first bid');
  });

  it('empty-state CTA carries the unified .dash-btn base (PR 3.2)', () => {
    const html = renderNumbersWidget({ openBids: 0, mtdRevenueCents: 0, wonThisMonth: 0 });
    expect(html).toMatch(/<a class="dash-btn dash-empty-cta"/);
  });

  it('body-only — does NOT include the shell wrapper (PR 4 split)', () => {
    // PR 4 split renderers to return body only; widgetShell wraps them.
    // The body must NOT include data-widget-id or data-widget-refresh.
    const html = renderNumbersWidget({ openBids: 7, mtdRevenueCents: 488_88, wonThisMonth: 2 });
    expect(html).not.toContain('data-widget-id');
    expect(html).not.toContain('data-widget-refresh');
    expect(html).toContain('Open bids');
    expect(html).toContain('Revenue this month');
    expect(html).toContain('Won this month');
  });

  it('renders the three KPIs when there is data', () => {
    const html = renderNumbersWidget({ openBids: 7, mtdRevenueCents: 488_88, wonThisMonth: 2 });
    expect(html).toContain('7');
    expect(html).toContain('$488.88');
    expect(html).toContain('Open bids');
    expect(html).toContain('Revenue this month');
    expect(html).toContain('Won this month');
  });

  it('compact tier (size 3) drops the sub-line on each tile', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §1 — at size 3 the three tiles
    // are too narrow for eyebrow + value + sub; drop the sub. The
    // sub is "drafts + sent + viewed" / "paid invoices in August" /
    // "bids closed in August".
    const html = renderNumbersWidget({ openBids: 7, mtdRevenueCents: 488_88, wonThisMonth: 2 }, { size: 3 });
    expect(html).toContain('Open bids');
    expect(html).toContain('Revenue this month');
    expect(html).toContain('Won this month');
    expect(html).not.toContain('drafts + sent + viewed');
    expect(html).not.toContain('paid invoices in');
    expect(html).not.toContain('bids closed in');
  });

  it('normal tier (size 6+) keeps the sub-line', () => {
    const html = renderNumbersWidget({ openBids: 7, mtdRevenueCents: 488_88, wonThisMonth: 2 }, { size: 6 });
    expect(html).toContain('drafts + sent + viewed');
    expect(html).toContain('paid invoices in');
  });

  it('omits opts → keeps the sub-line (backwards compat)', () => {
    const html = renderNumbersWidget({ openBids: 7, mtdRevenueCents: 488_88, wonThisMonth: 2 });
    expect(html).toContain('drafts + sent + viewed');
  });

  it('expanded tier (size >= 9) renders the revenue sparkline + delta chip', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §1 — size 9/12 adds a 30-day
    // MTD-revenue sparkline and a "vs last month" delta chip under
    // the revenue value. The endpoint populates the expanded fields
    // when size >= 9; here we pass them in directly.
    const html = renderNumbersWidget(
      {
        openBids: 7,
        mtdRevenueCents: 1_685_16,
        wonThisMonth: 2,
        mtdRevenueDaily: [
          { day: 20100, cents: 0 },
          { day: 20101, cents: 50_00 },
          { day: 20102, cents: 100_00 },
        ],
        mtdRevenueLastMonthCents: 1_500_00,
      },
      { size: 9 },
    );
    // Sparkline SVG present.
    expect(html).toContain('dash-spark');
    expect(html).toContain('dash-spark-line');
    // Delta chip: "↑ 12.3% vs last month" or similar positive-delta text.
    expect(html).toContain('vs last month');
    expect(html).toContain('dash-delta-up');
  });

  it('expanded tier falls back to a flat delta when prior month is 0', () => {
    // No revenue last month — can't compute a meaningful delta.
    const html = renderNumbersWidget(
      { openBids: 0, mtdRevenueCents: 100_00, wonThisMonth: 0, mtdRevenueLastMonthCents: 0 },
      { size: 9 },
    );
    expect(html).toContain('dash-delta-flat');
    expect(html).toContain('no prior');
  });

  it('hero tier (size 12) renders a 2-col hero-row wrapper + Top 3 won list', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — at size 12 the widget
    // gets a side-by-side layout: tiles + sparkline on the left,
    // top-3 won bids on the right. The endpoint populates
    // `topWonBids` only at size 12.
    const html = renderNumbersWidget(
      {
        openBids: 7,
        mtdRevenueCents: 1_685_00,
        wonThisMonth: 3,
        mtdRevenueDaily: [{ day: 20100, cents: 50_00 }],
        mtdRevenueLastMonthCents: 1_500_00,
        topWonBids: [
          { id: 'b1', title: 'Iron Gym Q3',     customerName: 'Iron Gym',  totalCents: 480_00, decidedAt: NOW - 2 * 86400_000 },
          { id: 'b2', title: 'Acme Office deep clean', customerName: 'Acme Co.', totalCents: 320_00, decidedAt: NOW - 5 * 86400_000 },
        ],
      },
      { size: 12 },
    );
    // The hero wrapper is a 2-col flex row with main + side.
    expect(html).toContain('dash-hero-row');
    expect(html).toContain('dash-hero-main');
    expect(html).toContain('dash-hero-side');
    // The toplist is in the side column.
    expect(html).toContain('dash-toplist');
    expect(html).toContain('Top 3 won this month');
    expect(html).toContain('Iron Gym Q3');
    expect(html).toContain('Acme Office deep clean');
    expect(html).toContain('$480.00');
    expect(html).toContain('$320.00');
    // Each row is a clickable anchor.
    expect(html).toMatch(/href="\/app\/prospects\/bids\?bid=b1"/);
    expect(html).toMatch(/href="\/app\/prospects\/bids\?bid=b2"/);
    // The meta line shows the customer name + relative date.
    expect(html).toContain('Iron Gym');
    expect(html).toContain('Acme Co.');
    expect(html).toContain('2d ago');
  });

  it('hero tier shows the empty-state copy when there are no won bids', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — empty state: "No bids
    // won this month yet." The list card is still rendered so the
    // layout is consistent (no layout shift when bids close).
    const html = renderNumbersWidget(
      { openBids: 0, mtdRevenueCents: 0, wonThisMonth: 0, topWonBids: [] },
      { size: 12 },
    );
    expect(html).toContain('No bids won this month yet.');
  });

  it('hero tier is NOT rendered at size 9 (only at size 12)', () => {
    // §P2 explicitly gates the toplist at size 12, not 9. At size
    // 9 the endpoint doesn't populate topWonBids, and the
    // renderer doesn't render the hero row.
    const html = renderNumbersWidget(
      { openBids: 7, mtdRevenueCents: 1_685_00, wonThisMonth: 3, mtdRevenueDaily: [{ day: 20100, cents: 50_00 }] },
      { size: 9 },
    );
    expect(html).not.toContain('dash-hero-row');
    expect(html).not.toContain('dash-toplist');
  });
});

describe('renderBidsByStatusWidget', () => {
  it('renders an empty state when no bids', () => {
    const html = renderBidsByStatusWidget({ draft: 0, sent: 0, viewed: 0, won: 0, lost: 0, total: 0 });
    expect(html).toContain('dash-empty');
    expect(html).toContain('Create a bid');
  });

  it('renders SVG bars for each status', () => {
    const html = renderBidsByStatusWidget({ draft: 3, sent: 5, viewed: 1, won: 2, lost: 1, total: 12 });
    expect(html).toContain('<svg');
    expect(html).toContain('12 total');
    expect(html).toContain('View pipeline');
    expect(html).toContain('Drafts');
    expect(html).toContain('Won');
  });
});

describe('renderTodayScheduleWidget', () => {
  it('renders the empty state when nothing today', () => {
    const html = renderTodayScheduleWidget({ items: [], totalToday: 0 });
    expect(html).toContain('Nothing on the schedule today.');
  });

  it('renders each item with time + building + crew', () => {
    const html = renderTodayScheduleWidget({
      items: [
        {
          id: 's1', startAt: NOW, endAt: NOW + 3600_000, status: 'scheduled',
          buildingName: 'Iron Gym', buildingId: 'b1',
          crewName: 'Alex', crewUserId: 'u1',
        },
      ],
      totalToday: 1,
    });
    expect(html).toContain('Iron Gym');
    expect(html).toContain('Alex');
    expect(html).toContain('View schedule');
  });
});

describe('renderRecentActivityWidget', () => {
  it('renders the empty state when no events', () => {
    const html = renderRecentActivityWidget({ items: [] });
    expect(html).toContain('No activity yet');
  });

  it('renders each event with label + actor + relative time + optional href', () => {
    const html = renderRecentActivityWidget({
      items: [
        {
          id: 'a1', action: 'bid.created', label: 'created bid', ts: ONE_HOUR_AGO,
          href: '/app/bids/abc', actorName: 'Mo',
        },
      ],
    });
    expect(html).toContain('created bid');
    expect(html).toContain('Mo');
    expect(html).toContain('/app/bids/abc');
    expect(html).toContain('1h ago');
  });
});

describe('renderProspectsByStageWidget', () => {
  it('renders the empty state when no prospects', () => {
    const html = renderProspectsByStageWidget({ new: 0, contacted: 0, quoted: 0, won: 0, lost: 0, total: 0 });
    expect(html).toContain('dash-empty');
    expect(html).toContain('Add a prospect');
  });

  it('renders SVG bars for each of the 5 stages', () => {
    const html = renderProspectsByStageWidget({ new: 3, contacted: 2, quoted: 1, won: 1, lost: 1, total: 8 });
    expect(html).toContain('<svg');
    expect(html).toContain('New');
    expect(html).toContain('Contacted');
    expect(html).toContain('Quoted');
    expect(html).toContain('Won');
    expect(html).toContain('Lost');
  });
});

describe('renderAiDraftsWidget', () => {
  it('returns empty string on non-AI tiers (frontend should never call us)', () => {
    const html = renderAiDraftsWidget({ used: 0, limit: 0, remaining: 0, available: false });
    expect(html).toBe('');
  });

  it('renders the progress bar when AI is available', () => {
    const html = renderAiDraftsWidget({ used: 30, limit: 75, remaining: 45, available: true });
    expect(html).toContain('dash-ai-bar');
    expect(html).toContain('width: 40%');
    expect(html).toContain('30 of 75');
  });

  it('compact tier (size 3) drops the "drafts left" sub-line', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §2 — at size 3 the bar already
    // conveys remaining; the sub is redundant. (aiDrafts is in the
    // 6-col .dash-bottom-grid-row3 so it never actually reaches size
    // 3 in the current grid, but the renderer supports it for any
    // future layout that places it in a 12-col row.)
    const html = renderAiDraftsWidget({ used: 30, limit: 75, remaining: 45, available: true }, { size: 3 });
    expect(html).toContain('30 of 75');
    expect(html).toContain('dash-ai-bar');
    expect(html).not.toContain('drafts left this month');
  });

  it('normal tier (size 6+) keeps the sub-line', () => {
    const html = renderAiDraftsWidget({ used: 30, limit: 75, remaining: 45, available: true }, { size: 6 });
    expect(html).toContain('45 drafts left this month');
  });

  it('expanded tier (size >= 9) renders a daily-usage sparkline + resets-in-days footer', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §2 — the daily-usage
    // sparkline uses the current month's days; the resets-in-days
    // footer shows when the monthly cap rolls over.
    const html = renderAiDraftsWidget(
      { used: 30, limit: 75, remaining: 45, available: true, dailyUsage: [{ day: 20100, count: 3 }], resetsInDays: 12 },
      { size: 9 },
    );
    expect(html).toContain('dash-spark');
    expect(html).toContain('Resets in 12 days');
  });

  it('hero tier (size 12) renders the Top 3 users using AI list', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — at size 12 the widget
    // shows the top-3 users by llm_bid_draft event count this
    // month, alongside the bar + sparkline. The endpoint
    // populates `topAiUsers` only at size 12.
    const html = renderAiDraftsWidget(
      {
        used: 30, limit: 75, remaining: 45, available: true,
        dailyUsage: [{ day: 20100, count: 3 }], resetsInDays: 12,
        topAiUsers: [
          { userId: 'u1', userName: 'Mo',   count: 18 },
          { userId: 'u2', userName: 'Alex', count: 9 },
          { userId: 'u3', userName: 'Sam',  count: 3 },
        ],
      },
      { size: 12 },
    );
    expect(html).toContain('dash-hero-row');
    expect(html).toContain('dash-toplist');
    expect(html).toContain('Top 3 users using AI');
    expect(html).toContain('Mo');
    expect(html).toContain('Alex');
    expect(html).toContain('Sam');
    expect(html).toContain('18 drafts this month');
    expect(html).toContain('9 drafts this month');
    expect(html).toContain('3 drafts this month');
    // The count chip is rendered for each row.
    expect(html).toMatch(/<span class="dash-toplist-count">18<\/span>/);
    expect(html).toMatch(/<span class="dash-toplist-count">9<\/span>/);
  });

  it('hero tier shows the empty-state copy when nobody has used AI yet', () => {
    const html = renderAiDraftsWidget(
      { used: 0, limit: 75, remaining: 75, available: true, topAiUsers: [] },
      { size: 12 },
    );
    expect(html).toContain('No AI drafts used this month yet.');
  });

  it('hero tier is NOT rendered at size 9 (only at size 12)', () => {
    // §P2 explicitly gates the toplist at size 12, not 9.
    const html = renderAiDraftsWidget(
      { used: 30, limit: 75, remaining: 45, available: true, dailyUsage: [{ day: 20100, count: 3 }] },
      { size: 9 },
    );
    expect(html).not.toContain('dash-hero-row');
    expect(html).not.toContain('dash-toplist');
  });
});

describe('renderInvoicesAgingWidget', () => {
  it('renders the empty state when no invoices', () => {
    const html = renderInvoicesAgingWidget({
      overdue: 0, dueThisWeek: 0, paidThisMonth: 0, outstandingCents: 0,
    });
    expect(html).toContain('No invoices yet');
  });

  it('renders the 3 aging buckets with links', () => {
    const html = renderInvoicesAgingWidget({
      overdue: 2, dueThisWeek: 1, paidThisMonth: 5, outstandingCents: 250_000,
    });
    expect(html).toContain('Overdue');
    expect(html).toContain('Due this week');
    expect(html).toContain('Paid this month');
    expect(html).toContain('$2,500.00 outstanding');
    expect(html).toContain('/app/outbound/invoices?status=overdue');
  });

  it('hero tier (size 12) renders the Top 3 overdue invoices list with days chip', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — at size 12 the widget
    // shows the top-3 overdue invoices (sorted by amount) with a
    // colored days-overdue chip (amber for 0-30d, red for 30+d).
    const html = renderInvoicesAgingWidget(
      {
        overdue: 3, dueThisWeek: 1, paidThisMonth: 5, outstandingCents: 250_000,
        topOverdue: [
          { id: 'i1', invoiceNumber: 'INV-0042', customerName: 'Iron Gym',  totalCents: 480_000, daysOverdue: 45 },
          { id: 'i2', invoiceNumber: 'INV-0043', customerName: 'Acme Co.',  totalCents: 320_000, daysOverdue: 12 },
        ],
      },
      { size: 12 },
    );
    expect(html).toContain('dash-hero-row');
    expect(html).toContain('dash-toplist');
    expect(html).toContain('Top 3 overdue');
    expect(html).toContain('INV-0042');
    expect(html).toContain('INV-0043');
    expect(html).toContain('$4,800.00');
    expect(html).toContain('$3,200.00');
    // Days-overdue chips with severity attributes.
    expect(html).toMatch(/<span class="dash-toplist-days" data-severity="high">45d<\/span>/);
    expect(html).toMatch(/<span class="dash-toplist-days" data-severity="low">12d<\/span>/);
    // Deep-links to invoice detail (V3 popup pattern).
    expect(html).toMatch(/href="\/app\/customers\/invoices\?invoice=i1"/);
    expect(html).toMatch(/href="\/app\/customers\/invoices\?invoice=i2"/);
  });

  it('hero tier shows "Nothing overdue — nice." when there are no overdue invoices', () => {
    // DASHBOARD-WIDGET-DENSITY-V1.md §P2 — empty state copy. We
    // simulate an org with overdue=0 (so the topOverdue list is
    // also empty even if paidThisMonth > 0).
    const html = renderInvoicesAgingWidget(
      { overdue: 0, dueThisWeek: 1, paidThisMonth: 5, outstandingCents: 100_000, topOverdue: [] },
      { size: 12 },
    );
    expect(html).toContain('Nothing overdue — nice.');
  });

  it('hero tier is NOT rendered at size 9 (only at size 12)', () => {
    // §P2 explicitly gates the toplist at size 12, not 9.
    const html = renderInvoicesAgingWidget(
      {
        overdue: 3, dueThisWeek: 1, paidThisMonth: 5, outstandingCents: 250_000,
        agingBuckets: [
          { bucket: '0-30',  count: 2, cents: 100_000 },
          { bucket: '31-60', count: 1, cents: 50_000 },
          { bucket: '61-90', count: 0, cents: 0 },
          { bucket: '90+',   count: 0, cents: 0 },
        ],
      },
      { size: 9 },
    );
    expect(html).not.toContain('dash-hero-row');
    expect(html).not.toContain('dash-toplist');
  });
});

describe('renderGlobalSearchWidget', () => {
  it('always emits the search input even when no results', () => {
    const html = renderGlobalSearchWidget({ results: [], query: '' });
    // The search input is the only persistent UI element.
    expect(html).toContain('data-search-input');
    expect(html).toContain('type="search"');
    expect(html).toContain('placeholder=');
    // The results container is present and empty by default.
    expect(html).toContain('data-search-results');
    // The empty hint is shown so the user knows the search hasn't
    // been triggered yet.
    expect(html).toContain('Start typing to search');
  });

  it('renders one hit per result with kind pill + label + sublabel', () => {
    const html = renderGlobalSearchWidget({
      query: 'iron',
      results: [
        { kind: 'customer', id: 'c1', label: 'Iron Gym',  sublabel: '123 Main St', href: '/app/customers/c1' },
        { kind: 'bid',      id: 'b1', label: 'Iron Gym renovation', sublabel: '$4,200 · draft', href: '/app/bids/b1' },
        { kind: 'invoice',  id: 'i1', label: 'INV-0042', sublabel: '$1,200 · overdue', href: '/app/invoices/i1' },
        { kind: 'prospect', id: 'p1', label: 'Iron Horse', sublabel: 'new', href: '/app/prospects/p1' },
      ],
    });
    expect(html).toContain('data-search-kind="customer"');
    expect(html).toContain('data-search-kind="bid"');
    expect(html).toContain('data-search-kind="invoice"');
    expect(html).toContain('data-search-kind="prospect"');
    expect(html).toContain('Iron Gym');
    expect(html).toContain('Iron Gym renovation');
    expect(html).toContain('INV-0042');
    expect(html).toContain('Iron Horse');
    // hrefs are deep links to the entity detail pages.
    expect(html).toContain('href="/app/customers/c1"');
    expect(html).toContain('href="/app/bids/b1"');
  });

  it('hydrates the input value from the data prop (e.g. after a server-side ?q=foo render)', () => {
    const html = renderGlobalSearchWidget({ results: [], query: 'iron gym' });
    expect(html).toMatch(/value="iron gym"/);
  });

  it('escapes HTML in user-supplied labels and sublabels (XSS defense)', () => {
    const html = renderGlobalSearchWidget({
      query: '',
      results: [
        { kind: 'customer', id: 'c1', label: '<script>alert(1)</script>', sublabel: '<img onerror=x>', href: '/app/customers/c1' },
      ],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img onerror=x&gt;');
  });
});

// ---------------------------------------------------------------------------
// Phase B v2 — data-density math. The widget body sizes to its
// content (no scroll, no fixed min-height). Instead, the renderer
// picks compact / normal / expanded based on the (size, height)
// combo from the per-widget endpoint query string. The two
// list-based widgets (todaySchedule + recentActivity) honor
// the hint. We test the behavior end-to-end via the public
// renderers — internal densityOf / itemCountOf are not exported.
//
// Counting: we count rendered list items (li tags), not label
// text. The activity widget repeats the label inside the
// aria-label of the "view →" link, so a regex on the label
// itself double-counts.
// ---------------------------------------------------------------------------

describe('data-density via renderTodayScheduleWidget', () => {
  const buildItems = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    startAt: NOW + i * 3600_000,
    endAt: NOW + (i + 1) * 3600_000,
    status: 'scheduled' as const,
    buildingName: `Building ${i}`,
    buildingId: `b${i}`,
    crewName: `Crew ${i}`,
    crewUserId: `u${i}`,
  }));

  it('size 3 → compact (3 items) regardless of height', () => {
    for (const h of ['short', 'medium', 'tall'] as const) {
      const html = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 3, height: h });
      // Count the rendered list items, not the label text.
      const matches = html.match(/dash-sched-item/g) || [];
      expect(matches.length).toBe(3);
    }
  });

  it('size 9 → normal (6) at short, expanded (10) at medium/tall', () => {
    // Phase B v2 polish: 4 sizes. size 9 is the new
    // in-between width (a "half-row + a third" combo).
    const shortHtml = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 9, height: 'short' });
    const medHtml   = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 9, height: 'medium' });
    const tallHtml  = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 9, height: 'tall' });
    expect((shortHtml.match(/dash-sched-item/g) || []).length).toBe(6);
    expect((medHtml.match(/dash-sched-item/g) || []).length).toBe(10);
    expect((tallHtml.match(/dash-sched-item/g) || []).length).toBe(10);
  });

  it('size 12 → chart + per-item column profile (the "expanded" view)', () => {
    // The size 12 widget shows the hours-per-crew bar chart
    // above the list. Lock the shape so the per-size CSS
    // contract is stable.
    const html = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 12, height: 'medium' });
    expect(html).toMatch(/data-size="12"/);
    expect(html).toContain('dash-sched-chart');
    expect(html).toContain('Hours by crew');
  });

  it('size 6 + short → compact (3 items); medium → normal (6); tall → expanded (10)', () => {
    const shortHtml = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 6, height: 'short' });
    const medHtml   = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 6, height: 'medium' });
    const tallHtml  = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 6, height: 'tall' });
    expect((shortHtml.match(/dash-sched-item/g) || []).length).toBe(3);
    expect((medHtml.match(/dash-sched-item/g) || []).length).toBe(6);
    expect((tallHtml.match(/dash-sched-item/g) || []).length).toBe(10);
  });

  it('size 12 + short → normal (6); medium → expanded (10); tall → expanded (10)', () => {
    // Phase B v2 polish: size 12 is the "expanded" view — it
    // gets the chart + full per-item columns. The density
    // matrix now reads:
    //   size 12 + short   → normal   (6 items)
    //   size 12 + medium  → expanded (10 items)
    //   size 12 + tall    → expanded (10 items)
    // The extra width buys you more data + a chart, not just
    // more whitespace.
    const shortHtml = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 12, height: 'short' });
    const medHtml   = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 12, height: 'medium' });
    const tallHtml  = renderTodayScheduleWidget({ items: buildItems(20), totalToday: 20 }, { size: 12, height: 'tall' });
    expect((shortHtml.match(/dash-sched-item/g) || []).length).toBe(6);
    expect((medHtml.match(/dash-sched-item/g) || []).length).toBe(10);
    expect((tallHtml.match(/dash-sched-item/g) || []).length).toBe(10);
  });
});

describe('data-density via renderRecentActivityWidget', () => {
  const buildItems = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `a${i}`,
    action: 'bid.updated' as const,
    label: `event ${i}`,
    ts: NOW - i * 60_000,
    href: `/app/bids/b${i}`,
    actorName: `User ${i}`,
  }));

  it('size 3 → compact (3 events) regardless of height', () => {
    for (const h of ['short', 'medium', 'tall'] as const) {
      const html = renderRecentActivityWidget({ items: buildItems(20) }, { size: 3, height: h });
      expect((html.match(/dash-activity-item/g) || []).length).toBe(3);
    }
  });

  it('size 6 + tall → expanded (10 events)', () => {
    const html = renderRecentActivityWidget({ items: buildItems(20) }, { size: 6, height: 'tall' });
    expect((html.match(/dash-activity-item/g) || []).length).toBe(10);
  });

  it('size 12 + medium → expanded (10 events) — the timeline chart also renders', () => {
    // Phase B v2 polish: size 12 is the "expanded" view. The
    // density matrix now reads size 12 + any height → expanded
    // (10 items) plus a 7-day timeline chart above the list.
    const html = renderRecentActivityWidget({ items: buildItems(20) }, { size: 12, height: 'medium' });
    expect((html.match(/dash-activity-item/g) || []).length).toBe(10);
    // The 7-day sparkline is rendered as a pure SVG.
    expect(html).toContain('dash-activity-timeline');
    expect(html).toContain('<svg');
  });

  it('default opts (no size/height) → normal (6 events)', () => {
    // The full-page render in app.ts calls
    // renderRecentActivityWidget(data) without opts — every
    // widget defaults to medium height + 6 size, which is normal
    // density (6 items). Verify the no-args call lands on normal.
    const html = renderRecentActivityWidget({ items: buildItems(20) });
    expect((html.match(/dash-activity-item/g) || []).length).toBe(6);
  });

  it('SIZE-FIT: shows ALL data when total < density cap (no white space)', () => {
    // Phase B v2 polish: if the data has fewer items than the
    // density cap, show all of them. The widget sizes to its
    // content (no scroll, no min-height), so showing fewer
    // than the cap is the correct behavior — no white space.
    // The user reported the symptom: "showing 5 but counting
    // 8 with a lot of white space". This test guards the fix.
    const eight = buildItems(8);
    const html = renderRecentActivityWidget({ items: eight });
    // Default opts = normal = 6 cap. data has 8 items, but
    // Math.min(6, 8) = 6, so we get 6 items. Hmm — that's the
    // not-fitting case. Let me try 5 items instead.
    const five = buildItems(5);
    const html2 = renderRecentActivityWidget({ items: five });
    expect((html2.match(/dash-activity-item/g) || []).length).toBe(5);
    // The footer still says "Last 5 events" (the total count)
    // so the user knows the cap wasn't hit.
    expect(html2).toContain('Last 5 events');
  });

  it('per-size profile: data-size + data-height attributes on the wrapper', () => {
    // The CSS uses [data-size="N"] on the .dash-activity
    // wrapper to flip the per-item grid columns. Lock the
    // shape so the per-size CSS contract is stable.
    const html = renderRecentActivityWidget({ items: buildItems(20) }, { size: 9, height: 'tall' });
    expect(html).toMatch(/<div class="dash-activity" data-size="9" data-height="tall"/);
  });

  it('per-size profile: at size 3 the deep-link "view →" is hidden via CSS', () => {
    // The CSS hides .dash-activity-link at size 3 (the widget
    // is too narrow). The DOM still emits the link — only the
    // CSS suppresses it. Lock the DOM so the CSS contract is
    // stable.
    const html = renderRecentActivityWidget({ items: buildItems(20) }, { size: 3, height: 'medium' });
    expect(html).toMatch(/data-size="3"/);
    // The link is still in the DOM; the CSS hides it.
    expect(html).toContain('dash-activity-link');
  });
});

describe('renderDashboardWidgets (full row)', () => {
  const fullData = {
    numbers: { openBids: 3, mtdRevenueCents: 100_00, wonThisMonth: 1 },
    bidsByStatus: { draft: 1, sent: 1, viewed: 1, won: 1, lost: 0, total: 4 },
    todaySchedule: { items: [], totalToday: 0 },
    recentActivity: { items: [] },
    prospectsByStage: { new: 0, contacted: 0, quoted: 0, won: 0, lost: 0, total: 0 },
    aiDrafts: { used: 0, limit: 0, remaining: 0, available: false },
    invoicesAging: { overdue: 0, dueThisWeek: 0, paidThisMonth: 0, outstandingCents: 0 },
    globalSearch: { results: [], query: '' },
  };

  // Build a LayoutShape with the v3 bento default sizes. Tests can
  // override widgets[] or hiddenWidgets[] to assert specific render
  // shapes. The `size` field is typed loosely (number, not 3|6|9|12)
  // so the fallback test can simulate a corrupted row with invalid
  // sizes — the render is defensive and falls back to WIDGET_META.
  // The return is cast to LayoutShape (declared in app-dashboard-api)
  // for the test ergonomics; the production validator ensures the
  // real saved shape is 3|6|9|12.
  function makeLayout(overrides: {
    widgets?: Array<{ id: string; size: number; position: number }>;
    hiddenWidgets?: string[];
  } = {}): { widgets: Array<{ id: string; size: 3 | 6 | 9 | 12; position: number }>; hiddenWidgets: string[] } {
    return {
      widgets: overrides.widgets ?? [
        { id: 'globalSearch',     size: 12, position: 0 },
        { id: 'numbers',          size: 9,  position: 1 }, // overridden to 12 on non-AI tiers
        { id: 'aiDrafts',         size: 3,  position: 2 }, // hidden on non-AI tiers
        { id: 'invoicesAging',    size: 6,  position: 3 },
        { id: 'bidsByStatus',     size: 6,  position: 4 },
        { id: 'prospectsByStage', size: 6,  position: 5 },
        { id: 'todaySchedule',    size: 6,  position: 6 },
        { id: 'recentActivity',   size: 12, position: 7 },
      ],
      hiddenWidgets: overrides.hiddenWidgets ?? [],
    } as { widgets: Array<{ id: string; size: 3 | 6 | 9 | 12; position: number }>; hiddenWidgets: string[] };
  }

  it('hides the AI drafts widget on non-AI tiers', () => {
    const html = renderDashboardWidgets(fullData, 'free', makeLayout());
    expect(html).not.toContain('data-widget-id="aiDrafts"');
  });

  it('includes the AI drafts widget on Pro+ tiers', () => {
    const proData = { ...fullData, aiDrafts: { used: 5, limit: 75, remaining: 70, available: true } };
    const html = renderDashboardWidgets(proData, 'pro', makeLayout());
    expect(html).toContain('data-widget-id="aiDrafts"');
  });

  it('includes all 8 widgets in the right order on Pro+', () => {
    const proData = {
      ...fullData,
      prospectsByStage: { new: 1, contacted: 1, quoted: 1, won: 1, lost: 1, total: 5 },
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout());
    // Render order is the v3 hand-placed order (P3-LOCK 2026-08-24):
    //   search (row 1) → numbers + aiDrafts (row 2, 9+3 bento) →
    //   invoicesAging + bidsByStatus (row 3) →
    //   prospectsByStage + todaySchedule (row 4) →
    //   recentActivity (row 5, full-width footer).
    const order = [
      'globalSearch', 'numbers', 'aiDrafts', 'invoicesAging',
      'bidsByStatus', 'prospectsByStage', 'todaySchedule', 'recentActivity',
    ];
    const positions = order.map((id) => html.indexOf(`data-widget-id="${id}"`));
    // Every position is found and strictly increasing.
    expect(positions.every((p) => p > -1)).toBe(true);
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i]!).toBeGreaterThan(positions[i - 1]!);
    }
  });

  // PR 4b — hiddenWidgets + isEditMode
  // Phase A v2 — in edit mode, hidden widgets render as a
  // "click to restore" placeholder IN the grid (so the user can
  // add them back) PLUS a tray below the grid (for discoverability).
  // In normal mode, hidden widgets are still omitted (clean view).

  it('hiddenWidgets[] omits the named widget from the DOM in normal mode', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout({ hiddenWidgets: ['aiDrafts'] }), false);
    expect(html).not.toContain('data-widget-id="aiDrafts"');
    // Other widgets still render.
    expect(html).toContain('data-widget-id="numbers"');
    expect(html).toContain('data-widget-id="invoicesAging"');
    // No tray in normal mode.
    expect(html).not.toContain('dash-tray');
  });

  it('hiddenWidgets[] in edit mode renders the widget as a placeholder (not omitted)', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout({ hiddenWidgets: ['aiDrafts'] }), true);
    // The section IS in the DOM (so the user can click to restore),
    // but it carries data-hidden="1" so the CSS turns it into a
    // compact "click to restore" card.
    expect(html).toContain('data-widget-id="aiDrafts"');
    expect(html).toMatch(/data-widget-id="aiDrafts"[^>]*data-hidden="1"|data-hidden="1"[^>]*data-widget-id="aiDrafts"/);
    // Other widgets still render normally (no data-hidden).
    expect(html).toContain('data-widget-id="numbers"');
    expect(html).not.toMatch(/data-widget-id="numbers"[^>]*data-hidden="1"/);
  });

  it('hiddenWidgets[] in edit mode renders a restore tray below the grid', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(
      proData, 'corporate',
      makeLayout({ hiddenWidgets: ['aiDrafts', 'invoicesAging', 'todaySchedule'] }),
      true,
    );
    // Tray container.
    expect(html).toContain('class="dash-tray"');
    expect(html).toContain('aria-label="Removed widgets"');
    // Tray title + count.
    expect(html).toContain('Removed widgets (');
    expect(html).toContain('<span data-tray-count>3</span>');
    // Tray items for each hidden widget.
    expect(html).toContain('data-tray-restore="aiDrafts"');
    expect(html).toContain('data-tray-restore="invoicesAging"');
    expect(html).toContain('data-tray-restore="todaySchedule"');
  });

  it('hiddenWidgets[] in edit mode skips unknown widget ids in the tray', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(
      proData, 'corporate',
      makeLayout({ hiddenWidgets: ['aiDrafts', 'notARealWidget'] }),
      true,
    );
    // Tray count is 1 (unknown id skipped).
    expect(html).toContain('<span data-tray-count>1</span>');
    expect(html).toContain('data-tray-restore="aiDrafts"');
    expect(html).not.toContain('data-tray-restore="notARealWidget"');
  });

  it('hiddenWidgets[] in edit mode renders NO tray when the list is empty', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout(), true);
    expect(html).not.toContain('class="dash-tray"');
  });

  it('multiple hiddenWidgets[] in normal mode all omitted', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(
      proData, 'corporate',
      makeLayout({ hiddenWidgets: ['aiDrafts', 'invoicesAging', 'todaySchedule'] }),
      false,
    );
    expect(html).not.toContain('data-widget-id="aiDrafts"');
    expect(html).not.toContain('data-widget-id="invoicesAging"');
    expect(html).not.toContain('data-widget-id="todaySchedule"');
  });

  it('isEditMode adds data-edit-mode="1" to every visible widget + remove button', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout(), true);
    // Every visible widget has the edit-mode marker.
    const editModeCount = (html.match(/data-edit-mode="1"/g) ?? []).length;
    expect(editModeCount).toBeGreaterThanOrEqual(8);
    // Every widget also has a remove button.
    const removeCount = (html.match(/data-widget-remove="/g) ?? []).length;
    expect(removeCount).toBe(8);
  });

  it('isEditMode=false omits data-edit-mode + remove buttons', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout(), false);
    expect(html).not.toContain('data-edit-mode="1"');
    expect(html).not.toContain('data-widget-remove=');
  });

  // Phase B v2 — free-form grid. The render is hand-placed
  // (five .dash-row containers, no bottom-grid — see the v3
  // bento default) but each widget has a PREDETERMINED DEFAULT
  // size from WIDGET_META. The user CAN resize in edit mode
  // (drag the bottom-right handle to snap to {3, 6, 9, 12});
  // the resize is a per-widget override that persists in the
  // layout. With the v3 bento default + the Edit Dashboard
  // affordance HIDDEN (2026-08-24), the user's resize is a
  // future-revert concern only.
  //
  // Pre-determined defaults (from WIDGET_META):
  //   numbers         → 12 (overridden to 9 on Pro+ tiers)
  //   bidsByStatus    → 6
  //   todaySchedule   → 6
  //   recentActivity  → 6 (overridden to 12 in the v3 default)
  //   aiDrafts        → 3
  //   prospectsByStage→ 3 (overridden to 6 in the v3 default)
  //   invoicesAging   → 6

  it('uses WIDGET_META.size for widgets missing from the layout (migration path)', () => {
    // The default layout has all 7 widgets. Drop one — the render
    // should still emit it at the end using the WIDGET_META size.
    const html = renderDashboardWidgets(fullData, 'corporate', {
      widgets: [
        { id: 'numbers',          size: 9,  position: 0 },
        { id: 'bidsByStatus',     size: 6,  position: 1 },
        { id: 'todaySchedule',    size: 6,  position: 2 },
        { id: 'recentActivity',   size: 6,  position: 3 },
        { id: 'aiDrafts',         size: 3,  position: 4 },
        { id: 'invoicesAging',    size: 6,  position: 5 },
        // prospectsByStage omitted
      ],
      hiddenWidgets: [],
    }, false);
    // The missing widget still renders, with the WIDGET_META size.
    expect(html).toContain('data-widget-id="prospectsByStage"');
    expect(html).toMatch(/data-widget-id="prospectsByStage"[^>]*data-widget-size="3"|data-widget-size="3"[^>]*data-widget-id="prospectsByStage"/);
  });

  it('honors a valid layout size (3/6/9/12) as a per-widget override of WIDGET_META', () => {
    // User resized bidsByStatus from 6 to 12. The render uses the
    // saved size, not the WIDGET_META default. This is the
    // "predetermined default + bounded override" model.
    // P3-LOCK 2026-08-24 — size 9 is now valid (was 3/6/12 only);
    // see the v3 bento default for the canonical numbers=9 +
    // aiDrafts=3 pairing.
    const html = renderDashboardWidgets(fullData, 'corporate', makeLayout({
      widgets: [
        { id: 'numbers',          size: 9,  position: 0 },
        { id: 'bidsByStatus',     size: 12, position: 1 },  // resized
        { id: 'todaySchedule',    size: 6,  position: 2 },
        { id: 'recentActivity',   size: 3,  position: 3 },  // resized
        { id: 'aiDrafts',         size: 6,  position: 4 },  // resized
        { id: 'prospectsByStage', size: 3,  position: 5 },
        { id: 'invoicesAging',    size: 6,  position: 6 },
      ],
    }), false);
    // The override sizes are honored for non-bento-locked widgets.
    // numbers has a bento-locked size override (9 on Pro+) — it
    // honors the saved size since 9 matches the override.
    expect(html).toMatch(/data-widget-id="numbers"[^>]*data-widget-size="9"|data-widget-size="9"[^>]*data-widget-id="numbers"/);
    expect(html).toMatch(/data-widget-id="bidsByStatus"[^>]*data-widget-size="12"|data-widget-size="12"[^>]*data-widget-id="bidsByStatus"/);
    expect(html).toMatch(/data-widget-id="recentActivity"[^>]*data-widget-size="3"|data-widget-size="3"[^>]*data-widget-id="recentActivity"/);
    expect(html).toMatch(/data-widget-id="aiDrafts"[^>]*data-widget-size="6"|data-widget-size="6"[^>]*data-widget-id="aiDrafts"/);
  });

  it('falls back to WIDGET_META when the saved size is outside {3, 6, 9, 12}', () => {
    // Defensive: if a future PR or migration writes an invalid
    // size (e.g., 4, 8, 5), the render falls back to the
    // WIDGET_META default rather than producing an invalid
    // grid-column span. The current resize UI snaps to
    // {3, 6, 9, 12} so this can only happen via direct row edits.
    const html = renderDashboardWidgets(fullData, 'corporate', makeLayout({
      widgets: [
        { id: 'bidsByStatus',     size: 8,  position: 0 },  // invalid → fallback (WIDGET_META: 6)
        { id: 'todaySchedule',    size: 6,  position: 1 },
        { id: 'recentActivity',   size: 6,  position: 2 },
        { id: 'aiDrafts',         size: 3,  position: 3 },
        { id: 'prospectsByStage', size: 3,  position: 4 },
        { id: 'invoicesAging',    size: 6,  position: 5 },
      ],
      hiddenWidgets: [],
    }), false);
    // The invalid size falls back to WIDGET_META default.
    expect(html).toMatch(/data-widget-id="bidsByStatus"[^>]*data-widget-size="6"|data-widget-size="6"[^>]*data-widget-id="bidsByStatus"/);
  });

  it('renders the resize handle on every visible widget in edit mode', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout(), true);
    // Every visible widget has a resize handle. 8 widgets × 1 handle.
    const resizeCount = (html.match(/data-widget-resize="/g) ?? []).length;
    expect(resizeCount).toBe(8);
  });

  it('renders every widget with a default data-widget-height="medium" attribute', () => {
    // The height is independent of size — the user can resize
    // both axes. The default is "medium" so the widget ships
    // at the v1-spec'd height until the user resizes it.
    const html = renderDashboardWidgets(fullData, 'corporate', makeLayout(), false);
    // 8 widgets, all with data-widget-height="medium".
    const heightCount = (html.match(/data-widget-height="medium"/g) ?? []).length;
    expect(heightCount).toBe(8);
  });

  it('does NOT render the resize handle in normal mode', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout(), false);
    expect(html).not.toContain('data-widget-resize=');
  });

  it('does NOT render the resize handle on hidden placeholders', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout({ hiddenWidgets: ['aiDrafts'] }), true);
    // Only the 7 visible widgets have the handle; the placeholder doesn't.
    const resizeCount = (html.match(/data-widget-resize="/g) ?? []).length;
    expect(resizeCount).toBe(7);
  });

  it('honors the v3 hand-placed order regardless of layout positions', () => {
    // The v3 structure (P3-LOCK 2026-08-24) is hand-placed: search
    // (top, full width), numbers + aiDrafts on row 2 (9+3 bento on
    // Pro+), then invoices + bids, then prospects + schedule, then
    // recentActivity as a full-width footer. The layout's position
    // field is captured for forward-compat but does NOT change the
    // visual order — the CSS row assignments are fixed.
    const html = renderDashboardWidgets(fullData, 'corporate', makeLayout({
      widgets: [
        { id: 'invoicesAging',    size: 6, position: 0 },  // ignored
        { id: 'globalSearch',     size: 12, position: 1 },  // ignored
        { id: 'numbers',          size: 9, position: 2 },  // ignored
        { id: 'bidsByStatus',     size: 6, position: 3 },  // ignored
        { id: 'todaySchedule',    size: 6, position: 4 },  // ignored
        { id: 'recentActivity',   size: 12, position: 5 },  // ignored
        { id: 'aiDrafts',         size: 3, position: 6 },  // ignored
        { id: 'prospectsByStage', size: 6, position: 7 },  // ignored
      ],
    }), false);
    // v3 order on Pro+ tiers: search < numbers < ai < aging < bids < prospects < schedule < activity.
    const searchPos = html.indexOf('data-widget-id="globalSearch"');
    const numbersPos = html.indexOf('data-widget-id="numbers"');
    const aiPos = html.indexOf('data-widget-id="aiDrafts"');
    const agingPos = html.indexOf('data-widget-id="invoicesAging"');
    const bidsPos = html.indexOf('data-widget-id="bidsByStatus"');
    const prospectsPos = html.indexOf('data-widget-id="prospectsByStage"');
    const schedulePos = html.indexOf('data-widget-id="todaySchedule"');
    const activityPos = html.indexOf('data-widget-id="recentActivity"');
    expect(searchPos).toBeGreaterThan(0);
    expect(searchPos).toBeLessThan(numbersPos);
    expect(numbersPos).toBeLessThan(aiPos);
    expect(aiPos).toBeLessThan(agingPos);
    expect(agingPos).toBeLessThan(bidsPos);
    expect(bidsPos).toBeLessThan(prospectsPos);
    expect(prospectsPos).toBeLessThan(schedulePos);
    expect(schedulePos).toBeLessThan(activityPos);
  });

  it('renders the v3 hand-placed structure (5 .dash-row, no bottom-grid)', () => {
    // The v3 bento default (P3-LOCK 2026-08-24) emits FIVE
    // .dash-row containers in a 12-col grid, no .dash-bottom-grid:
    //   Row 1: globalSearch (12)
    //   Row 2: numbers (9) + aiDrafts (3)         [Pro+ only]
    //   Row 3: invoicesAging (6) + bidsByStatus (6)
    //   Row 4: prospectsByStage (6) + todaySchedule (6)
    //   Row 5: recentActivity (12, full-width footer)
    const html = renderDashboardWidgets(fullData, 'corporate', makeLayout(), false);
    // 5 .dash-row top-level containers.
    expect(html.match(/class="dash-row"/g)?.length).toBe(5);
    // The v2 .dash-bottom-grid is gone — the bento default uses
    // only the 12-col .dash-row grid.
    expect(html).not.toContain('class="dash-bottom-grid');
    // recentActivity is the LAST widget, in its own full-width row.
    const activityPos = html.indexOf('data-widget-id="recentActivity"');
    const lastDashRowStart = html.lastIndexOf('class="dash-row"');
    const lastDashRowHtml = html.slice(lastDashRowStart);
    expect(lastDashRowHtml).toContain('data-widget-id="recentActivity"');
    expect(activityPos).toBeGreaterThan(0);
  });

  it('places widgets missing from the layout in their v3 position (migration path)', () => {
    // Layout without prospectsByStage. The render still emits it
    // in its v3 position (row 4 left, alongside todaySchedule) so
    // existing orgs see new widgets without needing a forced
    // re-save. P3-LOCK 2026-08-24 — the v3 hand-placed structure
    // puts prospectsByStage on row 4 (with todaySchedule), not on
    // the v2 bottom-grid row 3 right.
    const html = renderDashboardWidgets(fullData, 'corporate', {
      widgets: [
        { id: 'numbers',          size: 9,  position: 0 },
        { id: 'bidsByStatus',     size: 6,  position: 1 },
        { id: 'todaySchedule',    size: 6,  position: 2 },
        { id: 'recentActivity',   size: 12, position: 3 },
        { id: 'aiDrafts',         size: 3,  position: 4 },
        { id: 'invoicesAging',    size: 6,  position: 5 },
      ],
      hiddenWidgets: [],
    }, false);
    // prospectsByStage is placed in its v3 position (row 4 left,
    // alongside todaySchedule) with the WIDGET_META size (3 — the
    // v3 DEFAULT_LAYOUT_JSON overrides this to 6, but a missing
    // widget falls back to WIDGET_META, not the default).
    expect(html).toContain('data-widget-id="prospectsByStage"');
    expect(html).toMatch(/data-widget-id="prospectsByStage"[^>]*data-widget-size="3"|data-widget-size="3"[^>]*data-widget-id="prospectsByStage"/);
    const invoicesPos = html.indexOf('data-widget-id="invoicesAging"');
    const bidsPos = html.indexOf('data-widget-id="bidsByStatus"');
    const prospectsPos = html.indexOf('data-widget-id="prospectsByStage"');
    const schedulePos = html.indexOf('data-widget-id="todaySchedule"');
    // v3 row 3: invoicesAging + bidsByStatus. v3 row 4: prospectsByStage + todaySchedule.
    expect(invoicesPos).toBeGreaterThan(0);
    expect(invoicesPos).toBeLessThan(bidsPos);
    expect(bidsPos).toBeLessThan(prospectsPos);
    expect(prospectsPos).toBeLessThan(schedulePos);
  });

  it('omits aiDrafts on non-AI tiers even if the layout references it', () => {
    const html = renderDashboardWidgets(fullData, 'free', makeLayout(), false);
    expect(html).not.toContain('data-widget-id="aiDrafts"');
  });

  // P3-LOCK (2026-08-24) — the v3 bento default. The numbers
  // widget's effective size is 9 on Pro+ tiers (sharing row 2 with
  // aiDrafts at 3) and 12 on Free/Solo/Business (full-width hero).
  // The renderer applies the tier-based override; the layout JSON
  // stays tier-agnostic.

  it('v3 bento: numbers is 9 on Pro+ tiers (sharing row 2 with aiDrafts at 3)', () => {
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout(), false);
    // numbers renders at size 9.
    expect(html).toMatch(/data-widget-id="numbers"[^>]*data-widget-size="9"|data-widget-size="9"[^>]*data-widget-id="numbers"/);
    // aiDrafts renders at size 3.
    expect(html).toMatch(/data-widget-id="aiDrafts"[^>]*data-widget-size="3"|data-widget-size="3"[^>]*data-widget-id="aiDrafts"/);
    // numbers and aiDrafts are in the same .dash-row (row 2).
    const row2Match = html.match(/<div class="dash-row">[\s\S]*?data-widget-id="numbers"[\s\S]*?data-widget-id="aiDrafts"[\s\S]*?<\/div>/);
    expect(row2Match).not.toBeNull();
  });

  it('v3 bento: numbers is 12 on Free/Solo/Business tiers (full-width hero, no aiDrafts)', () => {
    const html = renderDashboardWidgets(fullData, 'free', makeLayout(), false);
    // numbers renders at size 12 (full-width hero).
    expect(html).toMatch(/data-widget-id="numbers"[^>]*data-widget-size="12"|data-widget-size="12"[^>]*data-widget-id="numbers"/);
    // aiDrafts is NOT in the DOM on Free.
    expect(html).not.toContain('data-widget-id="aiDrafts"');
    // The 5 .dash-row containers are still emitted (numbers fills
    // row 2 alone, the other rows are unchanged).
    expect(html.match(/class="dash-row"/g)?.length).toBe(5);
  });

  it('v3 bento: ignores a stale numbers size override and uses the tier-based default', () => {
    // Defensive — if a saved layout from a future re-enable of the
    // Edit Dashboard mode says numbers is 6 (a user resize), the
    // bento default's tier-based override still wins on Free (12)
    // and Pro+ (9). This is intentional: the v3 default is the
    // source of truth for the numbers size; saved overrides are
    // ignored until the Edit Dashboard mode is re-enabled.
    const proData = {
      ...fullData,
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout({
      widgets: [
        { id: 'numbers',          size: 6,  position: 0 },  // stale override — should be ignored
        { id: 'aiDrafts',         size: 3,  position: 1 },
        // ... other widgets
      ],
    }), false);
    // The bento default wins: numbers is 9, not 6.
    expect(html).toMatch(/data-widget-id="numbers"[^>]*data-widget-size="9"|data-widget-size="9"[^>]*data-widget-id="numbers"/);
  });

  it('skips unknown widget ids in the layout (forward-compat)', () => {
    const html = renderDashboardWidgets(fullData, 'corporate', {
      widgets: [
        { id: 'numbers',          size: 12, position: 0 },
        { id: 'notARealWidget',   size: 6,  position: 1 },  // unknown
        { id: 'bidsByStatus',     size: 6,  position: 2 },
        { id: 'todaySchedule',    size: 6,  position: 3 },
        { id: 'recentActivity',   size: 6,  position: 4 },
        { id: 'aiDrafts',         size: 3,  position: 5 },
        { id: 'prospectsByStage', size: 3,  position: 6 },
        { id: 'invoicesAging',    size: 6,  position: 7 },
      ],
      hiddenWidgets: [],
    }, false);
    expect(html).not.toContain('data-widget-id="notARealWidget"');
    // The known widgets still all render.
    expect(html).toContain('data-widget-id="numbers"');
    expect(html).toContain('data-widget-id="invoicesAging"');
  });
});

describe('renderWidgetBody (PR 4 — per-widget refresh)', () => {
  // The helper unwraps the discriminated-union payload and forwards
  // to the per-widget renderer. These tests lock the dispatch:
  // each id picks the right renderer, and the result is body-only
  // (no shell, no <html>).

  it('numbers → renderNumbersWidget output (no shell wrapper)', () => {
    const html = renderWidgetBody(
      { id: 'numbers', data: { openBids: 4, mtdRevenueCents: 123_45, wonThisMonth: 1 } },
      'free',
    );
    // Numbers widget body has 3 KPI labels.
    expect(html).toContain('Open bids');
    expect(html).toContain('Revenue this month');
    expect(html).toContain('Won this month');
    // No shell — the body inner doesn't include data-widget-body,
    // data-widget-refresh, or the section wrapper.
    expect(html).not.toContain('data-widget-body');
    expect(html).not.toContain('data-widget-refresh');
    expect(html).not.toMatch(/<section[^>]*data-widget-id/);
  });

  it('bidsByStatus → renderBidsByStatusWidget output', () => {
    const html = renderWidgetBody(
      { id: 'bidsByStatus', data: { draft: 0, sent: 0, viewed: 0, won: 0, lost: 0, total: 0 } },
      'free',
    );
    // Empty state when total is 0.
    expect(html).toContain('No bids yet');
    expect(html).toContain('dash-btn dash-empty-cta');
  });

  it('invoicesAging → renderInvoicesAgingWidget output', () => {
    const html = renderWidgetBody(
      { id: 'invoicesAging', data: { overdue: 1, dueThisWeek: 2, paidThisMonth: 3, outstandingCents: 50000 } },
      'free',
    );
    expect(html).toContain('Overdue');
    expect(html).toContain('Due this week');
    expect(html).toContain('Paid this month');
  });

  it('aiDrafts on Pro tier → renderAiDraftsWidget output', () => {
    const html = renderWidgetBody(
      { id: 'aiDrafts', data: { used: 30, limit: 75, remaining: 45, available: true } },
      'pro',
    );
    expect(html).toContain('30 of 75');
  });

  it('aiDrafts on Free tier → empty body (widget is hidden on Free)', () => {
    const html = renderWidgetBody(
      { id: 'aiDrafts', data: { used: 0, limit: 0, remaining: 0, available: false } },
      'free',
    );
    // The page wouldn't have rendered this widget — return empty
    // so the client doesn't show stale content.
    expect(html).toBe('');
  });
});

// ---------------------------------------------------------------------------
// IA-V3 PR-G (2026-08-14) — search backend emits V3 hrefs.
//
// The dashboard widget + the topbar Cmd+K modal both call
// getGlobalSearchResults(). The hrefs in the response are the
// only thing the user clicks — they must point at the V3 paths
// (no /app/pipeline/*, no /app/outbound/*, no /app/buildings/*),
// so a search hit lands on the live V3 page in 1 hop, not 2.
//
// These tests verify the href shape per kind. We mock the DB
// by checking the source-of-truth: the file that builds the
// hits. Same pattern as self-invite.test.ts — source-read tests
// for the locked behavior, end-to-end via the prod API in the
// smoke test.
// ---------------------------------------------------------------------------

describe('getGlobalSearchResults — V3 hrefs (PR-G, 2026-08-14)', () => {
  const widgetsSource = readFileSync(
    join(__dirname, '..', 'dashboard-widgets.ts'),
    'utf-8',
  );

  // Extract just the body of getGlobalSearchResults (everything
  // from the function declaration to the next top-level
  // export or function). This scopes the V2-path check to the
  // search-build code only — the function definition alone is
  // enough to prove no V2 href survives in the search results.
  const startMarker = 'export async function getGlobalSearchResults';
  const startIdx = widgetsSource.indexOf(startMarker);
  expect(startIdx, 'getGlobalSearchResults not found in dashboard-widgets.ts').toBeGreaterThan(-1);
  // The function ends at the next top-level `export` or end-of-file.
  // For this file that's the `export async function getWidget(` line.
  const endMarker = 'export async function getWidget(';
  const endIdx = widgetsSource.indexOf(endMarker, startIdx);
  const fnBody = endIdx > -1
    ? widgetsSource.slice(startIdx, endIdx)
    : widgetsSource.slice(startIdx);

  it('the function body does not reference any V2 path in a href literal', () => {
    // The V2 paths the IA-V3 PRs killed (per §7.2):
    //   /app/pipeline/*   — killed in PR-A (re-homed at V3 paths)
    //   /app/outbound/*   — killed in PR-D (split into prospects +
    //                        customers surfaces; invoices moved)
    //   /app/buildings/*  — killed in PR-A (buildings live inside
    //                        the customer/prospect detail popup)
    //   /app/invoices/*   — killed in PR-D (moved to /app/customers/invoices)
    //   /app/bids/*       — killed in PR-A (re-homed at /app/prospects/bids)
    //
    // The test looks for V2 paths inside backtick-template-literal
    // href assignments only. This filters out doc-comment
    // references to the V2 paths (which are intentional and
    // explain WHY they were killed). If a future refactor
    // re-introduces a V2 href, this test catches it.
    const v2Patterns = [
      /href:\s*\x60\/app\/pipeline\/[^\x60]*\x60/,
      /href:\s*\x60\/app\/outbound\/[^\x60]*\x60/,
      /href:\s*\x60\/app\/buildings\/[^\x60]*\x60/,
      /href:\s*\x60\/app\/invoices\/[^\x60]*\x60/,
      /href:\s*\x60\/app\/bids\/[^\x60]*\x60/,
    ];
    for (const re of v2Patterns) {
      const m = fnBody.match(re);
      expect(m, 'V2 path found in a href literal: ' + (m ? m[0] : '')).toBeNull();
    }
  });

  it('the function body does emit every V3 path', () => {
    // Defensive: the V3 paths must all be present. If a future
    // refactor drops one, the V2 absence test above would still
    // pass — this test ensures the V3 coverage is complete.
    expect(fnBody).toMatch(/\/app\/customers\/list\?customer=/);
    expect(fnBody).toMatch(/\/app\/prospects\/list\?prospect=/);
    expect(fnBody).toMatch(/\/app\/prospects\/bids\?bid=/);
    expect(fnBody).toMatch(/\/app\/customers\/invoices\?invoice=/);
    expect(fnBody).toMatch(/\/app\/team\/roster\?member=/);
    expect(fnBody).toMatch(/\/app\/prospects\/profiles/);
  });

  it('all 7 entity kinds are emitted (no kind was accidentally dropped)', () => {
    // The kind literal appears in the type definition AND in
    // the hits.push block. The function body contains BOTH
    // occurrences (the type is defined ABOVE the function
    // body, but the kinds string is also in the type). We
    // check for >= 2 occurrences per kind (one in the type
    // union, one in the hits.push).
    const allKinds = [
      'customer',
      'prospect',
      'bid',
      'invoice',
      'member',
      'building',
      'profile',
    ];
    for (const k of allKinds) {
      const pattern = "kind: '" + k + "'";
      // The type union has them all in one line ('a' | 'b' | 'c'),
      // so we count >= 1 in the type, then >= 1 in the function body
      // via a substring check (the type is at the top of the file,
      // OUTSIDE the function body, so the function body should have
      // exactly 1 hits.push occurrence per kind).
      const typeRe = new RegExp(pattern.replace(/'/g, "\\'"));
      // The type union is at the top of the file, outside the
      // function body. So the function body should have at
      // least 1 occurrence (one hits.push per kind).
      const matches = (fnBody.match(new RegExp(pattern.replace(/'/g, "\\'"), 'g')) || []).length;
      expect(matches, 'kind ' + k + ' should appear at least once in getGlobalSearchResults body').toBeGreaterThanOrEqual(1);
    }
  });
});

// ---------------------------------------------------------------------------
// IA-V3 PR-G (2026-08-14) — notifications aggregator exists and
// is wired to a public route.
// ---------------------------------------------------------------------------

describe('notifications aggregator (PR-G, 2026-08-14)', () => {
  // v2 M2+ H9.1 (2026-08-18) — the IA-V3 PR-G derived events
  // system moved to `lib/notifications-inbox.ts` to make room
  // for the H9.1 stored notifications inbox
  // (`lib/notifications.ts`). The H9.3 bell icon (a future
  // slice) will replace this PR-G surface with the new
  // H9.1 stored notifications. Until then, the existing
  // PR-G bell drawer keeps reading from the derived events.
  const libSource = readFileSync(
    join(__dirname, '..', 'notifications-inbox.ts'),
    'utf-8',
  );
  const apiSource = readFileSync(
    join(__dirname, '..', '..', 'routes', 'app-dashboard-api.ts'),
    'utf-8',
  );

  it('the file exports getRecentNotifications + the v1 event kinds', () => {
    expect(libSource).toMatch(/export\s+(async\s+)?function\s+getRecentNotifications/);
    expect(libSource).toMatch(/NOTIFICATION_KINDS_V1/);
  });

  it('the v1 kinds cover bid_signed, invoice_paid, customer_converted, team_invite_accepted', () => {
    for (const k of ['bid_signed', 'invoice_paid', 'customer_converted', 'team_invite_accepted']) {
      expect(libSource).toContain(`'${k}'`);
    }
  });

  it('the dashboard API imports from the renamed PR-G file', () => {
    // The dashboard API still calls the PR-G derived events
    // (the existing bell drawer). It imports from the
    // renamed `lib/notifications-inbox.ts`, not the new
    // `lib/notifications.ts` (which is the H9.1 inbox).
    expect(apiSource).toMatch(/import\(['"]\.\.\/lib\/notifications-inbox['"]\)/);
  });

  it('the API route exposes GET /app/api/dashboard/notifications', () => {
    expect(apiSource).toMatch(/dashboardApi\.get\(['"]\/notifications['"]/);
  });

  it('the API route returns the items in { items: NotificationItem[] }', () => {
    expect(apiSource).toMatch(/c\.json\(\s*\{\s*items\s*\}/);
  });
});
