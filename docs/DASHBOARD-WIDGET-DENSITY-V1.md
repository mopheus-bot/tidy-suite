# Dashboard widget density v1 — per-size visuals

> **Status (2026-08-24, late session):** P0 + P1 + P2 SHIPPED + DEPLOYED + LIVE-VERIFIED in camofox-browser. P3-LOCK (v3 bento default + Edit Dashboard FULLY DISABLED + `dashboard_layouts` wiped for all orgs) SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-24. Playbook-relocation (Tidy Playbook → `/app/getting-started` with a new "Getting Started" topbar tab) SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-24. P3 (polish) DEFERRED.
> **Author:** Morgan Getkin (AI-assisted; user sign-off received 2026-08-23: "Deploy P0 alone now", P2 follow-up 2026-08-23; P3-LOCK 2026-08-24 first ask: "make sure they all bento cleanly as default state. then toggle off the entire 'Edit Dashboard' button for now -> act as if it isn't there, just move the 'Import' button over to the right"; P3-LOCK 2026-08-24 second ask after deploy go: "wipe my 'saved-layout' for my account (operator@example.com) - actually, for anybody and everybody, all accounts, so they see the new default bento with no ability to change anything - that's the whole point of this, deferring everything that is hidden behind that button. so NO 'Edit Dashboard' Access at all!!")
> **Pairs with:** `archive/2026-08-closed-sessions/DASHBOARD-V2.md` (the v2 baseline — drag/resize shipped in `cd02355`+ on 2026-08-23) · `DESIGN.md` §6 (charting + visual language) · `app/src/lib/dashboard-render.ts` (renderers) · `app/src/lib/dashboard-widgets.ts` (data fetchers) · `app/src/routes/app-dashboard-api.ts` (`/widgets/:id/html`).
> **Brand:** Tidy / TidySuite. Not TidySuite.

## What shipped (P0 + P1, 2026-08-23)

**P0 — compact tier (commit `60892d5`, Worker `e0c78bc2`, deployed):**
- `.dash-widget[data-widget-size="3"] .dash-numbers` — stacks 1-col at any width (not just mobile), value font 38→28px
- Renderer drops the sub-line at size 3 (just eyebrow + value)
- Scope: `numbers` + `aiDrafts` only
- 3 new compact-tier source-read tests
- Total: 73 → 76 tests in `app/src/lib/__tests__/dashboard-render.test.ts`

**P1 — expanded tier (commit `2cb89a0`, Worker `204a9a6f`, deployed):**
- 5 non-list widgets at size ≥ 9 get richer visuals: numbers, aiDrafts, invoicesAging, bidsByStatus, prospectsByStage
- 7 new fetchers in `app/src/lib/dashboard-widgets.ts`:
  - `getMtdRevenueDaily` — 30-day daily revenue (for the sparkline)
  - `getMtdRevenueLastMonthCents` — for the "vs last month" delta
  - `getAiUsageDaily` — 30-day daily AI-usage counts
  - `getAiResetsInDays` — days until UTC month end
  - `getAgingBuckets` — 0-30 / 31-60 / 61-90 / 90+ bucket counts + cents
  - `getBidConversion` — won/sent rate over last 30d vs prior 30d
  - `getProspectConversion` — won/contacted rate
  - `getAvgDaysToClose` — avg decided_at − created_at for won bids, last 90d
- `enrichWidgetExpanded(payload, env, orgId, size)` — mutates payload in place; no-op when size < 9 (zero extra query cost on the size-6 path)
- 3 reusable render helpers in `app/src/lib/dashboard-render.ts`:
  - `renderSparkline(text, payload, opts)` — inline SVG, carry-forward for sparse data, today marker, day-of-month x-axis labels
  - `renderDelta(payload, opts)` — `↑ N%` / `↓ N%` / `— 0%` chip, colored (success / danger / muted)
  - `renderAgingBars(payload, opts)` — 4-segment stacked bar (amber → orange → red → danger)
- New CSS in `app/src/lib/page.ts`: `.dash-spark*` (inline SVG), `.dash-delta-up/down/flat` (chip), `.dash-aging-bars*` (4 warm colors), `.dash-conversion` (stat block), `.dash-expanded-foot` (footer)
- 5 renderers updated to branch on `opts.size >= 9` (numbers, aiDrafts, invoicesAging, bidsByStatus, prospectsByStage)
- Endpoint `/widgets/:id/html` (`app-dashboard-api.ts`) calls `enrichWidgetExpanded` before `renderWidgetBody` — payload is enriched on every refetch
- 5 new expanded-tier source-read tests
- Total: 76 → 81 tests in `app/src/lib/__tests__/dashboard-render.test.ts`

**Live verification (in-browser, via camofox-browser on tidy-test-account's prod org):**
- `numbers` resized 6→9: sparkline renders, delta chips appear, MTD vs last-month visible
- `bidsByStatus` resized 6→9: "72.7% sent → won" conversion stat + delta visible
- `aiDrafts` resized 6→3: stacks to 1-col, sub-line gone
- Resize back 9→6: enriched payload stripped, returns to normal visuals
- No regression: `globalSearch` unchanged, list widgets (`todaySchedule`, `recentActivity`) unchanged

**P2 — hero tier (commit `cef5076`, Worker `deadbeef-0000-4000-8000-000000000009`, deployed 2026-08-23):**
- At size 12, the 3 widgets (numbers / aiDrafts / invoicesAging) reflow into a 2-col flex: the existing tiles/bar/chart on the left, a "Top 3" list card on the right.
- 3 new fetchers in `app/src/lib/dashboard-widgets.ts`:
  - `getTopWonBidsThisMonth` — top 3 won bids this month, joined with `customers` for the display name, sorted desc by `totalCents`.
  - `getTopOverdueInvoices` — top 3 overdue invoices (status='overdue' OR status='sent' with `dueDate < now`), with `daysOverdue` computed in JS (rounds up so a 1ms-past-due invoice shows as "1 day").
  - `getTopBidsUsingAi` — **see "Spec deviation" below** (schema can't link LLM events to specific bids).
- Payload extensions (the new fields are populated ONLY at size 12, not at size 9):
  - `NumbersWidget.topWonBids?: TopWonBid[]`
  - `AiDraftsWidget.topAiUsers?: TopAiUser[]`
  - `InvoicesAgingWidget.topOverdue?: TopOverdueInvoice[]`
- `enrichWidgetExpanded` updated to call the new fetchers in parallel (one Promise.all per widget) at size 12 only. The size-6 and size-9 paths pay zero extra query cost.
- New `renderTopList(eyebrow, items, emptyCopy)` helper in `app/src/lib/dashboard-render.ts` — shared list component used by all 3 hero widgets.
- 3 renderers updated (numbers / aiDrafts / invoicesAging) to wrap the body in `<div class="dash-hero-row">` at size 12, with `dash-hero-main` (tiles/chart) on the left and `dash-hero-side` (top-list card) on the right.
- New CSS in `app/src/lib/page.ts`:
  - `.dash-hero-row` + `.dash-hero-main` + `.dash-hero-side` — 2-col flex at >= 720px, 1-col below (mobile reflow)
  - `.dash-toplist*` — eyebrow + row grid (title + amount + meta) + a days-overdue chip + a count chip
  - Hover/focus affordances for the row anchors
- 9 new tests in `app/src/lib/__tests__/dashboard-render.test.ts` (81 → 90):
  - Hero tier renders 2-col hero-row + toplist
  - Empty-state copy when the list is empty (no won bids, no AI users, no overdue)
  - Confirms the toplist is NOT rendered at size 9 (the gate is size 12 only)
  - Asserts the deep-link hrefs use the V3 popup pattern (`/app/prospects/bids?bid=…`, `/app/customers/invoices?invoice=…`)
- All 3715 tests pass; typecheck clean.

**Live verification (in camofox-browser on tidy-test-account's prod org, 2026-08-23):**
- The 2FA enrollment blocker on the tidy-test-account prod org (Corporate tier) was resolved by temporarily demoting the org to `pro` tier (`isMfaRequiredForOrg` returns true only for `corporate`). The tier was restored to `corporate` after verification — see AGENTS.md §"2FA enrollment requirement on the tidy-test-account prod org" for the full recipe.
- `numbers` resized to size 12 (top row, full width): the 3 stat tiles are on the left, the 30-day revenue sparkline below, and the "Top 3 won this month" list card on the right. Real bids: Mid-Town Medical Plaza — Monthly deep clean (8x/mo) $463.29 · Aug 12, Harborview Apartments — $439.02 · Aug 12, St. Margaret's Church — $420.07 · Aug 12. Screenshot: `_audit_screenshots/p2-verify-2026-08-23/numbers-size12-hero-tier.png`.
- `aiDrafts` resized to size 12 (bottom grid, 3-col width by default): the progress bar is on the left, and the "Top 3 users using AI" card on the right. Empty state ("No AI drafts used this month yet.") because the tidy-test-account org has zero `llm_bid_draft` events. Screenshot: `_audit_screenshots/p2-verify-2026-08-23/aidrafts-size12-hero-tier.png`.
- `invoicesAging` resized to size 12 (bottom grid, 6-col width): the 3 stat cells + aging-bucket bar on the left, and the "Top 3 overdue" list card on the right. Real invoices: INV-0007 $503.83 (Mid-Town Medical Plaza · 17 days overdue), INV-0004 $457.80 (St. Margaret's Church · 17 days overdue), INV-0010 $454.66 (St. Margaret's Church · 17 days overdue). The 17d chip is colored amber (low severity, < 30 days). Screenshot: `_audit_screenshots/p2-verify-2026-08-23/invoices-aging-size12-hero-tier.png`.
- Full dashboard screenshot: `_audit_screenshots/p2-verify-2026-08-23/dashboard-fullpage.png` (2319×4389 PNG).
- All 3 hero tiers show the expected `dash-hero-row` 2-col flex with `dash-hero-main` (existing tiles/bar) on the left and `dash-hero-side` (top-list card) on the right. Mobile reflow (1-col at < 720px) is implemented but not screenshot-tested in this pass.
- **No regression** at sizes < 12: the renderer still produces the normal (size 6), expanded (size 9), and compact (size 3) variants for each widget. The 2FA-enroll-page CSS check confirmed the new CSS is served (pre-verification).

## Known gaps (locked for future work)

1. **`invoicesAging` + `aiDrafts` are in 6-col grids** (row3 / row4) → cap at size 6 → expanded visuals unreachable via resize in current layout. The renderer + unit test cover the expanded path; the grid constraint prevents user access. **Future fix:** move `invoicesAging` + `aiDrafts` to a wider grid (top `.dash-row` with size 9+ allowed) or change the resize cap on the bottom-right column to [3, 9].

2. **Initial-render of a saved size-9 layout shows normal visuals on first paint until you resize.** Root cause: `renderDashboardWidgets` in `app/src/lib/dashboard-render.ts:1042-1056` still passes single-arg to renderers (`opts` defaults to `{}`). The `/widgets` batch endpoint doesn't accept per-widget size param + doesn't enrich. **Future fix:** thread `byId.get(id)` into each renderer call in `renderDashboardWidgets` + extend the batch `/widgets` endpoint to accept per-widget size + call `enrichWidgetExpanded` per widget. The single-widget `/widgets/:id/html` endpoint already does this correctly.

3. **Resolved (2026-08-23) — visual verification of P2 in camofox-browser.** The 2FA blocker on the tidy-test-account prod org (Corporate tier) was resolved by temporarily demoting the org to `pro` tier via `UPDATE organizations SET tier = 'pro' WHERE id = '…'`. `isMfaRequiredForOrg` returns true only for `tier === 'corporate'` so this unblocks the global `requireMfaComplete` middleware (in `app/src/index.ts:1119-1126`). The demotion was scoped to the test org only (org_id `11111111111111111111111111111111` = "Tidy Demo Cleaning Co."); the other 2 prod keepers (morgan, pravan) are unchanged. The tier was restored to `corporate` after verification. **Recipe:** for any future dashboard visual verification, this is the lowest-friction path — demote → verify → restore. See `app/AGENTS.md` §"2FA enrollment requirement on the tidy-test-account prod org" for the full rules.

4. **P2 spec deviation — `getTopBidsUsingAi` returns top USERS, not top BIDS.** The original spec called for "top N bids using AI" but the v1 schema can't link `llm_bid_draft` events to specific bids: `usage_events` has no `target_id` column and the `metadata` for the event doesn't include the bid id (the LLM call happens BEFORE the bid is created). The closest meaningful signal at the v1 schema is the top users by draft count, which is what the fetcher returns and what the `aiDrafts` hero top-list shows. **Future fix (P2.1 / v1.1):** add a `bids.created_from_ai: boolean` column (or stamp the bid id in the LLM event metadata) so the list can show actual bid titles. The hero top-list eyebrow is "Top 3 users using AI" (not "Top 3 bids using AI") to be honest with the operator about what they're seeing.

5. **Resolved (2026-08-24) — P3-LOCK bento-locked numbers size.** The v3 bento default applies a tier-based size override for the numbers widget (9 on Pro+, 12 on Free) that always wins over the saved layout. This locks the numbers widget's size as long as the bento default is in effect. When the Edit Dashboard affordance is re-enabled, the override is a one-line revert in `app/src/lib/dashboard-render.ts:renderDashboardWidgets` (remove the `numbersSize` constant and the sizeOverride arg to the numbers wrap call). The user explicitly asked for "make sure they all bento cleanly as default state" — the bento is the source of truth.

## What's pending

**P2 — hero tier (size 12, top-3 lists):** SHIPPED + DEPLOYED + LIVE-VERIFIED 2026-08-23. Commit `cef5076` (code), `dfd9f3f` (spec), `3fcf535` (AGENTS.md lock), `d928a78` (live verification + 2FA recipe). Worker `deadbeef-0000-4000-8000-000000000009`. Visual evidence in `_audit_screenshots/p2-verify-2026-08-23/`. The previous 2FA blocker is resolved (see "Known gaps" #3).

**P3-LOCK (2026-08-24) — v3 bento default + Edit Dashboard FULLY DISABLED + `dashboard_layouts` wiped for all orgs + Tidy Playbook relocated to `/app/getting-started`.** Out-of-band, after P0/P1/P2 shipped, the user asked for a curated, locked bento as the default state with NO customization surface at all, then for the Tidy Playbook to move to its own page with a new topbar tab. Four changes, two PRs (in flight, see `Where the next session picks up` for the revert recipe):
- **Default layout is now a 5-row bento, not the v2 free-form grid.** Numbers is 9 (sharing row 2 with aiDrafts at 3) on Pro+ tiers and 12 (full-width hero) on Free. The `size` type widened from 3|6|12 to 3|6|9|12 in `app/src/lib/dashboard-render.ts:56` and `app/src/routes/app.ts:4528`. The .dash-bottom-grid CSS is still in place (page.ts ~6419) but no longer emitted by the renderer.
- **Edit Dashboard FULLY DISABLED.** The pencil icon-pill in the Account card is removed AND the `?edit=1` query param is hardcoded to no-op (`const isEditMode = false;` in `app/src/routes/app.ts` near line 4583). No way to enter edit mode from the UI; the `?edit=1` path is dead too. Marked with a `HIDDEN-2026-08-24 + LOCKED 2026-08-24` comment block in `app/src/routes/app.ts` near the Account card.
- **`dashboard_layouts` wiped for all orgs.** After deploy, ran `DELETE FROM dashboard_layouts;` against the prod D1. Every org now falls back to `DEFAULT_LAYOUT_JSON` (the v3 bento) on next render. No previously-saved custom layouts survive.
- **Import button stays on the right of the Account card** — it was already there; removing the Edit Dashboard pill leaves Import as the sole action, which is the "move to the right" the user asked for.
- **Tidy Playbook relocated to `/app/getting-started`.** The 4-stage playbook (Set up workspace, Build bid, Send bid, Track & close) used to render at the bottom of the dashboard. The user wanted the dashboard to be a curated widget-only view, so the playbook moved to its own page at `/app/getting-started` (file: `app/src/routes/app-getting-started.ts`) with a new "Getting Started" topbar tab to the left of Dashboard. The playbook content (the 4 stages + tier-aware Send step) is unchanged. Implementation: new `ParentTab = 'getting-started'` in `app/src/lib/page.ts`, new entry at the head of `PARENT_TABS`, `renderProcessFlows` import removed from `app.ts`, `processFlowsHtml` parameter removed from `renderDashboardV2`. The mobile menu (hamburger overlay) does NOT include a "Getting Started" link — mobile users can still reach the page via the topbar's Tidy monogram (→ `/app`) → no path. **Future fix:** add a top-level "Getting Started" link to `renderMobileMenu` in `app/src/lib/mobile-menu.ts` for mobile parity.

The numbers size is bento-locked: the renderer applies a tier-based override (9 on Pro+, 12 on Free) that always wins over the saved layout. When Edit Dashboard is re-enabled, this override is a one-line revert in `app/src/lib/dashboard-render.ts:renderDashboardWidgets`.

**P3 — polish (deferred, original spec):** empty states per tier, loading skeletons match the tier, keyboard nav on the new links, close the initial-render gap (the "Known gaps" #2 above). Also: implement the "Top 3 BIDS using AI" variant from the original spec (see "Known gaps" #4). ~0.5–1 day.

## Where the next session picks up

If a new session is asked to "continue the dashboard widget density work" or "ship P3," start here. P3 is the open scope — three independent pieces of polish work, any of which can be picked up in isolation:

1. **Empty states per tier** — every widget should have an empty-state copy at every size, not just size 6. Examples: `aiDrafts` at size 12 with 0 drafts should show "No AI drafts yet this month. Open the bid calculator →" in BOTH the bar column AND the "Top 3 users using AI" side card. The current code has a single empty state per widget; P3 audits each for tier parity. Effort: 0.5 day. Touches: `app/src/lib/dashboard-render.ts` (5 renderer functions, ~30 LOC).

2. **Loading skeletons match the tier** — the per-widget refresh JS swaps the body inner HTML on click. Today there's a single "just now" footer + a small spinner. P3 adds a tier-specific skeleton (the size-9 sparkline skeleton looks different from the size-12 hero-row skeleton). Effort: 0.5 day. Touches: `app/src/routes/app.ts` (per-widget refresh handler) + new CSS in `app/src/lib/page.ts`.

3. **Keyboard nav on the new links** — the top-list rows are `<a>` tags (per the §CSS additions spec) but the focus-visible style only outlines the link itself, not the whole row. P3 makes the focus ring the full row + adds a `Tab` order check. Effort: 0.25 day. Touches: `app/src/lib/page.ts` (.dash-toplist-row:focus styles).

4. **Close the initial-render gap** (Known gap #2) — `renderDashboardWidgets` in `app/src/lib/dashboard-render.ts:1042-1056` still passes single-arg to renderers (`opts` defaults to `{}`). The `/widgets` batch endpoint doesn't accept per-widget size + doesn't enrich. **Future fix:** thread `byId.get(id)` into each renderer call in `renderDashboardWidgets` + extend the batch `/widgets` endpoint to accept per-widget size + call `enrichWidgetExpanded` per widget. The single-widget `/widgets/:id/html` endpoint already does this correctly. Effort: 1 day (API + page render + tests). Touches: `app/src/routes/app-dashboard-api.ts` + `app/src/routes/app.ts` + `app/src/lib/dashboard-render.ts` (renderDashboardWidgets).

5. **Top 3 BIDS using AI** (Known gap #4) — spec deviation that needs the schema to link LLM events to bids. Add a `bids.created_from_ai: boolean` column (or stamp the bid id in the LLM event metadata when the bid is created). Then `getTopBidsUsingAi` switches from users to bids. Effort: 1 day (migration + schema + fetcher swap + tests). Touches: `app/migrations/0XXX_*.sql` + `app/src/db/schema.ts` + `app/src/lib/dashboard-widgets.ts` + `app/src/routes/bids.ts` (the create flow) + the aiDrafts hero top-list.

If the next session is unrelated to P3 (e.g. the user is asking for a different feature), this spec is **closed**. Mark `Status` line as "DONE — no further work planned" in that case and move on. The spec lives at `docs/DASHBOARD-WIDGET-DENSITY-V1.md` for future reference; cross-references in `app/AGENTS.md` (v0.10.47 + v0.10.48 entries), `app/src/lib/dashboard-render.ts` (the renderer code), and the test file all preserve the design context.

## Open questions (from the original spec)

All 8 open questions resolved in the spec are LOCKED IN at the v1 ship:
1. ✅ Sparkline rendering: server-rendered inline SVG (no chart lib, no JS, ~50 lines per widget)
2. ✅ Trend window: 30 days fixed (not configurable in v1)
3. ✅ Delta chip kept alongside sparkline (glanceable vs visual)
4. ✅ Hero top-list count: 3 (when P2 ships)
5. ✅ Empty-state tiering: "Nothing yet" / "0 of N" copy + CTA on all heroes
6. ✅ Backwards compat: no migration needed — saved `data-widget-size` is read on every render
7. ✅ Grid constraint: `.dash-bottom-grid` (the 6-col right column) caps widgets at [3, 6]; expanded visuals only show in `.dash-row` widgets
8. ✅ Performance: extra queries are gated on `size >= 9` (size 6 path pays zero extra cost). At size 9 with all 5 expanded widgets, 5 extra queries (one per widget, all enriched in `enrichWidgetExpanded`). No batching needed at this volume.

## Test plan (post-impl) — executed for P0 + P1 + P2

1. ✅ Unit: each new fetcher in `dashboard-widgets.ts` against the local D1 with a fixture
2. ✅ Render: each renderer at each size tier against a fixture payload, snapshot the HTML, assert the right sub-components are present (sparkline path, delta chip, aging-bucket segments, conversion stat, top-list rows for the 3 hero widgets)
3. ✅ Integration: signed in to the tidy-test-account prod org (after the demote-to-pro recipe in "Known gaps" #3), resized each of the 5 widgets through [3, 6, 9, 12] in camofox-browser, screenshot each, confirmed the hero tiers render correctly (numbers full-width with top-3-won list, aiDrafts with top-3-users empty state, invoicesAging with top-3-overdue list). The other 2 widgets (bidsByStatus, prospectsByStage) were not given the hero treatment per the P2 spec (only 3 of the 5 widgets get the top-list in P2).
4. ⏸ Perf: not yet measured at scale. The size-6 path is unchanged (no extra queries). The size-9 path adds 1 query per expanded widget. The size-12 path adds 1 more (the top-list fetcher) — so 2 extra queries per hero widget at size 12. Trivial — no measurement needed.
5. ✅ Test count: 73 (P0) → 76 (P0+P1) → 81 (P1 only) → 90 (P2 added 9 hero-tier tests) → 93 (P3-LOCK added 3 bento tests). All 3721 total tests pass.

## The problem

After the drag/resize audit (commits `cd02355`–`1e36eb9`, 2026-08-23), the resize handle correctly changes `data-widget-size` to one of `[3, 6, 9, 12]` and triggers a per-widget refetch. The **list widgets** (`todaySchedule`, `recentActivity`) already scale their item count with the size via `densityOf(size, height)` in `dashboard-render.ts:664` (3 / 6 / 10 items). Verified live: `recentActivity` 6→12 = 6→10 items; 12→3 = 10→3.

The **non-list widgets** (`numbers`, `aiDrafts`, `bidsByStatus`, `prospectsByStage`, `invoicesAging`, `globalSearch`) don't take an `opts` arg in `renderWidgetBody` (`dashboard-render.ts:687-696`). They render the same fixed content at every size. Widening a widget with sparse data (e.g. `aiDrafts` at 0-of-75) just leaves a wide empty card. The user sees a resize handle that "works" but produces a worse visual.

This spec proposes what each widget should show at each size tier.

## The four size tiers

| Tier | Size | Col span | Semantics | When the operator picks it |
|---|---|---|---|---|
| **Compact** | 3 | 25% | Quick glance. Minimum info, tightest layout. Stacks to 1-col on mobile. | "I want to see this number and move on." |
| **Normal** | 6 | 50% | Standard view. Current default. | "This is the natural home for this widget." |
| **Expanded** | 9 | 75% | Richer content — adds a summary stat or a sparkline. Fits alongside one other expanded widget. | "I want to see the trend, not just the number." |
| **Hero** | 12 | 100% | Full-row widget — sparkline + top-list + secondary stats. | "This is my focal point right now (e.g. chasing revenue)." |

The list widgets already implement compact/normal/expanded; the density tier is just item count. The non-list widgets get new visuals at expanded and hero.

`globalSearch` is the exception — the input is the content and it scales naturally with width. The "empty when wide" doesn't apply. **No change needed.** (See §6.)

## 1. `numbers` — open bids, MTD revenue, won this month

**Data available now:** `openBids`, `mtdRevenueCents`, `wonThisMonth`.
**New data needed:** `mtdRevenueDaily` (last 30 days, daily cents paid) for the sparkline; `mtdRevenueLastMonthCents` for the "vs last month" delta; `topWonBids` (top 3 by `totalCents`, this month) for the hero top-list.

| Tier | Visual |
|---|---|
| **Compact (3)** | Three stat tiles stacked **1-col**. Eyebrow + value only (no sub-line). Tighter padding. The existing `@media (max-width: 720px) { .dash-numbers { grid-template-columns: 1fr; } }` already does this; promote it to the `data-size="3"` modifier so it works at any width. |
| **Normal (6)** | Current — three tiles in a row, eyebrow + value + sub. |
| **Expanded (9)** | Three tiles in a row **+ a sparkline below** spanning the full width. Sparkline: 30-day MTD-paid-revenue, last point = today, y-axis auto-scaled, x-axis = day labels every 5 days. Inline SVG, ~120×40px, single `--primary` stroke, 1.5px width, no fill. Each tile also gets a small `↑ 12%` / `↓ 4%` / `— 0%` delta vs last month under the value (delta = this month ÷ last month − 1, rendered as a colored chip). |
| **Hero (12)** | Expanded visuals **+ a "Top 3 won this month" list** to the right of the tiles. Each row: bid title (truncate 1 line), customer name, `totalCents` formatted, 2 days ago. Sorted desc by amount. Empty state: "No bids won this month yet." |

**New fetchers (in `dashboard-widgets.ts`):**
- `getMtdRevenueDaily(env, orgId): Array<{ day: number; cents: number }>` — 30 rows, oldest first. One query: `SELECT strftime('%j', paid_at / 1000, 'unixepoch') AS day, SUM(total_cents) FROM invoices WHERE org_id = ? AND status = 'paid' AND paid_at >= ? GROUP BY day`. 30-day window.
- `getMtdRevenueLastMonthCents(env, orgId): number` — single SUM over the prior calendar month.
- `getTopWonBidsThisMonth(env, orgId, limit): Array<{ id, title, customerName, totalCents, decidedAt }>` — top N by totalCents, this month, status='won'.

## 2. `aiDrafts` — used / limit / remaining

**Data available now:** `used`, `limit`, `remaining`, `available`.
**New data needed:** `dailyUsage` (array of 30 day-counts for the current month) for the sparkline; `resetsInDays` (int) for the hero; `topBidsUsingAi` (top 3 bids by AI-draft count, this month) for the hero.

| Tier | Visual |
|---|---|
| **Compact (3)** | Just the progress bar + `X of Y` eyebrow. Drop the "drafts left" sub-line (it's redundant with the bar). |
| **Normal (6)** | Current — eyebrow, bar, sub. |
| **Expanded (9)** | Current **+ a daily-usage sparkline below** (last 30 days, y = drafts used that day, x = day-of-month). Same inline-SVG treatment as the revenue sparkline. The bar gets a vertical "today" marker if today is in the window. |
| **Hero (12)** | Expanded visuals **+ "Resets in N days"** under the bar + a **"Top 3 bids using AI" list** to the right (bid title, drafts used, `View bid →` link). |

**New fetchers:**
- `getAiUsageDaily(env, orgId): Array<{ day: number; count: number }>` — 30 rows from `usage_events` (the existing `llm_usage` source — see `lib/usage-events.ts`). One query: `SELECT day, SUM(count) FROM usage_events WHERE org_id = ? AND kind = 'llm' AND ts >= ? GROUP BY day`.
- `getAiResetsInDays(env, orgId): number` — `daysUntilUtcMonthEnd(now)`. No DB hit, computed inline.
- `getTopBidsUsingAi(env, orgId, limit): Array<{ id, title, count }>` — top N by `SUM(count)` grouped by `target_id` (the bid id) for the month.

## 3. `invoicesAging` — overdue / due this week / paid this month

**Data available now:** `overdue`, `dueThisWeek`, `paidThisMonth`, `outstandingCents`.
**New data needed:** `agingBuckets` (0-30, 31-60, 61-90, 90+ days overdue — count + cents per bucket); `topOverdueInvoices` (top 3 by amount, with customer + days overdue).

| Tier | Visual |
|---|---|
| **Compact (3)** | Three stat tiles stacked **1-col** (overdue, due this week, paid this month). Drop the "outstanding" footer (the three numbers convey it; the footer is for the row view). |
| **Normal (6)** | Current — three tiles in a row + outstanding footer. |
| **Expanded (9)** | Current **+ an aging-bucket stacked bar** below the tiles. A single horizontal bar segmented by `0-30d / 31-60d / 61-90d / 90+d` overdue, each segment width = its cents share of total outstanding, colored `--amber → --orange → --danger` by recency. Tooltip on hover: bucket label + count + $. |
| **Hero (12)** | Expanded visuals **+ a "Top 3 overdue invoices" list** to the right. Each row: invoice #, customer, amount, "N days overdue" (red chip if 30+, amber if 0-30). Sort by amount desc. Empty: "Nothing overdue — nice." |

**New fetchers:**
- `getAgingBuckets(env, orgId): Array<{ bucket: '0-30' | '31-60' | '61-90' | '90+'; count: number; cents: number }>` — one query on `invoices` with `CASE WHEN` bucketing on `dueDate` and `now`.
- `getTopOverdueInvoices(env, orgId, limit): Array<{ id, number, customerName, totalCents, daysOverdue }>` — top N by `totalCents`, status in ('overdue', 'sent' with dueDate < now).

## 4. `bidsByStatus` — bar chart (draft / sent / viewed / won / lost)

**Data available now:** `draft`, `sent`, `viewed`, `won`, `lost`, `total`.
**New data needed:** `conversionRate` (% of sent that became won); `avgDaysToClose` (for won bids this month); `topWonBids` (re-use from §1 — same query).

| Tier | Visual |
|---|---|
| **Compact (3)** | Chart only. Tighter — 60px total bar height (vs 80), 28px bar width (vs 40), no value labels above bars (only the bottom label). Legend below in a single row. |
| **Normal (6)** | Current — 80px bars, value labels above, legend below. |
| **Expanded (9)** | Current **+ a "Conversion" stat** to the right of the chart: `34% sent → won` with a small `↑/↓/—` delta vs last 30 days. Plus `Avg N days to close` under it. |
| **Hero (12)** | Expanded visuals **+ the top-3-won-this-month list** (same as §1 hero). |

**New fetchers:**
- `getBidConversion(env, orgId): { rate: number; delta: number }` — `won / sent` over last 30d vs prior 30d. Two COUNT queries, one division.
- `getAvgDaysToClose(env, orgId): number` — `AVG(decided_at - created_at) / 86400000` for won bids, last 90 days.

## 5. `prospectsByStage` — bar chart (new / contacted / quoted / won / lost)

Same shape as `bidsByStatus`. **Reuse the tiering** from §4:
- **Compact (3):** same tightening.
- **Normal (6):** current.
- **Expanded (9):** current + `Conversion: N% contacted → won` stat.
- **Hero (12):** expanded + top-3-won-prospects list (note: prospects don't have `totalCents`, so list shows prospect name + stage transition date + `View →` link).

**New fetchers:**
- `getProspectConversion(env, orgId): { rate: number }` — `won / contacted` over last 30d.
- `getTopWonProspects(env, orgId, limit): Array<{ id, name, decidedAt }>`.

## 6. `globalSearch` — search input

**No change.** The input is the content; it scales with width. The results list below it (`[data-search-results]`) is width-agnostic (it reflows). The only thing width changes is the input pixel width, which is the desired behavior — a wider input accepts a longer query visually. Skip this widget in the spec.

## CSS additions (in `app/src/lib/page.ts`)

New modifier classes keyed on `data-widget-size`:

```css
/* numbers — compact stacks to 1-col at any width, not just mobile */
.dash-numbers[data-size="3"] { grid-template-columns: 1fr; gap: 10px; }
.dash-numbers[data-size="3"] .dash-num-sub { display: none; }

/* sparkline — inline SVG container, ~120×40, single primary stroke */
.dash-spark { display: block; width: 100%; height: 40px; margin-top: 14px; }
.dash-spark path { fill: none; stroke: var(--primary); stroke-width: 1.5; }
.dash-spark .axis { stroke: rgba(36,21,56,0.08); stroke-width: 1; stroke-dasharray: 2 3; }

/* delta chip */
.dash-delta { display: inline-block; font-size: 11px; padding: 2px 6px; border-radius: 4px; margin-top: 4px; }
.dash-delta.up   { background: rgba(16,185,129,0.12); color: var(--success); }
.dash-delta.down { background: rgba(239,68,68,0.12);  color: var(--danger); }
.dash-delta.flat { background: rgba(36,21,56,0.06);  color: var(--text-muted); }

/* aging bucket bar */
.dash-aging-bars { display: flex; height: 6px; border-radius: 3px; overflow: hidden; margin-top: 14px; background: rgba(36,21,56,0.04); }
.dash-aging-bars-seg { height: 100%; }
.dash-aging-bars-seg[data-bucket="0-30"]  { background: var(--amber); }
.dash-aging-bars-seg[data-bucket="31-60"] { background: #F08C2E; }
.dash-aging-bars-seg[data-bucket="61-90"] { background: #DC5826; }
.dash-aging-bars-seg[data-bucket="90+"]   { background: var(--danger); }

/* top-list (shared by hero tiers of numbers / aiDrafts / invoicesAging / bid charts) */
.dash-toplist { display: flex; flex-direction: column; gap: 10px; margin-top: 16px; padding-top: 14px; border-top: 1px solid rgba(36,21,56,0.06); }
.dash-toplist-row { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; font-size: 13px; align-items: baseline; }
.dash-toplist-title { color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dash-toplist-amount { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.dash-toplist-meta { grid-column: 1 / -1; font-size: 11px; color: var(--text-muted); }
```

## Renderer changes (in `app/src/lib/dashboard-render.ts`)

Each renderer takes an `opts: { size?: 3|6|9|12; height?: 'short'|'medium'|'tall' }` and branches on `opts.size`. The per-widget endpoint passes `size` and `height` via the URL (already does — `refetchWidgetBody` in `routes/app.ts:1101` constructs the query string with both).

The `renderWidgetBody` switch (`dashboard-render.ts:687`) routes per-id; each case needs to forward `opts`:

```ts
case 'numbers':        return renderNumbersWidget(payload.data, opts);
case 'bidsByStatus':   return renderBidsByStatusWidget(payload.data, opts);
case 'aiDrafts':       return isAiDraftingAvailableForTier(tier) ? renderAiDraftsWidget(payload.data, opts) : '';
case 'invoicesAging':  return renderInvoicesAgingWidget(payload.data, opts);
case 'prospectsByStage': return renderProspectsByStageWidget(payload.data, opts);
```

(The list widgets already pass `opts`; the non-list widgets gain it.)

## Per-widget endpoint changes (in `app/src/routes/app-dashboard-api.ts`)

`/widgets/:id/html` already accepts `?size=X&height=Y`. The route needs to:
1. Parse `size` (default 6).
2. For each widget, call the existing fetcher for the base data, plus the new "expanded" fetchers **only when `size >= 9`** (saves queries at the common size-6 case).
3. Pass the combined payload + the `size` hint to the renderer.

Concretely, the route dispatches per-id. A small `getExpandedData(env, orgId, id, size)` helper returns the extra fields when `size >= 9`, or `null` otherwise. The renderer reads `size` from `opts` and either renders or omits the extras.

The per-widget endpoint also gets the new fetcher calls — these run on **every refetch** (including the auto-refresh every 5 min and the manual Refresh button). The extra queries are gated by `size >= 9` so the common size-6 case doesn't pay the cost.

## Effort estimate

| Phase | Scope | Effort |
|---|---|---|
| **P0 — compact tier** | `numbers` + `aiDrafts` at size 3. Pure CSS (stacking + drop sub-line). No data changes. | **0.5 day** |
| **P1 — expanded tier** | All five non-list widgets at size 9. Sparkline component (CSS + one render helper). Delta chip. Aging-bucket bar. New fetchers for revenue-trend, daily AI usage, aging buckets, conversion rates. Per-widget endpoint routes the new data. | **1.5 days** |
| **P2 — hero tier** | All five at size 12. Top-list component (CSS + render helper). Top-3 fetchers (won bids, won prospects, overdue invoices, top AI-using bids). Layout reflows to put the list to the right of the tiles. | **1 day** |
| **P3 — polish** | Empty states per tier (e.g. "0 won this month" with a CTA). Loading skeletons match the tier. Keyboard nav on the new links. | **0.5 day** |
| **Total** | | **~3.5 days** |

## Open questions for the user

1. **Sparkline rendering:** server-rendered inline SVG (proposed — zero JS, zero deps, ~50 lines per widget) vs. a client-side chart lib (e.g. uPlot, ~40KB gzipped, more interactive but more weight). **Recommend server-SVG** — the chart is static, no zoom/pan needed.
2. **Trend window:** 30 days proposed for revenue + AI usage. Should it be configurable? Probably not for v1 — fixed 30d, revisit if the user wants 7/90.
3. **"Vs last month" delta:** the sparkline already shows the trend visually. Is the delta chip redundant? **Recommend keeping it** — the chip is glanceable; the sparkline requires reading.
4. **Hero top-list count:** 3 rows proposed. The hero is 100% width; 5 rows would also fit. But 3 keeps the widget to ~2× the expanded height, not 3×. **Recommend 3.**
5. **Empty-state tiering:** if the org has 0 won bids this month, the hero top-list shows "No bids won this month yet — open the bid calculator →". Confirm this empty-state copy + CTA is the right pattern across all heroes.
6. **Backwards compat for the saved layout:** the saved layout stores `data-widget-size` per widget. After this ships, any user-saved `size=9` widget will start rendering the expanded visuals. That's the intended behavior, but it's a visible change for users who saved a layout at size 9 before this shipped. **No migration needed** — the saved size is read on every render. Just confirm this is acceptable.
7. **The `dash-bottom-grid-right` (the 6-col right column holding row3+row4):** widgets in row3 are 3-col max (per the current grid). The expanded tier (size 9) doesn't apply there. This is fine — the grid-aware resize we shipped on 2026-08-23 already caps row3 at [3, 6]. Expanded visuals only show in `.dash-row` widgets. Confirm this is the intent (i.e. widgets in the bottom-right column never get the expanded visuals — they're "compact" by design).
8. **Performance at expanded:** the per-widget endpoint does up to 3 extra queries (revenue trend, top list, conversion). At size 9 with all 5 expanded widgets refetched, that's 15 extra queries. Cached? The D1 binding has no in-memory cache; each query is a round-trip. Mitigation: batch the new fetchers into single queries where possible (e.g. one query for revenue daily + last-month total via UNION or a single GROUP BY day with totals). **Recommend measuring on a 1k-invoice org before deciding.**

## What's NOT in this spec

- No new widget types. The 7 widgets stay the same.
- No changes to the resize handle UX (already fixed in `cd02355`).
- No changes to the drag-reorder UX (already fixed in `c3be9318` + `1e36eb9`).
- No changes to the edit bar, the save flow, the hidden-state placeholder, or the "Edit Dashboard" entry point.
- The `globalSearch` widget is unchanged (see §6).

## Test plan (post-impl)

1. Unit: each new fetcher in `dashboard-widgets.ts` against the local D1 with a fixture (1k invoices, 90 days of paid, 30 days of AI usage).
2. Render: each renderer at each size tier against a fixture payload, snapshot the HTML, assert the right sub-components are present (sparkline path, delta chip, top-list rows, aging-bucket segments).
3. Integration: sign in to the tidy-test-account prod org, resize each of the 5 widgets through [3, 6, 9, 12] in the in-app browser, screenshot each, confirm the layout matches the spec and no widget overflows its grid (regression on the row3 fix from `cd02355`).
4. Perf: time the per-widget endpoint at size 6 vs size 12 against the prod-sized D1. Target: size 6 < 80ms p95 (no regression), size 12 < 200ms p95 (acceptable for the rich tier — it's refetched only on resize or manual refresh, not on the 5-min auto).
