/**
 * v2 M3.5 desktop-refinement, PR-3a (2026-08-21) — Mobile menu
 * rebuild.
 *
 * The 2026-08-14 V3 topbar (PR-A) shipped a "slide-in drawer" UX
 * for mobile (<768px): tapping a parent tab opened a left-edge
 * drawer showing that one parent's subtabs. To see a different
 * category, the user had to close + tap a different parent tab.
 * Per the author direction 2026-08-21 ("a nicely structured mobile-
 * only menu that allows access to all necessary pages"), this
 * module replaces that single-category drawer with a hamburger
 * menu that opens ONE overlay listing all 3 parent categories
 * with expandable <details> rows. Each category lists ALL its
 * subtabs in the expanded view, so the user can reach any page
 * from a single tap.
 *
 * Three exports:
 *   - renderMobileMenu()     → HTML string for the <aside> overlay
 *   - renderMobileMenuScript() → JS IIFE for open/close/Esc/resize
 *   - mobileMenuCss()          → CSS string inlined by renderShell
 *
 * The CSS follows the same pattern as PAGE_CSS in lib/page.ts:
 * a single exported string that renderShell appends inside the
 * page-level <style> block. This keeps the CSS discoverable in
 * the same file as the HTML it styles.
 *
 * The subtabs come from the canonical PROSPECTS_SUBTABS /
 * CUSTOMERS_SUBTABS / TEAM_SUBTABS arrays in lib/page.ts (the
 * same arrays the desktop hover-popup uses). Single source of
 * truth — when a subtab is added/removed/renamed in page.ts, the
 * mobile menu updates automatically with no extra work here.
 *
 * Playbook-relocation (2026-08-24) — added a top-level
 * "Getting Started" link ABOVE the 3 expandable category
 * sections. The new /app/getting-started tab is hover-popup-less
 * on desktop (single destination) and the user explicitly
 * asked for it to be reachable from the mobile menu. The
 * link uses the same .mobile-menu-account-item visual language
 * (font, padding, hover) so it reads as a peer of the account
 * links at the bottom, but sits at the TOP of the menu so it's
 * the first thing the user sees when the menu opens.
 */

import {
  PROSPECTS_SUBTABS,
  CUSTOMERS_SUBTABS,
  TEAM_SUBTABS,
  escape,
  type SubtabItem,
} from './page';

/**
 * Render the <aside class="mobile-menu"> overlay HTML.
 *
 * Structure:
 *   <aside class="mobile-menu" id="mobileMenu" role="dialog" hidden ...>
 *     <div class="mobile-menu-head">
 *       <div class="mobile-menu-title">Menu</div>
 *       <button class="mobile-menu-close" data-mobile-menu-close>×</button>
 *     </div>
 *     <nav class="mobile-menu-body">
 *       <details class="mobile-menu-section">Prospects (9 subtabs)</details>
 *       <details class="mobile-menu-section">Customers (7 subtabs)</details>
 *       <details class="mobile-menu-section">Team (7 subtabs)</details>
 *     </nav>
 *     <div class="mobile-menu-account">
 *       Profile / Org settings / Billing / Help & feedback / Sign out
 *     </div>
 *   </aside>
 */
export function renderMobileMenu(): string {
  const sections: Array<{ label: string; subtabs: SubtabItem[] }> = [
    { label: 'Prospects', subtabs: PROSPECTS_SUBTABS },
    { label: 'Customers', subtabs: CUSTOMERS_SUBTABS },
    { label: 'Team',      subtabs: TEAM_SUBTABS },
  ];

  const sectionsHtml = sections.map(({ label, subtabs }) => {
    const subtabsHtml = subtabs
      .map(
        (st) =>
          '<a class="mobile-menu-subtab" href="' +
          escape(st.href) +
          '">' +
          escape(st.label) +
          '</a>'
      )
      .join('');
    return (
      '<details class="mobile-menu-section">' +
      '<summary class="mobile-menu-section-label">' +
      escape(label) +
      '</summary>' +
      '<div class="mobile-menu-section-items">' +
      subtabsHtml +
      '</div>' +
      '</details>'
    );
  }).join('');

  // Playbook-relocation (2026-08-24) — top-level "Getting Started"
  // link. Uses the same .mobile-menu-account-item visual as the
  // account links at the bottom so it reads as a peer, but the
  // .top-level modifier bumps the font weight + letter-spacing to
  // match the .mobile-menu-section-label visual so the user
  // understands it sits between "the menu header" and "the
  // categories". Always rendered (not gated on tier).
  const topLevelHtml =
    '<a class="mobile-menu-account-item top-level" href="/app/getting-started">' +
    '<span class="mobile-menu-section-label">Getting Started</span>' +
    '</a>';

  // Account section — mirrors the avatar dropdown (page.ts:9443-9454)
  // but drops "Import data" because per the 2026-08-14 user
  // direction, Import always lives in the dashboard widget (the
  // avatar dropdown's Import link is kept for desktop, removed
  // here on mobile to keep the menu focused on the operator's
  // daily surfaces).
  const accountHtml =
    '<div class="mobile-menu-account">' +
    '<a class="mobile-menu-account-item" href="/app/profile">Profile</a>' +
    '<a class="mobile-menu-account-item" href="/app/org-settings">Org settings</a>' +
    '<a class="mobile-menu-account-item" href="/app/billing">Billing</a>' +
    '<a class="mobile-menu-account-item" href="/app/concierge">Help & feedback</a>' +
    '<button class="mobile-menu-account-item danger" type="button" data-action="sign-out">Sign out</button>' +
    '</div>';

  return (
    '<aside class="mobile-menu" id="mobileMenu" role="dialog" aria-modal="true" aria-label="Main menu" hidden data-mobile-menu>' +
    '<div class="mobile-menu-head">' +
    '<div class="mobile-menu-title">Menu</div>' +
    '<button class="mobile-menu-close" type="button" aria-label="Close menu" data-mobile-menu-close>×</button>' +
    '</div>' +
    '<nav class="mobile-menu-body" aria-label="Main menu sections">' +
    topLevelHtml +
    sectionsHtml +
    '</nav>' +
    accountHtml +
    '</aside>'
  );
}

/**
 * Render the <script> that wires the hamburger trigger + close
 * button + Esc keydown + resize-from-mobile-to-desktop.
 *
 * The IIFE is intentionally defensive — every selector is null-
 * checked, every event handler is wrapped so the script can run
 * on any page even if the trigger / menu / close button are
 * missing (e.g. on the signed-out shell, where no menu exists).
 */
export function renderMobileMenuScript(): string {
  return `<script>
  (function () {
    var trigger = document.querySelector('[data-mobile-menu-trigger]');
    var menu    = document.querySelector('[data-mobile-menu]');
    var close   = document.querySelector('[data-mobile-menu-close]');
    if (!trigger || !menu) return;

    function open() {
      menu.hidden = false;
      // requestAnimationFrame so the transition fires AFTER
      // 'hidden = false' removes the [hidden] attribute (which
      // sets display: none). Without the rAF, the browser may
      // skip the transition entirely on the first paint.
      requestAnimationFrame(function () { menu.classList.add('is-open'); });
      trigger.setAttribute('aria-expanded', 'true');
      // Close any open desktop hover-popup (if the user happens
      // to be on a wider viewport that briefly had one open).
      document.querySelectorAll('.parent-popup.is-open').forEach(function (p) {
        p.classList.remove('is-open');
      });
    }
    function closeFn() {
      menu.classList.remove('is-open');
      // Wait for the transition (220ms) before re-hiding, so the
      // slide-out animation has time to play.
      setTimeout(function () {
        // Guard: only re-hide if the menu is STILL closed (the
        // user might have reopened it during the transition).
        if (!menu.classList.contains('is-open')) menu.hidden = true;
      }, 240);
      trigger.setAttribute('aria-expanded', 'false');
    }

    trigger.addEventListener('click', open);
    if (close) close.addEventListener('click', closeFn);
    // Esc closes the menu when it's open.
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !menu.hidden && menu.classList.contains('is-open')) {
        closeFn();
      }
    });
    // Resize from mobile to desktop while the menu is open:
    // close the menu. matchMedia fires on every viewport change,
    // not just the initial bind. The desktop topbar (4 parent
    // tabs + hover-popup) takes over for nav on wider viewports.
    if (window.matchMedia) {
      var mql = window.matchMedia('(max-width: 768px)');
      var handleMq = function (ev) {
        // ev.matches = true → viewport <=768px (mobile).
        // ev.matches = false → viewport > 768px (desktop); close
        // any open menu state.
        if (!ev.matches) closeFn();
      };
      // Safari < 14 used addListener; modern browsers use
      // addEventListener. Both are safe to call — the deprecated
      // one throws on Safari 14+.
      if (mql.addEventListener) mql.addEventListener('change', handleMq);
      else if (mql.addListener) mql.addListener(handleMq);
    }
  })();
  </script>`;
}

/**
 * The CSS for the mobile menu + the hamburger trigger.
 *
 * Two layout zones:
 *   - Desktop (default): .mobile-menu-trigger is `display: none`
 *     (the parent-tabs nav + hover-popup is the navigation).
 *   - Mobile (<=768px): .parent-tabs is `display: none` (parent
 *     tabs gone — the hamburger trigger is the only nav entry).
 *     The .mobile-menu-trigger becomes `display: inline-flex`.
 *     Tapping it opens the .mobile-menu overlay.
 *
 * The slide-in animation matches the existing mobile drawer
 * (page.ts:8491-8567 was the v0.7.8 reference; PR-3a replaces it
 * with this new overlay).
 */
export function mobileMenuCss(): string {
  return `
/* ============================================================================
   v2 M3.5 desktop-refinement, PR-3a (2026-08-21) — Mobile menu.
   Replaces the v0.7.8 slide-in drawer with a hamburger-triggered
   overlay listing all 3 parent categories with expandable <details>
   rows + an account section at the bottom. Desktop layout unchanged.
   ============================================================================ */

/* --- Hamburger trigger (topbar) --- */
.mobile-menu-trigger {
  display: none;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--paper, #F5EFE6);
  cursor: pointer;
  margin-left: auto;
  flex-shrink: 0;
  transition: background 150ms ease;
}
.mobile-menu-trigger:hover,
.mobile-menu-trigger:focus-visible {
  background: rgba(255, 255, 255, 0.12);
  outline: none;
}
.mobile-menu-trigger-bar {
  display: block;
  width: 22px;
  height: 2px;
  background: currentColor;
  border-radius: 1px;
  margin: 3px 0;
}

/* --- Overlay (the <aside>) --- */
.mobile-menu {
  position: fixed;
  inset: 0;
  z-index: 250;
  background: var(--cream-1, var(--paper, #F5EFE6));
  color: var(--ink, #241538);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transform: translateX(-100%);
  transition: transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.mobile-menu.is-open {
  transform: translateX(0);
}
.mobile-menu-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--rule, rgba(0, 0, 0, 0.10));
  background: rgba(36, 21, 56, 0.04);
}
.mobile-menu-title {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ink, #241538);
}
.mobile-menu-close {
  background: transparent;
  border: 0;
  width: 36px;
  height: 36px;
  border-radius: 6px;
  font-size: 24px;
  line-height: 1;
  color: var(--ink, #241538);
  cursor: pointer;
}
.mobile-menu-close:hover,
.mobile-menu-close:focus-visible {
  background: rgba(0, 0, 0, 0.08);
  outline: none;
}
.mobile-menu-body {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 0;
}

/* --- Expandable <details> sections --- */
.mobile-menu-section {
  border-bottom: 1px solid var(--rule, rgba(0, 0, 0, 0.08));
}
.mobile-menu-section:last-child { border-bottom: 0; }
.mobile-menu-section summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 20px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--ink, #241538);
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.mobile-menu-section summary::-webkit-details-marker { display: none; }
.mobile-menu-section summary::after {
  content: '+';
  font-size: 22px;
  color: var(--ink-muted, #4a4458);
  transition: transform 200ms ease;
  line-height: 1;
  width: 22px;
  text-align: center;
}
.mobile-menu-section[open] summary::after {
  content: '\u2212';
}
.mobile-menu-section summary:hover {
  background: rgba(0, 0, 0, 0.04);
}
.mobile-menu-section-items { padding: 0 0 8px; }
.mobile-menu-subtab {
  display: block;
  padding: 12px 20px 12px 32px;
  color: var(--ink, #241538);
  text-decoration: none;
  font-size: 15px;
  border-left: 3px solid transparent;
  min-height: 44px;
  transition: background 100ms ease;
}
.mobile-menu-subtab:hover,
.mobile-menu-subtab:focus-visible {
  background: color-mix(in srgb, var(--primary, #663399) 8%, transparent);
  outline: none;
}
.mobile-menu-subtab.active {
  color: var(--ink, #241538);
  font-weight: 600;
  background: color-mix(in srgb, var(--primary, #663399) 10%, transparent);
  border-left-color: var(--primary, #663399);
}

/* --- Account section (bottom of the overlay) --- */
.mobile-menu-account {
  border-top: 1px solid var(--rule, rgba(0, 0, 0, 0.10));
  padding: 8px 0;
  background: rgba(0, 0, 0, 0.02);
}
.mobile-menu-account-item {
  display: block;
  width: 100%;
  text-align: left;
  padding: 14px 20px;
  background: transparent;
  border: 0;
  color: var(--ink, #241538);
  font-size: 15px;
  font-family: inherit;
  cursor: pointer;
  text-decoration: none;
  min-height: 44px;
}
.mobile-menu-account-item:hover,
.mobile-menu-account-item:focus-visible {
  background: rgba(0, 0, 0, 0.06);
  outline: none;
}
.mobile-menu-account-item.danger { color: var(--danger, #C75A3C); }
.mobile-menu-account-item.danger:hover {
  background: rgba(199, 90, 60, 0.12);
}
/* Playbook-relocation (2026-08-24) — the top-level "Getting
   Started" link uses the account-item visual but bumps the
   font weight + letter-spacing to match the .mobile-menu-
   section-label so the user reads it as a peer of the category
   sections. Renders above the 3 expandable categories. */
.mobile-menu-account-item.top-level {
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  font-size: 11px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  color: #4a4458;
  padding: 10px 20px 6px;
  border-bottom: 1px solid color-mix(in srgb, var(--primary, #663399) 20%, transparent);
}
.mobile-menu-account-item.top-level:hover,
.mobile-menu-account-item.top-level:focus-visible {
  background: color-mix(in srgb, var(--primary, #663399) 8%, transparent);
  color: var(--ink, #241538);
}

/* --- Mobile breakpoint: trigger becomes visible, parent tabs hidden --- */
@media (max-width: 768px) {
  .mobile-menu-trigger { display: inline-flex; }
  .parent-tabs { display: none; }
  /* The .parent-popup is desktop-only (hover-triggered). The
   * mobile drawer styles that used to live here were REMOVED
   * in PR-3a — the mobile menu is now the only mobile nav surface. */
}

@media (prefers-reduced-motion: reduce) {
  .mobile-menu { transition: none; }
  .mobile-menu-section summary::after { transition: none; }
}
`;
}
