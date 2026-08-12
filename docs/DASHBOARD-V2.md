# Dashboard v2 — the TidySuite "home" experience

> **Status:** PR 1 (data layer) + PR 2 (visual showcase) + PR 3 (feature cards + process flows) + PR 3.1 (button contrast + bar chart headroom) + PR 3.2 (button system: unified `.dash-btn` base) + **PR 4 (edit mode + real per-widget partial refresh + layout save)** all **shipped 2026-08-11**. v2 (drag-and-drop) + v3 (per-user override) deferred.
> **Author:** Morgan Getkin (with user sign-off)
> **Pairs with:** `PRODUCT.md` §4 (v2 feature inventory) · `DESIGN.md` §6.1 (tiering) · `PRICING-V2.md` (tier mechanics)
> **Brand:** Tidy / TidySuite. Not TidySuite. TidySuite branding is for the dev's own surfaces (tidyhq.app, demo.tidyhq.app) — the dashboard is the product the user logs into.
> **Assumes:** solo dev, D1/R2/Workers stack unchanged, ships on top of the v1 module-launcher that lives in `app/src/routes/app.ts` today.

## Ship status

| PR | Scope | Status | Deployed | Worker version |
|---|---|---|---|---|
| **PR 1** | Data layer (6 fetch functions + 3 endpoints + migration 0027) | Shipped | 2026-08-11 | `a7492b57` |
| **PR 2** | 7 widget renderers + 2-row grid layout + visual language CSS + tests | Shipped | 2026-08-11 | `9239fc65` |
| **PR 3** | Feature cards row (11) + process flows row (3) + tier-aware step rendering | Shipped | 2026-08-11 | `08ded2a0` |
| **PR 3.1** | Polish: button text contrast (cream `--on-primary`) + bar chart SVG headroom (16/18px) | Shipped | 2026-08-11 | `08ded2a0` |
| **PR 3.2** | Polish: button system — single `.dash-btn` base + `.dash-btn-sm` modifier; variants `.dash-feat-btn[-primary/-secondary]`, `.dash-flow-cta`, `.dash-empty-cta`, `.dash-widget-refresh` now only carry color/hover specifics. Consistent padding/border-radius/height/font across all 4 dashboard button families. | Shipped | 2026-08-11 | `471d86d` |
| **PR 4a** | Real per-widget partial refresh — `GET /widgets/:id/html` returns body-only HTML, client does `innerHTML` swap on `[data-widget-body]` instead of `window.location.reload()`. The body/shell split: renderXxxWidget returns body only, `widgetShell` wraps it. | Shipped | 2026-08-11 | `12cb1f2` |
| **PR 4b** | "Edit Dashboard" mode — owner/admin only. `?edit=1` shows the edit chrome (Edit bar + per-widget remove buttons). `PUT /api/dashboard/layout` upserts `hiddenWidgets[]` into `dashboard_layouts`. Render respects hidden widgets (omits from grid). | Shipped | 2026-08-11 | `eab99ee` |
| **PR 4 polish** | Hidden-state placeholder (click to restore on the same grid slot), inline save error, unsaved-changes guard via `beforeunload`, `?edit=1` page is no-store, layout pre-populated from `dashboard_layouts` row. Removed redundant "Done" link. | Shipped | 2026-08-11 | `dd1c37b` |
| **PR 4 deploy** | bfcache-bust every state-changing nav (`?b=<ts>` on Save / Cancel / Edit / Logout / post-signup redirect / post-reset redirect) + delegated click handler for state-changing `<a href="/app...">` links. removeEventListener the named `beforeUnloadGuard` before navigating on Save + Cancel. `purge-cache.mjs` gracefully degrades on auth errors so future deploys don't fail when the cache-purge token expires. | Shipped | 2026-08-11 | `a1959fb` + `6839511` + `6969905` |
| **PR 5** | **Dashboard refresh 2026-08-12** — Account card redesigned (`cream-card-sm` + inline-editable org name + 2 icon-pills on the right: "Import" and "Edit Dashboard"). The 11 feature cards killed — the new app footer is the sole "Jump to a list" surface. Process flows: 4 themed icon-circles (+/→/↑/✓) added to each card head as quick-go affordances. New "lavender-pill" button style (rgba(167, 139, 250, 0.22) bg + #5a2ca0 text + 9999px pill border-radius + inset highlight + glow lift) spread to every primary action: widget empty-state CTAs, playbook bottom CTAs, onboarding checklist step CTAs, footer. Pencil icon upgraded to Heroicons `pencil-square` (32×32, centered in 56×56 circle). New `lib/org-picker.ts` (modal org switcher, two modes: `simple` in shell + `rich` on settings page). | Shipped | 2026-08-12 | `0ca4aef` + `8b8be6f` |
| **v2** | Drag-and-drop widget reordering (GridStack.js) | Deferred | — | — |
| **v3** | Per-user override on top of org default | Deferred | — | — |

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

Seven widgets. Hand-tuned layout. Every one styled to be the prettiest single piece of UI/UX in the product — generous spacing, strong type hierarchy, soft shadow + brand purple/amber accents, micro-interactions, skeleton + empty states. These ARE the dashboard's selling point. If a new visitor lands on `/app` and isn't immediately charmed, this row is what they see.

| # | Widget | Tier-gate | Data contract | Size (12-col) |
|---|---|---|---|---|
| 1 | **Numbers strip** — three KPIs in a row: Open bids · MTD revenue · Won this month | All | `getNumbersWidget(env, orgId)` (3 cheap count/sum queries) | 12-wide, 3 KPIs inside |
| 2 | **Bids by status** — bar chart of bids grouped by status (draft / sent / viewed / won / lost) | All | `getBidsByStatusWidget(env, orgId)` | 6-wide |
| 3 | **Today's schedule** — list of schedule entries due today (across all crews) | All | `getTodayScheduleWidget(env, orgId)` (joins schedule_entries + users + buildings) | 6-wide |
| 4 | **Recent activity** — last 10 events across bids / invoices / customers (from audit_log) | All | `getRecentActivityWidget(env, orgId)` | **6-wide, spans 2 rows** |
| 5 | **Prospects by stage** — 5-bar mini chart (new / contacted / quoted / won / lost). Pairs visually with "Bids by status" — same chart family, same 5-bucket shape. | All | `getProspectsByStageWidget(env, orgId)` | **3-wide** |
| 6 | **AI drafts used this month** — progress bar against the tier cap (75 for Pro, 500 for Corporate, hidden otherwise) | **Pro+ only** | `getAiDraftsWidget(env, orgId, tier)` | **3-wide** |
| 7 | **Invoices aging** — 3 buckets: Overdue · Due this week · Paid this month + outstanding-amount footer | All | `getInvoicesAgingWidget(env, orgId)` | **6-wide, own row** |

**Layout** — the 12-col grid (revised 2026-08-11 after user feedback that the original 3-col strip felt cramped):

- **Row 1** (~140px tall): widget 1 (numbers strip) spans 12 columns.
- **Row 2** (~280px tall): widget 2 (bids by status) spans 6 left · widget 3 (today's schedule) spans 6 right.
- **Rows 3-4** (single 12-col × 2-row grid):
  - **Left column (spans both rows):** widget 4 (recent activity) — 6-wide, 2-rows tall. The list of 10 events has natural room to grow here without looking pinched.
  - **Right column, row 3:** widget 5 (prospects by stage) 3-wide + widget 6 (AI drafts, Pro+ only) 3-wide. Two same-size neighbors balance visually.
  - **Right column, row 4:** widget 7 (invoices aging) 6-wide, full right column. The 3 buckets + outstanding-amount footer get the room they need.
  - **Non-AI tier fallback:** when widget 6 (AI drafts) is hidden, widget 5 (prospects by stage) widens to 6-wide on row 3 — no empty space. The CSS modifier class `.dash-bottom-grid-no-ai` handles this.
- **Mobile** (≤720px): everything stacks 1-col, recent activity collapses back to a single row at the top of the bottom section.

**Why the v2 layout (vs the v1 spec):** the original spec had all 4 bottom-row widgets on a single 280px row (recent activity 6 + ai drafts 3 + invoices 3). On the live dashboard this looked cramped — invoices felt too skinny, AI drafts felt too long. The v2 layout splits the bottom into 2 rows so the recent activity list (10 events) can be tall and the 3-bucket invoices strip can stretch to 6 cols.

**Widget visual language (v1 spec — this is the pretty part):**
- 14-16px padding, 12-14px border-radius, paper background, soft 36px purple-shine shadow matching the existing onboarding card style.
- Header: `eyebrow` text in JetBrains Mono 10px (uppercase, letter-spacing 0.16em, amber color) + title in Fraunces 18px (serif, weight 500).
- Body: tabular numerics for KPIs (JetBrains Mono 13px, weight 600); data viz in a constrained 4-color brand palette (purple primary, amber secondary, success green, danger red).
- Loading: skeleton blocks (3px tall, 8% black background, 200ms ease shimmer) where the data will land. Skeleton is a server-rendered fallback AND a client-side after-fetch re-render.
- Empty: "No data yet — <action> →" with the action linking to the right page. Always show a path forward, never a dead-end "Nothing here."
- Hover: 1px translateY lift, shadow softens (matching the existing pipeline-card hover).
- Per-widget refresh: each widget has a small "Updated 2m ago · Refresh" affordance in the bottom-right. Clicking re-fetches just that widget,not the whole page (full partial-refresh is PR 4; PR 2 uses page reload for safety).

### Future widget library (catalog, deferred)

These widgets were considered during the PR 2 design phase and explicitly deferred. They're not in v1 but the data contracts are well-understood and the renderers would slot into the v2 grid the same way the shipped 7 do. When usage data shows a gap (e.g. operators asking "who's my biggest customer?" or "how's my win rate trending?"), these are the next candidates.

| # | Widget | Why deferred | Tier-gate | Est. size | Data contract |
|---|---|---|---|---|---|
| F1 | **Top customers by revenue (MTD)** — leaderboard, top 5 customers ranked by `SUM(invoices.total_cents WHERE paid_at >= start_of_month)`. Dense list fits 3 cols well. Tells the operator who their money is coming from. | Tidy doesn't have a customer-detail view that makes this "click to explore" useful yet. Will land after the customer-detail page (M2). | All | 3 or 6 | `getTopCustomersByMtdRevenue(env, orgId, limit=5)` — `SELECT customers.id, customers.name, SUM(invoices.total_cents) FROM customers LEFT JOIN invoices ON invoices.customer_id = customers.id WHERE customers.org_id = ? AND invoices.status = 'paid' AND invoices.paid_at >= ? GROUP BY customers.id ORDER BY SUM DESC LIMIT 5` |
| F2 | **Win rate this month** — single big number with a delta ("32% of sent bids this month won, vs 28% last month"). Tighter content, more analytical, less visual. | The KPI is in the numbers strip ("Won this month") but the rate itself isn't visible. Useful for operators optimizing their close rate. | All | 3 | `getWinRateWidget(env, orgId)` — two queries: count(sent+viewed bids this month) and count(won of those). Computes ratio + delta vs last month. |
| F3 | **Cash flow this month** — paid-in vs outstanding. The current "invoices aging" widget shows overdue/due-this-week/paid-this-month but doesn't surface the *velocity* (how fast invoices get paid). | Couples to the recurring contracts feature (M1). Once contracts is live, "expected MTD" is meaningful. | All | 6 | `getCashFlowWidget(env, orgId)` — sum(invoices.paid_at in MTD) + sum(invoices due this week, not paid) + days-to-pay average. |
| F4 | **Most active crew (this week)** — leaderboard, top 5 crew by hours logged via time_entries. | Tied to the M3 scheduling + timekeeping surface. Once the crew UI is fleshed out, this is the leaderboard the operator checks. | All | 3 or 6 | `getMostActiveCrew(env, orgId, since=startOfWeek)` — `SELECT user.id, user.name, SUM(time_entries.duration_ms) FROM time_entries JOIN user ON ... GROUP BY user.id ORDER BY SUM DESC LIMIT 5` |
| F5 | **Schedule this week** — calendar mini-view of the next 7 days. Complements "today's schedule" by giving the operator forward visibility. | Today's schedule is the v1 minimum viable. Once crews depend on it, weekly view is the natural ask. | All | 6 | `getScheduleThisWeek(env, orgId)` — entries where start_at in [now, now+7d], grouped by day. |
| F6 | **Pipeline velocity** — average days-in-stage for each bid status transition (draft→sent, sent→viewed, viewed→won/lost). | Tied to the pipeline page (already exists). Useful for operators tweaking their close rate, but the data model needs historical stage timestamps that aren't currently captured. | All | 6 | `getPipelineVelocity(env, orgId)` — derived from `bids.sentAt`, `bids.viewedAt`, `bids.decidedAt`. |
| F7 | **Customer health** — list of top customers ranked by last activity. "When did I last touch this account?" | Couples to customer-detail view (M2). | All | 6 | `getCustomerHealth(env, orgId)` — for each customer, MAX(audit_log.created_at). |

**Selection rule:** when adding the next widget, the operator feedback or support ticket queue picks the candidate. The data contracts above are pre-thought so implementation is mechanical.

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

The "Edit Dashboard" button (top-right of the widget row, only visible to owner/admin) toggles the dashboard into edit mode. In edit mode (`?edit=1`):
- Each widget gets a dashed purple border + a small × in the top-right corner.
- Clicking × sets `data-hidden="1"` on the section; the section stays in its grid slot as a "Widget hidden — click to restore" card (CSS-driven — the body, footer, eyebrow, and title are hidden; a centered restore hint takes their place; the whole section is the click target).
- Clicking the hidden placeholder anywhere restores the widget (toggles `data-hidden`).
- A floating edit bar appears above the widget row with: hint copy ("Click a widget's × to remove it. Click a removed widget to bring it back."), inline error slot (role=status, aria-live=polite for save failures), Cancel button (plain dash-btn), Save layout button (dash-btn-primary).
- A `beforeunload` guard warns on accidental navigation when there are unsaved changes. The named handler (`beforeUnloadGuard`) is `removeEventListener`-ed before navigation on Save / Cancel so Chrome doesn't show the "Leave site?" popup.
- The `?b=<ts>` cache-buster is appended to every state-changing navigation (Save, Cancel, post-save / post-cancel) so the browser fetches fresh HTML instead of restoring a bfcached page.

**Save flow:** PUTs `{widgets: [{id, size, position}], hiddenWidgets: [id]}` to `/app/api/dashboard/layout` (owner/admin only — 403 for member). On success, navigates to `/app?b=<ts>`. The PUT upserts into `dashboard_layouts` via Drizzle `onConflictDoUpdate` on `orgId` (primary key). The server's `validateLayoutShape` (exported for testing) rejects unknown widget ids in either `widgets[]` or `hiddenWidgets[]`. v1 only honors `hiddenWidgets[]` on render; the `widgets[]` array is captured for v2 (re-ordering / resizing).

The widget order/sizes are the v1 editable surface (v1 doesn't honor position/size, only hidden). Re-ordering feature cards and process flows is v2.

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

4 PRs, each independently shippable. PR 1 + PR 2 shipped 2026-08-11.

**PR 1 — Data layer + widget shells (foundation).** ✅ SHIPPED
- New `dashboard_layouts` table (migration 0027).
- New `/app/api/dashboard/widgets/<id>` endpoint (and `/widgets` for all in parallel, `/layout` for the org's layout JSON).
- 6 typed data fetch functions in `src/lib/dashboard-widgets.ts` (later expanded to 7 with `getProspectsByStageWidget` in PR 2).
- No visual changes yet to `/app`. Invisible prep.

**PR 2 — Widgets styled. The visual showcase.** ✅ SHIPPED
- 7 widgets, fully styled per the visual language spec.
- Loading skeletons, empty states, hover micro-interactions.
- The 2-row grid layout (revised after the 3-col-strip-on-a-single-row looked cramped in the live dashboard).
- The numbers strip, the bids-by-status bar chart, the schedule list, the recent-activity list (now spans 2 rows on the left), the prospects-by-stage mini chart, the AI progress bar, the invoices-aging bucket (now 6-wide on its own row).
- The transition rule is wired (≥3 bids OR ≥7 days old). Below the threshold, the existing module launcher still wins.
- Per-widget refresh affordance is rendered but the click handler currently does a page reload (PR 4 wires the proper partial-replace).

**PR 3 — Feature cards row + process flows row.** ⏳ IN PROGRESS
- The 11 feature cards (Customers, Buildings, Profiles, Prospects, Bids, Invoices, Schedule, Timesheet, Team, Pipeline, Lost). 2-up grid, full styling.
- The 3 process flows (Create your next bid, Send your first bid, Add your team). Tier-aware step rendering.
- The data-model implementation for process-flow visibility (we already have the schema; just the server logic).
- Updates to `src/lib/page.ts` (CSS for the new surfaces).

**PR 4 — Edit mode (v1) + per-widget refresh.** Deferred
- The "Edit Dashboard" button (top-right of the widget row).
- The edit-mode toggle (resize handles, remove-menus, save/cancel buttons).
- The PUT `/app/api/dashboard/layout` endpoint.
- The per-widget "Refresh" affordance: real partial-replace via the per-widget endpoint (currently page-reloads in PR 2 — fine for the ship, but the proper UX lands in PR 4).
- The per-widget data fetch (already exists from PR 1) gets its real client-side wiring here.

After PR 4, the dashboard v1 is complete. The visual showcase is done, the feature cards and process flows are in, the edit mode exists for the small things that need editing. v2 starts with drag-and-drop.

## Known issues fixed alongside

**Bug: trial banner hardcoded "Business" instead of using `trial.tier`.** Fixed 2026-08-11 in `src/lib/page.ts:2903` and `src/routes/billing.ts:427`. The `TIER_DISPLAY_NAME` map (added in `src/lib/page.ts:2885-2902`) is the single source of truth for "Free / Solo / Pro / Business / Corporate" display strings. The bug surfaced because the user's org was manually promoted to `corporate` mid-trial, but the banner kept saying "Business." Both the dashboard banner and the billing subhead now read from the actual tier. Three new tests in `src/lib/__tests__/page.test.ts` lock the behavior for the four non-Business tiers.

**Bug: state-changing navigations served stale bfcache pages.** The PR 4 ship used plain `window.location.href = '/app'` for Save / Cancel / post-signup / post-reset / Logout. The browser bfcache stores the FULL page state on top-level navigations; on the next visit to the same URL the browser restored the cached HTML instead of fetching fresh — the user saw the OLD dashboard state ("the page is one render behind") for one render after every action. `Cache-Control: no-store` does NOT prevent this for top-level navigations in Chrome + Safari. Fix: append `?b=<ts>` to every state-changing JS navigation, plus a delegated click handler in `renderShell` for the Edit-dashboard `<a href="/app?edit=1">` link (and any future state-change `<a>` link). Modifier keys (cmd/ctrl/shift/alt) bypass the handler so middle-click opens a clean URL in a new tab. Locked 2026-08-11 in commit `a1959fb`. Captured in `~/.morgan/agents/morgan/memory/MEMORY.md` (agent) and `~/.morgan/memory/user.md` (global) as a cross-agent machine-wide rule.

**Bug: "Leave site? Changes you made may not be saved" Chrome popup after Save.** The PR 4 polish beforeunload guard was registered as an anonymous `addEventListener('beforeunload', function() {...})`. Save + Cancel tried to drop it by setting `window.onbeforeunload = null` — but that only nulls the LEGACY property; the `addEventListener` handler was still attached. The post-save / post-cancel navigation fired the handler, `hasUnsavedChanges()` returned true (data-hidden attrs were still on the DOM even though the data was consistent with the server), and Chrome showed the popup. Fix: name the handler as a named function `beforeUnloadGuard` so `removeEventListener('beforeunload', beforeUnloadGuard)` can unregister it. Belt-and-suspenders: also set `onbeforeunload = null` to cover the legacy path. Same memory entry as above covers this.

**Deploy pipeline: `purge-cache.mjs` fails the deploy when the cache-purge token expires.** The Cloudflare API token (`cfut_*` in `app/.dev.vars`) used to purge the marketing surface cache after `wrangler deploy` returned 401 (token expired). The deploy script returned non-zero, which made `pnpm deploy` exit 1 even though the Worker had shipped successfully. Fix: `purge-cache.mjs` now tries multiple token sources (`CFUT_TOKEN` → `CLOUDFLARE_API_TOKEN`), treats 401/403 as "try the next token", and on all-tokens-rejected, logs a clear warning (with instructions to regenerate a cache:purge token at `dash.cloudflare.com/profile/api-tokens`) and exits 0 so the deploy succeeds. 5xx / network errors are still fatal. Locked 2026-08-11 in commit `6969905`. Future fix: regenerate the `CFUT_TOKEN` in `.dev.vars` (out of scope for the deploy script).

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
- [x] User confirms 6-widget v1 library (or names which to swap). — 7 widgets shipped (numbers / bidsByStatus / todaySchedule / recentActivity / prospectsByStage / aiDrafts / invoicesAging).
- [x] User confirms 11 feature cards (or names which to add/remove). — 11 shipped (PR 3).
- [x] User confirms 3 process flows (or names which to add/remove). — 4 actually shipped (Setup / First Bid / Send / Add Team). See `dashboard-process-flows.ts`.
- [x] User confirms role gating (owner + admin can edit, member read-only). — Shipped (PR 4b).
- [x] User confirms transition rule (≥3 bids OR ≥7 days old). — Shipped (`computeDashboardTransition`).
- [x] User confirms tier-aware copy for "Send your first bid" step 2. — Shipped (Print + sign on Free/Solo; Send via TidySuite on Pro+/Corporate).
- [x] User confirms v1 widget sizing + layout (the 12-col positions in the spec above). — Shipped with the v2 layout (recent activity spans 2 rows; aiDrafts + prospectsByStage on row 3; invoicesAging on row 4).
- [x] User confirms "Brand is TidySuite, not TidySuite" applies to all dashboard copy + visuals. — Confirmed in `app/src/lib/page.ts` (Tidy / TidySuite only, no TidySuite on the dashboard).

## Status as of 2026-08-11 close-out

**Dashboard v1 is feature-complete per this spec.** All 7 widgets, 11 feature cards, 4 process flows, edit mode + layout save, real per-widget partial refresh — all shipped and live at `tidyhq.app/app`. Test count: 527 (was 485 at session start). 6 commits pushed to `origin/main`. Live deploy status: `pnpm deploy` succeeds (Worker ships, cache-purge gracefully degrades on auth errors).

## v2 polish — 2026-08-12 close-out

The original 7-widget library shipped in a v1 release (2026-08-11).
This v2 pass was a full UI/UX polish + resize-system rebuild
triggered by a 3-axis design critique: the buttons were off-brand,
the resize snapped to 3 sizes with inconsistent feel, and the
list-based widgets sized to a fixed item count instead of
hugging the data.

### What changed

| Area | Before | After |
|---|---|---|
| Search widget | 1 size, no label, glassmorphic but no focus ring | "Global search" label, focus state = 3px purple oval pill (not rectangular text-field ring) |
| Edit bar buttons | Square outlined, no visual hierarchy | Purple-pill Save + ghost-pill Cancel + 9999px-radius refresh; "Edit dashboard" = primary pill with pencil icon |
| Remove × | Loud `--danger` red × on every widget (default state) | Neutral muted × in low-alpha ink bg, turns red on hover only |
| Restore placeholder | Random red × on loud red-on-cream bg | "Hidden — click to restore" with small purple dot, soft dashed border |
| Width sizes | 3 sizes `{3, 6, 12}` | 4 sizes `{3, 6, 9, 12}` — 9-col fills the "half-row + third-row" in-between |
| Height step interval | 60px | 80px — each step feels deliberate, not jittery |
| Per-size columns | Same DOM at every size | `data-size` + `data-height` attrs on the body; CSS flips grid columns per size (3-col hides status + deep link, 6-col is standard, 9+ opens up) |
| Charts at size 12 | None | Activity gets a 7-day SVG sparkline above the list; schedule gets an "Hours by crew" bar chart (top 4 crews, purple→amber gradient) |
| Activity widget default | 5 items shown, 8 total, white space (user-reported bug) | `Math.min(cap, data.items.length)` — shows ALL data when total < cap, widget hugs content (no scroll, no min-height, no white space) |

### Resize step intervals (locked)

Each step is a fixed pixel size, snapped cleanly:

- **Width:** 4 locked widths `{3, 6, 9, 12}`. Each step = exactly one `cellWidth` (computed at drag start from `.dash-row` container width minus `11 * 28px` gap). Drag 1 cell-width → next snap. No half-steps.
- **Height:** 3 locked heights `{short, medium, tall}`. Each step = 80px. Drag 80px → next snap. No jittery half-steps.

The drag handle stays in the bottom-right corner with `cursor: nwse-resize` so the user can drag diagonally (both axes) or mostly horizontal/vertical (one axis). Keyboard parity: arrows on the focused handle cycle both axes, Enter/Space jumps to the next step.

### What the size 12 "expanded" view looks like

Focused views become more useful at larger sizes — the user gets
charts + more items, not just more whitespace.

- **Activity:** 7-day SVG sparkline (oldest → today, bars sized by event count, weekday labels M-T-W-T-F-S-S). Below the chart, the activity list (10 items, expanded density).
- **Today's schedule:** "Hours by crew" bar chart (top 4 crews by hours today, purple→amber gradient bar per crew, hours decimal). Below the chart, the schedule list (10 items).

Charts are pure SVG / pure HTML, no JS — the data is computed server-side at render time.

### No-scroll rule (locked)

The user's hard rule: "we should NEVER scroll within a widget like that. EVER. that defeats the ENTIRE purpose."

- `.dash-widget-body` has no `overflow: auto/scroll`. The widget body sizes to its content.
- Height variants (`short` / `medium` / `tall`) are data-density hints passed via `?height=` to the per-widget endpoint, NOT visual constraints. No `min-height` / `max-height` on the body.
- The widget refetches its body when the user resizes, with the new size + height params. The renderer picks `compact (3)` / `normal (6)` / `expanded (10)` items via `densityOf(opts)`.

### Density matrix (locked)

```text
size 3  + any height            → compact  (3 items)
size 6  + short                 → compact  (3)
size 6  + medium (default)      → normal   (6)
size 6  + tall                  → expanded (10)
size 9  + short                 → normal   (6)
size 9  + medium                → expanded (10)
size 9  + tall                  → expanded (10)
size 12 + short                 → normal   (6)
size 12 + medium                → expanded (10)  + chart
size 12 + tall                  → expanded (10)  + chart
```

Default opts (no size/height) → `size 6, medium` → `normal` (6).

### Default-layout (`DEFAULT_LAYOUT_JSON`)

```js
[
  { id: 'globalSearch',     size: 12, position: 0 },
  { id: 'numbers',          size: 12, position: 1 },
  { id: 'bidsByStatus',     size: 6,  position: 2 },
  { id: 'todaySchedule',    size: 6,  position: 3 },
  { id: 'recentActivity',   size: 6,  position: 4 },
  { id: 'aiDrafts',         size: 3,  position: 5 },
  { id: 'prospectsByStage', size: 3,  position: 6 },
  { id: 'invoicesAging',    size: 6,  position: 7 },
]
```

The layout's `position` field is captured for forward-compat but does NOT change the visual order — the v1 hand-placed row structure (search / numbers / bids+schedule / activity-spans-2-rows + right-side-2-rows) is fixed by the CSS.

### Operational notes for v2

1. **`CFUT_TOKEN` still expired.** Same as the v1 close-out — Worker ships fine, only marketing-surface cache is stale. Regenerate the token at https://dash.cloudflare.com/profile/api-tokens (scope: `Zone:Cache:Edit` on `tidyhq.app`) and paste as `CFUT_TOKEN=...` in `app/.dev.vars`.
2. **The verify script (`scripts/verify-dashboard-v2.cjs`) is the canary.** Per the cross-agent memory rule "post-deploy: always run a non-headless browser smoke test in the same session" — `pnpm deploy` alone is NOT enough. Run the Playwright verify script after every deploy that touches a JS-heavy dashboard surface. The dashGrid regression (caught by this script on 2026-08-12) would have shipped undetected otherwise.
3. **The Chromium focus-ring gotcha** (cross-agent memory rule) is in `~/.morgan/agents/morgan/memory/MEMORY.md`. When adding a new custom-styled input, add `box-shadow: none; appearance: none; -webkit-appearance: none; border-radius: 9999px;` to the base rule and `:focus { outline: none !important; box-shadow: none !important; border-color: transparent !important; }` to the focus state. Otherwise the browser draws a 5px purple rectangular ring on top of your custom ring.

### Close-out stats

- **Live:** `https://tidyhq.app/app` (version `0a3532a7-19cc-44b0-bc50-699250eede97` at session close).
- **Tests:** 642 passing (was 527 at v1 close). 5 new tests for the v2 polish.
- **Typecheck:** clean.
- **Verify script:** 18/18 pass in non-headless Playwright (v1 structure + glassmorphic + focus state + 4-size matrix + brand buttons + non-red remove).


**Operational notes for the next session picking this up:**

1. **Regenerate the `CFUT_TOKEN` in `app/.dev.vars`** — the current token returned 401 from Cloudflare's `purge_cache` endpoint on 2026-08-11. The deploy script no longer fails on this (it warns and continues), but the marketing surface cache is stale until the new token is in place. Steps: https://dash.cloudflare.com/profile/api-tokens → "Create Token" → "Edit Cloudflare Pages" or custom with `Zone:Cache:Edit` scope on `tidyhq.app` → paste the new token as `CFUT_TOKEN=...` in `app/.dev.vars`.
2. **v2 (drag-and-drop, GridStack.js)** is the natural next step. The `dashboard_layouts` table is already wired to persist `widgets[].position` + `widgets[].size` — the PUT endpoint already accepts them, the render only honors `hiddenWidgets[]` today. v2 = add the position/size read in `renderDashboardWidgets` + add the GridStack.js init to the Edit Dashboard mode.
3. **bfcache + beforeunload are now standardized** in the codebase. Any future state-changing JS navigation in the dashboard should follow the `bust()` + `removeEventListener('beforeunload', beforeUnloadGuard)` pattern documented in `~/.morgan/agents/morgan/memory/MEMORY.md` (the cross-agent machine-wide rule).

## Dashboard refresh — 2026-08-12 (post-v2 polish)

A second pass of feedback after the v2 polish flagged the remaining staleness: the Account card layout was heavy, the 11 feature cards were visual noise on a screen that already has the data widgets + playbook, the buttons across the page didn't share a single visual language, and the pencil icon was too small + not centered. This refresh lands all four fixes in one pass. The widget library + edit mode + bfcache work from v2 stays intact.

### Account card

The "Welcome, X" section of `/app`. Used to be `class="card"` (dark `--ink-2`) with an Account label, email, "X organizations" line, 3 buttons (Import Data / Your profile / Org settings), and a per-org sub-card list. Re-skinned to `cream-card-sm` with a tighter layout:

```
┌──────────────────────────────────────────┐
│ ACCOUNT                                   │
│ mo@…                                       │
│ ORGANIZATION                              │
│ Mo's Cleaning Co.            [⬇ Import]  │  ← inline-editable org name
│                              [✎ Edit…]  │  ← icon-pill buttons
└──────────────────────────────────────────┘
```

- **Org name is inline-editable.** Click the name → input field with the same font → blur saves (PATCH `/api/orgs/:id`). Same shape as the customer/prospect inline-edit pattern. Esc cancels, Enter saves.
- **The 2 icon-pills on the right are the primary actions:** download-arrow → `/app/import`, pencil → `/app?edit=1`. Both use the new **icon-pill** visual (lavender tint, purple text, 56×56-tall pill with `9999px` border-radius, inset highlight + glow lift). Same lavender family as the rest of the page's buttons.
- **The 3-button row is gone.** Profile lives in the hamburger; Org settings is now a pencil-shaped hint (the Edit Dashboard pencil) plus the dedicated `/app/org-settings` page. The sub-card per-org list is gone too — the org picker dialog (see below) is the single switcher.

### Org picker

Replaces the inline org-switcher list in the hamburger. Two modes:

| Mode | Mounted on | Content per row | Trigger |
|---|---|---|---|
| `simple` | Every signed-in `/app/*` page (mounted in `renderShell`) | avatar initial + org name + role chip + active check | Hamburger → "Switch organization" item |
| `rich` | Only `/app/org-settings` (single-org user: button hidden) | + bid/customer/prospect count sub-stats (3 `COUNT(*)` queries by org, skipped for single-org users) | "Switch organization" button in the page head |

Both use the same `<dialog>` + `showModal()` pattern as the bid-workspace pickers. Click row → POST `/api/orgs/switch` → cache-bust + reload. The new-org creation path stays in `/app/org-settings` (no "+ New org" trigger in the picker — per the user's call, the picker is a switcher, not a creator).

### App footer (new)

Replaces the 11 feature cards. Mounted in `renderShell` on every signed-in `/app/*` page, after `</main>`. 11 rounded pill buttons in a centered, gapped row:

```
Customers · Buildings · Profiles · Prospects · Bids · Invoices · Schedule · Timesheet · Team · Pipeline · Lost
```

Reuses the global `.btn` class (pill + glassy translucent bg + inset highlight + box-shadow glow + hover lift). On the cream section, the auto-flip tints the bg dark; the text is white (`#FFFFFF !important` to override the .btn default `var(--paper)` cream). Mobile: tighter padding, smaller gap.

### The lavender-pill button style (new global visual)

Replaces the stale RebeccaPurple primary buttons across the page. Same lavender family as the Account card's icon-pills:

| Property | Value |
|---|---|
| Background | `rgba(167, 139, 250, 0.22)` (rest), `rgba(167, 139, 250, 0.32)` (hover) |
| Text | `#5a2ca0` |
| Border-radius | `9999px` (full pill) |
| Padding | `6px 14px` (small) / `0 22px 0 14px` (icon-pill, 56px tall) |
| Inset highlight | `inset 0 -2px 4px rgba(0,0,0,0.08), inset 0 2px 3px rgba(255,255,255,0.5)` |
| Box-shadow | `0 1px 2px rgba(0,0,0,0.12)` (rest), `0 4px 8px rgba(0,0,0,0.15)` (hover) |
| Transition | `transform 120ms ease, box-shadow 120ms ease, background 120ms ease` |
| Hover transform | `translateY(-1px)` |

Applied to:
- `.dash-empty-cta` (every widget empty-state CTA — "Build your first bid →", "Create a bid →", "Schedule a visit →", "Add a prospect →", "See invoices →", "Import existing bids →")
- `.dash-flow-cta` (every playbook bottom CTA — "Add a price profile →", "Open the bid calculator →", "Send via TidySuite →", "Watch the pipeline →")
- `.onb-cta` (every onboarding step CTA — "Add customer", "Build a bid", "Generate PDF", "Mark as sent")
- `.app-footer-link` (every footer pill)
- `.icon-pill` (Account card primary actions)
- `.onb-marker` (the 32×32 step indicator circles — lavender tint, deeper lavender when done)

The class names stayed; the CSS got rewritten. No HTML churn. The `!important` overrides win over the cream-section `.btn` auto-flip so the dark-tinted gradient is replaced by the lavender tint. Result: every primary action on the dashboard reads as one button family, not four competing variants.

### Playbook card heads (small new affordance)

Each of the 4 Tidy playbook cards now has an icon-circle button on the right of the head. Themed by stage action:
- Setup = `+` (add the prereqs)
- Build = `→` (go to the calculator)
- Send = `↑` (send the bid)
- Track = `✓` (mark outcomes)

48×48, smaller than the Account card's 56×56. Same `.icon-circle` lavender visual. Links to the first step of each stage (same href as the bottom CTA).

### Pencil icon fix

The original pencil SVG path (`M11.5 2.5l2 2-8 8H3.5v-2l8-8z`) drew a parallelogram in the upper-left quadrant of the 24×24 viewBox, so the visible content sat at (8.5, 7.5) while the viewBox center is (12, 12). Replaced with the Heroicons `pencil-square` outline that fills the viewBox evenly. The `.icon-circle svg` size went from 28×28 to 32×32 so the pencil reads as a pencil at a glance.

### Feature cards: dead

`lib/dashboard-feature-cards.ts` is orphaned. The `renderFeatureCards()` call is removed from `renderDashboardV2`. The 11-card grid section is gone. The "Jump to a feature" heading is gone. The app footer is the sole "Jump to a list" surface now. The catalog + renderer stay in the file so a future PR can repurpose the catalog or delete the file.

### Operational notes for the next session

- **The "first 14 days" onboarding checklist** is also re-skinned to the lavender family. The 4 step markers (32×32 circles with 1/2/3/4 or a checkmark) moved from filled RebeccaPurple to lavender-tint, with a deeper-lavender done state. Stale-but-fixed alongside the rest.
- **The legacy `renderDashboard` function** in `app/src/routes/app.ts` is still dead code (per the v0.9.2 transition-rule removal in `dashboard-render.ts:114`). Left untouched. If you want to delete it, follow the unused-orphan rule — grep for callers first.
- **The `onb-cta` button** is the only `.btn` (not `.dash-btn`) CTA on the dashboard now. The override CSS is in `renderOnboardingChecklist`'s inline `<style>` block in `app/src/routes/app.ts:2094-2110` — keep it there, don't lift it to PAGE_CSS (it's a per-page concern).
