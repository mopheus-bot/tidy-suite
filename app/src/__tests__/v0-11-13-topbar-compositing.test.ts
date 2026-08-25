/**
 * v0.11.13 (2026-08-25) — topbar backdrop-filter trap fix.
 *
 * The v0.11.12 fix changed .parent-popup from `position: absolute` to
 * `position: fixed`, claiming this would "escape the topbar's compositing
 * layer" in Safari. THAT WAS WRONG. In Safari/WebKit, position: fixed on
 * a DOM descendant of a backdrop-filter ancestor is positioned AND PAINTED
 * relative to that ancestor's compositing layer — the popup was still
 * hidden behind the page content the moment it extended below the
 * 64px topbar. The cursor-movement-only visibility symptom from
 * 2026-08-24 was the same bug, not a different one.
 *
 * The actual fix: move `backdrop-filter` OFF `.topbar` and onto a
 * `.topbar::before` pseudo-element. The ::before is a pseudo-child of
 * the topbar — NOT an ancestor of the popup. The popup's containing-
 * block walk (popup → .parent-tab-wrap → .parent-tabs → .topbar-left
 * → .topbar → body) finds no backdrop-filter ancestor, so position:
 * fixed resolves to the viewport and the popup is composited on its
 * own layer.
 *
 * The visual is identical (dark purple translucent + 8px blur of
 * content behind) — the ::before fills the topbar's box
 * (position: absolute; inset: 0) and z-index: -1 paints it behind
 * the topbar's children.
 *
 * Lock-in tests verify:
 *   1. .topbar has NO backdrop-filter (the original trap)
 *   2. .topbar has NO -webkit-backdrop-filter
 *   3. .topbar background is transparent (so the ::before shows through)
 *   4. .topbar::before HAS backdrop-filter: blur(8px)
 *   5. .topbar::before HAS -webkit-backdrop-filter: blur(8px)
 *   6. .topbar::before HAS the dark purple background
 *   7. .topbar::before is positioned (absolute, inset:0) + z-index:-1 +
 *      pointer-events:none (so it doesn't intercept clicks on the topbar UI)
 *   8. .parent-popup is still position: fixed (so JS getBoundingClientRect
 *      positioning still works in viewport coordinates)
 *
 * If this test fails, the Safari compositing bug is back.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

// Extract the .topbar { ... } rule. Anchor on the unique header comment
// "// Topbar — v0.11.5" and the closing brace.
function stripComments(s: string): string {
  // Remove /* ... */ comments so regex assertions on CSS don't
  // accidentally match the explanatory text in the code's
  // "v0.10.43 had position: absolute" / etc. comments.
  return s.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractTopbarRule(): string {
  const start = PAGE_TS.indexOf('/* Topbar — v0.11.5');
  expect(start, '.topbar section header comment not found in page.ts').toBeGreaterThan(-1);
  // Find the next closing brace at column 1 (top-level rules end with `}` on its own line).
  const ruleStart = PAGE_TS.indexOf('.topbar {', start);
  expect(ruleStart, '.topbar { not found after comment').toBeGreaterThan(-1);
  // Walk forward, tracking brace depth.
  let depth = 0;
  for (let i = ruleStart; i < PAGE_TS.length; i++) {
    if (PAGE_TS[i] === '{') depth++;
    else if (PAGE_TS[i] === '}') {
      depth--;
      if (depth === 0) return PAGE_TS.slice(ruleStart, i + 1);
    }
  }
  throw new Error('.topbar rule not terminated before EOF');
}

function extractTopbarV3Rule(): string {
  // The .topbar-v3 rule lives much later in page.ts (the V3 topbar
  // styles section). Anchor on the unique comment "v0.11.5 (2026-08-24)
  // — sticky → fixed" which appears in both .topbar and .topbar-v3;
  // take the SECOND occurrence.
  const occurrences = [];
  let pos = 0;
  while (true) {
    const idx = PAGE_TS.indexOf('.topbar-v3 {', pos);
    if (idx === -1) break;
    occurrences.push(idx);
    pos = idx + 1;
  }
  expect(occurrences.length, '.topbar-v3 { not found in page.ts').toBeGreaterThan(0);
  const ruleStart = occurrences[0]!;
  let depth = 0;
  for (let i = ruleStart; i < PAGE_TS.length; i++) {
    if (PAGE_TS[i] === '{') depth++;
    else if (PAGE_TS[i] === '}') {
      depth--;
      if (depth === 0) return PAGE_TS.slice(ruleStart, i + 1);
    }
  }
  throw new Error('.topbar-v3 rule not terminated before EOF');
}

function extractTopbarBeforeRule(): string {
  const start = PAGE_TS.indexOf('.topbar::before {');
  expect(start, '.topbar::before { not found in page.ts').toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start; i < PAGE_TS.length; i++) {
    if (PAGE_TS[i] === '{') depth++;
    else if (PAGE_TS[i] === '}') {
      depth--;
      if (depth === 0) return PAGE_TS.slice(start, i + 1);
    }
  }
  throw new Error('.topbar::before rule not terminated before EOF');
}

function extractPopupRule(): string {
  // The string '.parent-popup {' appears multiple times because the
  // hover trigger selectors end with it (e.g. '.parent-tab-wrap:hover
  // .parent-popup {' at line 8372). Anchor on the unique main rule
  // body opener: '.parent-popup {\n  display: none' — the main rule
  // starts with display: none (the hover trigger starts with display:
  // block), so this pattern uniquely matches the real rule.
  const start = PAGE_TS.indexOf('.parent-popup {\n  display: none');
  expect(start, '.parent-popup { display: none rule not found in page.ts').toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start; i < PAGE_TS.length; i++) {
    if (PAGE_TS[i] === '{') depth++;
    else if (PAGE_TS[i] === '}') {
      depth--;
      if (depth === 0) return PAGE_TS.slice(start, i + 1);
    }
  }
  throw new Error('.parent-popup rule not terminated before EOF');
}

const TOPBAR_RULE = extractTopbarRule();
const TOPBAR_V3_RULE = extractTopbarV3Rule();
const TOPBAR_BEFORE_RULE = extractTopbarBeforeRule();
const POPUP_RULE = extractPopupRule();

// Strip comments for property-presence checks so "position: absolute"
// mentioned in the explanatory comment text (e.g. "v0.10.43 had
// position: absolute") doesn't satisfy the .not.toMatch() check.
const TOPBAR_CSS = stripComments(TOPBAR_RULE);
const TOPBAR_V3_CSS = stripComments(TOPBAR_V3_RULE);
const TOPBAR_BEFORE_CSS = stripComments(TOPBAR_BEFORE_RULE);
const POPUP_CSS = stripComments(POPUP_RULE);

// =============================================================================
// §1. .topbar has NO backdrop-filter (the original Safari compositing trap)
// =============================================================================

describe('v0.11.13 §1 — .topbar has NO backdrop-filter (the Safari compositing trap is gone)', () => {
  it('.topbar does NOT have `backdrop-filter: blur(8px)`', () => {
    expect(TOPBAR_CSS).not.toMatch(/backdrop-filter\s*:\s*blur\(/);
  });

  it('.topbar does NOT have `-webkit-backdrop-filter`', () => {
    expect(TOPBAR_CSS).not.toMatch(/-webkit-backdrop-filter\s*:/);
  });

  it('.topbar background is `transparent` (so the ::before shows through)', () => {
    // The v0.11.9 opaque background `rgba(36, 21, 56, 0.85)` was moved
    // to the ::before. The topbar's own background must be transparent
    // (or absent) so the ::before's dark-purple+blur is visible.
    expect(TOPBAR_CSS).toMatch(/background\s*:\s*transparent/);
  });

  it('.topbar-v3 ALSO has NO `backdrop-filter` (the V3 element gets BOTH classes — `.topbar topbar-v3` — so a stray `.topbar-v3 { backdrop-filter }` would re-introduce the trap)', () => {
    // The element rendered in renderTopbarV3 has class="topbar topbar-v3".
    // Both rules apply. The 2026-08-25 deploy missed the .topbar-v3
    // rule (it was the same trap in a different selector) and the
    // Safari compositing bug was still present. Lock both selectors.
    expect(TOPBAR_V3_CSS).not.toMatch(/backdrop-filter\s*:/);
    expect(TOPBAR_V3_CSS).not.toMatch(/-webkit-backdrop-filter\s*:/);
    expect(TOPBAR_V3_CSS).toMatch(/background\s*:\s*transparent/);
  });
});

// =============================================================================
// §2. .topbar::before HAS the backdrop-filter + dark purple (the visual layer)
// =============================================================================

describe('v0.11.13 §2 — .topbar::before has the backdrop-filter (the frosted-glass visual)', () => {
  it('.topbar::before has `backdrop-filter: blur(8px)`', () => {
    expect(TOPBAR_BEFORE_CSS).toMatch(/backdrop-filter\s*:\s*blur\(\s*8px\s*\)/);
  });

  it('.topbar::before has `-webkit-backdrop-filter: blur(8px)` (Safari < 18 compat)', () => {
    expect(TOPBAR_BEFORE_CSS).toMatch(/-webkit-backdrop-filter\s*:\s*blur\(\s*8px\s*\)/);
  });

  it('.topbar::before has the dark purple background `rgba(36, 21, 56, 0.85)`', () => {
    expect(TOPBAR_BEFORE_CSS).toMatch(/background\s*:\s*rgba\(\s*36\s*,\s*21\s*,\s*56\s*,\s*0\.85\s*\)/);
  });

  it('.topbar::before is positioned (absolute) and fills the topbar (inset: 0)', () => {
    expect(TOPBAR_BEFORE_CSS).toMatch(/position\s*:\s*absolute/);
    expect(TOPBAR_BEFORE_CSS).toMatch(/inset\s*:\s*0/);
  });

  it('.topbar::before is z-index: -1 (paints behind topbar children) + pointer-events: none (does not block clicks)', () => {
    expect(TOPBAR_BEFORE_CSS).toMatch(/z-index\s*:\s*-1/);
    expect(TOPBAR_BEFORE_CSS).toMatch(/pointer-events\s*:\s*none/);
  });
});

// =============================================================================
// §3. .parent-popup is still position: fixed (JS positioning still works)
// =============================================================================

describe('v0.11.13 §3 — .parent-popup is still position: fixed (for viewport-coordinate JS positioning)', () => {
  it('.parent-popup is position: fixed', () => {
    expect(POPUP_CSS).toMatch(/position\s*:\s*fixed/);
  });

  it('.parent-popup is NOT position: absolute (that was the original Safari trap)', () => {
    // v0.10.43 had `position: absolute` — that was the bug. v0.11.12
    // changed to fixed; v0.11.13 keeps it fixed. The actual compositing
    // fix is the ::before move in §1, not this position property.
    expect(POPUP_CSS).not.toMatch(/position\s*:\s*absolute/);
  });
});

// =============================================================================
// §4. CSS source has a v0.11.13 comment explaining the fix
// =============================================================================

describe('v0.11.13 §4 — the v0.11.13 fix is documented in a code comment', () => {
  it('there is a `v0.11.13` comment block in page.ts', () => {
    expect(PAGE_TS).toMatch(/v0\.11\.13\s*\(2026-08-25\)/);
  });
});
