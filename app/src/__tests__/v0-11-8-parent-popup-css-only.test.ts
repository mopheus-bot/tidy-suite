/**
 * v0.11.8 (2026-08-24) — DELETE the entire parent-tab popup JS IIFE.
 * BACK TO PURE CSS.
 *
 * History of the mess (so we don't repeat it):
 *   v0.7–v0.10.43: CSS-only (`:hover` + `:focus-within`). Worked.
 *   v0.10.44: Added JS because of a reported "Chrome :has() re-eval
 *             bug." The fix was per-wrap mouseenter/mouseleave with
 *             a 150ms grace timer. Worked on Chrome.
 *   v0.11.5: Tried to fix Safari with longer grace. Didn't fully work.
 *   v0.11.6: Replaced per-element with document-level pointerover.
 *             pointerover only fires on cursor MOVEMENT, not on
 *             stationary hover. This was the actual Safari bug:
 *             "popup only shows on move, not on hover."
 *   v0.11.7: Added `:hover` check inside the close timer + pointermove
 *             heartbeat. Still didn't work on Safari because the
 *             pointerover handler was the open path and it never
 *             fired when the cursor was stationary.
 *   v0.11.8: DELETE the entire JS IIFE. Trust the CSS.
 *
 * The root cause of v0.11.6/v0.11.7 failures: `pointerover` is a
 * MOVEMENT event. It does not fire when the cursor stops. The popup
 * was only opening because the cursor happened to be moving when it
 * crossed the tab. The moment the cursor stopped, the close timer
 * fired (250ms later) and the popup vanished — even though the cursor
 * was still on it. The user saw: "popup only shows on move, not on
 * hover." The user's words: "it just needs to be showing all of the
 * time. like it doesn't go away UNTIL THE CURSOR MOVES OFF OF THE
 * POPUP!"
 *
 * The CSS-only path (the v0.7–v0.10.43 original) does NOT have this
 * bug. `:hover` is a pseudo-class that tracks the cursor's CURRENT
 * position, not its movement. When the cursor is on the tab OR on
 * any descendant of the wrap (including the popup), the wrap is
 * `:hover` and the popup stays visible. This works identically on
 * Chrome, Safari, Firefox, and mobile.
 *
 * Lock-in tests below scan page.ts for the specific patterns that
 * would re-introduce the bug:
 *   - MUST have: CSS triggers (:hover, :has(.parent-popup:hover),
 *     :focus-within) — the actual open/close mechanism
 *   - MUST have: CSS animation is opacity-only (no transform — the
 *     v0.10.44 reflow bug)
 *   - MUST NOT have: document-level pointerover listener (the v0.11.6
 *     movement-only bug)
 *   - MUST NOT have: per-wrap mouseenter/mouseleave (the v0.11.5 race)
 *   - MUST NOT have: GRACE_MS / setTimeout / scheduleClose (the v0.11.5
 *     timer-based bug)
 *   - MUST NOT have: activeWrap / openWrap / closeAll (the v0.11.6
 *     JS state management — CSS doesn't need it)
 *   - MUST have: minimal JS for aria-expanded init + Esc-to-blur
 *     (the only JS the CSS-only path needs)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

// =============================================================================
// §1. CSS — the actual open/close mechanism. CSS-only. No JS needed.
// =============================================================================

describe('v0.11.8 §1 — CSS is the open/close mechanism (no JS movement events)', () => {
  it('the CSS has .parent-tab-wrap:hover .parent-popup (cursor on tab → popup shows)', () => {
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:hover[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });

  it('the CSS has .parent-tab-wrap:has(.parent-popup:hover) .parent-popup (cursor on popup → popup stays)', () => {
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:has\(\.parent-popup:hover\)[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });

  it('the CSS has .parent-tab-wrap:focus-within .parent-popup (keyboard focus → popup shows)', () => {
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:focus-within[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });

  it('the popup has max-height + overflow-y:auto (the v0.10.28 "make it scrollable" fix is still in place)', () => {
    // The user's "make it scrollable" requirement is satisfied by the
    // CSS, NOT by JS. The popup is scrollable when content exceeds
    // max-height. This must stay in the CSS or the popup overflows
    // off the bottom of the viewport.
    expect(PAGE_TS).toMatch(/\.parent-popup\s*\{[\s\S]*?max-height:\s*calc\(100vh\s*-\s*64px\)/);
    expect(PAGE_TS).toMatch(/\.parent-popup\s*\{[\s\S]*?overflow-y:\s*auto/);
  });
});

// =============================================================================
// §2. CSS — animation is opacity-only (no transform — the v0.10.44 reflow bug)
// =============================================================================

describe('v0.11.8 §2 — CSS @keyframes parent-popup-in is opacity-only (no transform)', () => {
  it('the @keyframes parent-popup-in block contains opacity transitions', () => {
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes, '@keyframes parent-popup-in not found in page.ts').not.toBeNull();
    expect(keyframes![0]).toMatch(/from\s*\{[^}]*opacity:\s*0/);
    expect(keyframes![0]).toMatch(/to\s*\{[^}]*opacity:\s*1/);
  });

  it('the @keyframes parent-popup-in block does NOT use transform (the v0.10.44 reflow bug)', () => {
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes).not.toBeNull();
    expect(keyframes![0]).not.toMatch(/transform/);
  });
});

// =============================================================================
// §3. JS — the BUG patterns are GONE (the v0.11.5/v0.11.6/v0.11.7 mess)
// =============================================================================

describe('v0.11.8 §3 — JS does NOT use movement events or timers (the v0.11.5/v0.11.6/v0.11.7 bug patterns are gone)', () => {
  // The parent-tab IIFE lives in page.ts. Extract it by anchoring on
  // the unique `var tabsRoot` declaration and the outer IIFE close.
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end, 'outer IIFE close `    })();` not found after parent-tab IIFE').toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 9);
  }
  const IIFE = extractParentTabIife();

  it('JS does NOT have a document-level pointerover listener (the v0.11.6 movement-only bug)', () => {
    // pointerover only fires on cursor MOVEMENT. This is the exact
    // bug the user is reporting: "popup only shows on move, not on
    // hover." If this test fails, someone re-introduced the JS
    // override and the popup will be broken on Safari again.
    expect(IIFE).not.toMatch(/document\.addEventListener\(\s*['"]pointerover['"]/);
  });

  it('JS does NOT have a document-level pointermove heartbeat (the v0.11.7 workaround)', () => {
    expect(IIFE).not.toMatch(/document\.addEventListener\(\s*['"]pointermove['"]/);
  });

  it('JS does NOT have GRACE_MS / setTimeout / scheduleClose (the v0.11.5 timer-based bug)', () => {
    expect(IIFE).not.toMatch(/GRACE_MS/);
    expect(IIFE).not.toMatch(/setTimeout/);
    expect(IIFE).not.toMatch(/scheduleClose/);
  });

  it('JS does NOT have activeWrap / openWrap / closeAll (the v0.11.6 JS state — CSS doesn\'t need it)', () => {
    expect(IIFE).not.toMatch(/activeWrap/);
    expect(IIFE).not.toMatch(/openWrap/);
    expect(IIFE).not.toMatch(/closeAll/);
  });

  it('JS does NOT have per-wrap mouseenter / mouseleave (the v0.11.5 race that broke Safari)', () => {
    expect(IIFE).not.toMatch(/wrap\.addEventListener\(\s*['"]mouseenter['"]/);
    expect(IIFE).not.toMatch(/wrap\.addEventListener\(\s*['"]mouseleave['"]/);
  });

  it('JS does NOT have per-popup mouseenter / mouseleave (also dropped — same reason)', () => {
    expect(IIFE).not.toMatch(/popup\.addEventListener\(\s*['"]mouseenter['"]/);
    expect(IIFE).not.toMatch(/popup\.addEventListener\(\s*['"]mouseleave['"]/);
  });
});

// =============================================================================
// §4. JS — the MINIMAL JS that the CSS-only path needs
// =============================================================================

describe('v0.11.8 §4 — JS is minimal: aria-expanded init + Esc-to-blur (the only JS the CSS-only path needs)', () => {
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start).toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end).toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 9);
  }
  const IIFE = extractParentTabIife();

  it('JS queries [data-parent-tabs] (the topbar tabs root)', () => {
    expect(IIFE).toMatch(/document\.querySelector\(\s*['"]\[data-parent-tabs\]['"]\s*\)/);
  });

  it('JS sets initial aria-expanded="false" on all triggers (a11y)', () => {
    expect(IIFE).toMatch(/setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]false['"]/);
  });

  it('JS handles Escape by blurring the active parent-tab trigger (keyboard close)', () => {
    // When the trigger is blurred, :focus-within no longer matches
    // the wrap, so the popup closes via CSS. No timer needed.
    expect(IIFE).toMatch(
      /addEventListener\(\s*['"]keydown['"][\s\S]*?['"]Escape['"][\s\S]*?\.blur\(\s*\)/
    );
  });
});
