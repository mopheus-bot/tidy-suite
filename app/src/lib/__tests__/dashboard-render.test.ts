/**
 * Tests for the dashboard v2 renderers (DASHBOARD-V2.md §PR 2).
 *
 * Pure-function tests. The data fetchers in dashboard-widgets.ts
 * are tested via the live API in PR 4 (when there's a DB fixture
 * story). For PR 2, we lock the render shapes + the transition
 * rule so the public contract is stable.
 */
import { describe, it, expect } from 'vitest';
import {
  renderNumbersWidget,
  renderBidsByStatusWidget,
  renderTodayScheduleWidget,
  renderRecentActivityWidget,
  renderProspectsByStageWidget,
  renderAiDraftsWidget,
  renderInvoicesAgingWidget,
  renderDashboardWidgets,
  computeDashboardTransition,
} from '../dashboard-render';

const NOW = Date.now();
const ONE_HOUR_AGO = NOW - 60 * 60 * 1000;

describe('computeDashboardTransition', () => {
  it('returns first_run when bids < 3 AND org is < 7 days old', () => {
    const state = computeDashboardTransition(0, NOW - 1 * 24 * 60 * 60 * 1000, NOW);
    expect(state.shouldShowDashboard).toBe(false);
    if (!state.shouldShowDashboard) {
      expect(state.reason).toBe('first_run');
      expect(state.bids).toBe(0);
      expect(state.orgAgeDays).toBe(1);
    }
  });

  it('transitions to dashboard once bids reach 3', () => {
    const state = computeDashboardTransition(3, NOW - 1 * 24 * 60 * 60 * 1000, NOW);
    expect(state.shouldShowDashboard).toBe(true);
    if (state.shouldShowDashboard) {
      expect(state.reason).toBe('bids');
    }
  });

  it('transitions to dashboard once org is ≥7 days old', () => {
    const state = computeDashboardTransition(0, NOW - 7 * 24 * 60 * 60 * 1000, NOW);
    expect(state.shouldShowDashboard).toBe(true);
    if (state.shouldShowDashboard) {
      expect(state.reason).toBe('age');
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
    expect(html).toContain('data-widget-id="numbers"');
  });

  it('empty-state CTA carries the unified .dash-btn base (PR 3.2)', () => {
    const html = renderNumbersWidget({ openBids: 0, mtdRevenueCents: 0, wonThisMonth: 0 });
    expect(html).toMatch(/<a class="dash-btn dash-empty-cta"/);
  });

  it('widget refresh button carries .dash-btn + .dash-btn-sm base (PR 3.2)', () => {
    const html = renderNumbersWidget({ openBids: 7, mtdRevenueCents: 488_88, wonThisMonth: 2 });
    // The widget header includes a refresh button. The base
    // class + .dash-btn-sm modifier must be on it so the
    // smaller touch target (32px) applies.
    expect(html).toMatch(/<button[^>]*class="dash-btn dash-btn-sm dash-widget-refresh"/);
  });

  it('renders the three KPIs when there is data', () => {
    const html = renderNumbersWidget({ openBids: 7, mtdRevenueCents: 488_88, wonThisMonth: 2 });
    expect(html).toContain('7');
    expect(html).toContain('$488.88');
    expect(html).toContain('Open bids');
    expect(html).toContain('Revenue this month');
    expect(html).toContain('Won this month');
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
    expect(html).toContain('data-widget-id="prospectsByStage"');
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
    expect(html).toContain('/app/invoices?status=overdue');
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
  };

  it('hides the AI drafts widget on non-AI tiers', () => {
    const html = renderDashboardWidgets(fullData, 'free');
    expect(html).not.toContain('data-widget-id="aiDrafts"');
  });

  it('includes the AI drafts widget on Pro+ tiers', () => {
    const proData = { ...fullData, aiDrafts: { used: 5, limit: 75, remaining: 70, available: true } };
    const html = renderDashboardWidgets(proData, 'pro');
    expect(html).toContain('data-widget-id="aiDrafts"');
  });

  it('includes all 7 widgets in the right order on Pro+', () => {
    const proData = {
      ...fullData,
      prospectsByStage: { new: 1, contacted: 1, quoted: 1, won: 1, lost: 1, total: 5 },
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate');
    // The actual rendered order. recentActivity leads the bottom 2-row
    // grid (left, spans both rows); aiDrafts and prospectsByStage are
    // the row-3 right-side pair; invoicesAging is the row-4 right-side
    // widget taking the full 6 cols.
    const order = ['numbers', 'bidsByStatus', 'todaySchedule', 'recentActivity', 'aiDrafts', 'prospectsByStage', 'invoicesAging'];
    const positions = order.map((id) => html.indexOf(`data-widget-id="${id}"`));
    // Every position is found and strictly increasing.
    expect(positions.every((p) => p > -1)).toBe(true);
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i]!).toBeGreaterThan(positions[i - 1]!);
    }
  });
});
