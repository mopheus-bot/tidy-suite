/**
 * v0.11.5 (2026-08-24) — RE-FIX the navbar popup for Safari.
 *
 * The v0.10.45 fix ("never close on mouseleave") solved Chrome's
 * :has() bug but left Safari broken in a different way. On
 * Safari, the CSS-only triggers (.parent-tab-wrap:hover,
 * .parent-tab-wrap:has(.parent-popup:hover), and the implicit
 * mouseenter on the popup re-adding .is-open) are not enough
 * to keep the popup visible when the cursor is stationary:
 *   - mouseenter on the popup fires once when the cursor enters,
 *   - then nothing fires until the cursor moves again.
 * The popup would close the moment the cursor stopped, then
 * re-open on the next pointermove. User symptom: "only shows up
 * when the cursor is moving; looks very glitchy and inconsistent."
 *
 * Root cause (v0.11.5 analysis — was wrong in v0.10.45):
 *   The v0.10.45 fix removed the close-on-mouseleave path
 *   entirely, trusting the CSS triggers + the popup.mouseenter
 *   to keep the popup open. But on Safari, neither fires when
 *   the cursor is stationary — so the popup only stayed open as
 *   long as the cursor was moving. The pointermove heartbeat
 *   re-added .is-open on every cursor motion, but the gap
 *   between motions (where the popup would close) is the bug.
 *
 * The v0.11.5 proper fix (5 changes):
 *   1. Track activeWrap (only one popup open at a time, not all
 *      of them) — single source of truth for the open popup.
 *   2. mouseenter on the wrap OR the popup opens via openWrap()
 *      (which cancels any pending close + opens this wrap).
 *   3. mouseleave on the wrap OR the popup calls scheduleClose()
 *      — a 150ms-deferred close. The grace period handles the
 *      tab→popup transition (wrap.mouseleave fires, then
 *      popup.mouseenter opens + cancels the close).
 *   4. Only ONE active wrap at a time. opening a new wrap
 *      closes the previous one synchronously.
 *   5. The pointermove heartbeat is KEPT as a defensive
 *      re-assertion in case any future browser quirk strips
 *      .is-open — but it's no longer load-bearing.
 *
 * This matches the pattern every mature UI library uses
 * (Radix, Headless UI, Reach UI): explicit open/close intents
 * with a grace period for the transition, never relying on
 * "CSS hover alone" to keep a popup open.
 *
 * Lock-in tests below scan page.ts for the specific patterns
 * that would re-introduce the bug. We assert the NEW behavior
 * (grace-period close, activeWrap tracking, openWrap() helper,
 * setTimeout-based scheduleClose) AND that the legacy CSS-only
 * triggers are still present (so a future agent can't silently
 * drop the JS-disabled fallback path).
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

describe('v0.11.5 §1 — CSS @keyframes parent-popup-in is opacity-only (no transform)', () => {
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
// §2. JS — mouseleave DOES schedule a close (the v0.11.5 fix, opposite of v0.10.45)
// =============================================================================

describe('v0.11.5 §2 — JS schedules a grace-period close on mouseleave (the Safari fix)', () => {
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "var tabsRoot = document.querySelector('[data-parent-tabs]');"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    const end = PAGE_TS.indexOf("    })();", start);
    expect(end, 'outer IIFE close `    })();` not found after parent-tab IIFE').toBeGreaterThan(-1);
    return PAGE_TS.slice(start, end + 6);
  }
  const IIFE = extractParentTabIife();

  it('the IIFE registers a mouseleave listener on the wrap (calls scheduleClose)', () => {
    // v0.11.5 OPPOSITE of v0.10.45: the wrap DOES have a
    // mouseleave listener, and it calls scheduleClose() (the
    // 150ms grace period). This is what fixes Safari — the
    // popup now has an explicit close path on cursor exit.
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]mouseleave['"][\s\S]*?scheduleClose/
    );
  });

  it('the IIFE registers a mouseleave listener on the popup (calls scheduleClose)', () => {
    expect(IIFE).toMatch(
      /popup\.addEventListener\(\s*['"]mouseleave['"][\s\S]*?scheduleClose/
    );
  });

  it('the IIFE uses setTimeout for the 150ms grace period (re-introduced after v0.10.45 removed it)', () => {
    // The v0.10.44 band-aid used setTimeout. v0.10.45 removed
    // it. v0.11.5 re-adds it because the grace period is the
    // FIX for the Safari bug (not a band-aid).
    expect(IIFE).toMatch(/setTimeout\s*\(/);
    expect(IIFE).toMatch(/closeTimer/);
    expect(IIFE).toMatch(/150/);
  });

  it('the scheduleClose helper checks focus before closing (keyboard users)', () => {
    // The 150ms grace isn't enough — focus still inside the
    // wrap or popup means the user is keyboard-navigating and
    // the popup should stay open. The scheduleClose callback
    // must check activeWrap.contains(document.activeElement)
    // before removing .is-open.
    expect(IIFE).toMatch(
      /function\s+scheduleClose[\s\S]*?setTimeout[\s\S]*?if\s*\(\s*!activeWrap\s*\)\s*return[\s\S]*?activeWrap\.contains\(\s*document\.activeElement\s*\)/
    );
  });
});

// =============================================================================
// §3. JS — openWrap helper + activeWrap tracking (the new single-source-of-truth)
// =============================================================================

describe('v0.11.5 §3 — JS uses openWrap() helper + activeWrap tracking (only one popup open)', () => {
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

  it('the IIFE declares an activeWrap variable (single source of truth)', () => {
    expect(IIFE).toMatch(/var\s+activeWrap\s*=/);
  });

  it('JS calls openWrap(wrap) on wrap mouseenter', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });

  it('JS adds mouseenter listener on the popup (not just the wrap)', () => {
    expect(IIFE).toMatch(/popup\.addEventListener\(\s*['"]mouseenter['"]/);
  });

  it('JS calls openWrap(wrap) inside the popup mouseenter handler', () => {
    expect(IIFE).toMatch(
      /popup\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });

  it('openWrap closes the previously-active wrap (only one popup at a time)', () => {
    // The single-source-of-truth invariant: opening a new
    // wrap closes the old one. This prevents two popups from
    // being visible simultaneously (e.g., if the user
    // hovers Prospects, then hovers Customers, both popups
    // shouldn't show).
    expect(IIFE).toMatch(
      /function\s+openWrap[\s\S]*?if\s*\(\s*activeWrap\s*&&\s*activeWrap\s*!==\s*wrap\s*\)[\s\S]*?activeWrap\.classList\.remove\(\s*['"]is-open['"]/
    );
  });

  it('openWrap sets aria-expanded via setExpanded helper (a11y)', () => {
    // v0.11.5 factors the aria-expanded write into a setExpanded
    // helper (so the open + close paths share the same code).
    // openWrap calls setExpanded(wrap, true) — verify that
    // call site + the helper's setAttribute write.
    expect(IIFE).toMatch(
      /function\s+setExpanded[\s\S]*?trigger\.setAttribute\(\s*['"]aria-expanded['"]\s*,\s*on\s*\?/
    );
    expect(IIFE).toMatch(
      /function\s+openWrap[\s\S]*?setExpanded\(\s*wrap\s*,\s*true\s*\)/
    );
  });

  it('JS keeps the pointermove heartbeat on the popup (defensive re-assertion)', () => {
    // v0.11.5 keeps the v0.10.45 pointermove heartbeat, but
    // it's no longer load-bearing. It now guards `if
    // (activeWrap !== wrap)` so it only re-opens if a
    // different wrap is active.
    expect(IIFE).toMatch(
      /popup\.addEventListener\(\s*['"]pointermove['"][\s\S]*?if\s*\(\s*activeWrap\s*!==\s*wrap\s*\)\s*openWrap\(\s*wrap\s*\)/
    );
  });

  it('JS adds .is-open on the trigger focus (keyboard navigation)', () => {
    expect(IIFE).toMatch(
      /trigger\.addEventListener\(\s*['"]focus['"][\s\S]*?openWrap\(\s*wrap\s*\)/
    );
  });
});

// =============================================================================
// §4. JS — close paths: explicit intents only (Escape, click-outside, focus-out)
// =============================================================================

describe('v0.11.5 §4 — JS closes on explicit intents only (no cross-tab hover-to-close)', () => {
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

  it('the IIFE handles Escape to close the active popup (closeAll)', () => {
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]keydown['"][\s\S]*?['"]Escape['"][\s\S]*?closeAll/
    );
  });

  it('the IIFE handles pointerdown outside the topbar to close the active popup (click-outside)', () => {
    // v0.11.5 simplifies this — only the activeWrap is checked,
    // not all wraps. The .contains() check is on the activeWrap
    // only.
    expect(IIFE).toMatch(
      /document\.addEventListener\(\s*['"]pointerdown['"][\s\S]*?if\s*\(\s*activeWrap\s*&&\s*!activeWrap\.contains\(ev\.target\)\s*\)\s*closeAll/
    );
  });

  it('the IIFE handles focusout to schedule-close when focus leaves the wrap+popup region', () => {
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*['"]focusout['"][\s\S]*?!wrap\.contains\(ev\.relatedTarget\)[\s\S]*?!popup\.contains\(ev\.relatedTarget\)[\s\S]*?scheduleClose/
    );
  });

  it('the IIFE does NOT have a separate cross-tab close handler (v0.10.45 removed — openWrap closes the old one)', () => {
    // v0.10.45 had a `triggers.forEach(...)` block that closed
    // every other wrap on mouseenter of any trigger. v0.11.5
    // doesn't need that anymore — openWrap(wrap) closes the
    // previous activeWrap synchronously. The v0.10.45 pattern
    // was redundant with the activeWrap tracking.
    expect(IIFE).not.toMatch(
      /triggers\.forEach[\s\S]*?trigger\.addEventListener\(\s*['"]mouseenter['"][\s\S]*?wraps\.forEach\(\s*function\s*\(\s*w\s*\)\s*\{[\s\S]*?if\s*\(\s*w\s*!==\s*myWrap\s*\)/
    );
  });
});

// =============================================================================
// §5. JS — aria-expanded + Esc-to-close (a11y preserved)
// =============================================================================

describe('v0.11.5 §5 — JS preserves aria-expanded + Esc-to-close (a11y)', () => {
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

  it('openWrap sets aria-expanded="true" via setExpanded helper (a11y)', () => {
    // See §3 — openWrap calls setExpanded(wrap, true).
    expect(IIFE).toMatch(
      /function\s+openWrap[\s\S]*?setExpanded\(\s*wrap\s*,\s*true\s*\)/
    );
  });

  it('closeAll sets aria-expanded="false" via setExpanded helper (a11y)', () => {
    // v0.11.5 renames closeWrap to closeAll (it now closes the
    // single activeWrap). The aria-expanded reset must still
    // happen — and it goes through the setExpanded helper.
    expect(IIFE).toMatch(
      /function\s+closeAll[\s\S]*?setExpanded\(\s*activeWrap\s*,\s*false\s*\)/
    );
  });
});
