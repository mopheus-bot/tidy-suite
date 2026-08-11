# Dashboard v2 — the TidySuite "home" experience

> **Status:** proposal · 2026-08-11
> **Author:** Morgan Getkin (with user sign-off pending)
> **Pairs with:** `PRODUCT.md` §4 (v2 feature inventory) · `DESIGN.md` §6.1 (tiering) · `PRICING-V2.md` (tier mechanics)
> **Brand:** Tidy / TidySuite. Not TidySuite. TidySuite branding is for the dev's own surfaces (tidyhq.app, demo.tidyhq.app) — the dashboard is the product the user logs into.
> **Assumes:** solo dev, D1/R2/Workers stack unchanged, ships on top of the v1 module-launcher that lives in `app/src/routes/app.ts` today.

## The pitch in one paragraph

`/app` today is a **module launcher** — three rows of illustration cards linking to other pages (Customers, Buildings, Bids, Pipeline, etc.). It has no charts, no KPIs, no real "data on the home page." What we want next is the actual *first* real data dashboard this product has had: a curated, hand-tuned set of widgets that show the operator what they need to see the moment they log in. Not a Notion-style blank canvas. Not a "click to add widgets" empty grid. A specific arrangement of six data widgets, every one of them stylized to be the prettiest single piece of UI/UX in the product, plus a row of feature cards (title + "Add New" + "See All") for one-tap access to the most common actions, plus a row of process-flow cards that walk the operator through the next right thing to do. Drag-and-drop, per-user override, and full customization are captured as v3 but explicitly *not* v1.

## The four surfaces, top to bottom

1. **Header strip** — greeting, trial state banner, onboarding checklist (existing; preserved as-is for first-run orgs).
2. **Data widget row** — six curated widgets in a 12-column grid. The visual showcase. Each widget is self-contained: its own data fetch, its own loading skeleton, its own empty state, its own "last updated 2 min ago" indicator.
3. **Feature cards row** — 2-up grid, one card per major feature. Title in serif. "Add New" as the primary CTA (amber/purple). "See All" as the secondary (paper outline). Where a feature doesn't naturally have a single "add" form (Import, Team, Schedule), the card shape simplifies — see §Feature cards.
4. **Process flows row** — step-by-step guide cards. "Create a new bid: 1) Pick a price profile → 2) Add a building → 3) Add a customer → 4) Open the calculator." Tier-aware: a "Send your first bid" step 4 reads "Mark as sent" on Pro/Corporate and "I printed and signed" on Free.

The first-run org (no bids yet, or under 7 days old) sees the current module-launcher view instead of the new dashboard. The new dashboard only becomes the home after the org has ≥3 bids OR has been alive ≥7 days. Below that threshold, the friendly first-impression wins. After that, the operator gets the data-first view.

## Surfaces in detail

### Header strip (preserved)

Keep what exists. The greeting + trial banner + onboarding checklist (the 4-step "Land your first bid" widget from `app.ts:485-501`) are good. The 4-step checklist still serves its purpose. The trial banner gets a bug fix as part of this work (see §Known issues fixed alongside). After the new dashboard below renders, the checklist auto-collapses for orgs that have completed all 4 steps, and the banner only shows for `isActive` trials.

### Data widget row — the visual showcase

Six widgets. Hand-tuned layout. Every one styled to be the prettiest single piece of UI/UX in the product — generous spacing, strong type hierarchy, soft shadow + brand purple/amber accents, micro-interactions, skeleton + empty states. These ARE the dashboard's selling point. If a new visitor lands on `/app` and isn't immediately charmed, this row is what they see.

| # | Widget | Tier-gate | Data contract | Size (12-col) |
|---|---|---|---|---|
| 1 | **Numbers strip** — three KPIs in a row: Open bids · MTD revenue · Won this month | All | `getOpenBidCount(orgId)` · `getMtdRevenueCents(orgId)` · `getWonThisMonthCount(orgId)` | 12-wide, 3 KPIs inside |
| 2 | **Bids by status** — bar chart of bids grouped by status (draft / sent / viewed / won / lost) | All | `getBidsByStatus(orgId)` | 6-wide |
| 3 | **Today's schedule** — list of schedule entries due today (across all crews) | All | `getTodaySchedule(orgId)` (joins schedule_entries + crew users) | 6-wide |
| 4 | **Recent activity** — last 10 events across bids / invoices / customers (combined) | All | `getRecentActivity(orgId, limit=10)` | 6-wide |
| 5 | **AI drafts used this month** — progress bar against the tier cap (75 for Pro, 500 for Corporate, hidden otherwise) | **Pro+ only** | `getLlmUsageThisMonth(env, orgId, tier)` from `src/lib/usage-events.ts:200` | 6-wide |
| 6 | **Invoices aging** — 3 buckets: Overdue · Due this week · Paid this month | All | `getInvoicesAging(orgId)` | 6-wide |

**Layout** — the 12-col grid:
- Row A (one row, ~120px tall): widget 1 (numbers strip) spans 12 columns.
- Row B (~280px tall): widget 2 (bids by status) spans 6 left · widget 3 (today's schedule) spans 6 right.
- Row C (~280px tall): widget 4 (recent activity) spans 6 left · widget 5 (AI drafts, Pro+ only) spans 3 + widget 6 (invoices aging) spans 3 right. If Pro+ is hidden, widget 4 takes 6 and widget 6 takes 6.
- Mobile: every widget collapses to full-width. Widget 1 stays at the top; the rest stack.

**Widget visual language (v1 spec — this is the pretty part):**
- 14-16px padding, 12-14px border-radius, paper background, soft 36px purple-shine shadow matching the existing onboarding card style.
- Header: `eyebrow` text in JetBrains Mono 10px (uppercase, letter-spacing 0.16em, amber color) + title in Fraunces 18px (serif, weight 500).
- Body: tabular numerics for KPIs (JetBrains Mono 13px, weight 600); data viz in a constrained 4-color brand palette (purple primary, amber secondary, success green, danger red).
- Loading: skeleton blocks (3px tall, 8% black background, 200ms ease shimmer) where the data will land. Skeleton is a server-rendered fallback AND a client-side after-fetch re-render.
- Empty: "No data yet — <action> →" with the action linking to the right page. Always show a path forward, never a dead-end "Nothing here."
- Hover: 1px translateY lift, shadow softens (matching the existing pipeline-card hover).
- Per-widget refresh: each widget has a small "Updated 2m ago · Refresh" affordance in the bottom-right. Clicking re-fetches just that widget, not the whole page.

### Feature cards row — "Add New" and "See All" within reach

2-up grid on desktop, 1-up on mobile. One card per major feature. Card shape:

```
┌────────────────────────────┐
│  Customers                 │  ← title (Fraunces serif, 22px)
│  47 active · 12 prospects  │  ← sub-stat (paper-2, 13px, optional)
│                            │
│  [+ Add New]   [See All →] │  ← buttons
└────────────────────────────┘
```

| Feature | "Add New" target | "See All" target | Sub-stat |
|---|---|---|---|
| Customers | `/app/customers/new` | `/app/customers` | `count(customers) active` |
| Buildings | `/app/buildings/new` | `/app/buildings` | `count(buildings) total` |
| Price Profiles | `/app/profiles/new` | `/app/profiles` | `count(profiles) total` |
| Prospects | `/app/prospects/new` | `/app/prospects` | `count(prospects) by stage` |
| Bids | `/app/bids/new` | `/app/bids` | `count(bids) this month` |
| Invoices | `/app/invoices/new` | `/app/invoices` | `count(invoices) outstanding` |
| Schedule | `/app/schedule/new` | `/app/schedule` | `count(schedule) today` |
| Timesheet | `/app/crew` (clock-in) | `/app/crew` | (not a separate list) |
| Team | `/app/team/invite` | `/app/team` | `count(members)` |
| Pipeline | (kanban view IS the home for this feature) | `/app/pipeline` | `count(bids) by status` |
| Lost | (no add — derived from bids) | `/app/lost-bids` | `count(lost) reopenable` |

**Which features get a card?** I want a curated set — every page in `/app/*` that has a real list-and-create flow. The exceptions, where a "feature card" doesn't fit:
- **Import** — no list, no "add new," it's a one-shot action. Skip. Keep it in the topbar (it already is, sort of — actually no, the current topbar doesn't have it. Decision: add a small "Import CSV" link in the topbar utility area, or surface it on the Customers feature card as a tertiary action: "Import many at once →").
- **Billing** — it's the tier management page, not a feature with a list. Skip. It's already in the topbar.
- **Org Settings / Profile** — settings, not a feature. Skip. Topbar.
- **Concierge** — also a topbar item, not a feature with a list. Skip.
- **Sign out** — obviously skip.

The 11 cards above (Customers, Buildings, Price Profiles, Prospects, Bids, Invoices, Schedule, Timesheet, Team, Pipeline, Lost) are the v1 list. Order: by what the operator needs *today*. Most-used first (Customers, Bids), specialized later (Timesheet, Lost).

### Process flows row — "what do I do next"

Step-by-step guide cards. One card per workflow. The card is a horizontal stepper with numbered nodes and arrows between. A primary CTA at the end: "Start →" (or "Restart" if previously started). A "Dismiss" or "Mark complete" affordance for users who've already done it.

**Tier-aware copy** — the same flow card renders different step-4 (or other) copy based on `tier`. This is critical because the "sent" event on Free tier is "I printed and signed" not "Sent via TidySuite." Same pattern as the existing onboarding checklist (`app.ts:485-501`).

**v1 flow catalog (3 flows):**

1. **Create your next bid** (4 steps) — always available.
   - 1) Pick a price profile — `/app/profiles`
   - 2) Add a building — `/app/buildings/new`
   - 3) Add a customer — `/app/customers/new`
   - 4) Open the calculator — `/app/bids/new`
   - Visible when: org has <10 bids, OR last bid was >7 days ago. Otherwise collapsed.

2. **Send your first bid** (3 steps) — gated on having at least 1 bid in draft status.
   - 1) Review the PDF — `/app/bids/<id>` (must be a draft)
   - 2) Send it (or print+sign) — tier-aware CTA
   - 3) Track the open (Business+) or move on (Free)
   - Visible when: any draft bid exists. Collapsed after first sent.

3. **Add your team** (2 steps) — gated on org being solo (only 1 member).
   - 1) Invite your first teammate — `/app/team/invite`
   - 2) Pick their role (member / admin)
   - Visible when: `count(members) == 1`. Collapsed after 2nd member added.

The "Add your team" flow intentionally has no step 3 — adding team is binary. Two steps is enough.

**Future flows (captured, not built):**
- "Close your first invoice" — gated on having won bids but no paid invoices.
- "Set up your schedule" — gated on crews added but no schedule entries.
- "Run the morning brief" — gated on trial expiring soon.

These are v2+. For v1, three flows is enough to prove the pattern.

## Role gating — who can edit the layout

**Owner + admin can edit. Member is read-only.** No new role added.

The "designate someone" question (raised 2026-08-11) is answered by the existing `admin` role. An admin IS the designated trusted operator — they can do everything except billing/org-killing. Configuring the team dashboard is exactly that kind of operational call, so admin gets the permission. Member sees the team-set layout, full stop. Per-user override is a v3 power-user feature (see §v2 / v3 deferrals).

The "Edit Dashboard" button (top-right of the widget row, only visible to owner/admin) toggles the dashboard into edit mode. In edit mode:
- Each widget shows a 3-dot menu (Remove) and a resize handle (for widgets that have a size option).
- Feature cards in the row below show "Add New" and "See All" as disabled (just placeholders for visual reference — edits to feature cards aren't a v1 thing).
- Process flows stay in their default state.
- A floating "Save layout" button appears in the bottom-right; clicking commits to the `dashboard_layouts` table. "Cancel" reverts.

The widget order/sizes are the v1 editable surface. Re-ordering feature cards and process flows is v2.

## Data model — `dashboard_layouts` table

Single new table. Per-org layout. One row per org. v1 stores the layout as a JSON blob; v3 might split into relational rows for the per-user override.

```sql
CREATE TABLE dashboard_layouts (
  org_id        TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  layout_json   TEXT NOT NULL,        -- JSON: { widgets: [{id, size, position}], hiddenWidgets: [id] }
  updated_by    TEXT REFERENCES user(id) ON DELETE SET NULL,  -- the member who last edited
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  created_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
```

**v1 layout_json shape:**
```json
{
  "widgets": [
    { "id": "numbers",   "size": 12, "position": 0 },
    { "id": "bidsByStatus", "size": 6, "position": 1 },
    { "id": "todaySchedule", "size": 6, "position": 2 },
    { "id": "recentActivity", "size": 6, "position": 3 },
    { "id": "aiDrafts",  "size": 3, "position": 4 },
    { "id": "invoicesAging", "size": 3, "position": 5 }
  ],
  "hiddenWidgets": []
}
```

Default layout (used when the org has no row): the v1 spec above. v1 doesn't ship a layout editor for re-ordering — the `dashboard_layouts` table exists so we have a place to PUT edits in v2, but the v1 layout is fixed and server-rendered.

**Why store the layout at all in v1 if we don't edit it?** Two reasons: (1) the v1 layout already has the "AI drafts" widget which is hidden on Free/Solo/Business — without a row, we hardcode the hide-rule. Storing the row from day one means the v2 editor doesn't need a migration. (2) Future-proofing: when we ship the v2 editor, the table is ready.

## v1 routes & endpoints

| Route | Method | Purpose |
|---|---|---|
| `/app` | GET | Render the new dashboard (or the existing module launcher for first-run orgs). |
| `/app` | GET `?edit=1` | Render in edit mode (owner/admin only). |
| `/app/api/dashboard/layout` | GET | Returns the org's `layout_json`. |
| `/app/api/dashboard/layout` | PUT | Updates the org's `layout_json`. Owner/admin only. Returns the saved row. |
| `/app/api/dashboard/widgets/<id>` | GET | Per-widget data fetch. Cheap. One query per widget. |
| `/app/api/dashboard/process-flows/<id>/complete` | POST | Mark a process flow as completed. |

The per-widget GET endpoint is what makes each widget refreshable without re-rendering the whole page. Without it, the whole dashboard reloads on every refresh — and the operator hits the "stale data" complaint on day one.

## First-run transition — when does the new dashboard replace the existing module launcher?

The existing `/app` view in `app.ts` is good for the first impression. It walks new operators through "here are the modules, here are the empty states, import the sample data." We don't want to throw that away.

**Transition rule (locked 2026-08-11):** the new dashboard becomes the home when the org has **≥3 bids OR has been alive ≥7 days**. Below that threshold, the existing module launcher is the home. Above it, the new dashboard takes over.

This matches the operator's lifecycle: the first 7 days are "I'm exploring, what is this thing" — the module launcher supports that. After 7 days, the operator is "I need to do my job" — the data dashboard supports that. The threshold is intentionally generous (3 bids OR 7 days, not 10 bids AND 14 days) because most operators hit 3 bids within the first 3-4 days of real usage.

The existing onboarding checklist (4-step "Land your first bid") stays on the new dashboard for orgs that haven't completed all 4 steps. It renders below the widget row, above the feature cards. For orgs that have completed it, the checklist auto-collapses (existing behavior).

## Tier-aware flows — implementation pattern

A "process flow" with tier-aware copy is implemented as a function that takes `tier` as input and returns the rendered HTML. The pattern (already used in the existing onboarding checklist in `app.ts:485-501`):

```typescript
type Flow = {
  id: string;
  title: string;
  steps: (tier: Tier) => Step[];  // tier-aware step renderer
  visible: (org: Org) => boolean;  // should this flow show?
};

function renderFlowCard(flow: Flow, tier: Tier): string {
  return flow.steps(tier).map((step, i) => `<li>${i+1}. ${step.label}</li>`).join('');
}
```

The "Send your first bid" flow's step 2 is the canonical example:
- Free / Solo: "Print the PDF, get it signed on paper, click **I printed and signed** when you're done."
- Pro / Business / Corporate: "Click **Send via TidySuite** — the customer gets an email with a tracked share link. Tidy logs when they open it."

Same flow, different step. The card looks identical to the user; only the step content varies.

## What's NOT in v1 (explicit deferrals)

**v2 (capture in code, ship after v1 lands):**
- **Drag-and-drop widget reordering.** GridStack.js (vanilla, ~30KB, no React dep) is the recommended library. The v1 `dashboard_layouts` table is the persistence target. Per-widget refresh works with GridStack because each widget is its own DOM subtree. Mobile story: explicit "Edit Dashboard" mode (button in the corner); default view is read-only stacked widgets.
- **Re-orderable feature cards** (same GridStack instance, different column rules).
- **Add/remove widget from a larger catalog** (catalog grows from 6 to ~12 in v2).
- **Per-widget "Configure" — pick the time range (e.g. "This week / This month / This quarter") for KPIs.**
- **Resize handles** for widgets that support a 3-wide ↔ 6-wide ↔ 12-wide toggle.

**v3 (capture, do not design until v2 ships):**
- **Per-user override.** Each member of the org can have their own personal layout on top of the org default. The org layout is the default; the user override is the override. UI: "Use my layout" toggle on the user dropdown.
- **Tab system.** "Home / Bids / Customers / Tracking" tabs, each customizable. Multi-tab is a UI surface on top of the v2 single-tab editor.
- **Custom widgets.** A "build your own widget" surface — input a SQL query, pick a viz. Not on the table; this is the kind of feature operators ask for once and then never use. Defer to "if usage demands."
- **Widget marketplace.** Same as above. Defer.

## Rollout plan — phased ship

I'm proposing 4 PRs, each independently shippable:

**PR 1 — Data layer + widget shells (foundation).**
- New `dashboard_layouts` table (migration 0026 or so).
- New `/app/api/dashboard/widgets/<id>` endpoint with the 6 data fetch functions, returning JSON.
- Empty widget shells in `app.ts` (or a new `app-dashboard.ts` route) — placeholders, no styling, no data yet. Just the 12-col grid with 6 named regions.
- No visual changes yet to `/app`. This is invisible prep.

**PR 2 — Widgets styled. The visual showcase.**
- The 6 widgets, fully styled per the visual language spec.
- Loading skeletons, empty states, hover micro-interactions.
- The numbers strip, the bar chart, the recent-activity list, the schedule list, the AI progress bar, the invoices-aging bucket.
- First real ship of the new dashboard. The transition rule is now wired (≥3 bids OR ≥7 days old). Below the threshold, the existing module launcher still wins.

**PR 3 — Feature cards row + process flows row.**
- The 11 feature cards (Customers, Buildings, Profiles, Prospects, Bids, Invoices, Schedule, Timesheet, Team, Pipeline, Lost). 2-up grid, full styling.
- The 3 process flows (Create your next bid, Send your first bid, Add your team). Tier-aware step rendering.
- The data-model implementation for process-flow visibility (we already have the schema; just the server logic).

**PR 4 — Edit mode (v1) + per-widget refresh.**
- The "Edit Dashboard" button (top-right of the widget row).
- The edit-mode toggle (resize handles, remove-menus, save/cancel buttons).
- The PUT `/app/api/dashboard/layout` endpoint.
- The per-widget "Refresh" affordance in each widget's bottom-right.
- The per-widget data fetch (already exists from PR 1) gets its real client-side wiring here.

After PR 4, the dashboard v1 is complete. The visual showcase is done, the feature cards and process flows are in, the edit mode exists for the small things that need editing. v2 starts with drag-and-drop.

## Known issues fixed alongside

**Bug: trial banner hardcoded "Business" instead of using `trial.tier`.** Fixed 2026-08-11 in `src/lib/page.ts:2903` and `src/routes/billing.ts:427`. The `TIER_DISPLAY_NAME` map (added in `src/lib/page.ts:2885-2902`) is the single source of truth for "Free / Solo / Pro / Business / Corporate" display strings. The bug surfaced because the user's org was manually promoted to `corporate` mid-trial, but the banner kept saying "Business." Both the dashboard banner and the billing subhead now read from the actual tier. Three new tests in `src/lib/__tests__/page.test.ts` lock the behavior for the four non-Business tiers.

## Open questions

- **For the "Today's schedule" widget** — what fields exactly? Crew name, building, customer, time. Need to confirm with the schedule model in `src/db/schema.ts`. The widget is cheap (one query) but the column count and sort order need a product call.
- **For the "Recent activity" widget** — what's "activity"? The `audit_log` table exists, but does it cover bids/invoices/customers? Need to verify the schema before I commit to a query.
- **For the bar chart library** — vanilla `<svg>` is fine for 5 buckets (bids by status). No need to pull in Chart.js or D3. Locked: hand-rolled SVG.
- **For the AI drafts widget copy** — "AI drafts used this month" is a quota display, not a value prop. Is the right copy "75 / 75 drafts — upgrade to scale"? Or is the value-prop angle better as "Your team is using AI to win bids faster" with a usage chart? Defer to design QA in PR 2.
- **For the timesheet card** — it doesn't have a separate list. "See All" goes to `/app/crew` (the crew home), which is the closest thing. If the crew surface grows a timesheet history page, the card's "See All" updates. Captured as a follow-up.

## Why this and not something else

**Why not drag-and-drop on day one?** Because the v1 dashboard is the visual showcase, and a hand-tuned layout IS the showcase. A drag-and-drop surface is a tool for the operator to build their own showcase — and most operators won't. They'll just accept the default and move on. We optimize for the median operator first, then ship customization.

**Why not a per-user override first?** Because per-user layouts mean every team member's dashboard looks different, which destroys the "my team is on the same page" value of a small cleaning-business team. The org-level layout serves the team. Per-user override is a real feature for the future; right now it's premature.

**Why not freeform pixel positioning?** Because freeform positioning produces ugly layouts 80% of the time. The 12-col grid is the "lock" — it makes widgets snap to column boundaries, makes resize predictable, and prevents the "I dragged this 3px and now it overlaps that" failure mode. Not freeform, never freeform.

**Why not "any visualization" / "any data source"?** Because that's a product we don't have time to build, and operators don't actually want it. They want to know "what should I do today?" and "am I winning?" Six widgets that answer those two questions, well-styled, ship faster than a customizable widget builder that ships never.

## Sign-off checklist

Before PR 1 starts:
- [ ] User confirms 6-widget v1 library (or names which to swap).
- [ ] User confirms 11 feature cards (or names which to add/remove).
- [ ] User confirms 3 process flows (or names which to add/remove).
- [ ] User confirms role gating (owner + admin can edit, member read-only).
- [ ] User confirms transition rule (≥3 bids OR ≥7 days old).
- [ ] User confirms tier-aware copy for "Send your first bid" step 2.
- [ ] User confirms v1 widget sizing + layout (the 12-col positions in the spec above).
- [ ] User confirms "Brand is TidySuite, not TidySuite" applies to all dashboard copy + visuals.
