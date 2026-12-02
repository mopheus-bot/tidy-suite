# UX-DESKTOP-MOBILE-SPLIT.md — Desktop/Mobile breakpoint policy

> **Status (2026-08-21):** v0.10.30-era canonical reference, locked. Captures the 4-breakpoint policy + the popup-overflow guard policy + the horizontal-fit guard policy that emerged from the 3-pass desktop-refinement shipped across PR-1 (v0.10.28 Safari popup overflow + topbar horizontal-fit guards) + PR-2 (v0.10.29 per-page grid 880px fallbacks) + PR-3a (v0.10.30 mobile menu rebuild — hamburger trigger + expandable-category overlay). All 3 PRs shipped to `tidyhq.app` and are live verified. This doc captures the WHY behind those rules + the breakpoint boundaries so future agents have a single source of truth (no more scattered decisions across PRs).
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-21 — "we need to separate our desktop and mobile views... everything fits horizontally within the limits of the screen, dynamically... in Safari (where the navbar text is bigger), the sub-tab pop-up menu for customers is too long, so i can't access the lower items. so we just need some good guards around UI items").
> **Supersedes:** the v0.7.8 (2026-08-14) mobile drawer spec in the closed-session archive at `docs/archive/2026-08-closed-sessions/IA-V3.md` §3.4 (the slide-in drawer that took the subtab list of ONE parent category at a time — the user had to close + tap a different parent tab to see a different category's subtabs). That surface is REMOVED in v0.10.30.
> **Pairs with:** `v2-m3-5-desktop-refinement-pr-1.test.ts` (the PR-1 lock-in tests that pin the Safari overflow + topbar horizontal-fit rules) · `v2-m3-5-desktop-refinement-pr-2.test.ts` (the PR-2 lock-in tests that pin the per-page 880px grid fallbacks) · `v2-m3-5-desktop-refinement-pr-3.test.ts` (the PR-3a lock-in tests that pin the mobile menu module structure) · `app/src/lib/mobile-menu.ts` (the new module that ships the mobile menu — the CSS rule reference) · `app/src/lib/page.ts` (the desktop topbar CSS rule reference) · `docs/archive/2026-08-closed-sessions/IA-V3.md` §3.4 (the v0.7.8 mobile drawer spec that this doc replaces).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Audience:** Solo dev, future AI coding agents, future maintainers.
> **Distribution:** INTERNAL — not for client distribution.

---

## 0. Context (read first)

The v2 M3.5 desktop-refinement was a 3-pass effort to fix two concrete UX bugs the user reported on 2026-08-21:

1. **Safari popup overflow:** in Safari (where the system font is larger), the `.parent-popup` had no `max-height` and no `overflow-y`, so the subtab descriptions wrapped to 2-3 lines, the popup grew to 450-700px with no scrollbar, and the bottom 2-3 subtabs (Price Profiles / Building Templates / Communications in the Customers popup) became unreachable. Fixed in PR-1.
2. **Sub-tab pop-up "too long, can't access lower items" on Safari:** same surface as #1 — the user couldn't reach the lower items in the customer popup.

The user also asked for two structural changes:

3. **"Everything fits horizontally within the limits of the screen, dynamically"** — every desktop page must fit any horizontal viewport without overflow. Fixed in PR-2 (per-page grid 880px fallbacks) + PR-1 (topbar + body overflow-x: hidden).
4. **"We need to separate our desktop and mobile views"** — the desktop hover-popup and the mobile nav must be independent surfaces, not CSS-repositioned versions of each other. Fixed in PR-3a (new `mobile-menu.ts` module with hamburger trigger + expandable-category overlay).

This doc captures the **canonical policies** that emerged from those 3 fixes so future agents have a single source of truth.

---

## 1. Breakpoint policy (the canonical 4 ranges)

| Range | Label | Topbar | Per-page layout |
|---|---|---|---|
| `≥1280px` | wide desktop | 4 parent tabs + hover-popup (4-tab strip) | normal multi-column |
| `769px – 1279px` | desktop (narrow) | 4 parent tabs + hover-popup (4-tab strip, condensed at ≤880px) | same as wide (single-column at ≤880px for grids that lack their own breakpoint) |
| `481px – 768px` | mobile | hamburger → expandable-category overlay | single-column |
| `≤480px` | small mobile | hamburger → expandable-category overlay (smaller hit targets) | single-column |

### Key constraints (the design contract)

- **The hover-popup is desktop-only.** The `:hover` selector never fires reliably on touch devices (Safari + Chrome on iOS), so the popup would be permanently hidden on phones. The mobile menu is the nav surface on phones. These two surfaces are **independent DOM trees**, NOT CSS-repositioned versions of each other.
- **The hamburger trigger is hidden on desktop** (`.mobile-menu-trigger { display: none }` by default; `display: inline-flex` at `@media (max-width: 768px)`).
- **The parent-tabs strip is hidden on mobile** (`.parent-tabs { display: none }` at `@media (max-width: 768px)`). The hamburger takes over.
- **The 880px seam is the breakpoint where the desktop topbar condenses** (`font-size: 13px`, `padding: 0 12px`) AND where per-page grids with `minmax(120px, 1fr)` fall back to `1fr`. This seam is the narrowest narrow-desktop range — above 880px is "normal" narrow-desktop, below 768px is mobile.

### Why these specific numbers

- **1280px wide-desktop threshold:** `7 * 180px = 1260px` for the typical 7-col table grid (the widest layout we ship). Below 1280px the table would overflow.
- **769px desktop/mobile split:** matches the existing `matchMedia('(max-width: 768px)')` queries across the codebase. Anything that uses `768px` for mobile detection stays consistent.
- **481px small-mobile threshold:** matches iPhone SE / iPhone 12-mini / older Android widths where single-column layouts still feel cramped. Below 480px the hit targets need to shrink (44px → 40px per WCAG AAA) to fit a hamburger + account section without scroll.

---

## 2. Popup overflow guard (applies to every popup, every viewport)

Every popup in the app gets these 3 rules, applied to the popup container (`.parent-popup`, `.mobile-menu`, `.topbar-modal`, etc.):

```css
.popup {
  max-height: calc(100vh - 64px);  /* 64px = .topbar-v3 min-height */
  overflow-y: auto;
  overscroll-behavior: contain;
}
```

### Why

- **`max-height: calc(100vh - 64px)`:** bounds the popup to the viewport-minus-topbar. At a 768px-tall viewport, the popup caps at 704px. The 64px subtraction keeps the popup anchored to the topbar (it sits below the tab).
- **`overflow-y: auto`:** scrolls inner content when it exceeds the cap. Without this, the popup overflows off the bottom of the viewport with no scrollbar (the Safari bug).
- **`overscroll-behavior: contain`:** prevents the popup's scroll from chaining to the page (the bouncy iOS/Safari behavior). Without it, scrolling inside the popup scrolls the page underneath, which disorients the user.

### Subtab-description clamp (Safari font-width quirk)

Every popup that lists subtabs gets:

```css
.subtab-desc {
  display: -webkit-box;
  -webkit-line-clamp: 2;   /* Safari 16+ honors this */
  line-clamp: 2;            /* modern standard */
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
}
```

### Why

Safari renders the subtab description (Inter 13px) at a wider line-width than Chrome (the font metrics differ slightly). Without `line-clamp: 2`, descriptions that fit on 1 line in Chrome wrap to 2-3 lines in Safari, pushing each subtab row from 44px (the CSS min-height) to 60-72px. With 7 subtabs, the popup reaches 450-700px — taller than most laptop viewports — and the bottom 2-3 rows become unreachable.

The clamp keeps every row at max ~50px regardless of browser, so the popup's worst-case height is `7 × 60px + 18px section header + 12px padding = 470px` — well within the `100vh - 64px` cap on a 768px-tall viewport.

---

## 3. Horizontal-fit guard (applies to every page)

Every page in the app gets these 3 rules:

```css
body { overflow-x: hidden; }  /* last-resort guard */
```

```css
/* Every page grid that uses minmax(120px, 1fr) or similar needs: */
@media (max-width: 880px) {
  .page-grid { grid-template-columns: 1fr; }
}
```

### Why

- **`body { overflow-x: hidden }`:** last-resort guard. Even with per-page + topbar + popup fixes, some pages (the bid builder with 2-column grid, the schedule grid with 7 day-columns, the aging-buckets 3-column grid) can produce horizontal overflow on narrow viewports during animations. Body `overflow-x: hidden` prevents the horizontal scrollbar from appearing. Vertical scroll (page-level) is unaffected — only horizontal is hidden.
- **The 880px per-page fallback pattern:** the canonical PR-2 pattern (see `app/src/routes/app-bid-chat.ts` lines 818 + 1053 + `app/src/routes/app-import.ts` line 204). Every page that uses `minmax(120px, 1fr)` for its grid columns gets a `@media (max-width: 880px) { ... grid-template-columns: 1fr; }` fallback so the grid collapses to single-column BEFORE the mobile drawer kicks in at 768px. This prevents the "intermediate viewport" gap where the topbar is condensed but the page is still trying to fit a 2-col grid.

### The cascade order (don't break this)

1. **≥1280px:** wide-desktop — page grids use their full multi-column layout
2. **≥769px & <1280px:** narrow-desktop — same multi-column, topbar starts to condense at 880px
3. **≥881px & <1279px:** topbar is full-width, parent-tab labels are 14px monospace
4. **≥769px & ≤880px:** topbar condenses (parent-tab font 13px, padding 0 12px, height 40px); per-page grids that have a 880px fallback collapse to single-column
5. **≥481px & ≤768px:** mobile — hamburger takes over; parent-tabs hidden; per-page grids are all single-column; mobile menu overlay is the nav
6. **≤480px:** small-mobile — same as mobile, but hit targets shrink to 40px (WCAG AAA mobile tap target floor)

The 880px breakpoint (step 4) is the "narrowest narrow-desktop" — it's where the desktop layout is condensed but the mobile menu hasn't kicked in yet.

---

## 4. Topbar horizontal-fit (the 5-icon cluster + parent tabs)

The topbar layout is constrained as follows:

| Range | Parent tabs | Right-side cluster (bell + search + pill + role chip + avatar) |
|---|---|---|
| `≥881px` | 4 parent tabs at 14px monospace, padding 0 16px | full ~280px |
| `≥769px & ≤880px` | 4 parent tabs at 13px monospace, padding 0 12px, height 40px (condensed) | full ~280px |
| `≤768px` | hidden (display: none) | full ~280px |
| `≤480px` | hidden | full ~280px |

The condensed variant triggers at 880px because at that point the "Communications" parent tab label would otherwise clip behind the right-side cluster (verified during the PR-1 audit on 2026-08-21).

### Why the right-side cluster is the bottleneck

The right-side cluster (bell + search + realtime pill + role chip + avatar) is ~280px wide and must stay at its full size on every viewport (the icons are critical UI). Combined with the monogram (36px) + padding (32px × 2) + gaps (12-24px), the right side takes ~340px of every viewport. The parent tabs have to fit in the remaining `viewport - 340px`, which is why they need to shrink at 880px and disappear at 768px.

---

## 5. Mobile menu architecture (the v0.10.30 rebuild)

Per the author direction "a nicely structured mobile-only menu that allows access to all necessary pages", the mobile menu is a **single overlay** listing all 3 parent categories with expandable `<details>` rows, plus an account section at the bottom. The user can reach ANY navbar subtab from a single tap — the v0.7.8 slide-in drawer required `tap parent → see category subtabs → close → tap different parent`, which was a bad UX.

### File layout (single source of truth)

```
app/src/lib/
├── page.ts                       # desktop topbar CSS + parent-tabs nav + subtab arrays
└── mobile-menu.ts                # NEW: mobile overlay HTML + JS IIFE + CSS
```

The mobile menu imports `PROSPECTS_SUBTABS`, `CUSTOMERS_SUBTABS`, `TEAM_SUBTABS` from `page.ts` — the SAME arrays the desktop hover-popup uses. Adding/removing/renaming a subtab in `page.ts` updates both surfaces automatically (no drift possible).

### DOM structure

```
<aside class="mobile-menu" id="mobileMenu" role="dialog" aria-modal="true" hidden>
  <div class="mobile-menu-head">
    <div class="mobile-menu-title">Menu</div>
    <button class="mobile-menu-close" data-mobile-menu-close>×</button>
  </div>
  <nav class="mobile-menu-body">
    <details class="mobile-menu-section">
      <summary>Prospects</summary>
      <div class="mobile-menu-section-items">
        <a href="/app/prospects">Overview</a>
        <!-- ... 8 more subtabs ... -->
      </div>
    </details>
    <!-- ... 2 more <details> for Customers + Team ... -->
  </nav>
  <div class="mobile-menu-account">
    <a href="/app/profile">Profile</a>
    <!-- ... 4 more items ... -->
  </div>
</aside>
```

### CSS contract

- `.mobile-menu-trigger`: hidden on desktop (`display: none`), visible on mobile (`display: inline-flex` at `@media (max-width: 768px)`). 44×44px tap target.
- `.parent-tabs`: visible on desktop, hidden on mobile (`display: none` at `@media (max-width: 768px)`).
- `.mobile-menu`: `position: fixed; inset: 0; z-index: 250;` — full-screen overlay; `transform: translateX(-100%)` slides in from the left when `.is-open` is added. Transition is 220ms cubic-bezier(0.2, 0.8, 0.2, 1).
- `.mobile-menu-body`: `overflow-y: auto; overscroll-behavior: contain;` so the menu scrolls if its content (3 expandable sections + account) exceeds the viewport height.
- `.mobile-menu-subtab`: `min-height: 44px` (WCAG AAA mobile tap target).
- `.mobile-menu-section summary::after`: `content: '+'` when collapsed; `content: '\u2212'` (`-`) when `[open]`. The expand/collapse marker is the ONLY interaction affordance (no JavaScript needed for expand/collapse — the `<details>` element handles it natively).

### JS contract (the IIFE)

The script wires 4 handlers:

1. **Trigger click → open:** adds `.is-open` + sets `aria-expanded="true"`. Uses `requestAnimationFrame` so the transition fires AFTER `hidden = false` removes the `[hidden]` attribute (which sets `display: none`). Without the rAF, the browser may skip the transition entirely.
2. **Close button click → close:** removes `.is-open`, sets `aria-expanded="false"`. Uses a 240ms `setTimeout` (matching the 220ms transition + 20ms safety buffer) to re-set `hidden = true` AFTER the slide-out animation. Without the timeout, the menu disappears instantly.
3. **Esc keydown → close:** only when `!menu.hidden && menu.classList.contains('is-open')` (avoids no-op Esc handling when the menu is already closed).
4. **Resize from mobile to desktop → close:** `matchMedia('(max-width: 768px)').addEventListener('change', ...)` — when the viewport grows wider than 768px, close the menu. The desktop topbar (4 parent tabs + hover-popup) takes over for nav on wider viewports.

---

## 6. Future work (deferred)

These items are intentionally OUT of this spec's scope. They're listed here so future agents know what's NOT covered:

1. **Bid popup mobile variant.** The bid detail popup (`/app/bids/:id`) has its own mobile design that's deferred to a separate PR. The current popup is desktop-first; on mobile it scrolls awkwardly but is functional.
2. **Crew app mobile polish.** The `/app/crew/*` surface (locked v0.10.21) is a separate code path. The current crew app is mobile-first (single-column, touch-friendly) but the topbar isn't shared — it has its own minimal header.
3. **Customer portal mobile.** The `/portal/*` surface (locked v0.10.18) uses a different topbar + sign-in flow. Mobile responsiveness is acceptable but not optimized per this spec.
4. **The 1280px threshold for "wide-desktop"** is a soft threshold (the codebase doesn't enforce it with a `@media (max-width: 1280px)` rule). The threshold is implicit — if a page overflows at 1279px, the per-page grid fallback handles it. If future work adds a "wide-desktop only" feature (e.g. a multi-column layout that needs ≥1280px), use a `@media (min-width: 1281px)` rule with a single-column fallback at `(max-width: 1280px)`.

---

## 7. Cross-references

| Surface | File | CSS rule anchor |
|---|---|---|
| Desktop popup overflow guard | `app/src/lib/page.ts` | line ~8068: `.parent-popup { max-height: calc(100vh - 64px); overflow-y: auto; overscroll-behavior: contain; }` |
| Subtab description clamp | `app/src/lib/page.ts` | line ~8175: `.subtab-desc { line-clamp: 2; ... }` |
| Topbar overflow-x + flex | `app/src/lib/page.ts` | line ~7925: `.topbar-v3 { overflow-x: hidden; }` + `.topbar-v3 .topbar-left { flex: 1 1 auto; }` |
| Topbar 880px condensed breakpoint | `app/src/lib/page.ts` | line ~7969: `@media (max-width: 880px) { .topbar-v3 .parent-tab { padding: 0 12px; font-size: 13px; height: 40px; } }` |
| Body overflow-x guard | `app/src/lib/page.ts` | line ~349: `body { overflow-x: hidden; }` |
| Mobile menu module | `app/src/lib/mobile-menu.ts` | NEW (v0.10.30) — 3 exports: `renderMobileMenu` + `renderMobileMenuScript` + `mobileMenuCss` |
| Per-page 880px fallbacks | `app/src/routes/app-bid-chat.ts` lines ~818 + ~1053 + `app/src/routes/app-import.ts` line ~204 | `.bid-chat-review-row { grid-template-columns: 1fr; }` etc. at `@media (max-width: 880px)` |
| Lock-in tests (PR-1) | `app/src/__tests__/v2-m3-5-desktop-refinement-pr-1.test.ts` | 21 source-read tests |
| Lock-in tests (PR-2) | `app/src/__tests__/v2-m3-5-desktop-refinement-pr-2.test.ts` | 12 source-read tests |
| Lock-in tests (PR-3a) | `app/src/__tests__/v2-m3-5-desktop-refinement-pr-3.test.ts` | 35 source-read tests |
| Lock-in tests (PR-3b / this doc) | `app/src/__tests__/v2-m3-5-desktop-refinement-pr-3b.test.ts` | 23 source-read tests (spec existence + structure) |
