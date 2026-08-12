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

  // Build a LayoutShape with the default 7-widget order. Tests can
  // override widgets[] or hiddenWidgets[] to assert specific render
  // shapes.
  function makeLayout(overrides: {
    widgets?: Array<{ id: string; size: 3 | 6 | 12; position: number }>;
    hiddenWidgets?: string[];
  } = {}): { widgets: Array<{ id: string; size: 3 | 6 | 12; position: number }>; hiddenWidgets: string[] } {
    return {
      widgets: overrides.widgets ?? [
        { id: 'numbers',          size: 12, position: 0 },
        { id: 'bidsByStatus',     size: 6,  position: 1 },
        { id: 'todaySchedule',    size: 6,  position: 2 },
        { id: 'recentActivity',   size: 6,  position: 3 },
        { id: 'aiDrafts',         size: 3,  position: 4 },
        { id: 'prospectsByStage', size: 3,  position: 5 },
        { id: 'invoicesAging',    size: 6,  position: 6 },
      ],
      hiddenWidgets: overrides.hiddenWidgets ?? [],
    };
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

  it('includes all 7 widgets in the right order on Pro+', () => {
    const proData = {
      ...fullData,
      prospectsByStage: { new: 1, contacted: 1, quoted: 1, won: 1, lost: 1, total: 5 },
      aiDrafts: { used: 5, limit: 75, remaining: 70, available: true },
    };
    const html = renderDashboardWidgets(proData, 'corporate', makeLayout());
    // Render order is the position-sorted order from the layout.
    const order = ['numbers', 'bidsByStatus', 'todaySchedule', 'recentActivity', 'aiDrafts', 'prospectsByStage', 'invoicesAging'];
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
    expect(editModeCount).toBeGreaterThanOrEqual(7);
    // Every widget also has a remove button.
    const removeCount = (html.match(/data-widget-remove="/g) ?? []).length;
    expect(removeCount).toBe(7);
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

  // Phase B v2 — free-form grid. The render honors widgets[].size
  // for the grid-column span and widgets[].position for render order.

  it('honors widgets[].size — each cell uses its own size, not the WIDGET_META default', () => {
    const html = renderDashboardWidgets(fullData, 'corporate', makeLayout({
      widgets: [
        { id: 'numbers',          size: 6,  position: 0 },  // was 12, now 6
        { id: 'bidsByStatus',     size: 12, position: 1 },  // was 6, now 12
        { id: 'todaySchedule',    size: 6,  position: 2 },
        { id: 'recentActivity',   size: 3,  position: 3 },  // was 6, now 3
        { id: 'aiDrafts',         size: 6,  position: 4 },  // was 3, now 6
        { id: 'prospectsByStage', size: 3,  position: 5 },
        { id: 'invoicesAging',    size: 6,  position: 6 },
      ],
    }), false);
    // The size attribute on the section reflects the layout's size.
    expect(html).toMatch(/data-widget-id="numbers"[^>]*data-widget-size="6"|data-widget-size="6"[^>]*data-widget-id="numbers"/);
    expect(html).toMatch(/data-widget-id="bidsByStatus"[^>]*data-widget-size="12"|data-widget-size="12"[^>]*data-widget-id="bidsByStatus"/);
    expect(html).toMatch(/data-widget-id="recentActivity"[^>]*data-widget-size="3"|data-widget-size="3"[^>]*data-widget-id="recentActivity"/);
  });

  it('honors widgets[].position — the render order is the position-sorted order', () => {
    const html = renderDashboardWidgets(fullData, 'corporate', makeLayout({
      widgets: [
        { id: 'invoicesAging',    size: 6, position: 0 },  // moved to the front
        { id: 'bidsByStatus',     size: 6, position: 1 },
        { id: 'numbers',          size: 12, position: 2 },
        { id: 'todaySchedule',    size: 6, position: 3 },
        { id: 'recentActivity',   size: 6, position: 4 },
        { id: 'aiDrafts',         size: 3, position: 5 },
        { id: 'prospectsByStage', size: 3, position: 6 },
      ],
    }), false);
    // invoicesAging is first (position 0), numbers is third (position 2).
    const invoicesPos = html.indexOf('data-widget-id="invoicesAging"');
    const numbersPos = html.indexOf('data-widget-id="numbers"');
    const bidsPos = html.indexOf('data-widget-id="bidsByStatus"');
    expect(invoicesPos).toBeGreaterThan(0);
    expect(invoicesPos).toBeLessThan(bidsPos);
    expect(bidsPos).toBeLessThan(numbersPos);
  });

  it('appends widgets missing from the layout (migration path for new widgets)', () => {
    // Layout without prospectsByStage. The render should still emit
    // it at the end (using WIDGET_META.size) so existing orgs see
    // new widgets without needing a forced re-save.
    const html = renderDashboardWidgets(fullData, 'corporate', {
      widgets: [
        { id: 'numbers',          size: 12, position: 0 },
        { id: 'bidsByStatus',     size: 6,  position: 1 },
        { id: 'todaySchedule',    size: 6,  position: 2 },
        { id: 'recentActivity',   size: 6,  position: 3 },
        { id: 'aiDrafts',         size: 3,  position: 4 },
        { id: 'invoicesAging',    size: 6,  position: 5 },
      ],
      hiddenWidgets: [],
    }, false);
    // prospectsByStage is appended at the end (after invoicesAging).
    const invoicesPos = html.indexOf('data-widget-id="invoicesAging"');
    const prospectsPos = html.indexOf('data-widget-id="prospectsByStage"');
    expect(invoicesPos).toBeGreaterThan(0);
    expect(prospectsPos).toBeGreaterThan(invoicesPos);
  });

  it('omits aiDrafts on non-AI tiers even if the layout references it', () => {
    const html = renderDashboardWidgets(fullData, 'free', makeLayout(), false);
    expect(html).not.toContain('data-widget-id="aiDrafts"');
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
