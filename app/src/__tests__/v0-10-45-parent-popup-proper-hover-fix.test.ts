/**
 * v0.10.45 (2026-08-22) — PROPER FIX for the navbar popup
 * flicker. The v0.10.44 band-aid (JS-managed .is-open + 150ms
 * grace period) did not actually fix the bug. The user reported
 * the same flicker 1 day after v0.10.44 shipped: "only shows
 * when cursor is moving up or down, does not stay showing the
 * entire time the cursor is on it."
 *
 * Root cause (v0.10.45 analysis — was wrong in v0.10.44):
 *   1. The in-animation used transform: translateY, which
 *      causes a layout reflow mid-animation. Chrome's :has()
 *      selector loses track of the cursor during the reflow,
 *      so the popup closes mid-show, the user moves slightly,
 *      :has() re-evaluates, popup re-appears — the "flicker
 *      only when cursor is moving" symptom.
 *   2. The v0.10.44 mouseleave-on-popup path closed the popup
 *      after 150ms. mouseleave fires spuriously on layout shifts
 *      (scrollbar appearing, subtab background change, popup
 *      animation finishing) even when the cursor is still on
 *      the popup. The 150ms grace was a band-aid that only
 *      handled the tab→popup transition, not the layout-reflow
 *      class of events.
 *
 * The v0.10.45 proper fix (4 changes, single commit):
 *   1. CSS animation is now opacity-only (no transform, no reflow).
 *      :has() stays stable because nothing causes a layout shift.
 *   2. JS never closes on mouseleave. The only close paths are
 *      explicit intents: Escape, click-outside, focus moving out,
 *      or mouseenter on a DIFFERENT parent tab.
 *   3. A `pointermove` heartbeat on the popup re-adds .is-open
 *      in case a stray reflow ever strips it.
 *   4. Cross-tab close: hover on a sibling tab closes the active
 *      popup (the only "hover elsewhere closes this" intent).
 *
 * This matches the pattern every mature UI library uses (Radix,
 * Headless UI, Reach UI): explicit close intents only, never
 * on mouseleave from the open surface.
 *
 * Lock-in tests below scan page.ts for the specific patterns
 * that would re-introduce the bug. We assert the NEW behavior
 * (opacity-only animation, no mouseleave close, pointermove
 * heartbeat, explicit close intents) AND that the legacy
 * CSS-only triggers are still present (so a future agent can't
 * silently drop the JS-disabled fallback path).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

// =============================================================================
// §1. CSS — animation is opacity-only (NO transform)
// =============================================================================

describe('v0.10.45 §1 — CSS @keyframes parent-popup-in is opacity-only (no transform)', () => {
  it('the @keyframes parent-popup-in block contains opacity transitions', () => {
    // The animation must include `from { opacity: 0; }` and
    // `to { opacity: 1; }`. This is the only way the animation
    // can be paint-only and not cause a layout reflow.
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes, '@keyframes parent-popup-in not found in page.ts').not.toBeNull();
    expect(keyframes![0]).toMatch(/from\s*\{[^}]*opacity:\s*0/);
    expect(keyframes![0]).toMatch(/to\s*\{[^}]*opacity:\s*1/);
  });

  it('the @keyframes parent-popup-in block does NOT use transform (the v0.10.44 bug)', () => {
    // The transform-based animation was the layout-reflow
    // culprit. A future agent who re-adds it would re-introduce
    // the flicker. This test pins the absence.
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes, '@keyframes parent-popup-in not found in page.ts').not.toBeNull();
    expect(keyframes![0]).not.toMatch(/transform/);
  });

  it('the CSS .is-open + :hover + :has() + :focus-within triggers are preserved (the JS-disabled fallback)', () => {
    // The CSS :hover + :has() + :focus-within rules are the
    // fallback for the brief window between SSR and the IIFE
    // running (and for the JS-disabled case). A future agent
    // must not silently drop them.
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap\.is-open[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:hover[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:has\(\.parent-popup:hover\)[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:focus-within[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });
});

// =============================================================================
// §2. JS — the parent-tab IIFE does NOT close on mouseleave
// =============================================================================

describe('v0.10.45 §2 — JS does NOT close the popup on mouseleave (the v0.10.44 bug)', () => {
  // Extract the parent-tab IIFE block from PAGE_TS so the tests
  // below can match specific sub-patterns within it.
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    // Find the matching outer IIFE close: 4-space `})();` at or
    // after start. (Same pattern as the v0.10.44 test file.)
    const end = PAGE_TS.indexOf("    })();", start);
    expect(
      end,
      'outer IIFE close `    })();` not found after parent-tab IIFE'
    ).toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 6);
  }
  const IIFE = extractParentTabIife();

  it('the IIFE does NOT register a mouseleave listener on the wrap', () => {
    // The v0.10.44 IIFE registered `wrap.addEventListener('mouseleave', ...)`
    // which fired `scheduleClose()` after 150ms. The 150ms grace
    // was the wrong fix — the bug is layout-reflow, not motion.
    // The v0.10.45 fix removes the close-on-mouseleave path
    // entirely.
    expect(IIFE).not.toMatch(/wrap\.addEventListener\(\s*['"]mouseleave['"]/);
  });

  it('the IIFE does NOT register a mouseleave listener on the popup', () => {
    // Same reasoning as above. The popup's mouseleave handler
    // was the most direct cause of the flicker (the popup
    // closes even when the cursor is still on it).
    expect(IIFE).not.toMatch(/popup\.addEventListener\(\s*['"]mouseleave['"]/);
  });

  it('the IIFE does NOT use setTimeout / 150ms grace period (the v0.10.44 band-aid)', () => {
    // The 150ms grace was a band-aid for the tab→popup transition.
    // The v0.10.45 fix removes the close-on-mouseleave path
    // entirely, so no grace period is needed.
    expect(IIFE).not.toMatch(/setTimeout\s*\(/);
    expect(IIFE).not.toMatch(/closeTimer/);
  });
});

// =============================================================================
// §3. JS — the parent-tab IIFE adds .is-open on mouseenter of wrap AND popup
// =============================================================================

describe('v0.10.45 §3 — JS adds .is-open on mouseenter of wrap AND popup', () => {
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end).toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 6);
  }
  const IIFE = extractParentTabIife();

  it('JS calls openWrap(wrap) on wrap mouseenter (the new helper-based open path)', () => {
    // The wrap's mouseenter handler must trigger the open
    // path so the popup appears via the new CSS trigger. In
    // v0.10.45, the open path goes through the openWrap()
    // helper (which adds the .is-open class + sets
    // aria-expanded=true). The helper-based approach replaces
    // the v0.10.44 inline `wrap.classList.add('is-open')`
    // pattern — verify the new shape is present.
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
    // Also verify the openWrap helper itself adds the .is-open class.
    expect(IIFE).toMatch(
      /function\s+openWrap[\s\S]*?wrap\.classList\.add\(\s*['"]is-open['"]\s*\)/
    );
  });

  it('JS adds mouseenter listener on the popup (not just the wrap)', () => {
    // The popup is position: absolute, so the wrap's :hover
    // doesn't include it. The JS must add its own mouseenter
    // listener on the popup so the .is-open class stays
    // applied while the cursor is on the popup.
    expect(IIFE).toMatch(/popup\.addEventListener\(\s*['"]mouseenter['"]/);
  });

  it('JS calls openWrap(wrap) inside the popup mouseenter handler', () => {
    // The popup's mouseenter must also open the wrap. This is
    // the key fix — when the cursor moves from the tab onto
    // the popup, the wrap is no longer hovered, the popup is
    // hovered, and the JS must keep the .is-open class on
    // the wrap.
    expect(IIFE).toMatch(
      /popup\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });

  it('JS adds a pointermove heartbeat on the popup that re-opens via openWrap(wrap)', () => {
    // The pointermove heartbeat is the v0.10.45 robustness
    // feature. If a stray layout reflow ever strips .is-open,
    // the next pointermove on the popup re-adds it via the
    // openWrap() helper. This is the "safe by construction"
    // pattern — any cursor motion on the popup re-asserts
    // the open state.
    expect(IIFE).toMatch(
      /popup\.addEventListener\(\s*['"]pointermove['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });

  it('JS adds .is-open on the trigger focus (keyboard navigation)', () => {
    // The trigger's focus handler must also open the wrap so
    // keyboard users (Tab onto the parent tab) get the same
    // visual state as mouse users. The v0.10.45 implementation
    // routes this through openWrap() too.
    expect(IIFE).toMatch(
      /trigger\.addEventListener\(\s*['"]focus['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });
});

// =============================================================================
// §4. JS — the parent-tab IIFE uses ONLY explicit close intents
// =============================================================================

describe('v0.10.45 §4 — JS closes the popup on explicit intents only (Escape, click-outside, focus-out, cross-tab)', () => {
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end).toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 6);
  }
  const IIFE = extractParentTabIife();

  it('the IIFE handles Escape to close every popup', () => {
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]keydown['"][\s\S]*?['"]Escape['"][\s\S]*?wraps\.forEach/
    );
  });

  it('the IIFE handles pointerdown outside the topbar to close every popup (click-outside)', () => {
    // pointerdown (not click) so the close fires before the
    // click handler on the new target runs.
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]pointerdown['"][\s\S]*?wraps\.forEach[\s\S]*?!w\.contains\(target\)/
    );
  });

  it('the IIFE handles focusout to close the popup when focus leaves the wrap+popup region', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]focusout['"][\s\S]*?!wrap\.contains\(ev\.relatedTarget\)[\s\S]*?!popup\.contains\(ev\.relatedTarget\)/
    );
  });

  it('the IIFE implements cross-tab close: hover on a sibling tab closes the active popup', () => {
    // The only "hover elsewhere closes this" intent. When the
    // user moves the cursor onto a DIFFERENT parent tab, every
    // other tab's popup closes.
    expect(IIFE).toMatch(
      /triggers\.forEach[\s\S]*?trigger\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?wraps\.forEach\(\s*function\s*\(\s*w\s*\)\s*\{[\s\S]*?if\s*\(\s*w\s*!==\s*myWrap\s*\)\s*closeWrap\(\s*w\s*\)/
    );
  });
});

// =============================================================================
// §5. JS — the IIFE preserves aria-expanded + Esc-to-close (a11y)
// =============================================================================

describe('v0.10.45 §5 — JS preserves the existing aria-expanded + Esc-to-close behavior', () => {
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end).toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 6);
  }
  const IIFE = extractParentTabIife();

  it('openWrap sets aria-expanded="true" on the trigger (a11y)', () => {
    // The pre-v0.10.44 code maintained aria-expanded via
    // mouseenter and focus listeners. The v0.10.45 fix
    // consolidates that into a single openWrap() helper —
    // verify the helper still sets aria-expanded=true.
    expect(IIFE).toMatch(
      /function\s+openWrap[\s\S]*?trigger\.setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]true['"]/
    );
  });

  it('closeWrap sets aria-expanded="false" on the trigger (a11y)', () => {
    // Same: closeWrap must reset aria-expanded.
    expect(IIFE).toMatch(
      /function\s+closeWrap[\s\S]*?trigger\.setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]false['"]/
    );
  });

  it('the closeWrap helper skips closing if focus is still inside the wrap or popup (keyboard users)', () => {
    // Keyboard users keep the popup open after mouse leave.
    // The closeWrap helper must check that focus is NOT still
    // inside the wrap or popup before removing .is-open.
    expect(IIFE).toMatch(
      /function\s+closeWrap[\s\S]*?if\s*\(\s*document\.activeElement\s*&&\s*wrap\.contains\(\s*document\.activeElement\s*\)\s*\)\s*return/
    );
  });
});
