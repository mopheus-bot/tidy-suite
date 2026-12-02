/**
 * Tests for the polish (2026-08-14).
 *
 * The "apply the dashboard visual to the 3 Overview pages" polish
 * (per the design notes + + A). = Prospects Overview.
 * The pattern:
 *   - 3 × `.icon-circle` (40x40 inline override, 24x24 inline
 *     Heroicons SVG inside) — one per cream-card-sm child:
 *     Pipeline funnel / Active bids / Recent activity.
 *   - Page-head buttons swap: `.btn-primary` → `.dash-empty-cta`
 *     (lavender-pill), `.btn` → `.dash-btn-ghost` (ghost).
 *   - PROSPECTS_SUBTABS "Overview" description is the new text
 * (locked in the design notes).
 *
 * Why source-read tests: the rendered HTML is the source of truth.
 * A refactor that drops the icon-circles, re-introduces the
 * .btn-primary class on the page-head, or reverts the subtab
 * description fails fast on these tests.
 *
 * The wrong-file contract (per the design notes — the
 * Lesson): the list page `app-prospects.ts` is the TRAP. It
 * Must NOT be edited. The cream-card overview-card
 * count on the list page stays 0.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const PROSPECTS_OVERVIEW = join(__dirname, '..', 'routes', 'app-prospects-overview.ts');
const PROSPECTS_LIST = join(__dirname, '..', 'routes', 'app-prospects.ts');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

// =============================================================================
// Icon circles — 3 per Overview page (40x40 inline, 24x24 inner SVG)
// =============================================================================

describe('Prospects Overview has 3 .icon-circle elements (v2-M1.PR1a)', () => {
  const src = readSrc(PROSPECTS_OVERVIEW);

  it('renders 3 .icon-circle elements (one per cream-card-sm child)', () => {
    // The 3 widgets are: Pipeline funnel, Active bids, Recent
    // activity. Each gets a 40x40 .icon-circle (inline override)
    // with a 24x24 Heroicons SVG inside.
    const iconCircleCount = (src.match(/<span class="icon-circle"/g) || []).length;
    expect(iconCircleCount).toBe(3);
  });

  it('Uses the 40x40 inline override (per the design notes)', () => {
    // The dashboard's icon-circle is 56x56 by default. The
    // Overview pages use a smaller 40x40 (lighter visual on
    // the cream-card-sm children). The override is inline.
    const overrideCount = (src.match(/style="width:40px;height:40px;align-self:center;"/g) || []).length;
    expect(overrideCount).toBe(3);
  });

  it('inlines 3 Heroicons SVGs (funnel, document-text, clock) at 24x24', () => {
    // The SVGs use stroke="currentColor" + 1.5px stroke to
    // match the dashboard's Account card visual.
    const svgCount = (src.match(/<svg style="width:24px;height:24px;"/g) || []).length;
    expect(svgCount).toBe(3);
  });

  it('inlines the funnel / document-text / clock SVG paths', () => {
    // The 3 Heroicons paths in the edit:
    //   - funnel (Pipeline funnel widget)
    //   - document-text (Active bids widget)
    //   - clock (Recent activity widget)
    // Each path appears exactly once.
    expect((src.match(/M12 3c2\.755 0 5\.455\.232 8\.083\.678/g) || []).length).toBeGreaterThanOrEqual(1);
    expect((src.match(/M19\.5 14\.25v-2\.625a3\.375 3\.375 0 0 0-3\.375-3\.375h-1\.5A1\.125/g) || []).length).toBeGreaterThanOrEqual(1);
    expect((src.match(/M12 6v6h4\.5m4\.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z/g) || []).length).toBeGreaterThanOrEqual(1);
  });
});

// =============================================================================
// Page-head buttons — .btn-primary → .dash-empty-cta, .btn → .dash-btn-ghost
// =============================================================================

describe('Prospects Overview page-head uses the dashboard buttons (v2-M1.PR1a)', () => {
  const src = readSrc(PROSPECTS_OVERVIEW);

  it('+ New Bid uses .dash-empty-cta (lavender-pill, NOT .btn-primary)', () => {
    // The "+ New Bid" link points to /app/prospects/bids/generator.
    // Per the design notes, page-head primary actions use
    // .dash-empty-cta (lavender-pill on cream, filled-purple
    // Override on the dark page header. .btn-primary
    // (filled purple) is the OLD style — must NOT be in the page-head.
    // Camel Case (Title Case per the 2026-08-22 UI cleanup) — every
    // major word capitalized, no all-lowercase.
    expect(src).toMatch(/<a class="dash-empty-cta" href="\/app\/prospects\/bids\/generator">\+\s*New Bid<\/a>/);
    expect(src).not.toMatch(/<a class="btn btn-primary" href="\/app\/prospects\/bids\/generator">\+\s*New Bid<\/a>/);
  });

  it('View All Bids uses .dash-btn-ghost (NOT .btn)', () => {
    // The "View All Bids" link points to /app/prospects/bids.
    // Per the design notes, page-head secondary actions use
    // .dash-btn-ghost (outlined neutral, light-text override on
    // The dark page header. .btn (no ghost
    // variant) is the OLD style — must NOT be in the page-head.
    // Camel Case — Title Case per the 2026-08-22 UI cleanup.
    expect(src).toMatch(/<a class="dash-btn-ghost" href="\/app\/prospects\/bids">View All Bids<\/a>/);
    expect(src).not.toMatch(/<a class="btn" href="\/app\/prospects\/bids">View All Bids<\/a>/);
  });
});

// =============================================================================
// Subtab description — PROSPECTS_SUBTABS first item
// =============================================================================

describe('PROSPECTS_SUBTABS Overview description is updated (v2-M1.PR1a, locked)', () => {
  const src = readSrc(PAGE_TS);

  it('Overview subtab description includes "active bids"', () => {
    // The edit changes:
    //   'The section home. Pipeline funnel + recent activity.'
    // to:
    //   'The section home. Pipeline funnel, active bids, and recent activity.'
    // The new description matches the page's actual content
    // (the "Active bids" widget already ships, +).
    expect(src).toMatch(
      /\{ label: 'Overview',\s+href: '\/app\/prospects',\s+description: 'The section home\. Pipeline funnel, active bids, and recent activity\.' \}/
    );
  });

  it('does NOT use the stale "Pipeline funnel + recent activity" description (no comma list)', () => {
    // The old description (pre-PR1a) missed the "Active bids"
    // widget. A refactor that silently reverts the description
    // fails fast on this test.
    expect(src).not.toMatch(/description: 'The section home\. Pipeline funnel \+ recent activity\.'/);
  });
});

// =============================================================================
// Wrong-file contract (the design notes — the lesson)
// =============================================================================

describe('Wrong-file contract: list page is untouched', () => {
  it('App-prospects.ts (list) does NOT gain a parent cream-card overview-card', () => {
    // The wrong-file mistake added the cream-card
    // Overview-card parent to the list page. reverted
    // It. must NOT re-introduce the same mistake.
    const listSrc = readSrc(PROSPECTS_LIST);
    const parentCount = (listSrc.match(/<div class="cream-card overview-card">/g) || []).length;
    expect(parentCount).toBe(0);
  });

  it('App-prospects-overview.ts is the file edited (NOT the list)', () => {
    // The route map (per the design notes) confirms:
    //   /app/prospects → app-prospects-overview.ts (line 394)
    //   /app/prospects/list → app-prospects.ts (list, trap)
    // The Overview file is 13.9KB; the list file is separate.
    // This test reads BOTH files and asserts the icon-circle
    // Count is 0 in the list (the list is not edited)
    // and 3 in the Overview.
    const listSrc = readSrc(PROSPECTS_LIST);
    const listIconCircles = (listSrc.match(/<span class="icon-circle"/g) || []).length;
    expect(listIconCircles).toBe(0);

    const overviewSrc = readSrc(PROSPECTS_OVERVIEW);
    const overviewIconCircles = (overviewSrc.match(/<span class="icon-circle"/g) || []).length;
    expect(overviewIconCircles).toBe(3);
  });
});
