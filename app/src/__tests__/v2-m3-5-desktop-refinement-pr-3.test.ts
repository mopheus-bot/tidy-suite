/**
 * v2 M3.5 desktop-refinement, PR-3a (2026-08-21) — mobile menu
 * rebuild (hamburger trigger + expandable-category overlay).
 *
 * The current mobile UX (2026-08-21, v0.10.29) is a slide-in
 * drawer that takes the .parent-popup element of ONE parent
 * category at a time (tap Prospects → see Prospects subtabs; tap
 * Customers → see Customers subtabs). To access a different
 * category, the user has to close + tap a different parent tab.
 *
 * Per the author direction 2026-08-21 ("a nicely structured
 * mobile-only menu that allows access to all necessary pages"), the
 * new design replaces the slide-in drawer with a hamburger menu
 * that opens ONE overlay listing all 3 parent categories with
 * expandable <details> rows. Each category lists ALL its subtabs
 * in the expanded view. The avatar dropdown items (Profile / Org
 * settings / Billing / Help / Sign out) live at the bottom of the
 * menu in a separate section.
 *
 * PR-3a scope:
 *   - new module: src/lib/mobile-menu.ts (renderMobileMenu + renderMobileMenuScript)
 *   - new module: src/lib/mobile-menu.css (the CSS, exported as mobileMenuCss())
 *   - renderTopbarV3 gains a hamburger trigger button (CSS-hidden on desktop)
 *   - renderShell wires renderMobileMenu + renderMobileMenuScript alongside renderTopbarModals
 *   - page.ts @media (max-width: 768px) mobile drawer block REMOVED
 *   - page.ts mobile drawer JS IIFE REMOVED
 *
 * Each fix is locked in by source-read tests below. The behavior is
 * also worth exercising in vitest with a fake DB, but the canonical
 * mechanism on this repo is source-read tests (per the v2-m3-5
 * suite convention).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const PAGE_TS = readFileSync(
  join(import.meta.dirname, '..', 'lib', 'page.ts'),
  'utf8'
);
const MOBILE_MENU_TS_PATH = join(import.meta.dirname, '..', 'lib', 'mobile-menu.ts');
const MOBILE_MENU_TS_EXISTS = existsSync(MOBILE_MENU_TS_PATH);
const MOBILE_MENU_TS = MOBILE_MENU_TS_EXISTS
  ? readFileSync(MOBILE_MENU_TS_PATH, 'utf8')
  : '';

// =============================================================================
// §3.1 — Mobile menu trigger button (rendered inside .topbar-v3 .topbar-left)
// =============================================================================

describe('PR-3a find #1 — hamburger trigger button', () => {
  it('renderTopbarV3 HTML output includes a hamburger button (data-mobile-menu-trigger)', () => {
    // The trigger is a <button> with class "mobile-menu-trigger" +
    // data-mobile-menu-trigger + aria-controls + aria-expanded="false".
    // Hidden on desktop (display: none) via CSS; visible on mobile
    // (<=768px) via @media override.
    expect(PAGE_TS).toMatch(
      /<button\s+class="mobile-menu-trigger"[^>]*data-mobile-menu-trigger[^>]*>[\s\S]*?<\/button>/
    );
  });

  it('the hamburger button has the ARIA contract (aria-controls + aria-expanded)', () => {
    // The trigger references the overlay via aria-controls and
    // toggles aria-expanded as the menu opens/closes.
    expect(PAGE_TS).toMatch(
      /<button[^>]*class="mobile-menu-trigger"[^>]*aria-controls="mobileMenu"[^>]*aria-expanded="false"[^>]*>/
    );
  });

  it('the hamburger button has an aria-label "Open menu"', () => {
    expect(PAGE_TS).toMatch(
      /<button[^>]*class="mobile-menu-trigger"[^>]*aria-label="Open menu"[^>]*>/
    );
  });

  it('the hamburger button has 3 visual bars (the menu icon)', () => {
    // 3 <span class="mobile-menu-trigger-bar"> children. Each span
    // has aria-hidden="true" (decorative icon, screen-readers skip it).
    expect(PAGE_TS).toMatch(
      /<button[^>]*class="mobile-menu-trigger"[^>]*>[\s\S]*?<span class="mobile-menu-trigger-bar"[^>]*><\/span>[\s\S]*?<span class="mobile-menu-trigger-bar"[^>]*><\/span>[\s\S]*?<span class="mobile-menu-trigger-bar"[^>]*><\/span>[\s\S]*?<\/button>/
    );
  });
});

// =============================================================================
// §3.2 — Mobile menu overlay (the <aside> with expandable <details> rows)
// =============================================================================

describe('PR-3a find #2 — mobile-menu.ts module exists with the right exports', () => {
  it('src/lib/mobile-menu.ts exists', () => {
    expect(MOBILE_MENU_TS_EXISTS).toBe(true);
  });

  it('mobile-menu.ts exports renderMobileMenu (returns HTML string)', () => {
    expect(MOBILE_MENU_TS).toMatch(/export\s+function\s+renderMobileMenu\s*\(/);
  });

  it('mobile-menu.ts exports renderMobileMenuScript (returns JS IIFE string)', () => {
    expect(MOBILE_MENU_TS).toMatch(/export\s+function\s+renderMobileMenuScript\s*\(/);
  });

  it('mobile-menu.ts exports mobileMenuCss (returns CSS string)', () => {
    // CSS lives in a separate export so renderShell can inline it
    // the same way it inlines PAGE_CSS (per the existing pattern).
    expect(MOBILE_MENU_TS).toMatch(/export\s+function\s+mobileMenuCss\s*\(\s*\)\s*:\s*string/);
  });
});

describe('PR-3a find #2b — renderMobileMenu HTML shape', () => {
  it('returns an <aside role="dialog" id="mobileMenu">', () => {
    expect(MOBILE_MENU_TS).toMatch(
      /<aside[^>]*class="mobile-menu"[^>]*id="mobileMenu"[^>]*role="dialog"[^>]*aria-modal="true"/
    );
  });

  it('overlay has a head with a title + close button', () => {
    expect(MOBILE_MENU_TS).toMatch(/class="mobile-menu-head"[\s\S]*?class="mobile-menu-title"[\s\S]*?Menu[\s\S]*?class="mobile-menu-close"/);
  });

  it('overlay has a body section with the 3 expandable categories', () => {
    // Prospects + Customers + Team each get their own <details>.
    // Dashboard has no subtabs (it's the single destination /app).
    // The source file uses a .map() loop producing 3 <details>
    // blocks from a single template literal — verify the loop
    // structure + the section labels, not just a static count.
    // The labels use single quotes (TypeScript style).
    expect(MOBILE_MENU_TS).toMatch(/label:\s*['"]Prospects['"]/);
    expect(MOBILE_MENU_TS).toMatch(/label:\s*['"]Customers['"]/);
    expect(MOBILE_MENU_TS).toMatch(/label:\s*['"]Team['"]/);
    // And the loop produces a <details class="mobile-menu-section">
    expect(MOBILE_MENU_TS).toMatch(/['"]<details class="mobile-menu-section">['"]/);
  });

  it('the subtab rendering loop iterates PROSPECTS_SUBTABS and emits mobile-menu-subtab anchors', () => {
    // The .map over PROSPECTS_SUBTABS produces one anchor per subtab.
    // The subtab count in the rendered output = PROSPECTS_SUBTABS.length
    // (currently 9, locked in page.ts:9193). The runtime check is the
    // count; the source-read check is the loop structure.
    expect(MOBILE_MENU_TS).toMatch(/PROSPECTS_SUBTABS/);
    expect(MOBILE_MENU_TS).toMatch(/CUSTOMERS_SUBTABS/);
    expect(MOBILE_MENU_TS).toMatch(/TEAM_SUBTABS/);
    expect(MOBILE_MENU_TS).toMatch(
      /<a class="mobile-menu-subtab"\s+href="['"]\s*\+\s*\n?\s*escape\(st\.href\)/
    );
  });

  it('overlay has an account section with Profile / Org settings / Billing / Help / Sign out', () => {
    // These come from the avatar dropdown at page.ts:9443-9454
    // (Profile / Org settings / Billing / Import data / Help & feedback / Sign out).
    // Import data is intentionally NOT in the mobile menu (it lives
    // in the dashboard widget per the 2026-08-14 author direction
    // "Import always lives in the dashboard").
    expect(MOBILE_MENU_TS).toMatch(/class="mobile-menu-account"/);
    expect(MOBILE_MENU_TS).toMatch(/href="\/app\/profile"/);
    expect(MOBILE_MENU_TS).toMatch(/href="\/app\/org-settings"/);
    expect(MOBILE_MENU_TS).toMatch(/href="\/app\/billing"/);
    expect(MOBILE_MENU_TS).toMatch(/href="\/app\/concierge"/);
    expect(MOBILE_MENU_TS).toMatch(/data-action="sign-out"/);
  });

  it('account section Sign out button has the .mobile-menu-account-item.danger class', () => {
    // The Sign out button is built with template-literal concatenation
    // (button attrs span multiple string parts). Match the full
    // attribute sequence across the lines.
    expect(MOBILE_MENU_TS).toMatch(/data-action="sign-out"/);
    expect(MOBILE_MENU_TS).toMatch(/mobile-menu-account-item[^"']*danger/);
  });
});

// =============================================================================
// §3.3 — Mobile menu CSS (the slide-in animation + expandable markers)
// =============================================================================

describe('PR-3a find #3 — mobileMenuCss() CSS shape', () => {
  it('.mobile-menu has position: fixed; inset: 0; z-index: 250', () => {
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu\s*\{[^}]*?position:\s*fixed[^}]*?inset:\s*0/);
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu\s*\{[^}]*?z-index:\s*250/);
  });

  it('.mobile-menu.is-open has transform: translateX(0) (slides in from the left)', () => {
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu\.is-open\s*\{[^}]*?transform:\s*translateX\(0\)/);
  });

  it('.mobile-menu-section summary::after has content "+" (collapsed marker)', () => {
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu-section summary::after\s*\{[^}]*?content:\s*['"]\+['"]/);
  });

  it('.mobile-menu-section[open] summary::after has content "\u2212" (expanded marker)', () => {
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu-section\[open\]\s+summary::after\s*\{[^}]*?content:\s*['"]\\u2212['"]/);
  });

  it('.mobile-menu-body has overflow-y: auto + overscroll-behavior: contain (mobile scroll pattern)', () => {
    // Same pattern as the existing mobile drawer (page.ts:8503).
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu-body\s*\{[^}]*?overflow-y:\s*auto/);
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu-body\s*\{[^}]*?overscroll-behavior:\s*contain/);
  });

  it('.mobile-menu-subtab is a block link with the right tap target (44px min-height per WCAG AAA)', () => {
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu-subtab\s*\{[^}]*?min-height:\s*44px/);
  });

  it('.mobile-menu-trigger has display: none (desktop-hidden) and @media (max-width: 768px) override', () => {
    expect(MOBILE_MENU_TS).toMatch(/\.mobile-menu-trigger\s*\{[^}]*?display:\s*none/);
    expect(MOBILE_MENU_TS).toMatch(
      /@media\s*\(max-width:\s*768px\)\s*\{[^}]*?\.mobile-menu-trigger\s*\{[^}]*?display:\s*inline-flex/
    );
  });

  it('.parent-tabs is display: none on mobile (parent tabs hidden when hamburger takes over)', () => {
    // Per the plan §3.5 "the parent tabs are HIDDEN on mobile (display:
    // none at 768px), and the hamburger trigger opens the new menu".
    // The CSS rule lives inside the same @media (max-width: 768px)
    // block as .mobile-menu-trigger — verify both pieces together.
    expect(MOBILE_MENU_TS).toMatch(
      /@media\s*\(max-width:\s*768px\)[\s\S]*?\.parent-tabs\s*\{[^}]*?display:\s*none/
    );
  });
});

// =============================================================================
// §3.4 — Mobile menu JS (open / close / Esc / resize-to-desktop)
// =============================================================================

describe('PR-3a find #4 — renderMobileMenuScript() JS shape', () => {
  it('script IIFE wires the trigger click → open', () => {
    // The trigger is selected via document.querySelector then
    // wired to click → open (which adds the .is-open class).
    expect(MOBILE_MENU_TS).toMatch(/data-mobile-menu-trigger/);
    expect(MOBILE_MENU_TS).toMatch(/trigger\.addEventListener\(['"]click['"],\s*open\)/);
    expect(MOBILE_MENU_TS).toMatch(/menu\.classList\.add\(['"]is-open['"]\)/);
  });

  it('script IIFE wires Esc keydown → close', () => {
    // The Esc handler checks for the Escape key and calls closeFn().
    expect(MOBILE_MENU_TS).toMatch(
      /keydown['"][^,]*,\s*function[\s\S]*?Escape[\s\S]*?closeFn\(\);/
    );
  });

  it('script IIFE wires resize-from-mobile-to-desktop → close', () => {
    // matchMedia fires on every viewport change. When the viewport
    // grows wider than 768px while the menu is open, the menu
    // closes (the desktop topbar takes over).
    expect(MOBILE_MENU_TS).toMatch(
      /window\.matchMedia\(['"]\(max-width:\s*768px\)['"]\)[\s\S]*?!ev\.matches[\s\S]*?closeFn\(\);/
    );
  });

  it('script IIFE wires close button click → close', () => {
    // The close button is selected via [data-mobile-menu-close]
    // and wired to click → closeFn (which removes .is-open).
    expect(MOBILE_MENU_TS).toMatch(/data-mobile-menu-close/);
    expect(MOBILE_MENU_TS).toMatch(/close\.addEventListener\(['"]click['"],\s*closeFn\)/);
  });
});

// =============================================================================
// §3.5 — renderShell wires the new module (regression guards)
// =============================================================================

describe('PR-3a find #5 — renderShell wires renderMobileMenu + renderMobileMenuScript', () => {
  it('renderShell imports renderMobileMenu from ./mobile-menu', () => {
    expect(PAGE_TS).toMatch(/import\s*\{[^}]*renderMobileMenu[^}]*\}\s*from\s*['"]\.\/mobile-menu['"]/);
  });

  it('renderShell imports renderMobileMenuScript from ./mobile-menu', () => {
    expect(PAGE_TS).toMatch(/import\s*\{[^}]*renderMobileMenuScript[^}]*\}\s*from\s*['"]\.\/mobile-menu['"]/);
  });

  it('renderShell calls renderMobileMenu() in the signed-in branch', () => {
    expect(PAGE_TS).toMatch(/env\s*===\s*['"]signed-in['"]\s*\?\s*renderMobileMenu\(\)/);
  });

  it('renderShell calls renderMobileMenuScript() in the signed-in branch', () => {
    expect(PAGE_TS).toMatch(/env\s*===\s*['"]signed-in['"]\s*\?\s*renderMobileMenuScript\(\)/);
  });
});

// =============================================================================
// §3.6 — Old mobile drawer removed (regression guards)
// =============================================================================
//
// Per the plan §3.6, the old mobile drawer is REMOVED from page.ts:
//   1. The .parent-popup inside @media (max-width: 768px) block no longer
//      has `position: fixed` (the slide-in-from-left behavior is gone).
//   2. The IIFE that toggles .is-open on parent-tab clicks is REMOVED.
//   3. The @media (max-width: 768px) override that hides the desktop
//      parent-tab-wrap :hover popup is REPLACED by display: none on
//      .parent-tabs (the parent tabs are gone on mobile entirely).

describe('PR-3a find #6 — old mobile drawer is REMOVED from page.ts', () => {
  it('the .parent-popup inside @media (max-width: 768px) does NOT have position: fixed anymore', () => {
    // The OLD drawer (page.ts:8491) had:
    //   @media (max-width: 768px) {
    //     .parent-popup { position: fixed; ... }
    //   }
    // After PR-3a, the .parent-popup is desktop-only. The mobile
    // drawer styles are GONE.
    const mobileParentPopup = PAGE_TS.match(
      /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.parent-popup\s*\{([\s\S]*?)\}/
    );
    if (mobileParentPopup) {
      // If there's any 768px block containing .parent-popup, it
      // must NOT have position: fixed (the slide-in-from-left).
      expect(mobileParentPopup[1]).not.toMatch(/position:\s*fixed/);
    }
    // Either no mobile .parent-popup block at all, or it exists
    // without position: fixed. Both are acceptable.
  });

  it('the mobile drawer JS IIFE (toggle .is-open on parent-tab clicks) is REMOVED', () => {
    // The old IIFE (page.ts:10178-10258) did:
    //   var parentTriggers = document.querySelectorAll('[data-parent-tab]');
    //   parentTriggers.forEach(function (trigger) {
    //     trigger.addEventListener('click', function (ev) {
    //       if (!isMobile()) return;
    //       ...
    //       popup.classList.add('is-open');
    // The closed-session IIFE pattern is gone.
    expect(PAGE_TS).not.toMatch(/isMobile\(\)[\s\S]{0,300}parent-popup[\s\S]{0,200}\.classList\.add\(\s*['"]is-open['"]\s*\)/);
  });

  it('the mobile drawer JS IIFE backdrop cleanup is REMOVED', () => {
    // The old IIFE had an mql change handler that called
    // p.classList.remove('is-open') + backdrop.hidden = true on
    // resize-to-desktop. This is gone (the new menu has its own
    // resize handler in mobile-menu.ts).
    const isOpenCleanup = PAGE_TS.match(/mql[\s\S]{0,200}parent-popup\.is-open[\s\S]{0,200}classList\.remove\(\s*['"]is-open['"]\s*\)/);
    expect(isOpenCleanup).toBeNull();
  });
});

// =============================================================================
// §3.7 — renderTopbarV3 wires the hamburger trigger (regression guards)
// =============================================================================

describe('PR-3a find #7 — renderTopbarV3 returns a hamburger trigger', () => {
  it('renderTopbarV3 HTML includes <button class="mobile-menu-trigger" ... data-mobile-menu-trigger', () => {
    // The trigger is rendered as the LAST child of .topbar-left,
    // after the parent tabs. CSS hides it on desktop (display: none)
    // and shows it on mobile (display: inline-flex at <=768px).
    expect(PAGE_TS).toMatch(/<button[^>]*class="mobile-menu-trigger"[^>]*data-mobile-menu-trigger/);
  });

  it('renderTopbarV3 still includes the parent-tabs nav (desktop nav stays)', () => {
    // The desktop nav (4 parent tabs + hover-popup) stays. Only
    // the parent-tab CSS at <=768px is replaced (display: none).
    expect(PAGE_TS).toMatch(/<nav[^>]*class="parent-tabs"[^>]*data-parent-tabs>\$\{parentTabsHtml\}<\/nav>/);
  });
});
