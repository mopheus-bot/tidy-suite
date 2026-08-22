/**
 * v0.10.42 (2026-08-22) — renderShell body-mount regression tests.
 *
 * The v0.10.35 PR-C added the pricing-carousel + upgrade-prompt-modal
 * mounts to renderShell. The implementation dumped raw CSS + JS into
 * the body without wrapping them in <style> or <script>, which
 * rendered as visible text on every page (the "exposed code" the user
 * saw in the footer) and made the carousel HTML on the signed-in
 * dashboard display huge default-sized SVG monograms with no
 * surrounding CSS.
 *
 * The v0.10.42 fix:
 *   1. Removes the pricing-carousel mount from renderShell entirely
 *      (the marketing /pricing URL is the static app/public/pricing.html
 *      — the Worker has no /pricing route and shouldn't be in the
 *      marketing business).
 *   2. Wraps the upgrade-prompt styles in <style>...</style> + the
 *      modal script in <script>...</script> (the helpers in
 *      lib/upgrade-prompt-modal.ts already documented that their
 *      callers were responsible for the wrappers).
 *
 * Lock-in tests for both behaviors, so a future PR that re-introduces
 * a raw CSS/JS dump in renderShell fails CI.
 *
 * The tests are source-read checks (the v0.10.41+ convention on this
 * repo): scan page.ts for the specific patterns that would re-introduce
 * the bug. We do NOT try to assert "no unwrapped *Script()/*Styles()
 * call exists anywhere" — that's too fragile because many helpers
 * (topbarPillScript, notificationBellScript, etc.) self-wrap inside
 * their own returned string. Instead, we assert the specific behaviors
 * the v0.10.42 fix locked in.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf-8'
);

describe('v0.10.42 — renderShell does not dump raw CSS or JS into the body', () => {
  it('does not import the pricing-carousel helpers in page.ts', () => {
    // The helpers in lib/pricing-carousel.ts stay exported (the static
    // pricing.html uses them as the single source of truth), but the
    // Worker / app code path must not import them. Importing them
    // invites a future agent to re-mount the carousel in renderShell
    // and re-introduce the v0.10.41 raw-CSS/JS bug.
    expect(PAGE_TS).not.toMatch(
      /import \{[\s\S]*?renderPricingCarousel,[\s\S]*?renderPricingCarouselScript,[\s\S]*?renderPricingCarouselStyles,[\s\S]*?\} from '\.\/pricing-carousel'/
    );
  });

  it('does not CALL renderPricingCarousel / renderPricingCarouselStyles / renderPricingCarouselScript in page.ts', () => {
    // The function may be MENTIONED in a comment (the v0.10.42 fix
    // comment references these names by way of explanation), but it
    // must not be CALLED. The pattern below matches the call shape
    // (preceded by a template-literal `${`, not a `//` line comment).
    expect(PAGE_TS).not.toMatch(/\$\{renderPricingCarousel\(\)\}/);
    expect(PAGE_TS).not.toMatch(/\$\{renderPricingCarouselStyles\(\)\}/);
    expect(PAGE_TS).not.toMatch(/\$\{renderPricingCarouselScript\(\)\}/);
  });

  it('wraps renderUpgradePromptStyles() in <style>...</style> in renderShell', () => {
    // The previous (v0.10.35) line emitted the raw CSS as body text:
    //   ${renderUpgradePromptStyles() + '\n<script>' + ...}
    // The fix wraps the styles in <style> so the browser treats them
    // as CSS instead of body text.
    expect(PAGE_TS).toMatch(/<style>\$\{renderUpgradePromptStyles\(\)\}<\/style>/);
  });

  it('wraps upgradePromptModalScript() in <script>...</script> in renderShell', () => {
    expect(PAGE_TS).toMatch(/<script>\$\{upgradePromptModalScript\(\)\}<\/script>/);
  });

  it('does not emit the bare renderUpgradePromptStyles() (no wrapper) anywhere in page.ts', () => {
    // The v0.10.35 anti-pattern was `${renderUpgradePromptStyles() + ...}`
    // (a bare call, no <style> wrapper, concatenated as raw text).
    // The v0.10.42 fix wraps it in <style>...</style>. We assert the
    // BARE pattern (the function call followed by something other
    // than `</style>`) is absent. This catches re-introductions
    // like `... + renderUpgradePromptStyles() + ...` that would
    // dump raw CSS into the body.
    //
    // The wrapped pattern (`<style>${renderUpgradePromptStyles()}</style>`)
    // is the ONLY allowed call shape, and is locked in by the test
    // above.
    const bare = PAGE_TS.match(/\$\{renderUpgradePromptStyles\(\)\}(?!<\/style>)/);
    expect(bare, 'renderUpgradePromptStyles() must be wrapped in <style>...</style>').toBeNull();
  });
});

/**
 * v0.10.42.1 (2026-08-22) — .topbar-v3 overflow-x must be `clip`,
 * NOT `hidden`. See the v0.10.42.1 comment block in page.ts for the
 * full spec reasoning. Short version: when an element's `overflow-x`
 * is `hidden | scroll | auto`, the CSS spec computes the other axis
 * as `auto` instead of the declared `visible`. So the v0.10.28
 * `overflow-x: hidden` on the topbar (intended as a horizontal
 * scrollbar guard) was silently turning `overflow-y: visible` into
 * `overflow-y: auto`. That clipped the .parent-popup (position:
 * absolute; top: 100%) to the topbar's 64px box, leaving only the
 * .parent-popup-section strip visible inside the topbar — the
 * 'tiny scrollable window' symptom on the topbar hover-popups.
 *
 * `overflow-x: clip` clips the same way for the user-visible
 * scrollbar but does NOT establish a scroll container on the other
 * axis, so `overflow-y: visible` stays in effect.
 */
describe('v0.10.42.1 — .topbar-v3 does not clip the .parent-popup vertically', () => {
  it('.topbar-v3 uses `overflow-x: clip` (not `hidden`) so the .parent-popup can extend below the topbar', () => {
    // The trap: a future agent copy-pastes `overflow-x: hidden` back in
    // (it's the more familiar / better-supported value) without
    // realizing it breaks the popup. We match the actual property
    // declaration (with the trailing semicolon) so the comment text
    // that mentions `overflow-x: hidden` in prose doesn't trip the
    // test. A real declaration has the semicolon; a comment mention
    // does not.
    expect(PAGE_TS, '.topbar-v3 must use overflow-x: clip (real declaration)').toMatch(/\.topbar-v3\s*\{[^}]*overflow-x:\s*clip;/);
    expect(PAGE_TS, '.topbar-v3 must NOT use overflow-x: hidden (clips the parent-popup vertically)').not.toMatch(/\.topbar-v3\s*\{[^}]*overflow-x:\s*hidden;/);
  });
});
