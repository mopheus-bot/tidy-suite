# Dashboard widget density v1 — per-size visuals

> **Status (2026-08-23):** PROPOSED. Spec for the "empty widget when wide" gap surfaced during the drag/resize audit. Awaiting user sign-off before any code.
> **Author:** Morgan Getkin (with user sign-off pending)
> **Pairs with:** `archive/2026-08-closed-sessions/DASHBOARD-V2.md` (the v2 baseline — drag/resize shipped in `cd02355`+ on 2026-08-23) · `DESIGN.md` §6 (charting + visual language) · `app/src/lib/dashboard-render.ts` (renderers) · `app/src/lib/dashboard-widgets.ts` (data fetchers) · `app/src/routes/app-dashboard-api.ts` (`/widgets/:id/html`).
> **Brand:** Tidy / TidySuite. Not TidySuite.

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
