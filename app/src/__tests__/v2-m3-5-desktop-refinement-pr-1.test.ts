/**
 * v2 M3.5 desktop-refinement, PR-1 (2026-08-21) — Safari popup
 * overflow + topbar horizontal-fit guards.
 *
 * Three findings, all fixed in this commit (the "into-main" PR of
 * the 3-pass desktop-refinement plan):
 *
 *   1. Safari popup overflow — The .parent-popup has no max-height
 *      and no overflow-y, so in Safari (where the system font is
 *      larger and the subtab descriptions wrap to 2-3 lines), the
 *      popup grows to 450-700px with no scrollbar. The bottom
 *      2-3 subtabs are unreachable. Fix: max-height: calc(100vh - 64px)
 *      + overflow-y: auto + overscroll-behavior: contain on
 *      .parent-popup, plus line-clamp: 2 on .subtab-desc so Safari
 *      doesn't push rows to 3 lines.
 *
 *   2. Topbar horizontal-fit — At 769-960px, the right-side cluster
 *      (bell + search + pill + role chip + avatar ≈ 280px) clips
 *      the "Communications" parent tab label. Fix: flex: 1 1 auto
 *      on .topbar-left + a @media (max-width: 880px) condensed
 *      breakpoint (smaller font + tighter padding on .parent-tab).
 *
 *   3. Page body overflow-x — As a last-resort guard, body
 *      overflow-x: hidden prevents horizontal scroll on any
 *      viewport. The .shell max-widths are preserved.
 *
 * Each fix is locked in by source-read tests below. Behavior is
 * also worth exercising in vitest with a fake DB, but the canonical
 * mechanism on this repo is source-read tests (per the v2-m3-5
 * suite convention).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf8'
);

// =============================================================================
// §1. Safari popup overflow — .parent-popup has max-height + scroll + clamp
// =============================================================================

describe('PR-1 find #1 — .parent-popup has overflow guards (Safari fix)', () => {
  it('desktop .parent-popup CSS has max-height: calc(100vh - 64px)', () => {
    // The popup is positioned at top: 100% of the parent tab
    // (which sits inside the 64px-tall .topbar-v3). To make the
    // popup scroll inside the viewport, give it max-height equal
    // to viewport-minus-topbar.
    expect(PAGE_TS).toMatch(
      /\.parent-popup\s*\{[\s\S]*?max-height:\s*calc\(100vh\s*-\s*64px\)/
    );
  });

  it('desktop .parent-popup CSS has overflow-y: auto', () => {
    // When the inner content (7-9 subtabs × ~60px Safari row + section
    // header) exceeds max-height, the popup scrolls instead of
    // overflowing off the bottom of the viewport.
    expect(PAGE_TS).toMatch(
      /\.parent-popup\s*\{[\s\S]*?overflow-y:\s*auto/
    );
  });

  it('desktop .parent-popup CSS has overscroll-behavior: contain', () => {
    // Without this, scrolling the popup chains scroll up to the
    // page (the bouncy iOS/Safari behavior). Contain keeps the
    // scroll inside the popup.
    expect(PAGE_TS).toMatch(
      /\.parent-popup\s*\{[\s\S]*?overscroll-behavior:\s*contain/
    );
  });

  it('.subtab-desc CSS has line-clamp: 2', () => {
    // Safari renders the subtab description (Inter 13px) at a
    // wider width than Chrome. Without line-clamp, each row grows
    // from 44px min-height to 60-72px (2-3 lines). With line-clamp: 2,
    // every row stays at max 50px, so the 7-item Customers popup
    // caps at ~360px (well within the max-height).
    expect(PAGE_TS).toMatch(
      /\.subtab-desc\s*\{[\s\S]*?line-clamp:\s*2/
    );
  });

  it('.subtab-desc CSS has -webkit-line-clamp: 2', () => {
    // Safari honors -webkit-line-clamp but not the unprefixed
    // property (as of Safari 16). The unprefixed property is the
    // modern standard for other browsers (Chrome, Firefox 68+).
    expect(PAGE_TS).toMatch(
      /\.subtab-desc\s*\{[\s\S]*?-webkit-line-clamp:\s*2/
    );
  });

  it('the mobile drawer (inside @media max-width: 768px) still has overflow-y: auto (regression guard)', () => {
    // The mobile drawer's overflow-y: auto was added in 2026-08-14
    // IA-V3 PR-A. PR-1 must NOT remove it — the desktop CSS we
    // add must coexist with the existing mobile CSS.
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.parent-popup\s*\{[\s\S]*?overflow-y:\s*auto/
    );
  });

  it('.parent-popup max-width: 320px is preserved (no horizontal overflow)', () => {
    // PR-1 adds vertical scroll but does NOT change the popup's
    // width. The max-width: 320px rule stays.
    expect(PAGE_TS).toMatch(/\.parent-popup\s*\{[\s\S]*?max-width:\s*320px/);
  });

  it('.parent-popup hover-trigger is preserved (display: block on :hover)', () => {
    // The desktop hover-popup's :hover rule (line 8030) must still
    // work. The new max-height / overflow-y / overscroll-behavior
    // are additions, not replacements.
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:hover\s+\.parent-popup[\s\S]*?display:\s*block/
    );
  });
});

// =============================================================================
// §2. Topbar horizontal-fit — flex layout + 880px condensed breakpoint
// =============================================================================

describe('PR-1 find #2 — topbar horizontal-fit guards', () => {
  it('.topbar-v3 has overflow-x: hidden (last-resort horizontal guard)', () => {
    // Prevents horizontal scroll on any viewport if a child
    // unexpectedly exceeds the viewport width. Vertical overflow
    // (page-level) is unaffected.
    expect(PAGE_TS).toMatch(/\.topbar-v3\s*\{[\s\S]*?overflow-x:\s*hidden/);
  });

  it('.topbar-v3 has a @media (max-width: 880px) condensed breakpoint', () => {
    // The condensed variant triggers at 880px (above the 768px
    // mobile drawer boundary, below the wide-desktop 1280px). At
    // 769-880px, the parent-tab font shrinks + padding tightens so
    // the 4 tabs fit in the available space without clipping.
    expect(PAGE_TS).toMatch(/@media\s*\(max-width:\s*880px\)/);
  });

  it('.topbar-v3 .parent-tab at max-width: 880px has font-size: 13px', () => {
    // 13px monospace reads cleanly on narrow desktop. The original
    // 14px is too wide for "Communications" at 880px.
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*880px\)\s*\{[\s\S]*?\.parent-tab\b[\s\S]*?font-size:\s*13px/
    );
  });

  it('.topbar-v3 .parent-tab at max-width: 880px has padding: 0 12px (was 0 16px)', () => {
    // Tighter padding at 880px saves ~8px per tab × 4 tabs = 32px,
    // which is the difference between "Communications" clipping and
    // fitting.
    expect(PAGE_TS).toMatch(
      /@media\s*\(max-width:\s*880px\)\s*\{[\s\S]*?\.parent-tab\b[\s\S]*?padding:\s*0\s+12px/
    );
  });

  it('.topbar-v3 .topbar-right has flex-shrink: 0 (regression — already present pre-PR-1)', () => {
    // The right-side cluster must NOT shrink — its items are
    // fixed-width (bell + search + pill + role chip + avatar).
    // Without flex-shrink: 0, the cluster would compress first.
    expect(PAGE_TS).toMatch(/\.topbar-v3\s+\.topbar-right\s*\{[\s\S]*?flex-shrink:\s*0/);
  });

  it('.topbar-v3 .topbar-left has flex: 1 1 auto (NEW — lets parent tabs shrink)', () => {
    // Without flex: 1 1 auto, the .topbar-left only takes its
    // content's natural width, which means the right-side cluster's
    // 280px width can clip into the parent tabs. With flex: 1 1
    // auto, the .topbar-left takes the remaining space and the
    // parent tabs shrink via min-width: 0 + white-space: nowrap.
    expect(PAGE_TS).toMatch(/\.topbar-v3\s+\.topbar-left\s*\{[\s\S]*?flex:\s*1\s+1\s+auto/);
  });

  it('the mobile drawer override (≤768px) is preserved (regression guard)', () => {
    // The mobile drawer at @media (max-width: 768px) must stay
    // untouched — PR-1 only adds rules, doesn't remove any.
    expect(PAGE_TS).toMatch(/@media\s*\(max-width:\s*768px\)/);
  });

  it('.topbar-v3 min-height: 64px is preserved (no visual change)', () => {
    // The 64px topbar height is referenced in the new max-height:
    // calc(100vh - 64px) rule. If the topbar height changes, the
    // max-height rule must change too. Locking 64px here so the
    // relationship is explicit.
    expect(PAGE_TS).toMatch(/\.topbar-v3\s*\{[\s\S]*?min-height:\s*64px/);
  });

  it('.topbar-v3 .topbar-right has gap: 8px between icons (regression)', () => {
    // The 8px gap between the 5 right-side items must stay —
    // tighter icons cluster.
    expect(PAGE_TS).toMatch(/\.topbar-v3\s+\.topbar-right\s*\{[\s\S]*?gap:\s*8px/);
  });

  it('.parent-tabs (the strip of 4 parent tabs) is preserved structurally', () => {
    // PR-1 only changes CSS, not HTML. The 4 parent tabs (Dashboard,
    // Prospects, Customers, Team) still live in .parent-tabs inside
    // .topbar-left.
    expect(PAGE_TS).toMatch(/\.parent-tabs\s*\{[\s\S]*?display:\s*inline-flex/);
  });
});

// =============================================================================
// §3. Page body overflow-x — last-resort guard against horizontal scroll
// =============================================================================

describe('PR-1 find #3 — body overflow-x: hidden', () => {
  it('body has overflow-x: hidden', () => {
    // Last-resort guard. Some pages (bid builder with 2-col grid,
    // schedule with day columns) can produce horizontal overflow
    // during animations. body overflow-x: hidden prevents the
    // scrollbar from appearing.
    expect(PAGE_TS).toMatch(/^\s*body\s*\{[\s\S]*?overflow-x:\s*hidden/m);
  });

  it('.shell max-width: 1080px is preserved (content layout)', () => {
    // The .shell rule defines the page content width. body
    // overflow-x: hidden must NOT change this.
    expect(PAGE_TS).toMatch(/\.shell\s*\{[\s\S]*?max-width:\s*1080px/);
  });

  it('.shell-narrow max-width: 720px is preserved (narrow pages)', () => {
    // The .shell-narrow rule defines narrow page widths
    // (sign-in, profile, etc.). Same — preserved.
    expect(PAGE_TS).toMatch(/\.shell-narrow\s*\{[\s\S]*?max-width:\s*720px/);
  });
});
