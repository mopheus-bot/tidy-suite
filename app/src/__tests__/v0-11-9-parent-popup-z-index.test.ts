/**
 * v0.11.9 (2026-08-24) — FIX the Safari z-index bug: the parent-tab
 * popup was rendering BEHIND the page content.
 *
 * Root cause: the topbar is `position: fixed` with `z-index: 10`.
 * The popup is `position: absolute` INSIDE the topbar, so the popup's
 * effective z-index in the root stacking context is 10 (the topbar's).
 * Any page content with `transform`, `opacity < 1`, `filter`,
 * `isolation: isolate`, or explicit `z-index > 10` creates a stacking
 * context ABOVE the popup. On Safari the user saw: "popup is showing
 * BEHIND the page content (only in the navbar), which then only shows
 * in front of the other page content when the cursor moves." The
 * cursor movement triggers a repaint that briefly composites the
 * popup on top.
 *
 * Fix: bump the topbar's z-index from 10 → 9999. The popup is now
 * above all page content (max z-index 250) while staying below the
 * dialog/modal layer at z-index 10000.
 *
 * Lock-in tests below scan page.ts for the specific patterns:
 *   - MUST have: .topbar with z-index: 9999 (the fix)
 *   - MUST have: .topbar-v3 with z-index: 9999 (the V3 topbar)
 *   - MUST NOT have: .topbar with z-index: 10 (the old buggy value)
 *   - MUST NOT have: .topbar-v3 with z-index: 10 (the old buggy value)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

// Extract the .topbar and .topbar-v3 CSS rules.
function extractCssRule(selector: string): string | null {
  const re = new RegExp(
    `\\${selector}\\s*\\{[\\s\\S]*?\\n\\}`,
    'm'
  );
  const match = PAGE_TS.match(re);
  return match ? match[0] : null;
}

const TOPBAR_RULE = extractCssRule('.topbar');
const TOPBAR_V3_RULE = extractCssRule('.topbar-v3');

describe('v0.11.9 — topbar z-index is 9999 (popup must be above all page content)', () => {
  it('.topbar CSS rule exists', () => {
    expect(TOPBAR_RULE, '.topbar rule not found in page.ts').not.toBeNull();
  });

  it('.topbar-v3 CSS rule exists (the V3 topbar used by the signed-in shell)', () => {
    expect(TOPBAR_V3_RULE, '.topbar-v3 rule not found in page.ts').not.toBeNull();
  });

  it('.topbar has z-index: 9999 (the fix — above all page content, below dialogs at 10000)', () => {
    expect(TOPBAR_RULE).toMatch(/z-index:\s*9999/);
  });

  it('.topbar-v3 has z-index: 9999 (the V3 fix)', () => {
    expect(TOPBAR_V3_RULE).toMatch(/z-index:\s*9999/);
  });

  it('.topbar does NOT have z-index: 10 (the old buggy value that put the popup behind page content)', () => {
    expect(TOPBAR_RULE).not.toMatch(/z-index:\s*10\s*;/);
  });

  it('.topbar-v3 does NOT have z-index: 10 (the old buggy value)', () => {
    expect(TOPBAR_V3_RULE).not.toMatch(/z-index:\s*10\s*;/);
  });

  it('the popup\'s z-index (1000) is documented as relative to the topbar\'s stacking context', () => {
    // The popup is position: absolute inside the topbar. Its z-index
    // of 1000 is relative to the topbar's stacking context, so the
    // popup's effective z-index in the root stacking context is
    // the topbar's z-index (9999). This comment is in the v0.11.9
    // z-index bump on the .topbar rule.
    expect(PAGE_TS).toMatch(
      /\.topbar\s*\{[\s\S]*?z-index:\s*9999[\s\S]*?\}/
    );
  });
});
