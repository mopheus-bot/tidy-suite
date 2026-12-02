# Dashboard v2 — the TidySuite "home" experience

> **Status (2026-08-13):** SHIPPED. PR 1-4 + PR 5 (Dashboard refresh 2026-08-12) all live. v2 (drag-and-drop) + v3 (per-user override) deferred.
> **Author:** Morgan Getkin (AI-assisted; AI-assisted)
> **Pairs with:** `PRODUCT.md` §4 (v2 feature inventory) · `DESIGN.md` §6.1 (tiering) · `PRICING-V2.md` (tier mechanics — now archived stub)
> **Brand:** Tidy / TidySuite. Not TidySuite. TidySuite branding is for the dev's own surfaces (tidyhq.app, demo.tidyhq.app) — the dashboard is the product the user logs into.
> **Assumes:** solo dev, D1/R2/Workers stack unchanged.

## Ship status

| PR | Scope | Status | Deployed | Worker version |
|---|---|---|---|---|
| **PR 1** | Data layer (6 fetch functions + 3 endpoints + migration 0027) | Shipped | 2026-08-11 | `a7492b57` |
| **PR 2** | 7 widget renderers + 2-row grid layout + visual language CSS + tests | Shipped | 2026-08-11 | `9239fc65` |
| **PR 3** | Feature cards row (11) + process flows row (3) + tier-aware step rendering | Shipped | 2026-08-11 | `08ded2a0` |
| **PR 3.1** | Polish: button text contrast (cream `--on-primary`) + bar chart SVG headroom | Shipped | 2026-08-11 | `08ded2a0` |
| **PR 3.2** | Polish: button system — single `.dash-btn` base + variants | Shipped | 2026-08-11 | `471d86d` |
| **PR 4a** | Real per-widget partial refresh — `GET /widgets/:id/html` returns body-only HTML | Shipped | 2026-08-11 | `12cb1f2` |
| **PR 4b** | "Edit Dashboard" mode — owner/admin only. `?edit=1` + `PUT /api/dashboard/layout` | Shipped | 2026-08-11 | `eab99ee` |
| **PR 4 polish** | Hidden-state placeholder, inline save error, unsaved-changes guard, layout pre-populated | Shipped | 2026-08-11 | `dd1c37b` |
| **PR 4 deploy** | bfcache-bust every state-changing nav + delegated click handler + `purge-cache.mjs` graceful degradation | Shipped | 2026-08-11 | `a1959fb` + `6839511` + `6969905` |
| **PR 5** | Dashboard refresh 2026-08-12 — Account card redesign, 11 feature cards killed (app footer is the sole "Jump to a list" surface), process-flow icon-circles, lavender-pill button style, pencil icon upgrade, `lib/org-picker.ts` | Shipped | 2026-08-12 | `0ca4aef` + `8b8be6f` |
| **v2** | Drag-and-drop widget reordering (GridStack.js) | **Deferred** | — | — |
| **v3** | Per-user override on top of org default | **Deferred** | — | — |

## The pitch in one paragraph

`/app` is a curated, hand-tuned set of data widgets that show the operator what they need the moment they log in. Not a Notion-style blank canvas. Seven widgets (numbers strip, bids by status, today's schedule, recent activity, prospects by stage, AI drafts, invoices aging) in a 12-col grid, plus a row of process-flow cards that walk the operator through the next right thing to do. The "Jump to a list" surface is the app footer (11 pill buttons, mounted in `renderShell` on every signed-in page). Drag-and-drop and per-user override are captured as v2/v3 but explicitly not v1.

## The four surfaces, top to bottom

1. **Header strip** — greeting, trial state banner, onboarding checklist. Preserved as-is.
2. **Data widget row** — seven curated widgets in a 12-column grid. The visual showcase. Each widget is self-contained: its own data fetch, its own loading skeleton, its own empty state, its own "last updated 2m ago" indicator.
3. **Process flows row** — step-by-step guide cards. Tier-aware copy. v1: "Create your next bid", "Send your first bid", "Add your team". Future flows captured but not built.
4. **App footer** — 11 rounded pill buttons (Customers · Buildings · Profiles · Prospects · Bids · Invoices · Schedule · Timesheet · Team · Pipeline · Lost). The sole "Jump to a list" surface.

The first-run org (no bids yet, or under 7 days old) sees the current module-launcher view instead of the new dashboard. The new dashboard only becomes the home after the org has ≥3 bids OR has been alive ≥7 days.

## Role gating

**Owner + admin can edit. Member is read-only.** No new role added.

The "Edit Dashboard" button (top-right of the widget row, only visible to owner/admin) toggles the dashboard into edit mode (`?edit=1`):
- Each widget gets a dashed purple border + a small × in the top-right corner.
- Clicking × sets `data-hidden="1"`; the section stays as a "Hidden — click to restore" card.
- Clicking the hidden placeholder restores it.
- A floating edit bar appears with hint copy, inline error slot, Cancel, Save.
- A `beforeunload` guard warns on accidental navigation. The named handler `beforeUnloadGuard` is `removeEventListener`-ed before Save / Cancel navigation.
- The `?b=<ts>` cache-buster is appended to every state-changing JS navigation so the browser fetches fresh HTML.

**Save flow:** PUTs `{widgets: [...], hiddenWidgets: [id]}` to `/app/api/dashboard/layout` (owner/admin only). On success, navigates to `/app?b=<ts>`. The PUT upserts into `dashboard_layouts` via Drizzle `onConflictDoUpdate` on `orgId`. The server's `validateLayoutShape` (exported for testing) rejects unknown widget ids. v1 only honors `hiddenWidgets[]` on render; the `widgets[]` array is captured for v2 (re-ordering / resizing).

## Data model — `dashboard_layouts` table

```sql
CREATE TABLE dashboard_layouts (
  org_id        TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  layout_json   TEXT NOT NULL,        -- JSON: { widgets: [{id, size, position}], hiddenWidgets: [id] }
  updated_by    TEXT REFERENCES user(id) ON DELETE SET NULL,
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  created_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
```

**Default layout** (used when the org has no row) — the v1 spec. v1 doesn't ship a layout editor for re-ordering — the `dashboard_layouts` table exists so we have a place to PUT edits in v2, but the v1 layout is fixed and server-rendered.

## v1 routes & endpoints

| Route | Method | Purpose |
|---|---|---|
| `/app` | GET | Render the new dashboard (or the existing module launcher for first-run orgs). |
| `/app` | GET `?edit=1` | Render in edit mode (owner/admin only). |
| `/app/api/dashboard/layout` | GET | Returns the org's `layout_json`. |
| `/app/api/dashboard/layout` | PUT | Updates the org's `layout_json`. Owner/admin only. |
| `/app/api/dashboard/widgets/<id>` | GET | Per-widget data fetch. Cheap. One query per widget. |
| `/app/api/dashboard/process-flows/<id>/complete` | POST | Mark a process flow as completed. |

## First-run transition (locked 2026-08-11)

The new dashboard becomes the home when the org has **≥3 bids OR has been alive ≥7 days**. Below that threshold, the existing module launcher is the home. Above it, the new dashboard takes over.

The existing onboarding checklist (4-step "Land your first bid") stays on the new dashboard for orgs that haven't completed all 4 steps. It renders below the widget row, above the process flows.

## Tier-aware flows — implementation pattern

```typescript
type Flow = {
  id: string;
  title: string;
  steps: (tier: Tier) => Step[];  // tier-aware step renderer
  visible: (org: Org) => boolean;
};
```

The "Send your first bid" flow's step 2 is the canonical example:
- Free / Solo: "Print the PDF, get it signed on paper, click **I printed and signed** when you're done."
- Pro / Business / Corporate: "Click **Send via TidySuite** — the customer gets an email with a tracked share link."

## Deferred (v2 / v3)

**v2 (capture in code, ship after v1 lands):**
- **Drag-and-drop widget reordering** via GridStack.js (~30KB, vanilla, no React dep). The `dashboard_layouts` table is the persistence target. Per-widget refresh works with GridStack because each widget is its own DOM subtree.
- **Re-orderable feature cards** — but the 11 feature cards are now dead (replaced by the app footer). v2 will repurpose the catalog or delete `lib/dashboard-feature-cards.ts`.
- **Add/remove widget from a larger catalog** (the F1-F7 catalog from the spec).
- **Per-widget "Configure"** — pick the time range for KPIs.
- **Resize handles** for widgets that support a 3-wide ↔ 6-wide ↔ 12-wide toggle.

**v3 (capture, do not design until v2 ships):**
- **Per-user override.** Each member of the org can have their own personal layout on top of the org default.
- **Tab system.** "Home / Bids / Customers / Tracking" tabs, each customizable.
- **Custom widgets.** "Build your own widget" surface — input a SQL query, pick a viz. Deferred to "if usage demands."
- **Widget marketplace.** Same as above. Defer.

## v2 polish (2026-08-12) — what landed

- Search widget: "Global search" label, focus state = 3px purple oval pill.
- Edit bar buttons: Purple-pill Save + ghost-pill Cancel + 9999px-radius refresh. "Edit dashboard" = primary pill with pencil icon.
- Remove ×: Neutral muted × in low-alpha ink bg, turns red on hover only.
- Restore placeholder: "Hidden — click to restore" with small purple dot, soft dashed border.
- Width sizes: 4 sizes `{3, 6, 9, 12}` (added 9-col). Height step interval: 60px → 80px. Per-size columns: data-attr driven, CSS flips grid columns per size.
- Charts at size 12: Activity gets a 7-day SVG sparkline; schedule gets an "Hours by crew" bar chart.
- Activity widget default: `Math.min(cap, data.items.length)` — shows ALL data when total < cap. No white space.

**No-scroll rule (locked):** the user's hard rule — "we should NEVER scroll within a widget like that. EVER. that defeats the ENTIRE purpose." Widget body sizes to content. Height variants are data-density hints passed via `?height=` to the per-widget endpoint, NOT visual constraints.

## Dashboard refresh (2026-08-12) — what landed

- **Account card:** Re-skinned to `cream-card-sm` with inline-editable org name + 2 icon-pills (Import / Edit Dashboard). Pencil icon upgraded to Heroicons `pencil-square` (32×32).
- **Org picker:** New `lib/org-picker.ts` modal org switcher with two modes — `simple` (in shell) + `rich` (on settings page).
- **App footer:** 11 pill buttons (Customers · Buildings · Profiles · Prospects · Bids · Invoices · Schedule · Timesheet · Team · Pipeline · Lost). The sole "Jump to a list" surface. The 11 feature cards are dead.
- **Lavender-pill button style:** `rgba(167, 139, 250, 0.22)` bg + `#5a2ca0` text + 9999px border-radius + inset highlight + glow lift. Applied to every primary action on the dashboard.

## Operational notes

1. **`CFUT_TOKEN` may be expired.** Same as the v1 close-out — Worker ships fine, only marketing-surface cache is stale. Regenerate the token at https://dash.cloudflare.com/profile/api-tokens (scope: `Zone:Cache:Edit` on `tidyhq.app`) and paste as `CFUT_TOKEN=...` in `app/.dev.vars`. `purge-cache.mjs` gracefully degrades on auth errors so the deploy still succeeds.
2. **`scripts/verify-dashboard-v2.cjs` is the canary.** Per the cross-agent memory rule "post-deploy: always run a non-headless browser smoke test in the same session" — `pnpm deploy` alone is NOT enough. Run the Playwright verify script after every deploy that touches a JS-heavy dashboard surface.
3. **Chromium focus-ring gotcha** (cross-agent memory rule) — when adding a new custom-styled input, add `box-shadow: none; appearance: none; -webkit-appearance: none; border-radius: 9999px;` to the base rule and `:focus { outline: none !important; box-shadow: none !important; border-color: transparent !important; }` to the focus state. Otherwise the browser draws a 5px purple rectangular ring on top of your custom ring.
4. **bfcache + beforeunload are now standardized** in the codebase. Any future state-changing JS navigation in the dashboard should follow the `bust()` + `removeEventListener('beforeunload', beforeUnloadGuard)` pattern (cross-agent memory rule).
5. **The legacy `renderDashboard` function** in `app/src/routes/app.ts` is still dead code (per the v0.9.2 transition-rule removal in `dashboard-render.ts:114`). Left untouched. Grep for callers first if you want to delete.

## Sign-off

Locked 2026-08-13:
- [x] 7-widget v1 library — all shipped.
- [x] 11 feature cards (PR 3) → killed in dashboard refresh, replaced by app footer.
- [x] 4 process flows (Setup / First Bid / Send / Add Team) — shipped (see `dashboard-process-flows.ts`).
- [x] Role gating (owner + admin can edit, member read-only) — shipped.
- [x] Transition rule (≥3 bids OR ≥7 days old) — shipped (`computeDashboardTransition`).
- [x] Tier-aware copy for "Send your first bid" step 2 — shipped.
- [x] v1 widget sizing + layout (12-col positions) — shipped with the v2 layout polish.
- [x] "Brand is TidySuite, not TidySuite" applies to all dashboard copy + visuals — confirmed.
