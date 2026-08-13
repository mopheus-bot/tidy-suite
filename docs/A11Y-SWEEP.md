# A11Y-SWEEP.md — STUB

> **ARCHIVED 2026-08-13.** 11 passes shipped 2026-08-11 → 2026-08-13.
> 352 → 0 axe violations across 34 pages × 2 viewports. **100% clean.**
> Mobile tap-targets (Pass 11) drove 248 → 9 (all WCAG 2.5.8-exempt).
> Full pass log:
> [`archive/2026-08-closed-sessions/A11Y-SWEEP.md`](./archive/2026-08-closed-sessions/A11Y-SWEEP.md).

## What this was

A 11-pass a11y sweep using axe-core 4.10.2, WCAG 2.1 AA + best-practice.
Started 2026-08-11 with 352 baseline violation nodes (2 critical, 288
serious, 26 moderate, 36 minor) and drove the count to 0 over two days.

| Pass | Date | Scope | Net effect |
|---|---|---|---|
| 1-5 | 2026-08-11 | Critical labels, list-card refactor, cream-card contrast, pricing tier cards, remaining rules (heading-order, landmark, scrollable-region, empty-table-header) | 352 → 220 |
| 6 | 2026-08-12 | `select-name` critical, color-contrast pass, heading-order, landmark | 220 → 151 |
| 7 | 2026-08-12 | Concierge real-bug fix, pricing table palette | 151 → 107 |
| 8 | 2026-08-13 | Cream-card `--paper-3` override, context-aware colors, `.compare .cell-no` | 107 → 60 |
| 9 | 2026-08-13 | `renderShell data-theme="dark"`, `.prospect-actions bg`, `.kv-label` | 60 → 33 |
| 10 | 2026-08-13 | Solid colors for axe compositing (the 3 last rules with rgba() bg) | 33 → 6 → **0** |
| 11 | 2026-08-13 | Mobile tap-targets (WCAG 2.5.5 / 2.5.8) | 248 → 9 (all exempt) |

## Key recipes captured

Three patterns that survived into the codebase as cross-project
memory (agent memory, machine-wide):

1. **`!important` is legitimate for one targeted override** — the entity-popup form-row specificity trap (0,4,1 vs 0,3,0). Captured 2026-08-11.
2. **axe-core 4.10.2 rgba() compositing quirk** — pre-composite rgba() backgrounds to solid colors so axe gets the right value. Captured 2026-08-13.
3. **bfcache-bust every state-changing nav + removeEventListener the named `beforeUnloadGuard`** — applies to any web app with a `?edit=` toggle. Captured 2026-08-11.

## Where the current state lives

- **Active a11y rules in the codebase** — `app/src/lib/page.ts` (the canonical form/button/color CSS), `app/src/routes/app.ts`, `app/public/tidy.css` (marketing). No a11y-specific doc needed; the rules are in the code.
- **Sweep script** — `_audit_sweep_2026-08-11/scripts/sweep.mjs` (gitignored; transient evidence).
- **Cross-project patterns** — `~/.morgan/agents/morgan/memory/MEMORY.md` (axe rgba quirk, bfcache recipe, `!important` use case).
- **For public/paid launch re-audit** — re-run the sweep recipe in the archive. If the count climbs back above 0, open a new pass doc.
