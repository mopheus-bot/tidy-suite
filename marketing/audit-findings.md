# Tidy landing page — visual accessibility audit

**Date:** 2026-08-08
**Scope:** `marketing/index.html` — the public landing page
**Method:** Playwright sweep at desktop (1280×800) and mobile (375×812), light + dark, 11 sections + 4 full-page captures = 48 PNGs. Captured by `marketing/audit.mjs`. Evidence in `marketing/screenshots/`.
**State when audit ran:** uncommitted changes on `main` (the sweep applied the fixes inline; this doc captures what was applied + what still needs work).

---

## ✅ Fixed in this pass (visible in the diff)

### 1. Hero is now a "dark island" — theme-independent
- `.hero` background hard-coded to `#0E0B08` instead of `var(--ink)`.
- All hero text/buttons get explicit light colors (no longer depending on global `--paper`).
- `isolation: isolate` keeps the hero gradient from bleeding into the trust row.
- **Result:** `desktop-light-01-hero.png` and `desktop-dark-01-hero.png` are pixel-equivalent. The cinematic video is dark, so the text/scrim/buttons stay light regardless of theme. ✓

### 2. Trust row scrubbed
- Dropped "Built by TidySuite / 23 hand-coded products / 1 live client / Cloudflare-first".
- Replaced with operator-focused claims: "Built for cleaning operators / Bid in under 15 minutes / Agency-grade proposals / Mobile-first PWA".
- Tightened: `gap: 32px → 28px`, `font-size: 12px → 11.5px`, added `row-gap: 14px` for clean wrap.
- **Result:** `desktop-light-02-trust.png` reads as product copy, not self-promotion. ✓

### 3. Bento cards re-laid out
- `.bento-card` `justify-content: space-between → flex-start`, added `gap: 16px`.
- Removed `max-height: 380px` from testimonial cards.
- Removed `margin-bottom: 16px` on `.bento-card .feature-icon`; h3 `margin: 0` to match the new gap rhythm.
- **Result on mobile and dark:** content stacks at the top of each card cleanly. ✓
- **Result on desktop light:** see **❌ #1 below** — the FLAGSHIP card regressed.

### 4. Mockup gallery (Inside Tidy) — off-brand tones absorbed
- `.mockup-img-wrap` background swapped to a dark `radial-gradient` (`#1A1410 → #0E0B08`).
- Added a `::before` radial vignette (transparent center → 95% ink at the corners) and a `::after` vertical fade.
- `img` filter: `saturate(0.4) brightness(0.65) contrast(1.15) sepia(0.15)` — strips teal/wood chromatic clash, warm-shifts into the Tidy palette.
- Switched `object-fit: contain → cover` and `padding: 24px → 0` so the vignette reaches the edges.
- **Result:** `desktop-light-06-inside.png` and `desktop-dark-06-inside.png` show the device mockups now reading as warm monochrome instead of fighting the page. ✓

### 5. Footer simplified
- Dropped the TidySuite link, GitHub link, and `hello@tidyhq.app`.
- Now just `Tidy · © 2026` centered, serif "Tidy" + monospace year.
- Mobile footer: row layout, centered (was stacked column).
- **Result:** `desktop-light-11-footer.png` and `mobile-light-11-footer.png` are clean. No more studio cross-promotion. ✓

---

## ❌ Still broken — needs another pass

### 1. FLAGSHIP bento card on desktop light — content splits with a huge gap
- **File:** `marketing/screenshots/desktop-light-07-features.png` (top-left card, "Per-user price profiles", labeled FLAGSHIP)
- **What I see:** the orange icon sits at the top of the card, then a ~150px empty band, then "Per-user price profiles" h3 + body p flush to the bottom of the card.
- **It does NOT repro on:** desktop dark, mobile light, mobile dark. Those three render correctly (icon → h3 → p stacked at the top, empty space at the bottom).
- **Root cause (best guess):** the FLAGSHIP card is the only one wrapped in an unnamed `<div>` inside `.bento-card` (the others have icon + h3 + p as direct children of the bento-card). With the new `justify-content: flex-start` + `gap: 16px`, the wrapper div + the absolute-positioned `feature-pill` are the only flex children. The wrapper div is a plain block — its content should stack at the top — but something is making the card taller than the content in light mode only and pushing the wrapper to fill the height.
- **Why light only:** the light theme renders Fraunces with slightly different metrics, so the card content is tall enough to make the grid row taller, which makes the wrapper div stretch under `align-items: stretch` (default) on the cross axis. The dark version's compact card doesn't trigger the stretch.
- **Fix options:**
  - **(a)** Remove the wrapper div from the FLAGSHIP card and the tease card so all 8 cards have the same DOM structure. Most likely to actually fix it.
  - **(b)** Add `align-items: flex-start` explicitly to `.bento-card` (currently defaults to `stretch`).
  - **(c)** Remove the `min-height: 180px` so cards size to content and the grid row doesn't over-stretch them.
- **Recommendation:** go with (a) — it's the cleanest and removes the structural inconsistency.

### 2. Bento cards in general — `min-height: 180px` + grid `minmax(160px, auto)` leaves dead space
- **File:** all bento screenshots
- **What I see:** cards in the same grid row stretch to match the tallest card. With `justify-content: flex-start`, content packs to the top, leaving ~80–150px of empty space at the bottom of shorter cards. The Branded PDFs card, Mobile-first PWA card, and Auto follow-up card all show this.
- **Fix options:**
  - **(a)** Drop `min-height: 180px` entirely. Cards size to content. The grid row will still stretch them to match the tallest, but with content tightly packed the visual is fine.
  - **(b)** Use `align-items: start` on the grid so cards don't stretch to match — they stay at their content height. Row alignment becomes ragged but readable.
  - **(c)** If the grid needs uniform heights, accept the dead space and use it intentionally (e.g., a subtle gradient or pattern at the bottom of each card).
- **Recommendation:** (b) is the most visually honest. Uniform card heights with empty space is a known bento anti-pattern.

---

## 🔍 Low-priority observations

### 3. Mockup filter is aggressive — text on the device screens is barely readable
- **File:** `desktop-light-06-inside.png`, `desktop-dark-06-inside.png`, `mobile-light-06-inside.png`
- **What I see:** the "Cleaning Proposal / Bayside Tower / Subtotal $1,672.00" text on the PDF mockup is legible but dim. The "Bid Pipeline / DRAFT $120K / SENT $250K" cards on the dashboard mockup are similarly dim.
- **Why:** `saturate(0.4) brightness(0.65) contrast(1.15) sepia(0.15)` is tuned to kill chromatic clash, not to maximize readability.
- **Tradeoff:** this is the intentional blend-into-page move. If you want the device screens to be MORE readable (e.g., for a sales deck), dial `brightness` up to ~0.8 and `contrast` to ~1.25. If you want them MORE background-y, current settings are right.
- **Recommendation:** leave it. The "warm monochrome device on a warm page" reads as a real product render, not a stock photo.

### 4. Trust row items may wrap awkwardly on very narrow viewports
- **File:** `mobile-light-02-trust.png` shows the row rendering as 4 items spread across the full width with big gaps. On a 375px viewport, each item gets ~93px — enough for "BID IN UNDER 15 MINUTES" but tight for "AGENCY-GRADE PROPOSALS" if the font is bumped.
- **Current state:** works, but fragile. The `row-gap: 14px` you added means if they DO wrap, the wrap is clean.
- **Recommendation:** no action. Re-check after any copy change.

### 5. Footer is now minimal — no contact path from the page bottom
- **File:** `desktop-light-11-footer.png`
- **What I see:** `Tidy · © 2026` centered. That's it.
- **Why this is intentional:** per the kill-TidySuite-from-public-surfaces rule (2026-06-24), the public site shouldn't expose a contact email from the footer. The "Apply for the beta" CTA in the Beta section is the contact path.
- **Tradeoff:** visitors who scroll to the bottom of the page and want to reach out have to scroll back up. Acceptable for a private-beta landing page. If you ever add a `/contact` route, link it from the Beta section's "OR EMAIL" line, not the footer.

### 6. Hero stats labels are small caps and 11.5px — borderline on mobile
- **File:** `mobile-light-01-hero.png`
- **What I see:** "FROM BUILDING TO BID", "BETA OPERATORS (FREE FOREVER)", "SOLO, PER MONTH" — readable but tight.
- **Recommendation:** no action. They're labels, not body copy. If you get feedback that they're illegible, bump to 12.5px on mobile only via a media query.

---

## 📋 Summary table

| Area | Status | Action |
|---|---|---|
| Hero dark island | ✅ Done | None |
| Trust row scrub | ✅ Done | None |
| Bento: layout intent | ✅ Done | None |
| Bento: FLAGSHIP card gap | ❌ Broken | Remove wrapper div, or add `align-items: flex-start` |
| Bento: dead space in short cards | ⚠️ Aesthetic | Drop `min-height` or `align-items: start` on grid |
| Testimonial max-height | ✅ Done | None |
| Mockup gallery blend | ✅ Done | None (intentionally aggressive) |
| Footer scrub | ✅ Done | None |
| Mobile footer row | ✅ Done | None |

---

## 🔧 What to do next

1. **Fix the FLAGSHIP card** (option a — remove the wrapper div). This is the one blocking-issue that ships visibly wrong on desktop light.
2. **Decide on the bento dead-space aesthetic.** Pick (a), (b), or (c) above. I'd go with (b) — ragged-bottom bento is fine, uniform-bottom-with-empty-space is a known anti-pattern.
3. **Commit the uncommitted `marketing/index.html`** once the FLAGSHIP card is fixed. The other changes are good as-is.
4. **Don't bother committing the screenshots** unless you want them as visual regression evidence. If yes, move them to `marketing/screenshots/2026-08-08-audit/` and add a `.gitignore` entry for the parent `screenshots/` dir.
5. **The `competitor-screengrabs/` folder is its own thing** — that's competitive research, not part of this audit. Separate doc if/when you want to synthesize it.

---

## 📁 Evidence

- Audit script: `marketing/audit.mjs` (untracked)
- Screenshots: `marketing/screenshots/*.png` (48 files, untracked, 2.9 MB each for full-page)
- Diff of fixes: `git diff marketing/index.html` (uncommitted)
- Run command: `node marketing/audit.mjs` from repo root
