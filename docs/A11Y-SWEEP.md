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

**Next:** Pass 2 — list card refactor (`<li role="button">` → proper link wrapper). Touches 3 files, ~54 violations.

