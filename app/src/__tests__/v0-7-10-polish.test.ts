/**
 * Tests for the v0.7.10 + v0.7.11 cream-card work (2026-08-14).
 *
 * The "individual cards with a parent card" pattern. Per the
 * author direction 2026-08-14 14:16 EDT: "everything needed
 * individual cards, with a parent card, indentically do all of
 * the other pages, on-brand."
 *
 * The pattern:
 *   - Parent: <div class="cream-card overview-card">
 *   - Children: N × <div class="cream-card-sm"> (one per section)
 *   - Inside each cream-card-sm: <section class="overview-section">
 *     containing the h2 + the content
 *
 * v0.7.10 v1 used .overview-section (a styled div) + .overview-
 * divider (<hr>). The user pointed out the v0.7.11 fix: "individual
 * cards, with a parent card" means each section is its own
 * .cream-card-sm (actual card surface with border + shadow), not
 * a divider between styled divs. v0.7.11 removes .overview-divider
 * entirely (the cards' own borders carry the separation) and the
 * .overview-section class becomes a thin layout container for the
 * cream-card-sm child.
 *
 * Why source-read tests: the rendered HTML is the source of truth.
 * A refactor that silently drops the cream-card wrapper, drops the
 * cream-card-sm children, or re-introduces the .overview-divider
 * fails fast on these tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const PROSPECTS_OVERVIEW = join(__dirname, '..', 'routes', 'app-prospects-overview.ts');
const CUSTOMERS_OVERVIEW = join(__dirname, '..', 'routes', 'app-customers-overview.ts');
const TEAM_OVERVIEW = join(__dirname, '..', 'routes', 'app-team-overview.ts');
const PROSPECTS_LIST = join(__dirname, '..', 'routes', 'app-prospects.ts');
const CUSTOMERS_LIST = join(__dirname, '..', 'routes', 'app-customers.ts');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

// =============================================================================
// Parent tab hover color (v0.7.10 bug fix — unchanged in v0.7.11)
// =============================================================================

describe('parent tab hover color (v0.7.10 bug fix)', () => {
  const src = readSrc(PAGE_TS);

  it('.parent-tab:hover uses a paper shade (not dark ink)', () => {
    // The bug: the old rule was `color: var(--ink, var(--paper))`.
    // The fallback never fired because --ink IS defined (#241538,
    // the dark purple topbar bg). The hover text was dark-purple-
    // on-dark-purple, unreadable.
    // The fix: use a paper shade directly. var(--paper) is the
    // bright cream, full brightness against the dark topbar.
    // Match the hover rule and verify it does NOT use var(--ink).
    const hoverRule = src.match(/\.parent-tab:hover\s*\{[^}]+\}/);
    expect(hoverRule, '.parent-tab:hover rule not found').toBeTruthy();
    expect(hoverRule![0]).not.toMatch(/color:\s*var\(--ink/);
    expect(hoverRule![0]).toMatch(/color:\s*var\(--paper\)/);
  });
});

// =============================================================================
// Overview pages: parent cream-card with cream-card-sm children
// =============================================================================

describe('Overview pages use parent .cream-card + N .cream-card-sm children (v0.7.11)', () => {
  it('Prospects Overview: 1 parent + 3 cream-card-sm children (no dividers)', () => {
    const src = readSrc(PROSPECTS_OVERVIEW);
    // 1 parent cream-card
    const parentCount = (src.match(/<div class="cream-card overview-card">/g) || []).length;
    expect(parentCount).toBe(1);
    // 3 cream-card-sm children (Pipeline funnel, Active bids, Recent activity)
    const childCount = (src.match(/<div class="cream-card-sm">/g) || []).length;
    expect(childCount).toBe(3);
    // 0 .overview-divider (the cards' own borders carry the separation)
    const dividerCount = (src.match(/<hr class="overview-divider" \/>/g) || []).length;
    expect(dividerCount).toBe(0);
    // 3 .overview-section layout containers (one inside each cream-card-sm)
    const sectionCount = (src.match(/<section class="overview-section">/g) || []).length;
    expect(sectionCount).toBe(3);
  });

  it('Customers Overview: 1 parent + 4 cream-card-sm children (no dividers)', () => {
    const src = readSrc(CUSTOMERS_OVERVIEW);
    // 1 parent cream-card
    const parentCount = (src.match(/<div class="cream-card overview-card">/g) || []).length;
    expect(parentCount).toBe(1);
    // 4 cream-card-sm children (Outstanding invoices, Recent customers,
    // Upcoming visits, Recent communications)
    const childCount = (src.match(/<div class="cream-card-sm">/g) || []).length;
    expect(childCount).toBe(4);
    // 0 .overview-divider
    const dividerCount = (src.match(/<hr class="overview-divider" \/>/g) || []).length;
    expect(dividerCount).toBe(0);
    // 4 .overview-section containers
    const sectionCount = (src.match(/<section class="overview-section">/g) || []).length;
    expect(sectionCount).toBe(4);
    // The standalone renderFutureWidgets() helper is gone (the
    // placeholders are inlined into the body template).
    expect(src).not.toMatch(/function renderFutureWidgets/);
  });

  it('Team Overview: 1 parent + 4 cream-card-sm children (no dividers) — was 3, +1 in v2 M1 PR1c', () => {
    // v0.7.10 era: Team had 3 cream-card-sm children (Team
    // stats, Recent members, Crew + dispatch placeholder).
    // v2 M1 PR1c (2026-08-14) replaced the "Crew + dispatch"
    // placeholder with 2 new widgets (Clocked in now + This
    // week), bringing the count to 4. The +1 test for the new
    // widgets lives in v2-m1-pr1c-polish.test.ts.
    //
    // The cream-card-sm regex matches BOTH `<div class="cream-card-sm">`
    // AND `<div class="cream-card-sm" data-...>` (the v2 M1 PR1c
    // Clocked in now widget has a data-clock-poll-widget
    // attribute for the 30s JS poll). The `\s[^>]*?` captures
    // any whitespace + extra attributes before the closing `>`.
    const src = readSrc(TEAM_OVERVIEW);
    const parentCount = (src.match(/<div class="cream-card overview-card">/g) || []).length;
    expect(parentCount).toBe(1);
    const childCount = (src.match(/<div class="cream-card-sm[^>]*>/g) || []).length;
    expect(childCount).toBe(4);
    const dividerCount = (src.match(/<hr class="overview-divider" \/>/g) || []).length;
    expect(dividerCount).toBe(0);
    const sectionCount = (src.match(/<section class="overview-section">/g) || []).length;
    expect(sectionCount).toBe(4);
  });

  it('Prospects list page: does NOT have the cream-card overview-card parent (v0.7.12 revert per author direction)', () => {
    const src = readSrc(PROSPECTS_LIST);
    // v0.7.12 (2026-08-14): the user pointed out that the list
    // pages were fine on their own — the v0.7.11 pass added a
    // parent cream-card wrap that they didn't need. The list
    // pages keep the v0.7.3 cream-card-sm structure (the
    // tableBody is its own card) without the parent cream-card.
    // The cream-card overview-card pattern is for the 3
    // Overview pages only.
    const parentCount = (src.match(/<div class="cream-card overview-card">/g) || []).length;
    expect(parentCount).toBe(0);
  });

  it('Customers list page: does NOT have the cream-card overview-card parent (v0.7.12 revert per author direction)', () => {
    const src = readSrc(CUSTOMERS_LIST);
    const parentCount = (src.match(/<div class="cream-card overview-card">/g) || []).length;
    expect(parentCount).toBe(0);
  });
});

// =============================================================================
// .overview-card CSS in page.ts (v0.7.11 recipe)
// =============================================================================

describe('.overview-card CSS in page.ts (v0.7.11 recipe)', () => {
  const src = readSrc(PAGE_TS);

  it('defines the .overview-card + .overview-section + section-title + section-link + section-placeholder styles', () => {
    // The Overview card pattern is shared across all 5 V3 pages
    // (3 Overview + 2 list). The CSS lives in page.ts (the
    // shared stylesheet) so the pages can use it without
    // duplicating rules.
    expect(src).toMatch(/\.overview-card\s*\{/);
    expect(src).toMatch(/\.overview-section\s*\{/);
    expect(src).toMatch(/\.overview-section-title\s*\{/);
    expect(src).toMatch(/\.overview-section-head\s*\{/);
    expect(src).toMatch(/\.overview-section-link\s*\{/);
    expect(src).toMatch(/\.overview-section-placeholder\s*\{/);
  });

  it('.overview-card uses 20px gap (v0.7.11: was 0, then dividers were the separator)', () => {
    // v0.7.11: 0 → 20px. The 20px gap is the spacing between
    // the cream-card-sm children. Cream-card-sm has its own
    // border + shadow, so the gap doesn't need to be larger.
    const cardRule = src.match(/\.overview-card\s*\{[^}]+\}/);
    expect(cardRule, '.overview-card rule not found').toBeTruthy();
    expect(cardRule![0]).toMatch(/gap:\s*20px/);
    expect(cardRule![0]).not.toMatch(/gap:\s*0;/);
  });

  it('.overview-divider is GONE (v0.7.11: cards own the separation now)', () => {
    // v0.7.11 removed .overview-divider entirely. The cream-card-sm
    // children carry the visual separation (each has its own
    // border + shadow). The v0.7.10 v1 used a <hr> divider; the
    // user pointed out that wasn't "individual cards, with a
    // parent card" — the cards should be visually distinct on
    // their own, not separated by a hairline.
    expect(src).not.toMatch(/\.overview-divider\s*\{/);
  });

  it('.overview-section-title is 18px Fraunces (v0.7.11: smaller than the v0.7.10 20px)', () => {
    // v0.7.11: 20px → 18px. The section title is now inside a
    // cream-card-sm (a smaller surface), so a smaller title
    // matches the card scale. 20px was right for the styled
    // divs; 18px is right for the cards.
    const titleRule = src.match(/\.overview-section-title\s*\{[^}]+\}/);
    expect(titleRule, '.overview-section-title rule not found').toBeTruthy();
    expect(titleRule![0]).toMatch(/font-size:\s*18px/);
    expect(titleRule![0]).toMatch(/font-family:\s*'Fraunces',\s*Georgia,\s*serif/);
  });

  it('.overview-section-placeholder uses #4a4458 (solid, AAA on cream) per the v0.7.7 a11y rule', () => {
    // The v0.7.7 a11y pass forbids `color: rgba(0, 0, 0, 0.30-0.65)`
    // on any V3 surface (locked in src/lib/__tests__/page.test.ts).
    // The placeholder color must be the solid #4a4458 (8.13:1
    // contrast on cream paper).
    const placeholderRule = src.match(/\.overview-section-placeholder\s*\{[^}]+\}/);
    expect(placeholderRule, '.overview-section-placeholder rule not found').toBeTruthy();
    expect(placeholderRule![0]).toMatch(/color:\s*#4a4458/);
    expect(placeholderRule![0]).not.toMatch(/color:\s*rgba\(0,\s*0,\s*0,\s*0\.[1-6]\d?\)/);
    expect(placeholderRule![0]).toMatch(/border:\s*1px solid rgba\(0,\s*0,\s*0,\s*0\.\d+\)/);
    expect(placeholderRule![0]).not.toMatch(/border:\s*1px dashed/);
  });

  it('.overview-card + .overview-section styles are inside a /* v0.7.11 */ comment block', () => {
    // The CSS block has a v0.7.11 comment so the next agent
    // can see the pattern provenance.
    const cardIdx = src.indexOf('.overview-card {');
    expect(cardIdx).toBeGreaterThan(-1);
    // The 2000 chars before .overview-card { should contain a
    // v0.7.11 comment marker.
    const before = src.slice(Math.max(0, cardIdx - 2000), cardIdx);
    expect(before).toMatch(/v0\.7\.11/);
  });
});
