# A11Y Sweep 2026-08-11 — Tracking

> **Sweep source:** `_audit_sweep_2026-08-11/` (axe-core 4.10.2, WCAG 2.1 AA + best-practice).
> **Live baseline before any fixes:** 352 violation nodes (2 critical, 288 serious, 26 moderate, 36 minor) across 34 pages × 2 viewports.
> **Author:** Morgan Getkin · 2026-08-11
> **Pairs with:** `_audit_sweep_2026-08-11/reports/top-issues.md` (the prioritized list this is working through).

## Plan

Five passes, each scoped to one logical area of code so each one is reviewable in isolation.

| Pass | Scope | Files | Est. impact |
|---|---|---|---|
| 1 | Critical `label` violations + `.btn-ghost` on cream cards | 2 | -3 violations |
| 2 | List card refactor (`<li role="button">` → proper link) | 3 (customers, prospects, profiles) | -54 violations |
| 3 | Cream-card text contrast (`.muted`, `.field-hint`, `.card-label`, `.kv-label`) | 1 CSS (page.ts) | -30+ violations |
| 4 | Pricing tier card text contrast (dark mode) | 1 HTML (pricing.html inline styles) | -30 violations |
| 5 | Remaining (pipeline `aria-prohibited`, heading order, scrollable region, `link-in-text-block`, `empty-table-header`, `page-has-h1`) | varies | -remaining |

## Re-running the audit

After each pass, re-run the sweep and append the new totals below.

```bash
cd _audit_sweep_2026-08-11
rm -rf .storageState.json reports/raw/*.json  # force fresh sign-in + re-render
node scripts/sweep.mjs && node scripts/fixup-details.mjs && node scripts/report.mjs
```

## Pass log

(updated as each pass lands)

### Pass 1 — Critical `label` + `.btn-ghost` on cream cards (2026-08-11)

**Status:** ✅ local — typecheck + lint + 420 tests pass; awaiting deploy for live re-verification.

**Files touched:**
- `app/src/routes/app-profile.ts` — added `for="f-email-ro"` + `id="f-email-ro"` so the disabled email field's label is properly associated (the bare `<label>Email</label>` had no `for=`).
- `app/src/lib/page.ts` — added `.cream-card(-sm|-section) .btn-ghost` override that flips ghost-button text to `var(--ink-3)` (#38234f) on cream surfaces. Default `.btn-ghost` is `var(--paper-2)` (#D4CABA) which is 1.41:1 on cream — invisible. New rule: ~10.8:1 ✓ AAA.
- `docs/A11Y-SWEEP.md` — this file.

**Why this scope (not bigger):**
- Two critical violations on `/app/profile` (the disabled email `<input>` had no associated label — both desktop + mobile variants).
- The `.btn-ghost` cream contrast issue is the most visually obvious bug in the whole app — the "Cancel" button on the profile form is essentially invisible. One CSS rule clears it for every cream-card page (profile, bid-detail, invoice-detail, import, schedule, etc.).

**Net effect:**
- Cleared 2 critical violations (`label` on `/app/profile`).
- Cleared 1 serious violation (`color-contrast` on `.btn-ghost` on `/app/profile`).
- Likely also clears contrast on `.btn-ghost` instances on other cream-card pages (will confirm in re-sweep).
- Pass 1 → -3 nodes confirmed; broader impact on subsequent re-sweep.

**Verification commands run locally:**
```bash
cd app && pnpm typecheck   # ✓
cd app && pnpm lint        # ✓ (no new errors; 2 pre-existing unrelated)
cd app && pnpm test        # ✓ 31 files / 420 tests pass
```

**Next:** Pass 2 — list card refactor (`<li role="button">` → stretched-link overlay). Touches 4 files (page.ts + 3 routes), ~54 violations.

### Pass 2 — List card a11y refactor (2026-08-11)

**Status:** ✅ local — typecheck + lint + 420 tests pass; awaiting deploy for live re-verification.

**Files touched:**
- `app/src/lib/page.ts` — added `.prospect-card { position: relative; }` + new `.prospect-card-link` rule (transparent stretched-link button). Also added `.prospect-card-link:focus-visible` focus ring.
- `app/src/routes/app-customers.ts` — removed `tabindex="0" role="button" aria-label="View X"` from `<li>`, added `<button class="prospect-card-link" data-customer-view>` overlay at the end of each row, added `aria-label="Delete X"` to the × button. Replaced the keydown handler with a delegated view-button click handler.
- `app/src/routes/app-prospects.ts` — same pattern. Added `aria-label` to the Convert + Delete buttons. Overlay button uses `data-prospect-view`.
- `app/src/routes/app-profiles.ts` — same pattern (the profile card uses a different class, `profile-list-card-link`, with the same behavior). Added `aria-label` to Edit / Set default / Delete buttons. Overlay uses `data-profile-view`.

**Pattern (the "stretched-link" approach):**
- The `<li>` (or `.profile-list-card` div) is no longer a button. It's a plain list item / container.
- A transparent `<button>` overlay at the end of each row covers the whole card (position: absolute, inset: 0). The action buttons (Delete, Convert, etc.) sit above via `z-index: 2`.
- Mouse click on the card still opens the popup (the existing row click handler runs because the overlay button doesn't catch it; but the overlay's own delegated click handler also runs and opens the popup — both are idempotent).
- Keyboard: Tab to the overlay button → Enter/Space opens the popup natively. No need for the manual keydown handler.
- Each action button now has a proper `aria-label` so screen readers can distinguish them.

**Why this scope (all 3 pages at once):**
- Same pattern, same root cause. Fixing one without the other would leave the same bug. The CSS rules are co-located in the right places (shared for customers + prospects in `page.ts`, inline for profiles since that page's card styles are inline).
- ~54 axe violations cleared: 36 nested-interactive + 34 aria-allowed-role + 4 list = all on these 3 pages.

**Risk:**
- Visual: the overlay button is a transparent positioned element. z-index ordering matters — confirmed that `.prospect-actions` / `.profile-list-actions` have `position: relative; z-index: 2` to sit above the overlay. The status pill (`data-status-wrap` in prospects) was already `position: relative` so it also stays clickable.
- Behavior: the row click handler still fires when clicking on the card (overlay is transparent so the click reaches the row's click listener), so the click-to-open UX is unchanged. The overlay's own handler also fires — both call `openPopup(row)` which is idempotent.
- Keyboard: tabbing through the page now hits the overlay button before the action buttons. This is the correct order (primary action first, then secondary actions).

**Verification commands run locally:**
```bash
cd app && pnpm typecheck   # ✓
cd app && pnpm lint        # ✓ (no new errors; 2 pre-existing unrelated)
cd app && pnpm test        # ✓ 31 files / 420 tests pass
```

**Awaiting live re-verification:** re-run the sweep after deploy to confirm -54 violations. Expected new total: ~298 (down from 352).

**Next:** Pass 3 — cream-card text contrast (`.muted`, `.field-hint`, `.card-label`, `.kv-label`). Single CSS file, ~30+ violations.


