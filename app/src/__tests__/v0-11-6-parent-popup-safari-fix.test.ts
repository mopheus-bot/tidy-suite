/**
 * v0.11.6 (2026-08-24) — RE-FIX the navbar popup for Safari (properly this time).
 *
 * The v0.11.5 fix (per-wrap/popup mouseenter + 150ms grace period on
 * mouseleave) helped but didn't fully fix Safari. The remaining bug:
 * on Safari, the wrap's mouseleave fires AFTER the popup's
 * mouseenter when the cursor moves wrap→popup, with a delay longer
 * than the 150ms grace. The timer fires and closes the popup even
 * though the cursor is on it.
 *
 * The proper fix: drop per-element mouseenter / mouseleave
 * entirely. Use a single document-level pointerover listener
 * that fires for every element the cursor enters. On each event,
 * find the nearest .parent-tab-wrap ancestor of the target; if
 * found, open it; if not, schedule a close. This is the standard
 * pattern every mature menu library (Radix, Headless UI, Reach
 * UI, shadcn) uses. It works the same on Chrome, Safari, Firefox.
 *
 * Lock-in tests below scan page.ts for the specific patterns
 * that would re-introduce the bug:
 *   - MUST have: document-level pointerover listener that calls
 *     .closest('.parent-tab-wrap') on the target
 *   - MUST have: 250ms grace period (was 150ms; 250ms absorbs
 *     Safari's slower event ordering)
 *   - MUST NOT have: per-wrap mouseleave listener (the v0.11.5
 *     pattern that raced on Safari)
 *   - MUST have: CSS-only triggers (hover, :has, focus-within,
 *     .is-open) as the SSR/pre-IIFE fallback
 *   - MUST have: opacity-only @keyframes (no transform, the
 *     v0.10.44 reflow bug)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

// =============================================================================
// §1. CSS — animation is opacity-only (NO transform) — UNCHANGED FROM v0.10.45
// =============================================================================

describe('v0.11.6 §1 — CSS @keyframes parent-popup-in is opacity-only (no transform)', () => {
  it('the @keyframes parent-popup-in block contains opacity transitions', () => {
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes, '@keyframes parent-popup-in not found in page.ts').not.toBeNull();
    expect(keyframes![0]).toMatch(/from\s*\{[^}]*opacity:\s*0/);
    expect(keyframes![0]).toMatch(/to\s*\{[^}]*opacity:\s*1/);
  });

  it('the @keyframes parent-popup-in block does NOT use transform (the v0.10.44 bug)', () => {
    const keyframes = PAGE_TS.match(
      /@keyframes\s+parent-popup-in\s*\{[\s\S]*?\n\}/
    );
    expect(keyframes, '@keyframes parent-popup-in not found in page.ts').not.toBeNull();
    expect(keyframes![0]).not.toMatch(/transform/);
  });

  it('the CSS .is-open + :hover + :has() + :focus-within triggers are preserved (the JS-disabled fallback)', () => {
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
// §2. JS — single document-level pointerover listener (the v0.11.6 fix)
// =============================================================================

describe('v0.11.6 §2 — JS uses a single document-level pointerover listener (no per-element mouseenter race)', () => {
  // The IIFE for the parent-tab popup lives in page.ts. Extract it
  // by anchoring on the unique `var tabsRoot` declaration and the
  // outer IIFE close. The end offset is 9 chars past the start
  // of the `    })();` pattern (4 spaces + `})();` = 9 chars).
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

  it('the IIFE has a document-level pointerover listener (the new open/close decision point)', () => {
    // The pointerover handler `onPointerMove` is defined before
    // the addEventListener call, so we test for the listener
    // registration + the handler definition separately. The
    // .closest('.parent-tab-wrap') call inside the handler is
    // the open/close decision point.
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]pointerover['"][\s\S]*?onPointerMove/
    );
    expect(IIFE).toMatch(
      /function\s+onPointerMove[\s\S]*?ev\.target\.closest\(\s*['"]\.parent-tab-wrap['"]\s*\)/
    );
  });

  it('the pointerover handler opens the wrap when the target is inside a .parent-tab-wrap', () => {
    // The if/else dispatch in onPointerMove — wrap is opened via
    // openWrap, otherwise scheduleClose.
    expect(IIFE).toMatch(
      /function\s+onPointerMove[\s\S]*?if\s*\(\s*wrap\s*\)\s*\{[\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });

  it('the pointerover handler schedules a close when the target is outside every .parent-tab-wrap', () => {
    expect(IIFE).toMatch(
      /function\s+onPointerMove[\s\S]*?else\s*\{[\s\S]*?scheduleClose/
    );
  });

  it('the IIFE does NOT have a per-wrap mouseleave listener (the v0.11.5 pattern that raced on Safari)', () => {
    // The v0.11.5 fix had `wrap.addEventListener('mouseleave', ...)`
    // which fired `scheduleClose()` — but on Safari the wrap's
    // mouseleave fires AFTER the popup's mouseenter when the cursor
    // moves wrap→popup, with a delay longer than the 150ms grace.
    // The timer fires and closes the popup. The v0.11.6 fix
    // drops per-element mouseleave entirely; the document-level
    // pointerover listener is the single source of truth.
    expect(IIFE).not.toMatch(/wrap\.addEventListener\(\s*['"]mouseleave['"]/);
  });

  it('the IIFE does NOT have a per-popup mouseleave listener (also dropped — same reason)', () => {
    expect(IIFE).not.toMatch(/popup\.addEventListener\(\s*['"]mouseleave['"]/);
  });

  it('the IIFE has a 250ms grace period (was 150ms — too short for Safari)', () => {
    expect(IIFE).toMatch(/GRACE_MS\s*=\s*250/);
    // The setTimeout call uses a function callback, so we look
    // for `}, GRACE_MS)` — the comma-then-GRACE_MS-endparen.
    expect(IIFE).toMatch(/\}\s*,\s*GRACE_MS\s*\)/);
  });

  it('the IIFE does NOT have a per-wrap mouseenter listener (replaced by document-level pointerover)', () => {
    expect(IIFE).not.toMatch(/wrap\.addEventListener\(\s*['"]mouseenter['"]/);
  });

  it('the IIFE does NOT have a per-popup mouseenter listener (replaced by document-level pointerover)', () => {
    expect(IIFE).not.toMatch(/popup\.addEventListener\(\s*['"]mouseenter['"]/);
  });
});

// =============================================================================
// §3. JS — openWrap / closeAll / scheduleClose (the helpers)
// =============================================================================

describe('v0.11.6 §3 — JS uses openWrap() + activeWrap tracking (only one popup open)', () => {
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end).toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 9);
  }
  const IIFE = extractParentTabIife();

  it('the IIFE declares an activeWrap variable (single source of truth)', () => {
    expect(IIFE).toMatch(/var\s+activeWrap\s*=/);
  });

  it('openWrap closes the previously-active wrap (only one popup at a time)', () => {
    expect(IIFE).toMatch(
      /function\s+openWrap[\s\S]*?if\s*\(\s*activeWrap\s*&&\s*activeWrap\s*!==\s*wrap\s*\)[\s\S]*?activeWrap\.classList\.remove\(\s*['"]is-open['"]/
    );
  });

  it('openWrap sets aria-expanded via setExpanded helper (a11y)', () => {
    expect(IIFE).toMatch(
      /function\s+setExpanded[\s\S]*?trigger\.setAttribute\(\s*['"]aria-expanded['"]\s*,\s*on\s*\?/
    );
    expect(IIFE).toMatch(
      /function\s+openWrap[\s\S]*?setExpanded\(\s*wrap\s*,\s*true\s*\)/
    );
  });

  it('closeAll sets aria-expanded via setExpanded helper (a11y)', () => {
    expect(IIFE).toMatch(
      /function\s+closeAll[\s\S]*?setExpanded\(\s*activeWrap\s*,\s*false\s*\)/
    );
  });

  it('scheduleClose checks focus before closing (keyboard users)', () => {
    expect(IIFE).toMatch(
      /function\s+scheduleClose[\s\S]*?setTimeout[\s\S]*?if\s*\(\s*!activeWrap\s*\)\s*return[\s\S]*?activeWrap\.contains\(\s*document\.activeElement\s*\)/
    );
  });

  // v0.11.7 — the :hover check is the critical Safari fix.
  it('v0.11.7 — scheduleClose checks :hover on the wrap before closing (the critical Safari fix)', () => {
    // The :hover check is what stops the popup from closing
    // when the cursor stops moving on Safari. pointerover only
    // fires on cursor movement; without this check, the close
    // timer would fire and close the popup even though the
    // cursor is on it.
    expect(IIFE).toMatch(
      /setTimeout[\s\S]*?activeWrap\.matches\(\s*['"]:hover['"]\s*\)/
    );
  });

  it('v0.11.7 — scheduleClose checks :hover on the popup before closing', () => {
    expect(IIFE).toMatch(
      /setTimeout[\s\S]*?popup\.matches\(\s*['"]:hover['"]\s*\)/
    );
  });

  // v0.11.7 — the pointermove heartbeat.
  it('v0.11.7 — document has a pointermove heartbeat that cancels the close timer when cursor is on the active wrap', () => {
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]pointermove['"][\s\S]*?if\s*\(\s*activeWrap\s*&&\s*activeWrap\.matches\(\s*['"]:hover['"]\s*\)\s*\)\s*\{[\s\S]*?clearCloseTimer/
    );
  });
});

// =============================================================================
// §4. JS — close paths: explicit intents only
// =============================================================================

describe('v0.11.6 §4 — JS closes on explicit intents (Esc, click-outside, focus-out)', () => {
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end).toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 9);
  }
  const IIFE = extractParentTabIife();

  it('the IIFE handles Escape to close the active popup (closeAll)', () => {
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]keydown['"][\s\S]*?['"]Escape['"][\s\S]*?closeAll/
    );
  });

  it('the IIFE handles pointerdown outside the topbar to close the active popup (click-outside)', () => {
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]pointerdown['"][\s\S]*?if\s*\(\s*activeWrap\s*&&\s*!activeWrap\.contains\(ev\.target\)\s*\)\s*closeAll/
    );
  });

  it('the IIFE handles focusout to schedule-close when focus leaves the wrap+popup region', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]focusout['"][\s\S]*?!wrap\.contains\(ev\.relatedTarget\)[\s\S]*?!popup\.contains\(ev\.relatedTarget\)[\s\S]*?scheduleClose/
    );
  });

  it('the IIFE opens the wrap on trigger focus (keyboard navigation)', () => {
    expect(IIFE).toMatch(
      /trigger\.addEventListener\(\s*['"]focus['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });
});
