/**
 * Desktop-refinement, (2026-08-21) — UX/desktop/mobile
 * split SPEC doc lock-in tests.
 *
 * Is a docs-only PR that creates `docs/UX-DESKTOP-MOBILE-SPLIT.md`
 * to lock the 4-breakpoint policy + the popup-overflow guard policy +
 * the horizontal-fit guard policy for future agents. No code changes,
 * no version bump (per the hygiene-collapse precedent set 2026-08-21:
 * docs-only PRs ship without a version bump), no deploy.
 *
 * The 3 desktop-refinement passes (+ +
 * ) shipped the CSS rules + the mobile menu. The
 * spec doc captures the WHY behind those rules + the breakpoint
 * boundaries so future agents have a single canonical reference
 * (no more scattered decisions across PRs).
 *
 * Each lock-in test reads the spec doc and asserts that the
 * canonical content is present. Behavior is locked by the spec doc
 * existing + having the right shape — the actual CSS rules are
 * locked by the v2-m3-5-desktop-refinement-pr-{1,2,3}.test.ts files
 * in src/__tests__/ (the source-read tests for the implementation).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SPEC_PATH = join(import.meta.dirname, '..', '..', '..', 'docs', 'UX-DESKTOP-MOBILE-SPLIT.md');
const SPEC_EXISTS = existsSync(SPEC_PATH);
const SPEC = SPEC_EXISTS ? readFileSync(SPEC_PATH, 'utf8') : '';

// =============================================================================
// Spec doc exists + has the canonical header
// =============================================================================

describe('Find #1 — docs/UX-DESKTOP-MOBILE-SPLIT.md exists + has the canonical header', () => {
  it('the spec doc exists', () => {
    expect(SPEC_EXISTS).toBe(true);
  });

  it('the spec doc starts with the canonical "# <NAME> — <description>" header', () => {
    expect(SPEC).toMatch(/^# UX-DESKTOP-MOBILE-SPLIT\.md — .+/);
  });

  it('the spec doc has a Status block (matching the doc-hygiene-collapse convention)', () => {
    // Every spec doc in this repo opens with a Status block per the
    // DOCUSEAL.md UI-UX-ROADMAP.md BETA.md convention.
    // Establishes the spec as .30-era canonical reference.
    expect(SPEC).toMatch(/^> \*\*Status \(\d{4}-\d{2}-\d{2}\):\*\* /m);
  });

  it('The spec doc has a Supersedes block (referencing the design notes mobile drawer doc)', () => {
    // The mobile drawer was the previous attempt at the mobile
    // Nav surface (per the design notes in the closed-session
    // archive). The new spec SUPERSEDES that — explicit pointer
    // makes the relationship clear.
    expect(SPEC).toMatch(/Supersedes:/);
    expect(SPEC).toMatch(/v0\.7\.8|IA-V3|§3\.4|mobile drawer/i);
  });

  it('the spec doc has a Pairs-with block (referencing the 3 desktop-refinement PRs + the closed-session archive)', () => {
    // The spec pairs with the 3 PRs that implemented the rules
    // (Safari overflow, per-page grid, mobile menu).
    expect(SPEC).toMatch(/Pairs with:/);
    expect(SPEC).toMatch(/PR-1/);
    expect(SPEC).toMatch(/PR-2/);
    expect(SPEC).toMatch(/PR-3a?/);
  });

  it('the spec doc has the Author + Distribution footer', () => {
    expect(SPEC).toMatch(/\*\*Author:\*\*/);
    expect(SPEC).toMatch(/\*\*Distribution:\*\*\s+public/);
  });
});

// =============================================================================
// Breakpoint policy section (the 4 ranges)
// =============================================================================

describe('Find #2 — spec doc has the canonical breakpoint policy', () => {
  it('the breakpoint policy section has a 4-range table', () => {
    expect(SPEC).toMatch(/## \d\. Breakpoint policy/);
  });

  it('the breakpoint table has the wide-desktop row (≥1280px)', () => {
    expect(SPEC).toMatch(/≥1280px.*wide desktop/s);
  });

  it('the breakpoint table has the narrow-desktop row (769-1279px)', () => {
    expect(SPEC).toMatch(/769.*1279px.*narrow/s);
  });

  it('the breakpoint table has the mobile row (481-768px)', () => {
    expect(SPEC).toMatch(/481.*768px.*mobile/s);
  });

  it('the breakpoint table has the small-mobile row (≤480px)', () => {
    expect(SPEC).toMatch(/≤480px.*small mobile/s);
  });

  it('the spec says hover-popup is desktop-only + the mobile menu is mobile-only (independent DOM trees)', () => {
    // The two surfaces are NOT CSS-repositioned versions of each
    // other — they're independent DOM trees. This is the rule
    // that prevents future agents from trying to "fix" the mobile
    // menu by tweaking the desktop popup CSS.
    expect(SPEC).toMatch(/desktop-only/);
    expect(SPEC).toMatch(/mobile-only/);
    expect(SPEC).toMatch(/independent DOM tree/i);
  });

  it('the spec calls out the 880px seam (the narrowest narrow-desktop breakpoint where the topbar condenses)', () => {
    // The 880px seam is the established breakpoint for the condensed
    // Topbar + the per-page grid fallbacks.
    expect(SPEC).toMatch(/880px/i);
  });
});

// =============================================================================
// Popup-overflow guard policy
// =============================================================================

describe('Find #3 — spec doc has the popup-overflow guard policy', () => {
  it('the popup-overflow section exists', () => {
    expect(SPEC).toMatch(/## \d\.\d* Popup overflow|## \d\.\d* Popup/);
  });

  it('the spec mandates max-height: calc(100vh - ...) + overflow-y: auto + overscroll-behavior: contain', () => {
    expect(SPEC).toMatch(/max-height:\s*calc\(100vh/);
    expect(SPEC).toMatch(/overflow-y:\s*auto/);
    expect(SPEC).toMatch(/overscroll-behavior:\s*contain/);
  });

  it('the spec mandates line-clamp: 2 on subtab descriptions', () => {
    // The Safari fix from — without line-clamp, Safari's larger
    // font pushes each row to 60-72px (3 lines) instead of 50px (2 lines).
    expect(SPEC).toMatch(/line-clamp:\s*2/);
    expect(SPEC).toMatch(/subtab.{0,30}desc|description/i);
  });
});

// =============================================================================
// Horizontal-fit guard policy
// =============================================================================

describe('Find #4 — spec doc has the horizontal-fit guard policy', () => {
  it('the horizontal-fit section exists', () => {
    expect(SPEC).toMatch(/## \d\.\d* Horizontal[- ]?fit/);
  });

  it('the spec mandates body { overflow-x: hidden } as the last-resort guard', () => {
    expect(SPEC).toMatch(/body\s*\{\s*overflow-x:\s*hidden/);
  });

  it('the spec mandates the @media (max-width: 880px) per-page grid fallback pattern', () => {
    // The canonical pattern — every page grid that uses
    // minmax(120px, 1fr) needs a 880px fallback to 1fr.
    expect(SPEC).toMatch(/@media\s*\(max-width:\s*880px\)/);
  });
});

// =============================================================================
// Future-work section
// =============================================================================

describe('Find #5 — spec doc has a Future work section', () => {
  it('the spec has a Future work section', () => {
    // Every spec doc in this repo has a Future work section that
    // names the deferred items — establishes the contract that
    // future agents know what's NOT in this spec.
    expect(SPEC).toMatch(/## \d\.\d* Future work|## \d\.\d* Deferred/);
  });

  it('the Future work section calls out the bid popup mobile variant as deferred', () => {
    // The canonical deferred item — the bid popup has its own
    // mobile design that's deferred to a separate PR.
    expect(SPEC).toMatch(/bid popup/i);
    expect(SPEC).toMatch(/deferred/i);
  });
});

// =============================================================================
// INDEX.md link to the new spec
// =============================================================================

describe('Find #6 — docs/INDEX.md links to the new spec', () => {
  it('INDEX.md has a row for UX-DESKTOP-MOBILE-SPLIT.md in the Canonical table', () => {
    const INDEX = readFileSync(
      join(import.meta.dirname, '..', '..', '..', 'docs', 'INDEX.md'),
      'utf8'
    );
    expect(INDEX).toMatch(/UX-DESKTOP-MOBILE-SPLIT\.md/);
  });

  it('INDEX.md links to the spec doc as a resolvable markdown link', () => {
    // The index is a navigation document, not a changelog: the invariant
    // is that the spec doc is reachable from it, not that a particular
    // release row mentions it.
    const INDEX = readFileSync(
      join(import.meta.dirname, '..', '..', '..', 'docs', 'INDEX.md'),
      'utf8'
    );
    expect(INDEX).toMatch(/\]\(\.\/UX-DESKTOP-MOBILE-SPLIT\.md\)/);
  });
});
