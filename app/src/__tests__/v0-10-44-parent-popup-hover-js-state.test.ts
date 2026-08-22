/**
 * v0.10.44 (2026-08-22) — JS-managed hover state for the
 * .parent-popup. The user reported "the navbar popups only appear
 * when the cursor is moving" — hover the Prospects tab, the popup
 * flashes open, then closes the moment they stop moving the mouse
 * (even though the cursor is still parked on the tab).
 *
 * Root cause: the popup's show/hide is CSS-only:
 *   .parent-tab-wrap:hover .parent-popup,
 *   .parent-tab-wrap:has(.parent-popup:hover) .parent-popup,
 *   .parent-tab-wrap:focus-within .parent-popup { display: block; }
 *
 * Chrome's :has() implementation has a known issue where the
 * selector fails to re-evaluate when the page is idle (no
 * mousemove / scroll / etc. for a few frames). The :hover part
 * stays sticky, but :has() goes "stale" — when the user moves
 * the cursor onto the tab, the :hover fires, the popup appears.
 * When they stop moving, :has() doesn't re-evaluate, so the
 * popup's "in" state is lost, and the popup closes. (This is
 * the same class of bug as the v0.10.42.1 overflow-x: hidden
 * clipping — the symptom is invisible to every defense layer
 * except a real-browser visual check.)
 *
 * The v0.10.44 fix: add/remove an .is-open class on the wrap
 * from JS, based on mouseenter/mouseleave on BOTH the wrap and
 * the popup (the popup is absolutely positioned, so it's not a
 * hover descendant of the wrap and needs its own listeners).
 * A 150ms grace period before closing prevents flicker when the
 * cursor moves between the tab and the popup. The CSS :hover +
 * :has() + :focus-within rules stay as a fallback for the brief
 * window between SSR and the IIFE running.
 *
 * Lock-in tests below scan page.ts for the specific patterns
 * that would re-introduce the bug. We assert the new behavior
 * (CSS .is-open selector, JS popup.mouseenter/mouseleave, JS
 * 150ms grace period) AND that the legacy CSS-only triggers
 * are still present (so a future agent can't silently drop the
 * JS-disabled fallback path).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

// =============================================================================
// §1. CSS — .is-open is a show-popup trigger
// =============================================================================

describe('v0.10.44 §1 — CSS has .parent-tab-wrap.is-open as a popup show trigger', () => {
  it('.parent-tab-wrap.is-open .parent-popup selector is present in the show-popup rule', () => {
    // The CSS rule that sets `display: block` on the popup must
    // include the new .is-open trigger so the JS can drive the
    // visible state directly. Without this selector, adding the
    // .is-open class in JS would have no effect.
    //
    // The selectors are comma-separated, so we allow any chars
    // (including `,`) between the selector text and the `{`.
    expect(PAGE_TS).toMatch(
      /\.parent-tab-wrap\.is-open[\s\S]{0,40}\.parent-popup[\s\S]*?\{[\s\S]*?display:\s*block/
    );
  });

  it('the existing .parent-tab-wrap:hover trigger is preserved (CSS-only fallback)', () => {
    // The CSS :hover + :has() + :focus-within rules are the
    // fallback for the brief window between SSR and the IIFE
    // running (and for the JS-disabled case). A future agent
    // must not silently drop them — only ADD the new .is-open
    // trigger.
    //
    // The selectors are comma-separated, so we allow any chars
    // (including `,`) between the selector text and the `{`.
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
// §2. JS — the parent-tab IIFE adds .is-open on hover of wrap AND popup
// =============================================================================

describe('v0.10.44 §2 — JS adds .is-open on hover of wrap AND popup (with 150ms grace)', () => {
  // Extract the parent-tab IIFE block from PAGE_TS so the tests
  // below can match specific sub-patterns within it (the full
  // file is 11k+ lines and the IIFE-specific patterns would
  // otherwise match unrelated code in the same file).
  //
  // The block is bounded by `tabsRoot.querySelectorAll('.parent-tab-wrap').forEach`
  // and the first `});` (close of forEach) followed by `    })();`
  // (close of outer IIFE) at the SAME indent. There are several
  // `})();` patterns in the file; the one we want is the
  // parent-tab forEach's container.
  function extractParentTabIife() {
    const start = PAGE_TS.indexOf(
      "tabsRoot.querySelectorAll('.parent-tab-wrap').forEach"
    );
    expect(start, 'parent-tab IIFE not found in page.ts').toBeGreaterThan(-1);
    // After the forEach, find the close: `      });` (6 spaces,
    // closes the forEach body) then `    })();` (4 spaces, closes
    // the outer IIFE). The forEach's close is followed by 0 or
    // more blank lines, then the IIFE close. We just look for the
    // IIFE close marker after the forEach open.
    //
    // Walk forward and find the FIRST `    })();` (4 spaces) at
    // or after `start`, but skipping any `})();` that's clearly
    // nested deeper. The parent-tab IIFE close is the one that
    // appears AFTER the forEach's closing `      });` on the
    // same / next line. Simpler: find the first `    })();` after
    // `start` — there are no other 4-space `})();` between line
    // 10950 (forEach open) and 11022 (IIFE close) because the
    // other IIFE closes (10203, 10245, 10619, 10906) are all
    // before line 10950.
    const end = PAGE_TS.indexOf("    })();", start);
    expect(
      end,
      'outer IIFE close `    })();` not found after parent-tab forEach'
    ).toBeGreaterThan(-1);
    // Slice from start through the close (include `})();` = 6 chars).
    return PAGE_TS.slice(start, end + 6);
  }
  const IIFE = extractParentTabIife();

  it('JS calls wrap.classList.add("is-open") on wrap mouseenter', () => {
    // The wrap's mouseenter handler must add the .is-open class
    // so the popup appears via the new CSS trigger. Without
    // this, the JS path doesn't actually drive the popup's
    // visible state — it would only manage aria-expanded, and
    // the original :hover + :has() bug would still be there.
    expect(IIFE).toMatch(
      /wrap\.addEventListener\(\s*'mouseenter'[\s\S]*?wrap\.classList\.add\(['"]is-open['"]\)/
    );
  });

  it('JS adds mouseenter AND mouseleave listeners on the popup (not just the wrap)', () => {
    // The popup is position: absolute, so the wrap's :hover
    // doesn't include it. The JS must add its own mouseenter
    // and mouseleave listeners on the popup so that the
    // .is-open class stays applied while the cursor is on the
    // popup (the original bug). Without these, the popup
    // closes the moment the cursor leaves the wrap, even if
    // the cursor moved onto the popup.
    expect(IIFE).toMatch(/popup\.addEventListener\(\s*'mouseenter'/);
    expect(IIFE).toMatch(/popup\.addEventListener\(\s*'mouseleave'/);
  });

  it('JS calls wrap.classList.add("is-open") inside the popup mouseenter handler', () => {
    // The popup's mouseenter must also add .is-open (not just
    // cancel the close timer). This is the key fix — when the
    // cursor moves from the tab onto the popup, the wrap is no
    // longer hovered, the popup is hovered, and the JS must
    // keep the .is-open class on the wrap.
    expect(IIFE).toMatch(
      /popup\.addEventListener\(\s*'mouseenter'[\s\S]*?wrap\.classList\.add\(['"]is-open['"]\)/
    );
  });

  it('JS uses a setTimeout-based debounce (the 150ms grace period) before removing .is-open', () => {
    // The 150ms grace period prevents flicker when the cursor
    // moves from the wrap to the popup (the wrap's mouseleave
    // fires before the popup's mouseenter). The setTimeout must
    // schedule the classList.remove, and the timeout must be
    // cleared on the next mouseenter. Without the grace period,
    // a quick cursor move between the tab and the popup would
    // close the popup between the two events.
    expect(IIFE).toMatch(/setTimeout\s*\(/);
    expect(IIFE).toMatch(/wrap\.classList\.remove\(['"]is-open['"]\)/);
    expect(IIFE).toMatch(/clearTimeout\s*\(\s*closeTimer\s*\)/);
  });

  it('JS does NOT remove .is-open while the trigger is focused (keyboard users keep the popup open)', () => {
    // Keyboard users keep the popup open after mouse leave. The
    // setTimeout callback must check `document.activeElement !==
    // trigger` before removing .is-open, matching the
    // aria-expanded check that was already in the legacy code.
    expect(IIFE).toMatch(
      /setTimeout[\s\S]*?if\s*\(\s*document\.activeElement\s*!==\s*trigger\s*\)\s*\{[\s\S]*?wrap\.classList\.remove\(['"]is-open['"]\)/
    );
  });

  it('JS adds .is-open on the trigger focus (keyboard navigation)', () => {
    // The trigger's focus handler must also add .is-open so
    // keyboard users (Tab onto the parent tab) get the same
    // visual state as mouse users.
    expect(IIFE).toMatch(
      /trigger\.addEventListener\(\s*'focus'[\s\S]*?wrap\.classList\.add\(['"]is-open['"]\)/
    );
  });
});

// =============================================================================
// §3. JS — the IIFE does NOT regress aria-expanded or focus handling
// =============================================================================

describe('v0.10.44 §3 — JS preserves the existing aria-expanded + Esc-to-close behavior', () => {
  it('the parent-tab IIFE still sets aria-expanded="true" on wrap mouseenter (a11y)', () => {
    // The pre-v0.10.44 code maintained aria-expanded via mouseenter
    // and focus listeners. The v0.10.44 fix must preserve that
    // a11y contract — a future agent should not silently drop it
    // while adding the new .is-open class logic.
    expect(PAGE_TS).toMatch(
      /wrap\.addEventListener\(\s*'mouseenter'[\s\S]*?trigger\.setAttribute\(\s*['"]aria-expanded['"]\s*,\s*['"]true['"]\s*\)/
    );
  });

  it('the IIFE still has the Esc-to-close handler', () => {
    // The Esc-to-close handler was added in IA-V3 PR-A and is
    // documented as part of the topbar's a11y contract. The
    // v0.10.44 fix touches the same IIFE — verify the Esc
    // handler was not accidentally removed.
    expect(PAGE_TS).toMatch(
      /document\.addEventListener\(\s*'keydown'[\s\S]*?Escape[\s\S]*?aria-expanded/
    );
  });
});
