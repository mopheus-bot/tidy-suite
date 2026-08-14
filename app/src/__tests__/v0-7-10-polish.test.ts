/**
 * Tests for the v0.7.10 polish pass (2026-08-14).
 *
 * v0.7.10 closes two visual issues that the v0.7.9 ship left
 * visible:
 *   1. The 3 Overview pages (Prospects / Customers / Team) were
 *      missing their parent cream card. The user wanted them
 *      "beefed up" with a single cream-card wrapper around the
 *      page content. The Team page already uses .cream-section
 *      per widget; the new pattern wraps the whole content in
 *      one .cream-card with .overview-section + .overview-divider
 *      children.
 *   2. The parent tab hover color was `var(--ink, var(--paper))`.
 *      The fallback never fired because --ink IS defined
 *      (#241538, the dark purple topbar bg) — so hovering a
 *      parent tab turned the text dark-purple-on-dark-purple:
 *      unreadable. v0.7.10 swaps it to `var(--paper)` (the bright
 *      cream) so the text lifts clearly against the topbar.
 *
 * Why source-read tests: both changes are CSS/HTML contract
 * changes (the rendered output is the source of truth). A
 * refactor that silently drops the cream-card wrapper or
 * reverts the hover color fails fast on these tests.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = join(__dirname, '..', 'lib', 'page.ts');
const PROSPECTS_OVERVIEW = join(__dirname, '..', 'routes', 'app-prospects-overview.ts');
const CUSTOMERS_OVERVIEW = join(__dirname, '..', 'routes', 'app-customers-overview.ts');
const TEAM_OVERVIEW = join(__dirname, '..', 'routes', 'app-team-overview.ts');

function readSrc(p: string): string {
  return readFileSync(p, 'utf8');
}

// =============================================================================
// Parent tab hover color (v0.7.10 bug fix)
// =============================================================================

describe('v0.7.10 parent tab hover color (was dark-on-dark, now cream)', () => {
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
    // The fix is var(--paper) (no ink fallback that would resolve
    // to a dark color).
    expect(hoverRule![0]).toMatch(/color:\s*var\(--paper\)/);
  });
});

// =============================================================================
// Overview page cream-card wrapper
// =============================================================================

describe('v0.7.10 Overview pages wrap their content in a .cream-card', () => {
  it('Prospects Overview has a .cream-card.overview-card wrapping 3 sections + 2 dividers', () => {
    const src = readSrc(PROSPECTS_OVERVIEW);
    // The page-head stays outside the card; the body sections
    // (Pipeline funnel / Active bids / Recent activity) are
    // inside the parent .cream-card.overview-card as 3
    // .overview-section children + 2 .overview-divider rules.
    expect(src).toMatch(/<div class="cream-card overview-card">/);
    const sectionCount = (src.match(/<section class="overview-section">/g) || []).length;
    const dividerCount = (src.match(/<hr class="overview-divider" \/>/g) || []).length;
    expect(sectionCount).toBe(3);
    expect(dividerCount).toBe(2);
  });

  it('Customers Overview has a .cream-card.overview-card wrapping 4 sections + 3 dividers', () => {
    const src = readSrc(CUSTOMERS_OVERVIEW);
    // The Customers Overview has 4 sections (Outstanding invoices /
    // Recent customers / Upcoming visits / Recent communications)
    // + 3 dividers inside the parent cream-card. The previously
    // separate renderFutureWidgets() helper got inlined into
    // the cream-card so the placeholders share the new section
    // style (.overview-section-placeholder).
    expect(src).toMatch(/<div class="cream-card overview-card">/);
    const sectionCount = (src.match(/<section class="overview-section">/g) || []).length;
    const dividerCount = (src.match(/<hr class="overview-divider" \/>/g) || []).length;
    expect(sectionCount).toBe(4);
    expect(dividerCount).toBe(3);
    // The standalone renderFutureWidgets() helper is gone (the
    // placeholders are inlined into the body template).
    expect(src).not.toMatch(/function renderFutureWidgets/);
  });

  it('Team Overview has a .cream-card.overview-card wrapping 3 sections + 2 dividers', () => {
    const src = readSrc(TEAM_OVERVIEW);
    // The Team page has 3 sections (Team stats / Recent members
    // / Crew + dispatch) + 2 dividers inside the parent cream-card.
    // The page-head stays outside the card.
    expect(src).toMatch(/<div class="cream-card overview-card">/);
    // Count the 3 sections + 2 dividers.
    const sectionCount = (src.match(/<section class="overview-section">/g) || []).length;
    const dividerCount = (src.match(/<hr class="overview-divider" \/>/g) || []).length;
    expect(sectionCount).toBe(3);
    expect(dividerCount).toBe(2);
  });

  it('the v0.7.10 wrong files (app-prospects.ts + app-customers.ts) are untouched', () => {
    // Traps like this matter: the v0.7.10 work targeted the V3
    // Overview pages at /app/prospects + /app/customers, which
    // are served by app-prospects-overview.ts + app-customers-
    // overview.ts (NOT app-prospects.ts / app-customers.ts,
    // which serve the /app/prospects/list + /app/customers/list
    // canonical list pages). The v0.7.10 commit must NOT touch
    // the list-page files; this test locks the contract so a
    // future refactor that re-introduces the wrong-file edits
    // fails fast.
    const wrongProspects = readFileSync(join(__dirname, '..', 'routes', 'app-prospects.ts'), 'utf8');
    const wrongCustomers = readFileSync(join(__dirname, '..', 'routes', 'app-customers.ts'), 'utf8');
    expect(wrongProspects).not.toMatch(/<div class="cream-card overview-card">/);
    expect(wrongCustomers).not.toMatch(/<div class="cream-card overview-card">/);
  });
});

// =============================================================================
// .overview-card CSS (v0.7.10 — the new section + divider recipe)
// =============================================================================

describe('v0.7.10 .overview-card CSS in page.ts', () => {
  const src = readSrc(PAGE_TS);

  it('defines the .overview-card + .overview-section + .overview-divider styles', () => {
    // The Overview card pattern is shared across all 3 Overview
    // pages. The CSS lives in page.ts (the shared stylesheet)
    // so the pages can use it without duplicating rules.
    expect(src).toMatch(/\.overview-card\s*\{/);
    expect(src).toMatch(/\.overview-section\s*\{/);
    expect(src).toMatch(/\.overview-section-title\s*\{/);
    expect(src).toMatch(/\.overview-section-head\s*\{/);
    expect(src).toMatch(/\.overview-section-link\s*\{/);
    expect(src).toMatch(/\.overview-section-placeholder\s*\{/);
    expect(src).toMatch(/\.overview-divider\s*\{/);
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
    // v0.7.10 polish: dashed → solid border. The dashed read
    // "wireframe / unfinished"; solid is the deliberate empty
    // state visual.
    expect(placeholderRule![0]).toMatch(/border:\s*1px solid rgba\(0,\s*0,\s*0,\s*0\.\d+\)/);
    expect(placeholderRule![0]).not.toMatch(/border:\s*1px dashed/);
  });

  it('.overview-section-link is 13px / 600 weight (was 12px / 500, v0.7.10 polish)', () => {
    // The "See all →" link was a hair too small + too thin
    // against the 20px Fraunces h2. 13px / 600 matches the h2's
    // visual weight without competing — the monospace font
    // is the disambiguator.
    const linkRule = src.match(/\.overview-section-link\s*\{[^}]+\}/);
    expect(linkRule, '.overview-section-link rule not found').toBeTruthy();
    expect(linkRule![0]).toMatch(/font-size:\s*13px/);
    expect(linkRule![0]).toMatch(/font-weight:\s*600/);
    expect(linkRule![0]).not.toMatch(/font-size:\s*12px/);
  });

  it('.overview-divider uses 0.12 alpha (was 0.08, v0.7.10 polish)', () => {
    // The 0.08 alpha dividers were nearly invisible on the
    // cream card. 0.12 keeps them quiet but visible — the
    // eye can now scan the sections.
    const dividerRule = src.match(/\.overview-divider\s*\{[^}]+\}/);
    expect(dividerRule, '.overview-divider rule not found').toBeTruthy();
    expect(dividerRule![0]).toMatch(/border-top:\s*1px solid rgba\(0,\s*0,\s*0,\s*0\.12\)/);
  });

  it('.overview-card + .overview-section styles are inside a /* v0.7.10 */ comment block', () => {
    // The CSS block has a v0.7.10 comment so the next agent
    // can see the pattern provenance.
    const cardIdx = src.indexOf('.overview-card {');
    expect(cardIdx).toBeGreaterThan(-1);
    // The 2000 chars before .overview-card { should contain a
    // v0.7.10 comment marker.
    const before = src.slice(Math.max(0, cardIdx - 2000), cardIdx);
    expect(before).toMatch(/v0\.7\.10/);
  });
});
