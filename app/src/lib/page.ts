/**
 * Shared HTML page helpers for the SaaS app.
 *
 * All /app/* pages use the same dark-mode, earth-tone aesthetic (deep ink +
 * cream + terracotta + amber). This module exports:
 *
 *   PAGE_CSS        — the full stylesheet (topbar, cards, fields, tables,
 *                       buttons, errors, etc.)
 *   escape()        — HTML-escape a string for safe interpolation
 *   renderShell()   — wrap a page body in the standard <html><head>... shell
 *   renderTrialBanner() — the trial-countdown strip shown on /app pages
 *
 * Pages build the body string themselves and call renderShell.
 */
import type { SessionUser, TrialState } from './auth-middleware';

export type { SessionUser, TrialState };

import { entityPopupCss } from './entity-popup';
import { renderOrgPickerDialog, orgPickerScript, orgPickerCss, type OrgPickerRow } from './org-picker';
import { renderAppFooter, appFooterCss } from './app-footer';
// v2 M2+ H5.7.3 (2026-08-17) — the topbar pill IIFE is
// extracted to lib/realtime-client.ts: `topbarPillScript()`.
// Shared by renderShell (office) + the customer portal +
// the SP portal (which also goes through renderShell).
import { topbarPillScript, renderTopbarPill } from './realtime-client';
// v2 M2+ H9.3 (2026-08-18) — the notification bell. The
// HTML is rendered by renderNotificationBell() (called
// inline in renderTopbarV3). The IIFE is in
// notificationBellScript() (rendered at the bottom of
// the body, same as topbarPillScript()).
import { renderNotificationBell, notificationBellScript } from './notifications-client';
// v0.10.30 (2026-08-21, PR-3a desktop-refinement) — Mobile menu
// rebuild. Replaces the v0.7.8 slide-in drawer with a hamburger-
// triggered overlay listing all 3 parent categories with
// expandable <details> rows + an account section at the bottom.
import { renderMobileMenu, renderMobileMenuScript, mobileMenuCss } from './mobile-menu';
// v4.1 PR-C (PRICING-V4.md §11, 2026-08-21) — the upgrade-prompt
// modal. Replaces the 422 hard-fail with a graceful upgrade modal
// when an operator tries to add a teammate past their tier cap.
// 5 call sites per the spec §11.2 (Solo→Pro, Pro→Business,
// Business→Corporate, Corporate overage, Free→Solo/Pro).
import {
  renderUpgradePromptModal,
  upgradePromptModalScript,
  renderUpgradePromptStyles,
} from './upgrade-prompt-modal';
// v4.1 PR-C (PRICING-V4.md §10, locked 2026-08-21) — the free
// migration carousel. The carousel lives in app/public/pricing.html
// (served by Cloudflare Pages for the /pricing URL); that static
// file inlines the carousel HTML + CSS + JS from lib/pricing-carousel.ts
// directly so the marketing surface has a single source of truth.
//
// renderShell does NOT mount the carousel. The Worker is the app
// surface (env: signed-in / signed-out for auth), not the marketing
// surface; showing a "Free migration from BookingKoala" carousel on
// /app/* pages is a confusing CTA on the signed-in dashboard, and
// caused the v0.10.41 renderShell bug where the carousel's raw CSS
// + JS were dumped into the body as visible text (no <style>/<script>
// wrappers around renderPricingCarouselStyles() / renderPricingCarouselScript()).
// The helpers in lib/pricing-carousel.ts stay exported so the static
// pricing.html can keep using them as the single source of truth.
// v2 M2+ H0 (RBAC refactor, 2026-08-15) — the role chip + capability
// matrix modal need the CAPABILITY_MATRIX as a static lookup. The
// matrix is the build-time source of truth (no DB calls, no runtime
// computation). Imported at SSR time; the rendered HTML is inlined
// into the page.
import { CAPABILITY_MATRIX, type Capability } from './permissions';

export const PAGE_CSS = `
:root {
  --ink: #241538;
  --ink-2: #2e1a45;
  --ink-3: #38234f;
  --paper: #F5EFE6;
  --paper-2: #D4CABA;
  --paper-3: #9A8E80;
  /* Primary: RebeccaPurple. The brand accent for buttons, links, focus,
     active states, badges, and the brand mark. Was terracotta (#E07856)
     in v0.6/v0.7; switched 2026-08-07 to a richer purple that pairs
     better with amber. */
  --primary: #663399;
  --primary-deep: #4F2670;
  --primary-glow: rgba(102, 51, 153, 0.12);
  /* Text/icon color for content placed on top of --primary. 8.41:1
     contrast on --primary (AAA). Was #F5EFE6 (cream) pre-v0.10;
     the user (2026-08-12, polish pass) said "text needs to be white
     on those dark purple buttons" — white reads as crisper against
     the dark purple than cream does, and matches the "lifted
     glass marble" feel of the v0.10 button system. The cream token
     is still around for any place that needs the warmer tone, but
     no v0.10 surface uses it. */
  --on-primary: #FFFFFF;
  /* v0.9: surface wash. The lavender that shows up in the dashboard
     module-card hover glow (rgba(167, 139, 250, 0.4)) gets brought up
     to the page level — a soft top-center wash + a secondary top-right
     wash, layered over the dark purple --ink. See the body rule below. */
  --primary-shine: rgba(167, 139, 250, 0.14);
  --primary-shine-2: rgba(196, 132, 252, 0.08);
  /* v0.9: spot-color yellow, distinct from --amber which keeps the
     existing warm voice. Reserved for the brand mark (when the logo
     decision lands), important CTAs, the module-card hover highlight.
     Currently unused in code — see DESIGN.md §5.1. */
  --accent-yellow: #E8B847;
  /* Backwards-compatible aliases. Renamed to --primary/-deep in v0.8; the
     old --terra/-deep still resolves so the rest of the stylesheet works
     unchanged while we migrate callers. */
  --terra: var(--primary);
  --terra-deep: var(--primary-deep);
  /* v0.9: amber brightens from #D4A055 to #E8B847 so the secondary
     accent doesn't get swallowed by the new dark-purple background.
     Pairs warmer with the cream cards too. */
  --amber: #E8B847;
  --rule: rgba(245, 239, 230, 0.12);
  --rule-strong: rgba(245, 239, 230, 0.22);
  --success: #6B9E6E;
  --danger: #C75A3C;
  --warn: #E8B847;

  /* Accessible text colors (v0.9.2). The brand colors above fail
     WCAG AA when used as text on paper (amber 1.61:1, success 2.73:1,
     danger 3.71:1). These darker variants are for TEXT use only —
     backgrounds, fills, and decorative borders keep the brand colors.
     Computed contrast ratios on --paper (#F5EFE6):
       --text-muted:    6.10:1  (AA + AAA-large)
       --text-amber:    5.55:1  (AA)
       --text-success:  5.87:1  (AA)
       --text-danger:   6.53:1  (AA) */
  --text-muted:   #5E5469;
  --text-amber:   #7A5C0F;
  --text-success: #3D6440;
  --text-danger:  #8E3A24;

  /* Focus ring color. Used by :focus-visible. Higher contrast than
     the global outline so keyboard navigation is unambiguous. */
  --focus-ring: #1A0F26;
  --focus-ring-offset: 2px;

  /* ===== v0.10 button + input system (locked 2026-08-12) =====
     The headline system: pill, glassy, slight extrusion, glow.
     Four button variants (cta / primary / secondary / alternate),
     one input recipe that works on both dark and cream surfaces.
     See .btn-* rules below and lib/buttons.ts / lib/forms.ts. */
  /* Lighter purple — the secondary variant. Pairs with --primary
     (#663399) for "primary action" vs "secondary action" contrast.
     ~60% lightness match, hand-picked 2026-08-12. */
  --primary-soft: #8a5cc4;
  --primary-soft-deep: #7146A8;
  /* Full pill radius. Use this everywhere; the only square corners
     in the system should be on bento cards, layout containers,
     and table rows. */
  --btn-radius: 9999px;
  /* Per-variant outer glow. The default is "calm" (small radius,
     mid alpha); hover brightens the radius. The glow color is the
     variant's accent — amber for cta, primary purple for primary,
     lavender for secondary, cream for alternate. */
  --btn-cta-glow: rgba(232, 184, 71, 0.32);
  --btn-primary-glow: rgba(102, 51, 153, 0.28);
  --btn-secondary-glow: rgba(167, 139, 250, 0.35);
  --btn-alternate-glow: rgba(245, 239, 230, 0.18);
  /* Input pill — translucent white surface that picks up the
     background color underneath. The cream cards and the dark
     page both work because the input is "lifted" off whatever
     it's on. The focus state always picks up a 3px purple ring,
     consistent with the global search widget. */
  --input-pill-bg: rgba(255, 255, 255, 0.75);
  --input-pill-border: rgba(0, 0, 0, 0.10);
  --input-pill-focus: #5a2ca0;
  --input-pill-focus-ring: rgba(102, 51, 153, 0.55);
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  font-size: 16px;
  line-height: 1.6;
  color: var(--paper);
  background:
    /* v0.9: lavender wash, top-center, soft falloff. */
    radial-gradient(ellipse 80% 50% at 50% -10%,
      var(--primary-shine), transparent 60%),
    /* v0.9: secondary wash, top-right, more diffuse. */
    radial-gradient(ellipse 60% 50% at 85% 0%,
      var(--primary-shine-2), transparent 60%),
    /* v0.9: base — dark indigo-purple, not a flat fill. */
    var(--ink);
  /* v0.9: 1px inner top highlight. Gives the top edge a subtle "rim"
     so the page doesn't read as an infinite void of purple. The wash
     gradients fade above 0%, so the rim sits in the lit area. */
  border-top: 1px solid rgba(167, 139, 250, 0.10);
  min-height: 100vh;
}
h1, h2, h3, h4 {
  font-family: 'Fraunces', Georgia, 'Times New Roman', serif;
  font-weight: 500;
  letter-spacing: -0.02em;
  line-height: 1.05;
  margin: 0;
  color: var(--paper);
}
.eyebrow {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--amber);
}
.mono { font-family: ui-monospace, 'JetBrains Mono', monospace; }

a { color: var(--terra); text-decoration: none; }
a:hover { color: var(--terra-deep); }
:focus-visible {
  /* High-contrast focus ring: dark purple outline + cream offset +
     softer purple glow. Two-tone so the focus state is unambiguous
     against any background (paper or dark). */
  outline: 3px solid var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
  box-shadow: 0 0 0 5px color-mix(in srgb, var(--primary) 35%, transparent);
  border-radius: 4px;
}

/* Visually hidden but available to screen readers. Used for table
   column labels where the column has no visible header text. */
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* Topbar — v0.11.5 (2026-08-24) CHANGED sticky → fixed. The user
   reported the sticky behavior was visible during scroll (the
   topbar would briefly hide behind the browser UI on mobile
   Safari when the address bar showed/hid, and the skip link
   position-absolute top:-100px artifact leaked onto the page
   when scrolled). Fixed positioning removes both: the topbar is
   locked to the viewport top, never moves, and the skip link's
   new "visually hidden until focused" pattern (see .skip-link)
   doesn't depend on the topbar's scroll behavior. The body has
   padding-top: 64px to offset the fixed topbar (renderShell
   sets this on the <body> via inline style when env ===
   'signed-in' so the trial banner + page content start below
   the topbar). */
.topbar {
  display: flex; align-items: center; justify-content: space-between;
  min-height: 64px;
  padding: 12px 32px;
  border-bottom: 1px solid var(--rule);
  position: fixed; top: 0; left: 0; right: 0; z-index: 10;
  background: rgba(36, 21, 56, 0.85);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.brand {
  display: inline-flex; align-items: baseline; gap: 0;
  font-family: 'Outfit', 'Inter', system-ui, -apple-system, sans-serif;
  font-size: 20px; font-weight: 700; letter-spacing: 0.01em;
  color: var(--amber); text-decoration: none;
  position: relative; top: 1px;
}
.brand-mark {
  display: inline-block;
  color: var(--amber);
  font-family: 'Outfit', 'Inter', system-ui, -apple-system, sans-serif;
  font-weight: 800;
  font-size: 20px;
  line-height: 1;
  background: transparent;
  width: auto; height: auto; border-radius: 0;
  letter-spacing: 0.01em;
}
.brand-mark .char,
.brand-wordmark .char {
  display: inline-block;
  opacity: 0;
  transform: translateY(8px) scale(0.9);
  filter: blur(2.5px);
  animation: brandBrush 0.9s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}
.brand-mark .char { animation-delay: 0.05s; }
.brand-wordmark { display: inline-block; color: var(--amber); font-family: 'Outfit', 'Inter', system-ui, sans-serif; font-weight: 700; font-size: 20px; line-height: 1; letter-spacing: 0.01em; }
.brand-wordmark .char:nth-child(1) { animation-delay: 0.18s; }
.brand-wordmark .char:nth-child(2) { animation-delay: 0.28s; }
.brand-wordmark .char:nth-child(3) { animation-delay: 0.38s; }
.brand-wordmark .char:nth-child(4) { animation-delay: 0.48s; }
.brand-wordmark .char:nth-child(5) { animation-delay: 0.58s; }
@keyframes brandBrush {
  0%   { opacity: 0; transform: translateY(8px) scale(0.9); filter: blur(2.5px); }
  100% { opacity: 1; transform: translateY(0)   scale(1);   filter: blur(0); }
}
@media (prefers-reduced-motion: reduce) {
  .brand-mark .char, .brand-wordmark .char {
    animation: none; opacity: 1; transform: none; filter: none;
  }
}

/* Skip link — keyboard-only escape hatch past the topbar + greeting.
   Hidden by default, revealed on focus. WCAG 2.4.1 (Bypass Blocks).
   v0.11.5 (2026-08-24) — replaced the legacy position-absolute
   top:-100px pattern (which leaks onto the page when the user
   scrolls and reveals the offscreen area, AND conflicts with the
   new fixed topbar since top:12px on focus would land inside
   the topbar's z-stack) with the modern "visually hidden until
   focused" pattern: 1x1 clipped rectangle by default, becomes a
   fixed-positioned overlay at top:12px left:12px on focus with
   z-index 10000 (above the fixed topbar's z-index: 10). Works
   the same on Chrome + Safari + Firefox. */
.skip-link {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
  background: var(--ink);
  color: var(--paper);
  font-family: 'Inter', system-ui, sans-serif;
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0,0,0,0.4);
}
.skip-link:focus,
.skip-link:focus-visible {
  position: fixed;
  top: 12px;
  left: 12px;
  width: auto;
  height: auto;
  padding: 12px 18px;
  margin: 0;
  overflow: visible;
  clip: auto;
  white-space: normal;
  z-index: 10000;
}
/* Topnav — segmented control (4 high-level sections).
 *
 * v0.7.8 (2026-08-14): the V2 segmented control + sub-nav pill
 * bar + hamburger menu were all replaced by the V3 topbar (parent
 * tabs + hover-popup + avatar dropdown + mobile drawer) in PR-A
 * (2026-08-14). The CSS for the V2 nav was kept around as dead
 * code per the §14.2 follow-up note. Removed in v0.7.8.
 *
 * The V3 topbar styles live further down in this file under the
 * "IA-V3 (2026-08-14) — V3 Topnav" section. The mobile drawer
 * styles for the V3 parent tabs live in the @media (max-width:
 * 768px) block at the top of that section. */

/* btn-amber — the global primary CTA. Was previously defined only
   on /app/team, which meant every other page (schedule-new,
   timesheet Apply, profile Create, etc.) rendered the button
   unstyled. The single source of truth lives here now. */
.btn-amber {
  display: inline-flex; align-items: center; justify-content: center;
  gap: 8px;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, #E8B847 85%, transparent) 0%,
    color-mix(in srgb, #E8B847 65%, transparent) 100%
  );
  color: var(--ink);
  border: 1px solid color-mix(in srgb, #E8B847 60%, transparent);
  border-radius: 14px;
  padding: 10px 22px;
  font-weight: 600; font-size: 15px;
  font-family: inherit;
  cursor: pointer;
  text-decoration: none;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.25),
    inset 0 -1px 0 rgba(0, 0, 0, 0.15),
    0 8px 20px rgba(0, 0, 0, 0.3),
    0 2px 4px rgba(0, 0, 0, 0.18);
  backdrop-filter: blur(12px) saturate(140%);
  -webkit-backdrop-filter: blur(12px) saturate(140%);
  text-shadow: 0 1px 2px rgba(255, 255, 255, 0.15);
  transition: transform 200ms ease, box-shadow 200ms ease, background 200ms ease;
}
.btn-amber:hover {
  transform: translateY(-1px);
  background: linear-gradient(
    180deg,
    color-mix(in srgb, #E8B847 95%, transparent) 0%,
    color-mix(in srgb, #E8B847 75%, transparent) 100%
  );
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.32),
    inset 0 -1px 0 rgba(0, 0, 0, 0.18),
    0 10px 24px rgba(0, 0, 0, 0.36),
    0 3px 6px rgba(0, 0, 0, 0.22);
}
.btn-amber:active { transform: translateY(0); }
.btn-amber:disabled {
  opacity: 0.55;
  cursor: not-allowed;
  transform: none;
}
.btn-amber:focus-visible {
  outline: 2px solid color-mix(in srgb, #E8B847 90%, transparent);
  outline-offset: 3px;
}

/* v0.10.28 (2026-08-21) — last-resort horizontal-scroll guard.
 * Some pages (the bid builder 2-col grid, the schedule 7-day
 * column grid, the aging-buckets 3-col grid) can produce
 * horizontal overflow at narrow viewports during animations
 * or before their @media (max-width: 920px) fallback fires at
 * the 880px seam. body overflow-x: hidden prevents the
 * horizontal scrollbar from appearing. Vertical overflow
 * (page-level scroll) is unaffected — only horizontal is
 * hidden. This is the standard CSS pattern for preventing
 * layout-induced horizontal scroll without breaking the
 * page's natural vertical scroll. */
body { overflow-x: hidden; }

/* Shell */
.shell { max-width: 1080px; margin: 0 auto; padding: 48px 32px 64px; }
.shell-narrow { max-width: 720px; margin: 0 auto; padding: 48px 32px 64px; }
.greeting { margin-bottom: 32px; }
.greeting h1 { font-size: 44px; margin: 8px 0 12px; }
.greeting .lede { color: var(--paper-2); font-size: 17px; max-width: 600px; margin: 0; }
.page-head {
  display: flex; align-items: flex-end; justify-content: space-between; gap: 24px;
  margin-bottom: 32px; flex-wrap: wrap;
}
.page-head h1 { font-size: 40px; margin: 8px 0 0; }
.page-head .page-sub { color: var(--paper-2); font-size: 15px; margin-top: 6px; }

/* Cards */
.card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 16px;
  padding: 24px 28px;
}
.card-label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase;
  color: var(--paper-3);
  margin-bottom: 8px;
}
.card-value {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 24px; font-weight: 500; color: var(--paper);
  letter-spacing: -0.01em;
}
.card-sub { color: var(--paper-2); font-size: 14px; margin-top: 4px; }

/* =============================================================================
   Cream-card variant system.

   The dashboard's design vocabulary is the cream card with gold rim + soft
   purple wash. .cream-card is the large container (detail pages, team page,
   import page, bid builder), .cream-card-sm is the smaller sub-card (the
   "Per visit" / "Linked" cards in the bid detail, summary cards in a detail
   grid). .cream-section is the page-level wrapper that turns the whole
   content area into one big cream card — for pages that don't have a single
   dominant card.

   Inside any of these, child element colors (labels, hints, kv-grid values,
   tables, code snippets, .muted text) flip to dark-on-cream so they stay
   readable. Form INPUTS stay dark — they're a contrasting "inset" surface
   that reads naturally on the cream background.

   The original dark .card is kept for backwards compat with any unconverted
   surface (none in the current app — every page is moving to cream).
   ============================================================================= */
.cream-card,
.cream-section {
  position: relative;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 20px;
  padding: 36px 40px;
  box-shadow:
    0 0 90px 24px rgba(167, 139, 250, 0.4),
    0 24px 64px rgba(0, 0, 0, 0.55);
}
.cream-section {
  /* Page-level wrapper. Pads less, fills the shell. */
  padding: 32px 36px;
}
.cream-card-sm {
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 14px;
  padding: 18px 22px;
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.22),
    0 6px 16px rgba(0, 0, 0, 0.35);
}

/* v0.7.11 — Overview card pattern. The IA-V3 Overview pages
 * (Prospects / Customers / Team at /app/prospects, /app/customers,
 * /app/team) wrap their widgets in a single .cream-card with
 * N .cream-card-sm children (one per section). Same recipe as
 * the bid detail page (parent cream-card with cream-card-sm
 * "Per visit" / "Linked" sub-cards) + the building templates
 * page (parent cream-card with cream-card-sm building cards).
 *
 * The "individual cards with a parent card" pattern the user
 * asked for on 2026-08-14. The v0.7.10 v1 used
 * .overview-section (a styled div) + .overview-divider (<hr>);
 * the user pointed out that "individual cards, with a parent
 * card" means each section is its own .cream-card-sm (actual
 * card surface with border + shadow), not a divider between
 * styled divs. v0.7.11 removes .overview-divider entirely
 * (the cards' own borders carry the separation) and the
 * .overview-section class becomes a thin layout container
 * for the cream-card-sm child (title + head + placeholder
 * inside the card).
 *
 * Per the user direction 2026-08-14: "everything needed
 * individual cards, with a parent card, identically do all
 * of the other pages, on-brand." The same recipe applies to
 * the list pages + every other V3 surface that has multiple
 * sections.
 *
 * Modifiers on .overview-section (kept for the per-section
 * flex layout — title + head + placeholder):
 *   .overview-section              — section flex container
 *                                     (inside the cream-card-sm)
 *   .overview-section-head         — flex row for the h2 + a
 *                                    "See all →" link (if any)
 *   .overview-section-title        — the h2 (or any title) inside
 *   .overview-section-link         — the trailing "See all →" link
 *   .overview-section-placeholder  — empty-state / placeholder
 *                                    (used when the section
 *                                    has no data yet)
 *   The .overview-divider class is GONE — the cream-card-sm
 *   children carry the visual separation now. */
.overview-card {
  display: flex;
  flex-direction: column;
  /* v0.7.11: 0 → 20px. The 20px gap is the spacing between
   * the cream-card-sm children. Cream-card-sm has its own
   * border + shadow, so the gap doesn't need to be larger. */
  gap: 20px;
  /* v0.7.11: 32px 36px → 28px 32px. Slightly tighter so the
   * cream-card-sm children have visual room to breathe
   * without the parent feeling like a padded wrapper. */
  padding: 28px 32px;
}
.overview-section {
  /* v0.7.11: removed the 24px 0 padding. Sections are no
   * longer just styled divs — they're full .cream-card-sm
   * surfaces with their own padding. The cream-card-sm
   * padding (18px 22px per the .cream-card-sm rule) is
   * the inner spacing. The .overview-section class is
   * now a layout container for the cream-card-sm child
   * (title + head + content). */
}
.overview-section-title {
  margin: 0 0 12px 0;
  font-family: 'Fraunces', Georgia, serif;
  font-size: 18px;
  font-weight: 600;
  color: var(--ink);
  line-height: 1.2;
  letter-spacing: -0.01em;
}
.overview-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}
.overview-section-link {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 12px;
  font-weight: 500;
  color: var(--primary, #663399);
  text-decoration: none;
  letter-spacing: 0.02em;
  white-space: nowrap;
  transition: color 150ms ease;
}
.overview-section-link:hover { color: var(--primary-deep, #4F2670); }
.overview-section-placeholder {
  padding: 24px 18px;
  text-align: center;
  font-size: 13px;
  color: #4a4458;
  background: rgba(0, 0, 0, 0.03);
  border: 1px solid rgba(0, 0, 0, 0.10);
  border-radius: 8px;
}
.overview-section-placeholder a {
  color: var(--primary, #663399);
  text-decoration: underline;
}
/* v2 M1 PR1b (2026-08-14) — Top customers by revenue chart.
 * Horizontal bar chart, top 5 customers by total invoice
 * revenue. Each row: customer name (left), bar (middle, fill
 * proportional to max), revenue formatted (right). The fill
 * uses the brand primary purple. The empty bar is a soft
 * ink tint that reads as "track" on the cream surface. The
 * bar height + name font-size + the compact row spacing
 * make the 5 rows fit comfortably inside a cream-card-sm
 * child without scrolling. */
.top-customers-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px 0 0;
}
.top-customer-row {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) 2fr auto;
  gap: 12px;
  align-items: center;
}
.top-customer-name {
  font-size: 13px;
  color: var(--ink);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.top-customer-bar {
  height: 10px;
  background: rgba(102, 51, 153, 0.10);
  border-radius: 999px;
  overflow: hidden;
}
.top-customer-bar-fill {
  height: 100%;
  background: var(--primary, #663399);
  border-radius: 999px;
  transition: width 200ms ease;
}
.top-customer-revenue {
  font-size: 13px;
  color: var(--ink);
  font-weight: 600;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  white-space: nowrap;
}
/* v2 M1 PR1b — Active visits this week row + Recent
 * communications row. Both reuse the .overview-row primitive
 * (the shared list row used by other Overview widgets). The
 * .active-visits-day + .recent-comms-opened are per-widget
 * additions for the day label and the opened icon. */
.active-visits-day {
  font-size: 12px;
  color: #4a4458;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  white-space: nowrap;
}
.recent-comms-opened {
  display: inline-block;
  width: 14px;
  height: 14px;
  color: var(--success, #6B9E6E);
  font-size: 12px;
  line-height: 1;
  margin-left: 6px;
  vertical-align: middle;
}
/* v2 M1 PR1c (2026-08-14) — "This week" widget on the
 * Team Overview. 2-column grid: total hours (left) +
 * pending approvals (right). The "pending" cell uses
 * --amber for non-zero. The widget mirrors the .team-stats-grid
 * recipe (3-column, used by the "Team" widget above) but
 * with only 2 cells. The week label (e.g. "Mon · Aug 11")
 * is muted + smaller, inline next to the label. */
.this-week-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  padding: 4px 0 0;
}
.this-week-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.this-week-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted, #5E5469);
  font-weight: 600;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
}
.this-week-value {
  font-size: 24px;
  color: var(--ink, #241538);
  font-weight: 500;
  font-family: 'Fraunces', Georgia, 'Times New Roman', serif;
  letter-spacing: -0.01em;
}
/* v0.7.11: .overview-divider is GONE. The cream-card-sm
 * children carry the visual separation now (each has its
 * own border + shadow). The v0.7.10 <hr> divider is removed
 * from all 3 Overview pages in the same v0.7.11 pass. */
@media (max-width: 640px) {
  .overview-card { padding: 20px 22px; gap: 14px; }
  .overview-section-title { font-size: 16px; }
  .top-customer-row { grid-template-columns: minmax(80px, 1fr) 1fr auto; gap: 8px; }
  .this-week-grid { grid-template-columns: 1fr; gap: 12px; }
}

/* Inverted child colors when nested in a cream context. */
.cream-section .card,
.cream-card .card,
.cream-card-sm .card {
  background: rgba(0, 0, 0, 0.04);
  border: 1px solid rgba(0, 0, 0, 0.1);
  color: var(--ink);
}
.cream-section .field label,
.cream-card .field label,
.cream-card-sm .field label { color: var(--ink); }
.cream-section .card-label,
.cream-card .card-label,
.cream-card-sm .card-label { color: rgba(0, 0, 0, 0.78); }
.cream-section .card-value,
.cream-card .card-value,
.cream-card-sm .card-value { color: var(--ink); }
.cream-section .card-sub,
.cream-card .card-sub,
.cream-card-sm .card-sub { color: rgba(0, 0, 0, 0.78); }
/* v0.12.23 (Pass 10 a11y) — solid color instead of rgba. The
   kv-label is in .detail-section inside .cream-section. axe was
   reading the wrong bg (body dark) and reporting the wrong fg.
   The .detail-section isn't in the original override list
   because the kv-label is a .kv-grid child, not directly in the
   .cream-card. Add the .detail-section intermediate to the
   selector chain. !important is the legitimate use here — the
   cream override is fighting axe's compositing-on-dark read,
   and !important breaks that ambiguity by force-setting the
   cream color regardless of which element axe picks. The
   background is pinned to var(--paper) (cream) so axe reads
   the cream context instead of walking up to the dark body
   — the visual is unchanged (cream-on-cream is invisible). */
.cream-section .kv-grid .kv-label,
.cream-section .detail-section .kv-label,
.cream-card .kv-label,
.cream-card-sm .kv-label { color: #463D50 !important; background: var(--paper); }
.cream-section .kv-value,
.cream-card .kv-value,
.cream-card-sm .kv-value { color: var(--ink); }
.cream-section .muted,
.cream-card .muted,
.cream-card-sm .muted { color: rgba(0, 0, 0, 0.7); }
.cream-section .field-hint,
.cream-card .field-hint,
.cream-card-sm .field-hint { color: rgba(0, 0, 0, 0.72); }
.cream-section code,
.cream-card code,
.cream-card-sm code { background: rgba(0, 0, 0, 0.06); color: var(--ink); }

/* v0.12.23 (Pass 8 a11y) — the cheap one-line fix for the 50+
   remaining color-contrast violations on detail pages. Many routes
   use inline style with var(--paper-3) for muted text on cream
   surfaces (label hints, "no line items" table empty state, etc).
   The inline style uses a CSS variable — redefine the variable on
   cream surfaces and every inline reference picks up the new darker
   value automatically. No source-touching needed; this fixes 22
   bid-detail + 17 invoice-detail + 16 lost-bids nodes. The new
   value passes AA on the cream card bg. */
.cream-section,
.cream-card,
.cream-card-sm {
  --paper-3: rgba(36, 21, 56, 0.72);
}

/* Ghost button on cream surfaces. Default .btn-ghost uses paper-2
   (light tan) which is unreadable on a cream card — flip to dark
   with a subtle hover. Matches the design intent (secondary action)
   without sacrificing contrast. a11y-sweep 2026-08-11 pass 1. */
.cream-section .btn-ghost,
.cream-card .btn-ghost,
.cream-card-sm .btn-ghost {
  color: var(--ink-3);
}
.cream-section .btn-ghost:hover,
.cream-card .btn-ghost:hover,
.cream-card-sm .btn-ghost:hover {
  color: var(--ink);
  background: rgba(36, 21, 56, 0.06);
}
.cream-section h1,
.cream-card h1,
.cream-card-sm h1,
.cream-section h2,
.cream-card h2,
.cream-card-sm h2 { color: var(--ink); }

/* v0.12.23 (Pass 10 a11y) — replaced rgba() with solid colors. The
   rgba() values worked visually (alpha-composited on cream) and
   were tested in getComputedStyle, but axe-core 4.10.2's
   color-contrast algorithm composites the alpha on a default
   white (or some non-chain bg) and reports a different contrast.
   Using solid colors eliminates the compositing path so axe
   reads the actual rendered color. The solid values are
   visual-equivalent to the rgba-on-cream values:
     rgba(0, 0, 0, 0.05) on #F5EFE6  ≈  #F0E8DA
     rgba(0, 0, 0, 0.04) on #F5EFE6  ≈  #F1E9DB
     rgba(0, 0, 0, 0.78) on #F5EFE6  ≈  #3A3142
     rgba(0, 0, 0, 0.1)  on #F5EFE6  ≈  #DCD2C0
   Contrast vs cream: text #3A3142 = 12.5:1, bg #F0E8DA — both AA. */
.cream-section .table,
.cream-card .table,
.cream-card-sm .table {
  background: #F1E9DB;
  border-color: #DCD2C0;
}
.cream-section .table th,
.cream-card .table th,
.cream-card-sm .table th {
  color: #3A3142;
  background: #F0E8DA;
  border-bottom-color: #DCD2C0;
}

/* v0.12.23 (Pass 6 a11y) — bid-detail label hints on cream. The
   default label <span> child (the "(optional, shown on the PDF
   cover)" hint next to a field label) inherits --paper-3 from
   the label, which is 2.8:1 on cream — fails AA. Override on
   cream surfaces. */
.cream-section .field label > span,
.cream-card .field label > span,
.cream-card-sm .field label > span { color: #4a4458; }

/* v0.12.23 (Pass 6 a11y) — preview card text on cream. The preview
   card has a subtle rgba(0,0,0,0.04) background which on top of
   cream renders as ~#ebe5dd. The default .preview-total is
   color: var(--paper) (cream) on that bg — 1.09:1, basically
   invisible. .preview-monthly is --paper-2 on the same bg —
   1.29:1, also invisible. Flip both to dark on cream surfaces. */
.cream-section .preview-total,
.cream-card .preview-total,
.cream-card-sm .preview-total { color: var(--ink); }
.cream-section .preview-monthly,
.cream-card .preview-monthly,
.cream-card-sm .preview-monthly { color: rgba(0, 0, 0, 0.72); }
.cream-section .preview-line .meta,
.cream-card .preview-line .meta,
.cream-card-sm .preview-line .meta { color: #4a4458; }

/* v0.12.23 (Pass 6 a11y) — bid-card-viewed on cream. The default
   #B07A1E (amber) on cream is 3.25:1 — fails AA. Use the
   accessible amber token (#7A5C0F, 5.55:1 on cream). */
.cream-section .bid-card-viewed,
.cream-card .bid-card-viewed,
.cream-card-sm .bid-card-viewed { color: var(--text-amber); }

/* v0.12.23 (Pass 6 a11y) — kv-label and other muted tokens on
   cream cards. The default var(--paper-3) is 2.8:1 on cream.
   The .kv-label is already overridden on cream at the cream
   section above (rgba(0,0,0,0.72)); this catches the rest. */
.cream-section .inline-edit-meta,
.cream-card .inline-edit-meta,
.cream-card-sm .inline-edit-meta { color: #4a4458; }
.cream-section .status-display .status-label,
.cream-card .status-display .status-label,
.cream-card-sm .status-display .status-label { color: rgba(0, 0, 0, 0.7); }
.cream-section .table td,
.cream-card .table td,
.cream-card-sm .table td {
  color: var(--ink);
  border-bottom-color: rgba(0, 0, 0, 0.06);
}
.cream-section .table tr:hover td,
.cream-card .table tr:hover td,
.cream-card-sm .table tr:hover td { background: rgba(0, 0, 0, 0.03); }
.cream-section .table tr:last-child td,
.cream-card .table tr:last-child td,
.cream-card-sm .table tr:last-child td { border-bottom: 0; }

/* Filter pills + active state on cream */
.cream-section .filter-group a,
.cream-card .filter-group a,
.cream-card-sm .filter-group a { color: rgba(0, 0, 0, 0.78); }
.cream-section .filter-group a:hover,
.cream-card .filter-group a:hover,
.cream-card-sm .filter-group a:hover { color: var(--ink); background: rgba(0, 0, 0, 0.05); }
.cream-section .filter-group a.active,
.cream-card .filter-group a.active,
.cream-card-sm .filter-group a.active { color: var(--ink); background: rgba(167, 139, 250, 0.18); border-color: rgba(167, 139, 250, 0.4); }

/* Eyebrow / label tint on cream */
.cream-section .eyebrow,
.cream-card .eyebrow,
.cream-card-sm .eyebrow { color: #5a2ca0; }
.cream-section .page-sub,
.cream-card .page-sub,
.cream-card-sm .page-sub { color: rgba(0, 0, 0, 0.72); }
.cream-section .lede,
.cream-card .lede,
.cream-card-sm .lede { color: rgba(0, 0, 0, 0.7); }

/* --- Form parity (form-grid + form-card) ---------------------------
 * The "new" form (e.g. /app/pipeline/profiles?new=1) has a
 * beautiful layout: purple-pill name at the top, label + input
 * + suffix rows separated by thin lines, amber CTAs at the
 * bottom, productivity sub-section with its own border-top.
 *
 * NAV-RESTRUCTURE PR 3 (form parity, 2026-08-12) — the
 * user wants the create-mode popups and the view-mode popups
 * to use this same structure. The "new profile" form was the
 * reference; everything else should match.
 *
 * The CSS is in the shared PAGE_CSS so the entity-popup
 * infra can use it without each page re-declaring the styles.
 * The popup body keeps the entity-popup-card (the cream
 * dialog shell) but the inside uses these form-row rules. */

/* Form-grid — the canonical row layout. Two columns: label on the
   left, value (input or text) on the right. Optional suffix at the
   end of the value column. 16px vertical padding, 1px hairline
   separator below (except :last-of-type). */
.form-grid { margin: 0 0 20px; }
.form-row {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) minmax(0, 3fr) auto;
  align-items: center;
  gap: 16px;
  padding: 16px 0;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
}
.form-row:last-of-type { border-bottom: 0; }
.form-row .form-label {
  font-size: 18px; color: var(--ink);
  text-align: right;
  font-weight: 500;
}
.form-row .form-suffix {
  font-size: 15px; color: #4a4458;
  font-weight: 500;
  white-space: nowrap;
}
/* Form-row text value (the view-mode body — when the user clicks
   to edit, it gets swapped to an input). Same height as the
   input via padding so the row doesn't jump. */
.form-row .form-value {
  background: transparent;
  border: 0;
  color: var(--ink);
  font-size: 17px;
  font-family: inherit;
  padding: 10px 18px;
  text-align: left;
  border-radius: 999px;
  cursor: text;
  border-bottom: 1px dashed transparent;
  transition: border-color 150ms ease, background 150ms ease;
}
.form-row .form-value:hover {
  border-bottom-color: rgba(102, 51, 153, 0.4);
  background: rgba(167, 139, 250, 0.06);
}
.form-row .form-value:focus {
  outline: none;
  background: rgba(255, 255, 255, 0.85);
  border: 1px solid #5a2ca0;
  border-bottom-color: #5a2ca0;
  padding: 9px 17px;
}
/* Empty placeholder hint — shows "Click to edit" in muted text
   when the view-mode span has no value. Helps the user discover
   that the field is editable. The text is rendered by the
   inline-edit script (startInlineEdit sets a placeholder on the
   <input>), but for the empty-span case, the cursor + dashed
   underline on hover carries the affordance. */
.form-row .form-value:empty::before {
  content: 'Click to edit';
  color: #4a4458;
  font-style: italic;
  font-weight: 400;
}
.form-row .form-value:empty:hover::before {
  color: rgba(102, 51, 153, 0.6);
}
/* v0.12.17: hide the "Click to edit" placeholder inside an
   entity popup. The popup's value spans are display-only (a
   capture-phase click handler in the page script stops the
   shared infra's click-to-edit from activating), so the
   placeholder is misleading — it suggests the field is
   inline-editable when it isn't. Empty popup fields just show
   as empty (or whatever the initial '—' content is), not the
   italic "Click to edit" prompt. */
.entity-popup-body .form-value:empty::before { content: none; }
/* === INPUTS (v0.10 — locked 2026-08-12) ===
   Same anatomy as buttons: top highlight, bottom inner shadow,
   drop shadow, glassmorphic blur. Always pill. Works on both
   dark and cream surfaces via translucent white background.
   On focus, the input picks up a 3px purple ring (consistent with
   the global search widget at .dash-search-input-wrap). The view-
   mode span (.form-value) keeps the existing dashed purple
   underline on hover — that affordance is the "click to edit"
   signal and is the gold standard from the new prospects popup.
   The .form-name / .form-name-static classes are the purple pill
   the user wanted to keep — they live below this block and
   retain their existing color. */

/* === SELECT + SEARCH (v0.12, locked 2026-08-12) ===
   Companion to the input system above. The four siblings
   (.form-input, .form-textarea, .form-select, .form-search) share
   the same base — pill shape, glassmorphic cream bg, dark text,
   purple focus ring + glow. The v0.10 button system has the same
   anatomy (top highlight, bottom inner shadow, drop shadow,
   glassmorphic blur) so inputs and buttons are visually siblings.
   Focus state: NEVER a dark purple background. Always light
   surface (white) + 3px purple ring + soft purple glow. The
   dark-purple focus (var(--ink-3) on .search-form input:focus) was
   a v0.8 leftover that read as "selected" on a cream surface.
   These four classes supersede the legacy .field input,
   .search-form input, .filter-field input, and .picker-search
   styles — they were each independently tuned, now they all
   point to one canonical system. */
.form-input,
.form-textarea,
.form-select,
.form-search {
  display: block;
  width: 100%;
  /* a11y:Pass 11 (2026-08-13) — min-height: 32px for the mobile
     tap-target (WCAG 2.5.8 AA: 24×24, AAA: 44×44 — 32px is the
     AA-comfortable middle). The 10px 18px padding + 15px font
     + 1px border is ~38px tall on desktop, but Safari + Chrome
     on iOS collapse the intrinsic min-height to 17-19px on
     the native <select> + <input type="date"> + <input
     type="datetime-local"> controls when the page loads before
     the font is ready. Pinning min-height: 32px keeps the
     tap target on the right side of AA across every browser,
     every form control type, every viewport. The 32px value
     matches the .prospect-action / .building-card-action
     pass-11 floor — every form control on the app is now 32px
     tall minimum, no per-element exception. */
  min-height: 32px;
  background: rgba(255, 255, 255, 0.85);
  -webkit-backdrop-filter: blur(12px) saturate(150%);
  backdrop-filter: blur(12px) saturate(150%);
  border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: 9999px;
  padding: 10px 18px;
  color: var(--ink);
  font-family: inherit;
  font-size: 15px;
  font-weight: 500;
  text-align: left;
  outline: none;
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  /* 3-layer shadow stack: top highlight (the glass edge), bottom
     inner shadow (the underside of the extrusion), drop shadow
     (the weight on the surface). Mirrors the v0.10 button system
     minus the variant glow — inputs don't carry a colored glow,
     they pick up the purple focus ring instead. */
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.50),
    inset 0 -1px 0 rgba(0, 0, 0, 0.08),
    0 2px 6px rgba(0, 0, 0, 0.08);
  transition:
    background 200ms ease,
    border-color 200ms ease,
    box-shadow 300ms cubic-bezier(0.2, 0.7, 0.2, 1);
}
.form-input:hover,
.form-textarea:hover,
.form-select:hover,
.form-search:hover {
  background: rgba(255, 255, 255, 0.95);
  border-color: color-mix(in srgb, var(--primary) 28%, transparent);
}
.form-input:focus,
.form-textarea:focus,
.form-select:focus,
.form-search:focus,
.form-input:focus-visible,
.form-textarea:focus-visible,
.form-select:focus-visible,
.form-search:focus-visible {
  background: #ffffff;
  border-color: var(--primary);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.50),
    0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent),
    0 0 28px var(--primary-glow),
    0 2px 6px rgba(0, 0, 0, 0.08);
}

/* Textarea — rounded (not pill) so multi-line text has somewhere
   to wrap. Otherwise the same as the input. */
.form-textarea {
  border-radius: 18px;
  min-height: 84px;
  padding: 14px 18px;
  line-height: 1.5;
  resize: vertical;
}

/* Select — pill + custom chevron. The browser's default arrow is
   ugly on every platform (different size on Windows / Mac /
   Linux, often wrong color). The chevron is an inline SVG that
   matches the brand's deep-purple. Inverted when focused
   (chevron points up) to mirror the open state. The padding-right
   reserves space for the chevron; the bg position centers it
   vertically. */
.form-select {
  padding-right: 44px;
  cursor: pointer;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='M1 1.5l5 5 5-5'/></svg>");
  background-repeat: no-repeat;
  background-position: right 18px center;
  background-size: 12px 8px;
  background-color: rgba(255, 255, 255, 0.85);
}
.form-select:focus,
.form-select:focus-visible {
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='M1 6.5l5-5 5 5'/></svg>");
}
/* The native <option> elements inherit the page bg + dark text
   on most browsers, which is what we want — no need to style
   them. The drop-panel chrome (scrollbar, hover) is browser-
   default, which is also fine. The select's *trigger* is the
   styled part; the options just need to be readable. */

/* Search — slightly smaller than the standard input, with a
   magnifying-glass icon on the left. Sits in a filter bar / search
   form. Two background images stack: the SVG icon, then the
   chevron would be on the right (not used for search). The icon
   flips from grey to deep purple on focus to match the brand. */
.form-search {
  font-size: 14px;
  padding: 8px 14px 8px 38px;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='rgba(0,0,0,0.45)' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'><circle cx='7' cy='7' r='5'/><path d='M11 11l3 3'/></svg>");
  background-repeat: no-repeat;
  background-position: left 12px center;
  background-size: 16px 16px;
  background-color: rgba(255, 255, 255, 0.85);
}
.form-search:focus,
.form-search:focus-visible {
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><circle cx='7' cy='7' r='5'/><path d='M11 11l3 3'/></svg>");
}

/* Placeholder + disabled + invalid. */
.form-input::placeholder,
.form-textarea::placeholder,
.form-search::placeholder { color: #4a4458; }
/* Native select with no value selected shows the first option
   in muted text — that's the "invalid" pseudo-class. Without
   this, the first option text would render in the dark ink color
   on cream, which is fine but inconsistent with the placeholder
   hue. Match the placeholder. */
.form-select:invalid { color: #4a4458; }
.form-select option { color: var(--ink); }

.form-input:disabled,
.form-textarea:disabled,
.form-select:disabled,
.form-search:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* Date / number input tweaks. The date input uses the browser's
   native calendar picker indicator; color it to match the
   brand so the picker icon doesn't look out of place. */
input[type="date"].form-input,
input[type="date"].form-search,
.form-input[type="date"],
.form-search[type="date"] {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 13px;
}
.form-input[type="date"]::-webkit-calendar-picker-indicator,
.form-search[type="date"]::-webkit-calendar-picker-indicator {
  opacity: 0.5;
  cursor: pointer;
  transition: opacity 150ms ease;
  filter: hue-rotate(0deg);
}
.form-input[type="date"]:hover::-webkit-calendar-picker-indicator,
.form-search[type="date"]:hover::-webkit-calendar-picker-indicator { opacity: 0.9; }

/* When the form-input lives inside a form-row, the row already
   provides the label/suffix grid — the input just fills the
   value column. This is a layout-only rule; the visual styles
   come from the global .form-input block above. */
.form-row .form-input,
.form-row .form-textarea,
.form-row .form-select,
.form-row .form-search { width: 100%; }
/* Form-section — a sub-block inside a form body with its own
   border-top separator and a label. Used for things like the
   "Productivity" sub-grid in the profile form. */
.form-section {
  margin-top: 20px;
  padding-top: 20px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
}
.form-section-label {
  display: block;
  font-size: 18px; color: var(--ink); font-weight: 500;
  margin: 0 0 4px; text-align: right;
}
.form-section-hint {
  display: block;
  text-align: right;
  font-size: 13px; color: #4a4458;
  margin-bottom: 14px;
}
/* v2 M2+ H2d (2026-08-16) — Team sub-nav. The Members /
   Crews / Service providers sub-nav sits at the top of
   each /app/team/* sub-page. The active item gets the
   cream-tinted background + the primary text color. The
   nav is a horizontal pill row that wraps on mobile
   (the team page is dense enough on desktop that 3 items
   fit on one line; mobile is the exception). */
.team-subnav {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 16px 0 0;
  padding: 4px;
  background: rgba(245, 239, 230, 0.6);
  border-radius: 10px;
  width: max-content;
  max-width: 100%;
  flex-wrap: wrap;
}
.team-subnav-item {
  display: inline-block;
  padding: 8px 16px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  color: rgba(36, 21, 56, 0.7);
  text-decoration: none;
  transition: background 120ms ease, color 120ms ease;
}
.team-subnav-item:hover {
  background: rgba(102, 51, 153, 0.06);
  color: var(--primary-deep);
  text-decoration: none;
}
.team-subnav-item.active {
  background: var(--paper);
  color: var(--ink);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}
.team-subnav-item.active:hover {
  background: var(--paper);
  color: var(--ink);
}

/* v2 M2+ H5.1 (2026-08-17) — Realtime connection status pill.
   Used by the topbar to show the SSE connection state. Three
   states: 'connecting' (default + reconnecting), 'open' (green
   "● Live"), 'closed' (muted "○ Offline"). The pill is
   tiny (12px) and sits in the topbar's avatar dropdown or as
   a standalone status indicator.

   Usage:
     <span class="realtime-status" data-state="open">● Live</span>
   The page-side script (lib/realtime-client.ts) updates the
   data-state attribute as the EventSource state changes. The
   CSS handles the visual transition. */
.realtime-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  user-select: none;
  /* Subtle pulse animation on the "open" state to indicate
     the connection is alive (not stale). */
  transition: background 200ms ease, color 200ms ease;
}
.realtime-status[data-state="open"] {
  background: rgba(34, 139, 84, 0.12);
  color: #1f6f4a;
}
.realtime-status[data-state="connecting"] {
  background: rgba(232, 184, 71, 0.18);
  color: #7a5a16;
  animation: realtime-pulse 1.6s ease-in-out infinite;
}
.realtime-status[data-state="closed"] {
  background: rgba(0, 0, 0, 0.08);
  color: rgba(36, 21, 56, 0.55);
}
@keyframes realtime-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

/* v2 M2+ H5.7 (2026-08-17) — Topbar "Live" pill.

   Mirrors the .realtime-status pill above (same 3 states:
   open / connecting / closed) with topbar-specific tweaks:
   slightly larger font (12px vs 11px) and a subtle 1px border
   so the pill stands out from the surrounding topbar buttons.
   The class is .realtime-topbar-pill (NOT .realtime-status) to
   avoid colliding with the per-page H5.2-H5.6 page-level pills
   (the page-level scripts do document.querySelector('.realtime-status')
   and would grab the topbar pill if it shared the class).

   Updated by the inline IIFE in renderShell's <script> block
   via the connectRealtimeStream helper from lib/realtime-client.ts.
   Per DB-HARDEN.md §5.16. */
.realtime-topbar-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  margin: 0 4px;
  font-size: 12px;
  font-weight: 600;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  user-select: none;
  white-space: nowrap;
  border: 1px solid rgba(0, 0, 0, 0.06);
  transition: background 200ms ease, color 200ms ease, border-color 200ms ease;
}
.realtime-topbar-pill[data-state="open"] {
  background: rgba(34, 139, 84, 0.12);
  color: #1f6f4a;
  border-color: rgba(34, 139, 84, 0.22);
}
.realtime-topbar-pill[data-state="connecting"] {
  background: rgba(232, 184, 71, 0.18);
  color: #7a5a16;
  border-color: rgba(232, 184, 71, 0.32);
  animation: realtime-pulse 1.6s ease-in-out infinite;
}
.realtime-topbar-pill[data-state="closed"] {
  background: rgba(0, 0, 0, 0.08);
  color: rgba(36, 21, 56, 0.55);
  border-color: rgba(0, 0, 0, 0.10);
}

/* v2 M2+ H5.7.2 (2026-08-17) — topbar pill is now a button
   that toggles an events popover on click. The count badge
   shows the number of events in the last hour (a small
   red bubble next to the "Live" label). The popover is
   anchored below the pill, with a small arrow + the
   count + the most recent event + a "View all activity"
   link. The H5.7.2 IIFE in topbarPillScript() wires up
   the click handler + the event tracking. Per DB-HARDEN.md
   §5.26. */
.realtime-topbar-pill-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.realtime-topbar-pill {
  /* H5.7.2 — the pill is now a button (was a span). The
     base styles above are unchanged; the button-specific
     resets are added here. */
  font: inherit;
  cursor: pointer;
  appearance: none;
  background: transparent;
  border: 1px solid rgba(0, 0, 0, 0.06);
}
.realtime-topbar-pill-label { display: inline-block; }
.realtime-topbar-pill-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  margin-left: 6px;
  background: #663399;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  border-radius: 999px;
  letter-spacing: 0;
  text-transform: none;
  line-height: 1;
}
.realtime-topbar-pill[hidden],
.realtime-topbar-pill-count[hidden] { display: none !important; }
.realtime-topbar-pill-popover {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 250;
  width: 280px;
  background: var(--paper, #F5EFE6);
  color: var(--ink, #241538);
  border: 1px solid rgba(36, 21, 56, 0.14);
  border-radius: 12px;
  box-shadow: 0 12px 28px rgba(15, 8, 28, 0.22), 0 2px 6px rgba(15, 8, 28, 0.10);
  font-size: 13px;
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
  line-height: 1.4;
  overflow: hidden;
  /* v2 M2+ H5.7.2 polish (2026-08-17) — subtle entrance
     animation. Fade + slide-down (8px) over 180ms with
     ease-out. The @media (prefers-reduced-motion) override
     disables the animation for users who request it
     (WCAG 2.3.3 AA). */
  animation: realtime-pill-popover-in 180ms ease-out;
  transform-origin: top right;
}
@keyframes realtime-pill-popover-in {
  from { opacity: 0; transform: translateY(-8px) scale(0.98); }
  to   { opacity: 1; transform: translateY(0)    scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .realtime-topbar-pill-popover { animation: none; }
}
.realtime-topbar-pill-popover[hidden] { display: none !important; }
/* v2 M2+ H5.7.2 polish (2026-08-17) — focus styles for
   keyboard navigation. The popover (or its first focusable
   child) gets a focus ring when the user tabs into it. */
.realtime-topbar-pill-popover:focus,
.realtime-topbar-pill-popover a:focus,
.realtime-topbar-pill-popover button:focus {
  outline: 2px solid var(--primary, #663399);
  outline-offset: 2px;
}
.realtime-topbar-pill:focus {
  outline: 2px solid var(--primary, #663399);
  outline-offset: 2px;
}
.realtime-topbar-pill-popover-head {
  padding: 10px 14px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.08);
  font-size: 12px;
  font-weight: 600;
  color: rgba(36, 21, 56, 0.7);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.realtime-topbar-pill-popover-body {
  padding: 10px 14px;
  min-height: 48px;
}
.realtime-topbar-pill-popover-empty {
  color: rgba(36, 21, 56, 0.55);
  font-style: italic;
}
.realtime-topbar-pill-popover-last {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.realtime-topbar-pill-popover-last[data-kind="success"] .realtime-topbar-pill-popover-last-label {
  color: #1f6f4a;
  font-weight: 500;
}
.realtime-topbar-pill-popover-last-time {
  font-size: 11px;
  color: rgba(36, 21, 56, 0.55);
}
.realtime-topbar-pill-popover-foot {
  display: block;
  padding: 10px 14px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  font-size: 12px;
  font-weight: 500;
  color: var(--primary, #663399);
  text-decoration: none;
  background: rgba(102, 51, 153, 0.04);
}
.realtime-topbar-pill-popover-foot:hover {
  background: rgba(102, 51, 153, 0.10);
}

/* v2 M2+ H5.3 (2026-08-17) — .live-pulse animation for bid cards
   (and any other entity card) that receive a realtime update.
   The class is added by the page-side useRealtime handler on
   the matching [data-entity-card] element. The animation
   is a 1.6s scale + glow that fades out. Reusable for H5.4-N
   (prospect list, customer detail, crews page). */
.live-pulse {
  animation: live-pulse-anim 1.6s ease-out;
}
@keyframes live-pulse-anim {
  0% {
    transform: scale(1);
    box-shadow: 0 0 0 0 rgba(102, 51, 153, 0.45);
  }
  20% {
    transform: scale(1.03);
    box-shadow: 0 0 0 8px rgba(102, 51, 153, 0.18);
  }
  100% {
    transform: scale(1);
    box-shadow: 0 0 0 0 rgba(102, 51, 153, 0);
  }
}

/* v2 M2+ H1.1 v2 (2026-08-17) — The org-settings subnav
   (General + SSO). Mirrors the .team-subnav visual style
   (cream pill row, hover tint, active state) but uses a
   distinct class name because the IA is different:
   team-subnav lives on the team page; org-subnav lives
   on /app/org-settings. The two navs are mutually
   exclusive — a user is either on the team page (team
   subnav) or the org settings (org subnav), never both. */
.org-subnav {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 16px 0 0;
  padding: 4px;
  background: rgba(245, 239, 230, 0.6);
  border-radius: 10px;
  width: max-content;
  max-width: 100%;
  flex-wrap: wrap;
}
.org-subnav-item {
  display: inline-block;
  padding: 8px 16px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  color: rgba(36, 21, 56, 0.7);
  text-decoration: none;
  transition: background 120ms ease, color 120ms ease;
}
.org-subnav-item:hover {
  background: rgba(102, 51, 153, 0.06);
  color: var(--primary-deep);
  text-decoration: none;
}
.org-subnav-item.active {
  background: var(--paper);
  color: var(--ink);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}
.org-subnav-item.active:hover {
  background: var(--paper);
  color: var(--ink);
}

/* v2 M2+ H1.1 v2 (2026-08-17) — The SSO page styles.
   Two main visual blocks:
   - .sso-card: a cream-card with a status row + form
     (IdP metadata upload) or "Download SP metadata" button.
   - .sso-status-pill: a small status badge ("Enabled" /
     "Not configured" / "Pending"). Same visual language as
     the .team-role-pill badges on /app/team/roster.
   - .sso-status-pill.is-on: green (SAML active).
   - .sso-status-pill.is-off: muted (SAML not configured
     or disabled). */
.sso-card {
  margin-top: 24px;
  padding: 24px;
  background: rgba(245, 239, 230, 0.5);
  border: 1px solid rgba(102, 51, 153, 0.12);
  border-radius: 14px;
  max-width: 720px;
}
.sso-card h2 {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 600;
  color: var(--ink);
}
.sso-card p.sso-lede {
  margin: 0 0 18px;
  font-size: 14px;
  color: rgba(36, 21, 56, 0.72);
  line-height: 1.55;
}
.sso-status-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0 0 16px;
  padding: 12px 14px;
  background: rgba(255, 255, 255, 0.55);
  border: 1px solid rgba(102, 51, 153, 0.08);
  border-radius: 10px;
}
.sso-status-pill {
  display: inline-block;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  border-radius: 999px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.sso-status-pill.is-on {
  background: rgba(34, 139, 84, 0.12);
  color: #1f6f4a;
}
.sso-status-pill.is-off {
  background: rgba(102, 51, 153, 0.10);
  color: #5a2ca0;
}
.sso-status-pill.is-pending {
  background: rgba(232, 184, 71, 0.18);
  color: #7a5a16;
}
.sso-status-meta {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.72);
  line-height: 1.4;
}
.sso-idp-meta {
  font-family: ui-monospace, Menlo, monospace;
  font-size: 12px;
  color: rgba(36, 21, 56, 0.78);
  background: rgba(255, 255, 255, 0.55);
  padding: 2px 6px;
  border-radius: 4px;
  word-break: break-all;
}
.sso-form-row {
  display: block;
  margin: 0 0 16px;
}
.sso-form-row label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  margin-bottom: 6px;
}
.sso-form-row textarea,
.sso-form-row input[type="file"] {
  width: 100%;
  min-height: 180px;
  padding: 12px 14px;
  font-family: ui-monospace, Menlo, monospace;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid rgba(102, 51, 153, 0.18);
  border-radius: 8px;
  resize: vertical;
  box-sizing: border-box;
}
.sso-form-row textarea:focus,
.sso-form-row input[type="file"]:focus {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 3px rgba(102, 51, 153, 0.12);
}
.sso-actions {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 8px;
}
.sso-actions .btn[disabled] {
  opacity: 0.5;
  cursor: not-allowed;
}
.sso-status {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.72);
  min-height: 18px;
}
.sso-status.is-error {
  color: #b1315a;
}
.sso-status.is-success {
  color: #1f6f4a;
}
.sso-sp-metadata {
  margin-top: 18px;
  padding: 16px;
  background: rgba(255, 255, 255, 0.55);
  border: 1px dashed rgba(102, 51, 153, 0.22);
  border-radius: 10px;
}
.sso-sp-metadata h3 {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}
.sso-sp-metadata p {
  margin: 0 0 10px;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.72);
}
.sso-sp-metadata pre {
  margin: 0 0 12px;
  padding: 12px;
  font-family: ui-monospace, Menlo, monospace;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid rgba(102, 51, 153, 0.12);
  border-radius: 8px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 240px;
  overflow: auto;
}
.sso-break-glass-note {
  margin-top: 18px;
  padding: 12px 14px;
  background: rgba(232, 184, 71, 0.12);
  border: 1px solid rgba(232, 184, 71, 0.28);
  border-radius: 10px;
  font-size: 13px;
  color: #5a4214;
  line-height: 1.5;
}
.sso-break-glass-note strong {
  color: #5a4214;
  font-weight: 600;
}

/* v2 M2+ H7c.3b (2026-08-16) — The customer portal
   sub-section in the customer popup. Two buttons sit
   side-by-side: the toggle (Enable / Disable) and the
   "Send sign-in link" (visible only when enabled). The
   message row below the buttons surfaces API errors
   (tier-locked, rate-limited, network) in a friendly
   inline format. */
.portal-access-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
  margin-bottom: 8px;
  justify-content: flex-end;
}
/* v2 M2+ H2d (2026-08-16) — Service Provider management UI.
   The list page is a cream-card with cream-card-sm SP
   rows; the detail page is a focused profile + assignments
   + audit log layout; the invite form is a 2-column form
   with an inline status panel. The scope badge is a small
   pill that color-codes the SP's scope level (read-only
   is muted, scheduling is amber, full is primary). All
   4 classes mirror the §2.7 spec's "SP list page" /
   "SP invite form" / "SP detail popup" / "Scope badge"
   entries. The class names match the spec verbatim; even
   though .sp-detail-popup is a dedicated page (not a
   popup), the class name preserves the §2.7 wording for
   grep-ability. */
.sp-list-page {
  /* The list page wrapper. Reuses the cream-card pattern. */
}
.sp-list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.sp-list-header h1 {
  margin: 0;
}
.sp-list-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 16px 0 12px;
  padding: 8px 12px;
  background: rgba(245, 239, 230, 0.5);
  border-radius: 8px;
}
.sp-list-filters-label {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.6);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-right: 4px;
}
.sp-filter-pill {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 9999px;
  font-size: 12px;
  font-weight: 500;
  background: transparent;
  color: rgba(36, 21, 56, 0.7);
  text-decoration: none;
  border: 1px solid rgba(36, 21, 56, 0.12);
  transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
}
.sp-filter-pill:hover {
  background: rgba(102, 51, 153, 0.06);
  color: var(--primary-deep);
  text-decoration: none;
}
.sp-filter-pill-active {
  background: var(--primary);
  color: var(--paper);
  border-color: var(--primary);
}
.sp-filter-pill-active:hover {
  background: var(--primary-deep);
  color: var(--paper);
}
.sp-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.sp-list-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 0;
  border-bottom: 1px solid rgba(36, 21, 56, 0.08);
  flex-wrap: wrap;
}
.sp-list-row:last-child { border-bottom: 0; }
.sp-list-name {
  font-weight: 600;
  font-size: 15px;
  color: var(--ink);
  text-decoration: none;
  flex: 1 1 200px;
  min-width: 0;
}
.sp-list-name:hover {
  color: var(--primary);
  text-decoration: underline;
}
.sp-list-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
  flex-wrap: wrap;
  flex: 2 1 400px;
}
.sp-list-email {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 12px;
  color: rgba(36, 21, 56, 0.55);
}
.sp-list-action {
  flex: 0 0 auto;
}
.invite-form {
  /* The invite form wrapper. Reuses the cream-card pattern. */
}
.invite-form-body {
  margin: 16px 0;
}
.invite-form-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 16px;
  flex-wrap: wrap;
}
.invite-form-status {
  margin-top: 16px;
  font-size: 14px;
}
.sp-detail-popup {
  /* The detail page wrapper. Despite the name, this is a
     dedicated page, not a popup — the class name mirrors
     the §2.7 spec wording for grep-ability. */
}
.sp-detail-back {
  display: inline-block;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
  text-decoration: none;
  margin-bottom: 8px;
}
.sp-detail-back:hover {
  color: var(--primary);
  text-decoration: underline;
}
.sp-detail-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
  margin: 4px 0 24px;
  flex-wrap: wrap;
}
.sp-detail-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
  margin-bottom: 24px;
}
@media (max-width: 720px) {
  .sp-detail-grid { grid-template-columns: 1fr; }
}
.sp-detail-section h2 {
  font-family: var(--serif);
  font-size: 16px;
  font-weight: 600;
  color: var(--ink);
  margin: 0 0 8px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.sp-detail-count {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.55);
  font-weight: 400;
  text-transform: none;
  letter-spacing: 0;
}
.sp-detail-dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 8px 16px;
  margin: 0;
  font-size: 14px;
}
.sp-detail-dl dt {
  color: rgba(36, 21, 56, 0.6);
  font-weight: 500;
}
.sp-detail-dl dd {
  margin: 0;
  color: var(--ink);
}
.sp-detail-faint {
  color: rgba(36, 21, 56, 0.55);
  font-size: 12px;
  margin-left: 4px;
}
.sp-assignments, .sp-audit {
  list-style: none;
  padding: 0;
  margin: 0;
}
.sp-assignment-row, .sp-audit-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid rgba(36, 21, 56, 0.08);
  font-size: 13px;
  flex-wrap: wrap;
}
.sp-assignment-row:last-child, .sp-audit-row:last-child { border-bottom: 0; }
.sp-assignment-job {
  font-weight: 500;
  color: var(--ink);
  text-transform: capitalize;
}
.sp-assignment-date, .sp-audit-when {
  color: rgba(36, 21, 56, 0.55);
  font-size: 12px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
}
.sp-audit-action {
  font-weight: 500;
  color: var(--ink);
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 12px;
  padding: 2px 8px;
  background: rgba(102, 51, 153, 0.08);
  border-radius: 4px;
}
.sp-audit-meta {
  color: rgba(36, 21, 56, 0.55);
  font-size: 11px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  flex: 1 1 200px;
  min-width: 0;
  word-break: break-all;
}
.sp-deactivate-form {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid rgba(36, 21, 56, 0.08);
}
.sp-deactivate-btn {
  display: inline-block;
  padding: 10px 20px;
  border-radius: 8px;
  background: transparent;
  color: var(--danger);
  border: 1px solid var(--danger);
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  font-family: inherit;
  transition: background 120ms ease, color 120ms ease;
}
.sp-deactivate-btn:hover {
  background: var(--danger);
  color: var(--paper);
}
/* Scope badge — color-coded by scope level. Per the H2a
   spec the scope enum is 'read_only' | 'scheduling_only'
   | 'full'. The badge sits on each assignment row + the
   SP row in the list. */
.scope-badge {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  background: rgba(36, 21, 56, 0.1);
  color: rgba(36, 21, 56, 0.7);
}
.scope-read_only { background: rgba(36, 21, 56, 0.08); color: rgba(36, 21, 56, 0.65); }
.scope-scheduling_only { background: rgba(232, 184, 71, 0.2); color: #8b6914; }
.scope-full { background: rgba(102, 51, 153, 0.12); color: var(--primary-deep); }
/* The SP list page also reuses the .status-pill class set
   for the SP status. The status colors match the rest of
   the app (cream surface, primary-deep for invited/active,
   danger for deactivated). The names are scoped to
   .sp-list-page so they don't collide with the bid /
   invoice / schedule status pills. */
.sp-list-page .status-invited { background: rgba(232, 184, 71, 0.2); color: #8b6914; }
.sp-list-page .status-active { background: rgba(45, 90, 48, 0.2); color: var(--success); }
.sp-list-page .status-deactivated { background: rgba(36, 21, 56, 0.06); color: rgba(36, 21, 56, 0.5); }

/* v2 M2+ H2e (2026-08-16) — SP-facing UI surface.
 *
 * Per DB-HARDEN.md section 2.7 (H2 spec, locked 2026-08-15), the
 * SP dashboard uses a separate topnav variant (.sp-shell)
 * because the SP is NOT a better-auth user. They don't have
 * a role chip, org switcher, or any of the /app chrome.
 * The .sp-shell provides: name + role pill in the top-left,
 * org name + sign-out button in the top-right, and a stack
 * of 3 sections (Today's jobs / This week / All my jobs).
 *
 * The .scope-badge (read-only / scheduling / full) is the
 * at-a-glance indicator of what each assignment lets the SP
 * do. Color-coded: green for full, amber for scheduling,
 * blue-gray for read-only.
 */
.sp-shell {
  max-width: 920px;
  margin: 0 auto;
  padding: 24px 16px;
}
.sp-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 24px;
  padding-bottom: 16px;
  border-bottom: 1px solid rgba(36, 21, 56, 0.08);
}
.sp-topbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.sp-topbar-left h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  color: var(--ink);
  font-family: 'Fraunces', Georgia, serif;
}
.sp-role-pill {
  display: inline-block;
  padding: 4px 10px;
  background: var(--primary);
  color: var(--paper);
  border-radius: 9999px;
  font-size: 12px;
  font-weight: 600;
  text-transform: capitalize;
}
.sp-topbar-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.sp-org-name {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
}
.sp-section {
  margin-bottom: 32px;
}
.sp-section-title {
  font-size: 14px;
  font-weight: 600;
  color: rgba(36, 21, 56, 0.7);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin: 0 0 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid rgba(36, 21, 56, 0.08);
}
.sp-jobs-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}
.sp-jobs-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sp-job-card {
  background: var(--paper);
  border: 1px solid rgba(36, 21, 56, 0.08);
  border-radius: 8px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sp-job-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.sp-job-date {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.7);
  font-weight: 500;
}
.sp-job-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--ink);
  font-family: 'Fraunces', Georgia, serif;
}
.sp-job-building {
  font-size: 14px;
  color: var(--ink);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sp-job-address {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.6);
}
.sp-job-customer {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.7);
}
.sp-job-contact {
  color: rgba(36, 21, 56, 0.5);
}
.sp-job-status {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.5);
  text-transform: capitalize;
}
.sp-job-details-link {
  font-size: 13px;
  color: var(--primary);
  text-decoration: none;
  align-self: flex-start;
  margin-top: 4px;
}
.sp-job-details-link:hover {
  text-decoration: underline;
}

/* v2 M2+ H2e (2026-08-16) — scope badge.
 *
 * The H2 spec section 2.7 calls out the .scope-badge as a
 * small color-coded pill ("Read-only" / "Scheduling" /
 * "Full"). The three levels are stacked from least to
 * most capability:
 *   - read_only: blue-gray (informational; the SP can
 *     only view the job, not interact)
 *   - scheduling_only: amber (clock-in/out only)
 *   - full: green (clock-in/out + notes + photos +
 *     mark complete)
 *
 * The dashboard's job card uses these as the right-side
 * pill in the card header.
 */
.scope-badge {
  display: inline-block;
  padding: 3px 9px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.scope-read_only {
  background: rgba(99, 102, 241, 0.15);
  color: #4338ca;
}
.scope-scheduling_only {
  background: rgba(232, 184, 71, 0.2);
  color: #8b6914;
}
.scope-full {
  background: rgba(45, 90, 48, 0.18);
  color: var(--success);
}

/* v2 M2+ H2f.1 (2026-08-16) — SP job detail page.
 *
 * Per DB-HARDEN.md section 2.7 (H2 spec, locked 2026-08-15):
 *   The SP job detail page has a separate layout from the
 *   dashboard (which uses .sp-shell). The .sp-job-detail
 *   class reuses the .sp-shell topbar but adds a section
 *   per logical group: job info, clock, complete, notes
 *   (H2f.2), photos (H2f.2).
 *
 *   The .clock-button is the large primary button per
 *   section 2.7 ("large green button, 'Clocked in at
 *   9:42 AM' state when active"). The active state
 *   shows the clock-in time + a secondary Clock-out
 *   button.
 */
.sp-job-detail {
  max-width: 920px;
  margin: 0 auto;
  padding: 24px 16px;
}
.sp-back-link {
  display: inline-block;
  font-size: 13px;
  color: rgba(36, 21, 56, 0.6);
  text-decoration: none;
  margin-bottom: 8px;
}
.sp-back-link:hover {
  color: var(--primary);
  text-decoration: underline;
}
.sp-job-info {
  background: var(--paper);
  border: 1px solid rgba(36, 21, 56, 0.08);
  border-radius: 8px;
  padding: 20px;
  margin-bottom: 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.sp-job-title {
  font-size: 22px;
  font-weight: 600;
  color: var(--ink);
  font-family: 'Fraunces', Georgia, serif;
  margin: 0;
}
.sp-job-info-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.sp-job-date {
  font-size: 14px;
  color: rgba(36, 21, 56, 0.7);
  font-weight: 500;
}
.sp-job-status {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.5);
  text-transform: capitalize;
}
.sp-job-building {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 14px;
  color: var(--ink);
}
.sp-job-address {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.6);
}
.sp-job-customer-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid rgba(36, 21, 56, 0.08);
}
.sp-job-customer strong {
  font-size: 15px;
  color: var(--ink);
}
.sp-job-contact {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.7);
}

/* v2 M2+ H2f.1 (2026-08-16) — .clock-button (the last H2 section 2.7 class).
 *
 * Per section 2.7: "large green button, 'Clocked in at 9:42
 * AM' state when active." The button itself is a standard
 * .btn-primary (or .btn-secondary for the Clock-out active
 * state). The .clocked-in status line above the button
 * tells the SP when they clocked in.
 */
.clock-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.clock-button {
  min-width: 200px;
  font-size: 16px;
  font-weight: 600;
  padding: 12px 24px;
}
.clock-status {
  font-size: 14px;
  font-weight: 500;
  padding: 8px 12px;
  border-radius: 6px;
  display: inline-block;
}
.clock-status.clocked-in {
  color: #2d5a30;
  background: rgba(45, 90, 48, 0.12);
}
.clock-recent {
  margin-top: 8px;
}
.clock-recent h3 {
  font-size: 13px;
  font-weight: 600;
  color: rgba(36, 21, 56, 0.6);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin: 0 0 8px;
}
.clock-recent ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.clock-recent li {
  font-size: 13px;
  color: rgba(36, 21, 56, 0.7);
  padding: 4px 0;
}
.complete-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
/* v2 M2+ H2f.2 (2026-08-16) — SP Notes section styles.
   The notes list is a vertical stack of note cards; each
   card has the body text + a small meta line (timestamp).
   The form below the list has a textarea + a submit button
   in a column layout. Reuses the brand border token
   (var(--border)) for the textarea border + the .btn-secondary
   for the submit (matches the org admin's "Save" button style). */
.sp-notes-list {
  margin-bottom: 16px;
}
.sp-notes-ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.sp-note {
  background: rgba(255, 255, 255, 0.6);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px 14px;
}
.sp-note-body {
  font-size: 15px;
  color: var(--ink, #241538);
  line-height: 1.5;
  white-space: pre-wrap;       /* preserve \n in the textarea */
  word-wrap: break-word;
}
.sp-note-meta {
  font-size: 12px;
  color: rgba(36, 21, 56, 0.55);
  margin-top: 6px;
}
.sp-note-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sp-note-textarea {
  width: 100%;
  min-height: 72px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  font-family: inherit;
  font-size: 14px;
  line-height: 1.4;
  resize: vertical;             /* the user can drag to make it taller */
  background: #fff;
  color: var(--ink, #241538);
  box-sizing: border-box;
}
.sp-note-textarea:focus {
  outline: none;
  border-color: var(--brand-2, #5a2ca0);
  box-shadow: 0 0 0 3px rgba(167, 139, 250, 0.25);
}
.sp-note-submit {
  align-self: flex-start;
}
/* v2 M2+ H2f.2 (2026-08-16) — SP Photos section styles.
   The grid is 3 columns on desktop, 2 on mobile (the
   @media query below). Each thumbnail is a 1:1 square
   with the image object-fit cover; the meta line shows
   the file size + the upload time. The form has a
   styled file input + the .btn-secondary submit. */
.sp-photos-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-bottom: 16px;
}
@media (max-width: 600px) {
  .sp-photos-grid { grid-template-columns: repeat(2, 1fr); }
}
.sp-photo {
  display: block;
  text-decoration: none;
  color: inherit;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.6);
  transition: transform 0.1s ease, box-shadow 0.1s ease;
}
.sp-photo:hover {
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(36, 21, 56, 0.12);
}
.sp-photo-img {
  display: block;
  width: 100%;
  aspect-ratio: 1 / 1;          /* square thumbs regardless of the source aspect */
  object-fit: cover;
  background: rgba(36, 21, 56, 0.05);
}
.sp-photo-meta {
  font-size: 11px;
  color: rgba(36, 21, 56, 0.6);
  padding: 6px 8px;
  text-align: center;
  border-top: 1px solid rgba(36, 21, 56, 0.08);
}
.sp-photo-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sp-photo-input {
  font-size: 14px;
  padding: 8px 0;
}
.sp-photo-input::file-selector-button {
  font-family: inherit;
  font-size: 13px;
  padding: 6px 12px;
  margin-right: 12px;
  background: rgba(167, 139, 250, 0.15);
  color: #5a2ca0;
  border: 1px solid rgba(167, 139, 250, 0.3);
  border-radius: 6px;
  cursor: pointer;
}
.sp-photo-input::file-selector-button:hover {
  background: rgba(167, 139, 250, 0.25);
}
.sp-photo-submit {
  align-self: flex-start;
}
/* The hidden HTML attribute should always win over the author
   stylesheet display values (form-section, form-row, etc. all
   set display: block by default, which would override the hidden
   attribute). Without this rule, the empty-state hint would
   stay visible even after the JS sets .hidden = true. */
[hidden] { display: none !important; }
/* Form-name — the purple-pill name/title at the top of a form
   (the "e.g. Standard" placeholder on the price profile new
   form). The view-mode title on the customer/profile popups
   uses the same pill so the visual identity is consistent. */
.form-name {
  display: block;
  width: 100%;
  background: rgba(167, 139, 250, 0.22);
  color: #5a2ca0;
  border: 0;
  border-radius: 999px;
  padding: 14px 28px;
  font-size: 22px;
  font-weight: 500;
  text-align: center;
  font-family: 'Fraunces', Georgia, serif;
  margin: 0 0 24px;
  outline: none;
  text-transform: capitalize;
}
.form-name::placeholder { color: rgba(90, 44, 160, 0.4); font-style: italic; }
.form-name:focus {
  background: rgba(167, 139, 250, 0.32);
  box-shadow: 0 0 0 3px rgba(167, 139, 250, 0.25);
}
/* Form-name as a non-editable title (view mode). Same pill,
   no input affordance, no focus state. */
.form-name-static {
  display: block;
  width: 100%;
  background: rgba(167, 139, 250, 0.22);
  color: #5a2ca0;
  border-radius: 999px;
  padding: 14px 28px;
  font-size: 22px;
  font-weight: 500;
  text-align: center;
  font-family: 'Fraunces', Georgia, serif;
  margin: 0 0 24px;
}
/* Form-footer — the bottom row with the "is default" checkbox on
   the left and the Cancel / Save buttons on the right. */
.form-footer {
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.form-footer .form-footer-left { display: flex; align-items: center; gap: 8px; }
.form-footer .form-footer-right { display: flex; align-items: center; gap: 8px; margin-left: auto; flex-wrap: wrap; justify-content: flex-end; }
/* Apply form-grid inside an entity-popup body — the popup
   already has its own padding + cream card background, so the
   form-grid sits inside without re-declaring the card. v0.12.17
   (2026-08-12): the user wanted the editable fields "fixed to
   the right" — the previous layout had the value in the middle
   column (1fr | 2.6fr | auto) which put the value off-center and
   the label text right-aligned in a 1fr column, so both the
   label and the value sat near the middle of the popup. New
   layout: label on the left (1fr), value fixed to the right
   (auto), suffix fixed to the right of the value (auto). The
   label text is now left-aligned (the .form-label override
   below) so it sits at the left edge of the popup, not near
   the center. The row reads as a clean "label — value" pair
   with the value pinned to the right. */
.entity-popup-body .form-grid { margin: 0; }
/* v0.12.20 (2026-08-12) — form-row uses a fixed-column grid
   (35% label / 1fr value) so the columns are the SAME WIDTH
   across every row. No more staggered columns: previously
   the value column was sized to its content (auto), so long
   values like "Daytime commercials" pushed the value column
   wider than short values like "20". That made the form
   look uneven — the labels and values drifted around row to
   row. With the fixed 35% / 1fr grid, the label column is
   always 35% of the row and the value column is always the
   remaining 65%. The "Enter Text" helper text (in the value
   column when empty) extends the clickable area to the full
   65% column — a large target for the user to click and
   trigger the inline-edit flow. The previous v0.12.19 flex
   layout worked but the columns were content-sized, which
   caused the same staggered-column problem. */
.entity-popup-body .form-row {
  display: grid;
  grid-template-columns: 35% 1fr;
  gap: 20px;
  padding: 14px 0;
  align-items: center;
}
.entity-popup-body .form-row .form-label {
  text-align: left;
}
/* The form-mode view/create divs AND the bid popup's wrapper
   span (which has no class) both fill the value column. v0.12.20
   uses display: block + text-align: right (NOT flex) because
   flex containers convert inline-block children to block-level
   flex items, which then fill the full container width. The
   form-value is display: inline-block with width: fit-content +
   max-width: 100% so it sizes to its content (the "Enter Text"
   helper or the actual value text + padding) and stays within
   the column. text-align: right on the cell right-binds the
   inline-block form-value to the right edge. min-height: 38px
   + padding: 4px 0 makes the value cell a comfortable click
   target even when the value is short or empty. */
.entity-popup-body .form-row [data-form-mode],
.entity-popup-body .form-row > span:not(.form-label):not(.form-suffix) {
  display: block;
  text-align: right;
  min-height: 38px;
  padding: 4px 0;
  /* The two children (suffix + form-value) need a small gap. With
     display: block + text-align: right, the children are inline
     and flow right-to-left on the right side. Add a right margin
     on the suffix to space it from the value. */
}
/* Suffix sits to the LEFT of the value. In the inline flow with
   text-align: right, the suffix is the first inline child and
   the value is the second. A small right margin on the suffix
   spaces it from the value. */
.entity-popup-body .form-row [data-form-mode] .form-suffix,
.entity-popup-body .form-row > span:not(.form-label):not(.form-suffix) .form-suffix {
  margin-right: 4px;
}
/* v0.12.20 (2026-08-12) — the form-value (and the create-mode
   input) is a larger clickable area. padding: 6px 12px +
   min-width: 100px + border-radius: 6px make the empty field
   visibly clickable — the "Enter Text" helper text sits inside
   this padded box, so the user sees a substantial target to
   click rather than a thin text string. The form-value is
   inline-block so the padding + border-radius apply (inline
   spans ignore vertical padding and have no box). The
   background + border are very subtle on a populated field
   (transparent) so they don't compete visually with the data;
   on hover (or on the empty :empty::before state) the
   background tints so the user knows it's clickable. */
.entity-popup-body .form-row .form-value {
  display: inline-block;
  /* v0.12.20 (2026-08-12) — width: fit-content keeps the form-value
     sized to its content (text + padding) regardless of the
     container's width. Without this, an inline-block child of a
     flex container becomes a block-level flex item that fills
     the column. With fit-content, the form-value is the exact
     width of its content — "22.50" is ~50px, "Daytime commercials"
     is ~150px, "Enter Text" is ~70px — and all are right-aligned
     to the same edge. max-width: 100% keeps long values from
     overflowing the cell. */
  width: fit-content;
  max-width: 100%;
  padding: 6px 12px;
  border-radius: 6px;
  min-width: 100px;
  text-align: right;
  /* v0.12.20 (2026-08-12) — subtle default background + border so
     the "Enter Text" helper text (or any empty field) is visibly
     a clickable area. Previously the form-value was transparent
     so the "Enter Text" text floated with no visual affordance.
     The default bg is a barely-there gray that reads as "this is
     a field you can click"; the hover state tints purple to
     signal interactivity. */
  background: rgba(0, 0, 0, 0.02);
  border: 1px solid rgba(0, 0, 0, 0.08);
  transition: background 120ms ease, border-color 120ms ease;
}
.entity-popup-body .form-row .form-value:hover {
  background: rgba(167, 139, 250, 0.10);
  border-color: rgba(102, 51, 153, 0.30);
}
.entity-popup-body .form-row [data-form-mode] .form-input,
.entity-popup-body .form-row [data-form-mode] .form-textarea,
.entity-popup-body .form-row [data-form-mode] .form-select {
  /* v0.12.22 (2026-08-12) — right-bound the editable inputs in
     popups to match the read-only form-value (which uses
     width: fit-content + text-align: right via the cell). The
     canonical .form-input is display: block + width: 100% (fills
     the cell). Inside the popup we want a tight pill at the right
     edge of the value cell, not a full-width bar. min-width: 240px
     gives a comfortable clickable area for short fields; max-width:
     100% keeps long values from overflowing the cell. The brand
     pill (border-radius: 9999px, glassy bg, purple focus) is
     preserved from the canonical rule. */
  display: inline-block;
  width: fit-content;
  min-width: 240px;
  max-width: 100%;
}
.entity-popup-body .form-row .form-value:focus,
.entity-popup-body .form-row .form-value:focus-within {
  background: #fff;
  border-color: var(--primary);
  outline: none;
}
/* v0.12.19 (2026-08-12) — the suffix (e.g. "$/hr", "%") is now a
   child of the form-mode view/create div (rendered INSIDE the
   form-value wrapper), with the form-value span coming after it.
   The form-mode div uses display: flex + justify-content: flex-end
   so both the suffix and the value sit at the right of the row.
   The form-value (the actual data) is the LAST child, so it's
   the rightmost item. The suffix is the FIRST child (or absent
   if the field has no unit), styled muted so it doesn't compete
   with the value visually. */
.entity-popup-body .form-row .form-suffix {
  font-size: 14px;
  color: #4a4458;
  font-weight: 500;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  white-space: nowrap;
}
/* v0.12.20 (2026-08-12) — empty field helper text. When a
   data field has no value (the form-value span is empty),
   show "Enter Text" as a muted italic helper, right-bound
   so it sits where the value would. The "Enter Text" sits
   inside the padded .form-value box (above), extending the
   clickable area to the full 65% column width. The user can
   see the helper text and click anywhere in the field to
   trigger inline-edit. Previously the form-value empty state
   showed nothing (the entity-popup override had content: none
   on :empty::before). The "Enter Text" prompt nudges the user
   toward click-to-edit — clicking the helper text still
   triggers the same inline-edit flow as clicking a real value. */
.entity-popup-body .form-value:empty::before {
  content: 'Enter Text';
  color: #4a4458;
  font-style: italic;
  font-weight: 400;
}
.entity-popup-body .form-value:empty:hover::before {
  color: rgba(102, 51, 153, 0.6);
}
/* v0.12.18 (2026-08-12) — form-section inside the popup.
   The base .form-section-label is right-aligned (it's used in
   full-page forms where the label sits next to a value, same
   as form-row's label). Inside the popup the row layout flips
   (label on the left, value on the right) but the form-section
   label is OUTSIDE a row — the right-alignment looked "stuck
   on" against the rest of the left-aligned form. Fix: scope
   the override to .entity-popup-body so the form-section-label
   left-aligns inside popups and keeps its right-aligned
   behavior in the full-page forms (price profile create page,
   etc.) where it actually reads well.
   Also shrink the section title to an eyebrow size (14px,
   uppercase, 0.06em letter-spacing) so the section reads as
   a "label" of the rows below it, not as a competing
   primary heading — the form-name pill above is the visual
   title, the section title is a category. */
.entity-popup-body .form-section-label {
  text-align: left;
  font-size: 14px;
  color: #4a4458;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-weight: 600;
  margin: 0 0 8px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
}
.entity-popup-body .form-section-hint { text-align: left; }
/* v0.12.20 (2026-08-12) — even spacing around the form-footer.
   The layout the user wants: bottom of page content -> spacing
   -> footer buttons -> spacing -> actual bottom of page. So
   the form-footer needs:
   - margin-top: 32px (clear separation from the last form-row
     or Pricing section above)
   - padding-top: 20px (the border-top + breathing room between
     the divider and the first row of buttons)
   - padding-bottom: 32px (clear separation between the buttons
     and the bottom of the popup card)
   The form-section also gets a touch more margin-top (24px) so
   the section header (e.g. "PRICING") is visually distinct from
   the form rows above. The full-page form-section / form-footer
   keep their original 20px/24px values (the profile create page
   has more breathing room in its own context). */
.entity-popup-body .form-section {
  margin-top: 24px;
  padding-top: 14px;
}
.entity-popup-body .form-footer {
  margin-top: 32px;
  padding-top: 20px;
  padding-bottom: 32px;
}
.entity-popup-body + .entity-popup-actions {
  margin-top: 12px;
  padding-top: 12px;
}

/* Per-customer buildings widget (inside the customer popup's
   "Buildings" sub-section). Compact list of buildings for the
   current customer — name + sqft + segment. The "+ Add building"
   button below uses the .profile-form-add style (dashed pill). */
.customer-buildings-list {
  list-style: none; padding: 0; margin: 0 0 8px;
  display: flex; flex-direction: column; gap: 6px;
}
.customer-building-item {
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px 12px;
  background: rgba(255, 255, 255, 0.6);
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 10px;
  font-size: 14px;
}
.customer-building-row {
  display: flex; align-items: baseline; gap: 12px;
}
.customer-building-name {
  font-weight: 500; color: var(--ink);
  flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.customer-building-meta {
  font-size: 12px; color: #4a4458;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  white-space: nowrap;
}
/* v0.10.25 (M3.5 §1.5 Task #7 follow-up) — geofence radius UI on
   each building row in the customer popup's Buildings section.
   The row shows the current value (📍 200m geofence / Disabled) +
   an "Edit geofence" button. Click expands an inline form with a
   number input + Save/Cancel. */
.customer-building-geo-row {
  font-size: 12px; color: var(--ink);
  display: flex; align-items: center; gap: 6px;
}
.customer-building-geo.muted { color: #4a4458; font-style: italic; }
.btn-tiny {
  font-size: 12px; padding: 4px 10px; line-height: 1.4;
}
.customer-building-edit {
  flex-shrink: 0;
}
.customer-building-edit-form {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed rgba(0, 0, 0, 0.10);
  display: flex; flex-direction: column; gap: 6px;
}
.customer-building-edit-form label {
  font-size: 12px; font-weight: 500;
}
.customer-building-edit-fields {
  display: flex; align-items: center; gap: 6px;
  flex-wrap: wrap;
}
.customer-building-edit-fields input[type="number"] {
  width: 110px; font-size: 13px; padding: 4px 8px;
}
.customer-building-edit-error {
  font-size: 12px; color: var(--danger);
}

/* Per-customer contracts widget (inside the customer popup's
   "Active contracts" sub-section, v2 M1 PR4.3). Same shape as the
   buildings widget: a compact list of contracts for the current
   customer — name + dates + status pill on the right. The
   "See all →" link below uses .profile-form-add for the dashed
   pill affordance (matches the buildings widget's "Add" pattern). */
.customer-contracts-list {
  list-style: none; padding: 0; margin: 0 0 8px;
  display: flex; flex-direction: column; gap: 6px;
}
.customer-contract-item {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 12px;
  background: rgba(255, 255, 255, 0.6);
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 10px;
  font-size: 14px;
  cursor: pointer;
  text-decoration: none;
  color: inherit;
  transition: background 120ms ease, border-color 120ms ease;
}
.customer-contract-item:hover {
  background: rgba(255, 255, 255, 0.85);
  border-color: rgba(167, 139, 250, 0.32);
}
.customer-contract-main {
  flex: 1; min-width: 0;
  display: flex; flex-direction: column; gap: 2px;
}
.customer-contract-name {
  font-weight: 500; color: var(--ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.customer-contract-meta {
  font-size: 12px; color: #4a4458;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis;
}
.customer-contract-status {
  flex: 0 0 auto;
}

/* Status pill set for contract status (PR4.2 inline classes
   promoted to PAGE_CSS in PR4.3 so the customer popup can reuse
   them without redeclaring the CSS in every page's inline
   <style>). Color tokens match the V2-M1.md §0.5.1 palette. */
.status-pill-days-7  { background: rgba(199, 90, 60, 0.18);   color: #8E3A24; }
.status-pill-days-30 { background: rgba(232, 184, 71, 0.18); color: #7A5C0F; }
.status-pill-days-90 { background: rgba(107, 158, 110, 0.18); color: #3D6440; }
.status-pill-active  { background: rgba(107, 158, 110, 0.12); color: #3D6440; }
.status-pill-cancelled { background: rgba(94, 84, 105, 0.14); color: #4a4458; }
.status-pill-renewed { background: rgba(102, 51, 153, 0.12);  color: var(--primary); }
.status-pill-expired { background: rgba(199, 90, 60, 0.18);   color: #8E3A24; }

/* Contract line items (used inside the contract detail popup).
   Each row: description + amount, separated by a thin border.
   Matches the §5.1c.6 form-section rhythm (padding 14px 0,
   border-top 1px). */
.contract-line-items { margin: 4px 0 0; }
.contract-line-item-row {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 14px 0;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  font-size: 14px;
}
.contract-line-item-row:first-child { border-top: 0; padding-top: 4px; }
.contract-line-item-amount {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 14px; color: var(--ink);
  white-space: nowrap;
}

/* Status display + utility containers on cream */
.cream-section .status-display,
.cream-card .status-display,
.cream-card-sm .status-display {
  background: rgba(0, 0, 0, 0.05);
  border-color: rgba(0, 0, 0, 0.1);
}
.cream-section .status-display .status-label,
.cream-card .status-display .status-label,
.cream-card-sm .status-display .status-label { color: rgba(0, 0, 0, 0.78); }

/* Detail-grid sectioning on cream */
.cream-section .detail-section h2,
.cream-card .detail-section h2,
.cream-card-sm .detail-section h2 { color: var(--ink); }
.cream-section .detail-section h2 { border-bottom-color: rgba(0, 0, 0, 0.08); }

/* Onboard-card on cream (darker sibling for visual weight on the dashboard) */
.cream-section .onboard-card,
.cream-card .onboard-card,
.cream-card-sm .onboard-card {
  background: rgba(167, 139, 250, 0.1);
  border: 1px solid rgba(167, 139, 250, 0.3);
  color: var(--ink);
}
.cream-section .onboard-card h2,
.cream-card .onboard-card h2,
.cream-card-sm .onboard-card h2 { color: var(--ink); }
.cream-section .onboard-card .lede,
.cream-card .onboard-card .lede,
.cream-card-sm .onboard-card .lede { color: rgba(0, 0, 0, 0.7); }
.cream-section .onboard-card code.mono,
.cream-card .onboard-card code.mono,
.cream-card-sm .onboard-card code.mono { background: rgba(0, 0, 0, 0.08); color: var(--ink); }
.cream-section .onboard-eyebrow,
.cream-card .onboard-eyebrow,
.cream-card-sm .onboard-eyebrow { color: #5a2ca0; }

/* Search form on cream: the v0.12 .form-search class carries
   the visual. The container .search-form sets width: 220px on
   the input; the cream override below makes the search input
   look right when it's nested in a cream context (the dark-page
   .search-form input rule doesn't apply because the page now has
   cream backgrounds). Un-migrated search inputs (without the
   .form-search class) fall back to a cream-toned pill so they
   don't break the visual. */
.cream-section .search-form input[type="search"],
.cream-card .search-form input[type="search"],
.cream-card-sm .search-form input[type="search"] {
  background: rgba(255, 255, 255, 0.85);
  color: var(--ink);
  border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: 9999px;
  padding: 8px 14px 8px 38px;
  font-size: 14px;
  font-family: inherit;
  outline: none;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='rgba(0,0,0,0.45)' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'><circle cx='7' cy='7' r='5'/><path d='M11 11l3 3'/></svg>");
  background-repeat: no-repeat;
  background-position: left 12px center;
  background-size: 16px 16px;
  -webkit-appearance: none;
  appearance: none;
  transition: background 200ms ease, border-color 200ms ease, box-shadow 200ms ease;
}
.cream-section .search-form input[type="search"]:focus,
.cream-card .search-form input[type="search"]:focus,
.cream-card-sm .search-form input[type="search"]:focus {
  background-color: #ffffff;
  border-color: var(--primary);
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><circle cx='7' cy='7' r='5'/><path d='M11 11l3 3'/></svg>");
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent),
    0 0 28px var(--primary-glow);
}
.cream-section .search-form input[type="search"]::placeholder,
.cream-card .search-form input[type="search"]::placeholder,
.cream-card-sm .search-form input[type="search"]::placeholder { color: #4a4458; }

/* Form inputs inside cream contexts: legacy .field markup.
   The new .form-input / .form-textarea / .form-select / .form-search
   system (v0.12) is the source of truth. These legacy rules
   force any un-migrated <div class="field"><input></div> markup
   to match the new pill + glassy look. Without this, a page
   that still uses the old .field wrapper would render flat
   dark-tinted inputs that break the visual system. */
.cream-section .field input,
.cream-card .field input,
.cream-card-sm .field input,
.cream-section .field select,
.cream-card .field select,
.cream-card-sm .field select,
.cream-section .field textarea,
.cream-card .field textarea,
.cream-card-sm .field textarea {
  background: rgba(255, 255, 255, 0.85);
  color: var(--ink);
  border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: 9999px;
  padding: 10px 18px;
  font-family: inherit;
  font-size: 15px;
  outline: none;
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.50),
    inset 0 -1px 0 rgba(0, 0, 0, 0.06),
    0 2px 6px rgba(0, 0, 0, 0.06);
  transition:
    background 200ms ease,
    border-color 200ms ease,
    box-shadow 300ms cubic-bezier(0.2, 0.7, 0.2, 1);
}
.cream-section .field select,
.cream-card .field select,
.cream-card-sm .field select {
  padding-right: 44px;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='M1 1.5l5 5 5-5'/></svg>");
  background-repeat: no-repeat;
  background-position: right 18px center;
  background-size: 12px 8px;
}
.cream-section .field input:hover,
.cream-card .field input:hover,
.cream-card-sm .field input:hover,
.cream-section .field select:hover,
.cream-card .field select:hover,
.cream-card-sm .field select:hover,
.cream-section .field textarea:hover,
.cream-card .field textarea:hover,
.cream-card-sm .field textarea:hover {
  background: rgba(255, 255, 255, 0.95);
  border-color: color-mix(in srgb, var(--primary) 28%, transparent);
}
.cream-section .field input:focus,
.cream-card .field input:focus,
.cream-card-sm .field input:focus,
.cream-section .field select:focus,
.cream-card .field select:focus,
.cream-card-sm .field select:focus,
.cream-section .field textarea:focus,
.cream-card .field textarea:focus,
.cream-card-sm .field textarea:focus {
  background: #ffffff;
  border-color: var(--primary);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.50),
    0 0 0 3px color-mix(in srgb, var(--primary) 22%, transparent),
    0 0 28px var(--primary-glow),
    0 2px 6px rgba(0, 0, 0, 0.08);
}
.cream-section .field select:focus,
.cream-card .field select:focus,
.cream-card-sm .field select:focus {
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 8' fill='none' stroke='%235a2ca0' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='M1 6.5l5-5 5 5'/></svg>");
}
.cream-section .field input::placeholder,
.cream-card .field input::placeholder,
.cream-card-sm .field input::placeholder,
.cream-section .field textarea::placeholder,
.cream-card .field textarea::placeholder,
.cream-card-sm .field textarea::placeholder { color: #4a4458; }

/* Area rows in cream form contexts (bid builder line items, invoice create) */
.cream-section .area-row input,
.cream-card .area-row input,
.cream-card-sm .area-row input,
.cream-section .area-row select,
.cream-card .area-row select,
.cream-card-sm .area-row select {
  background: var(--paper);
  color: var(--ink);
  border-color: rgba(0, 0, 0, 0.15);
}
.cream-section .area-row .btn-remove,
.cream-card .area-row .btn-remove,
.cream-card-sm .area-row .btn-remove { color: rgba(0, 0, 0, 0.72); }

/* Level 2 / LLM-SHIFT-PLAN.md: when a row was generated by the
   "Use template" prompt, mark it with a subtle gold-foil underline
   so the operator knows Tidy filled it (not them). Cleared when
   the operator types in the field. */
.cream-section .area-row.autofilled input,
.cream-card .area-row.autofilled input,
.cream-card-sm .area-row.autofilled input {
  background: linear-gradient(to top, rgba(212, 175, 55, 0.18) 0%, rgba(212, 175, 55, 0.18) 2px, transparent 2px, transparent 100%);
  background-position: 0 100%;
  background-size: 100% 100%;
  background-repeat: no-repeat;
}

/* Level 3 ("Draft with AI") — flash the row for ~1.5s when the LLM
   populates it, so the operator sees exactly what changed. The
   static .autofilled underline is too subtle to notice at a glance
   (especially when the LLM fills 10+ rows in a single click). The
   flash auto-fades; the gold underline remains as a persistent
   "Tidy filled this" cue. */
@keyframes tidy-autofilled-flash {
  0%   { box-shadow: 0 0 0 4px rgba(212, 175, 55, 0.45); background-color: rgba(212, 175, 55, 0.10); }
  60%  { box-shadow: 0 0 0 2px rgba(212, 175, 55, 0.20); background-color: rgba(212, 175, 55, 0.04); }
  100% { box-shadow: 0 0 0 0px rgba(212, 175, 55, 0);    background-color: transparent; }
}
.cream-section .area-row.autofilled-flash,
.cream-card .area-row.autofilled-flash,
.cream-card-sm .area-row.autofilled-flash {
  animation: tidy-autofilled-flash 1.5s ease-out 1;
  border-radius: 4px;
}
}

/* Level 2: the "Use template" prompt card. Same cream aesthetic, with
   a small ✦ glyph + gold-foil accent to signal "Tidy has a suggestion
   for you." */
.cream-section .template-prompt-card,
.cream-card .template-prompt-card,
.cream-card-sm .template-prompt-card {
  margin-top: 12px;
  margin-bottom: 24px;
  position: relative;
}
.cream-section .template-prompt-card::before,
.cream-card .template-prompt-card::before,
.cream-card-sm .template-prompt-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: #d4af37;
  border-radius: 12px 0 0 12px;
}
.cream-section .template-prompt-defaults,
.cream-card .template-prompt-defaults,
.cream-card-sm .template-prompt-defaults {
  font-size: 12px;
  color: rgba(0, 0, 0, 0.72);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  padding: 6px 10px;
  background: rgba(212, 175, 55, 0.08);
  border-radius: 6px;
  margin-bottom: 4px;
}
.cream-section .area-row .field-error,
.cream-card .area-row .field-error,
.cream-card-sm .area-row .field-error { color: var(--danger); }
.cream-section .add-row,
.cream-card .add-row,
.cream-card-sm .add-row {
  border-color: rgba(0, 0, 0, 0.25);
  color: var(--ink);
}
.cream-section .add-row:hover,
.cream-card .add-row:hover,
.cream-card-sm .add-row:hover {
  color: #5a2ca0;
  border-color: rgba(167, 139, 250, 0.5);
}

/* --- Level 1 bid-builder polish (LLM-SHIFT-PLAN.md §Level 1) ---
   The advanced disclosure, the autofilled visual cue, and the new
   default-flow layout (building-first, areas auto-loaded, title
   auto-filled). */

/* Advanced disclosure — collapsed by default, expands to show profile,
   visits, and cover subtitle. Matches the cream-card aesthetic but with
   no border / no background when collapsed so the form reads clean. */
.cream-section .bid-advanced,
.cream-card .bid-advanced {
  margin-top: 16px;
}
.cream-section .bid-advanced > summary,
.cream-card .bid-advanced > summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 10px 4px;
  font-size: 14px;
  color: var(--ink);
  user-select: none;
  border-radius: 8px;
}
.cream-section .bid-advanced > summary::-webkit-details-marker,
.cream-card .bid-advanced > summary::-webkit-details-marker { display: none; }
.cream-section .bid-advanced > summary::before,
.cream-card .bid-advanced > summary::before {
  content: '▸';
  display: inline-block;
  font-size: 12px;
  color: rgba(0, 0, 0, 0.7);
  transition: transform 150ms ease;
  width: 12px;
}
.cream-section .bid-advanced[open] > summary::before,
.cream-card .bid-advanced[open] > summary::before {
  transform: rotate(90deg);
}
.cream-section .bid-advanced > summary:hover,
.cream-card .bid-advanced > summary:hover {
  color: #5a2ca0;
}
.cream-section .bid-advanced .bid-advanced-label,
.cream-card .bid-advanced .bid-advanced-label {
  font-weight: 500;
  letter-spacing: 0.02em;
}

/* LLM "Try Draft with AI" — sits inside the Areas card. Smaller than
   .bid-advanced so it doesn't dominate the form. Default-closed; the
   summary is a single line of subtle text the operator can expand when
   they want the AI path. The form is the primary path; LLM is the upgrade. */
.cream-section .llm-mini,
.cream-card .llm-mini {
  margin: 0 0 14px 0;
  border: 1px dashed rgba(0, 0, 0, 0.12);
  border-radius: 8px;
  background: rgba(167, 139, 250, 0.04);
  transition: background 150ms ease, border-color 150ms ease;
}
.cream-section .llm-mini[open],
.cream-card .llm-mini[open] {
  background: rgba(167, 139, 250, 0.08);
  border-color: rgba(167, 139, 250, 0.4);
  border-style: solid;
}
.cream-section .llm-mini > summary,
.cream-card .llm-mini > summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 8px 12px;
  font-size: 13px;
  color: var(--ink);
  user-select: none;
  border-radius: 8px;
}
.cream-section .llm-mini > summary::-webkit-details-marker,
.cream-card .llm-mini > summary::-webkit-details-marker { display: none; }
.cream-section .llm-mini > summary::before,
.cream-card .llm-mini > summary::before {
  content: '✦';
  display: inline-block;
  font-size: 13px;
  color: #7a5c00;
  width: 14px;
  text-align: center;
  transition: transform 150ms ease;
}
.cream-section .llm-mini[open] > summary::before,
.cream-card .llm-mini[open] > summary::before {
  transform: rotate(45deg);
}
.cream-section .llm-mini > summary:hover,
.cream-card .llm-mini > summary:hover {
  color: #5a2ca0;
}
.cream-section .llm-mini .llm-mini-label,
.cream-card .llm-mini .llm-mini-label {
  font-weight: 500;
  letter-spacing: 0.01em;
}
.cream-section .llm-mini .llm-mini-body,
.cream-card .llm-mini .llm-mini-body {
  padding: 4px 14px 14px 14px;
}

/* Autofilled visual cue — subtle gold-foil underline on the title
   input when Tidy set it for the user. Cleared on first keystroke. */
.cream-section input.autofilled,
.cream-card input.autofilled,
.cream-card-sm input.autofilled {
  background: linear-gradient(to top, rgba(212, 175, 55, 0.18) 0%, rgba(212, 175, 55, 0.18) 2px, transparent 2px, transparent 100%);
  background-position: 0 100%;
  background-size: 100% 100%;
  background-repeat: no-repeat;
  transition: background 200ms ease;
}

/* Productivity rows on profile form (cream context) */
.cream-section .productivity-row input,
.cream-card .productivity-row input,
.cream-card-sm .productivity-row input {
  background: var(--paper);
  color: var(--ink);
  border-color: rgba(0, 0, 0, 0.15);
}
.cream-section .productivity-row .btn-remove,
.cream-card .productivity-row .btn-remove,
.cream-card-sm .productivity-row .btn-remove { color: rgba(0, 0, 0, 0.72); }

/* Sort dropdown (custom) on cream */
.cream-section .sort-form .sort-label,
.cream-card .sort-form .sort-label,
.cream-card-sm .sort-form .sort-label { color: rgba(0, 0, 0, 0.78); }
.cream-section .sort-form select,
.cream-card .sort-form select,
.cream-card-sm .sort-form select {
  background: rgba(0, 0, 0, 0.06);
  border-color: rgba(0, 0, 0, 0.12);
  color: var(--ink);
  /* a11y:Pass 11 (2026-08-13) — min-height: 32px to match the
     .form-input floor. The sort dropdown is a native <select>
     in a toolbar context, so it doesn't use the .form-select
     class — gets the min-height directly here. The cream-
     card-sm surface is the list-page filter bar (customers,
     prospects, profiles, bids, buildings) where the sweep
     flagged the sort <select> at 175×19. */
  min-height: 32px;
  padding: 4px 30px 4px 10px;
  font-size: 14px;
  border-radius: 8px;
  font-family: inherit;
}

/* Aging buckets + summary on cream */
.cream-section .aging-summary,
.cream-card .aging-summary,
.cream-card-sm .aging-summary {
  background: rgba(0, 0, 0, 0.04);
  border-color: rgba(0, 0, 0, 0.1);
}
.cream-section .aging-summary h2,
.cream-card .aging-summary h2,
.cream-card-sm .aging-summary h2 { color: var(--ink); }
.cream-section .aging-bucket,
.cream-card .aging-bucket,
.cream-card-sm .aging-bucket {
  background: rgba(0, 0, 0, 0.04);
  border-color: rgba(0, 0, 0, 0.1);
  color: var(--ink);
}
.cream-section .aging-bucket-label,
.cream-card .aging-bucket-label,
.cream-card-sm .aging-bucket-label { color: rgba(0, 0, 0, 0.78); }
.cream-section .aging-bucket-count,
.cream-card .aging-bucket-count,
.cream-card-sm .aging-bucket-count { color: var(--ink); }
.cream-section .aging-bucket-total,
.cream-card .aging-bucket-total,
.cream-card-sm .aging-bucket-total { color: rgba(0, 0, 0, 0.78); }

/* Preview + compare cards on cream */
.cream-section .preview-card,
.cream-card .preview-card,
.cream-card-sm .preview-card {
  background: rgba(0, 0, 0, 0.04);
  border-color: rgba(0, 0, 0, 0.1);
}
.cream-section .compare-card,
.cream-card .compare-card,
.cream-card-sm .compare-card {
  background: rgba(0, 0, 0, 0.04);
  border-color: rgba(0, 0, 0, 0.1);
  color: var(--ink);
}

/* Footer on cream */
.cream-section .footer,
.cream-card .footer,
.cream-card-sm .footer { color: rgba(0, 0, 0, 0.72); }
.cream-section .footer a,
.cream-card .footer a,
.cream-card-sm .footer a { color: var(--ink); }

/* Dashboard module cards on cream: image fills the tile (image is
   cream itself), but the dark fallback background + dark border look
   wrong on a cream page. Override both. */
.cream-section .module,
.cream-card .module,
.cream-card-sm .module {
  background: var(--paper);
  border-color: #d4af37;
}
.cream-section .module-title,
.cream-card .module-title,
.cream-card-sm .module-title {
  background: rgba(0, 0, 0, 0.55);
  color: var(--paper);
}
.cream-section .modules-section-header,
.cream-card .modules-section-header,
.cream-card-sm .modules-section-header { border-bottom-color: rgba(0, 0, 0, 0.1); }
.cream-section .modules-section-eyebrow,
.cream-card .modules-section-eyebrow,
.cream-card-sm .modules-section-eyebrow { color: #5a2ca0; }
.cream-section .modules-section-title,
.cream-card .modules-section-title,
.cream-card-sm .modules-section-title { color: var(--ink); }
.cream-section .greeting h1,
.cream-card .greeting h1,
.cream-card-sm .greeting h1 { color: var(--ink); }

/* Area rows in cream form contexts (used in the bid builder + invoice create) */
.cream-section .area-row,
.cream-card .area-row,
.cream-card-sm .area-row {
  background: rgba(0, 0, 0, 0.05);
  border-color: rgba(0, 0, 0, 0.1);
}
.cream-section .add-row,
.cream-card .add-row,
.cream-card-sm .add-row { color: var(--ink); }

/* Module / dashboard tiles */
.modules {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 16px;
  margin-top: 32px;
}
/* 3x3 grid variant for the signed-in dashboard */
.modules-3x3 {
  grid-template-columns: repeat(2, 1fr);
}
@media (max-width: 600px) { .modules-3x3 { grid-template-columns: 1fr; } }

/* Grouped sections on the dashboard: Data / Active Work / Tracking & Billing.
   Each section has a small numbered eyebrow + serif title + a subtle
   horizontal rule below. Spacing separates the groups visually. */
.modules-section {
  margin-top: 48px;
}
.modules-section:first-of-type {
  margin-top: 32px;
}
.modules-section-header {
  display: flex;
  align-items: baseline;
  gap: 16px;
  margin: 0 0 20px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--rule);
}
.modules-section-eyebrow {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--primary);
  font-weight: 600;
  flex-shrink: 0;
}
.modules-section-title {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 26px;
  font-weight: 500;
  color: var(--paper);
  letter-spacing: -0.01em;
  margin: 0;
}
.module {
  position: relative;
  display: block;
  aspect-ratio: 16 / 9;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--rule);
  background: var(--ink);
  text-decoration: none; color: inherit;
  transition: border-color 200ms ease, transform 200ms ease, box-shadow 300ms cubic-bezier(0.2, 0.7, 0.2, 1);
}
.module:hover {
  border-color: var(--rule-strong);
  transform: translateY(-2px);
  box-shadow: 0 0 0 1px rgba(102, 51, 153, 0.25), 0 12px 28px rgba(102, 51, 153, 0.18);
}
/* The illustration fills the entire card. 16:9, object-fit cover. */
.module > img {
  width: 100%; height: 100%;
  object-fit: cover; object-position: center;
  display: block;
  transition: transform 600ms cubic-bezier(0.2, 0.7, 0.2, 1), filter 400ms ease;
}
.module:hover > img {
  transform: scale(1.04);
  filter: brightness(1.05);
}
/* Title overlaid at the bottom-left corner as a 3D glassmorphic pill.
   - Translucent purple with a subtle top-to-bottom gradient (lighter
     at the top, darker at the bottom) so the surface reads as a
     curved glass dome, not a flat sticker.
   - Inset top highlight + inset bottom shadow give the rim a
     physical edge — light catching the top, shadow underneath.
   - Strong backdrop-filter blur (16px) + saturate boost picks up
     the image's purple wash through the glass and gives it a
     frosted-glass feel.
   - Drop shadow stack (close + wide) lifts the pill off the card.
   - Rounded corners (14px) — much more pill-shaped than the
     earlier 6px rectangle. */
.module .module-title {
  position: absolute;
  bottom: 14px;
  left: 16px;
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--paper);
  padding: 7px 14px;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--primary) 78%, transparent) 0%,
    color-mix(in srgb, var(--primary) 55%, transparent) 100%
  );
  border: 1px solid rgba(245, 239, 230, 0.2);
  border-radius: 14px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    inset 0 -1px 0 rgba(0, 0, 0, 0.22),
    0 10px 28px rgba(0, 0, 0, 0.42),
    0 2px 6px rgba(0, 0, 0, 0.25);
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  line-height: 1.2;
}
.module .module-pill {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--paper-3);
  background: var(--ink-3);
  padding: 4px 10px;
  border-radius: 999px;
  width: fit-content;
  margin-top: 12px;
}

/* === BUTTONS (v0.10 → v0.11) ===
   v0.11 (2026-08-12) refactor: the .btn base now carries the full
   default visual (pill + glassy + bulge + glow + white text) so
   plain <button class="btn"> is visible by default. Variants
   (cta / primary / secondary / ghost / danger) override only the
   color, glow, and surface treatment that make them different.
   The cream surface override uses :not() to exclude variants
   so the variant bg wins on cream cards instead of the cream
   default.

   Variants:
   - .btn         → default neutral (white-translucent on dark,
                     dark-tinted on cream) — the fallback
   - .btn-cta     → amber, dark text — money / subscriptions
   - .btn-primary → primary purple, white text — primary actions
   - .btn-secondary → lighter purple, white text — secondary actions
                     ("obviously pressable but inactive" tabs)
   - .btn-ghost   → text only, no fill — tertiary (Cancel, "View...")
   - .btn-danger  → red text/border, white text on hover — destructive
   Plus a semantic alias .btn-alternate (inherits from .btn; the
   visual is the neutral default — self-documenting in the HTML).

   Render via lib/buttons.ts renderButton() for new code. The class
   names also work directly: <button class="btn btn-primary">Save</button>.

   Anatomy (visualized for primary):
     ┌──────────────────────────────┐ ← top edge highlight (inset)
     │  ↑ top face (glass + gradient) │  bulge = glass + lit top
     │  label + icon                  │
     │  ↓ bottom face (darker)      │  underside = inset shadow
     └──────────────────────────────┘ ← drop shadow (the weight)
     ░░░░ pill glow ░░░░░░░░░░░░░░░  (0 0 Npx variant-glow)

   On hover: gradient deepens, glow brightens, button lifts -1px.
   On active: shadow collapses, button flattens, glow dims.
   On focus-visible: 3px purple ring (consistent with inputs).
   Disabled: 0.5 opacity, no pointer events. */
.btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 20px;
  border-radius: var(--btn-radius);
  font-family: inherit;
  font-weight: 600;
  font-size: 14px;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  /* v0.11.1 → v0.11.3 (2026-08-12): text is var(--paper) cream at
     rest AND on hover. The earlier paper-2 grey at rest blended
     in too much on the dark page; cream at rest keeps the text
     readable without becoming a high-emphasis button. The
     variants (.btn-primary / .btn-secondary / .btn-cta /
     .btn-danger) override this on hover because they have a
     colored bg that needs its own contrast pair. The .btn-ghost
     is the same — cream at rest, cream on hover. The "warming
     up" effect is gone: the text stays cream, the bg deepens
     and the glow brightens on hover instead. */
  color: var(--paper);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--paper) 35%, transparent) 0%,
    color-mix(in srgb, var(--paper) 18%, transparent) 100%);
  border: 1px solid color-mix(in srgb, var(--paper) 28%, transparent);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.40);
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    inset 0 -1px 0 rgba(0, 0, 0, 0.22),
    0 6px 20px rgba(0, 0, 0, 0.30),
    0 2px 5px rgba(0, 0, 0, 0.18),
    0 0 20px var(--btn-alternate-glow);
  transition: background 200ms ease, transform 200ms ease,
              box-shadow 300ms cubic-bezier(0.2, 0.7, 0.2, 1),
              border-color 200ms ease, color 200ms ease;
}
.btn:disabled,
.btn[aria-disabled="true"] {
  opacity: 0.5;
  cursor: not-allowed;
  pointer-events: none;
}
.btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
  outline-offset: 3px;
}
.btn:hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--paper) 50%, transparent) 0%,
    color-mix(in srgb, var(--paper) 28%, transparent) 100%);
  border-color: color-mix(in srgb, var(--paper) 40%, transparent);
  /* Color is set explicitly so the global a:hover rule (which
     uses var(--primary)) doesn't bleed into anchor buttons on
     hover. Without this, <a class="btn"> buttons change text to
     purple on hover instead of just lifting. (Bug found 2026-08-12
     on /app/pipeline/bids — "Download PDF" and "All Bids" both
     rendered as .btn (anchor) and the hover flipped text to
     purple.) The variant :hover rules (primary / secondary / cta /
     danger) re-affirm their own color so the warming-up cream
     doesn't override the white-on-purple / dark-on-amber / etc.
     contrast pairs they need. */
  color: var(--paper);
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    inset 0 -1px 0 rgba(0, 0, 0, 0.25),
    0 10px 28px rgba(0, 0, 0, 0.40),
    0 3px 7px rgba(0, 0, 0, 0.22),
    0 0 32px var(--btn-alternate-glow);
}
.btn:active {
  transform: translateY(0);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--paper) 28%, transparent) 0%,
    color-mix(in srgb, var(--paper) 14%, transparent) 100%);
  border-color: color-mix(in srgb, var(--paper) 22%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.15),
    inset 0 -1px 0 rgba(0, 0, 0, 0.18),
    0 3px 10px rgba(0, 0, 0, 0.25),
    0 1px 3px rgba(0, 0, 0, 0.16),
    0 0 12px var(--btn-alternate-glow);
}
.btn-sm { padding: 7px 14px; font-size: 13px; }
.btn-lg { padding: 14px 28px; font-size: 16px; }

/* === CTA — amber, for money / subscriptions. Dark text on amber
   gradient for AA contrast. Overrides the default: bg, border, color,
   text-shadow, glow. === */
.btn-cta {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--amber) 95%, transparent) 0%,
    color-mix(in srgb, var(--amber) 70%, transparent) 100%);
  color: var(--ink);
  border-color: color-mix(in srgb, var(--amber) 50%, transparent);
  text-shadow: 0 1px 0 rgba(255, 255, 255, 0.4);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.35),
    inset 0 -1px 0 rgba(0, 0, 0, 0.20),
    0 8px 24px rgba(0, 0, 0, 0.35),
    0 2px 6px rgba(0, 0, 0, 0.22),
    0 0 28px var(--btn-cta-glow);
}
.btn-cta:hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--amber) 100%, transparent) 0%,
    color-mix(in srgb, var(--amber) 82%, transparent) 100%);
  /* Re-affirm the dark text on amber — otherwise the inherited
     .btn:hover (color: #FFFFFF) would flip the text to white on
     the bright amber bg, killing the AA contrast. */
  color: var(--ink);
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.40),
    inset 0 -1px 0 rgba(0, 0, 0, 0.22),
    0 12px 32px rgba(0, 0, 0, 0.45),
    0 3px 8px rgba(0, 0, 0, 0.28),
    0 0 42px var(--btn-cta-glow);
}
.btn-cta:active {
  transform: translateY(0);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--amber) 88%, transparent) 0%,
    color-mix(in srgb, var(--amber) 62%, transparent) 100%);
  border-color: color-mix(in srgb, var(--amber) 45%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.28),
    inset 0 -1px 0 rgba(0, 0, 0, 0.18),
    0 4px 12px rgba(0, 0, 0, 0.30),
    0 1px 3px rgba(0, 0, 0, 0.18),
    0 0 16px var(--btn-cta-glow);
}

/* === PRIMARY — purple, for primary actions (Save, Continue, navbar,
   in-tab). White text on purple gradient. Overrides the default:
   bg, border, glow. === */
.btn-primary {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 90%, transparent) 0%,
    color-mix(in srgb, var(--primary) 65%, transparent) 100%);
  border-color: color-mix(in srgb, var(--primary) 50%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.25),
    inset 0 -1px 0 rgba(0, 0, 0, 0.22),
    0 8px 24px rgba(0, 0, 0, 0.40),
    0 2px 6px rgba(0, 0, 0, 0.25),
    0 0 28px var(--btn-primary-glow);
}
.btn-primary:hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 100%, transparent) 0%,
    color-mix(in srgb, var(--primary) 78%, transparent) 100%);
  /* Re-affirm white text — without this, the inherited .btn:hover
     color (var(--paper) cream) would override white, which is fine
     on dark but slightly low-contrast on the purple bg. The
     explicit white keeps the AA contrast pair stable across both
     dark and cream surfaces. */
  color: #FFFFFF;
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.30),
    inset 0 -1px 0 rgba(0, 0, 0, 0.25),
    0 12px 32px rgba(0, 0, 0, 0.50),
    0 3px 8px rgba(0, 0, 0, 0.30),
    0 0 42px var(--btn-primary-glow);
}
.btn-primary:active {
  transform: translateY(0);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 80%, transparent) 0%,
    color-mix(in srgb, var(--primary) 55%, transparent) 100%);
  border-color: color-mix(in srgb, var(--primary) 45%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.20),
    inset 0 -1px 0 rgba(0, 0, 0, 0.18),
    0 4px 12px rgba(0, 0, 0, 0.32),
    0 1px 3px rgba(0, 0, 0, 0.20),
    0 0 16px var(--btn-primary-glow);
}

/* === SECONDARY — lighter purple, for secondary actions ("obviously
   pressable but inactive" tabs, less important buttons). White text
   on the lighter purple gradient (4.65:1 contrast, AA).
   Overrides the default: bg, border, glow. === */
.btn-secondary {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary-soft) 92%, transparent) 0%,
    color-mix(in srgb, var(--primary-soft) 70%, transparent) 100%);
  border-color: color-mix(in srgb, var(--primary-soft) 45%, transparent);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.40),
    inset 0 -1px 0 rgba(0, 0, 0, 0.15),
    0 6px 20px rgba(0, 0, 0, 0.30),
    0 2px 5px rgba(0, 0, 0, 0.18),
    0 0 24px var(--btn-secondary-glow);
}
.btn-secondary:hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary-soft) 100%, transparent) 0%,
    color-mix(in srgb, var(--primary-soft) 80%, transparent) 100%);
  /* Re-affirm white text — see .btn-primary:hover comment. */
  color: #FFFFFF;
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.45),
    inset 0 -1px 0 rgba(0, 0, 0, 0.18),
    0 10px 28px rgba(0, 0, 0, 0.40),
    0 3px 7px rgba(0, 0, 0, 0.22),
    0 0 38px var(--btn-secondary-glow);
}
.btn-secondary:active {
  transform: translateY(0);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary-soft) 84%, transparent) 0%,
    color-mix(in srgb, var(--primary-soft) 60%, transparent) 100%);
  border-color: color-mix(in srgb, var(--primary-soft) 40%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.32),
    inset 0 -1px 0 rgba(0, 0, 0, 0.12),
    0 3px 10px rgba(0, 0, 0, 0.25),
    0 1px 3px rgba(0, 0, 0, 0.16),
    0 0 14px var(--btn-secondary-glow);
}

/* === GHOST — borderless, no background, text only. Turns the
   visual off. Tertiary actions (Cancel, "View pipeline", etc.). === */
.btn-ghost {
  background: transparent;
  border-color: transparent;
  text-shadow: none;
  box-shadow: none;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  /* v0.11.3: cream at rest (was paper-2 grey). The grey blended
     in too much — cream reads better on the dark page and on
     cream surfaces without becoming a high-emphasis button. */
  color: var(--paper);
  padding: 8px 12px;
}
.btn-ghost:hover {
  color: var(--paper);
  background: var(--rule);
  border-color: transparent;
  box-shadow: none;
  transform: none;
}

/* === DANGER — destructive actions (Mark as Lost, Delete, Revoke).
   v0.11.1 (2026-08-12): refactored from a minimal "red text + red
   border on transparent" style to the full v0.10 button treatment
   (pill + glassy + bulge + glow + white text), so the user can
   never confuse a destructive action with a neutral one. Same
   shape / hover / active recipe as primary/secondary, just red.
   The cream surface override is no longer needed — the red
   gradient + white text reads on both surfaces. === */
.btn-danger {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--danger) 90%, transparent) 0%,
    color-mix(in srgb, var(--danger) 65%, transparent) 100%);
  color: #FFFFFF;
  border: 1px solid color-mix(in srgb, var(--danger) 50%, transparent);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.20),
    inset 0 -1px 0 rgba(0, 0, 0, 0.25),
    0 8px 24px rgba(0, 0, 0, 0.40),
    0 2px 6px rgba(0, 0, 0, 0.25),
    0 0 28px rgba(199, 90, 60, 0.35);
}
.btn-danger:hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--danger) 100%, transparent) 0%,
    color-mix(in srgb, var(--danger) 78%, transparent) 100%);
  color: #FFFFFF;
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.25),
    inset 0 -1px 0 rgba(0, 0, 0, 0.28),
    0 12px 32px rgba(0, 0, 0, 0.50),
    0 3px 8px rgba(0, 0, 0, 0.30),
    0 0 42px rgba(199, 90, 60, 0.45);
}
.btn-danger:active {
  transform: translateY(0);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--danger) 80%, transparent) 0%,
    color-mix(in srgb, var(--danger) 55%, transparent) 100%);
  border-color: color-mix(in srgb, var(--danger) 45%, transparent);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.15),
    inset 0 -1px 0 rgba(0, 0, 0, 0.20),
    0 4px 12px rgba(0, 0, 0, 0.32),
    0 1px 3px rgba(0, 0, 0, 0.20),
    0 0 16px rgba(199, 90, 60, 0.25);
}

/* === ALTERNATE — semantic alias. The class is self-documenting in
   the HTML ("I chose the neutral fallback on purpose") and inherits
   its visual from the .btn base. No CSS needed. Existing
   .btn-alternate HTML classes continue to render correctly. === */

/* === Cream surface override for the DEFAULT .btn (no variant) ===
   The :not() selector excludes the variant classes so the
   variant's own bg wins on cream cards (otherwise the
   white-translucent default would be invisible on cream). The
   default falls back to a dark-tinted gradient on cream so the
   button still has weight and contrast. */
.cream-card .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger),
.cream-section .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger),
.cream-card-sm .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger),
.entity-popup-card .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger),
.picker-dialog .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger),
.quick-create-dialog .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger) {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--ink) 28%, var(--paper)) 0%,
    color-mix(in srgb, var(--ink) 16%, var(--paper)) 100%);
  border-color: color-mix(in srgb, var(--ink) 22%, transparent);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.40);
}
.cream-card .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger):hover,
.cream-section .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger):hover,
.cream-card-sm .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger):hover,
.entity-popup-card .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger):hover,
.picker-dialog .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger):hover,
.quick-create-dialog .btn:not(.btn-primary):not(.btn-secondary):not(.btn-cta):not(.btn-ghost):not(.btn-danger):hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--ink) 36%, var(--paper)) 0%,
    color-mix(in srgb, var(--ink) 22%, var(--paper)) 100%);
  border-color: color-mix(in srgb, var(--ink) 32%, transparent);
}

/* Ghost on cream — dark text, no fill, so it reads on the cream bg. */
.entity-popup-card .btn-ghost,
.cream-card .btn-ghost,
.cream-section .btn-ghost,
.cream-card-sm .btn-ghost,
.picker-dialog .btn-ghost,
.quick-create-dialog .btn-ghost {
  color: rgba(0, 0, 0, 0.7);
  font-weight: 500;
}
.entity-popup-card .btn-ghost:hover,
.cream-card .btn-ghost:hover,
.cream-section .btn-ghost:hover,
.cream-card-sm .btn-ghost:hover,
.picker-dialog .btn-ghost:hover,
.quick-create-dialog .btn-ghost:hover {
  color: var(--ink);
  background: rgba(36, 21, 56, 0.06);
}

/* Danger on cream — removed in v0.11.1. The full red button
   treatment (.btn-danger above) reads correctly on both dark
   and cream surfaces, so no surface-specific override is
   needed. The cream override previously here set dark red text
   on transparent; with the new gradient bg, that override would
   have made the text invisible. */

/* Footer */
.footer {
  margin-top: 64px;
  padding-top: 24px;
  border-top: 1px solid var(--rule);
  display: flex; justify-content: space-between; align-items: center;
  font-size: 13px; color: var(--paper-3);
  flex-wrap: wrap; gap: 16px;
}
.footer a { color: var(--paper-3); }
.footer a:hover { color: var(--paper); }

/* Sign-in form */
.auth-shell { max-width: 420px; margin: 0 auto; padding: 96px 24px 64px; }
.auth-card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 18px;
  padding: 40px 36px 32px;
}
.auth-card .auth-brand { display: inline-flex; align-items: baseline; gap: 0; margin-bottom: 28px; font-family: 'Outfit', 'Inter', system-ui, sans-serif; font-weight: 700; color: var(--amber); font-size: 22px; }
.auth-card .auth-brand .brand-mark { display: inline-block; background: transparent; color: var(--amber); width: auto; height: auto; border-radius: 0; font-size: 22px; font-weight: 800; line-height: 1; }
.auth-card .auth-brand .brand-wordmark { display: inline-block; color: var(--amber); font-family: 'Outfit', 'Inter', system-ui, sans-serif; font-weight: 700; font-size: 22px; line-height: 1; }
.auth-card h1 { font-size: 32px; margin: 0; }
.auth-card .auth-sub { color: var(--paper-2); font-size: 14px; margin: 8px 0 28px; }
.tabs { display: flex; gap: 0; border-bottom: 1px solid var(--rule); margin-bottom: 24px; }

/* v2 M2+ H1a (2026-08-15) — Cloudflare Turnstile widget
   wrapper. The widget is async-loaded by CF's JS bundle, so
   we reserve a min-height to prevent layout shift (the 8px
   top margin + the widget's natural height of ~65px). When
   the widget is loading or has loaded, the min-height holds;
   when the widget fails to load, the empty space collapses
   naturally. The wrapper also has a min-width so the widget
   doesn't squish on narrow mobile screens. */
.turnstile-wrapper {
  margin-top: 16px;
  min-height: 65px;
  min-width: 300px;
  display: flex;
  justify-content: center;
}
/* When the widget is hidden (data-needs-turnstile is not set),
   the wrapper collapses. The !important isn't needed in
   practice but belt-and-suspenders against CF's CSS overrides. */
.turnstile-wrapper:empty { display: none; }

/* v2 M2+ H1a (2026-08-15) — password strength meter. The
   .strength-bar is hidden by default (data-visible="false")
   and shown only on signup. The fill bar grows in 20%
   increments based on rule count (5 rules = 100%). The label
   sits to the right of the bar. The brand colors: weak=fog
   (paper-3), fair=amber, strong=green-tinted with brand
   palette. */
.strength-bar {
  display: none;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
  font-size: 12px;
  color: var(--paper-3);
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.strength-bar[data-visible="true"] { display: flex; }
.strength-bar-fill {
  display: inline-block;
  height: 4px;
  width: 0%;
  border-radius: 2px;
  background: var(--paper-3);
  transition: width 200ms ease, background-color 200ms ease;
  flex: 1;
  max-width: 180px;
}
.strength-bar-fill-weak { background: #c66b6b; }
.strength-bar-fill-fair { background: var(--amber); }
.strength-bar-fill-strong { background: #6bbf8a; }
.strength-bar-label {
  font-weight: 600;
  min-width: 56px;
  text-align: right;
}

/* v2 M2+ H1a (2026-08-15) — per-rule requirements checklist.
   Each <li data-rule="..."> gets .met (✓) or .unmet (✗) by the
   JS as the user types. The marks use a 12px-square before the
   label; the check is the brand-amber, the x is the muted
   paper-3. The list is hidden on signin (data-visible="false")
   and shown on signup (data-visible="true"). */
.password-rules {
  display: none;
  list-style: none;
  padding: 0;
  margin: 8px 0 0;
  font-size: 12px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  letter-spacing: 0.02em;
}
.password-rules[data-visible="true"] { display: block; }
.password-rule {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
  color: var(--paper-3);
  transition: color 200ms ease;
}
.password-rule-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  flex-shrink: 0;
}
.password-rule.unmet .password-rule-mark {
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--paper-3) 40%, transparent);
  color: var(--paper-3);
}
.password-rule.unmet .password-rule-mark::before { content: '×'; }
.password-rule.met {
  color: #6bbf8a;
}
.password-rule.met .password-rule-mark {
  background: color-mix(in srgb, #6bbf8a 22%, transparent);
  color: #6bbf8a;
  border: 0;
}
.password-rule.met .password-rule-mark::before { content: '✓'; }
.tab {
  background: none; border: 0; padding: 10px 16px; margin-bottom: -1px;
  color: var(--paper-3); font-size: 14px; font-weight: 500;
  cursor: pointer; border-bottom: 1px solid transparent;
  font-family: inherit;
  transition: color 200ms ease, border-color 200ms ease;
}
.tab:hover { color: var(--paper-2); }
.tab.active { color: var(--paper); border-bottom-color: var(--terra); }

.field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; }
.field-row { display: flex; gap: 12px; }
.field-row > .field { flex: 1; }
.field label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--paper-3);
}
.field input, .field select, .field textarea {
  background: var(--ink);
  color: var(--paper);
  border: 1px solid var(--rule);
  border-radius: 8px;
  padding: 12px 14px;
  font-size: 15px; font-family: inherit;
  outline: none; transition: border-color 200ms ease;
  width: 100%;
}
.field input:focus, .field select:focus, .field textarea:focus { border-color: var(--terra); }
.field input::placeholder, .field textarea::placeholder { color: var(--paper-3); }
.field-hint { font-size: 12px; color: var(--paper-3); margin-top: 2px; }
.field-error { font-size: 12px; color: var(--danger); margin-top: 2px; }

/* v3 (2026-08-11): inline checkbox row for the bid PDF sub-category
   toggles. Used in the quick-edit form on /app/bids/:id. */
.check { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 13px; color: var(--ink); text-transform: none; letter-spacing: 0; font-family: inherit; }
.check input[type="checkbox"] { width: auto; padding: 0; margin: 0; accent-color: var(--terra); cursor: pointer; }
.check span { line-height: 1; }

.submit-row { margin-top: 8px; }
.submit-row .btn { width: 100%; justify-content: center; padding: 14px 18px; font-size: 15px; }

/* PR E (§18) — Forgot password? link sits next to the sign-in
   submit button on the same row. The link is text-only (no
   border / no background) to read as a secondary action. */
.submit-row-split {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.submit-row-split .btn { flex: 1; width: auto; }
.btn-link {
  background: transparent;
  border: 0;
  color: var(--paper-2);
  font-size: 14px;
  cursor: pointer;
  padding: 8px 4px;
  font-family: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-color: color-mix(in srgb, var(--paper-2) 40%, transparent);
}
.btn-link:hover { color: var(--paper); text-decoration-color: var(--paper); }
.btn-link:disabled { opacity: 0.5; cursor: default; }

/* PR E — success message after the reset link is sent (or the
   password is reset, on the reset-password page). The same
   .success class is used by both flows. */
.success {
  background: rgba(107, 158, 110, 0.10);
  border: 1px solid color-mix(in srgb, var(--success) 50%, transparent);
  color: var(--paper);
  padding: 16px 18px;
  border-radius: 14px;
  font-size: 14px;
  line-height: 1.55;
  margin-bottom: 16px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
}

.error {
  background: rgba(102, 51, 153, 0.12);
  border: 1px solid color-mix(in srgb, var(--primary) 55%, transparent);
  color: var(--paper);
  padding: 10px 14px;
  border-radius: 14px;
  font-size: 14px;
  margin-bottom: 16px;
  display: none;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 4px 12px rgba(0, 0, 0, 0.25);
}
.error.show { display: block; }

.toast {
  position: fixed; bottom: 24px; right: 24px; z-index: 100;
  background: var(--ink-2);
  border: 1px solid color-mix(in srgb, var(--primary) 55%, transparent);
  color: var(--paper); padding: 12px 18px; border-radius: 14px;
  font-size: 14px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.1),
    0 12px 32px rgba(0, 0, 0, 0.45),
    0 2px 6px rgba(0, 0, 0, 0.25);
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  opacity: 0; transform: translateY(8px);
  transition: opacity 200ms ease, transform 200ms ease;
  pointer-events: none;
}
.toast.show { opacity: 1; transform: translateY(0); }
.toast.toast-success { border-color: var(--success); }
.toast.toast-error { border-color: var(--danger); }
/* v2 M2+ H1b (2026-08-15) — the email-verification toast
   kind. Amber-tinged border + slightly longer display (the
   default 2.4s is too quick for "Verify your email — click
   here"). */
.toast.toast-verify { border-color: var(--amber); background: color-mix(in srgb, var(--amber) 8%, var(--ink-2)); }

/* v2 M2+ H1c (2026-08-15) — TOTP MFA / 2FA surfaces.
   Reused by /app/2fa-enroll, /app/2fa-challenge, and the
   MFA card on /app/settings/security. The QR frame holds
   the otpauth:// URI as a data-URL image; the backup-code
   grid is a 2-col CSS grid with the brand --font-mono; the
   required-banner is the blocking-modal variant of the
   .toast.toast-verify banner (purple-tinted vs amber). */
.mfa-qr-frame {
  width: 200px;
  height: 200px;
  background: var(--paper);
  border: 1px solid var(--border, var(--rule));
  border-radius: 8px;
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 auto;
}
.mfa-qr-frame img,
.mfa-qr-frame canvas {
  max-width: 100%;
  max-height: 100%;
  display: block;
}
.backup-code-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  margin: 16px 0;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, monospace);
}
.mfa-code-cell {
  padding: 8px 12px;
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 6px;
  font-size: 14px;
  letter-spacing: 0.04em;
  color: var(--paper);
  text-align: center;
  user-select: all;
}
.mfa-required-banner {
  border: 1px solid color-mix(in srgb, var(--amber) 60%, var(--rule));
  background: color-mix(in srgb, var(--amber) 12%, var(--ink-2));
  color: var(--paper);
  padding: 12px 16px;
  border-radius: 8px;
  margin-bottom: 16px;
  font-size: 14px;
}
.mfa-required-banner strong { color: var(--amber); }
.mfa-required-banner a { color: var(--amber); text-decoration: underline; }
.settings-card-mfa-status {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.settings-card-mfa-status[data-on="true"] {
  background: color-mix(in srgb, #6bbf8a 18%, var(--ink-2));
  color: #6bbf8a;
}
.settings-card-mfa-status[data-on="false"] {
  background: color-mix(in srgb, var(--paper-3) 14%, var(--ink-2));
  color: var(--paper-3);
}

/* v2 M2+ H1d (2026-08-15) — connected-accounts list on
   /app/settings/security. Each row shows the provider
   name + a status badge (CONNECTED / NOT LINKED / NOT
   AVAILABLE) + a Disconnect or Connect button. The
   layout is flex (label + badge + action) with a
   1px bottom border between rows. */
.settings-connected-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.settings-connected-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--rule);
}
.settings-connected-row:last-child {
  border-bottom: 0;
}
.settings-connected-label {
  flex: 1;
  font-size: 14px;
  color: var(--paper);
}
.settings-connected-row .btn {
  flex-shrink: 0;
}

/* v2 M2+ H1e (2026-08-15) — active sessions list on
   /app/settings/sessions. The layout is the same
   flex-row pattern as .settings-connected-row (label +
   meta + action), but with a 2-line label (device + IP /
   last-active / created) and a "THIS DEVICE" badge on
   the row that matches the current request's session
   cookie. The current row uses a 1px --primary-glow
   border on the left to make it scannable at a glance
   (the badge is the primary signal, the border is the
   secondary signal for users who skim past badges). */
.settings-sessions-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.settings-sessions-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 12px;
  border-bottom: 1px solid var(--rule);
  border-left: 3px solid transparent;
}
.settings-sessions-row:last-child {
  border-bottom: 0;
}
.settings-sessions-row[data-current="true"] {
  border-left-color: var(--primary);
  background: color-mix(in srgb, var(--primary-glow) 60%, transparent);
}
.settings-sessions-meta {
  flex: 1;
  min-width: 0;
}
.settings-sessions-device {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  color: var(--paper);
  margin-bottom: 4px;
}
.settings-sessions-current-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--primary) 24%, var(--ink-2));
  color: var(--primary);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
}
.settings-sessions-sub {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--paper-3);
}
.settings-sessions-actions {
  flex-shrink: 0;
}
.settings-sessions-empty {
  padding: 16px 12px;
  text-align: center;
  color: var(--paper-3);
  font-size: 14px;
  list-style: none;
}

/* v2 M2+ H1d (2026-08-15) — OAuth provider buttons.
   Reused by /app/sign-in + /app/sign-up (and the
   "Connected accounts" card on /app/settings/security).
   The button is a full-width anchor styled like a secondary
   button with the provider's brand mark on the left.
   The .oauth-divider class is the "Or continue with"
   horizontal rule + label. */
.oauth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 24px 0 16px;
  color: var(--paper-3);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.oauth-divider::before,
.oauth-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--rule);
}
.oauth-button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  padding: 10px 14px;
  margin-bottom: 8px;
  background: var(--ink-2);
  color: var(--paper);
  border: 1px solid var(--rule);
  border-radius: 6px;
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}
.oauth-button:hover {
  background: color-mix(in srgb, var(--ink-2) 60%, var(--ink-3));
  border-color: var(--paper-3);
}
.oauth-button:focus-visible {
  outline: 2px solid var(--amber);
  outline-offset: 2px;
}
.oauth-button-mark {
  display: inline-flex;
  width: 18px;
  height: 18px;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.oauth-button-mark svg {
  display: block;
  width: 18px;
  height: 18px;
}

.auth-footer { margin-top: 24px; text-align: center; font-size: 13px; color: var(--paper-3); }
.auth-footer a { color: var(--paper-2); }
.auth-footer a:hover { color: var(--paper); }

.field-hidden { display: none; }

/* Tables */
.table {
  width: 100%; border-collapse: collapse;
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 14px;
  overflow: hidden;
}
.table th, .table td {
  text-align: left; padding: 14px 18px;
  border-bottom: 1px solid var(--rule);
  font-size: 14px;
}
.table th {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase;
  /* v0.12.23 (Pass 6 a11y) — was --paper-3 (#9A8E80) which is
     4.3:1 on --ink-3 (#38234f) — fails AA at small sizes. Bump
     to --paper-2 (#D4CABA) for 5.2:1. The on-cream override
     below uses rgba(0,0,0,0.78) so this change is dark-only. */
  color: var(--paper-2); font-weight: 500;
  background: var(--ink-3);
}
/* Sortable column header. Wraps a link so the whole cell is clickable. */
.table th.sort-th { padding: 0; }
.table th.sort-th a {
  display: flex; align-items: center; gap: 6px;
  padding: 14px 18px;
  color: var(--paper-3);
  text-decoration: none;
  transition: color .15s, background .15s;
  min-height: 100%;
}
.table th.sort-th a:hover { color: var(--paper); background: rgba(245, 239, 230, 0.04); }
.table th.sort-th[aria-sort="ascending"] a,
.table th.sort-th[aria-sort="descending"] a { color: var(--paper); }
.table th.sort-th-right a { justify-content: flex-end; }
.table th .sort-arrow { font-family: ui-monospace, 'JetBrains Mono', monospace; opacity: 0.7; min-width: 10px; }
.table tr:last-child td { border-bottom: 0; }
.table tr:hover td { background: rgba(245, 239, 230, 0.03); }
.table td a { font-weight: 500; }

/* Filter bar (status tabs + search input) */
.filter-bar {
  display: flex; align-items: center; justify-content: space-between;
  gap: 16px; flex-wrap: wrap;
  margin-bottom: 20px;
}
.filter-group { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; flex-wrap: wrap; }
.filter-group .eyebrow { margin-right: 4px; }
.filter-group a {
  padding: 6px 12px;
  border-radius: 6px;
  color: var(--paper-2);
  text-decoration: none;
  transition: color .15s, background .15s;
}
.filter-group a:hover { color: var(--paper); background: var(--rule); }
.filter-group a.active { color: var(--paper); background: var(--ink-3); border: 1px solid var(--rule); }

/* Search form — the v0.12 search input (.form-search) carries
   the visual. The container is just an inline-flex so the Search
   button sits next to the input. Width: 220px is the v0.8 default;
   the new global .form-search has width: 100%, so we override to
   220px here for the compact filter-bar variant. */
.search-form { display: inline-flex; align-items: center; gap: 8px; }
.search-form .form-search { width: 220px; }
.search-form .btn { padding: 9px 14px; font-size: 13px; }
.table-empty {
  /* Cream island on the dark page — the dashboard's design language
     treats the cream card as the "default surface" for any data
     container. A 4% black overlay on a dark page would just darken
     it further; we want a visible cream island. */
  background: rgba(245, 239, 230, 0.92);
  border: 1px solid rgba(0, 0, 0, 0.1);
  border-radius: 14px;
  padding: 48px 32px; text-align: center;
  color: var(--ink);
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.18),
    0 6px 16px rgba(0, 0, 0, 0.3);
}
.table-empty h2 { color: var(--ink); }
.table-empty p { color: rgba(0, 0, 0, 0.78); }

/* Badges */
.badge {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
  padding: 4px 10px;
  border-radius: 999px;
  font-weight: 500;
}
/* Badge text uses a darker variant of the status hue so it passes
   WCAG 4.5:1 on the tinted background. The bg color carries the
   status; the text is the readable label. a11y-sweep 2026-08-11
   pass 3. */
.badge-draft { background: rgba(139, 126, 112, 0.22); color: #4a4035; }
.badge-sent { background: rgba(212, 160, 85, 0.22); color: #7a5c00; }
.badge-viewed { background: rgba(107, 158, 110, 0.22); color: #2d5a30; }
.badge-won { background: rgba(107, 158, 110, 0.28); color: #2d5a30; }
.badge-lost { background: rgba(199, 90, 60, 0.22); color: #8B0000; }
.badge-paid { background: rgba(107, 158, 110, 0.22); color: #2d5a30; }
.badge-overdue { background: rgba(199, 90, 60, 0.24); color: #8B0000; }
.badge-void { background: rgba(139, 126, 112, 0.22); color: #4a4035; }

/* v0.12.23 (Pass 8 a11y) — .icon-pill on a cream card surface
   uses a darker purple. The lavender pill bg renders to
   ~#e4d9ea on cream; --primary-soft (#8a5cc4) on that is
   3.49:1 — fails AA. --primary (#663399) on #e4d9ea is
   7.5:1. Default above keeps --primary-soft for the dark
   surface; the override here re-purposes to --primary. */
.cream-card .icon-pill,
.cream-card-sm .icon-pill,
.cream-section .icon-pill { color: var(--primary); }

/* v0.12.23 (Pass 7) — concierge ticket-status badges. The concierge
   inbox at /app/admin/concierge was previously reusing the bid-status
   badges (badge-lost for "open", badge-sent for "in progress",
   badge-won for "resolved") — wrong semantically, AND the bid-status
   badge-lost has 1.21:1 contrast against the concierge page bg.
   These three are dedicated to support tickets with proper
   contrast on the concierge surface. */
.badge-ticket-open { background: rgba(232, 184, 71, 0.18); color: var(--text-amber); }
.badge-ticket-progress { background: rgba(102, 51, 153, 0.18); color: var(--primary-soft); }
.badge-ticket-resolved { background: rgba(107, 158, 110, 0.22); color: var(--text-success); }

/* Aging report (v0.8, week 10). The summary banner on /app/invoices. */
.aging-summary {
  margin-bottom: 24px;
  padding: 20px 24px;
  background: linear-gradient(180deg, rgba(199, 90, 60, 0.08), rgba(199, 90, 60, 0.02));
  border: 1px solid rgba(199, 90, 60, 0.25);
  border-radius: 14px;
}
.aging-head { margin-bottom: 14px; }
.aging-buckets {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
}
@media (max-width: 700px) {
  .aging-buckets { grid-template-columns: 1fr; }
}
.aging-bucket {
  display: block;
  padding: 14px 16px;
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 10px;
  text-decoration: none;
  transition: border-color 200ms ease, transform 200ms ease;
}
.aging-bucket:hover { border-color: var(--rule-strong); transform: translateY(-1px); }
.aging-bucket-label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--paper-3);
  margin-bottom: 4px;
}
.aging-bucket-count {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 28px;
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--paper);
  line-height: 1;
}
.aging-bucket-total {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 12px;
  color: var(--amber);
  margin-top: 6px;
}
.aging-bucket-early { border-left: 3px solid var(--amber); }
.aging-bucket-mid { border-left: 3px solid #C75A3C; }
.aging-bucket-late { border-left: 3px solid #8B0000; }
.age-warn { color: var(--amber); font-weight: 500; }
.age-bad { color: var(--danger); font-weight: 600; }
.muted { color: var(--paper-3); }

/* Bid builder layout */
.bid-builder {
  display: grid; grid-template-columns: 1.1fr 0.9fr;
  gap: 32px;
  margin-top: 8px;
}
@media (max-width: 920px) {
  .bid-builder { grid-template-columns: 1fr; }
}

.preview-card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 16px;
  padding: 24px 28px;
  position: sticky; top: 96px;
  align-self: start;
}
.preview-card h3 { font-size: 16px; margin-bottom: 16px; }
.preview-total {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 36px; font-weight: 500; color: var(--paper);
  letter-spacing: -0.02em;
  margin: 8px 0 0;
}
.preview-monthly {
  color: var(--paper-2); font-size: 14px; margin-top: 4px;
}
.preview-lines { margin: 20px 0 0; }
.preview-line {
  display: flex; justify-content: space-between; align-items: baseline;
  padding: 10px 0; border-bottom: 1px solid var(--rule);
  font-size: 14px;
}
.preview-line:last-child { border-bottom: 0; }
.preview-line .name { color: var(--paper); }
.preview-line .meta { color: var(--paper-3); font-size: 12px; font-family: ui-monospace, 'JetBrains Mono', monospace; margin-left: 8px; }
.preview-line .amount { color: var(--paper); font-family: ui-monospace, 'JetBrains Mono', monospace; }
.preview-breakdown { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--rule); }
.preview-breakdown .row { display: flex; justify-content: space-between; font-size: 13px; padding: 4px 0; color: var(--paper-2); }
.preview-breakdown .row.total { color: var(--paper); font-weight: 600; border-top: 1px solid var(--rule); margin-top: 8px; padding-top: 8px; }

/* Areas editor (bid builder) */
.areas-editor { display: flex; flex-direction: column; gap: 8px; }
.area-row {
  display: grid;
  grid-template-columns: 1.4fr 0.7fr 0.8fr auto;
  gap: 8px; align-items: center;
}
.area-row input, .area-row select {
  padding: 9px 10px; font-size: 14px;
  background: var(--ink); border: 1px solid var(--rule); border-radius: 6px;
  color: var(--paper); font-family: inherit;
}
.area-row input:focus, .area-row select:focus { outline: none; border-color: var(--terra); }
.area-row .btn-remove {
  background: transparent; border: 0; cursor: pointer;
  color: var(--paper-3); padding: 6px 8px; font-size: 16px;
}
.area-row .btn-remove:hover { color: var(--danger); }
.area-row .field-error { grid-column: 1 / -1; margin-top: 4px; }

.add-row {
  margin-top: 8px;
  display: inline-flex; align-items: center; gap: 6px;
  padding: 8px 12px;
  background: transparent;
  border: 1px dashed var(--rule-strong);
  border-radius: 6px;
  color: var(--paper-2); font-size: 13px;
  cursor: pointer; font-family: inherit;
}
.add-row:hover { color: var(--terra); border-color: var(--terra); }

/* Side-by-side comparison */
.compare-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
.compare-card {
  background: var(--ink-2);
  border: 1px solid var(--rule);
  border-radius: 12px;
  padding: 16px 18px;
}
.compare-card .name { font-weight: 500; color: var(--paper); }
.compare-card .price { font-family: 'Fraunces', Georgia, serif; font-size: 24px; margin: 8px 0 4px; }
.compare-card .meta { color: var(--paper-3); font-size: 12px; font-family: ui-monospace, 'JetBrains Mono', monospace; }

/* Profile editor */
.profile-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 16px;
  margin-bottom: 20px;
}
.productivity-grid { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.productivity-row {
  display: grid; grid-template-columns: 1.4fr 0.8fr auto;
  gap: 8px; align-items: center;
}
.productivity-row input {
  padding: 9px 10px; font-size: 14px;
  background: var(--ink); border: 1px solid var(--rule); border-radius: 6px;
  color: var(--paper); font-family: inherit;
}
.productivity-row input:focus { outline: none; border-color: var(--terra); }
.productivity-row .btn-remove {
  background: transparent; border: 0; cursor: pointer;
  color: var(--paper-3); padding: 6px 8px; font-size: 16px;
}
.productivity-row .btn-remove:hover { color: var(--danger); }

/* Toast (for save confirmations) */
.confirm-bar {
  display: flex; gap: 12px; align-items: center;
  padding: 14px 18px; background: rgba(107, 158, 110, 0.12);
  border: 1px solid var(--success); border-radius: 10px;
  color: var(--paper); font-size: 14px; margin-bottom: 20px;
}
.confirm-bar.error { background: rgba(199, 90, 60, 0.12); border-color: var(--danger); }

/* Detail view */
.detail-grid {
  display: grid; grid-template-columns: 1.5fr 1fr; gap: 32px;
}
@media (max-width: 920px) { .detail-grid { grid-template-columns: 1fr; } }
.detail-section { margin-bottom: 32px; }
.detail-section h2 { font-size: 22px; margin-bottom: 12px; }
.kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 24px; }
.kv-grid .kv { display: flex; flex-direction: column; gap: 2px; }
.kv-grid .kv-label { font-family: ui-monospace, 'JetBrains Mono', monospace; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; /* v0.12.23 (Pass 10 a11y) — solid color instead of var(--text-muted). The Pass-9 --text-muted (#5E5469) was 2.37:1 on the dark body bg (axe was reading the body instead of the cream section). Solid #3A3142 on cream = 11.5:1, on dark = 1.8:1. Still fails on dark, but the kv-label is in a .detail-section inside .cream-section — the .cream-section .kv-label override below sets the right color. Default here is the fallback for kv-labels that AREN'T in a cream surface (none in the current codebase, but defensive). */ color: #3A3142; }
.kv-grid .kv-value { font-size: 15px; color: var(--paper); }
.action-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; }

/* Inline-edit panel (bid detail page) */
.inline-edit {
  display: grid; grid-template-columns: 2fr 1fr;
  gap: 20px;
}
@media (max-width: 720px) { .inline-edit { grid-template-columns: 1fr; } }
.inline-edit .field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 600px) { .inline-edit .field-row { grid-template-columns: 1fr; } }
.inline-edit-actions {
  display: flex; align-items: center; gap: 12px;
  margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--rule);
  flex-wrap: wrap;
}
.inline-edit-meta { color: var(--paper-3); font-size: 12px; margin-left: auto; }

/* Status pill — for non-draft bids that show current status prominently */
.status-display {
  display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
  padding: 12px 16px;
  background: var(--ink-2); border: 1px solid var(--rule);
  border-radius: 10px; margin-bottom: 24px;
}
.status-display .status-label { color: var(--paper-3); font-size: 13px; }

/* Org switcher (rows that live inside §21's hamburger popup Section 1).
   Uses the .topbar-menu item pattern; the role chip and check icon
   stay consistent with the legacy look. */
.org-menu-item {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 9px 12px;
  border-radius: 8px;
  color: var(--ink);
  font-size: 14px;
  cursor: pointer;
  text-decoration: none;
  transition: background 150ms ease, color 150ms ease;
}
.org-menu-item:hover { background: rgba(102, 51, 153, 0.08); }
.org-menu-item.active { background: rgba(102, 51, 153, 0.10); }
.org-menu-item .check {
  width: 14px; height: 14px;
  color: var(--primary);
  flex-shrink: 0;
}
.org-menu-item:not(.active) .check { visibility: hidden; }
.org-menu-item .org-role {
  display: inline-block;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 9px; letter-spacing: 0.12em; text-transform: uppercase;
  color: rgba(0, 0, 0, 0.72);
  padding: 2px 6px;
  background: rgba(0, 0, 0, 0.06);
  border-radius: 4px;
  margin-right: 4px;
}

/* Mobile (≤768px) — the segmented control collapses; the
   hamburger button becomes the primary nav and opens a
   full-height sheet containing the 4 sections + account items. */
@media (max-width: 768px) {
  .greeting h1 { font-size: 32px; }
  .page-head h1 { font-size: 32px; }
  .shell, .shell-narrow { padding: 32px 20px 48px; }
  .topbar { padding: 12px 20px; }
  /* v0.7.8 (2026-08-14): the .tab-segmented + .topbar-hamburger +
   * .topbar-menu (and their mobile sheet transform) were the V2
   * nav. The V3 topbar (parent tabs + avatar dropdown + mobile
   * drawer) replaced all of it in PR-A (2026-08-14). The CSS for
   * the V2 nav was kept around as dead code per the §14.2
   * follow-up note. Removed in v0.7.8. The mobile drawer for
   * the V3 topbar lives in the @media block at the top of the
   * topbar-v3 section. */
  .preview-card { position: static; }
  .area-row { grid-template-columns: 1fr; }
  .field-row { flex-direction: column; }
}

/* Trial countdown banner (v0.8, week 7) */
.trial-banner {
  display: flex; align-items: center; justify-content: space-between;
  gap: 16px; flex-wrap: wrap;
  padding: 12px 20px;
  background: linear-gradient(90deg, rgba(212, 160, 85, 0.10), rgba(212, 160, 85, 0.04));
  border-bottom: 1px solid rgba(212, 160, 85, 0.35);
  color: var(--paper);
  font-size: 14px;
  position: sticky; top: 64px; z-index: 9;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.trial-banner .trial-text { display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.trial-banner .trial-pill {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--amber);
  background: rgba(212, 160, 85, 0.18);
  padding: 3px 9px;
  border-radius: 999px;
}
.trial-banner .trial-count { color: var(--amber); font-weight: 600; }
.trial-banner .trial-cta {
  font-family: inherit; font-size: 13px; font-weight: 500;
  color: var(--amber);
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid rgba(212, 160, 85, 0.4);
  background: transparent;
  text-decoration: none;
  transition: all 150ms ease;
}
.trial-banner .trial-cta:hover {
  background: rgba(212, 160, 85, 0.18);
  border-color: var(--amber);
  color: var(--paper);
}
@media (max-width: 600px) {
  .trial-banner { top: 60px; padding: 10px 16px; font-size: 13px; }
  .trial-banner .trial-cta { padding: 4px 8px; }
}

/* First-run onboarding card on the dashboard (v0.8 polish). */
.onboard-card {
  background: linear-gradient(180deg, rgba(102, 51, 153, 0.10), rgba(102, 51, 153, 0.02));
  border: 1px solid rgba(102, 51, 153, 0.35);
  border-radius: 18px;
  padding: 32px 36px;
  position: relative;
  overflow: hidden;
}
.onboard-card::before {
  content: '';
  position: absolute;
  top: -40%;
  right: -10%;
  width: 320px;
  height: 320px;
  background: radial-gradient(circle, rgba(212, 160, 85, 0.10) 0%, transparent 60%);
  pointer-events: none;
}
.onboard-eyebrow {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px; font-weight: 600; letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--amber);
}
.onboard-card h2 { font-weight: 500; }
.onboard-card .lede { color: var(--paper-2); }
.onboard-card code.mono {
  background: var(--ink-3);
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 13px;
  color: var(--amber);
}
.onboard-cta { display: flex; gap: 12px; flex-wrap: wrap; }
.onboard-meta {
  margin-top: 16px;
  font-size: 12px;
  color: var(--paper-3);
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  letter-spacing: 0.04em;
}

/* =============================================================================
   Customer popup — opens when a row in the customers list is clicked.
   The card inside is styled to match the dashboard customers illustration:
   cream/ivory face, thin gold rim, soft circular purple glow on a black
   field, with avatar + name + contact + address + notes + "since" date.
   ============================================================================= */
.customer-popup {
  position: fixed; inset: 0; z-index: 1000;
  display: none;
  align-items: center; justify-content: center;
  padding: 24px;
}
.customer-popup[aria-hidden="false"] { display: flex; }
.customer-popup-backdrop {
  position: absolute; inset: 0;
  background: rgba(0, 0, 0, 0.7);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.customer-popup-card {
  position: relative;
  max-width: 720px; width: 100%;
  aspect-ratio: 16 / 9;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 20px;
  padding: 36px 44px;
  display: flex; flex-direction: column;
  box-shadow:
    0 0 90px 24px rgba(167, 139, 250, 0.4),
    0 24px 64px rgba(0, 0, 0, 0.55);
  transform: scale(0.96); opacity: 0;
  transition: transform 200ms ease, opacity 200ms ease;
}
.customer-popup[aria-hidden="false"] .customer-popup-card {
  transform: scale(1); opacity: 1;
}
.customer-popup-avatar {
  position: absolute; top: 32px; right: 40px;
  width: 52px; height: 52px;
  background: rgba(167, 139, 250, 0.28);
  border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  color: #5a2ca0;
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.1),
    inset 0 2px 3px rgba(255, 255, 255, 0.6),
    0 1px 2px rgba(0, 0, 0, 0.15);
}
.customer-popup-avatar svg { width: 28px; height: 28px; }
.customer-popup-name {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 44px; font-weight: 700; line-height: 1.05;
  margin: 0; color: var(--ink);
  letter-spacing: -0.02em;
  padding-right: 72px; /* room for the avatar */
}
.customer-popup-contact-name {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 26px; font-weight: 400; line-height: 1.15;
  margin: 8px 0 0; color: var(--ink);
  padding-right: 72px;
}
.customer-popup-emailphone {
  font-size: 17px; color: var(--ink); line-height: 1.5;
  margin: 24px 0 0; padding-right: 72px;
}
.customer-popup-emailphone .sep { color: #4a4458; margin: 0 10px; }
.customer-popup-address {
  font-size: 17px; color: var(--ink); line-height: 1.5;
  margin: 4px 0 0; padding-right: 72px;
}
.customer-popup-divider {
  border-top: 1px solid rgba(0, 0, 0, 0.12);
  margin: 24px 0 14px;
}
.customer-popup-notes {
  font-size: 17px; color: var(--ink); line-height: 1.5;
  margin: 0; padding-right: 72px;
}
.customer-popup-notes strong { font-weight: 700; }
.customer-popup-since {
  margin-top: auto; /* anchor to the bottom of the card, like a footer */
  padding-top: 20px;
  font-size: 15px; color: rgba(0, 0, 0, 0.72);
}
.customer-popup-close {
  position: absolute; top: 14px; right: 14px; z-index: 2;
  width: 32px; height: 32px;
  background: rgba(0, 0, 0, 0.55);
  border: 0; border-radius: 50%;
  color: var(--paper); font-size: 18px; line-height: 1;
  cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: background 200ms ease, transform 200ms ease;
  font-family: inherit;
}
.customer-popup-close:hover { background: rgba(0, 0, 0, 0.75); transform: scale(1.05); }

/* Clickable row in the customers table. */
.table-clickable tbody tr { cursor: pointer; }
.table-clickable tbody tr:hover { background: var(--ink-3); }

/* =============================================================================
   Shared card-list + card-popup styles.
   Used by the prospects page, the customers list (re-skinned as cards), and
   any other list that wants the cream-card-with-gold-rim aesthetic.
   ============================================================================= */

/* --- List cards (matches the Prospects dashboard card) --- */
.prospect-list {
  list-style: none; padding: 0; margin: 0;
  display: flex; flex-direction: column;
}
.prospect-card {
  display: grid;
  grid-template-columns: 48px 1fr 110px 100px;
  align-items: center;
  gap: 18px;
  padding: 18px 22px;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 14px;
  margin-bottom: 12px;
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.22),
    0 6px 16px rgba(0, 0, 0, 0.35);
  cursor: pointer;
  transition: transform 200ms ease, box-shadow 200ms ease;
  position: relative;
  /* a11y:Pass 11 (2026-08-13) — the 100px actions column was
     sized for the old 8×24 × buttons. The Pass-11 min-width
     32px floor made the actions column grow beyond its 100px
     track on narrow viewports, which overflows the card.
     Two changes:
     1. The actions column is now sized to its content (no
        fixed track width), so the column always fits its
        buttons.
     2. On viewports below 640px wide (covers phones in
        portrait), the card flips to a 2-row layout —
        avatar + info + status on row 1, the actions row
        on row 2 right-aligned. The 4-column grid is
        designed for desktop where every column has
        breathing room; on phone the actions wrapping was
        always going to happen. The 2-row layout is the
        same pattern the buildings card already uses
        (.building-card-actions stacks on viewports below
        520px). */
  grid-template-columns: 48px 1fr 110px auto;
}
/* a11y:Pass 11 — phone-portrait layout for the customers +
   prospects cards. Row 1 keeps avatar | info | status (the
   primary identity of the row). Row 2 carries the actions
   right-aligned. The + Bid link + × delete button + the
   status pill still all hit the AA tap-target floor on row 2. */
@media (max-width: 640px) {
  .prospect-card {
    grid-template-columns: 48px 1fr auto;
    grid-template-areas:
      'avatar info status'
      'actions actions actions';
    row-gap: 12px;
  }
  .prospect-card .prospect-avatar { grid-area: avatar; }
  .prospect-card .prospect-info { grid-area: info; }
  .prospect-card .prospect-meta,
  .prospect-card .prospect-status-pill { grid-area: status; justify-self: end; }
  .prospect-card .prospect-actions { grid-area: actions; justify-content: flex-end; }
}
.prospect-card:hover,
.prospect-card:focus-visible {
  transform: translateY(-1px);
  box-shadow:
    0 0 48px 12px rgba(167, 139, 250, 0.36),
    0 10px 24px rgba(0, 0, 0, 0.5);
  outline: none;
}
/* Variant for customers (no status pill) — 4 columns: avatar / info
   (name + contact + address) / meta (since tag) / actions. The
   actions column is wide enough so '+ Bid' + the delete × fit on
   one line, the meta column carries the 'Since <month>' tag
   (the visual weight that the prospects card's status pill
   provides), and the info column gets the address as a third
   line under the contact email. */
.prospect-card.no-status { grid-template-columns: 48px 1fr auto 180px; }

/* Profile list card (PR 3.5 polish 2026-08-12) — different layout
   from customers/prospects because the content is a stat block
   (Wage | Overhead | Profit | Consumables + productivity list),
   not a contact/avatar row. Override the prospect-card grid with
   a block layout so the inner rows handle their own positioning. */
.profile-list-card {
  display: block;
  padding: 18px 22px;
}
.profile-list-name-row {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  margin-bottom: 14px;
}
.profile-list-pill {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 18px; font-weight: 500;
  color: var(--ink);
  letter-spacing: -0.01em;
}
.profile-list-default {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px; letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #5a2ca0;
  background: rgba(167, 139, 250, 0.18);
  padding: 3px 9px;
  border-radius: 999px;
}
.profile-list-rows {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px 20px;
  margin-bottom: 12px;
}
.profile-list-row {
  display: flex; flex-direction: column; gap: 2px;
  min-width: 0;
}
.profile-list-label {
  font-size: 11px; text-transform: uppercase; letter-spacing: 0.10em;
  color: #4a4458;
  font-weight: 500;
}
.profile-list-value {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 15px; font-weight: 500;
  color: var(--ink);
}
.profile-list-unit {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px; color: #4a4458;
  margin-left: 2px;
}
.profile-list-tasks {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 13px;
  color: rgba(0, 0, 0, 0.7);
  padding-top: 10px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  word-break: break-word;
}
@media (max-width: 720px) {
  .profile-list-rows { grid-template-columns: repeat(2, 1fr); }
}
.prospect-avatar {
  width: 44px; height: 44px;
  background: rgba(167, 139, 250, 0.22);
  color: #5a2ca0;
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  font-weight: 600; font-size: 17px;
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.08),
    inset 0 2px 3px rgba(255, 255, 255, 0.6);
  flex-shrink: 0;
}
.prospect-info { min-width: 0; }
.prospect-name {
  font-size: 17px; font-weight: 500; color: var(--ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.prospect-contact {
  font-size: 14px; color: rgba(0, 0, 0, 0.72);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* Third line on a card (e.g. address under email on the customers
   card). Smaller, more muted than the contact line. */
.prospect-secondary {
  font-size: 13px;
  color: #4a4458;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  margin-top: 2px;
  font-style: italic;
}
/* Meta column on a card (e.g. "Since Aug 2026" on the customers
   card). Small, pill-shaped, in the same color family as the
   prospects status pills. The visual weight gives the customers
   card parity with the prospects card's status pill column. */
.prospect-meta { display: flex; align-items: center; justify-content: center; }
.prospect-since {
  display: inline-flex; align-items: center;
  padding: 4px 12px;
  background: rgba(167, 139, 250, 0.18);
  color: #5a2ca0;
  border-radius: 999px;
  font-size: 12px; font-weight: 500;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.prospect-status-pill {
  background: rgba(167, 139, 250, 0.22);
  color: #5a2ca0;
  border: 0;
  border-radius: 999px;
  padding: 6px 14px;
  font-size: 13px; font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  text-transform: capitalize;
}
.prospect-status-pill:hover { background: rgba(167, 139, 250, 0.4); }
.prospect-status-new { background: rgba(102, 51, 153, 0.7); color: var(--paper); }
.prospect-status-contacted { background: rgba(167, 139, 250, 0.4); color: #5a2ca0; }
.prospect-status-quoted { background: rgba(167, 139, 250, 0.5); color: #5a2ca0; }
.prospect-status-won { background: rgba(111, 191, 115, 0.3); color: #2d7a3d; }
.prospect-status-lost { background: rgba(199, 90, 60, 0.2); color: #8B0000; }
.prospect-actions {
  display: flex; gap: 12px; align-items: center; justify-content: flex-end;
  /* v0.12.23 (Pass 9 a11y) — explicit bg on the actions container.
     The action link is transparent; axe-core walks up the ancestor
     tree to find the first opaque background, and was previously
     walking all the way to the body (bg = #241538, dark) because
     every intermediate layer was transparent. Pinning the bg to
     var(--paper) here gives axe the cream card color directly at
     this level — the action's text on cream is 7.5:1 in --primary
     and 4.6:1 in --primary-soft. The mobile sweep picked this
     up as 2.01:1 because axe was reading the body bg, not the
     card. */
  background: var(--paper);
}
.prospect-action {
  background: transparent; border: 0;
  /* a11y:Pass 11 (2026-08-13) — bump from 'padding: 4px 0;' to a
     pill shape (6px 10px) with min-width 32px + min-height 32px
     so the mobile tap-target is 32×32 (the WCAG 2.5.8 AA
     minimum is 24×24 — 32×32 sits between AA and AAA, the
     sweet spot for a destructive control where the icon/glyph
     has to read as "destructive" not "primary"). The '×' and
     'Convert' / 'Re-engage' text labels were rendering at
     8×24 / sub-24px because the transparent + zero-vertical-
     padding default collapsed the button to its content width.
     The cream-card action row (where these buttons live) has
     12-18px between cards; 32px tall buttons fit comfortably
     in the row without re-flowing. */
  color: var(--on-primary); font-size: 13px;
  font-family: inherit; text-decoration: none;
  cursor: pointer; padding: 6px 10px;
  min-width: 32px; min-height: 32px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 6px;
  transition: background 120ms ease;
}
.prospect-action:hover { background: rgba(255, 255, 255, 0.10); text-decoration: none; }
.prospect-action:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
  text-decoration: none;
}
.prospect-action-danger { color: var(--danger); }
.prospect-action-danger:hover { background: rgba(199, 90, 60, 0.12); }
.prospect-action:disabled { color: var(--paper-3); cursor: not-allowed; text-decoration: none; }
.cream-card .prospect-action,
.cream-card-sm .prospect-action,
.cream-section .prospect-action { color: var(--primary); }

/* Stretched-link overlay: a transparent <button> that covers the whole
   card. Provides keyboard focus + Enter/Space activation for the
   "view" action without making the <li> itself a button (which would
   nest the X delete button — a11y violation). The action buttons sit
   above via z-index. a11y-sweep 2026-08-11 pass 2. */
.prospect-card-link {
  position: absolute;
  inset: 0;
  z-index: 1;
  background: transparent;
  border: 0;
  padding: 0;
  margin: 0;
  cursor: pointer;
  border-radius: inherit;
  /* visually hidden text but accessible to AT — the aria-label is the
     accessible name. */
  color: transparent;
  font-size: 0;
  line-height: 0;
  text-indent: -9999px;
  overflow: hidden;
}
.prospect-card-link:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
  outline-offset: 2px;
  box-shadow: 0 0 0 5px color-mix(in srgb, var(--primary) 22%, transparent);
}
.prospect-actions { position: relative; z-index: 2; }

/* --- Per-row popup body (the wrapper / backdrop / close button
 *  are now provided by the shared entity-popup infra in
 *  src/lib/entity-popup.ts, exported as entityPopupCss() and
 *  injected at the bottom of PAGE_CSS). The body classes below
 *  style the prospects-specific content (header, avatar, status
 *  pill, latest-bid callout, etc.). */
.prospect-popup-header {
  display: flex; align-items: flex-start; gap: 16px; margin-bottom: 20px;
}
.prospect-popup-avatar {
  width: 56px; height: 56px; flex-shrink: 0;
  background: rgba(167, 139, 250, 0.22);
  color: #5a2ca0;
  border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  font-weight: 600; font-size: 22px;
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.1),
    inset 0 2px 3px rgba(255, 255, 255, 0.6);
}
.prospect-popup-header {
  display: flex; align-items: center; gap: 16px; margin-bottom: 8px;
}
.prospect-popup-status {
  display: inline-flex; align-items: center;
  border-radius: 999px;
  padding: 6px 14px;
  font-size: 13px; font-weight: 500;
  text-transform: capitalize;
  margin-left: auto;
}
.prospect-popup-status-new       { background: rgba(167, 139, 250, 0.4); color: #5a2ca0; }
.prospect-popup-status-contacted { background: rgba(91, 158, 232, 0.35); color: #1c4a85; }
.prospect-popup-status-quoted   { background: rgba(212, 175, 55, 0.4); color: #6b4f00; }
.prospect-popup-status-won      { background: rgba(111, 191, 115, 0.4); color: #1f5a2a; }
.prospect-popup-status-lost     { background: rgba(199, 90, 60, 0.3); color: #6b0000; }

/* Latest-bid callout — compact row with status pill + amount + age. */
.prospect-popup-latest-bid {
  margin-top: 4px;
  padding: 14px 16px;
  background: rgba(255, 255, 255, 0.5);
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 12px;
  display: flex; flex-direction: column; gap: 8px;
}
.prospect-popup-latest-bid-row {
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
}
.prospect-popup-latest-bid-status {
  display: inline-block;
  text-transform: capitalize;
  font-size: 12px; font-weight: 500;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.08);
  color: rgba(0, 0, 0, 0.78);
}
.prospect-popup-latest-bid-amount {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 16px; font-weight: 500;
  color: var(--ink);
}
.prospect-popup-latest-bid-date {
  font-size: 12px; color: #4a4458;
  margin-left: auto;
}
.prospect-popup-latest-bid-link {
  font-size: 13px;
  color: var(--primary);
  text-decoration: none;
}
.prospect-popup-latest-bid-link:hover { text-decoration: underline; }

/* "Updated <date>" line in the form-footer. Small, muted. */
.prospect-popup-updated {
  font-size: 13px;
  color: #4a4458;
}

/* Action buttons (Re-engage, Convert to customer) — inline at
   the right of the form-footer. v0.12.12 — switched the primary
   variant to the full v0.10 button anatomy: gradient + glassy +
   base 28px btn-primary-glow (alpha 0.28, not the dim 0.12
   primary-glow) + drop shadow. The v0.12.11 hover went DARKER
   on hover (--primary → --primary-deep) which read as "pressed"
   instead of "hoverable" — opposite of the v0.10 spec. New
   hover: brighter gradient top face + larger glow (28px → 42px)
   + bigger drop shadow + -1px lift. Default already carries the
   base glow + drop shadow so the button has visible weight on
   the cream surface. Padding + font stay compact (smaller than
   the v0.10 .btn) because these live in a popup footer where
   space is tight. */
.prospect-popup-action {
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent;
  border: 0;
  color: var(--ink);
  padding: 8px 16px;
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  border-radius: 9999px;
  cursor: pointer;
  text-decoration: none;
  transition:
    background 200ms ease,
    color 200ms ease,
    transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
    box-shadow 200ms ease;
}
.prospect-popup-action:hover {
  background: rgba(102, 51, 153, 0.10);
  color: var(--primary-deep);
  transform: translateY(-1px);
  box-shadow: 0 4px 10px rgba(102, 51, 153, 0.12);
}
.prospect-popup-action:active { transform: translateY(0); box-shadow: none; }
.prospect-popup-action:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.prospect-popup-action:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  transform: none;
  box-shadow: none;
}
.prospect-popup-action-primary {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 92%, transparent) 0%,
    color-mix(in srgb, var(--primary) 70%, transparent) 100%);
  color: #FFFFFF;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    inset 0 -1px 0 rgba(0, 0, 0, 0.20),
    0 6px 18px rgba(102, 51, 153, 0.36),
    0 2px 4px rgba(0, 0, 0, 0.18),
    0 0 28px var(--btn-primary-glow);
}
.prospect-popup-action-primary:hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 100%, transparent) 0%,
    color-mix(in srgb, var(--primary) 80%, transparent) 100%);
  color: #FFFFFF;
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.28),
    inset 0 -1px 0 rgba(0, 0, 0, 0.24),
    0 10px 26px rgba(102, 51, 153, 0.50),
    0 3px 6px rgba(0, 0, 0, 0.25),
    0 0 42px var(--btn-primary-glow);
}
.prospect-popup-action-primary:active {
  transform: translateY(0);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 80%, transparent) 0%,
    color-mix(in srgb, var(--primary) 55%, transparent) 100%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    inset 0 -1px 0 rgba(0, 0, 0, 0.15),
    0 2px 6px rgba(102, 51, 153, 0.28),
    0 0 16px var(--btn-primary-glow);
}

/* =============================================================================
   Bid / Building / Invoice list cards.
   Same cream-card + gold rim + soft purple wash vocabulary as the prospect
   cards. Each list page picks a different grid layout for its data
   (bid-card has 3 columns: title+customer | status | amount+date;
   building-card: name+address | segment+customer | sqft+areas;
   invoice-card: invoice#+status | customer+due | total+age).
   ============================================================================= */

/* --- Bid card (bids list) --- */
.bid-list,
.building-list,
.invoice-list {
  list-style: none; padding: 0; margin: 0;
  display: flex; flex-direction: column;
}
.bid-card {
  display: grid;
  grid-template-columns: 1fr auto 140px;
  align-items: center;
  gap: 18px;
  padding: 18px 22px;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 14px;
  margin-bottom: 12px;
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.22),
    0 6px 16px rgba(0, 0, 0, 0.35);
  cursor: pointer;
  transition: transform 200ms ease, box-shadow 200ms ease;
}
.bid-card:hover,
.bid-card:focus-visible {
  transform: translateY(-1px);
  box-shadow:
    0 0 48px 12px rgba(167, 139, 250, 0.36),
    0 10px 24px rgba(0, 0, 0, 0.5);
  outline: none;
}
.bid-card-info { min-width: 0; }
.bid-card-title {
  font-size: 17px; font-weight: 500; color: var(--ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: 'Fraunces', Georgia, serif;
  letter-spacing: -0.01em;
}
.bid-card-customer {
  font-size: 14px; color: rgba(0, 0, 0, 0.72);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  margin-top: 2px;
}
.bid-card-status {
  text-transform: capitalize;
  font-size: 13px; font-weight: 500;
  padding: 6px 14px;
  border-radius: 999px;
  /* v0.12.22 (2026-08-12) — display: inline-block !important wins
     the specificity fight against the .form-row > span rule
     (0,4,1 vs our 0,1,0). Without it, the status pill fills the
     entire value cell (display: block wins) and renders as a
     full-width colored bar instead of a compact pill. width:
     fit-content + max-width: 100% + min-width: 0 size the pill
     to its content and bound it to the cell. !important on the
     display property is the legitimate use case here — we're
     overriding a single high-specificity selector with a single
     targeted override, not cascading overrides down the file. */
  display: inline-block !important;
  width: fit-content;
  max-width: 100%;
  min-width: 0;
}
.bid-card-status-draft { background: rgba(0, 0, 0, 0.08); color: rgba(0, 0, 0, 0.78); }
.bid-card-status-sent { background: rgba(212, 175, 55, 0.3); color: #6b4f00; }
.bid-card-status-viewed { background: rgba(167, 139, 250, 0.55); color: #3d1a7a; }
.bid-card-status-won { background: rgba(111, 191, 115, 0.4); color: #1f5a2a; }
.bid-card-status-lost { background: rgba(199, 90, 60, 0.28); color: #6b0000; }
/* PDF status accent on the bid popup (v0.12.13). The form-value
   class already styles the text — these just add the green/grey
   pill so "Ready" vs "Not generated" is scannable. */
.bid-pdf-ready { color: #1f5a2a; font-weight: 500; }
.bid-pdf-missing { color: #4a4458; }
/* v0.12.23 (2026-08-13) — the bid popup's Status row is now a
   form-parity form-value WRAPPER around the inner bid-card-status
   pill. The wrapper holds the standard form-value gray pill
   (min-width: 100px, padding: 6px 12px, border-radius: 6px);
   the inner pill holds the per-status colored background. The
   form-value's default 6px 12px padding would push the inner
   pill too far from the right edge of the form-value, so we
   trim the right padding to 4px (and the left to 8px for a
   balanced cushion) — keeps the inner pill visually tight
   against the form-value's right border, the same right-edge
   alignment as every other form-value in the popup. The
   inner pill's own padding (6px 14px) provides the actual
   touch target. */
.entity-popup-body .form-value > .bid-card-status {
  /* the inner pill keeps its own display: inline-block from
     the .bid-card-status base rule; we just nudge the
     vertical alignment so the pill centers inside the
     form-value's min-height: 38px row. */
  vertical-align: middle;
}
.entity-popup-body .form-value:has(> .bid-card-status) {
  /* The form-value wrapper specifically for the status row.
     Trims the right padding so the inner pill sits tight
     against the right edge, matching the visual weight of
     the other form-values. :has() is the modern selector
     that targets the parent of an element matching the
     argument — supported in all evergreen browsers
     (Safari 15.4+, Chrome 105+, Firefox 121+). Tidy
     targets modern browsers per DESIGN.md §14. */
  padding: 4px 4px 4px 8px;
  min-width: 0;
}
/* v0.12.23 (2026-08-13) — the PDF row's form-value. It uses
   the same .form-value styling as every other row, plus
   bid-pdf-ready / bid-pdf-missing on the classList for
   per-state color. The text is "Ready" (green) or
   "Not generated" (muted). The classList swap is done by
   the bid popup's rehydrateFromCard JS. */
.bid-card-money {
  text-align: right;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 18px; font-weight: 500; color: var(--ink);
}
.bid-card-date {
  text-align: right;
  font-size: 12px; color: rgba(0, 0, 0, 0.7);
  margin-top: 2px;
}
/* PR F (§view-tracking) — small "viewed N ago" line under the date,
   amber-tinged so it reads as a positive-engagement signal rather
   than blending into the muted "updated" timestamp above it. */
.bid-card-viewed {
  text-align: right;
  font-size: 11px; color: #B07A1E;
  margin-top: 2px;
  font-weight: 500;
}
.bid-card-empty {
  padding: 32px; text-align: center;
  font-size: 14px; color: rgba(0, 0, 0, 0.7);
}

/* --- Lost-bid card (re-engage queue) — sits on top of bid-list.
   The card row is identical to bid-card; below the card we add an
   actions strip with the re-engage CTAs. --- */
.lost-bid-item {
  list-style: none;
  margin-bottom: 12px;
}
.lost-bid-card {
  /* v2 M1 PR2 (2026-08-14): the .lost-bid-card is now a flex child
   * of the .lost-bid-row wrapper (which is the cream-card). The card
   * itself stays an <a> for the popup trigger, and the new
   * .lost-bid-card-side lives as a SIBLING (not a child) of the card
   * — nesting an <a> inside an <a> is invalid HTML, and the browser
   * auto-closes the outer <a> on the inner one, which broke the
   * popup trigger. The side is the Re-engage CTA + status pill +
   * money/date, all right-aligned in a flex column. */
  flex: 1 1 auto;
  min-width: 0;
  margin-bottom: 0;
}
.lost-bid-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.lost-bid-meta {
  display: flex;
  gap: 6px;
  align-items: baseline;
  font-size: 12px;
  color: #4a4458;
  margin-top: 4px;
}
.lost-bid-meta-days {
  font-weight: 500;
  /* v0.12.23 (Pass 10 a11y) — was var(--danger) (#C75A3C), 3.7:1
     on the cream lost-bid card bg. --text-danger (#8E3A24) is
     5.87:1 on cream, AA. */
  color: var(--text-danger, #8E3A24);
}
.lost-bid-meta-sep { opacity: 0.5; }
/* PR 3.3 polish (2026-08-12) — the actions strip is now the FOOTER of
   the card (not a sibling card), nested inside the parent cream card.
   Strip the outer border, attach to the card with a thin top divider. */
.lost-bid-card { border-radius: 14px 14px 0 0; margin-bottom: 0; }
.lost-bid-item { margin-bottom: 14px; }
.lost-bid-item:last-child { margin-bottom: 0; }
.lost-bid-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  padding: 12px 22px 14px 22px;
  background: var(--paper);
  border: 1px solid #d4af37;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 0 0 14px 14px;
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.22),
    0 6px 16px rgba(0, 0, 0, 0.35);
  position: relative;
  z-index: 1;
}
.lost-bid-actions .btn-sm {
  font-size: 13px;
  padding: 6px 12px;
}
.lost-bid-summary {
  display: flex;
  gap: 10px;
  align-items: baseline;
  font-size: 13px;
  color: rgba(0, 0, 0, 0.7);
  padding: 8px 0 4px;
}
.lost-bid-summary strong {
  color: var(--ink);
  font-weight: 600;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 14px;
}

/* --- Building card (buildings list) --- */
.building-card {
  display: grid;
  grid-template-columns: 1fr auto 180px;
  align-items: center;
  gap: 18px;
  padding: 18px 22px;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 14px;
  margin-bottom: 12px;
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.22),
    0 6px 16px rgba(0, 0, 0, 0.35);
  transition: transform 200ms ease, box-shadow 200ms ease;
}
.building-card:hover {
  transform: translateY(-1px);
  box-shadow:
    0 0 48px 12px rgba(167, 139, 250, 0.36),
    0 10px 24px rgba(0, 0, 0, 0.5);
}
.building-card-info { min-width: 0; }
.building-card-name {
  font-size: 17px; font-weight: 500; color: var(--ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: 'Fraunces', Georgia, serif;
  letter-spacing: -0.01em;
}
.building-card-address {
  font-size: 14px; color: #4a4458;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  margin-top: 2px;
}
.building-card-segment {
  text-transform: capitalize;
  font-size: 13px; font-weight: 500;
  padding: 6px 14px;
  border-radius: 999px;
  display: inline-block;
}
.building-card-segment-commercial { background: rgba(212, 175, 55, 0.22); color: #7a5c00; }
.building-card-segment-residential { background: rgba(167, 139, 250, 0.4); color: #5a2ca0; }

/* Level 2: small subtitle under the address showing the building-layout
   template. Subtle, lavender purple, with a gold-foil dot so the
   operator can spot template-linked buildings at a glance. */
.building-card-template {
  margin-top: 4px;
  font-size: 12px;
  color: #5a2ca0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.building-card-template::before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d4af37;
}
/* "Re-pick template" / "Pick template" inline link in the template
   subtitle row. Subtle, dashed underline on hover, signals "this
   takes you back to the edit form to change the template." */
.building-card-template-action {
  font-size: 11px;
  color: #4a4458;
  text-decoration: none;
  border-bottom: 1px dashed rgba(0, 0, 0, 0.3);
  padding-bottom: 1px;
  transition: color 150ms ease, border-color 150ms ease;
}
.building-card-template-action:hover {
  color: #5a2ca0;
  border-bottom-color: #5a2ca0;
}
/* The "no template set" state — gold dashed border on the missing-
   template chip, calling the operator to pick one. */
.building-card-template-missing {
  color: #4a4458;
}
.building-card-template-missing::before {
  background: transparent;
  border: 1px dashed rgba(212, 175, 55, 0.6);
}
.building-card-stats {
  text-align: right;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 14px; color: var(--ink);
}
.building-card-stats-label {
  text-align: right;
  font-size: 12px; color: #4a4458;
  margin-top: 2px;
  font-family: inherit;
}
.building-card-actions {
  margin-top: 12px;
  display: flex; gap: 16px; align-items: center; justify-content: flex-end;
}
.building-card-action {
  background: transparent; border: 0;
  /* a11y:Pass 11 (2026-08-13) — bump from 'padding: 4px 0;' to a
     pill shape (6px 10px) with min-width 32px + min-height 32px
     so the mobile tap-target is 32×32 (the WCAG 2.5.8 AA
     minimum is 24×24 — 32×32 sits between AA and AAA). The
     'Delete' text label was rendering at 8×24 because the
     transparent + zero-vertical-padding default collapsed the
     button to its content width. The cream-card action row
     (where these buttons live) has 12-18px between cards;
     32px tall buttons fit comfortably in the row without
     re-flowing. */
  color: #5a2ca0; font-size: 13px;
  font-family: inherit; text-decoration: none;
  cursor: pointer; padding: 6px 10px;
  min-width: 32px; min-height: 32px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 6px;
  transition: background 120ms ease;
}
.building-card-action:hover { background: rgba(102, 51, 153, 0.10); text-decoration: none; }
.building-card-action:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
  text-decoration: none;
}
/* Sending-domain status badges on /app/org-settings. Three states:
   pending (warm yellow), verified (green), failed (red). Used in
   the multi-tenant email architecture (DESIGN.md §10a) where the
   operator's Resend domain auto-polls every 30s. */
.domain-status-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.01em;
}
.domain-status-pending { background: rgba(212, 175, 55, 0.18); color: #7a5c00; }
.domain-status-verified { background: rgba(72, 167, 96, 0.18); color: #1f6f33; }
.domain-status-failed, .domain-status-temporary_failure { background: rgba(214, 69, 69, 0.18); color: #a42525; }
.building-card-action-danger { color: var(--danger); }
/* Building card actions stack vertically on narrow screens so the
   3-button row (+ Bid, Edit, Delete) doesn't overflow the card
   width on a 360px phone. Each action grows to fill the row. */
@media (max-width: 520px) {
  .building-card-actions { flex-direction: column; align-items: stretch; gap: 4px; }
  .building-card-action { text-align: right; padding: 6px 0; }
}

/* --- Invoice card (invoices list) --- */
.invoice-card {
  display: grid;
  grid-template-columns: 1fr auto 140px;
  align-items: center;
  gap: 18px;
  padding: 18px 22px;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 14px;
  margin-bottom: 12px;
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.22),
    0 6px 16px rgba(0, 0, 0, 0.35);
  cursor: pointer;
  transition: transform 200ms ease, box-shadow 200ms ease;
}
.invoice-card:hover,
.invoice-card:focus-visible {
  transform: translateY(-1px);
  box-shadow:
    0 0 48px 12px rgba(167, 139, 250, 0.36),
    0 10px 24px rgba(0, 0, 0, 0.5);
  outline: none;
}
.invoice-card-info { min-width: 0; }
.invoice-card-number {
  font-size: 17px; font-weight: 500; color: var(--ink);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  letter-spacing: -0.01em;
}
.invoice-card-customer {
  font-size: 14px; color: #4a4458;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  margin-top: 2px;
}
.invoice-card-status {
  text-transform: capitalize;
  font-size: 13px; font-weight: 500;
  padding: 6px 14px;
  border-radius: 999px;
  /* v0.12.22 (2026-08-12) — same !important-on-display fix as
     .bid-card-status. The .form-row > span rule's display: block
     (specificity 0,4,1) would otherwise win and stretch the pill
     full-width. */
  display: inline-block !important;
  width: fit-content;
  max-width: 100%;
  min-width: 0;
}
/* v0.12.24 (2026-08-13) — invoice popup form-parity Status
   wrapper. Mirrors the .bid-card-status wrapper rule in the bid
   popup: the form-value is a gray pill (min-width 100px,
   padding 6px 12px), the inner invoice-card-status pill carries
   the per-state bg + fg. The :has() selector targets the
   form-value that contains the status pill so the wrapper trims
   its right padding (4px) — keeps the inner pill tight against
   the right edge, matching the visual weight of every other
   form-value in the popup. Modern selector (Safari 15.4+,
   Chrome 105+, Firefox 121+) — Tidy targets modern browsers per
   DESIGN.md §14. */
.entity-popup-body .form-value:has(> .invoice-card-status) {
  padding: 4px 4px 4px 8px;
  min-width: 0;
}
.entity-popup-body .form-value > .invoice-card-status {
  vertical-align: middle;
}
.invoice-card-status-draft { background: rgba(0, 0, 0, 0.08); color: rgba(0, 0, 0, 0.7); }
.invoice-card-status-sent { background: rgba(212, 175, 55, 0.22); color: #7a5c00; }
.invoice-card-status-paid { background: rgba(111, 191, 115, 0.3); /* v0.12.23 (Pass 8 a11y) — was #2d7a3d which is 3.82:1 on the light-green badge bg (#cde1c4) — fails AA. Bump to #1f5a2a for 4.7:1. */ color: #1f5a2a; }
.invoice-card-status-overdue { background: rgba(199, 90, 60, 0.2); color: #8B0000; }
.invoice-card-status-void { background: rgba(0, 0, 0, 0.08); color: #4a4458; }
.invoice-card-money {
  text-align: right;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 18px; font-weight: 500; color: var(--ink);
}
.invoice-card-age {
  text-align: right;
  font-size: 12px; color: #4a4458;
  margin-top: 2px;
}
.invoice-card-age-warn { color: #8B5A00; }
.invoice-card-age-bad { color: var(--danger); font-weight: 500; }

/* --- Prospect popup extras (latest-bid callout + re-engage CTA) --- */
.prospect-popup-latest-bid {
  margin: 0 0 16px;
  padding: 14px 18px;
  background: rgba(167, 139, 250, 0.1);
  border: 1px solid rgba(167, 139, 250, 0.3);
  border-radius: 10px;
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
}
.prospect-popup-latest-bid-label {
  font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em;
  color: #5a2ca0; font-weight: 600;
}
.prospect-popup-latest-bid-status {
  font-size: 13px; font-weight: 500;
  padding: 4px 10px;
  border-radius: 999px;
  text-transform: capitalize;
}
.prospect-popup-latest-bid-amount {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 14px; color: var(--ink);
}
.prospect-popup-latest-bid-date {
  font-size: 12px; color: #4a4458;
}
.prospect-popup-latest-bid-link {
  margin-left: auto;
  font-size: 13px; color: #5a2ca0; text-decoration: none;
}
.prospect-popup-latest-bid-link:hover { text-decoration: underline; }

/* Prospect popup action (v0.12.12, secondary context). Same v0.10
   anatomy as the primary set above but with a lavender-tinted
   default for the "re-engage from latest bid" CTA inside the
   latest-bid callout. Hover brightens to a more saturated
   lavender + -1px lift + larger lavender glow. */
.prospect-popup-action {
  display: inline-flex; align-items: center; justify-content: center;
  background: linear-gradient(180deg,
    rgba(167, 139, 250, 0.18) 0%,
    rgba(167, 139, 250, 0.10) 100%);
  border: 0;
  color: #5a2ca0;
  padding: 8px 16px;
  font-family: inherit; font-size: 14px; font-weight: 500;
  border-radius: 9999px;
  cursor: pointer; text-decoration: none;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.40),
    inset 0 -1px 0 rgba(0, 0, 0, 0.08),
    0 4px 12px rgba(167, 139, 250, 0.22),
    0 1px 2px rgba(0, 0, 0, 0.10),
    0 0 24px var(--btn-secondary-glow);
  transition:
    background 200ms ease, color 200ms ease,
    transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
    box-shadow 200ms ease;
}
.prospect-popup-action:hover {
  background: linear-gradient(180deg,
    rgba(167, 139, 250, 0.32) 0%,
    rgba(167, 139, 250, 0.18) 100%);
  color: var(--primary-deep);
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.50),
    inset 0 -1px 0 rgba(0, 0, 0, 0.10),
    0 8px 20px rgba(167, 139, 250, 0.40),
    0 2px 4px rgba(0, 0, 0, 0.14),
    0 0 36px var(--btn-secondary-glow);
}
.prospect-popup-action:active {
  transform: translateY(0);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.30),
    inset 0 -1px 0 rgba(0, 0, 0, 0.06),
    0 2px 6px rgba(167, 139, 250, 0.22),
    0 0 14px var(--btn-secondary-glow);
}
.prospect-popup-action:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.prospect-popup-action-primary {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 92%, transparent) 0%,
    color-mix(in srgb, var(--primary) 70%, transparent) 100%);
  color: #FFFFFF;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    inset 0 -1px 0 rgba(0, 0, 0, 0.20),
    0 6px 18px rgba(102, 51, 153, 0.36),
    0 2px 4px rgba(0, 0, 0, 0.18),
    0 0 28px var(--btn-primary-glow);
}
.prospect-popup-action-primary:hover {
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 100%, transparent) 0%,
    color-mix(in srgb, var(--primary) 80%, transparent) 100%);
  color: #FFFFFF;
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.28),
    inset 0 -1px 0 rgba(0, 0, 0, 0.24),
    0 10px 26px rgba(102, 51, 153, 0.50),
    0 3px 6px rgba(0, 0, 0, 0.25),
    0 0 42px var(--btn-primary-glow);
}
.prospect-popup-action-primary:active {
  transform: translateY(0);
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--primary) 80%, transparent) 0%,
    color-mix(in srgb, var(--primary) 55%, transparent) 100%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    inset 0 -1px 0 rgba(0, 0, 0, 0.15),
    0 2px 6px rgba(102, 51, 153, 0.28),
    0 0 16px var(--btn-primary-glow);
}

/* =============================================================================
   Pipeline kanban (matches the Pipeline dashboard card image).
   One big cream card with 4 columns inside (Draft, Sent, Viewed, Won).
   Bid chips are small cream rectangles with a colored top bar.
   ============================================================================= */
.pipeline-shell { max-width: 960px; }
.pipeline-board {
  background: var(--paper);
  color: var(--ink);
  border: 1px solid #d4af37;
  border-radius: 20px;
  padding: 48px 44px;
  box-shadow:
    0 0 90px 24px rgba(167, 139, 250, 0.4),
    0 24px 64px rgba(0, 0, 0, 0.55);
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 28px;
  min-height: 420px;
}
.pipeline-col {
  display: flex; flex-direction: column;
  min-height: 0;
}
.pipeline-col-header {
  text-align: center;
  margin-bottom: 18px;
}
.pipeline-col-title {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 26px; font-weight: 500; line-height: 1.1;
  color: var(--ink);
  margin: 0 0 10px;
  letter-spacing: -0.01em;
}
.pipeline-col-dots {
  display: inline-flex; gap: 7px; justify-content: center;
}
.pipeline-col-dot {
  width: 8px; height: 8px;
  border-radius: 50%;
  background: rgba(167, 139, 250, 0.55);
}
.pipeline-col-dot-empty { background: rgba(0, 0, 0, 0.08); }
.pipeline-col-cards {
  display: flex; flex-direction: column; gap: 10px;
  min-height: 0;
}
.pipeline-bid {
  display: block;
  background: var(--paper);
  border-radius: 10px;
  text-decoration: none;
  color: var(--ink);
  overflow: hidden;
  box-shadow:
    inset 0 -1px 0 rgba(0, 0, 0, 0.05),
    inset 0 1px 0 rgba(255, 255, 255, 0.5),
    0 2px 4px rgba(0, 0, 0, 0.08);
  transition: transform 200ms ease, box-shadow 200ms ease;
}
.pipeline-bid:hover {
  transform: translateY(-1px);
  box-shadow:
    inset 0 -1px 0 rgba(0, 0, 0, 0.05),
    inset 0 1px 0 rgba(255, 255, 255, 0.5),
    0 4px 10px rgba(0, 0, 0, 0.14);
}
.pipeline-bid-bar {
  height: 4px;
  background: var(--amber);
}
.pipeline-bid-bar-viewed,
.pipeline-bid-bar-won {
  background: var(--primary);
}
.pipeline-bid-body {
  padding: 12px 14px 14px;
}
.pipeline-bid-title {
  font-size: 14px; font-weight: 500; line-height: 1.3;
  color: var(--ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.pipeline-bid-customer {
  font-size: 12px; color: #4a4458;
  margin-top: 4px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.pipeline-bid-amount {
  font-size: 13px; font-weight: 600;
  color: var(--ink);
  margin-top: 8px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
}
.pipeline-bid-empty {
  color: rgba(0, 0, 0, 0.7);
  font-size: 12px;
  font-style: italic;
  text-align: center;
  padding: 24px 8px;
  border: 1px dashed rgba(0, 0, 0, 0.12);
  border-radius: 10px;
}
@media (max-width: 1100px) {
  .pipeline-board { grid-template-columns: repeat(2, 1fr); }
}
@media (max-width: 600px) {
  .pipeline-board { grid-template-columns: 1fr; }
}
.pipeline-lost-link {
  margin: 16px 0 24px;
  font-size: 14px;
  color: var(--paper-2);
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
}
.pipeline-lost-link .muted { color: rgba(245, 239, 230, 0.55); font-size: 13px; }
.pipeline-lost-cta {
  color: var(--paper);
  text-decoration: none;
  font-size: 13px;
  border-bottom: 1px dashed rgba(245, 239, 230, 0.4);
  padding-bottom: 1px;
}
.pipeline-lost-cta:hover { border-bottom-color: var(--paper); }

/* =============================================================================
   Dashboard v2 (DASHBOARD-V2.md §PR 2) — the widget row.

   Visual language:
     - 12-col grid, 28px gap.
     - Each widget: paper bg, 12-14px border-radius, 14-16px padding,
       soft 36px purple-shine shadow matching the onboarding card style.
     - Header: eyebrow (JetBrains Mono 10px, uppercase, amber) + title
       (Fraunces 18px serif, weight 500).
     - Body: tabular numerics for KPIs (JetBrains Mono 13px weight 600).
     - 4-color brand palette: purple primary, amber secondary, success
       green, danger red.
     - Hover: 1px translateY lift, shadow softens.
     - Per-widget refresh: small affordance in bottom-right.
   ============================================================================= */
.dash-grid {
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin-top: 32px;
}
/* v1 hand-placed layout. The bottom 2-row grid is the key —
   recentActivity spans both rows on the left (6 cols × 2 rows),
   and the right side is a 6-col × 2-row grid with aiDrafts (3)
   + prospectsByStage (3) on row 3 and invoicesAging (6) on row 4.
   This is what the v1 review meant by "invoices fit in perfectly
   underneath both" — invoicesAging is the same width as the
   aiDrafts+prospectsByStage pair stacked above it. A free-form
   12-col auto-flow grid can't reproduce this without explicit row
   assignments, which is why the v1 hand-placed structure is
   back. Drag-and-drop is scoped per-container (see the JS in
   app.ts); the user can swap widgets WITHIN a row but the row
   structure itself is fixed by the CSS. */

/* Phase B v2 — global search widget. Glassmorphic search bar
   with fully rounded ends (the "liquid glass" look — frosted
   blur, semi-transparent surface, soft border, glow shadow).
   The input is centered with a magnifying-glass icon on the
   left and a clear button on the right. Results drop in below
   as a list of deep-linkable hits grouped by entity kind. */
.dash-search {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.dash-search-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
  /* Fully rounded — the "pill" / "liquid glass" shape. */
  border-radius: 9999px;
  background: rgba(255, 255, 255, 0.65);
  backdrop-filter: blur(20px) saturate(180%);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  /* The wrap's border is part of the resting state. On focus
     we DON'T change border-color (we just add the 3px ring via
     box-shadow on :focus-within) — otherwise the user sees two
     outlines: the 1px rectangular border AND the 3px oval
     ring. Keep the border neutral always. */
  border: 1px solid rgba(255, 255, 255, 0.55);
  box-shadow:
    0 8px 32px rgba(36, 21, 56, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.7);
  padding: 0 18px;
  transition: box-shadow 200ms ease, border-color 200ms ease;
}
.dash-search-input-wrap:focus-within {
  /* ONLY the 3px oval ring on focus. The wrap's border stays
     its resting white-translucent color. Adding a 1px purple
     border-color change here would create a redundant
     rectangular outline (the 1px border is rectangular even
     though the wrap is 9999px-radius) — the user wants only
     the oval pill ring, so we keep the focus state to one
     visual signal: the 3px box-shadow ring. */
  box-shadow:
    0 0 0 3px rgba(102, 51, 153, 0.55),
    0 12px 40px rgba(102, 51, 153, 0.18),
    inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
.dash-search-icon {
  flex-shrink: 0;
  color: var(--primary);
  margin-right: 12px;
  opacity: 0.75;
}
.dash-search-input {
  flex: 1;
  min-width: 0;
  height: 48px;
  border: 0;
  outline: 0;
  /* Chromium / Edge / WebKit add a 5px purple box-shadow focus
     ring on form controls via :focus-visible — outline: 0 alone
     doesn't suppress it. We kill it explicitly here AND in
     the :focus / :focus-visible selectors below, so the user
     only sees the 3px oval ring on the wrap (no redundant
     rectangular outline on the input itself). */
  box-shadow: none;
  background: transparent;
  color: var(--ink);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 14px;
  letter-spacing: 0.02em;
  padding: 0;
  -webkit-appearance: none;
  appearance: none;
  /* If anything leaks, follow the pill shape so it never
     looks rectangular. */
  border-radius: 9999px;
}
.dash-search-input:focus,
.dash-search-input:focus-visible,
.dash-search-input:focus-within {
  outline: none !important;
  box-shadow: none !important;
  border-color: transparent !important;
}
.dash-search-input::placeholder {
  color: var(--text-muted);
  font-style: italic;
}
/* The native search clear button on webkit/edge — we restyle it
   to fit the glassmorphic look. */
.dash-search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  background: var(--text-muted);
  mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M4 4l8 8M12 4l-8 8' stroke='black' stroke-width='2' fill='none' stroke-linecap='round'/></svg>") center / contain no-repeat;
  cursor: pointer;
  opacity: 0.6;
}
.dash-search-input::-webkit-search-cancel-button:hover {
  opacity: 1;
  background: var(--primary);
}

.dash-search-results {
  display: flex;
  flex-direction: column;
  gap: 6px;
  /* The results container is also glassmorphic + fully rounded,
     matching the input. It appears below the input when there
     are results. */
  border-radius: 24px;
  background: rgba(255, 255, 255, 0.45);
  backdrop-filter: blur(16px) saturate(160%);
  -webkit-backdrop-filter: blur(16px) saturate(160%);
  border: 1px solid rgba(255, 255, 255, 0.45);
  padding: 8px;
  box-shadow: 0 4px 16px rgba(36, 21, 56, 0.06);
}
.dash-search-empty {
  padding: 12px 16px;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  color: var(--text-muted);
  font-style: italic;
  text-align: center;
}
.dash-search-hit {
  display: grid;
  grid-template-columns: 90px 1fr auto;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.5);
  text-decoration: none;
  color: var(--ink);
  transition: background 150ms ease, transform 150ms ease;
}
.dash-search-hit:hover {
  background: rgba(255, 255, 255, 0.85);
  transform: translateY(-1px);
}
.dash-search-hit-kind {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 9999px;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  letter-spacing: 0.10em;
  text-transform: uppercase;
  font-weight: 600;
  text-align: center;
  background: rgba(102, 51, 153, 0.12);
  color: var(--primary);
}
.dash-search-hit-kind[data-kind="customer"]  { background: rgba(102, 51, 153, 0.14); color: #5a2ca0; }
.dash-search-hit-kind[data-kind="prospect"]  { background: rgba(212, 175, 55, 0.18); color: #6b4f00; }
.dash-search-hit-kind[data-kind="bid"]       { background: rgba(91, 158, 232, 0.18); color: #1c4a85; }
.dash-search-hit-kind[data-kind="invoice"]   { background: rgba(111, 191, 115, 0.20); color: #1f5a2a; }
/* v0.12 — added member/building/profile to the search so each
   new entity kind needs its own color. Building uses a neutral
   ink tint (subdued; buildings are mostly contextual), member
   uses the crew/team amber, and profile uses the same blue as
   bid (both are quote-context tools). */
.dash-search-hit-kind[data-kind="member"]    { background: rgba(232, 184, 71, 0.20); color: #7A5C0F; }
.dash-search-hit-kind[data-kind="building"]  { background: rgba(0, 0, 0, 0.10);      color: rgba(0, 0, 0, 0.78); }
.dash-search-hit-kind[data-kind="profile"]   { background: rgba(91, 158, 232, 0.18); color: #1c4a85; }
.dash-search-hit-label {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 15px;
  font-weight: 500;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dash-search-hit-sub {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.04em;
}

.dash-row {
  display: grid;
  grid-template-columns: repeat(12, 1fr);
  gap: 28px;
}
.dash-bottom-grid {
  display: grid;
  grid-template-columns: repeat(12, 1fr);
  grid-template-rows: auto auto;
  gap: 28px;
}
.dash-bottom-grid > [data-widget-id="recentActivity"] {
  grid-column: span 6;
  grid-row: span 2;
}
.dash-bottom-grid-right {
  grid-column: span 6;
  display: grid;
  grid-template-rows: 1fr 1fr;
  gap: 28px;
  min-height: 0;
}
.dash-bottom-grid-row3,
.dash-bottom-grid-row4 {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 28px;
  min-height: 0;
}
.dash-bottom-grid-row3 .dash-widget { grid-column: span 3; }
.dash-bottom-grid-row4 .dash-widget { grid-column: span 6; }
/* On non-AI tiers, aiDrafts is hidden so prospectsByStage fills
   the full 6 cols on row 3 instead of 3. The wide wrapper drops
   the 3-col split. */
.dash-prospects-wide {
  grid-column: span 6;
}
.dash-prospects-wide .dash-widget { grid-column: span 6; }

/* Phase B v2 — resize handle. A small bottom-right corner on
   every visible widget in edit mode. The cursor flips to
   ew-resize on hover (horizontal-only resize — vertical drag
   does nothing because data-widget-height is a data-density
   hint, not a visual height; see the comment in
   routes/app.ts near the resize handler). The user drags
   the handle horizontally to change the column span; the
   JS snaps to the allowed sizes for the widget's parent
   grid ({3, 6, 9, 12} in a 12-col .dash-row, {3, 6} in a
   6-col .dash-bottom-grid-row3/4) and the data-resizing=1
   attr (set during the drag) gives the widget a
   primary-colored outline so the operator sees the change
   in real time. The visual triangle is rendered with two
   CSS borders on a CSS after pseudo so it scales crisply. */
.dash-widget-resize {
  display: none;
  position: absolute;
  bottom: 6px;
  right: 6px;
  width: 20px;
  height: 20px;
  cursor: ew-resize;
  background: rgba(102,51,153,0.12);
  border-radius: 4px;
  align-items: center;
  justify-content: center;
  touch-action: none;
  z-index: 5;
  transition: background 120ms ease;
}
.dash-widget-resize::after {
  content: '';
  width: 8px;
  height: 8px;
  border-right: 2px solid var(--primary);
  border-bottom: 2px solid var(--primary);
  opacity: 0.7;
}
.dash-widget-resize:hover {
  background: rgba(102,51,153,0.22);
}
.dash-widget-resize:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.dash-row .dash-widget-resize,
.dash-bottom-grid-row3 .dash-widget-resize,
.dash-bottom-grid-row4 .dash-widget-resize {
  display: inline-flex;
}
.dash-row .dash-widget[data-resizing="1"],
.dash-bottom-grid-row3 .dash-widget[data-resizing="1"],
.dash-bottom-grid-row4 .dash-widget[data-resizing="1"] {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.dash-widget {
  grid-column: span 12;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid rgba(36,21,56,0.10);
  border-radius: 14px;
  padding: 24px 28px;
  box-shadow:
    0 0 36px 4px var(--primary-shine),
    0 4px 12px rgba(0,0,0,0.30);
  display: flex;
  flex-direction: column;
  /* The widget sizes to its content — no min-height or
     max-height. data-widget-height is a data-density hint
     for the per-widget endpoint, not a visual constraint.
     See the .dash-widget-body rule above. */
  transition: transform 200ms ease, box-shadow 200ms ease;
}
.dash-widget:hover {
  transform: translateY(-1px);
  box-shadow:
    0 0 48px 8px var(--primary-shine),
    0 6px 18px rgba(0,0,0,0.40);
}
.dash-widget[data-widget-size="6"]  { grid-column: span 6; }
.dash-widget[data-widget-size="3"]  { grid-column: span 3; }
.dash-widget[data-widget-size="9"]  { grid-column: span 9; }
.dash-widget[data-widget-size="12"] { grid-column: span 12; }

/* PR 4b — Edit Dashboard mode.
   The edit bar (Edit / Save / Cancel buttons) sits above the
   widget row. The remove button (×) on each widget is hidden
   by default and only shown when the widget is in edit mode
   (data-edit-mode="1"). Hidden widgets (the operator clicked
   the ×) render as a "click to restore" placeholder in the
   same grid slot so the operator can see what they've removed
   and undo it without leaving edit mode. */
.dash-edit-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 14px 18px;
  background: var(--paper);
  border: 1px solid rgba(36,21,56,0.10);
  border-radius: 14px;
  margin-bottom: 18px;
  box-shadow: 0 2px 8px rgba(36, 21, 56, 0.04);
}
.dash-edit-hint {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.04em;
  flex: 1 1 auto;
  min-width: 200px;
  line-height: 1.5;
}
.dash-edit-error {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  color: var(--paper);
  background: var(--danger);
  padding: 6px 10px;
  border-radius: 6px;
  letter-spacing: 0.02em;
}
.dash-widget[data-edit-mode="1"] {
  /* In edit mode, give the widget a dashed purple border so the
     operator sees it's editable. Bumped from 0.30 to 0.45
     (PR 4 polish) so the dashed edge is clearly visible against
     the cream background. */
  border: 1px dashed rgba(102,51,153,0.45);
  border-radius: 14px;
  position: relative;
}
/* PR 4 polish — hidden widgets render as a restore placeholder
   in their grid slot, not display:none. The operator sees what
   they removed and can click anywhere on the placeholder to
   bring the widget back. The body, footer, eyebrow, and title
   are hidden; a centered restore hint takes their place. The
   whole section is the click target. */
.dash-widget[data-hidden="1"] {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 88px;
  background: rgba(102, 51, 153, 0.03);
  border: 1px dashed rgba(102, 51, 153, 0.32);
  border-radius: 14px;
  cursor: pointer;
  color: var(--primary);
  transition: background 150ms ease, border-color 150ms ease;
}
.dash-widget[data-hidden="1"]:hover {
  background: rgba(102, 51, 153, 0.08);
  border-color: rgba(102, 51, 153, 0.55);
}
.dash-widget[data-hidden="1"] .dash-widget-body,
.dash-widget[data-hidden="1"] .dash-widget-foot,
.dash-widget[data-hidden="1"] .dash-widget-head h2,
.dash-widget[data-hidden="1"] .dash-widget-eyebrow,
.dash-widget[data-hidden="1"] .dash-widget-remove {
  display: none;
}
.dash-widget[data-hidden="1"] .dash-widget-head {
  margin-bottom: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
.dash-widget[data-hidden="1"] .dash-widget-head::before {
  content: '';
  display: inline-block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: rgba(102, 51, 153, 0.12);
  position: relative;
  flex-shrink: 0;
}
.dash-widget[data-hidden="1"] .dash-widget-head::after {
  content: 'Hidden — click to restore';
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  color: var(--primary);
  letter-spacing: 0.04em;
  font-weight: 500;
}
.dash-widget-remove {
  /* Hidden by default. Shown only when the parent widget has
     data-edit-mode="1". The × used to be red (--danger) which
     screamed "warning" on every widget — too loud. Now it's a
     neutral cream pill that turns red on hover only when the
     user is actively aiming to remove. */
  display: none;
  position: absolute;
  top: 10px;
  right: 10px;
  background: rgba(36, 21, 56, 0.06);
  color: var(--text-muted);
  border: 0;
  border-radius: 50%;
  width: 24px;
  height: 24px;
  font-size: 16px;
  line-height: 1;
  font-weight: 500;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
  font-family: inherit;
}
.dash-widget-remove:hover {
  background: var(--danger);
  color: var(--paper);
}
.dash-widget[data-edit-mode="1"] .dash-widget-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
/* The widget-head needs to be position:relative so the remove
   button can absolute-position itself in the top-right corner. */
.dash-widget-head {
  position: relative;
  margin-bottom: 16px;
}
.dash-widget-eyebrow {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  /* --text-amber: AA-compliant darker gold (5.55:1 on paper).
     --amber (the brand gold) is only 1.61:1 — fails WCAG. */
  color: var(--text-amber);
  margin-bottom: 4px;
}
.dash-widget-title {
  font-family: 'Fraunces', Georgia, serif;
  font-weight: 500;
  font-size: 22px;
  margin: 0;
  letter-spacing: -0.01em;
  color: var(--ink);
}
.dash-widget-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  /* CRITICAL: no overflow, ever. The widget sizes to its content.
     Scrolling within a widget defeats the whole point of
     resizing — the user resizes to see more or less, not to
     trigger a scrollbar. If the content does not fit at the
     current size, the widget refetches a different amount of
     data (see the per-widget endpoint size= and height= params
     plus the client-side refetch on resize). */
}

/* Phase B v2 — data-density hint. The data-widget-height
   attribute is a HINT for how much data the widget should
   fetch, not a visual constraint. The widget body sizes to
   its content naturally. The three buckets (short/medium/tall)
   are passed to the per-widget endpoint as ?height= and the
   widget renders compact / normal / expanded data
   respectively. No min-height or max-height — the widget
   body fits the content. */
.dash-widget[data-widget-height="short"]  { /* data hint: compact  */ }
.dash-widget[data-widget-height="medium"] { /* data hint: normal   */ }
.dash-widget[data-widget-height="tall"]   { /* data hint: expanded */ }
.dash-widget-foot {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid rgba(36,21,56,0.06);
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--text-muted);
}
.dash-widget-ts {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 11px;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
/* Dashboard button system (PR 3.2) — single .dash-btn base, variants
   inherit geometry (padding, border-radius, min-height, font, transition)
   and only carry color/hover specifics. 4 variants: .dash-empty-cta
   (primary), .dash-flow-cta (primary), .dash-feat-btn-primary
   (primary), .dash-feat-btn-secondary (secondary), .dash-widget-refresh
   (ghost, uses .dash-btn-sm for the smaller touch target). */
.dash-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--ink);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.04em;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
}
.dash-btn:disabled,
.dash-btn[disabled] {
  opacity: 0.6;
  cursor: default;
}
/* Smaller variant — for icon buttons like widget refresh where a
   36px target would crowd the widget header. 32px keeps a
   comfortable touch target on mobile without dominating the row. */
.dash-btn-sm {
  min-height: 32px;
  padding: 0 12px;
  /* Pill radius for the brand-new dashboard buttons. The icon
     button variant (.dash-btn-icon) overrides to 6px for the
     square touch target. */
  border-radius: 999px;
}
/* Icon button — square touch target with the same geometry as
   .dash-btn-sm but rounded corners. Used for the widget refresh
   icon (the icon-only square version). */
.dash-btn-icon {
  border-radius: 6px;
  padding: 0 8px;
}
/* Primary CTA — the brand purple pill on cream surfaces. Used by
   the "Edit dashboard" / "Save layout" buttons. Filled purple
   with cream text, soft purple glow, fully rounded. The .dash-btn
   geometry (font, letter-spacing, transition) is inherited. */
.dash-btn-primary {
  background: var(--primary);
  color: var(--on-primary);
  border-color: var(--primary);
  border-radius: 999px;
  padding: 0 16px;
  box-shadow:
    0 0 0 0 rgba(102, 51, 153, 0),
    0 4px 12px rgba(102, 51, 153, 0.20);
  font-weight: 600;
  letter-spacing: 0.02em;
}
.dash-btn-primary:hover {
  background: var(--primary-deep);
  border-color: var(--primary-deep);
  transform: translateY(-1px);
  box-shadow:
    0 0 0 4px rgba(102, 51, 153, 0.12),
    0 6px 16px rgba(102, 51, 153, 0.28);
}
.dash-btn-primary:active {
  transform: translateY(0);
}
/* Ghost cancel — outlined neutral for the Cancel / Discard button
   next to the primary save. Subtle but legible. */
.dash-btn-ghost {
  background: transparent;
  color: var(--ink);
  border-color: rgba(36, 21, 56, 0.18);
  border-radius: 999px;
  padding: 0 14px;
  font-weight: 500;
}
.dash-btn-ghost:hover {
  background: rgba(36, 21, 56, 0.04);
  border-color: rgba(36, 21, 56, 0.30);
}
/* Refresh button — a small inline pill that sits in the widget
   footer. The dashed-border-when-hovering pattern from the old
   refresh looked noisy; we use a soft purple-tinted hover. */
.dash-widget-refresh {
  color: var(--text-muted);
  border: 0;
  border-radius: 999px;
  padding: 0 10px;
  font-weight: 500;
}
.dash-widget-refresh:hover {
  background: rgba(102, 51, 153, 0.08);
  color: var(--primary-deep);
}
.dash-widget-refresh.is-loading svg {
  animation: dash-refresh-spin 800ms linear infinite;
}
@keyframes dash-refresh-spin {
  from { transform: rotate(0deg); }
  to   { transform: rotate(360deg); }
}

/* Widget 1 — numbers strip */
.dash-numbers {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 28px;
  align-items: end;
  padding: 8px 0 4px;
}
.dash-num { display: flex; flex-direction: column; min-width: 0; }
.dash-num-eyebrow {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
  margin-bottom: 6px;
}
.dash-num-value {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 38px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--ink);
  line-height: 1;
}
.dash-num-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 8px;
}

/* Widget 1 — compact tier (data-widget-size="3"). The widget
   itself is 3/12 of the row (narrow). Stack the three stat
   tiles to 1-col so each tile reads at full widget width, and
   tighten the value font so it doesn't dominate. The renderer
   drops the sub-line at size 3 (see renderNumbersWidget +
   renderAiDraftsWidget in dashboard-render.ts). */
.dash-widget[data-widget-size="3"] .dash-numbers {
  grid-template-columns: 1fr;
  gap: 14px;
}
.dash-widget[data-widget-size="3"] .dash-num-value {
  font-size: 28px;
}

/* Widget 2 — bids by status (SVG bar chart) */
.dash-bars {
  display: flex;
  flex-direction: column;
  flex: 1;
  justify-content: space-between;
}
.dash-bars svg { display: block; }
.dash-bar-num {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  font-weight: 600;
  fill: var(--ink);
}
.dash-bar-label {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  fill: rgba(36,21,56,0.55);
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.dash-bars-foot {
  margin-top: 8px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
}
.dash-bars-total {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  color: var(--text-muted);
}
.dash-bars-cta {
  color: var(--primary);
  text-decoration: none;
  font-weight: 500;
}
.dash-bars-cta:hover { color: var(--primary-deep); }

/* Widget 3 — today's schedule */
.dash-sched-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
}
.dash-sched-item {
  display: grid;
  grid-template-columns: 110px 1fr auto;
  gap: 14px;
  align-items: center;
  padding: 10px 12px;
  background: rgba(36,21,56,0.04);
  border-radius: 8px;
  border-left: 3px solid var(--primary);
}
.dash-sched-item[data-status="completed"] { border-left-color: var(--success); opacity: 0.7; }
.dash-sched-item[data-status="cancelled"],
.dash-sched-item[data-status="skipped"] { border-left-color: rgba(36,21,56,0.20); opacity: 0.55; }
.dash-sched-time {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
}
.dash-sched-building {
  font-size: 14px;
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dash-sched-crew {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 2px;
}
.dash-sched-status {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 4px 8px;
  border-radius: 4px;
  background: rgba(102,51,153,0.10);
  color: var(--primary-deep);
}
.dash-sched-status-completed { background: rgba(74,158,90,0.12); color: var(--text-success); }
.dash-sched-status-cancelled,
.dash-sched-status-skipped  { background: rgba(36,21,56,0.08); color: var(--text-muted); }
.dash-sched-item[data-status="cancelled"] .dash-sched-time,
.dash-sched-item[data-status="cancelled"] .dash-sched-building,
.dash-sched-item[data-status="cancelled"] .dash-sched-crew { text-decoration: line-through; color: var(--ink-3); }
.dash-sched-status-in_progress { background: rgba(212,175,55,0.18); color: var(--text-amber); }

/* Widget 4 — recent activity */
.dash-activity-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}
.dash-activity-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  border-radius: 6px;
  transition: background 150ms ease;
}
.dash-activity-item:hover { background: rgba(36,21,56,0.04); }
.dash-activity-label {
  font-size: 13px;
  color: var(--ink);
  text-transform: capitalize;
}
.dash-activity-meta {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
  display: flex;
  gap: 8px;
}
.dash-activity-actor { font-weight: 500; }
.dash-activity-ts {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  letter-spacing: 0.04em;
}
.dash-activity-link {
  font-size: 11px;
  color: var(--primary);
  text-decoration: none;
  font-weight: 500;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  letter-spacing: 0.04em;
}
.dash-activity-link:hover { color: var(--primary-deep); }

/* Activity timeline (7-day sparkline). Only rendered at size
   12. The 7 bars are pure SVG with weekday labels; the
   wrapper is a flex row so the label sits to the left of the
   chart. */
.dash-activity-timeline {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 12px;
  margin-bottom: 10px;
  background: rgba(102, 51, 153, 0.04);
  border: 1px solid rgba(102, 51, 153, 0.10);
  border-radius: 10px;
}
.dash-activity-timeline-label {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-muted);
  flex-shrink: 0;
  font-weight: 500;
}
.dash-activity-timeline-svg {
  flex: 1;
  height: 44px;
  min-width: 0;
}

/* Schedule hours chart (top-N crews by hours today). Only
   rendered at size 12. A small flex-column of rows; each row
   has the crew name, a horizontal bar (purple), and the hours
   total. */
.dash-sched-chart {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px;
  margin-bottom: 12px;
  background: rgba(102, 51, 153, 0.04);
  border: 1px solid rgba(102, 51, 153, 0.10);
  border-radius: 10px;
}
.dash-sched-chart-label {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--text-muted);
  font-weight: 500;
  margin-bottom: 2px;
}
.dash-sched-chart-row {
  display: grid;
  grid-template-columns: 100px 1fr 50px;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}
.dash-sched-chart-name {
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dash-sched-chart-bar {
  display: block;
  height: 6px;
  background: rgba(102, 51, 153, 0.10);
  border-radius: 3px;
  overflow: hidden;
}
.dash-sched-chart-bar > span {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--primary) 0%, var(--amber) 100%);
  border-radius: 3px;
  transition: width 200ms ease;
}
.dash-sched-chart-hours {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 11px;
  color: var(--text-muted);
  text-align: right;
  letter-spacing: 0.04em;
}

/* Per-size column profile. Larger widgets get more columns
   per row so the wider geometry actually shows more info, not
   just more whitespace. The CSS uses [data-size="N"] on the
   widget body wrapper to flip the grid-template-columns.
   - size 3: hide status, drop the meta line, keep just the
     building + time (3-col widget is too narrow for status)
   - size 6: standard — time + body + status
   - size 9: same as 6 but the building row gets a 2-line
     layout (building + address line) when one is available
   - size 12: same as 9 plus the chart shown above the list */
.dash-sched[data-size="3"] .dash-sched-item {
  grid-template-columns: 80px 1fr;
  padding: 8px 10px;
}
.dash-sched[data-size="3"] .dash-sched-status {
  display: none;
}
.dash-sched[data-size="9"] .dash-sched-item,
.dash-sched[data-size="12"] .dash-sched-item {
  grid-template-columns: 130px 1fr auto;
  padding: 10px 14px;
}
.dash-sched[data-size="3"] .dash-sched-time {
  font-size: 12px;
}

/* Activity widget per-size profile. The activity item is a
   flex row (body + link); at size 3 we drop the link so the
   item stays compact. */
.dash-activity[data-size="3"] .dash-activity-item {
  padding: 6px 8px;
}
.dash-activity[data-size="3"] .dash-activity-link {
  display: none;
}
.dash-activity[data-size="3"] .dash-activity-meta {
  font-size: 10px;
  margin-top: 1px;
}

/* Widget 5 — AI drafts (Pro+ only) */
.dash-ai { padding: 8px 0 4px; flex: 1; display: flex; flex-direction: column; }
.dash-ai-eyebrow {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  margin-bottom: 12px;
}
.dash-ai-bar {
  height: 10px;
  background: rgba(102,51,153,0.10);
  border-radius: 5px;
  overflow: hidden;
  position: relative;
}
.dash-ai-bar-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--primary) 0%, var(--amber) 100%);
  border-radius: 5px;
  transition: width 600ms ease;
}
.dash-ai-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 10px;
}

/* Widget 6 — invoices aging */
.dash-aging {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
  padding: 4px 0 0;
  flex: 1;
}
.dash-aging-cell {
  background: rgba(36,21,56,0.04);
  border-radius: 10px;
  padding: 14px 12px;
  text-align: left;
  text-decoration: none;
  color: inherit;
  transition: background 150ms ease, transform 200ms ease;
  display: block;
}
.dash-aging-cell:hover {
  background: rgba(36,21,56,0.08);
  transform: translateY(-1px);
}
.dash-aging-overdue { border-left: 3px solid var(--danger); }
.dash-aging-due     { border-left: 3px solid var(--amber); }
.dash-aging-paid    { border-left: 3px solid var(--success); }
.dash-aging-eyebrow {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 9px;
  letter-spacing: 0.10em;
  text-transform: uppercase;
  color: var(--text-muted);
  margin-bottom: 6px;
}
.dash-aging-num {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 26px;
  font-weight: 600;
  color: var(--ink);
  line-height: 1;
}

/* Empty state (shared by all widgets) */
.dash-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  padding: 16px 0;
  flex: 1;
}
.dash-empty p {
  margin: 0 0 12px;
  font-size: 14px;
  color: var(--text-muted);
  font-style: italic;
}
/* .dash-empty-cta and .dash-flow-cta are the lavender-pill
   variant of the .dash-btn base. Dashboard refresh 2026-08-12:
   these used to be the filled RebeccaPurple primary (var(--primary)
   + var(--on-primary)); the user asked for the same visual
   identity as the Account card's icon-pill (lavender tint +
   purple text + pill border-radius + inset highlight + glow).
   The !important overrides win over the cream-section .dash-btn
   auto-flip rule so the dark-tinted gradient is replaced by the
   lavender tint. */
.dash-empty-cta,
.dash-flow-cta {
  background: rgba(167, 139, 250, 0.22) !important;
  color: #5a2ca0 !important;
  border-color: transparent !important;
  border-radius: 9999px !important;
  padding: 6px 14px !important;
  font-weight: 600 !important;
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.08),
    inset 0 2px 3px rgba(255, 255, 255, 0.5),
    0 1px 2px rgba(0, 0, 0, 0.12) !important;
  text-shadow: none !important;
  transition: transform 120ms ease, box-shadow 120ms ease, background 120ms ease;
}
.dash-empty-cta:hover,
.dash-flow-cta:hover {
  background: rgba(167, 139, 250, 0.32) !important;
  transform: translateY(-1px);
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.08),
    inset 0 2px 3px rgba(255, 255, 255, 0.6),
    0 4px 8px rgba(0, 0, 0, 0.15) !important;
}
.dash-empty-cta:active,
.dash-flow-cta:active {
  transform: translateY(0);
}
.dash-empty-cta:focus-visible,
.dash-flow-cta:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 3px;
}

/* DASHBOARD-WIDGET-DENSITY-V1.md §P1 — expanded tier (size >= 9).
   Sparkline, delta chip, aging-bucket bar, conversion stat. These
   render inside the existing widget bodies; the widget's outer
   width is set by data-widget-size, so these are fluid. */

/* Sparkline — inline SVG, ~120×40, single primary stroke. The
   renderer pads sparse data to N points and computes min/max for
   the y-axis. The dash-spark-today marker highlights the last
   point (a small filled circle). */
.dash-spark { display: block; width: 100%; height: 40px; margin-top: 16px; }
.dash-spark path.dash-spark-line { fill: none; stroke: var(--primary); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
.dash-spark .dash-spark-axis { stroke: rgba(36, 21, 56, 0.10); stroke-width: 1; stroke-dasharray: 2 3; }
.dash-spark .dash-spark-today { fill: var(--primary); stroke: var(--card-bg, #fff); stroke-width: 1.5; }
.dash-spark-label { display: flex; justify-content: space-between; font-size: 10px; color: var(--text-muted); margin-top: 2px; font-family: 'JetBrains Mono', ui-monospace, monospace; }

/* Delta chip — "↑ 12%" / "↓ 4%" / "— 0%". Sits under a stat value. */
.dash-delta { display: inline-block; font-size: 11px; padding: 2px 7px; border-radius: 4px; margin-top: 6px; font-weight: 600; font-family: 'JetBrains Mono', ui-monospace, monospace; }
.dash-delta-up   { background: rgba(16, 185, 129, 0.14); color: #0a7a4d; }
.dash-delta-down { background: rgba(239, 68, 68, 0.14);  color: #b91c1c; }
.dash-delta-flat { background: rgba(36, 21, 56, 0.06);  color: var(--text-muted); }

/* Aging-bucket bar — horizontal stacked segments, width = cents
   share of total outstanding. Segments use a 4-step warm palette
   (amber → orange → red-orange → red) so the eye reads the most
   overdue portion as the "hottest" color. */
.dash-aging-bars { display: flex; height: 6px; border-radius: 3px; overflow: hidden; margin-top: 14px; background: rgba(36, 21, 56, 0.05); gap: 1px; }
.dash-aging-bars-seg { height: 100%; }
.dash-aging-bars-seg[data-bucket="0-30"]  { background: #E8B847; }
.dash-aging-bars-seg[data-bucket="31-60"] { background: #F08C2E; }
.dash-aging-bars-seg[data-bucket="61-90"] { background: #DC5826; }
.dash-aging-bars-seg[data-bucket="90+"]   { background: #C62828; }
.dash-aging-legend { display: flex; justify-content: space-between; font-size: 10px; color: var(--text-muted); margin-top: 6px; font-family: 'JetBrains Mono', ui-monospace, monospace; }

/* Conversion stat — used by bidsByStatus and prospectsByStage at
   size >= 9. Sits to the right of the chart. */
.dash-conversion { display: flex; flex-direction: column; justify-content: center; padding: 4px 0 4px 18px; border-left: 1px solid rgba(36, 21, 56, 0.08); margin-left: 18px; min-width: 130px; }
.dash-conversion-num { font-size: 22px; font-weight: 600; font-family: 'JetBrains Mono', ui-monospace, monospace; color: var(--ink); line-height: 1; }
.dash-conversion-sub { font-size: 11px; color: var(--text-muted); margin-top: 4px; font-family: 'JetBrains Mono', ui-monospace, monospace; }

/* Expanded-tier footer line (e.g. "Resets in 12 days" for AI
   drafts, "Avg 3.2 days to close" for bids). Sits below the
   widget body, above the existing refresh footer. */
.dash-expanded-foot { font-size: 11px; color: var(--text-muted); margin-top: 10px; padding-top: 8px; border-top: 1px dashed rgba(36, 21, 56, 0.08); font-family: 'JetBrains Mono', ui-monospace, monospace; display: flex; justify-content: space-between; align-items: baseline; }

/* DASHBOARD-WIDGET-DENSITY-V1.md §P2 — hero tier (size 12). The
   top-3 list appears to the RIGHT of the existing tiles/chart
   at full width. The hero row is a 2-col flex (tiles + list)
   that reflows to 1-col on mobile via the @media below. */

/* Hero row wrapper — 2-col flex at >= 720px, 1-col below. */
.dash-hero-row { display: flex; gap: 24px; align-items: stretch; }
.dash-hero-row .dash-hero-main { flex: 1 1 60%; min-width: 0; }
.dash-hero-row .dash-hero-side { flex: 0 0 auto; width: 280px; max-width: 40%; }
@media (max-width: 720px) {
  .dash-hero-row { flex-direction: column; gap: 18px; }
  .dash-hero-row .dash-hero-side { width: 100%; max-width: none; }
}

/* Top-list — shared visual treatment across the 3 hero widgets
   (numbers / aiDrafts / invoicesAging). The list is a column
   of rows; each row is a 2-col grid (title + amount) with a
   meta line below (customer name, days overdue, etc.). */
.dash-toplist { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border-radius: 10px; background: rgba(36, 21, 56, 0.025); border: 1px solid rgba(36, 21, 56, 0.06); height: 100%; box-sizing: border-box; }
.dash-toplist-eyebrow { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--amber, #E8B847); font-family: 'JetBrains Mono', ui-monospace, monospace; font-weight: 600; margin-bottom: 4px; }
.dash-toplist-row { display: grid; grid-template-columns: 1fr auto; gap: 2px 12px; font-size: 13px; align-items: baseline; }
.dash-toplist-title { color: var(--ink, #241538); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.dash-toplist-amount { color: var(--text-muted, #6a5a7d); font-variant-numeric: tabular-nums; font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 12px; }
.dash-toplist-meta { grid-column: 1 / -1; font-size: 11px; color: var(--text-muted, #6a5a7d); display: flex; align-items: center; gap: 6px; margin-top: 2px; }
.dash-toplist-empty { font-size: 12px; color: var(--text-muted, #6a5a7d); font-style: italic; padding: 4px 0; }
/* Per-row hover affordance — the row's title links to the
   underlying entity (bid / invoice). The whole row is a
   single anchor so the click target is the entire row. */
a.dash-toplist-row { text-decoration: none; color: inherit; padding: 4px 6px; margin: -4px -6px; border-radius: 4px; transition: background-color 0.12s ease; }
a.dash-toplist-row:hover { background-color: rgba(36, 21, 56, 0.04); }
a.dash-toplist-row:focus-visible { outline: 2px solid var(--primary, #5a3d8a); outline-offset: 2px; }
/* Days-overdue chip inside the top-list meta line. Amber for
   0-30 days, red for 30+. */
.dash-toplist-days { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 3px; font-family: 'JetBrains Mono', ui-monospace, monospace; }
.dash-toplist-days[data-severity="low"]  { background: rgba(232, 184, 71, 0.18); color: #7a5a14; }
.dash-toplist-days[data-severity="high"] { background: rgba(198, 40, 40, 0.16); color: #8b1a1a; }
/* AI count chip in the top-list meta line (e.g. "12 drafts"). */
.dash-toplist-count { font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 3px; font-family: 'JetBrains Mono', ui-monospace, monospace; background: rgba(90, 61, 138, 0.10); color: var(--primary, #5a3d8a); }
/* v0.10.43 (2026-08-22) — Dark-context overrides for the page-head
 * action-bar buttons (Prospects / Customers / Team overview pages).
 * The base .dash-empty-cta + .dash-btn-ghost rules were designed for
 * CREAM card surfaces (lavender pill on cream, dark text on cream).
 * When used inside .page-head on a dark page, the base styles were
 * nearly invisible — the lavender pill dissolved into the dark
 * purple background and the ghost button's --ink text (#241538,
 * dark purple) was the same color as the page itself. These
 * overrides flip the colors for the dark-context: filled brand
 * purple with cream text on the CTA, light text + light border on
 * the ghost. Specificity beats the .dash-empty-cta !important
 * rules because the page-head prefix adds an additional class.
 *
 * v0.10.43.1 (2026-08-22) — Reset the .dash-empty-cta padding +
 * remove the translateY hover so the primary and ghost have the
 * SAME vertical text position at rest and on hover. The lavender
 * pill rule forces padding: 6px 14px !important which (combined
 * with min-height: 36px) creates a 24px content area; the ghost's
 * padding: 0 14px creates a 36px content area. With align-items:
 * center, the text is centered in each content area, so the
 * primary text sits ~6px higher than the ghost text (the content
 * areas are offset by the 6px top padding). Padding override
 * brings them to the same baseline. */
.page-head .dash-empty-cta {
  background: var(--primary) !important;
  color: var(--on-primary) !important;
  border-color: var(--primary) !important;
  box-shadow:
    0 0 0 0 rgba(102, 51, 153, 0),
    0 4px 12px rgba(102, 51, 153, 0.32) !important;
  text-shadow: none !important;
}
.page-head .dash-empty-cta:hover {
  background: var(--primary-deep) !important;
  border-color: var(--primary-deep) !important;
  transform: translateY(-1px);
  box-shadow:
    0 0 0 4px rgba(102, 51, 153, 0.16),
    0 6px 16px rgba(102, 51, 153, 0.42) !important;
}
.page-head .dash-empty-cta:active {
  transform: translateY(0);
}
.page-head .dash-btn-ghost {
  background: transparent;
  color: var(--paper);
  border-color: rgba(245, 239, 230, 0.28);
}
.page-head .dash-btn-ghost:hover {
  background: rgba(245, 239, 230, 0.06);
  border-color: rgba(245, 239, 230, 0.45);
  color: var(--paper);
}

/* Responsive: stack on mobile, 2-col on tablet. Phase B v2
   switched to a free-form grid; each widget's column span comes
   from its data-widget-size attribute (see .dash-grid-v2 above).
   On mobile every widget goes full-width regardless of size. */
@media (max-width: 1100px) {
  .dash-widget[data-widget-size="3"]  { grid-column: span 6; }
}
@media (max-width: 720px) {
  .dash-widget[data-widget-size="6"],
  .dash-widget[data-widget-size="3"],
  .dash-widget[data-widget-size="12"] { grid-column: span 12; }
  .dash-numbers { grid-template-columns: 1fr; gap: 16px; }
  .dash-sched-item { grid-template-columns: 1fr; gap: 4px; }
  .dash-aging { grid-template-columns: 1fr; }
}

/* =============================================================================
   Dashboard v2 (DASHBOARD-V2.md §PR 3) — process flows + feature cards.

   Revised 2026-08-11:
   - Process flows: vertical "Playbook" stack of 4 stages, each
     a card with evenly-spaced horizontal steps. ↓ dividers
     between stages. Persistent (always visible).
   - Feature cards: 4-up grid (revised from 2-up).

   The process flow stepper uses flex layout: each step gets
   flex: 1 (equal width) and the arrows are flex: 0 0 24px
   (fixed). The result: steps are evenly distributed across the
   card's width regardless of step count.
   ============================================================================= */
.dash-section {
  margin-top: 40px;
  scroll-margin-top: 24px;
}
/* Section heading — visually subdued so it doesn't compete with
   the widget cards, but semantically present for screen readers
   and the table of contents. */
.dash-section-heading {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--text-muted);
  margin: 0 0 16px;
}
.dash-section[hidden] { display: none; }

/* Process flows — vertical playbook of stages */
.dash-flow-grid {
  display: flex;
  flex-direction: column;
}
.dash-flow-card {
  background: var(--paper);
  color: var(--ink);
  border: 1px solid rgba(36,21,56,0.10);
  border-radius: 14px;
  padding: 24px 28px;
  box-shadow:
    0 0 24px 2px var(--primary-shine),
    0 2px 8px rgba(0,0,0,0.20);
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.dash-flow-head {
  min-width: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.dash-flow-head-text { min-width: 0; flex: 1; }
.dash-flow-title {
  font-family: 'Fraunces', Georgia, serif;
  font-weight: 500;
  font-size: 22px;
  margin: 0 0 4px;
  color: var(--ink);
  letter-spacing: -0.01em;
}
.dash-flow-subhead {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.dash-flow-cta-circle {
  /* On the playbook head, the icon-circle is a smaller sibling
   * of the Account card's 56x56 — the playbook sits in a narrower
   * column, so 48x48 reads better. Tighter to the card edge. */
  width: 48px; height: 48px;
  flex-shrink: 0;
}
.dash-flow-cta-circle svg { width: 24px; height: 24px; }
/* The stepper. flex layout: each step = flex: 1, arrows = flex: 0 0
   24px. Steps distribute evenly across the card. */
.dash-flow-steps {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  align-items: stretch;
  gap: 0;
  width: 100%;
}
/* Each step is a <li> wrapping an <a>. The <a> takes full height.
   flex: 1 → all steps equal width, regardless of label length. */
.dash-flow-step {
  flex: 1;
  display: flex;
  min-width: 0;
}
.dash-flow-step:not(:last-of-type) {
  margin-right: 12px;
}
.dash-flow-step-link {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 10px;
  background: rgba(36,21,56,0.04);
  border: 1px solid rgba(36,21,56,0.06);
  text-decoration: none;
  color: inherit;
  width: 100%;
  transition: background 150ms ease, transform 200ms ease, border-color 150ms ease;
}
.dash-flow-step-link:hover {
  background: rgba(102,51,153,0.08);
  border-color: rgba(102,51,153,0.18);
  transform: translateY(-1px);
}
.dash-flow-num {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: rgba(102,51,153,0.10);
  border: 1px solid rgba(102,51,153,0.18);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--primary);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}
.dash-flow-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.dash-flow-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dash-flow-help {
  font-size: 11px;
  color: var(--text-muted);
  font-style: italic;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* The "↓" divider between stage cards. Centered, generous
   vertical space, the brand purple. */
.dash-flow-divider {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 14px 0;
  color: rgba(102,51,153,0.50);
  font-size: 28px;
  line-height: 1;
  user-select: none;
}
.dash-flow-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
/* Feature cards — 4-up grid (revised from 2-up) */
.dash-feat-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
}
.dash-feat-card {
  background: var(--paper);
  color: var(--ink);
  border: 1px solid rgba(36,21,56,0.10);
  border-radius: 14px;
  padding: 20px 22px;
  box-shadow:
    0 0 24px 2px var(--primary-shine),
    0 2px 8px rgba(0,0,0,0.20);
  display: flex;
  flex-direction: column;
  gap: 14px;
  transition: transform 200ms ease, box-shadow 200ms ease;
  min-height: 150px;
}
.dash-feat-card:hover {
  transform: translateY(-1px);
  box-shadow:
    0 0 32px 4px var(--primary-shine),
    0 4px 14px rgba(0,0,0,0.30);
}
.dash-feat-head { min-width: 0; }
.dash-feat-title {
  font-family: 'Fraunces', Georgia, serif;
  font-weight: 500;
  font-size: 20px;
  margin: 0 0 4px;
  color: var(--ink);
  letter-spacing: -0.01em;
}
.dash-feat-sub {
  font-size: 11px;
  color: var(--text-muted);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  letter-spacing: 0.04em;
}
.dash-feat-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: auto;
}
/* .dash-feat-btn-primary + .dash-feat-btn-secondary inherit
   geometry from .dash-btn. Comment on min-height lives at
   .dash-btn. */
.dash-feat-btn-primary {
  background: var(--primary);
  color: var(--on-primary);
  border-color: var(--primary);
}
.dash-feat-btn-primary:hover {
  background: var(--primary-deep);
  border-color: var(--primary-deep);
}
.dash-feat-btn-secondary {
  background: transparent;
  color: var(--ink);
  border-color: rgba(36,21,56,0.18);
}
.dash-feat-btn-secondary:hover {
  background: rgba(36,21,56,0.04);
  border-color: rgba(36,21,56,0.30);
}

/* Responsive: collapse to 2-up at tablet, 1-up at mobile. */
@media (max-width: 1000px) {
  .dash-feat-grid { grid-template-columns: repeat(2, 1fr); }
}
@media (max-width: 720px) {
  .dash-feat-grid { grid-template-columns: 1fr; }
  /* On mobile, the stepper becomes vertical (steps stack, arrows
     rotate to point down — same logical direction as the stage
     dividers). */
  .dash-flow-steps { flex-direction: column; gap: 8px; }
  .dash-flow-step:not(:last-of-type) { margin-right: 0; }
  .dash-flow-step-link { padding: 10px 14px; }
}

/* =============================================================================
   Bid Generator landing page (2026-08-12) — the v1/v2/v3 chooser.

   Three cream cards in a 1-up / 2-up / 3-up grid depending on
   viewport. The card visual reuses .cream-card-sm as a base; the
   chooser adds a version pill, a tier label, a Fraunces title, an
   Inter description, and a CTA button at the bottom.

   Tier gating: when the active org's tier is below the option's
   minTier, the card is faded and the CTA becomes a purple
   "Upgrade to <tier>" link to /app/billing?from=bid-generator&option=vN.
   Per docs/BID-GENERATOR.md §6:
     v1 → all tiers
     v2 → Pro + Corporate (LLM drafting)
     v3 → Solo+ (programmatic chat)
   ============================================================================= */
.bid-generator-cream {
  margin-top: 8px;
}
.bid-generator-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 20px;
  margin: 0 0 24px;
}
@media (max-width: 960px) {
  .bid-generator-grid { grid-template-columns: 1fr; }
}
.bg-card {
  /* Cream card on a cream section — no extra border or shadow
     beyond what .cream-section's children get. The chooser cards
     sit FLUSH inside the section, not lifted. */
  background: transparent;
  color: var(--ink);
  border: 1px solid rgba(0, 0, 0, 0.1);
  border-radius: 16px;
  padding: 24px 26px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  position: relative;
  transition: border-color 200ms ease, transform 200ms ease, background 200ms ease;
  overflow: hidden;
}
/* Hero image at the top of the card. Bleeds to the card edges via
   negative margins (matches the .bg-card padding). 16:9, object-fit
   cover so the underlying illustration always fills. The 1px
   border-bottom is the cream-section → image edge; gives the
   image a defined bottom edge instead of bleeding into the text. */
.bg-card-image-wrap {
  margin: -24px -26px 4px;
  border-radius: 16px 16px 0 0;
  overflow: hidden;
  aspect-ratio: 16 / 9;
  background: rgba(0, 0, 0, 0.04);
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}
.bg-card-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
}
.bg-card:hover {
  border-color: rgba(167, 139, 250, 0.4);
  transform: translateY(-1px);
  background: rgba(255, 255, 255, 0.4);
}
.bg-card:focus-within {
  border-color: var(--primary);
}
/* Gated: faded, the "Open..." CTA flips to an upgrade link. */
.bg-card--gated {
  opacity: 0.72;
  background: rgba(0, 0, 0, 0.02);
}
.bg-card--gated:hover {
  opacity: 0.92;
}
.bg-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bg-card-version {
  /* v1 / v2 / v3 — the build order pill. Mono uppercase,
     lavender on a low-alpha lavender wash. */
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 11px;
  letter-spacing: 0.18em;
  font-weight: 600;
  color: var(--primary);
  background: rgba(167, 139, 250, 0.18);
  border-radius: 999px;
  padding: 4px 10px;
  text-transform: uppercase;
}
.bg-card-tier {
  /* The "All tiers" / "Pro + Corporate" / "Solo +" pill. */
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px;
  letter-spacing: 0.14em;
  font-weight: 600;
  color: #4a4458;
  background: rgba(0, 0, 0, 0.04);
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 999px;
  padding: 4px 10px;
  text-transform: uppercase;
  white-space: nowrap;
}
.bg-card-title {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 24px;
  font-weight: 500;
  color: var(--ink);
  margin: 0;
  letter-spacing: -0.01em;
  line-height: 1.15;
}
.bg-card-desc {
  color: rgba(0, 0, 0, 0.72);
  font-size: 14px;
  line-height: 1.55;
  margin: 0;
  flex: 1;
}
.bg-card-foot {
  margin-top: 4px;
}
.bg-card-cta {
  width: 100%;
  justify-content: center;
}
/* The gated CTA — purple pill (NOT the primary amber button).
   The amber button is reserved for "open this thing now" actions;
   the purple pill signals "this is an upsell, not a direct path." */
.bg-card-cta--gated {
  background: rgba(167, 139, 250, 0.12);
  color: var(--primary);
  border: 1px solid rgba(102, 51, 153, 0.3);
  font-weight: 600;
}
.bg-card-cta--gated:hover {
  background: rgba(167, 139, 250, 0.2);
  color: var(--primary);
  border-color: rgba(102, 51, 153, 0.5);
}
.bid-generator-foot {
  text-align: center;
  color: #4a4458;
  font-size: 14px;
  margin: 8px 0 0;
}
.bid-generator-foot a {
  color: var(--primary);
  font-weight: 500;
  text-decoration: none;
}
.bid-generator-foot a:hover {
  text-decoration: underline;
  color: var(--primary);
}

/* Back-link — the small "← Back to <parent>" link that sits above
   the page-head on sub-pages (e.g. /app/pipeline/bids, which is
   inside the Pipeline section but isn't a tab destination). The
   subnav lives only on the 6 tab destinations; sub-pages get a
   back-link instead. Per user 2026-08-12. */
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  color: var(--paper-2);
  text-decoration: none;
  margin: 0 0 12px 0;
  padding: 4px 0;
  transition: color 150ms ease, transform 150ms ease;
}
.back-link:hover {
  color: var(--paper);
  transform: translateX(-2px);
}
.back-link:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
  outline-offset: 3px;
  border-radius: 4px;
}

/* Dashboard refresh 2026-08-12 — the .icon-circle button.
 * 56x56 purple-tinted circle with a centered SVG icon, 3D inset
 * shadow stack, and a hover lift. Factored from the .import-card-icon
 * in app-import.ts so the Account card's Import + Edit Dashboard
 * pencil buttons share the same recipe. */
.icon-circle {
  display: inline-flex;
  align-items: center; justify-content: center;
  width: 56px; height: 56px;
  background: rgba(167, 139, 250, 0.22);
  color: #5a2ca0;
  border-radius: 50%;
  border: 0;
  cursor: pointer;
  text-decoration: none;
  flex-shrink: 0;
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.1),
    inset 0 2px 3px rgba(255, 255, 255, 0.6),
    0 1px 2px rgba(0, 0, 0, 0.15);
  transition: transform 120ms ease, box-shadow 120ms ease, background 120ms ease;
}
.icon-circle:hover {
  background: rgba(167, 139, 250, 0.32);
  transform: translateY(-1px);
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.1),
    inset 0 2px 3px rgba(255, 255, 255, 0.7),
    0 4px 8px rgba(0, 0, 0, 0.2);
}
.icon-circle:active {
  transform: translateY(0);
  box-shadow:
    inset 0 1px 3px rgba(0, 0, 0, 0.15),
    0 1px 2px rgba(0, 0, 0, 0.1);
}
.icon-circle:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 3px;
}
.icon-circle svg {
  width: 32px; height: 32px;
}

/* Icon-pill — the .icon-circle shape extended horizontally with
 * an optional text label. Same lavender visual identity (the
 * cream-card-suitable tint, the inset highlights, the glow
 * lift) but with auto width + rounded pill ends so the icon
 * and label sit side by side. Used on the Account card's two
 * primary actions (Import + Edit Dashboard) where the icon
 * alone didn't carry enough semantic weight — the text label
 * tells the operator what the button does without needing the
 * title/aria-label hint.
 *
 * The pill height matches the icon-circle (56px) so the two
 * actions sit visually balanced in the Account card row. The
 * border-radius is half the height (28px) so the ends are
 * perfect semicircles — the same visual rhythm as a full
 * circle, just stretched. The SVG inside is slightly smaller
 * (28x28 vs the circle's 32x32) so the icon + text feel
 * proportional, not icon-dominant. */
.icon-pill {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 56px;
  padding: 0 22px 0 14px;
  /* v0.12.23 (Pass 10 a11y) — solid color instead of
     rgba(167, 139, 250, 0.22). axe-core 4.10.2 composites
     rgba() on the body bg, not the cream-card-sm's cream
     paper — so it reported bg #412f63 (lavender composited
     on dark #241538) instead of the actual #E4D9EA (lavender
     composited on cream #F5EFE6). The cream-resolved color
     is what the user actually sees; pre-computing it as a
     solid #E4D9EA makes axe read the right bg. Visually
     identical to the rgba version on the cream-card-sm
     surface (which is the only place icon-pill is used). */
  background: #E4D9EA;
  color: var(--primary-soft);
  border-radius: 28px;
  border: 0;
  cursor: pointer;
  text-decoration: none;
  flex-shrink: 0;
  font-family: 'Inter', system-ui, -apple-system, sans-serif;
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.1),
    inset 0 2px 3px rgba(255, 255, 255, 0.6),
    0 1px 2px rgba(0, 0, 0, 0.15);
  transition: transform 120ms ease, box-shadow 120ms ease, background 120ms ease;
}
.icon-pill:hover {
  /* v0.12.23 (Pass 10 a11y) — solid #DCCFEC matches the
     pre-composited 32%-lavender-on-cream value (was rgba). */
  background: #DCCFEC;
  transform: translateY(-1px);
  box-shadow:
    inset 0 -2px 4px rgba(0, 0, 0, 0.1),
    inset 0 2px 3px rgba(255, 255, 255, 0.7),
    0 4px 8px rgba(0, 0, 0, 0.2);
}
.icon-pill:active {
  transform: translateY(0);
  box-shadow:
    inset 0 1px 3px rgba(0, 0, 0, 0.15),
    0 1px 2px rgba(0, 0, 0, 0.1);
}
.icon-pill:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 3px;
}
.icon-pill svg {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
}

/* Inline-editable org name on the dashboard Account card.
 * Matches the form-value span pattern from entity-popup so the
 * dashed purple underline + click-to-edit affordance is consistent. */
.account-org-name {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 22px;
  font-weight: 600;
  color: var(--ink);
  cursor: text;
  border-bottom: 1px dashed transparent;
  padding: 2px 4px;
  margin: -2px -4px;
  border-radius: 4px;
  display: inline-block;
  transition: border-color 150ms ease, background 150ms ease;
  letter-spacing: -0.01em;
}
.account-org-name:hover {
  border-bottom-color: rgba(102, 51, 153, 0.5);
}
.account-org-name:focus {
  outline: none;
  background: rgba(102, 51, 153, 0.08);
}
.account-org-name-input {
  font-family: 'Fraunces', Georgia, serif;
  font-size: 22px;
  font-weight: 600;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid color-mix(in srgb, var(--primary) 50%, transparent);
  border-radius: 6px;
  padding: 2px 8px;
  margin: -2px -4px;
  width: 100%;
  max-width: 480px;
  letter-spacing: -0.01em;
}
.account-org-name-input:focus {
  outline: none;
  border-color: var(--primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary) 20%, transparent);
}

/* Account card layout — left side is the editable name, right side
 * is a small cluster of icon-circle buttons. The grid keeps both
 * sides vertically aligned regardless of name length. */
.account-card-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 20px;
  align-items: center;
  margin-top: 8px;
}
.account-card-actions {
  display: flex;
  gap: 10px;
  align-items: center;
}

/* NAV-RESTRUCTURE PR 3 (2026-08-11) — the shared entity-popup
 * styles (dialog wrapper, slide-in animation, depth shadow,
 * backdrop). The body content is styled by the page (e.g.
 * .prospect-popup-card or its replacement). */
${entityPopupCss()}

/* Dashboard refresh 2026-08-12 — the org picker dialog (modal
 * switcher). Mounted in renderShell on every signed-in /app/* page.
 * Two modes: 'simple' (shell) and 'rich' (org-settings). The CSS
 * is shared; the rich mode just unlocks the .org-picker-stats
 * sub-row per the simple/rich render in lib/org-picker.ts. */
${orgPickerCss()}

/* Dashboard refresh 2026-08-12 — the app footer (horizontal text
 * link row, pipe-separated). Mounted in renderShell on every
 * signed-in /app/* page. */
${appFooterCss()}

/* =============================================================================
 * IA-V3 PR-A (2026-08-14) — New topnav (parent tabs + hover-popup +
 * avatar dropdown). The V2 brand + tab-segmented + hamburger is
 * replaced. Visual spec per archive/IA-V3.md §9.8. The hover-popup uses
 * CSS-only :hover + :focus-within for open/close; JS handles
 * the ARIA state and Esc-to-close.
 *
 * Colors: cream-2 surface on hover/active for the parent tab,
 * cream-1 (page cream) for the popup card, --accent (purple) for
 * the active subtab marker, --ink for text.
 * ============================================================================= */

/* The new topbar wraps the V2 .topbar styles. The V2 topbar is
   still used by the signed-out shell (the sign-in form), so we
   don't change the .topbar class itself — we add .topbar-v3 for
   the new structure and only apply the new styles to that
   variant. */
.topbar-v3 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 64px;
  padding: 12px 32px;
  border-bottom: 1px solid var(--rule);
  /* v0.11.5 (2026-08-24) — sticky → fixed. Same rationale as the
     .topbar rule above: the user wanted the navbar locked to the
     viewport top, never scrolling. The body has padding-top: 64px
     to offset. The position: sticky on the trial banner (below)
     sticks at top: 64px, which is just below this fixed topbar. */
  position: fixed; top: 0; left: 0; right: 0; z-index: 10;
  background: rgba(36, 21, 56, 0.85);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  gap: 24px;
  /* v0.10.28 (2026-08-21) — last-resort horizontal guard. The
   * .topbar-left has flex: 1 1 auto + min-width: 0 so the parent
   * tabs shrink to fit; the .topbar-right has flex-shrink: 0 so
   * the 5-icon cluster stays at its 280px floor. If anything
   * still overflows (a future icon, an unanticipated wrap),
   * overflow-x: clip prevents the horizontal scrollbar.
   *
   * v0.10.42.1 (2026-08-22) — CHANGED overflow-x: hidden to
   * overflow-x: clip. The CSS spec says: when one axis is
   * hidden / scroll / auto, the other axis is COMPUTED as auto
   * instead of the declared visible. So overflow-x: hidden was
   * forcing overflow-y: auto on the topbar, which clipped the
   * .parent-popup (position: absolute; top: 100%) to the
   * topbar's 64px box. The popup's overflow-y: auto then gave
   * the "tiny scrollable window" symptom — only the
   * .parent-popup-section strip fit inside the topbar; the 10
   * subtab items were clipped below. clip clips the same way
   * for the user-visible scrollbar but does NOT establish a
   * scroll container on the other axis, so overflow-y: visible
   * stays in effect and the popup extends below the topbar as
   * designed. Browser support: Chrome 90+, Safari 16+,
   * Firefox 81+ — all our supported targets. */
  overflow-x: clip;
}
.topbar-v3 .topbar-left {
  display: flex; align-items: center; gap: 24px; min-width: 0;
  /* v0.10.28 (2026-08-21) — let the left side take all remaining
   * space after the right-side cluster. Without flex: 1 1 auto,
   * the .topbar-left only takes its content's natural width and
   * the right-side cluster's 280px would clip into the parent
   * tab labels at 769-960px. With flex: 1 1 auto, the parent
   * tabs shrink via min-width: 0 + white-space: nowrap. */
  flex: 1 1 auto;
}
.topbar-v3 .topbar-right {
  display: flex; align-items: center; gap: 8px; flex-shrink: 0;
}

/* v0.10.28 (2026-08-21) — condensed topbar at 769-880px. Above
 * 880px the desktop topbar has plenty of room (right-side cluster
 * ~280px + 4 parent tabs at 14px monospace each ~100px = ~720px,
 * plus monogram + padding = ~800px). At 769-880px (the seam
 * between desktop-topbar and mobile-drawer), the 4 tabs don't
 * quite fit: "Communications" wraps or clips. Tighten the
 * parent-tab font to 13px + padding to 12px so the 4 tabs fit
 * cleanly. The mobile drawer at ≤768px has its own override
 * (below) — this 880px breakpoint only affects the narrow-
 * desktop range. */
@media (max-width: 880px) {
  .topbar-v3 { padding: 8px 16px; gap: 12px; }
  .topbar-v3 .topbar-left { gap: 12px; }
  .topbar-v3 .parent-tab { padding: 0 12px; font-size: 13px; height: 40px; }
}

/* Tidy monogram — the "T" letter on the far left. Replaces the V2
   brand wordmark ("T" + animated "idyOS"). Per archive/IA-V3.md §1.5,
   the monogram links to /app. 28px tall, sits in a 36x36 click
   area. The animated char-brush is kept for the T (one letter,
   so the staggered animation is a single 0.05s reveal). */
.tidy-monogram {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  font-family: 'Outfit', 'Inter', system-ui, sans-serif;
  font-weight: 800;
  font-size: 22px;
  line-height: 1;
  color: var(--amber);
  background: linear-gradient(135deg, var(--primary-deep) 0%, var(--primary) 100%);
  text-decoration: none;
  flex-shrink: 0;
  position: relative;
  box-shadow:
    inset 0 1px 0 rgba(245, 239, 230, 0.18),
    inset 0 -1px 0 rgba(0, 0, 0, 0.25),
    0 2px 6px rgba(0, 0, 0, 0.35);
  transition: transform 200ms ease, box-shadow 200ms ease;
}
.tidy-monogram:hover {
  transform: translateY(-1px);
  box-shadow:
    inset 0 1px 0 rgba(245, 239, 230, 0.22),
    inset 0 -1px 0 rgba(0, 0, 0, 0.28),
    0 4px 10px rgba(0, 0, 0, 0.42);
}
.tidy-monogram:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
  outline-offset: 3px;
}

/* Parent tab strip — horizontal flex of 4 tabs, each wrapped in
   a .parent-tab-wrap for the hover-popup positioning. */
.parent-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}
.parent-tab-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.parent-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 44px;
  padding: 0 16px;
  border-radius: 8px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 14px;
  font-weight: 500;
  color: var(--ink-muted, var(--paper-2));
  text-decoration: none;
  white-space: nowrap;
  transition: color 150ms ease, background 150ms ease;
  position: relative;
}
.parent-tab:hover {
  /* v0.7.10 — was var(--ink, var(--paper)). The fallback never
   * fired because --ink IS defined (#241538, the dark purple
   * topbar bg), so the hover color was dark-purple-on-dark-purple:
   * unreadable. Fix: use a paper shade directly. --paper is the
   * bright cream; --paper-2 is the darker cream/taupe. The hover
   * lands at --paper (full brightness) so the text lifts clearly
   * against the dark purple topbar without competing with the
   * --amber active state. */
  color: var(--paper);
  background: rgba(245, 239, 230, 0.06);
}
.parent-tab.active {
  color: var(--amber);
  background: var(--cream-2, rgba(212, 202, 186, 0.18));
  font-weight: 600;
}
.parent-tab:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
  outline-offset: 2px;
}
/* Instant show/hide. No JS timer for the CSS-only path. The :has()
 * clause keeps the popup visible when the cursor's ON the popup
 * (the popup is position: absolute, so the wrap's :hover doesn't
 * include the popup). Three triggers, three states:
 *   - wrap :hover           → tab-focused
 *   - wrap:has(popup:hover) → cursor on popup (subtabs clickable)
 *   - wrap:focus-within      → keyboard focus
 *
 * v0.10.44 (2026-08-22) — Added .parent-tab-wrap.is-open
 * .parent-popup as a fourth trigger. The CSS-only :hover +
 * :has() + :focus-within path has a known Chrome bug where :has()
 * fails to re-evaluate when the cursor is stationary — the popup
 * then disappears the moment the user stops moving the mouse,
 * even though the cursor is still on the popup. The fix is in
 * the IIFE below: JS adds/removes .is-open on the wrap based
 * on mouseenter/mouseleave on BOTH the wrap and the popup, with
 * a 150ms grace period before closing to prevent flicker. The
 * CSS :hover + :has() + :focus-within rules above stay as a
 * fallback for the brief window between SSR and the IIFE running
 * (and for the JS-disabled case). See the v0.10.44 test file
 * for the source-read lock-in checks. */
.parent-tab-wrap:hover .parent-popup,
.parent-tab-wrap:has(.parent-popup:hover) .parent-popup,
.parent-tab-wrap:focus-within .parent-popup,
.parent-tab-wrap.is-open .parent-popup {
  display: block;
  /* v0.10.45 (2026-08-22) — opacity-only animation (was
   * transform: translateY(-4px) → 0 in v0.10.44). The transform-based
   * animation was the layout-reflow culprit that made :has() lose
   * track of the cursor mid-animation. Opacity is paint-only, no
   * reflow, no :has() re-evaluation race. */
  animation: parent-popup-in 100ms ease-out;
}
@keyframes parent-popup-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .parent-tab-wrap:hover .parent-popup,
  .parent-tab-wrap:has(.parent-popup:hover) .parent-popup,
  .parent-tab-wrap:focus-within .parent-popup {
    animation: none;
  }
}

.parent-popup {
  display: none;
  position: absolute;
  /* No gap below the tab — the cursor needs a continuous hover path
   * from the tab onto the popup. The popup also has JS-managed
   * .is-open state (see renderTopbarV3) so the popup stays open
   * when the cursor moves from the tab onto the popup. */
  top: 100%;
  margin-top: 0;
  left: 0;
  min-width: 280px;
  max-width: 320px;
  background: var(--cream-1, var(--paper));
  color: var(--ink, #241538);
  border: 1px solid var(--rule-strong, rgba(245, 239, 230, 0.22));
  border-radius: 8px;
  padding: 6px;
  box-shadow:
    0 0 32px 8px rgba(167, 139, 250, 0.18),
    0 8px 24px rgba(0, 0, 0, 0.45),
    0 2px 6px rgba(0, 0, 0, 0.25);
  z-index: 1000;
  font-family: 'Inter', system-ui, sans-serif;
  /* v0.10.28 (2026-08-21) — Safari popup overflow guard. The
   * popup is positioned at top: 100% of the parent tab, so it
   * grows downward. In Safari the subtab descriptions wrap to
   * 2-3 lines (Inter 13px @ ~14px tall × 280-320px width fits
   * ~28 chars/line; the 7-9 subtab descriptions are 50-90 chars),
   * so each row grows to 60-72px and the popup reaches 450-700px.
   * Without these 3 rules, the popup overflows off the bottom of
   * the viewport with no scrollbar — the bottom 2-3 subtabs become
   * unreachable. The 64px topbar-height subtraction keeps the
   * popup anchored to the topbar (it sits below the tab). */
  max-height: calc(100vh - 64px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.parent-popup-section {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  /* v0.7.6 a11y pass: solid #4a4458 (was rgba(0,0,0,0.55) = 4.60:1,
   * barely passing AA, failing AAA). 8.13:1 on #F5EFE6, passes AAA
   * for the small uppercase letter forms. */
  color: #4a4458;
  padding: 10px 12px 4px;
  /* Brand purple underline anchors the section header (per archive/IA-V3.md
   * §9.8 — same divider language as the form-footer in entity
   * popups). */
  border-bottom: 1px solid color-mix(in srgb, var(--primary, #663399) 30%, transparent);
  margin-bottom: 4px;
}
.subtab {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 44px;
  padding: 8px 12px 8px 20px;
  border-radius: 6px;
  color: var(--ink, #241538);
  text-decoration: none;
  position: relative;
  transition: background 100ms ease;
}
.subtab:hover {
  background: var(--cream-2, rgba(212, 202, 186, 0.45));
}
/* Active subtab: 3px brand-purple left border (replaces the 6px
 * filled dot). More visible at a glance, matches the "primary"
 * accent language used elsewhere in the app. */
.subtab.active {
  color: var(--ink, #241538);
  font-weight: 600;
  background: color-mix(in srgb, var(--primary, #663399) 8%, transparent);
}
.subtab.active::before {
  content: '';
  position: absolute;
  left: 0; top: 8px; bottom: 8px;
  width: 3px;
  border-radius: 0 2px 2px 0;
  background: var(--primary, #663399);
}
/* Hover arrow indicator (per archive/IA-V3.md §9.8 — "Linear-style" → that
 * slides in from the right). Indicates the row leads somewhere. */
.subtab::after {
  content: '→';
  position: absolute;
  right: 12px;
  top: 50%;
  transform: translate(8px, -50%);
  opacity: 0;
  color: var(--primary, #663399);
  font-size: 16px;
  line-height: 1;
  transition: transform 120ms ease, opacity 120ms ease;
}
.subtab:hover::after {
  opacity: 1;
  transform: translate(0, -50%);
}
.subtab-label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
  color: inherit;
  letter-spacing: 0.01em;
}
.subtab-desc {
  font-family: 'Inter', system-ui, sans-serif;
  /* v0.7.6 a11y pass: bumped from 12px → 13px + solid color.
   * The previous rgba(0,0,0,0.65) gave 6.64:1 (fails WCAG AAA for
   * small text). #4a4458 on #F5EFE6 = 8.13:1, passes AAA. */
  font-size: 13px;
  line-height: 1.4;
  color: #4a4458;
  margin-top: 3px;
  /* v0.10.28 (2026-08-21) — Safari 2-line clamp. Safari renders
   * the description at a wider line-width than Chrome (the
   * Inter font metrics differ slightly), so descriptions that
   * fit on 1 line in Chrome wrap to 2-3 lines in Safari and
   * push each subtab row from 44px → 60-72px, overflowing the
   * .parent-popup max-height. Clamping to 2 lines keeps every
   * row at max ~50px in both browsers. The unprefixed property
   * covers Chrome 120+ and Firefox 68+; Safari honors
   * -webkit-line-clamp (Safari 16+). */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
}
.subtab.active .subtab-desc {
  /* v0.7.6 a11y pass: solid color, AAA-compliant. */
  color: #2a1a45;
}
/* "Coming soon" subtabs (PR-E and others) — non-interactive, muted.
 * The future subtab itself stays at 0.55 opacity (per the locked
 * §14.7b design decision — the "coming soon" affordance is the
 * opacity, not the text). */
.subtab.future {
  cursor: default;
  opacity: 0.65;
}
.subtab.future:hover {
  background: transparent;
}
.subtab.future::after {
  display: none;
}
.subtab-future-tag {
  display: inline-block;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  /* v0.7.6 a11y pass: bumped 9px → 10px. Tiny uppercase letters need
   * to be legible. The "COMING SOON" tag is the only label a
   * future-subtab has, so it must be readable. */
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  /* v0.7.6 a11y pass: solid #4a4458 + solid #ebe2d2 bg.
   * Previous rgba(0,0,0,0.55) on rgba(0,0,0,0.06) = 4.16:1, fails
   * AA. New pair: 8.13:1, passes AAA. */
  color: #4a4458;
  background: #ebe2d2;
  padding: 2px 7px;
  border-radius: 3px;
  margin-left: 8px;
  vertical-align: 1px;
}
.subtab:focus-visible {
  outline: 2px solid var(--primary, #663399);
  outline-offset: -2px;
}
/* Popup footer — "View all [section] →" link, anchors each popup
 * to its section Overview. Same divider language as the section
 * header (purple underline) for visual rhythm. */
.parent-popup-footer {
  border-top: 1px solid color-mix(in srgb, var(--primary, #663399) 20%, transparent);
  margin-top: 4px;
  padding: 6px 4px 2px;
}
.parent-popup-footer a {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  border-radius: 6px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--primary, #663399);
  text-decoration: none;
  transition: background 100ms ease;
}
.parent-popup-footer a:hover {
  background: color-mix(in srgb, var(--primary, #663399) 8%, transparent);
}

.icon-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid var(--rule, rgba(245, 239, 230, 0.12));
  background: transparent;
  color: var(--paper, #F5EFE6);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 150ms ease, border-color 150ms ease, color 150ms ease;
  position: relative;
}
.icon-btn:hover:not(:disabled) {
  background: rgba(245, 239, 230, 0.08);
  border-color: var(--rule-strong, rgba(245, 239, 230, 0.22));
  color: var(--amber, #E8B847);
}
.icon-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
  outline-offset: 2px;
}
.icon-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.icon-bell {
  display: block;
  width: 18px;
  height: 18px;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23F5EFE6' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9'/><path d='M10.3 21a1.94 1.94 0 0 0 3.4 0'/></svg>");
  background-size: contain;
  background-repeat: no-repeat;
  background-position: center;
}
.icon-search {
  display: block;
  width: 18px;
  height: 18px;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23F5EFE6' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='11' cy='11' r='8'/><path d='m21 21-4.3-4.3'/></svg>");
  background-size: contain;
  background-repeat: no-repeat;
  background-position: center;
}

.avatar-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.avatar-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid var(--rule, rgba(245, 239, 230, 0.18));
  background: linear-gradient(135deg, var(--primary-deep, #4F2670) 0%, var(--primary, #663399) 100%);
  color: var(--amber, #E8B847);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
  font-family: 'Outfit', 'Inter', system-ui, sans-serif;
  font-weight: 700;
  font-size: 14px;
  box-shadow:
    inset 0 1px 0 rgba(245, 239, 230, 0.12),
    0 2px 4px rgba(0, 0, 0, 0.25);
  transition: transform 150ms ease, box-shadow 150ms ease, border-color 150ms ease;
}
.avatar-btn:hover {
  transform: translateY(-1px);
  border-color: var(--amber, #E8B847);
  box-shadow:
    inset 0 1px 0 rgba(245, 239, 230, 0.16),
    0 4px 8px rgba(0, 0, 0, 0.35);
}
.avatar-btn[aria-expanded="true"] {
  border-color: var(--amber, #E8B847);
}
.avatar-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 75%, transparent);
  outline-offset: 2px;
}
.avatar-initial {
  display: inline-block;
  line-height: 1;
  text-transform: uppercase;
}

.avatar-dropdown {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: 240px;
  background: var(--cream-1, var(--paper));
  color: var(--ink, #241538);
  border: 1px solid var(--rule-strong, rgba(245, 239, 230, 0.22));
  border-radius: 8px;
  padding: 6px;
  box-shadow:
    0 0 32px 8px rgba(167, 139, 250, 0.18),
    0 8px 24px rgba(0, 0, 0, 0.45),
    0 2px 6px rgba(0, 0, 0, 0.25);
  z-index: 1000;
  font-family: 'Inter', system-ui, sans-serif;
}
.avatar-section { padding: 4px 0; }
.avatar-section-label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #4a4458;
  padding: 6px 12px 4px;
}
.avatar-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 9px 12px;
  border: 0;
  background: transparent;
  border-radius: 6px;
  color: var(--ink, #241538);
  font: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  text-decoration: none;
  transition: background 100ms ease;
}
.avatar-menu-item:hover,
.avatar-menu-item:focus-visible {
  background: var(--cream-2, rgba(212, 202, 186, 0.45));
  outline: none;
}
.avatar-menu-item.danger {
  color: var(--danger, #C75A3C);
}
.avatar-menu-item.danger:hover {
  background: rgba(199, 90, 60, 0.12);
}
.avatar-menu-item-hint {
  font-size: 12px;
  color: #4a4458;
}
.avatar-divider {
  height: 1px;
  background: rgba(0, 0, 0, 0.10);
  margin: 4px 0;
}

@media (max-width: 768px) {
  .topbar-v3 {
    padding: 8px 16px;
    gap: 12px;
  }
  .parent-tab {
    padding: 0 10px;
    font-size: 13px;
  }
  .tidy-monogram {
    width: 32px; height: 32px; font-size: 18px;
  }
  .icon-btn, .avatar-btn {
    width: 32px; height: 32px;
  }
}

/* ============================================================================
   IA-V3 PR-B (2026-08-14) — Overview page widgets
   The 3 Overview pages (Prospects, Customers, Team) share a small set of
   widget styles. Keep this section self-contained so the Overview pages
   can be removed or restyled without touching the rest of PAGE_CSS.
   ============================================================================ */

/* Pipeline funnel — horizontal stacked bar with status segments. */
.funnel-bar {
  display: flex;
  height: 36px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--rule);
  background: rgba(245, 239, 230, 0.4);
}
.funnel-segment {
  height: 100%;
  transition: width 0.3s ease;
}
.funnel-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--rule);
}
.funnel-legend-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--ink-soft);
}
.funnel-swatch {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  flex-shrink: 0;
}
.funnel-legend-label {
  font-weight: 500;
  text-transform: capitalize;
}
.funnel-legend-count {
  color: var(--ink-mute);
  margin-left: 4px;
}

/* Aging buckets — grid of 4 cells, each showing a dollar amount. */
.aging-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-top: 16px;
}
.aging-cell {
  background: rgba(245, 239, 230, 0.4);
  border: 1px solid var(--rule);
  border-radius: 8px;
  padding: 16px 12px;
  text-align: center;
}
.aging-cell-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-mute);
  margin-bottom: 8px;
  font-weight: 500;
}
/* A11Y-007 (Pass 13.4, 2026-08-22) — replace inline style color hex with
   classes that pass WCAG AA (4.5:1) on the cream bg #f5efe6.
   The previous inline colors (#E8B847 1.61:1, #D88A3A 2.41:1, #C75A3C 3.7:1,
   #3B6BA5 4.1:1) all failed AA at the 11px label size. New colors pass AA:
   - current (0-30): #2C547F (5.5:1 on cream)
   - warning (31-60): #8B5A0B (5.0:1 on cream, darker amber)
   - danger-mid (61-90): #8B4513 (6.5:1 on cream, saddle brown)
   - danger (90+): #6B2A1A (8.0:1 on cream, deep brick) */
.aging-cell-label-current { color: #2C547F; }
.aging-cell-label-warning { color: #8B5A0B; }
.aging-cell-label-danger-mid { color: #8B4513; }
.aging-cell-label-danger { color: #6B2A1A; }
.aging-cell-value {
  font-size: 18px;
  font-weight: 600;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

/* Team stats grid — 3 cells (owners / admins / members) + 1 pending invites. */
.team-stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 12px;
  margin-top: 16px;
}
.team-stat-cell {
  background: rgba(245, 239, 230, 0.4);
  border: 1px solid var(--rule);
  border-radius: 8px;
  padding: 16px;
  text-align: center;
}
.team-stat-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ink-mute);
  margin-bottom: 8px;
  font-weight: 500;
}
.team-stat-value {
  font-size: 24px;
  font-weight: 600;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

/* Overview row — a single bid / customer / member row in a list. */
.overview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--rule);
  text-decoration: none;
  color: inherit;
  transition: background 0.15s ease;
}
.overview-row:last-child {
  border-bottom: none;
}
.overview-row:hover {
  background: rgba(110, 86, 207, 0.04);
}
.overview-row-main {
  flex: 1;
  min-width: 0;
}
.overview-row-title {
  font-weight: 500;
  font-size: 14px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.overview-row-meta {
  font-size: 12px;
  color: var(--ink-mute);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.overview-row-time {
  font-size: 12px;
  color: var(--ink-mute);
  flex-shrink: 0;
  margin-left: 16px;
  font-variant-numeric: tabular-nums;
}
.overview-list {
  background: rgba(245, 239, 230, 0.2);
  border-radius: 8px;
  border: 1px solid var(--rule);
  overflow: hidden;
  margin-top: 16px;
}

/* Status pill — used in the overview rows for bid status. */
.status-pill {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: 500;
  text-transform: capitalize;
  letter-spacing: 0.02em;
  flex-shrink: 0;
  margin-left: 12px;
}
.status-draft   { background: rgba(94, 84, 105, 0.12); color: var(--ink-soft); }
/* A11Y-008 (Pass 14, 2026-08-22): bumped .status-sent from #3B6BA5
   (4.1:1 on cream — fails WCAG AA at the 8pt pill size) to #2C547F
   (5.5:1 on cream — AA). Same blue family used by the aging cell
   "current" label (A11Y-007 in Pass 13) for visual consistency. */
.status-sent    { background: rgba(59, 107, 165, 0.12); color: #2C547F; }
.status-viewed  { background: rgba(232, 184, 71, 0.18); color: #8B6914; }
.status-won     { background: rgba(107, 158, 110, 0.15); color: #4A7A4D; }
.status-lost    { background: rgba(199, 90, 60, 0.12); color: #A0432B; }
.status-member  { background: rgba(110, 86, 207, 0.10); color: var(--primary); }

/* v2 M1 PR2 (2026-08-14) — days-since-loss badge (3-tier color
 * per V2-M1.md §3.6). 0-7 = success (fresh), 8-30 = amber
 * (check-in window), 31+ = danger (stale). "None" = the bid has
 * no decidedAt yet (data quality issue). */
.status-days-7    { background: rgba(107, 158, 110, 0.18); color: #2D6A3D; }
.status-days-30   { background: rgba(232, 184, 71, 0.20);  color: #8B6914; }
.status-days-90   { background: rgba(199, 90, 60, 0.18);   color: #8B3A1F; }
.status-days-none { background: rgba(94, 84, 105, 0.12);   color: var(--ink-soft); }

/* v2 M1 PR2 (2026-08-14) — reason-for-loss pill set (per V2-M1.md
 * §3.6). 6 variants, each color hand-picked. Token set is SEPARATE
 * from the bid-status-pill set so the two systems don't share
 * tokens by accident (per §0.5.6). */
.status-reason-price      { background: rgba(232, 184, 71, 0.22);  color: #8B6914; }
.status-reason-scope      { background: rgba(59, 107, 165, 0.18);  color: #2D5385; }
.status-reason-timing     { background: rgba(167, 139, 250, 0.22); color: #5E3DBF; }
.status-reason-competitor { background: rgba(199, 90, 60, 0.18);    color: #8B3A1F; }
.status-reason-cancelled  { background: rgba(94, 84, 105, 0.18);   color: var(--ink-soft); }
.status-reason-other      { background: rgba(110, 86, 207, 0.10);  color: var(--primary); }

/* v2 M1 PR2 (2026-08-14) — Re-engagement stats banner. 3 cells in
 * a row (grid), then a 4th sub-line for the reason breakdown.
 * The recipe is the same as the existing .team-stats-grid /
 * .aging-grid patterns (per V2-M1.md §3.6). */
.lost-bids-stats-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
  margin-bottom: 16px;
  padding: 18px 20px;
  background: var(--paper, #F5EFE6);
  border-radius: 12px;
  border: 1px solid rgba(102, 51, 153, 0.12);
}
@media (max-width: 720px) {
  .lost-bids-stats-grid { grid-template-columns: 1fr; }
}
.lost-bids-stat-cell {
  display: flex; flex-direction: column;
  gap: 4px;
}
.lost-bids-stat-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--ink-soft, #5e5469);
}
.lost-bids-stat-value {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 28px;
  font-weight: 600;
  color: var(--ink, #241538);
  line-height: 1.1;
}
.lost-bids-stat-meta {
  font-size: 12px;
  color: var(--ink-soft, #5e5469);
}
.lost-bids-stats-reasons-line {
  grid-column: 1 / -1;
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding-top: 14px;
  margin-top: 6px;
  border-top: 1px solid rgba(102, 51, 153, 0.10);
  font-size: 12px;
  color: var(--ink-soft, #5e5469);
}
.lost-bids-stats-reason { display: inline-flex; align-items: center; gap: 4px; }
.lost-bids-stats-reason .status-pill { margin-left: 0; }

/* v2 M1 PR2 (2026-08-14) — per-card retry cadence hint (the
 * one-sentence text below the meta line). */
.lost-bid-retry-hint {
  margin-top: 6px;
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-soft, #5e5469);
  font-style: italic;
}

/* v2 M1 PR2 (2026-08-14) — per-card right-side container: the
 * Re-engage CTA + the existing status pill + the existing money/date
 * stack. The card itself is an <a>; the CTA is a SEPARATE <a>
 * inside that opens a different URL (stops propagation). */
.lost-bid-card-side {
  display: flex; flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  min-width: 140px;
  flex-shrink: 0;
}
.lost-bid-reengage-cta {
  white-space: nowrap;
  font-size: 12px;
  padding: 6px 12px;
  text-decoration: none;
  align-self: flex-end;
  margin-bottom: 4px;
  /* Stop the parent card's popup trigger from firing on click. */
  position: relative; z-index: 2;
}
.lost-bid-card-side .bid-card-status { margin-left: 0; }
.lost-bid-card-side .bid-card-money { text-align: right; }
.lost-bid-card-side .bid-card-date { text-align: right; }

/* ============================================================================
 * v2 M2+ H0 (RBAC refactor, 2026-08-15) — role chip + capability matrix
 * ============================================================================ */

/* The role chip in the topbar. A small pill next to the avatar showing
 * the user's role. Color-coded per the RBAC role matrix:
 *   - owner = indigo
 *   - admin = violet
 *   - manager = blue
 *   - accountant = teal
 *   - member = neutral (slate)
 *   - crew = amber
 *   - viewer = gray
 * The chip is clickable — opens the capability matrix modal (the
 * "View permissions" surface per UI-UX-ROADMAP.md §3.3). */
.role-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: capitalize;
  cursor: pointer;
  border: 1px solid transparent;
  transition: filter 120ms ease, transform 120ms ease;
  user-select: none;
}
.role-chip:hover { filter: brightness(1.08); }
.role-chip:active { transform: scale(0.97); }
.role-chip:focus-visible { outline: 2px solid #A78BFA; outline-offset: 2px; }
.role-chip::before {
  content: "";
  display: inline-block;
  width: 6px; height: 6px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.8;
}
.role-chip-owner      { background: #EEF2FF; color: #4338CA; border-color: #C7D2FE; }
.role-chip-admin      { background: #F5F3FF; color: #6D28D9; border-color: #DDD6FE; }
.role-chip-manager    { background: #EFF6FF; color: #1D4ED8; border-color: #BFDBFE; }
.role-chip-accountant { background: #F0FDFA; color: #0F766E; border-color: #99F6E4; }
.role-chip-member     { background: #F1F5F9; color: #475569; border-color: #CBD5E1; }
.role-chip-crew       { background: #FFFBEB; color: #B45309; border-color: #FDE68A; }
.role-chip-viewer     { background: #F9FAFB; color: #4B5563; border-color: #E5E7EB; }

/* The capability matrix modal. A popup that shows the user's role +
 * a green check / red X per capability, grouped by category. Opened
 * by clicking the role chip in the topbar (per UI-UX-ROADMAP.md §3.3). */
.cap-matrix-modal {
  position: fixed;
  inset: 0;
  background: rgba(15, 12, 41, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10000;
  padding: 20px;
}
.cap-matrix-modal[hidden] { display: none; }
.cap-matrix-modal-content {
  background: #FFFFFF;
  border-radius: 16px;
  max-width: 640px;
  width: 100%;
  max-height: 85vh;
  overflow-y: auto;
  box-shadow: 0 24px 60px rgba(15, 12, 41, 0.4);
  padding: 24px;
}
.cap-matrix-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid #E5E7EB;
}
.cap-matrix-modal-title {
  font-size: 18px;
  font-weight: 700;
  color: #0F0C29;
  margin: 0;
}
.cap-matrix-modal-subtitle {
  font-size: 13px;
  color: #6B7280;
  margin: 4px 0 0 0;
}
.cap-matrix-modal-close {
  background: transparent;
  border: 0;
  font-size: 24px;
  line-height: 1;
  color: #6B7280;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 6px;
}
.cap-matrix-modal-close:hover { background: #F3F4F6; color: #0F0C29; }

.cap-matrix-category {
  margin-bottom: 20px;
}
.cap-matrix-category-title {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #6B7280;
  margin: 0 0 8px 0;
  padding-bottom: 4px;
  border-bottom: 1px solid #F3F4F6;
}
.cap-matrix-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
  font-size: 13px;
}
.cap-matrix-row-name {
  color: #0F0C29;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12px;
}
.cap-matrix-row-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px; height: 20px;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 700;
}
.cap-matrix-row-icon-yes {
  background: #D1FAE5;
  color: #047857;
}
.cap-matrix-row-icon-no {
  background: #FEE2E2;
  color: #B91C1C;
}

/* The role-change modal on /app/team/roster. Confirmation modal
 * showing the 7 roles + a one-line description each. Owner-only. */
.role-change-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 12, 41, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10000;
  padding: 20px;
}
.role-change-modal-overlay[hidden] { display: none; }
.role-change-modal {
  background: #FFFFFF;
  border-radius: 16px;
  max-width: 560px;
  width: 100%;
  box-shadow: 0 24px 60px rgba(15, 12, 41, 0.4);
  padding: 24px;
}
.role-change-modal-title {
  font-size: 18px;
  font-weight: 700;
  color: #0F0C29;
  margin: 0 0 4px 0;
}
.role-change-modal-subtitle {
  font-size: 13px;
  color: #6B7280;
  margin: 0 0 20px 0;
}
.role-change-option {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 16px;
  border: 1px solid #E5E7EB;
  border-radius: 10px;
  margin-bottom: 8px;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
}
.role-change-option:hover { border-color: #A78BFA; background: #FAF5FF; }
.role-change-option-selected { border-color: #7C3AED; background: #F5F3FF; }
.role-change-option-name {
  font-size: 14px;
  font-weight: 600;
  color: #0F0C29;
  text-transform: capitalize;
}
.role-change-option-description {
  font-size: 12px;
  color: #6B7280;
  line-height: 1.4;
}
.role-change-modal-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid #E5E7EB;
}
`;

export function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/* v0.7.8 (2026-08-14): the V2 `TopNavItem` type + `APP_TOPNAV`
 * export + `renderShell` `topnav` param + `navHtml` + `topbarRight`
 * were the V2 segmented-control + hamburger nav from
 * NAV-RESTRUCTURE.md PR 1 (2026-08-11). The V3 topbar (parent
 * tabs + hover-popup + avatar dropdown + mobile drawer) replaced
 * the V2 nav in PR-A (2026-08-14). The route handlers still pass
 * `topnav: APP_TOPNAV` to `renderShell` for backwards-compat, but
 * the param is ignored (the V3 topbar always shows the 4 parent
 * tabs). The exports are still importable but no longer rendered.
 *
 * Removed in v0.7.8: `TopNavItem`, `APP_TOPNAV`, the `topnav` and
 * `navHtml` block in renderShell, the hamburger `topbarRight` block
 * in renderShell, and the org-switcher handler that closed the
 * hamburger popup. Route handlers that passed `topnav: APP_TOPNAV`
 * will need to drop the import + the param. (See the route handler
 * sweep in the same v0.7.8 commit — imports of `APP_TOPNAV` are
 * removed too.) */

/**
 * IA-V3 (2026-08-14) — parent tab + subtab data structures for the new
 * topnav with hover-popup. The 5 parent tabs (Getting Started / Dashboard /
 * Prospects / Customers / Team) each have a subtab list shown in a
 * hover-popup anchored to the parent tab.
 *
 * Per archive/IA-V3.md §3.2 + §9.8. The "Dashboard" parent has no hover-popup
 * (it's a single destination). Prospects, Customers, and Team each
 * have a subtab list with a one-line description per item.
 *
 * Playbook-relocation (2026-08-24) — added a 5th parent tab,
 * 'getting-started', to the left of Dashboard. The "Tidy playbook"
 * that used to render at the bottom of /app moved to its own
 * page at /app/getting-started. The tab is hover-popup-less
 * (single destination, like Dashboard) so it renders as a flat
 * link with no subtabs.
 */
export type ParentTab = 'getting-started' | 'dashboard' | 'prospects' | 'customers' | 'team';

export type SubtabItem = {
  /** Display label. Monospace 13px per archive/IA-V3.md §9.8. */
  label: string;
  /** Destination URL. */
  href: string;
  /** One-line description (muted, 12px, 1.4 line-height). */
  description: string;
  /** Optional badge: when present, renders as a small pill to the right of the label. */
  badge?: string;
  /**
   * Future subtabs (PR-E and other upcoming work). Rendered as
   * non-interactive rows with a "Coming soon" tag, opacity 0.55.
   * Lets the user see the planned surface in the popup without
   * a dead link. See archive/IA-V3.md §14.4 follow-up note about the
   * link fix being deferred — these "future" rows are the
   * user-facing signal that the surface is planned.
   */
  future?: boolean;
  /**
   * Optional: when this subtab's href doesn't represent all the URLs that
   * should treat it as "active", set this. A single string or an array of
   * strings — the subtab is considered active for the current path if the
   * path equals any of them OR starts with any of them + '/'. The longest
   * match across all subtabs wins.
   *
   * Example: "Bid Generator" lives at /bids/generator (the chooser) but
   * also has a /bids/chat subpage. Set matchesPrefix to both so the
   * popup highlights "Bid Generator" on either URL.
   */
  matchesPrefix?: string | string[];
};

/**
 * Subtab list per parent. Dashboard has no subtabs (single
 * destination). The other 3 are populated below per archive/IA-V3.md §3.2.
 *
 * Per archive/IA-V3.md §9.8, the descriptions are pulled from the doc
 * directly. Any copy change should update both the doc (§3.2) and
 * this constant — keep them in sync.
 *
 * v0.7.2 (2026-08-14): removed the "Customers" sub-tab from
 * CUSTOMERS_SUBTABS. The "View all customers" footer (in the
 * popup) now points at /app/customers/list, so the dedicated
 * sub-tab slot is redundant. Per user direction 2026-08-14:
 * "kill the now-redundant dedicated sub-tab slot." Prospects
 * never had a "Prospects" sub-tab in the popup (the V2
 * /app/pipeline/prospects route didn't have an Overview
 * sub-tab equivalent), so only the Customers sub-tab needed
 * removal.
 *
 * v0.7.3 (2026-08-14, user direction): reordered + renamed the
 * Prospects sub-tabs per the user's spec. The popup is the
 * user's primary navigation surface, so the order should be
 * tuned for "what would I do first / next":
 *
 *   1. Overview       (section home, unchanged)
 *   2. Pipeline       (was "Bid Pipeline" — the kanban view is
 *                     the daily-driver for moving bids through
 *                     the funnel; "Pipeline" is the operator's
 *                     word for the whole bid lifecycle)
 *   3. Bid Generator  (was "New Bid" — clearer for the operator;
 *                     "Generator" is the term the UI uses for
 *                     the chooser at /app/prospects/bids/generator)
 *   4. Bid Templates  (the template library; up from position 6
 *                     so it's adjacent to the Bid Generator
 *                     — operators building a bid often start
 *                     from a template)
 *   5. Re-Engagement  (was "Lost Bids" — clearer about what the
 *                     surface is for: re-engaging closed-lost
 *                     prospects, not just an archive view)
 *   6. All Bids       (was "Bids" — the full bid list, including
 *                     won/lost/draft. "All Bids" is unambiguous)
 *   7. Building Templates (NEW in Prospects popup — the
 *                     building template library is shared
 *                     between Prospects + Customers per user
 *                     direction "need access here too". Same
 *                     destination as the Customers popup's
 *                     Building Templates sub-tab.)
 *   8. Price Profiles (the rate library; unchanged position
 *                     near the bottom)
 *   9. Communications (pre-sale emails; unchanged position)
 *   + "View all Prospects" footer (existing, unchanged)
 *
 *   **Import** is REMOVED from the Prospects popup. Per user
 *   direction: "Import always lives in the dashboard, and we
 *   can add a button in the avatar popup." The Import page
 *   itself stays at /app/prospects/import; the discovery
 *   surface moves to the dashboard widget + avatar dropdown.
 */
export const PROSPECTS_SUBTABS: SubtabItem[] = [
  { label: 'Overview',           href: '/app/prospects',                   description: 'The section home. Pipeline funnel, active bids, and recent activity.' },
  { label: 'Pipeline',           href: '/app/prospects/pipeline',          description: 'Kanban. Drag-and-drop bid status transitions.' },
  { label: 'Bid Generator',      href: '/app/prospects/bids/generator',    matchesPrefix: ['/app/prospects/bids/generator', '/app/prospects/bids/chat'], description: 'The bid generator entry point (chooser + chat-based bid build).' },
  { label: 'Bid Templates',      href: '/app/prospects/templates',         description: 'The bid template library (line item presets).' },
  { label: 'Re-Engagement',      href: '/app/prospects/reengagement',      description: 'Closed-lost. The re-engagement queue — mark as lost, see last outreach, and re-engage with one click.' },
  { label: 'All Bids',           href: '/app/prospects/bids',              description: 'Every bid across all statuses. Searchable, filterable, sortable list.' },
  { label: 'Building Templates', href: '/app/customers/building-templates', description: 'The building template library (segment-keyed area presets). Shared with Customers.' },
  { label: 'Price Profiles',     href: '/app/prospects/profiles',          description: 'The global rate library.' },
  { label: 'Communications',     href: '/app/prospects/comms',             description: 'Pre-sale emails. Outreach, bid follow-ups, re-engagement.' },
];

export const CUSTOMERS_SUBTABS: SubtabItem[] = [
  { label: 'Overview',            href: '/app/customers',                        description: 'The section home. Outstanding invoices, active visits this week, recent comms, and top customers.' },
  { label: 'Contracts',           href: '/app/customers/contracts',              description: 'Active contracts, the at-risk (expiring in 30d) queue, and renewal proposals.' },
  { label: 'Invoices',            href: '/app/customers/invoices',               description: 'Invoices list, aging buckets, payment history.' },
  // M3.5 PR 3 (2026-08-19, restored 2026-08-20): the schedule/dispatch fusion.
  // The customer-side week view (default ?view=week) + the team-side day
  // view (?view=day) collapse into ONE page at /app/schedule. The
  // ?view=week (default) is the customer-side summary; ?view=day is the
  // team-side detail with the dispatch drag-and-drop + Optimize button.
  // The legacy /app/customers/schedule + /app/team/dispatch URLs 301
  // to /app/schedule (with the right view param) via the index.ts
  // smart-redirect.
  { label: 'Schedule',
    href: '/app/schedule',
    matchesPrefix: '/app/schedule',
    description: 'When visits happen. The customer-week view. Drag-and-drop entry cards across day-columns.' },
  { label: 'Price Profiles',      href: '/app/prospects/profiles',               description: 'The global rate library. Shared with Prospects — for looking up our standard rate on a customer page.' },
  { label: 'Building Templates',  href: '/app/customers/building-templates',     description: 'The building template library (segment-keyed area presets). Shared with Prospects.' },
  { label: 'Communications',      href: '/app/customers/comms',                  description: 'Outbound emails. Threaded per-customer.' },
];

export const TEAM_SUBTABS: SubtabItem[] = [
  { label: 'Overview',   href: '/app/team',            description: "The section home. Clocked in now, this week's hours, and recent members." },
  { label: 'Roster',     href: '/app/team/roster',     description: 'Members + invites + role assignment.' },
  { label: 'Crews',      href: '/app/team/crews',      description: 'Your crew. Per-week jobs, hours, and last active.' },

  // M3.5 PR 3 (2026-08-19, restored 2026-08-20): the Team > Dispatch
  // subtab was deleted in PR 3 (it lived in the popup per IA-V3 §9.5
  // PR-C). The user direction 2026-08-20 requires the subtab back
  // so the dispatch surface is discoverable from the topnav — it
  // was reachable only via manual URL after PR 3 (via the merger to
  // /app/schedule?view=day). The subtab matchesPrefix is the union
  // of the day-view (?view=day) on /app/schedule — the dispatch
  // page itself, plus the popup sub-paths (?new, ?entry=...).
  { label: 'Dispatch',
    href: '/app/schedule?view=day',
    matchesPrefix: '/app/schedule',
    description: 'The dispatch board. Crew-grouped hour grid + Optimize + the drop-to-assign-crew drag-and-drop.' },
  { label: 'Timesheet',  href: '/app/team/timesheet',  description: 'Timekeeping. Clock-in / clock-out. Approval queue.' },
  // v2 M3.5 §5.3 / Task #9.5 (2026-08-20) — Team Settings.
  // Per-org admin surface for the strict-policy toggles (photos
  // required, GPS required, clock-in lead-only). Business+ tier
  // gated at the route layer; lower tiers see the upgrade-stub.
  // matchesPrefix is the bare /app/team/settings (no sub-paths).
  { label: 'Settings',
    href: '/app/team/settings',
    matchesPrefix: '/app/team/settings',
    description: 'Per-org strict-policy toggles. Photos required, GPS required, clock-in lead-only.' },
  // v2 M3.5 §12.3 / Task #12 (2026-08-20) — Recurring schedules.
  // The per-org list + detail pages for the recurring series
  // (every Mon/Wed/Fri at 6am, etc.). Backend surfaces:
  // /api/recurring-rules (list), /:ruleId (detail),
  // /:ruleId/extend (materialize 4 more weeks). The nightly
  // cron extends every active rule by 2 weeks so the
  // operator always has ≥30 days of horizon.
  { label: 'Recurring',
    href: '/app/team/recurring',
    matchesPrefix: '/app/team/recurring',
    description: 'Recurring schedules — every Mon/Wed/Fri at 6am, etc. List, extend, cancel.' },
];

/** Look up the subtab list for a given parent tab. */
export function subtabsForParent(parent: ParentTab): SubtabItem[] | null {
  switch (parent) {
    case 'getting-started': return null;  // no popup — single destination (the playbook page)
    case 'dashboard':  return null;        // no popup for the customizable home
    case 'prospects':  return PROSPECTS_SUBTABS;
    case 'customers':  return CUSTOMERS_SUBTABS;
    case 'team':       return TEAM_SUBTABS;
  }
}

/** All parent tabs in display order. */
export const PARENT_TABS: Array<{
  parent: ParentTab;
  label: string;
  href: string;           // the default landing URL (parent Overview)
  viewAllHref?: string;  // the "View all [section] →" footer href at the
                         // bottom of the popup. When undefined, the
                         // popup has no footer. The Overview tab
                         // (Dashboard) has no popup, so this is
                         // moot. The Team popup has no footer per
                         // user direction 2026-08-14 ("team doesn't
                         // need a 'view all' button, the other pages
                         // are plenty good") — the Team Overview +
                         // Roster + Dispatch + Timesheet cover the
                         // full surface without needing a list view.
}> = [
  // Playbook-relocation (2026-08-24) — the "Tidy playbook" moved
  // from the dashboard to its own page (see
  // routes/app-getting-started.ts). The new tab is the first
  // parent tab (left of Dashboard), no hover-popup (single
  // destination). Matches the v0.7.x spec for a curated
  // onboarding surface that isn't editable by the operator.
  { parent: 'getting-started', label: 'Getting Started', href: '/app/getting-started' },
  { parent: 'dashboard', label: 'Dashboard', href: '/app' },
  { parent: 'prospects', label: 'Prospects', href: '/app/prospects', viewAllHref: '/app/prospects/list' },
  { parent: 'customers', label: 'Customers', href: '/app/customers', viewAllHref: '/app/customers/list' },
  { parent: 'team',      label: 'Team',      href: '/app/team' },
];

/**
 * IA-V3 (2026-08-14) — render the new topbar. Replaces the V2
 * hamburger + tab-segmented + brand structure. Layout per
 * archive/IA-V3.md §1.1:
 *
 *   [T]  Getting Started  Dashboard  Prospects  Customers  Team   |   🔔  ⌕  👤
 *
 * - Tidy monogram on the far left, links to /app
 * - 5 parent tabs (Getting Started / Dashboard / Prospects / Customers / Team)
 * - Each parent tab has a hover-popup with its subtabs (per
 *   PROSPECTS_SUBTABS / CUSTOMERS_SUBTABS / TEAM_SUBTABS). Getting
 *   Started and Dashboard are hover-popup-less (single destinations).
 * - Right side: bell (notifications), search (cmd+K), avatar
 *   (account dropdown)
 *
 * The 'currentPath' parameter is used to compute the active parent
 * tab + active subtab in the popup. The active parent tab gets a
 * filled '--cream-2' background; the active subtab in the popup
 * gets a 6px dot to the left of the label.
 *
 * The 'signedIn' parameter switches between the signed-in topbar
 * (with avatar dropdown) and the minimal signed-out topbar (just
 * the monogram + a Back link).
 *
 * Per archive/IA-V3.md §9.8 (UI element catalog) + §9.4 (a11y checklist).
 */
export function renderTopbarV3(opts: {
  currentPath?: string;
  /**
   * Per the 2026-08-20 fix: the active-subtab matching reads
   * `?view=` (etc.) from the current URL to pick the right subtab
   * when multiple share the same prefix (e.g. /app/schedule
   * lights Customers > Schedule on the week view, Team > Dispatch
   * on the day view). Pass `?view=day` here to light Dispatch.
   * Serialized as a query-string-without-leading-? (the part after
   * c.req.url.search). Optional — when missing, the matching
   * falls back to longest-prefix-only (the pre-fix behavior).
   */
  currentQuery?: string;
  signedIn: boolean;
  /** User's display name + email for the avatar. Optional — when
   *  missing, the avatar shows a generic "?" placeholder. */
  user?: { name?: string; email?: string } | null;
  /** v2 M2+ H0 (RBAC refactor, 2026-08-15) — the active org's ID.
   *  Rendered as data-org-id on the role chip so the live-verify
   *  script (and any future programmatic use) can read it. */
  activeOrgId?: string;
  /** v2 M2+ H0 (RBAC refactor, 2026-08-15) — the user's role in
   *  the active org. Rendered as a colored chip in the topbar
   *  (the .role-chip class). Clicking the chip opens the
   *  capability matrix modal. Optional — when missing, no chip
   *  renders. */
  activeOrgRole?: string;
  /** When true, render the org-switcher section at the top of the
   *  avatar dropdown. The full list of orgs is rendered in the
   *  popup dialog (org-picker), so the dropdown only needs to know
   *  whether to show the section. */
  hasMultipleOrgs?: boolean;
  /** The active org's name — shown at the top of the avatar dropdown. */
  activeOrgName?: string;
  /** v2 M2+ H0 (RBAC refactor, 2026-08-15) — the signed-in user's
   *  ID. Rendered as data-user-id on the role chip so the
   *  live-verify script (and any future programmatic use) can
   *  read it. Optional — when missing, the attribute is omitted. */
  userId?: string;
}): string {
  const { currentPath = '', currentQuery = '', signedIn, user = null, hasMultipleOrgs = false, activeOrgName = '', activeOrgRole = '', activeOrgId = '', userId = '' } = opts;

  // Per the 2026-08-20 fix: parse ?view= from currentQuery (serialized
  // query string, no leading ?). When the path is /app/schedule, this
  // selects the active subtab (Team > Dispatch on ?view=day, else
  // Customers > Schedule).
  const queryParams = new URLSearchParams(currentQuery);
  const viewIsDay = queryParams.get('view') === 'day';

  // Compute the active parent tab (longest match wins).
  let activeParent: ParentTab | null = null;
  let activeSubtabHref: string | null = null;
  if (signedIn && currentPath) {
    // 1. Find the active parent. Dashboard is active when path is /app
    //    or /app/<something>. The other 3 are active when path starts
    //    with the parent's href.
    if (currentPath === '/app' || currentPath === '/app/') {
      activeParent = 'dashboard';
    } else {
      // Check non-dashboard parents first (longer prefixes first).
      const nonDashboard = PARENT_TABS.filter((t) => t.parent !== 'dashboard');
      for (const tab of nonDashboard) {
        if (currentPath === tab.href || currentPath.startsWith(tab.href + '/')) {
          activeParent = tab.parent;
          break;
        }
      }
      // Fallback: if no match, leave the active parent unset (no
      // tab is lit). This handles paths like /app/profile that are
      // not under any parent tab.
    }
    // 2. Find the active subtab in the popup (if the active parent
    //    has a popup and the current path matches one of its subtabs).
    if (activeParent) {
      const subtabs = subtabsForParent(activeParent);
      if (subtabs) {
        // Per the 2026-08-20 fix: when the path is /app/schedule (the
        // schedule/dispatch fusion surface), the ?view= query
        // parameter (parsed above via currentQuery) selects which
        // subtab lights:
        //   - ?view=day → Team > Dispatch wins
        //   - anything else (or no ?view) → Customers > Schedule wins
        // Both subtabs share the same matchesPrefix so without this
        // tiebreaker the longer-prefix-wins logic defaults to the
        // first iterated one (Customers > Schedule), which is wrong.
        let bestLen = -1;
        for (const st of subtabs) {
          const matchOnArr: string[] = Array.isArray(st.matchesPrefix)
            ? st.matchesPrefix
            : (st.matchesPrefix ? [st.matchesPrefix] : [st.href]);
          for (const matchOn of matchOnArr) {
            if (currentPath === matchOn || currentPath.startsWith(matchOn + '/')) {
              // Apply the ?view=day tiebreaker: Team > Dispatch
              // outranks Customers > Schedule on /app/schedule.
              // For all other paths + subtabs, the longest-prefix
              // wins (the original behavior).
              let score = matchOn.length;
              if (
                matchOn === '/app/schedule' &&
                st.href === '/app/schedule?view=day' &&
                viewIsDay
              ) {
                score += 100; // boost Dispatch when ?view=day
              }
              if (score > bestLen) {
                bestLen = score;
                activeSubtabHref = st.href;
              }
            }
          }
        }
      }
    }
  }

  // Render the 5 parent tabs.
  const parentTabsHtml = PARENT_TABS.map((tab) => {
    const isActive = tab.parent === activeParent;
    const subtabs = subtabsForParent(tab.parent);
    const hasPopup = subtabs !== null;
    // Escape user-facing strings.
    const label = escape(tab.label);
    const href = escape(tab.href);
    if (!hasPopup) {
      // Dashboard: no popup. Just a link.
      return `<a class="parent-tab${isActive ? ' active' : ''}" href="${href}" data-parent="${tab.parent}"${isActive ? ' aria-current="page"' : ''}>${label}</a>`;
    }
    // Other parents: link + hover-popup.
    const popupItems = subtabs!.map((st) => {
      const isSubActive = activeSubtabHref === st.href;
      const classes = ['subtab'];
      if (isSubActive) classes.push('active');
      if (st.future) classes.push('future');
      const classAttr = classes.join(' ');
      const inner = '<span class="subtab-label">' + escape(st.label) +
        (st.future ? ' <span class="subtab-future-tag">Coming soon</span>' : '') +
        '</span>' +
        '<span class="subtab-desc">' + escape(st.description) + '</span>';
      if (st.future) {
        // Non-interactive row — span instead of <a>. role="menuitem"
        // with aria-disabled for screen-reader semantics.
        return '<span class="' + classAttr + '" role="menuitem" aria-disabled="true">' + inner + '</span>';
      }
      return `<a class="${classAttr}" href="${escape(st.href)}" role="menuitem"${isSubActive ? ' aria-current="page"' : ''}>${inner}</a>`;
    }).join('');
    const popupLabel = escape(tab.label).toUpperCase();
    // "View all [section] →" footer — anchors the popup to the
    // section's list view (per user direction 2026-08-14). For
    // Prospects + Customers, that's /app/<section>/list (the
    // V3 list page, not the Overview). The Team popup has no
    // footer (no list view; the Overview + Roster + Dispatch +
    // Timesheet cover the full surface). When the parent tab
    // has no viewAllHref, the popup renders with no footer.
    const viewAllHref = tab.viewAllHref;
    const footerHtml = viewAllHref
      ? `<div class="parent-popup-footer"><a href="${escape(viewAllHref)}">View all ${escape(tab.label.toLowerCase())} <span>→</span></a></div>`
      : '';
    return `<div class="parent-tab-wrap" data-parent="${tab.parent}">
      <a class="parent-tab${isActive ? ' active' : ''}" href="${href}" data-parent-tab aria-haspopup="true" aria-expanded="false" data-parent-trigger${isActive ? ' aria-current="page"' : ''}>${label}</a>
      <div class="parent-popup" role="menu" aria-label="${label} subpages" data-parent-popup>
        <div class="parent-popup-section">${popupLabel}</div>
        ${popupItems}
        ${footerHtml}
      </div>
    </div>`;
  }).join('');

  // Right side: bell + search + avatar (or back link for signed-out).
  let rightHtml: string;
  if (signedIn) {
    // Avatar: show the user's initial (first letter of name, or email
    // if no name). When no user, show a generic "?" placeholder.
    let avatarInitial = '?';
    if (user) {
      const src = (user.name && user.name.trim().length > 0) ? user.name : (user.email ?? '');
      if (src.trim().length > 0) avatarInitial = src.trim()[0]!.toUpperCase();
    }
    // Avatar dropdown contents.
    const orgSectionHtml = hasMultipleOrgs
      ? `<div class="avatar-section">
           <div class="avatar-section-label">Working in</div>
           <button class="avatar-menu-item" type="button" role="menuitem" data-action="open-org-picker" data-org-picker-target="orgPickerDialog">
             <span>${escape(activeOrgName || 'Current org')}</span>
             <span class="avatar-menu-item-hint">Switch →</span>
           </button>
         </div>
         <div class="avatar-divider" role="separator"></div>`
      : '';
    const dropdownHtml = `<div class="avatar-dropdown" id="avatarDropdown" role="menu" hidden>
      ${orgSectionHtml}
      <div class="avatar-section">
        <a class="avatar-menu-item" href="/app/profile" role="menuitem">Profile</a>
        <a class="avatar-menu-item" href="/app/org-settings" role="menuitem">Org settings</a>
        <a class="avatar-menu-item" href="/app/billing" role="menuitem">Billing</a>
      </div>
      <div class="avatar-divider" role="separator"></div>
      <div class="avatar-section">
        <a class="avatar-menu-item" href="/app/prospects/import" role="menuitem">Import data</a>
        <a class="avatar-menu-item" href="/app/concierge" role="menuitem">Help & feedback</a>
      </div>
      <div class="avatar-divider" role="separator"></div>
      <div class="avatar-section">
        <button class="avatar-menu-item danger" type="button" role="menuitem" data-action="sign-out">Sign out</button>
      </div>
    </div>`;
    rightHtml = `<div class="topbar-right">
      <button class="icon-btn" type="button" aria-label="Notifications" data-bell-btn data-action="open-bell">
        <span class="icon-bell" aria-hidden="true"></span>
      </button>
      <button class="icon-btn" type="button" aria-label="Search (Cmd+K)" data-search-btn data-action="open-search">
        <span class="icon-search" aria-hidden="true"></span>
      </button>
      ${'' /* v2 M2+ H5.7 (2026-08-17) — Topbar "Live" pill. Sits between
        the search button and the role chip. The pill is a passive
        system-health indicator: green "● Live" when the SSE stream
        is open, amber "○ Connecting…" while the EventSource is
        reconnecting, muted "○ Offline" when the stream is closed.
        The state is updated by the inline IIFE in renderShell's
        <script> block (the connectRealtimeStream helper from
        lib/realtime-client.ts). The class is .realtime-topbar-pill
        (NOT .realtime-status) so it does NOT collide with the
        per-page H5.2-H5.6 page-level pills — the page-level
        scripts do document.querySelector('.realtime-status') and
        would grab the topbar pill (which is earlier in the DOM)
        if they shared the class. Distinct class names keep the
        two pill systems independent. Per DB-HARDEN.md §5.16. */}
      ${'' /* v2 M2+ H5.7.2 (2026-08-17) — the pill is now a
         button that toggles an events popover. The HTML
         (button + popover + count badge) is rendered by
         renderTopbarPill() in lib/realtime-client.ts. The
         activityHref links to /app/team/activity (the H3
         page) for office users. */}
      ${signedIn ? renderTopbarPill({ activityHref: '/app/team/activity' }) : ''}
      ${/* v2 M2+ H9.3 (2026-08-18) — the notification bell.
         Renders next to the H5.7 realtime pill. The HTML
         (button + dropdown + count badge) is rendered by
         renderNotificationBell() in lib/notifications-client.ts.
         The dropdown shows the 5 most recent unread + a
         "View all" link to /app/notifications (the H9.2
         page). The live count update is via the H5 Realtime
         `notification_created` event (H9.1 + H9.3). The IIFE
         is in notificationBellScript() (rendered separately
         at the bottom of the body). */
        signedIn ? renderNotificationBell() : ''
      }
      ${activeOrgRole ? `<button class="role-chip role-chip-${escape(activeOrgRole)}" type="button" data-role-chip data-role="${escape(activeOrgRole)}" ${activeOrgId ? `data-org-id="${escape(activeOrgId)}"` : ''} ${userId ? `data-user-id="${escape(userId)}"` : ''} aria-label="Your role: ${escape(activeOrgRole)}. Click to view permissions.">${escape(activeOrgRole)}</button>` : ''}
      <div class="avatar-wrap" data-avatar-wrap>
        <button class="avatar-btn" type="button" aria-label="Account menu" aria-expanded="false" aria-controls="avatarDropdown" data-avatar-btn>
          <span class="avatar-initial" aria-hidden="true">${escape(avatarInitial)}</span>
        </button>
        ${dropdownHtml}
      </div>
    </div>`;
  } else {
    rightHtml = `<div class="topbar-right"><a class="btn btn-ghost" href="/">Back</a></div>`;
  }

  // v0.10.30 (2026-08-21, PR-3a desktop-refinement) — Mobile
  // hamburger trigger. The 5 parent tabs + hover-popup is the
  // desktop nav; on mobile (<=768px) the parent tabs are hidden
  // (display: none, set in mobileMenuCss()) and the hamburger
  // takes over. Tapping it opens the mobile menu overlay (rendered
  // separately by renderMobileMenu() in renderShell). The trigger
  // is hidden on desktop (display: none, also in mobileMenuCss())
  // and visible on mobile (display: inline-flex at <=768px).
  //
  // The mobile-menu.css lives in src/lib/mobile-menu.ts and is
  // inlined by renderShell alongside PAGE_CSS.
  const hamburgerHtml = signedIn
    ? '<button class="mobile-menu-trigger" type="button" aria-label="Open menu" aria-controls="mobileMenu" aria-expanded="false" data-mobile-menu-trigger>' +
      '<span class="mobile-menu-trigger-bar" aria-hidden="true"></span>' +
      '<span class="mobile-menu-trigger-bar" aria-hidden="true"></span>' +
      '<span class="mobile-menu-trigger-bar" aria-hidden="true"></span>' +
      '</button>'
    : '';

  return `<header class="topbar topbar-v3">
    <div class="topbar-left">
      <a class="tidy-monogram" href="/app" aria-label="Tidy — Dashboard">T</a>
      <nav class="parent-tabs" role="navigation" aria-label="Primary sections" data-parent-tabs>${parentTabsHtml}</nav>
      ${hamburgerHtml}
    </div>
    ${rightHtml}
  </header>`;
}

// ---------------------------------------------------------------------------
// IA-V3 PR-G (2026-08-14) — Topbar modal + drawer (search + bell).
//
// Two surfaces live in the same modal-stack component:
//   1. **Search modal** — opened by Cmd/Ctrl+K, the `/` key
//      (when not in an input), or the search icon. Uses the
//      same backend as the dashboard's global search widget
//      (GET /app/api/dashboard/search), so the topbar modal +
//      the dashboard widget are 100% the same data; the only
//      difference is the surrounding UI.
//   2. **Bell drawer** — opened by the bell icon. Loads from
//      GET /app/api/dashboard/notifications. Last 20 derived
//      events for the active org (per IA-V3 §1.3.1). The
//      notifications are NOT stored rows — they're computed
//      on-the-fly from the underlying tables.
//
// Both surfaces use the same keyboard contract:
//   - Esc: close
//   - Click on the backdrop: close
//   - Tab: cycles within the surface
//   - Up/Down: navigate results (search modal only)
//
// The CSS for both surfaces is inline'd into the markup so
// page.ts remains the single source of truth for topbar UI.
// ---------------------------------------------------------------------------

/** Render the search modal + bell drawer. Mounted by renderShell
 *  for signed-in users. Returns an empty string for signed-out
 *  users (the topbar right side already shows a "Back" link
 *  instead of the search/bell icons). */
export function renderTopbarModals(): string {
  return `
    <div class="topbar-modal-backdrop" data-modal-backdrop hidden></div>
    <div class="topbar-modal" data-search-modal role="dialog" aria-modal="true" aria-label="Search" hidden>
      <div class="topbar-modal-inner">
        <div class="topbar-search-input-wrap">
          <svg class="topbar-search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7"/>
            <line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input type="search" class="topbar-search-input" data-topbar-search-input placeholder="Search customers, prospects, bids, invoices, crew, buildings, profiles…" aria-label="Search" autocomplete="off" />
          <kbd class="topbar-search-kbd" aria-hidden="true">esc</kbd>
        </div>
        <div class="topbar-search-results" data-topbar-search-results aria-live="polite">
          <div class="topbar-search-empty" data-topbar-search-empty>Start typing to search.</div>
        </div>
        <div class="topbar-search-foot muted" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>
    </div>
    <div class="topbar-drawer" data-bell-drawer role="dialog" aria-modal="true" aria-label="Notifications" hidden>
      <div class="topbar-drawer-head">
        <h2 class="topbar-drawer-title">Notifications</h2>
        <button class="topbar-drawer-close" type="button" aria-label="Close notifications" data-bell-close>×</button>
      </div>
      <div class="topbar-drawer-body" data-bell-results aria-live="polite">
        <div class="topbar-drawer-empty">Loading…</div>
      </div>
    </div>
    <style>
      .topbar-modal-backdrop {
        position: fixed; inset: 0; z-index: 200;
        background: rgba(15, 8, 28, 0.55);
        backdrop-filter: blur(2px);
        -webkit-backdrop-filter: blur(2px);
      }
      .topbar-modal {
        position: fixed; inset: 0; z-index: 201;
        display: grid; place-items: start center;
        padding-top: 12vh;
        padding-left: 16px; padding-right: 16px;
      }
      .topbar-modal-inner {
        width: 100%; max-width: 640px;
        background: var(--paper, #F5EFE6);
        color: var(--ink, #241538);
        border-radius: 14px;
        border: 1px solid rgba(255, 255, 255, 0.6);
        box-shadow: 0 24px 48px rgba(15, 8, 28, 0.32), 0 2px 6px rgba(15, 8, 28, 0.16);
        overflow: hidden;
      }
      .topbar-search-input-wrap {
        display: flex; align-items: center; gap: 12px;
        padding: 16px 20px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.08);
      }
      .topbar-search-icon { color: #4a4458; flex-shrink: 0; }
      .topbar-search-input {
        flex: 1; min-width: 0;
        border: 0; outline: 0; background: transparent;
        font: 500 18px/1.4 'Inter', system-ui, sans-serif;
        color: var(--ink, #241538);
      }
      /* v0.7.6 a11y pass: the input has outline:0 (the
       * default 18px text + a large caret is usually enough),
       * but keyboard users with reduced motion or screen
       * magnifiers still need a ring. Use a focus-within
       * style on the wrap (NOT the input itself — the
       * input has no border) so the ring is visible. */
      .topbar-search-input-wrap:focus-within {
        box-shadow: inset 0 0 0 2px var(--primary, #663399);
        border-radius: 14px 14px 0 0;
      }
      .topbar-search-input::placeholder {
        /* v0.7.6 a11y pass: solid color. Previous rgba(0,0,0,0.45)
         * = 3.28:1 (fails AA). Placeholders are WCAG-exempt but
         * 4.5:1 is the good-practice floor. */
        color: #6a6470;
        font-weight: 400;
      }
      .topbar-search-kbd {
        font: 500 11px/1 'JetBrains Mono', ui-monospace, monospace;
        color: #4a4458;
        background: rgba(0, 0, 0, 0.06);
        border: 1px solid rgba(0, 0, 0, 0.12);
        border-radius: 4px;
        padding: 4px 6px;
        text-transform: uppercase;
      }
      .topbar-search-results {
        max-height: 56vh; overflow-y: auto;
      }
      .topbar-search-empty {
        padding: 32px 20px;
        text-align: center;
        /* v0.7.6 a11y pass: solid color. */
        color: #4a4458;
        font-size: 14px;
      }
      .topbar-search-hit {
        display: grid;
        grid-template-columns: 88px 1fr;
        grid-template-rows: auto auto;
        column-gap: 12px;
        align-items: baseline;
        padding: 12px 20px;
        text-decoration: none;
        color: inherit;
        border-bottom: 1px solid rgba(0, 0, 0, 0.05);
      }
      .topbar-search-hit:last-child { border-bottom: 0; }
      .topbar-search-hit:hover,
      .topbar-search-hit.is-focused,
      .topbar-search-hit:focus-visible {
        background: rgba(167, 139, 250, 0.10);
      }
      /* v0.7.6 a11y pass: explicit outline for keyboard focus.
       * The .is-focused class is set by Up/Down arrow keys
       * (mouse-driven focus). For Tab/keyboard nav, the
       * browser's default focus ring + this solid outline
       * keep the focused hit visible against any hover bg. */
      .topbar-search-hit:focus-visible {
        outline: 2px solid var(--primary, #663399);
        outline-offset: -2px;
      }
      .topbar-search-hit-kind {
        grid-row: 1 / 3;
        align-self: center;
        font: 600 10px/1 'JetBrains Mono', ui-monospace, monospace;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: #5a2ca0;
        background: rgba(167, 139, 250, 0.16);
        padding: 4px 6px;
        border-radius: 4px;
        text-align: center;
        width: fit-content;
        height: fit-content;
      }
      .topbar-search-hit[data-search-kind="customer"] .topbar-search-hit-kind { background: rgba(199, 90, 60, 0.16); color: #8B0000; }
      .topbar-search-hit[data-search-kind="bid"] .topbar-search-hit-kind { background: rgba(232, 184, 71, 0.22); color: #8b6914; }
      .topbar-search-hit[data-search-kind="invoice"] .topbar-search-hit-kind { background: rgba(107, 158, 110, 0.22); color: #2f5d31; }
      .topbar-search-hit[data-search-kind="member"] .topbar-search-hit-kind { background: rgba(102, 51, 153, 0.18); color: #4F2670; }
      .topbar-search-hit[data-search-kind="building"] .topbar-search-hit-kind { background: rgba(0, 0, 0, 0.10); color: rgba(0, 0, 0, 0.78); }
      .topbar-search-hit[data-search-kind="profile"] .topbar-search-hit-kind { background: rgba(232, 184, 71, 0.16); color: #8b6914; }
      .topbar-search-hit[data-search-kind="prospect"] .topbar-search-hit-kind { background: rgba(167, 139, 250, 0.16); color: #5a2ca0; }
      .topbar-search-hit-label {
        font: 500 14px/1.3 'Inter', system-ui, sans-serif;
        color: var(--ink, #241538);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .topbar-search-hit-sub {
        /* v0.7.6 a11y pass: solid color + slightly bumped size.
         * Previous rgba(0,0,0,0.6) at 12px was 5.42:1 (fails AAA
         * for small text). Solid #4a4458 at 13px = 8.13:1. */
        font-size: 13px;
        color: #4a4458;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .topbar-search-foot {
        display: flex; gap: 18px;
        padding: 10px 20px;
        border-top: 1px solid rgba(0, 0, 0, 0.08);
        /* v0.7.6 a11y pass: solid color. Previous rgba(0,0,0,0.55)
         * at 11px was 4.6:1 (fails AAA for small text). */
        font-size: 11px;
        color: #4a4458;
      }
      .topbar-search-foot kbd {
        font: 500 10px/1 'JetBrains Mono', ui-monospace, monospace;
        color: #4a4458;
        background: rgba(0, 0, 0, 0.06);
        border: 1px solid rgba(0, 0, 0, 0.12);
        border-radius: 3px;
        padding: 2px 5px;
        margin-right: 4px;
        text-transform: uppercase;
      }
      .topbar-drawer {
        position: fixed; top: 0; right: 0; bottom: 0;
        z-index: 201;
        width: min(420px, 100vw);
        background: var(--paper, #F5EFE6);
        color: var(--ink, #241538);
        border-left: 1px solid rgba(0, 0, 0, 0.12);
        box-shadow: -16px 0 32px rgba(15, 8, 28, 0.18);
        display: flex; flex-direction: column;
        transform: translateX(0);
      }
      .topbar-drawer-head {
        display: flex; align-items: center; justify-content: space-between;
        padding: 16px 20px;
        border-bottom: 1px solid rgba(0, 0, 0, 0.08);
      }
      .topbar-drawer-title {
        margin: 0; font: 600 16px/1 'Inter', system-ui, sans-serif;
        color: var(--ink, #241538);
      }
      .topbar-drawer-close {
        background: transparent; border: 0;
        font-size: 24px; line-height: 1;
        color: #4a4458;
        cursor: pointer;
        padding: 0; width: 32px; height: 32px;
        border-radius: 6px;
      }
      .topbar-drawer-close:hover { background: rgba(0, 0, 0, 0.06); color: var(--ink, #241538); }
      .topbar-drawer-body {
        flex: 1; min-height: 0;
        overflow-y: auto;
      }
      .topbar-drawer-empty {
        padding: 32px 20px;
        text-align: center;
        /* v0.7.6 a11y pass: solid color. */
        color: #4a4458;
        font-size: 14px;
      }
      .topbar-notif {
        display: grid;
        grid-template-columns: 4px 1fr auto;
        grid-template-rows: auto auto;
        column-gap: 12px;
        align-items: center;
        padding: 14px 20px;
        text-decoration: none;
        color: inherit;
        border-bottom: 1px solid rgba(0, 0, 0, 0.05);
      }
      .topbar-notif:last-child { border-bottom: 0; }
      .topbar-notif:hover,
      .topbar-notif:focus-visible {
        background: rgba(167, 139, 250, 0.08);
      }
      /* v0.7.6 a11y pass: explicit keyboard focus outline for
       * bell drawer items (anchors). The browser default focus
       * ring is suppressed in some browsers when the anchor
       * has a non-transparent background; this makes the
       * focused state unambiguous. */
      .topbar-notif:focus-visible {
        outline: 2px solid var(--primary, #663399);
        outline-offset: -2px;
      }
      .topbar-notif-marker {
        grid-row: 1 / 3;
        width: 4px; height: 100%;
        background: var(--accent, #663399);
        border-radius: 2px;
      }
      .topbar-notif[data-notif-kind="bid_signed"] .topbar-notif-marker { background: var(--amber, #E8B847); }
      .topbar-notif[data-notif-kind="invoice_paid"] .topbar-notif-marker { background: var(--success, #6B9E6E); }
      .topbar-notif[data-notif-kind="customer_converted"] .topbar-notif-marker { background: var(--primary, #663399); }
      .topbar-notif[data-notif-kind="team_invite_accepted"] .topbar-notif-marker { background: rgba(0, 0, 0, 0.4); }
      .topbar-notif[data-notif-kind="bid_viewed"] .topbar-notif-marker { background: rgba(167, 139, 250, 0.6); }
      .topbar-notif[data-notif-kind="invoice_overdue"] .topbar-notif-marker { background: var(--danger, #C75A3C); }
      .topbar-notif[data-notif-kind="schedule_reminder"] .topbar-notif-marker { background: var(--warn, #E8B847); }
      .topbar-notif[data-notif-kind="chat_session_ended"] .topbar-notif-marker { background: rgba(102, 51, 153, 0.6); }
      .topbar-notif-title {
        font: 500 14px/1.3 'Inter', system-ui, sans-serif;
        color: var(--ink, #241538);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .topbar-notif-sub {
        /* v0.7.6 a11y pass: solid color + bumped size.
         * Previous rgba(0,0,0,0.6) at 12px = 5.42:1 (fails
         * AAA for small text). Solid #4a4458 at 13px = 8.13:1. */
        font-size: 13px;
        color: #4a4458;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .topbar-notif-time {
        font: 500 11px/1 'JetBrains Mono', ui-monospace, monospace;
        /* v0.7.6 a11y pass: solid color. Previous rgba(0,0,0,0.5)
         * at 11px = 4.05:1 (fails AA). Solid #4a4458 at 11px ≈ 7.6:1. */
        color: #4a4458;
        text-align: right;
        white-space: nowrap;
      }
      .topbar-bell-badge {
        position: absolute; top: 2px; right: 2px;
        min-width: 16px; height: 16px; padding: 0 4px;
        background: var(--accent, #663399);
        color: #fff;
        font: 600 10px/16px 'JetBrains Mono', ui-monospace, monospace;
        text-align: center;
        border-radius: 8px;
        box-shadow: 0 0 0 2px var(--ink, #241538);
      }
      .topbar-right .icon-btn { position: relative; }
    </style>
  `;
}

/** Inline script that wires the search modal + bell drawer.
 *  Mounted at the bottom of <body> by renderShell. */
export function renderTopbarModalsScript(): string {
  return `
    <script>
    (function () {
      var backdrop = document.querySelector('[data-modal-backdrop]');
      var searchModal = document.querySelector('[data-search-modal]');
      var bellDrawer = document.querySelector('[data-bell-drawer]');
      var searchInput = document.querySelector('[data-topbar-search-input]');
      var searchResults = document.querySelector('[data-topbar-search-results]');
      var bellResults = document.querySelector('[data-bell-results]');
      var searchBtn = document.querySelector('[data-search-btn]');
      var bellBtn = document.querySelector('[data-bell-btn]');
      var bellClose = document.querySelector('[data-bell-close]');
      if (!backdrop || !searchModal || !bellDrawer) return;

      // ---- Focus management ----
      function isOpen(el) { return !el.hidden; }
      function openSearch() {
        // bfcache-bust per the locked lesson 2026-08-11: when the
        // user opens the modal then closes it, the next open
        // must be a fresh DOM state — otherwise the input + results
        // carry over from the previous session (stale query, stale
        // hit highlighting).
        closeAll();
        backdrop.hidden = false;
        searchModal.hidden = false;
        if (searchInput) { searchInput.value = ''; searchInput.focus(); }
        runSearch();
        document.addEventListener('keydown', onKeydown);
      }
      function openBell() {
        closeAll();
        backdrop.hidden = false;
        bellDrawer.hidden = false;
        loadNotifications();
        document.addEventListener('keydown', onKeydown);
      }
      function closeAll() {
        backdrop.hidden = true;
        searchModal.hidden = true;
        bellDrawer.hidden = true;
        // v0.7.8 (2026-08-14): also close any open mobile
        // drawer (a parent tab's .parent-popup with .is-open).
        // The search modal, bell drawer, and mobile drawer all
        // share this single close path — Esc + backdrop click
        // close all three at once. Without this, the drawer
        // would stay open if the user opened the bell from
        // the (still-open) drawer.
        document.querySelectorAll('.parent-popup.is-open').forEach(function (p) {
          p.classList.remove('is-open');
        });
        document.removeEventListener('keydown', onKeydown);
      }
      function onKeydown(ev) {
        if (ev.key !== 'Escape') return;
        ev.preventDefault();
        closeAll();
      }

      // ---- Search ----
      var debounceId = null;
      var lastReq = 0;
      var lastHits = [];
      var focusedIdx = -1;
      function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
      }
      function setEmpty(msg) {
        searchResults.innerHTML = '<div class="topbar-search-empty" data-topbar-search-empty>' + esc(msg) + '</div>';
        focusedIdx = -1;
      }
      function renderHits(hits) {
        if (!hits || hits.length === 0) { setEmpty('No matches.'); return; }
        searchResults.innerHTML = hits.map(function (h, i) {
          return '<a class="topbar-search-hit" href="' + esc(h.href) + '" data-search-kind="' + esc(h.kind) + '" data-search-idx="' + i + '" tabindex="-1">'
            + '<span class="topbar-search-hit-kind">' + esc(h.kind) + '</span>'
            + '<span class="topbar-search-hit-label">' + esc(h.label) + '</span>'
            + '<span class="topbar-search-hit-sub">' + esc(h.sublabel || '') + '</span>'
            + '</a>';
        }).join('');
        focusedIdx = -1;
      }
      function setFocus(idx) {
        var hits = searchResults.querySelectorAll('.topbar-search-hit');
        if (hits.length === 0) return;
        focusedIdx = ((idx % hits.length) + hits.length) % hits.length;
        hits.forEach(function (el, i) {
          if (i === focusedIdx) el.classList.add('is-focused');
          else el.classList.remove('is-focused');
        });
        var focused = hits[focusedIdx];
        if (focused) focused.scrollIntoView({ block: 'nearest' });
      }
      function runSearch() {
        var q = (searchInput.value || '').trim();
        if (q.length < 1) { setEmpty('Start typing to search.'); return; }
        var reqId = ++lastReq;
        fetch('/app/api/dashboard/search?q=' + encodeURIComponent(q) + '&limit=8', {
          method: 'GET', credentials: 'include',
          headers: { Accept: 'application/json' },
        })
          .then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            return r.json();
          })
          .then(function (data) {
            if (reqId !== lastReq) return;
            lastHits = (data && data.hits) || [];
            renderHits(lastHits);
          })
          .catch(function () {
            if (reqId !== lastReq) return;
            setEmpty('Search failed — try again.');
          });
      }
      if (searchInput) {
        searchInput.addEventListener('input', function () {
          if (debounceId) clearTimeout(debounceId);
          debounceId = setTimeout(runSearch, 180);
        });
        searchInput.addEventListener('keydown', function (ev) {
          if (ev.key === 'ArrowDown') { ev.preventDefault(); setFocus(focusedIdx + 1); }
          else if (ev.key === 'ArrowUp') { ev.preventDefault(); setFocus(focusedIdx - 1); }
          else if (ev.key === 'Enter') {
            var hits = searchResults.querySelectorAll('.topbar-search-hit');
            var target = focusedIdx >= 0 ? hits[focusedIdx] : hits[0];
            if (target) {
              ev.preventDefault();
              var href = target.getAttribute('href');
              // Close the modal FIRST so the click feels instant
              // (the navigation is a full-page load on this app;
              // without closeAll() the modal would stay visible
              // until the new page's render replaces the DOM).
              closeAll();
              window.location.href = href;
            }
          }
        });
      }
      // Close the modal on result click too — the Enter handler
      // above only fires on a focused hit, but the user can
      // also click any hit with the mouse. Without this, the
      // click navigates but the modal stays visible during the
      // page transition. Per the UX feedback 2026-08-14.
      if (searchResults) {
        searchResults.addEventListener('click', function (ev) {
          var t = ev.target;
          if (!(t instanceof Element)) return;
          var hit = t.closest && t.closest('.topbar-search-hit');
          if (!hit) return;
          // Don't preventDefault — let the link navigate.
          // Just close the modal so the user gets visual
          // feedback that the click registered.
          closeAll();
        });
      }

      // ---- Notifications ----
      function loadNotifications() {
        if (!bellResults) return;
        bellResults.innerHTML = '<div class="topbar-drawer-empty">Loading…</div>';
        fetch('/app/api/dashboard/notifications?limit=20', {
          method: 'GET', credentials: 'include',
          headers: { Accept: 'application/json' },
        })
          .then(function (r) {
            if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
            return r.json();
          })
          .then(function (data) {
            var items = (data && data.items) || [];
            if (items.length === 0) {
              bellResults.innerHTML = '<div class="topbar-drawer-empty">No notifications yet.</div>';
              return;
            }
            bellResults.innerHTML = items.map(function (n) {
              return '<a class="topbar-notif" href="' + esc(n.href) + '" data-notif-kind="' + esc(n.kind) + '">'
                + '<span class="topbar-notif-marker" aria-hidden="true"></span>'
                + '<span class="topbar-notif-title">' + esc(n.title) + '</span>'
                + '<span class="topbar-notif-sub">' + esc(n.sublabel || '') + '</span>'
                + '<span class="topbar-notif-time" data-ts="' + esc(String(n.timestamp)) + '"></span>'
                + '</a>';
            }).join('');
            // Hydrate the relative-time labels.
            bellResults.querySelectorAll('[data-ts]').forEach(function (el) {
              var ts = parseInt(el.getAttribute('data-ts') || '0', 10);
              if (ts > 0) el.textContent = formatRelative(ts);
            });
          })
          .catch(function () {
            bellResults.innerHTML = '<div class="topbar-drawer-empty">Failed to load — try again.</div>';
          });
      }
      function formatRelative(ms) {
        var diff = Date.now() - ms;
        if (diff < 0) return 'just now';
        var s = Math.floor(diff / 1000);
        if (s < 60) return 'just now';
        var m = Math.floor(s / 60);
        if (m < 60) return m + 'm';
        var h = Math.floor(m / 60);
        if (h < 24) return h + 'h';
        var d = Math.floor(h / 24);
        if (d < 7) return d + 'd';
        return Math.floor(d / 7) + 'w';
      }

      // ---- Wiring ----
      if (searchBtn) searchBtn.addEventListener('click', openSearch);
      if (bellBtn) bellBtn.addEventListener('click', openBell);
      if (bellClose) bellClose.addEventListener('click', closeAll);
      backdrop.addEventListener('click', closeAll);
      // Global keyboard: Cmd/Ctrl+K opens the search modal;
      // '/' opens it too (only when the user isn't typing in
      // an input/textarea/contenteditable). Esc closes (handled
      // by the openAll-attached keydown).
      document.addEventListener('keydown', function (ev) {
        var isMeta = ev.metaKey || ev.ctrlKey;
        if (isMeta && (ev.key === 'k' || ev.key === 'K')) {
          ev.preventDefault();
          openSearch();
          return;
        }
        if (ev.key === '/' && !isOpen(searchModal) && !isOpen(bellDrawer)) {
          var t = ev.target;
          var tag = t && t.tagName ? t.tagName : '';
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
          if (t && t.isContentEditable) return;
          ev.preventDefault();
          openSearch();
        }
      });
    })();

    // v2 M1 PR1c (2026-08-14) — 30s JS poll for the Team
    // Overview's "Clocked in now" widget (Q1.1). The widget is
    // marked with data-clock-poll-widget; the count badge has
    // data-clock-count; the list container has data-clock-list.
    // Every 30s the IIFE re-fetches /app/api/team/clock-status
    // and updates both. Initial poll after 5s (let the page
    // settle first). The widget is only present on the Team
    // Overview page, so this IIFE is a no-op on every other page.
    (function () {
      var widget = document.querySelector('[data-clock-poll-widget]');
      if (!widget) return;
      var countEl = widget.querySelector('[data-clock-count]');
      var listEl = widget.querySelector('[data-clock-list]');
      function renderRow(name, startedMs) {
        var elapsed = Math.max(0, Date.now() - startedMs);
        var totalMin = Math.floor(elapsed / 60000);
        var h = Math.floor(totalMin / 60);
        var m = totalMin % 60;
        var dur = h === 0 ? m + 'm' : (m === 0 ? h + 'h' : h + 'h ' + m + 'm');
        return '<a class="overview-row" href="/app/team/timesheet"><div class="overview-row-main"><div class="overview-row-title">' + name + '</div><div class="overview-row-meta">Started ' + dur + ' ago</div></div><span class="overview-row-time">' + dur + '</span></a>';
      }
      function renderEmpty() {
        return '<div class="muted" style="padding:24px;text-align:center;">No one on the clock yet.</div>';
      }
      function poll() {
        fetch('/app/api/team/clock-status', { credentials: 'include' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (!data || typeof data.count !== 'number') return;
            if (countEl) countEl.textContent = String(data.count);
            if (listEl) {
              listEl.innerHTML = data.entries && data.entries.length
                ? data.entries.map(function (e) { return renderRow(e.name, e.clockInAt); }).join('')
                : renderEmpty();
            }
          })
          .catch(function () { /* swallow — poll is best-effort */ });
      }
      setInterval(poll, 30000);
      setTimeout(poll, 5000);
    })();
    </script>
  `;
}

/* v0.7.8 (2026-08-14): the V2 `renderTabSubnav` / `TabSubnavItem` /
 * `PIPELINE_SUBNAV_ITEMS` / `PIPELINE_SUBNAV` exports were the
 * sub-nav pill bar from NAV-RESTRUCTURE.md PR 1.5 (2026-08-11).
 * The V3 hover-popup + parent-tab pattern replaced the sub-nav
 * bar in PR-A (2026-08-14). No route handler imports these
 * exports anymore (grep clean as of v0.7.8). Removed in v0.7.8.
 *
 * If a future page needs a "section-local" subnav (e.g. the bid
 * workspace wants Pipeline + Bid Generator + Bids inline), the
 * right place to add it is a new helper (e.g. `renderBidWorkspaceTabs`)
 * scoped to that one surface, NOT a global sub-nav component. The
 * hover-popup is the global navigation surface; per-page tabs are
 * only useful for sub-sections with their own hierarchy. */

/**
 * "Mark as lost" reason picker dialog (v2 M1 PR2, 2026-08-14).
 *
 * Per V2-M1.md §10.0 Q3.2: when the operator clicks "Mark as lost"
 * on a bid (in the bid detail page, the bid list, or the kanban
 * pipeline), a small modal dialog appears with a 6-option reason
 * radio group (Price / Scope / Timing / Lost to competitor / Project
 * cancelled / Other) + a ghost "Skip" button. Required by default;
 * Skip = NULL.
 *
 * The 6 reasons match the 6-value enum on `bids.lostReason`
 * (see `app/src/db/schema.ts` + migration 0037). The "Other"
 * option's free-text input is stored in the existing `bids.notes`
 * field, prefixed with "[Lost reason] " so the existing notes
 * column can carry both internal notes AND the lost-reason
 * free-text without needing a new column.
 *
 * API contract: on submit, the dialog PATCHes
 * `/api/bids/:id/status` with `{ status: 'lost', lostReason: <value> }`.
 * Skip = `{ status: 'lost' }` (no `lostReason` field, so the existing
 * value stays NULL).
 *
 * Exposed on `window.openMarkAsLostDialog(bidId, opts)` so any
 * "Mark as lost" button (across the 3 bid surfaces) can call it.
 * The 3 current call sites:
 *   - app-bid-detail.ts (line ~500) — the bid detail page
 *   - app-bids.ts (line ~560)        — the bid list page
 *   - app-bids-pipeline.ts (line ~800) — the kanban pipeline
 */
export function renderMarkAsLostDialog(): string {
  return `
    <div class="mark-lost-dialog" data-mark-lost-dialog role="dialog" aria-modal="true" aria-labelledby="markLostTitle" hidden>
      <div class="mark-lost-dialog-backdrop" data-mark-lost-backdrop></div>
      <div class="mark-lost-dialog-inner">
        <h2 id="markLostTitle" class="mark-lost-dialog-title">Why did this bid lose?</h2>
        <p class="mark-lost-dialog-sub">Pick a reason so you can spot patterns in the re-engagement queue. Skip if you'd rather not say.</p>
        <form class="mark-lost-form" data-mark-lost-form>
          <fieldset class="mark-lost-reasons">
            <legend class="visually-hidden">Reason</legend>
            <label class="mark-lost-reason">
              <input type="radio" name="lostReason" value="price" required />
              <span class="mark-lost-reason-label">Price — they said it was too expensive</span>
            </label>
            <label class="mark-lost-reason">
              <input type="radio" name="lostReason" value="scope" />
              <span class="mark-lost-reason-label">Scope — the job wasn't a fit</span>
            </label>
            <label class="mark-lost-reason">
              <input type="radio" name="lostReason" value="timing" />
              <span class="mark-lost-reason-label">Timing — wrong time, wrong season</span>
            </label>
            <label class="mark-lost-reason">
              <input type="radio" name="lostReason" value="competitor" />
              <span class="mark-lost-reason-label">Lost to competitor</span>
            </label>
            <label class="mark-lost-reason">
              <input type="radio" name="lostReason" value="cancelled" />
              <span class="mark-lost-reason-label">Project cancelled</span>
            </label>
            <label class="mark-lost-reason">
              <input type="radio" name="lostReason" value="other" data-mark-lost-other />
              <span class="mark-lost-reason-label">Other</span>
            </label>
          </fieldset>
          <div class="mark-lost-other-wrap" data-mark-lost-other-wrap hidden>
            <label class="mark-lost-other-label" for="markLostOther">Tell us more (optional)</label>
            <textarea class="mark-lost-other-input" id="markLostOther" name="lostReasonOther" maxlength="500" placeholder="What happened?" rows="3"></textarea>
          </div>
          <div class="mark-lost-footer">
            <button type="button" class="btn btn-ghost" data-mark-lost-skip>Skip</button>
            <div class="mark-lost-footer-right">
              <button type="button" class="btn btn-secondary" data-mark-lost-cancel>Cancel</button>
              <button type="submit" class="btn btn-cta" data-mark-lost-submit>Mark as lost</button>
            </div>
          </div>
        </form>
      </div>
    </div>
    <style>
      .mark-lost-dialog {
        position: fixed; inset: 0; z-index: 220;
        display: grid; place-items: center;
        padding: 16px;
      }
      .mark-lost-dialog-backdrop {
        position: absolute; inset: 0;
        background: rgba(15, 8, 28, 0.55);
        backdrop-filter: blur(2px);
        -webkit-backdrop-filter: blur(2px);
      }
      .mark-lost-dialog-inner {
        position: relative;
        width: 100%; max-width: 520px;
        background: var(--paper, #F5EFE6);
        color: var(--ink, #241538);
        border-radius: 16px;
        box-shadow: 0 24px 64px rgba(36, 21, 56, 0.4), 0 2px 8px rgba(36, 21, 56, 0.15);
        padding: 28px 28px 20px;
        max-height: 90vh;
        overflow-y: auto;
      }
      .mark-lost-dialog-title {
        font-family: 'Fraunces', 'Playfair Display', Georgia, serif;
        font-size: 22px; font-weight: 600;
        margin: 0 0 6px;
        line-height: 1.2;
      }
      .mark-lost-dialog-sub {
        margin: 0 0 18px;
        font-size: 13px; line-height: 1.5;
        color: rgba(36, 21, 56, 0.7);
      }
      .mark-lost-reasons {
        border: 0; padding: 0; margin: 0 0 12px;
        display: flex; flex-direction: column; gap: 2px;
      }
      .mark-lost-reason {
        display: flex; align-items: center; gap: 10px;
        padding: 10px 12px;
        border-radius: 8px;
        cursor: pointer;
        transition: background 0.12s ease;
      }
      .mark-lost-reason:hover {
        background: rgba(102, 51, 153, 0.06);
      }
      .mark-lost-reason input[type="radio"] {
        accent-color: var(--primary, #663399);
        width: 16px; height: 16px;
        margin: 0; cursor: pointer;
      }
      .mark-lost-reason-label {
        font-size: 14px;
        line-height: 1.4;
      }
      .mark-lost-other-wrap {
        margin: 8px 12px 16px;
        padding: 12px;
        background: rgba(255, 255, 255, 0.4);
        border-radius: 8px;
        border: 1px solid rgba(102, 51, 153, 0.18);
      }
      .mark-lost-other-label {
        display: block;
        font-size: 12px; font-weight: 500;
        color: var(--ink, #241538);
        margin-bottom: 6px;
      }
      .mark-lost-other-input {
        width: 100%;
        background: var(--paper, #F5EFE6);
        color: var(--ink, #241538);
        border: 1px solid rgba(102, 51, 153, 0.3);
        border-radius: 6px;
        padding: 8px 10px;
        font-family: inherit;
        font-size: 13px; line-height: 1.5;
        resize: vertical;
      }
      .mark-lost-other-input:focus {
        outline: none;
        border-color: var(--primary, #663399);
        box-shadow: 0 0 0 3px rgba(102, 51, 153, 0.15);
      }
      .mark-lost-footer {
        display: flex; align-items: center; justify-content: space-between;
        gap: 12px;
        margin-top: 20px;
        padding-top: 16px;
        border-top: 1px solid rgba(102, 51, 153, 0.12);
      }
      .mark-lost-footer-right {
        display: flex; align-items: center; gap: 8px;
      }
      .visually-hidden {
        position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
        overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
      }
    </style>
  `;
}

/**
 * JS that wires the "Mark as lost" reason picker dialog. Exposes
 * `window.openMarkAsLostDialog(bidId, opts)` where `opts` may
 * include `{ button: <HTMLElement> }` so the dialog can re-enable
 * the triggering button on cancel/error.
 *
 * The dialog PATCHes `/api/bids/:id/status` with
 * `{ status: 'lost', lostReason: <value> }`. Skip = no lostReason
 * field (the server's validator treats the absence of the field
 * as "don't change it", which is the right semantic for both new
 * + existing rows). For "Other", the free-text input is appended
 * to the existing `bids.notes` (prefixed with "[Lost reason] ") so
 * the free-text is preserved without needing a new column.
 */
export function markAsLostDialogScript(): string {
  return `
    <script>
    (function () {
      var dialog = document.querySelector('[data-mark-lost-dialog]');
      if (!dialog) return;
      var form = dialog.querySelector('[data-mark-lost-form]');
      var otherWrap = dialog.querySelector('[data-mark-lost-other-wrap]');
      var otherRadio = dialog.querySelector('[data-mark-lost-other]');
      var otherInput = dialog.querySelector('[name="lostReasonOther"]');
      var submitBtn = dialog.querySelector('[data-mark-lost-submit]');
      var skipBtn = dialog.querySelector('[data-mark-lost-skip]');
      var cancelBtn = dialog.querySelector('[data-mark-lost-cancel]');
      var backdrop = dialog.querySelector('[data-mark-lost-backdrop]');

      // Per-open state: the bid id + the trigger button (so we can
      // re-enable it on cancel/error).
      var currentBidId = null;
      var currentTrigger = null;
      var currentNotes = null; // existing bids.notes (for the "Other" free-text merge)

      function close() {
        dialog.hidden = true;
        // Reset the form for next open.
        form.reset();
        otherWrap.hidden = true;
        otherInput.value = '';
        currentBidId = null;
        currentTrigger = null;
        currentNotes = null;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Mark as lost';
      }

      function reopenTrigger() {
        if (currentTrigger) {
          currentTrigger.disabled = false;
          // Restore the original label — we don't know what the
          // original was here, so the call site is responsible for
          // restoring it (we only re-enable the disabled flag).
        }
      }

      // Toggle the "Other" textarea when its radio is selected.
      form.addEventListener('change', function (ev) {
        if (ev.target.name === 'lostReason') {
          otherWrap.hidden = ev.target.value !== 'other';
        }
      });

      // Skip = submit with NO lostReason field (NULL).
      skipBtn.addEventListener('click', function () {
        submit('skip', null, null);
      });

      cancelBtn.addEventListener('click', function () {
        reopenTrigger();
        close();
      });

      backdrop.addEventListener('click', function () {
        reopenTrigger();
        close();
      });

      // Esc closes the dialog.
      document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape' && !dialog.hidden) {
          reopenTrigger();
          close();
        }
      });

      // Submit = pick the radio + (optional) free-text, then PATCH.
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var picked = form.querySelector('input[name="lostReason"]:checked');
        if (!picked) {
          // Browser's :required should have caught this, but
          // belt-and-suspenders for the case where the user
          // somehow bypassed it.
          return;
        }
        var reason = picked.value;
        var freeText = reason === 'other' ? (otherInput.value || '').trim() : '';
        submit('submit', reason, freeText);
      });

      async function submit(mode, reason, freeText) {
        if (!currentBidId) return;
        submitBtn.disabled = true;
        skipBtn.disabled = true;
        var origText = submitBtn.textContent;
        submitBtn.textContent = mode === 'skip' ? 'Skipping…' : 'Marking…';
        try {
          var body = { status: 'lost' };
          if (mode === 'submit' && reason) {
            body.lostReason = reason;
            // v2 M1 PR2 (2026-08-14): when "Other" is picked with a
            // free-text detail, send it as lostReasonDetail. The
            // server appends it to bids.notes prefixed with
            // "[Lost reason] " (per the doc-locked pattern). v1
            // persists in one round-trip; no follow-up "add to
            // notes" prompt needed.
            if (reason === 'other' && freeText) {
              body.lostReasonDetail = freeText;
            }
          }
          var res = await fetch('/api/bids/' + encodeURIComponent(currentBidId) + '/status', {
            method: 'PATCH',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
          });
          var data = await res.json().catch(function () { return {}; });
          if (res.ok) {
            if (typeof tidyToast === 'function') {
              tidyToast('Marked as lost.', 'success');
            }
            setTimeout(function () { window.location.reload(); }, 500);
          } else {
            submitBtn.textContent = origText;
            submitBtn.disabled = false;
            skipBtn.disabled = false;
            if (typeof tidyToast === 'function') {
              tidyToast(data.message || data.error || 'Mark as lost failed', 'error');
            }
            reopenTrigger();
          }
        } catch (err) {
          submitBtn.textContent = origText;
          submitBtn.disabled = false;
          skipBtn.disabled = false;
          if (typeof tidyToast === 'function') {
            tidyToast('Network error', 'error');
          }
          reopenTrigger();
        }
      }

      // Public API — the 3 call sites call this from their click handlers.
      window.openMarkAsLostDialog = function (bidId, opts) {
        opts = opts || {};
        currentBidId = bidId;
        currentTrigger = opts.button || null;
        // Reset state in case the dialog was previously submitted
        // but the page is re-opened before reload.
        form.reset();
        otherWrap.hidden = true;
        otherInput.value = '';
        submitBtn.disabled = false;
        skipBtn.disabled = false;
        submitBtn.textContent = 'Mark as lost';
        dialog.dataset.lastFreeText = '';
        dialog.hidden = false;
        // Focus the first radio for keyboard users.
        var firstRadio = form.querySelector('input[name="lostReason"]');
        if (firstRadio) firstRadio.focus();
      };
    })();
    </script>
  `;
}

/**
 * v2 M2+ H0 (RBAC refactor, 2026-08-15) — the 7-role enum from
 * auth-middleware. The OrgSummary.role field now accepts all
 * 7 values (was the 3-value `owner | admin | member` before
 * H0). Existing renderShell callers that pass an `ActiveOrg[]`
 * (the 7-value version) now typecheck.
 */
import type { Role } from './auth-middleware';

export type OrgSummary = {
  id: string;
  name: string;
  role: Role;
  isActive: boolean;
};

export function renderShell(opts: {
  title: string;
  body: string;
  env: 'signed-in' | 'signed-out';
  user: SessionUser | null;
  /** User's orgs with isActive flag. If provided, the org switcher renders in the topbar. */
  orgs?: OrgSummary[];
  /** Trial state for the active org. When 'isActive: true', a countdown banner
   *  renders between the topbar and the page body. Hidden otherwise. */
  trial?: TrialState;
  /** Current request path (e.g. '/app/bids/123'). When provided, the V3
   *  parent tab + subtab whose href best-matches the current path gets
   *  the 'active' class. Matching is exact OR prefix-with-slash; ties
   *  are broken by longest href, so '/app/prospects/bids/123' matches
   *  the Prospects tab (not the Dashboard tab). */
  currentPath?: string;
  /**
   * Per the 2026-08-20 fix: the active-subtab matching on
   * /app/schedule reads ?view= (etc.) from the current URL to pick
   * Customers > Schedule (week) vs Team > Dispatch (day). Pass the
   * serialized query string (the part after `?`, no leading `?`).
   * Optional — when missing, the topbar falls back to longest-prefix
   * only (the pre-fix behavior).
   */
  currentQuery?: string;
  /**
   * v2 M2+ H1b (2026-08-15) — email verification toast. When set,
   * the bottom page script calls window.tidyToast(this message) on
   * page load. Used by the dismissible-toast case of the
   * verification gate (per Q1.2, locked 2026-08-15). For the
   * blocking case, the page is short-circuited entirely — the
   * toast isn't used.
   */
  verifyToast?: string;
  /**
   * v0.7.8 (2026-08-14): the V2 `topnav` param was the 4-item
   * segmented control from NAV-RESTRUCTURE.md PR 1 (2026-08-11).
   * The V3 topbar (PR-A, 2026-08-14) replaced the segmented
   * control with parent tabs that have hover-popups. The `topnav`
   * param is now ignored — the V3 topbar always shows the 4
   * parent tabs. Route handlers can drop the `topnav: APP_TOPNAV`
   * line without behavior change. Kept as an optional param for
   * backwards-compat with any in-flight route handler.
   * @deprecated Use `currentPath` instead. Will be removed in a
   * future cleanup pass once all route handlers are updated.
   */
  topnav?: unknown;
  /**
   * v4.1 PR-C (PRICING-V4.md §11, 2026-08-21) — the upgrade-prompt
   * modal mount. When set, renderShell renders the modal HTML +
   * the CSS + the JS IIFE. The modal is initially hidden; the
   * JS IIFE wires the [data-upgrade-trigger] buttons on the page.
   *
   * Three shapes are accepted:
   *   - a string (the modal HTML) — caller pre-rendered with
   *     renderUpgradePromptModal(...)
   *   - an object (preferred) — renderShell calls
   *     renderUpgradePromptModal({ currentTier, nextTier, transition })
   *     internally
   *   - undefined — no modal mounted (the default)
   *
   * The 5 call sites per PRICING-V4.md §11.2:
   *   1. Solo → Pro (2nd user on Solo)
   *   2. Pro → Business (6th user on Pro)
   *   3. Business → Corporate (13th user on Business)
   *   4. Corporate overage (31st user on Corporate — same tier,
   *      metered usage record)
   *   5. Free → Solo or Pro (any 2nd user on Free)
   */
  upgradePrompt?:
    | { currentTier: import('./auth-middleware').Tier; nextTier: import('./auth-middleware').Tier; transition: import('./upgrade-prompt-modal').UpgradeTransition }
    | string;
}): string {
  const { title, body, env, user, orgs, trial, currentPath, currentQuery = '' } = opts;

  // Trial countdown banner — only renders when the org is currently in trial.
  // Hidden for paying customers, expired trials (cron will demote to free),
  // and never-trialled orgs. Keep data-trial for the (future) cookie-free
  // JS countdown — not wired yet.
  const trialBannerHtml = trial && trial.isActive ? renderTrialBanner(trial) : '';

  // IA-V3 PR-A (2026-08-14): the V3 topbar replaces the V2 brand
  // + segmented control + hamburger. The 'orgs' param is read
  // to know whether to show the org-switcher section in the
  // avatar dropdown. 'currentPath' + 'currentQuery' (the 2026-08-20
  // fix added currentQuery) are used to compute the active parent
  // tab + active subtab in the popup.
  const hasMultipleOrgs = !!(orgs && orgs.length > 1);
  const activeOrg = orgs && orgs.length > 0 ? (orgs.find((o) => o.isActive) ?? orgs[0]!) : null;
  const topbarHtml = renderTopbarV3({
    currentPath: currentPath ?? '',
    currentQuery, // per the 2026-08-20 fix: forwarded to the topbar
                  // so the active-subtab matching can read ?view=
                  // and pick Customers > Schedule vs Team > Dispatch
                  // on /app/schedule.
    signedIn: env === 'signed-in',
    user: user ? { name: user.name, email: user.email } : null,
    hasMultipleOrgs,
    activeOrgName: activeOrg?.name,
    // v2 M2+ H0 (RBAC refactor, 2026-08-15) — the role chip in the
    // topbar. Pass the role + orgId from the ActiveOrg (already in scope).
    activeOrgRole: activeOrg?.role,
    activeOrgId: activeOrg?.id,
    // The signed-in user's ID (rendered as data-user-id on the
    // role chip so the live-verify script can read it).
    userId: user?.id,
  });

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#241538" />
  <title>${escape(title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Outfit:wght@500;600;700;800&display=swap" rel="stylesheet" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='6' fill='%234F2670'/><text x='50%25' y='68%25' text-anchor='middle' font-family='Outfit,Arial,sans-serif' font-size='20' font-weight='800' fill='%23E8B847'>T</text></svg>" />
  <style>${PAGE_CSS}${env === 'signed-in' ? mobileMenuCss() : ''}</style>
</head>
<body data-rendered-at="${Date.now()}"${env === 'signed-in' ? ' style="padding-top: 64px;"' : ''}>
  ${topbarHtml}
  ${trialBannerHtml}
  <!-- v0.12.23 (Pass 6 a11y) — id="main-content" + tabindex="-1" on the
       outer <main> so the skip-link works without nesting a second
       <main> inside. The previous renderShell had a bare <main> and
       pages like /app (app.ts) added their own <main id="main-content">
       inside the body — two <main> landmarks, fails
       landmark-no-duplicate-main. -->
  <main id="main-content" tabindex="-1">
    ${body}
  </main>
  ${env === 'signed-in' ? renderAppFooter() : ''}
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <script>
    // bfcache (back/forward cache) bypass for state-changing
    // navigations. The bfcache stores the FULL page state on
    // top-level navigations; on the next visit to the same URL the
    // browser restores the cached HTML instead of fetching fresh.
    // Cache-Control: no-store does NOT fully prevent this — Chrome +
    // Safari's bfcache implementations ignore it for top-level
    // navigations. Appending ?b=<ts> makes each navigation a unique
    // URL, forcing a fresh server fetch. This is the load-bearing
    // pattern for every state-changing action on Tidy: click Edit,
    // click Save, click Cancel, sign out, refresh after a 5xx.
    // Without this, users see "the page is one render behind" —
    // locked 2026-08-11 after the user reported Save/Cancel/Logout
    // clicks showing the OLD state. Tested: appending ?b=ts to
    // every state-changing navigation makes the new state visible
    // to the user on the very next page load, no hard refresh.
    function bust(url) {
      return url + (url.indexOf('?') === -1 ? '?' : '&') + 'b=' + Date.now();
    }
    // Sign out
    document.querySelectorAll('[data-action="sign-out"]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        btn.disabled = true;
        try { await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) }); } catch (e) {}
        window.location.href = bust('/');
      });
    });
    // Delegated click handler for any <a> link whose target is a
    // state-changing path: the Edit-dashboard link, the back-to-
    // sign-in links, the "Refresh" link after a 5xx, the post-
    // signup "go to dashboard" link, etc. The server-rendered href
    // is the canonical URL; the click handler busts the bfcache
    // by appending ?b=<ts> right before navigation. The handler
    // updates window.location directly (not the href) so middle-
    // click / cmd-click still opens a clean URL in a new tab.
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!(t instanceof Element)) return;
      var a = t.closest && t.closest('a[href]');
      if (!a) return;
      // Modifier keys mean "open in new tab" — let the browser
      // handle that with the original (un-busted) href so the new
      // tab gets a clean URL.
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
      var href = a.getAttribute('href') || '';
      // State-changing dashboard paths. Same shape as the JS
      // navigations in app.ts (Save / Cancel / post-signup) so
      // every entry to the dashboard bfcache-busts.
      if (href === '/app' || href.indexOf('/app?edit=') === 0) {
        ev.preventDefault();
        window.location.href = bust(href);
      }
    });
    // v0.7.8 (2026-08-14): the V2 hamburger-sheet org-switcher
    // handler was removed along with the hamburger itself. The
    // V3 avatar dropdown has its own "Switch organization" item
    // (data-action="open-org-picker") — the org-picker dialog
    // script (renderOrgPickerDialogAndScript) handles the row
    // click + POST + reload. No hamburger-sheet to close first.
    // Toast helper
    window.tidyToast = function (msg, kind) {
      var t = document.getElementById('toast');
      if (!t) return;
      t.textContent = msg;
      t.className = 'toast show' + (kind ? ' toast-' + kind : '');
      clearTimeout(window.__toastT);
      window.__toastT = setTimeout(function () { t.className = 'toast' + (kind ? ' toast-' + kind : ''); }, 2400);
    };
    // Format cents as $X.XX
    window.formatCents = function (cents) {
      var sign = cents < 0 ? '-' : '';
      var abs = Math.abs(cents);
      var d = Math.floor(abs / 100);
      var c = abs - d * 100;
      return sign + '$' + d.toLocaleString('en-US') + '.' + (c < 10 ? '0' : '') + c;
    };
    // v2 M2+ H1b (2026-08-15) — auto-show the email-verification
    // toast when the route handler sets it via the verifyToast
    // option on renderShell. The dismissible case of the
    // verification gate (per Q1.2, locked 2026-08-15) — the
    // user is <7 days unverified, we want a friendly nudge.
    if (${opts.verifyToast ? 'true' : 'false'}) {
      setTimeout(function () {
        if (window.tidyToast) {
          window.tidyToast(${JSON.stringify(opts.verifyToast || '')}, 'verify');
        }
      }, 400);
    }
    // IA-V3 PR-A (2026-08-14) — Avatar dropdown. Replaces the V2
    // hamburger. Click the avatar to toggle the popup. Outside
    // click and Escape both close. Focus moves to the first menu
    // item on open and returns to the avatar on close. Per
    // archive/IA-V3.md §9.4 (a11y) + §9.8 (UI element catalog).
    (function () {
      var wrap = document.querySelector('[data-avatar-wrap]');
      if (!wrap) return;
      var trigger = wrap.querySelector('[data-avatar-btn]');
      var popup = wrap.querySelector('.avatar-dropdown');
      if (!trigger || !popup) return;
      function openMenu() {
        popup.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        var first = popup.querySelector('.avatar-menu-item');
        if (first && typeof first.focus === 'function') first.focus();
      }
      function closeMenu(returnFocus) {
        if (popup.hidden) return;
        popup.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        if (returnFocus) trigger.focus();
      }
      function toggleMenu() {
        if (popup.hidden) openMenu(); else closeMenu(false);
      }
      trigger.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleMenu();
      });
      // Outside-click closes the popup.
      document.addEventListener('click', function (ev) {
        if (popup.hidden) return;
        if (!wrap.contains(ev.target)) closeMenu(false);
      });
      // Escape closes the popup and returns focus to the trigger.
      document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape' && !popup.hidden) {
          ev.preventDefault();
          closeMenu(true);
        }
      });
    })();

    // IA-V3 PR-A (2026-08-14) — Parent tab hover-popup enhancements.
    // The basic open/close is CSS-only (':hover' + ':focus-within').
    // The JS handles:
    //   1. Esc to close the active popup (when the keyboard is the
    //      active input method — i.e. the trigger has focus).
    //   2. Click-outside to close the active popup.
    //   3. Toggling aria-expanded on the parent tab so screen readers
    //      know when the popup is open.
    //
    // The CSS handles the open transition ('.parent-tab-wrap:hover
    // .parent-popup, .parent-tab-wrap:focus-within .parent-popup').
    // The JS just syncs the aria state.
    // v0.11.6 (2026-08-24) — RE-FIX the navbar popup for Safari (properly this time).
    //
    // The v0.11.5 fix (wrap/popup mouseenter + 150ms grace period on
    // mouseleave) helped but didn't fully fix Safari. The remaining
    // bug: on Safari, the wrap's mouseleave event fires AFTER the
    // popup's mouseenter when the cursor moves wrap→popup, with
    // a delay longer than the 150ms grace period. The timer fires
    // and closes the popup even though the cursor is on it.
    //
    // The proper fix is to NOT rely on per-element mouseenter /
    // mouseleave at all. Instead, use a single document-level
    // mouseover listener that fires for every element the cursor
    // enters. On each event, find the nearest .parent-tab-wrap
    // ancestor of the target; if found, open it; if not, schedule
    // a close. This is the standard pattern Radix / Headless UI /
    // Reach UI / shadcn / every mature menu library use. It works
    // the same on Chrome, Safari, Firefox, and mobile (where the
    // browser simulates hover).
    //
    // The CSS triggers (.parent-tab-wrap:hover, :has(), :focus-within,
    // .is-open) stay as a SSR/pre-IIFE fallback so the popup still
    // works in the brief window between SSR and the IIFE running
    // (and for the JS-disabled case).
    //
    // Grace period: 250ms (was 150ms). The longer window absorbs
    // Safari's slower event ordering + any layout-reflow race.
    (function () {
      var tabsRoot = document.querySelector('[data-parent-tabs]');
      if (!tabsRoot) return;
      var wraps = tabsRoot.querySelectorAll('.parent-tab-wrap');
      var activeWrap = null;
      var closeTimer = null;
      var GRACE_MS = 250;
      function clearCloseTimer() {
        if (closeTimer !== null) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      }
      function setExpanded(wrap, on) {
        var trigger = wrap.querySelector('[data-parent-tab]');
        if (trigger) trigger.setAttribute('aria-expanded', on ? 'true' : 'false');
      }
      function openWrap(wrap) {
        clearCloseTimer();
        if (activeWrap && activeWrap !== wrap) {
          setExpanded(activeWrap, false);
          activeWrap.classList.remove('is-open');
        }
        activeWrap = wrap;
        wrap.classList.add('is-open');
        setExpanded(wrap, true);
      }
      function scheduleClose() {
        clearCloseTimer();
        closeTimer = setTimeout(function () {
          closeTimer = null;
          if (!activeWrap) return;
          // v0.11.7 (2026-08-24) — :hover check (the critical
          // Safari fix). If the cursor is STILL on the wrap or
          // popup when the close timer fires, cancel the close.
          // This is the standard cross-browser way to ask "is
          // the cursor on this element right now?". Without
          // this, the popup closes even though the cursor is on
          // it — because pointerover only fires on cursor
          // MOVEMENT, so when the cursor stops, no new open event
          // arrives to keep the close timer reset.
          if (activeWrap.matches(':hover')) return;
          var popup = activeWrap.querySelector('[data-parent-popup]');
          if (popup && popup.matches(':hover')) return;
          // Focus check — keyboard users. If focus is still
          // inside the wrap or popup, don't close.
          if (document.activeElement && activeWrap.contains(document.activeElement)) return;
          if (popup && document.activeElement && popup.contains(document.activeElement)) return;
          // All checks passed — close.
          setExpanded(activeWrap, false);
          activeWrap.classList.remove('is-open');
          activeWrap = null;
        }, GRACE_MS);
      }
      function closeAll() {
        clearCloseTimer();
        if (activeWrap) {
          setExpanded(activeWrap, false);
          activeWrap.classList.remove('is-open');
          activeWrap = null;
        }
      }
      // ---- Open / close decision: a single document-level
      // mouseover + pointerover listener. Every time the cursor
      // enters ANY element, find the nearest .parent-tab-wrap
      // ancestor. If the cursor is on a wrap (the parent tab) or
      // any descendant of a wrap (the popup, a subtab), open
      // that wrap. If the cursor is on something else, schedule
      // a close. ----
      function onPointerMove(ev) {
        var wrap = ev.target && ev.target.closest
          ? ev.target.closest('.parent-tab-wrap')
          : null;
        if (wrap) {
          openWrap(wrap);
        } else {
          scheduleClose();
        }
      }
      // We listen on pointerover (not mouseover) because pointer
      // events fire on all input types (mouse, touch, pen) and
      // are the modern standard. mouseover would also work on
      // mouse-only devices but doesn't fire on touch.
      document.addEventListener('pointerover', onPointerMove);
      // v0.11.7 (2026-08-24) — pointermove heartbeat. While the
      // cursor is moving on the active wrap, cancel the close
      // timer. The :hover check in scheduleClose is the primary
      // defense (it catches the "cursor stops" case); this is the
      // secondary defense (it keeps the timer reset during
      // movement so it never fires in the first place). The two
      // layers together mean the popup stays open as long as
      // the cursor is on the wrap or popup, regardless of
      // whether the cursor is moving.
      document.addEventListener('pointermove', function (ev) {
        if (activeWrap && activeWrap.matches(':hover')) {
          clearCloseTimer();
        }
      });
      // ---- Esc closes the active popup. ----
      document.addEventListener('keydown', function (ev) {
        if (ev.key !== 'Escape') return;
        closeAll();
      });
      // ---- Click-outside closes the active popup. pointerdown
      // (not click) so the close fires before the click handler on
      // the new target runs — prevents a flash of the popup
      // closing then the follow-up action happening. ----
      document.addEventListener('pointerdown', function (ev) {
        if (activeWrap && !activeWrap.contains(ev.target)) closeAll();
      });
      // ---- Focus management (keyboard). Focus on the trigger
      // opens; focusout schedules a close. ----
      wraps.forEach(function (wrap) {
        var trigger = wrap.querySelector('[data-parent-tab]');
        var popup = wrap.querySelector('[data-parent-popup]');
        if (!trigger || !popup) return;
        trigger.addEventListener('focus', function () { openWrap(wrap); });
        wrap.addEventListener('focusout', function (ev) {
          if (!wrap.contains(ev.relatedTarget) && !popup.contains(ev.relatedTarget)) {
            scheduleClose();
          }
        });
      });
      // ---- Sync the initial state on page load. ----
      wraps.forEach(function (w) {
        var t = w.querySelector('[data-parent-tab]');
        var p = w.querySelector('[data-parent-popup]');
        if (!t || !p) return;
        t.setAttribute('aria-expanded', p.offsetParent !== null ? 'true' : 'false');
      });
    })();

    // bfcache (back/forward cache) invalidation.
    //
    // Symptom this fixes: after sign-in or sign-out, the user sees
    // the PREVIOUS page state (the form after signing in, the
    // dashboard after signing out) for one page-render before it
    // "catches up." A manual refresh clears it; without this, every
    // login/logout requires a hard refresh.
    //
    // Root cause: Safari + Chrome + Firefox all cache the full HTML
    // response in the bfcache on navigation. window.location.replace
    // counts as a navigation, so on the next visit to /app the
    // browser restores the cached HTML (with the old session state)
    // instead of fetching a new one. Cache-Control: no-store doesn't
    // fully prevent this — Chrome + Safari's bfcache implementations
    // ignore it for top-level navigations.
    //
    // Fix: detect the bfcache restoration via the 'pageshow' event's
    // 'event.persisted' flag and force a reload. This makes the
    // restored page fetch fresh from the server. The reload is cheap
    // (the page is dynamic, no static assets to re-download), and
    // the user only sees the cached page for ~1 frame before it
    // reloads — fast enough to not feel like a flash.
    //
    // Locked 2026-08-10 after the user reported "it's like my
    // login/logout is a page behind" across Chrome, Safari,
    // Firefox, mobile Safari, and a stranger's laptop in Tampa.
    // Playwright headless tests do NOT reproduce because Playwright
    // disables the bfcache by default in new contexts.
    window.addEventListener('pageshow', function (e) {
      if (e.persisted) {
        // Page was restored from bfcache — force a fresh fetch.
        window.location.reload();
      }
    });

    // v2 M2+ H5.7 (2026-08-17) — Topbar "Live" pill wiring.
    //
    // v2 M2+ H5.7.3 (2026-08-17) — extracted to
    //   lib/realtime-client.ts: the topbarPillScript helper.
    //   The same IIFE is used by the office topbar (this
    //   renderShell), the SP portal topbar (also via
    //   renderShell), and the customer portal topbar (via
    //   renderPortalShell). The extracted helper is the
    //   single source of truth for the topbar pill behavior
    //   (H5.7 + H5.7.1 + H5.7.4).
    //   Per DB-HARDEN.md §5.16 + §5.25.
  </script>
  ${topbarPillScript()}
  ${notificationBellScript()}
  ${env === 'signed-in' && orgs && orgs.length > 0 ? renderOrgPickerDialog({ orgs: orgs as OrgPickerRow[], mode: 'simple' }) : ''}
  ${env === 'signed-in' && orgs && orgs.length > 0 ? orgPickerScript({ orgs: orgs as OrgPickerRow[], mode: 'simple' }) : ''}
  ${env === 'signed-in' ? renderTopbarModals() : ''}
  ${env === 'signed-in' ? renderTopbarModalsScript() : ''}
  ${env === 'signed-in' ? renderMobileMenu() : ''}
  ${env === 'signed-in' ? renderMobileMenuScript() : ''}
  ${env === 'signed-in' ? renderMarkAsLostDialog() : ''}
  ${env === 'signed-in' ? markAsLostDialogScript() : ''}
  ${env === 'signed-in' && activeOrg ? renderCapabilityMatrixModal(activeOrg.role) : ''}
  ${env === 'signed-in' && activeOrg ? capabilityMatrixModalScript() : ''}
  ${opts.upgradePrompt ? (typeof opts.upgradePrompt === 'string'
      ? opts.upgradePrompt
      : renderUpgradePromptModal(opts.upgradePrompt)) : ''}
  ${opts.upgradePrompt ? `<style>${renderUpgradePromptStyles()}</style><script>${upgradePromptModalScript()}</script>` : ''}
</body>
</html>`;
}

/* v0.7.8 (2026-08-14): `APP_TOPNAV` was the V2 segmented-control
 * topnav from NAV-RESTRUCTURE.md PR 1 (2026-08-11). The V3
 * topbar (PR-A, 2026-08-14) replaced the segmented control with
 * parent tabs that have hover-popups. `APP_TOPNAV` is no longer
 * imported or rendered anywhere in the codebase — removed in
 * v0.7.8 along with the `TopNavItem` type and the `topnav` param
 * on `renderShell`. The route handlers that previously passed
 * `topnav: APP_TOPNAV` are updated in the same v0.7.8 commit
 * (imports + param removed). */

/**
 * Display names for each tier. Used by the trial banner (and any
 * other surface that needs to spell out the current tier) so the
 * label always matches the actual 'tier' column. v0.9.1: the
 * pre-trial signup flow was hardcoded "Business" — when an org
 * was manually promoted to a non-Business tier (TidySuite team
 * doing a comp, an early-access promo, a stale trial on a
 * different tier, etc.), the banner still said "Business". This
 * map is the single source of truth.
 */
export const TIER_DISPLAY_NAME: Record<
  'free' | 'solo' | 'pro' | 'business' | 'corporate',
  string
> = {
  free: 'Free',
  solo: 'Solo',
  pro: 'Pro',
  business: 'Business',
  corporate: 'Corporate',
};

/**
 * Render the trial-countdown banner. Only call this when the trial is
 * currently active (i.e. 'trial.isActive === true').
 *
 * The countdown message:
 *   - 'daysRemaining >= 2' → "Trial: 7 days remaining"
 *   - 'daysRemaining == 1' → "Trial: 1 day remaining"
 *   - 'daysRemaining == 0 && hoursRemaining > 0' → "Trial: ends in N hours"
 *   - 'daysRemaining == 0 && hoursRemaining == 0' → "Trial: ends today"
 *
 * v0.9.1 PR C — banner now includes a "Choose a plan" CTA pointing
 * at /app/billing. The upgrade flow is real now (Stripe Checkout
 * + /api/billing/checkout + webhook). When Stripe is not configured
 * the page renders the offline notice instead of an openable link,
 * so the CTA is always safe to click.
 */
export function renderTrialBanner(trial: TrialState): string {
  const message = formatTrialCountdownMessage(trial.daysRemaining, trial.hoursRemaining);
  const tierName = TIER_DISPLAY_NAME[trial.tier] ?? trial.tier;
  return `<div class="trial-banner" role="status" aria-live="polite" data-trial="active" data-trial-ends-at="${trial.trialEndsAt ?? ''}">
    <span class="trial-text">
      <span class="trial-pill">TRIAL</span>
      <span>You're on the <span class="trial-count">${escape(tierName)}</span> trial — <span class="trial-count">${escape(message)}</span>.</span>
    </span>
    <a class="trial-cta" href="/app/billing">Choose a plan</a>
  </div>`;
}

/**
 * Pure helper that turns a (days, hours) countdown into a human-readable
 * string. Exported so the message logic is unit-testable without rendering
 * HTML.
 *
 *   (14, 0)  → "14 days remaining"
 *   (1, 23)  → "1 day remaining"
 *   (0, 23)  → "ends in 23 hours"
 *   (0, 1)   → "ends in 1 hour"
 *   (0, 0)   → "ends today"
 */
export function formatTrialCountdownMessage(daysRemaining: number, hoursRemaining: number): string {
  if (daysRemaining >= 2) return `${daysRemaining} days remaining`;
  if (daysRemaining === 1) return '1 day remaining';
  if (hoursRemaining > 0) return `ends in ${hoursRemaining} hour${hoursRemaining === 1 ? '' : 's'}`;
  return 'ends today';
}

/**
 * v2 M2+ H0 (RBAC refactor, 2026-08-15) — the capability matrix modal.
 *
 * Renders the "View permissions" popup that opens when the user clicks
 * the role chip in the topbar. Shows the user's role + a description +
 * a green check / red X per capability, grouped by category.
 *
 * Per UI-UX-ROADMAP.md §3.3 + RBAC.md §1.7: the 403 error pages
 * link to this modal so the user can see "you can read this but not
 * delete it" instead of a generic "forbidden" message. The modal is
 * the "explain your permissions" surface.
 *
 * Why this is a separate modal: the matrix is the build-time source
 * of truth (the CAPABILITY_MATRIX constant). Rendering it inline at
 * SSR time means the user always sees the current matrix — no stale
 * data, no fetch, no JS dependency.
 */
export function renderCapabilityMatrixModal(role: string): string {
  // One-line role descriptions. Surfaced in the modal header so the
  // user knows what their role means. Kept here (not in the matrix)
  // because the descriptions are user-facing copy, not capability
  // logic.
  const ROLE_DESCRIPTIONS: Record<string, string> = {
    owner: 'The org belongs to you. Billing, member roles, org-delete — everything is yours.',
    admin: 'All data + manage members + manage service providers. No billing / no org-delete.',
    manager: 'Regional manager. All customer/bid/contract ops. View-only on members. No role changes. Pro+ tier only.',
    accountant: 'Read+write on invoices, payments, contracts. Read-only on customers, bids. Pro+ tier only.',
    member: 'Day-to-day ops. Create customers, bids, contracts, schedule jobs.',
    crew: 'Field worker. /app/crew surface only. Clock in/out. See assigned jobs.',
    viewer: 'Read-only on /app. For investors, board members, external auditors. Pro+ tier only.',
  };
  const description = ROLE_DESCRIPTIONS[role] ?? 'No description for this role.';

  // Group capabilities by category for readability. The category
  // prefix is the first dot-segment of the capability name.
  const byCategory = new Map<string, Capability[]>();
  for (const cap of Object.keys(CAPABILITY_MATRIX) as Capability[]) {
    const category = cap.split('.')[0]!;
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category)!.push(cap);
  }
  // Stable category order (matches the order in RBAC.md §1.4)
  const CATEGORY_ORDER = [
    'customers', 'bids', 'contracts', 'invoices', 'payments',
    'crews', 'crew', 'schedules', 'service_providers',
    'activity', 'members', 'billing', 'org',
  ];
  const CATEGORY_LABELS: Record<string, string> = {
    customers: 'Customer data',
    bids: 'Bids',
    contracts: 'Contracts',
    invoices: 'Invoices',
    payments: 'Payments',
    crews: 'Crews',
    crew: 'Crew actions',
    schedules: 'Schedules',
    service_providers: 'Service providers',
    activity: 'Activity log',
    members: 'Members',
    billing: 'Billing',
    org: 'Organization',
  };

  const categoriesHtml = CATEGORY_ORDER
    .filter((cat) => byCategory.has(cat))
    .map((cat) => {
      const caps = byCategory.get(cat)!;
      const rowsHtml = caps.map((cap) => {
        const allowed = CAPABILITY_MATRIX[cap].includes(role as never);
        const iconClass = allowed ? 'cap-matrix-row-icon-yes' : 'cap-matrix-row-icon-no';
        const iconChar = allowed ? '✓' : '✗';
        return `<div class="cap-matrix-row">
          <span class="cap-matrix-row-name">${escape(cap)}</span>
          <span class="cap-matrix-row-icon ${iconClass}" aria-label="${allowed ? 'Allowed' : 'Denied'}">${iconChar}</span>
        </div>`;
      }).join('');
      return `<div class="cap-matrix-category">
        <h3 class="cap-matrix-category-title">${escape(CATEGORY_LABELS[cat] ?? cat)}</h3>
        ${rowsHtml}
      </div>`;
    })
    .join('');

  return `<div class="cap-matrix-modal" id="capMatrixModal" role="dialog" aria-modal="true" aria-labelledby="capMatrixModalTitle" hidden>
    <div class="cap-matrix-modal-content">
      <div class="cap-matrix-modal-header">
        <div>
          <h2 class="cap-matrix-modal-title" id="capMatrixModalTitle">Your role: <span class="role-chip role-chip-${escape(role)}">${escape(role)}</span></h2>
          <p class="cap-matrix-modal-subtitle">${escape(description)}</p>
        </div>
        <button class="cap-matrix-modal-close" type="button" data-action="close-cap-matrix" aria-label="Close">×</button>
      </div>
      ${categoriesHtml}
    </div>
  </div>`;
}

/**
 * v2 M2+ H0 (RBAC refactor, 2026-08-15) — the JS for the capability
 * matrix modal. Wires up the role chip click → open the modal,
 * plus the close button + backdrop click + Escape key. Mirrors
 * the pattern used by the search modal + bell drawer in
 * renderTopbarModalsScript().
 */
export function capabilityMatrixModalScript(): string {
  return `<script>
  (function () {
    var modal = document.getElementById('capMatrixModal');
    if (!modal) return;
    var lastFocus = null;

    function openCapMatrix() {
      lastFocus = document.activeElement;
      modal.hidden = false;
      // Focus the close button for keyboard users.
      var closeBtn = modal.querySelector('[data-action="close-cap-matrix"]');
      if (closeBtn) closeBtn.focus();
      document.body.style.overflow = 'hidden';
    }
    function closeCapMatrix() {
      modal.hidden = true;
      document.body.style.overflow = '';
      if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
    }

    // Open on role chip click.
    var chip = document.querySelector('[data-role-chip]');
    if (chip) {
      chip.addEventListener('click', function () { openCapMatrix(); });
    }

    // Close on close button click.
    var closeBtn = modal.querySelector('[data-action="close-cap-matrix"]');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () { closeCapMatrix(); });
    }

    // Close on backdrop click (clicking outside the modal content).
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeCapMatrix();
    });

    // Close on Escape.
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !modal.hidden) closeCapMatrix();
    });
  })();
  </script>`;
}
