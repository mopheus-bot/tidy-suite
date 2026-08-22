/**
 * Tests for the v2 M1 PR1b polish (2026-08-14).
 *
 * The Customers Overview at /app/customers — applies the dashboard
 * visual identity AND replaces the 3 v0.7.10 placeholders with
 * real widgets. Per V2-M1.md §2.2 + §2.6 + §10.0 (locked Q2.3):
 *
 *   Widget 1: Outstanding invoices (existing, add icon-circle)
 *   Widget 2: Active visits this week (NEW, replaces "Recent customers")
 *   Widget 3: Recent communications (NEW, fills "Upcoming visits" slot)
 *   Widget 4: Top customers by revenue (NEW, replaces "Recent communications"
 *             placeholder per locked Q2.3 — user picked this over the
 *             original "Active contracts" placeholder)
 *
 * Plus the page-head buttons swap + CUSTOMERS_SUBTABS description
 * update (locked Q15).
 *
 * Why source-read tests: the rendered HTML is the source of truth.
 * A refactor that silently drops one of the 3 new widgets, reverts
 * the icon-circle count, or slips the .btn-primary class back into
 * the page-head fails fast on these tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const CUSTOMERS_OVERVIEW = join(__dirname, '..', 'routes', 'app-customers-overview.ts');
const CUSTOMERS_LIST = join(__dirname, '..', 'routes', 'app-customers.ts');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

// =============================================================================
// 4 icon-circles — one per cream-card-sm child
// =============================================================================

describe('Customers Overview has 4 .icon-circle elements (v2-M1.PR1b)', () => {
  const src = readSrc(CUSTOMERS_OVERVIEW);

  it('renders 4 .icon-circle elements (one per cream-card-sm child)', () => {
    // 4 widgets after PR1b: Outstanding invoices, Active visits
    // this week, Recent communications, Top customers by revenue.
    const iconCircleCount = (src.match(/<span class="icon-circle"/g) || []).length;
    expect(iconCircleCount).toBe(4);
  });

  it('uses the 40x40 inline override on all 4 icon-circles', () => {
    const overrideCount = (src.match(/style="width:40px;height:40px;align-self:center;"/g) || []).length;
    expect(overrideCount).toBe(4);
  });

  it('inlines 4 Heroicons SVGs (24x24 each)', () => {
    const svgCount = (src.match(/<svg style="width:24px;height:24px;"/g) || []).length;
    expect(svgCount).toBe(4);
  });

  it('inlines the 4 Heroicons paths (document-currency-dollar, calendar, envelope, chart-bar)', () => {
    // Each path is unique — count each exactly once.
    // 1. document-currency-dollar (Outstanding invoices)
    expect((src.match(/M19\.5 14\.25v-2\.625a3\.375 3\.375 0 0 0-3\.375-3\.375h-1\.5/g) || []).length).toBeGreaterThanOrEqual(1);
    // 2. calendar (Active visits this week)
    expect((src.match(/M6\.75 3v2\.25M17\.25 3v2\.25M3 18\.75V7\.5a2\.25/g) || []).length).toBeGreaterThanOrEqual(1);
    // 3. envelope (Recent communications)
    expect((src.match(/M21\.75 6\.75v10\.5a2\.25 2\.25 0 0 1-2\.25 2\.25h-15/g) || []).length).toBeGreaterThanOrEqual(1);
    // 4. chart-bar (Top customers by revenue)
    expect((src.match(/M3 13\.125C3 12\.504 3\.504 12 4\.125 12h2\.25/g) || []).length).toBeGreaterThanOrEqual(1);
  });
});

// =============================================================================
// Page-head buttons — same dashboard visual swap as PR1a
// =============================================================================

describe('Customers Overview page-head uses the dashboard buttons (v2-M1.PR1b)', () => {
  const src = readSrc(CUSTOMERS_OVERVIEW);

  it('+ Add Customer uses .dash-empty-cta (lavender-pill, NOT .btn-primary)', () => {
    // v0.10.43 — Camel Case (Title Case per the 2026-08-22 UI cleanup).
    expect(src).toMatch(/<a class="dash-empty-cta" href="\/app\/customers\/list\?new=1">\+\s*Add Customer<\/a>/);
    expect(src).not.toMatch(/<a class="btn btn-primary" href="\/app\/customers\/list\?new=1">\+\s*Add Customer<\/a>/);
  });

  it('View All Customers uses .dash-btn-ghost (NOT .btn)', () => {
    // v0.10.43 — Camel Case.
    expect(src).toMatch(/<a class="dash-btn-ghost" href="\/app\/customers\/list">View All Customers<\/a>/);
    expect(src).not.toMatch(/<a class="btn" href="\/app\/customers\/list">View All Customers<\/a>/);
  });
});

// =============================================================================
// 4 widget titles — the new 4 widgets match the V2-M1.md §2.6 + §10.0 plan
// =============================================================================

describe('Customers Overview has the 4 V2-M1 widget titles (v2-M1.PR1b)', () => {
  const src = readSrc(CUSTOMERS_OVERVIEW);

  it('Widget 1: "Outstanding invoices" (kept from v0.7.x)', () => {
    expect(src).toMatch(/<h2 class="overview-section-title"[^>]*>Outstanding invoices<\/h2>/);
  });

  it('Widget 2: "Active visits this week" (NEW, replaces "Recent customers")', () => {
    expect(src).toMatch(/<h2 class="overview-section-title"[^>]*>Active visits this week<\/h2>/);
  });

  it('Widget 3: "Recent communications" (NEW, fills "Upcoming visits" slot)', () => {
    expect(src).toMatch(/<h2 class="overview-section-title"[^>]*>Recent communications<\/h2>/);
  });

  it('Widget 4: "Top customers by revenue" (NEW, per locked Q2.3)', () => {
    expect(src).toMatch(/<h2 class="overview-section-title"[^>]*>Top customers by revenue<\/h2>/);
  });

  it('"Recent customers" widget is GONE (replaced by "Active visits this week")', () => {
    // v0.7.x shipped a "Recent customers" widget at slot 2.
    // PR1b replaces it. The h2 must NOT exist.
    expect(src).not.toMatch(/<h2 class="overview-section-title"[^>]*>Recent customers<\/h2>/);
    // The renderRecentCustomers function is also gone (replaced
    // by 3 new render functions).
    expect(src).not.toMatch(/async function renderRecentCustomers\b/);
  });

  it('"Upcoming visits" placeholder is GONE (replaced with real widget)', () => {
    // v0.7.x shipped a "Coming in PR-C" placeholder at slot 3.
    expect(src).not.toMatch(/<h2 class="overview-section-title"[^>]*>Upcoming visits<\/h2>/);
    expect(src).not.toMatch(/Schedule ships in PR-C/);
  });
});

// =============================================================================
// 3 new render functions are defined
// =============================================================================

describe('Customers Overview defines the 3 new render functions (v2-M1.PR1b)', () => {
  const src = readSrc(CUSTOMERS_OVERVIEW);

  it('defines renderActiveVisitsThisWeek', () => {
    expect(src).toMatch(/async function renderActiveVisitsThisWeek\(/);
  });

  it('defines renderRecentComms', () => {
    expect(src).toMatch(/async function renderRecentComms\(/);
  });

  it('defines renderTopCustomersByRevenue', () => {
    expect(src).toMatch(/async function renderTopCustomersByRevenue\(/);
  });

  it('all 3 new render functions are called from the body', () => {
    // The new body should call all 3 new functions. The calls
    // appear as `${activeVisitsHtml}`, `${recentCommsHtml}`,
    // `${topCustomersHtml}` in the body template literal.
    expect(src).toMatch(/\$\{activeVisitsHtml\}/);
    expect(src).toMatch(/\$\{recentCommsHtml\}/);
    expect(src).toMatch(/\$\{topCustomersHtml\}/);
    // And NOT the old ${recentCustomersHtml} call.
    expect(src).not.toMatch(/\$\{recentCustomersHtml\}/);
  });
});

// =============================================================================
// New CSS classes in page.ts (top-customers chart + active-visits day)
// =============================================================================

describe('New v2-M1.PR1b CSS classes are defined in page.ts (PAGE_CSS)', () => {
  const src = readSrc(PAGE_TS);

  it('defines .top-customers-list + .top-customer-row + .top-customer-bar + .top-customer-bar-fill + .top-customer-name + .top-customer-revenue', () => {
    // The Top customers by revenue chart uses 6 new CSS classes.
    expect(src).toMatch(/\.top-customers-list\s*\{/);
    expect(src).toMatch(/\.top-customer-row\s*\{/);
    expect(src).toMatch(/\.top-customer-bar\s*\{/);
    expect(src).toMatch(/\.top-customer-bar-fill\s*\{/);
    expect(src).toMatch(/\.top-customer-name\s*\{/);
    expect(src).toMatch(/\.top-customer-revenue\s*\{/);
  });

  it('defines .active-visits-day + .recent-comms-opened for the new widgets', () => {
    // The day label on the active visits + the opened icon on
    // the recent comms each get a small class.
    expect(src).toMatch(/\.active-visits-day\s*\{/);
    expect(src).toMatch(/\.recent-comms-opened\s*\{/);
  });
});

// =============================================================================
// CUSTOMERS_SUBTABS description — locked Q15
// =============================================================================

describe('CUSTOMERS_SUBTABS Overview description is updated (v2-M1.PR1b, locked Q15)', () => {
  const src = readSrc(PAGE_TS);

  it('Overview subtab description includes "active visits this week" + "top customers"', () => {
    // The PR1b edit changes:
    //   'The section home. Active contracts + invoices + visits.'
    // to:
    //   'The section home. Outstanding invoices, active visits this
    //    week, recent comms, and top customers.'
    expect(src).toMatch(
      /\{ label: 'Overview',\s+href: '\/app\/customers',\s+description: 'The section home\. Outstanding invoices, active visits this week, recent comms, and top customers\.' \}/
    );
  });

  it('does NOT use the stale "Active contracts + invoices + visits" description', () => {
    expect(src).not.toMatch(/description: 'The section home\. Active contracts \+ invoices \+ visits\.'/);
  });
});

// =============================================================================
// Wrong-file contract (V2-M1.md §0.6 — the v0.7.10 lesson)
// =============================================================================

describe('PR1b wrong-file contract: V2 list page is untouched', () => {
  it('app-customers.ts (V2 list) does NOT gain a parent cream-card overview-card', () => {
    // The v0.7.10 wrong-file mistake added the cream-card
    // overview-card parent to the list page. v0.7.12 reverted
    // it. PR1b must NOT re-introduce the same mistake.
    const listSrc = readSrc(CUSTOMERS_LIST);
    const parentCount = (listSrc.match(/<div class="cream-card overview-card">/g) || []).length;
    expect(parentCount).toBe(0);
  });

  it('app-customers-overview.ts is the file PR1b edited (NOT the list)', () => {
    // The route map (per V2-M1.md §0.6) confirms:
    //   /app/customers → app-customers-overview.ts (line 395)
    //   /app/customers/list → app-customers.ts (V2 list, trap)
    // The Overview file is the one with 4 icon-circles; the
    // list file has 0 (sanity check).
    const listSrc = readSrc(CUSTOMERS_LIST);
    const listIconCircles = (listSrc.match(/<span class="icon-circle"/g) || []).length;
    expect(listIconCircles).toBe(0);

    const overviewSrc = readSrc(CUSTOMERS_OVERVIEW);
    const overviewIconCircles = (overviewSrc.match(/<span class="icon-circle"/g) || []).length;
    expect(overviewIconCircles).toBe(4);
  });
});
