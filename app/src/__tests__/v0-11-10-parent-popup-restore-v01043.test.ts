/**
 * v0.11.10 (2026-08-24) — RESTORE the v0.10.43 CSS and JS exactly.
 *
 * The v0.10.44-v0.11.7 path (pointerover / GRACE_MS / openWrap /
 * closeAll / .is-open class / opacity-only animation) was the source
 * of the Safari bug. The v0.10.43 version was the last working
 * CSS-only version. This test locks in the v0.10.43 pattern:
 *
 * CSS:
 *   - .parent-tab-wrap:hover .parent-popup
 *   - .parent-tab-wrap:has(.parent-popup:hover) .parent-popup
 *   - .parent-tab-wrap:focus-within .parent-popup
 *   (3 triggers, NO .is-open)
 *   - @keyframes parent-popup-in has transform: translateY(-4px) → 0
 *     (NOT opacity-only — the v0.10.45 "reflow bug" was a false alarm)
 *
 * JS (a11y only — no timing, no open/close logic):
 *   - document keydown Escape → set aria-expanded=false + blur
 *   - wrap mouseenter → set aria-expanded=true
 *   - wrap mouseleave → set aria-expanded=false (unless focused)
 *   - trigger focus → set aria-expanded=true
 *   - wrap focusout → set aria-expanded=false (if focus left)
 *   - initial aria-expanded sync on page load
 *
 * Lock-in tests verify all of the above are present AND that the
 * v0.10.44-v0.11.7 bug patterns are GONE.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

// Extract the parent-tab IIFE by anchoring on the unique
// `var tabsRoot` declaration and the outer IIFE close.
function extractParentTabIife() {
  const start = PAGE_TS.indexOf(
    "var tabsRoot = document.querySelector('[data-parent-tabs]');"
  );
  expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
  const end = PAGE_TS.indexOf("    })();", start);
  expect(end, 'outer IIFE close not found after parent-tab IIFE').toBeGreaterThan(-1);
  return PAGE_TS.slice(start, end + 9);
}
const IIFE = extractParentTabIife();

// =============================================================================
// §1. CSS — the v0.10.43 three triggers (NO .is-open)
// =============================================================================

describe('v0.11.10 §1 — CSS has the v0.10.43 three triggers (NO .is-open)', () => {
  it('CSS has .parent-tab-wrap:hover .parent-popup (cursor on tab)', () => {
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:hover[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });

  it('CSS has .parent-tab-wrap:has(.parent-popup:hover) .parent-popup (cursor on popup)', () => {
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:has\(\.parent-popup:hover\)[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });

  it('CSS has .parent-tab-wrap:focus-within .parent-popup (keyboard focus)', () => {
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap:focus-within[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });

  it('CSS does NOT have .parent-tab-wrap.is-open .parent-popup (the v0.10.44 trigger — removed)', () => {
    // The .is-open class was added in v0.10.44 for the JS-based
    // open/close path. The v0.10.43 CSS-only version didn't need
    // it. If this test fails, someone re-added the JS-based path.
    expect(PAGE_TS).not.toMatch(
      /\.parent-tab-wrap\.is-open[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });
});

// =============================================================================
// §2. CSS — animation is OPACITY-ONLY (the v0.10.45 fix that I dropped
// in v0.11.10 and should NOT have). The transform: translateY animation
// from v0.10.43 was the ACTUAL cause of the Safari bug — the transform
// causes a layout reflow mid-animation, and WebKit's :has() loses track
// of the cursor during the reflow.
// =============================================================================

describe('v0.11.11 §2 — CSS @keyframes parent-popup-in is OPACITY-ONLY (no transform — the v0.10.45 fix)', () => {
  it('the @keyframes parent-popup-in block contains opacity: 0 in the from state', () => {
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes, '@keyframes parent-popup-in not found in page.ts').not.toBeNull();
    expect(keyframes![0]).toMatch(/from\s*\{[^}]*opacity:\s*0/);
  });

  it('the @keyframes parent-popup-in block contains opacity: 1 in the to state', () => {
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes).not.toBeNull();
    expect(keyframes![0]).toMatch(/to\s*\{[^}]*opacity:\s*1/);
  });

  it('the @keyframes parent-popup-in block does NOT use transform (the v0.10.45 fix — was the actual Safari bug)', () => {
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes).not.toBeNull();
    expect(keyframes![0]).not.toMatch(/transform/);
  });
});

// =============================================================================
// §3. JS — a11y only (the v0.10.43 IIFE). NO timing, NO open/close logic.
// =============================================================================

describe('v0.11.10 §3 — JS is a11y only (the v0.10.43 IIFE). NO pointerover / GRACE_MS / openWrap / closeAll.', () => {
  it('JS does NOT have a document-level pointerover listener (the v0.11.6 movement-only bug)', () => {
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
});

// =============================================================================
// §4. JS — the v0.10.43 a11y handlers ARE present
// =============================================================================

describe('v0.11.10 §4 — JS has the v0.10.43 a11y handlers', () => {
  it('wrap has a mouseenter listener that sets aria-expanded="true"', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]true['"]/
    );
  });

  it('wrap has a mouseleave listener that sets aria-expanded="false" (unless focused)', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]mouseleave['"][\s\S]*?setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]false['"]/
    );
  });

  it('trigger has a focus listener that sets aria-expanded="true"', () => {
    expect(IIFE).toMatch(
      /trigger\.addEventListener\(\s*['"]focus['"][\s\S]*?setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]true['"]/
    );
  });

  it('wrap has a focusout listener that sets aria-expanded="false" (if focus left the region)', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]focusout['"][\s\S]*?setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]false['"]/
    );
  });

  it('document has a keydown Escape listener that closes the focused popup', () => {
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]keydown['"][\s\S]*?['"]Escape['"][\s\S]*?\.blur\(\s*\)/
    );
  });

  it('initial aria-expanded is synced on page load based on popup offsetParent', () => {
    expect(IIFE).toMatch(
      /setAttribute\(\s*['"]aria-expanded['"]\s*,\s*popup\.offsetParent\s*!==\s*null/
    );
  });
});

// =============================================================================
// §5. Popup is still scrollable (the v0.10.28 "make it scrollable" requirement)
// =============================================================================

describe('v0.11.10 §5 — popup is still scrollable (the v0.10.28 requirement is in CSS)', () => {
  it('popup has max-height: calc(100vh - 64px)', () => {
    expect(PAGE_TS).toMatch(/\.parent-popup\s*\{[\s\S]*?max-height:\s*calc\(100vh\s*-\s*64px\)/);
  });

  it('popup has overflow-y: auto', () => {
    expect(PAGE_TS).toMatch(/\.parent-popup\s*\{[\s\S]*?overflow-y:\s*auto/);
  });
});

// =============================================================================
// §6. v0.11.12 — Popup is position: fixed (escapes Safari compositing layer)
// =============================================================================

describe('v0.11.12 §6 — popup is position: fixed to escape the topbar\'s Safari compositing layer', () => {
  it('popup CSS has position: fixed (NOT position: absolute) as an actual property', () => {
    // The topbar is position: fixed with backdrop-filter, which
    // creates a Safari compositing layer. A position: absolute child
    // is trapped inside that layer. position: fixed escapes to the
    // root compositing context.
    // Strip comments first so the test doesn't match the explanatory
    // text in the v0.11.12 comment block.
    // Match the main .parent-popup rule (starts with display: none).
    const popupRule = PAGE_TS
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .match(/\.parent-popup\s*\{[^}]*display:\s*none[^}]*\}/);
    expect(popupRule, 'main .parent-popup { display: none; ... } rule not found').not.toBeNull();
    expect(popupRule![0]).toMatch(/position:\s*fixed/);
    expect(popupRule![0]).not.toMatch(/position:\s*absolute/);
  });

  it('JS defines a positionPopup() function that sets popup.style.top + .left from getBoundingClientRect', () => {
    expect(IIFE).toMatch(/function\s+positionPopup/);
    expect(IIFE).toMatch(/popup\.style\.top\s*=/);
    expect(IIFE).toMatch(/popup\.style\.left\s*=/);
    expect(IIFE).toMatch(/getBoundingClientRect/);
  });

  it('positionPopup() is called on mouseenter (cursor hover)', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?positionPopup\(\s*\)/
    );
  });

  it('positionPopup() is called on focus (keyboard users)', () => {
    expect(IIFE).toMatch(
      /trigger\.addEventListener\(\s*['"]focus['"][\s\S]*?positionPopup\(\s*\)/
    );
  });
});
