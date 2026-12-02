# NAV-RESTRUCTURE.md — Topnav + URL hierarchy + popup pattern

> **Status (2026-08-12):** SHIPPED. Topnav, URL hierarchy, popup pattern, inline-edit-by-default, and form-parity refinements (v0.12.18-20) all live. Bid Generator tab-subnav update shipped 2026-08-12.
> **Author:** Morgan Getkin (AI-assisted; AI-assisted)
> **Pairs with:** `PRODUCT.md` §4 · `DESIGN.md` §6 · [`DASHBOARD-V2.md`](./DASHBOARD-V2.md) · [`V2-PLAN.md`](./V2-PLAN.md) · [`BID-GENERATOR.md`](./BID-GENERATOR.md) (Q11-15: nav override, chooser URL, v1/v2/v3 labels, illustration picks, matchesPrefix)
> **Brand:** Tidy / TidySuite. Not TidySuite. No TidySuite monogram anywhere.
> **Audience:** Solo dev, future AI coding agents, future maintainers.
> **Distribution:** **INTERNAL** — not for client distribution.

## 0. Context (read first)

The signed-in topnav was 12 items + the hamburger. The dashboard already provides 11+ feature cards (now the app footer) covering every page in `/app/*`. The topnav duplicates the dashboard's role and adds visual noise.

This doc locked in the new structure:

1. **Topnav: 4 high-level tabs** — each tab is a domain, not a single page.
2. **URLs follow a file-path hierarchy** — `/app/pipeline/customers/:id/buildings/:buildingId` is the path; the popup renders the surface.
3. **Detail view AND add are modal popups** — both served by query params on the parent page, not separate URLs.
4. **Inline editing is the default for every property on every entity** — only specific things get a different pattern.
5. **Visual standard is the prospects list page** — cream cards, filter bar at top, data-attribute-encoded rows, inline transitions, popups served from data attrs.

The restructure cut the number of distinct URL surfaces per entity from ~4 to ~1, roughly a 50% cut in pages to maintain.

## 1. Topnav (locked)

**Order:** Pipeline → Team → Invoicing → Dashboard

| Tab | URL | What it is |
|---|---|---|
| **Pipeline** | `/app/pipeline` | The workflow hub. Kanban view as the default; sub-routes for customers, prospects, bids, profiles, lost. |
| **Team** | `/app/team` | The people surface. Members, crews, schedule, timesheet, role assignment. |
| **Invoicing** | `/app/money` | Money. Invoices as the default; sub-route for contracts (when M1 ships). |
| **Dashboard** | `/app` | The in-app home. Widgets, KPIs, process flows, app footer. |

**Hamburger (right side):** Switch organization (when `orgs.length > 1`) · Profile · Settings · Billing · Concierge · Sign out.

## 2. URL hierarchy

Each tab is a directory under `/app/`. Sub-resources are nested by ownership, not by UI surface.

```
/app                            → Dashboard (tab 4, default in-app home)

/app/pipeline/                  → kanban view (the default Pipeline page)
  /app/pipeline/bids/           → bids list
    /app/pipeline/bids/new      → create (popup on bids list, ?new=1)
    /app/pipeline/bids/generator → Bid Generator chooser (the new bid entry point)
    /app/pipeline/bids/:id      → detail (popup, ?bid=:id)
  /app/pipeline/customers/      → customers list
    /app/pipeline/customers/:id → detail (popup, ?customer=:id)
      ?building=:buildingId     → building popup (nested)
      ?profile=:profileId       → price-profile popup
  /app/pipeline/prospects/      → prospects list
  /app/pipeline/profiles/       → global rate library
  /app/pipeline/lost/           → lost-bids re-engage

/app/team/                      → members list (the default Team page)
  /app/team/crews/              → crew teams list (M3)
  /app/team/schedule/           → week view (M3, replaces /app/schedule)
  /app/team/timesheet/          → timesheet (M3, replaces /app/timesheet)
  /app/team/invite/             → invite flow

/app/money/                     → invoices list (the default Money page)
  /app/money/invoices/:id       → invoice detail (popup, ?invoice=:id)
  /app/money/contracts/         → contracts (v2 M1, deferred)

# Crew surface (M3, separate auth — magic-link, not session)
# Lives OUTSIDE /app/team/ because the user is different.
  /app/crew/                    → today's jobs (crew landing)
  /app/crew/sign-in/            → magic-link request
  /app/crew/schedule/           → this week
  /app/crew/history/            → past 30 days
  /app/crew/me/                 → profile + clocked-in status

# Hamburger destinations
  /app/profile
  /app/org-settings
  /app/billing
  /app/concierge

# Public / internal (unchanged)
  /share/:token  /pay/:invoiceId  /invite/:token  /admin  /app/admin/concierge
```

## 3. The popup pattern (the load-bearing principle)

**Every entity has one canonical URL. Detail view AND add are popups on that URL, activated by query param.**

### 3.1 Read

```
/app/pipeline/customers/                              ← the list (always rendered)
/app/pipeline/customers/?customer=cust_123             ← customer detail popup
/app/pipeline/customers/?customer=cust_123&building=bld_456    ← building popup nested
```

**Same URL, different state.** The list page reads the query params, opens the right popup(s), and the user navigates with their browser back button as if it were a separate URL — but it's the same page rendering.

### 3.2 Why this works

- **One canonical URL per entity.** No "list, detail, new, edit" — just the list with state.
- **Back button behaves like navigation.** The bfcache + cache-buster pattern from PR 4 still applies.
- **Refresh restores state.** URL is the source of truth.
- **Share-link works.** A link to `/app/pipeline/customers/?customer=cust_123` opens the popup for that customer.
- **Halves the pages to maintain.** Each entity goes from 4 surfaces (list, detail, new, edit) to 1 + a popup.

### 3.3 Visual standard — the prospects list page

**Reference implementation: `/app/pipeline/prospects/`.** Every list page follows this pattern:

- **Filter bar at the top of a cream card:** title + count + filter links + sort dropdown + search. All in one row.
- **Empty state:** a separate card with a CTA. Never a dead-end "Nothing here."
- **Each row is a card with data attributes** carrying every field the popup needs. Click a row → popup opens from the data attrs, no extra fetch.
- **Inline transitions on cards** (e.g. status pills with a dropdown of allowed transitions). The pill click opens a small menu, picks a value, patches the server, updates the row.
- **Popup rendered from data attrs** — single source of truth, no client-side state divergence.

### 3.4 The "richer popup" exceptions

Two entities need richer popups than the flat "view + edit fields" pattern:

- **Bids** — the popup includes a sub-list of line items. Each line item is editable inline within the popup. The line-item add is itself a small form within the popup. "The bid workspace inside a popup."
- **Invoices** — the popup includes payment history (a list of payments) + the line items + the aging state.

### 3.5 The "full page" exceptions

These stay as full pages, not popups:

- **Bid PDF preview** — the PDF is the whole point. A popup can't host an iframe-sized document meaningfully.
- **Customer-facing `/share/:token`** — different audience.
- **Crew surface `/app/crew/*`** — separate user, separate auth, mobile-first.
- **The Bid Generator workspace itself** — see [`BID-GENERATOR.md`](./BID-GENERATOR.md). Three-column layout with live PDF preview. The workspace IS the page; the bid is the popup on it.

### 3.6 What does NOT get a popup

- **List pages themselves** — they're the canonical URL.
- **Brand-mark → / navigation** — that's a redirect to marketing, not a popup.
- **Cross-tab links** — clicking a customer name in the invoices popup takes you to `/app/pipeline/customers/?customer=:id` (a new page, not a nested popup).

### 3.7 Form-parity refinements (v0.12.18-20, locked 2026-08-12)

The popup pattern in §3 is the structural recipe. The form-parity refinements are the visual recipe that every entity-popup on `/app/*` follows. See [`DESIGN.md`](./DESIGN.md) §5.1c for the full CSS spec; this section is the "why" and "what to do when adding a new popup."

**v0.12.18 — Form-parity v1 (the basics):** form-section label inside the popup flipped from right-aligned to left-aligned (eyebrow size: 14px monospace, uppercase, 0.06em letter-spacing). The bid popup's action strip merged into the form-footer-right.

**v0.12.19 — Form-parity v2 (right-bound values + "Enter Text" + wider bid):** form-row switched to `display: flex` with `flex: 1 1 auto` on the label and `flex: 0 0 auto; margin-left: auto` on the form-mode div. The suffix moved INSIDE the form-mode view/create div (rendered before the form-value). The empty-field "Enter Text" helper added. The bid popup bumped to 960px max-width (default 720px).

**v0.12.20 — Form-parity v3 (fixed columns + bigger clickable field + footer spacing):** the flex layout was content-sized, so the value column was `auto` and long values pushed it wider than short values. v0.12.20 switched the form-row to a fixed-column grid: `grid-template-columns: 35% 1fr`. The form-value became a visibly padded inline-block box (`padding: 6px 12px; min-width: 100px; background: rgba(0,0,0,0.02); border: 1px solid rgba(0,0,0,0.08)`) so empty fields are obviously clickable. The form-mode cell switched from `display: flex` to `display: block; text-align: right`. The form-footer got more even spacing.

**When you add a new entity-popup, follow the recipe in [`DESIGN.md`](./DESIGN.md) §5.1c.** The full CSS spec is there. The shared helper is `renderEntityFieldRow()` in `app/src/lib/entity-popup.ts`, which emits the suffix inside the form-mode view/create divs and outputs the form-value span. The `readEntityFromCardWithForm()` wrapper (in the same file) supports camelCase data-attr lookups. The `FieldRowOpts.inputType` union includes `'datetime-local' | 'date' | 'time'` for schedule entry popups.

**The bespoke popups not on the form-parity pattern:** customers, buildings, invoices, and lost-bids still have their own bespoke popups (predate the v0.12.18-20 era). They can be migrated to the form-parity helper — the helper is universal and the CSS applies to any `.entity-popup-body` — but the migration is deferred. The bid popup is the only one that uses the form-parity pattern + a per-entity card width override.

## 4. Inline edit — the default

**Every property on every entity is inline-editable by default.** The user clicks a cell (or a clearly-marked region), the field becomes an input, blur saves.

**Only specific things get a different pattern:**

- **Bid line items** — rich editor inside the bid popup (table of line items, each row editable).
- **Customer / building logos** — image upload widget.
- **Bid PDF preview** — read-only iframe.
- **Profile / building data-entry inside a customer page** — the popup itself IS the inline edit, not a cell.

**The visual indicator:** a subtle pencil icon or dotted underline appears on hover for inline-editable cells. The cell becomes a `<input>` or `<select>` on click. Blur or `Enter` saves. `Esc` cancels.

## 5. What "kills" / what survives

| Old route | New home | Reason |
|---|---|---|
| `/app/buildings` | Inside `/app/pipeline/customers/?customer=:id?building=:id` | Buildings are properties of customers. The global "all buildings" list is mostly noise. |
| `/app/lost-bids` | `/app/pipeline/lost` | Lives inside Pipeline. |
| `/app/schedule` (M3) | `/app/team/schedule` | Schedule is part of the people surface. |
| `/app/timesheet` (M3) | `/app/team/timesheet` | Timekeeping is part of the people surface. |
| `/app/profiles` | `/app/pipeline/profiles` | The rate library IS a global resource. |
| `/app/import` | Stays as `/app/import` (reachable from Dashboard card) | CSV import is a one-time onboarding action. |
| `/app/admin/concierge` | Stays | Internal TidySuite-team tool. |
| `/share`, `/pay`, `/invite` | Stays | Public. Different audience. |

### The redirect map (PR 1)

All old URLs get 301 redirects to the new URLs. The site stays live throughout.

| Old | New |
|---|---|
| `/app/customers` | `/app/pipeline/customers` (301) |
| `/app/customers/:id` | `/app/pipeline/customers?customer=:id` (301) |
| `/app/customers/:id/buildings` | `/app/pipeline/customers?customer=:id` (301) |
| `/app/prospects` | `/app/pipeline/prospects` (301) |
| `/app/prospects/:id` | `/app/pipeline/prospects?prospect=:id` (301) |
| `/app/bids` | `/app/pipeline/bids` (301) |
| `/app/bids/new` | `/app/pipeline/bids?new=1` (301) |
| `/app/bids/:id` | `/app/pipeline/bids?bid=:id` (301) |
| `/app/profiles` | `/app/pipeline/profiles` (301) |
| `/app/lost-bids` | `/app/pipeline/lost` (301) |
| `/app/buildings` | `/app/pipeline/customers` (301) |
| `/app/buildings/:id` | `/app/pipeline/customers?customer=:customerId&building=:id` (301) |
| `/app/invoices` | `/app/money` (301) |
| `/app/invoices/:id` | `/app/money?invoice=:id` (301) |
| `/app/team/invite` | `/app/team?invite=1` (301) |
| `/app/schedule` (M3) | `/app/team/schedule` (301) |
| `/app/timesheet` (M3) | `/app/team/timesheet` (301) |

## 6a. Pipeline tab-subnav shape (locked 2026-08-12)

The Pipeline tab's sub-nav (the pill bar that sits below the page-head on every Pipeline page) is the SAME on every page in the section. The items are exported as `PIPELINE_SUBNAV_ITEMS` from `app/src/lib/page.ts` and rendered via the `PIPELINE_SUBNAV(currentPath)` helper.

| Label | href | matchesPrefix (active-state override) |
|---|---|---|
| Pipeline | `/app/pipeline` | — |
| **Bid Generator** | `/app/pipeline/bids/generator` | `/app/pipeline/bids` *(active on both the chooser AND the bids list)* |
| Customers | `/app/pipeline/customers` | — |
| Prospects | `/app/pipeline/prospects` | — |
| Profiles | `/app/pipeline/profiles` | — |
| Lost | `/app/pipeline/lost` | — |

**Why "Bid Generator" instead of "Bids":** per the Bid Generator nav override (locked 2026-08-12, see [`BID-GENERATOR.md`](./BID-GENERATOR.md) Q11), the tab now points to the new chooser (`/app/pipeline/bids/generator`). The bids LIST is reachable only via the **"All Bids"** button on the Pipeline page.

**Why `matchesPrefix`:** the "Bid Generator" tab points to the chooser, but the bids list (`/app/pipeline/bids`) is part of the same section. With `matchesPrefix: '/app/pipeline/bids'`, the active-state matcher uses that prefix instead of the href, so the tab stays lit on BOTH the chooser and the list.

The `TabSubnavItem` type in `app/src/lib/page.ts` has a new optional `matchesPrefix` field:

```ts
type TabSubnavItem = {
  href: string;
  label: string;
  matchesPrefix?: string;  // overrides the URL used for active-state matching
};
```

`renderTabSubnav` uses `matchesPrefix ?? href` for the longest-prefix-match logic. Other sections (Team, Invoicing/Dashboard) don't use `matchesPrefix`.

**Used by:** `app-bids-pipeline.ts` (kanban), `app-bids.ts` (bids list), `app-bid-generator.ts` (chooser), `app-customers.ts`, `app-prospects.ts`, `app-profiles.ts`, `app-lost-bids.ts`. 7 files total.

## 7. Decisions locked (all 14)

| # | Decision | Locked by | Date |
|---|---|---|---|
| 1 | Topnav: `[Pipeline] [Team] [Invoicing] [Dashboard]`, 4 tabs | User | 2026-08-11 |
| 2 | Third tab name: **Invoicing** (not Money, Finance, Books) | User | 2026-08-11 |
| 3 | Detail view AND add are modal popups. Inline edit on detail popup. | User | 2026-08-11 |
| 4 | Inline edit is the default for every property on every entity. | User | 2026-08-11 |
| 5 | Visual standard: the prospects list page. | User | 2026-08-11 |
| 6 | Buildings: kill top-level destination, live inside customers as a sub-resource. | User | 2026-08-11 |
| 7 | Profiles: keep as a global rate library at `/app/pipeline/profiles`. | User | 2026-08-11 |
| 8 | Crew surface stays at `/app/crew/*` (separate auth, mobile-web). | User | 2026-08-11 |
| 9 | Schedule + Timesheet live under Team (`/app/team/schedule`, `/app/team/timesheet`). | User | 2026-08-11 |
| 10 | Hamburger: Profile · Settings · Billing · Concierge · Sign out. | User | 2026-08-11 |
| 11 | Contracts: deferred to v2 M1. URL forward-compat only. | User | 2026-08-11 |
| 12 | All old URLs get 301 redirects to the new URLs. | User | 2026-08-11 |
| 13 | **Pipeline tab-subnav update:** "Bids" item renamed to **"Bid Generator"** and repointed to `/app/pipeline/bids/generator`. `PIPELINE_SUBNAV_ITEMS` extracted as a shared constant. `matchesPrefix` field added to `TabSubnavItem`. | User | 2026-08-12 |
| 14 | **Form-parity refinements (v0.12.18-20):** every entity-popup follows one canonical row layout — fixed 35% / 65% grid columns, padded form-value box with "Enter Text" empty-field helper, suffix before value, even form-footer spacing (32/20/32), per-entity max-width (default 720px, bid 960px), action buttons merged into form-footer-right. See [`DESIGN.md`](./DESIGN.md) §5.1c for the full CSS spec. | User | 2026-08-12 |

## 8. Open questions

None — all decisions locked 2026-08-12. Sign-off is on the model.

## 9. Sign-off checklist

- [x] User confirms 4-tab topnav (`[Pipeline] [Team] [Invoicing] [Dashboard]`). *(locked 2026-08-11)*
- [x] User confirms the URL hierarchy in §2. *(locked 2026-08-11)*
- [x] User confirms the popup pattern in §3. *(locked 2026-08-11)*
- [x] User confirms the prospects list page as the visual standard. *(locked 2026-08-11)*
- [x] User confirms the redirect map in §5.3. *(locked 2026-08-11)*
- [x] User confirms nothing in the current route inventory is "dead" (only `/app/buildings` top-level is killed). *(locked 2026-08-11)*
- [x] User confirms the Pipeline tab-subnav update (PR 0, 2026-08-12). *(locked 2026-08-12)*
- [x] User confirms the form-parity refinements (v0.12.18-20, 2026-08-12). *(locked 2026-08-12)*

## 10. Cross-references

- `PRODUCT.md` §3 (target customer) — explains who uses the tabs.
- `DESIGN.md` §3 (auth + org model) — explains how the active-org cookie affects tab rendering.
- `DESIGN.md` §4 (API surface) — the API routes mostly don't change; this doc is about UI surface.
- `DESIGN.md` §5.1c — the full CSS spec for the form-parity popup pattern.
- [`DASHBOARD-V2.md`](./DASHBOARD-V2.md) — the dashboard cards re-render to point at the new URLs in PR 1.
- [`BID-GENERATOR.md`](./BID-GENERATOR.md) — the bid creation flow is its own surface inside `/app/pipeline/bids/generator` (or `/app/pipeline/bids?new=1`).
- [`V2-PLAN.md`](./V2-PLAN.md) — M3 (scheduling + timekeeping) uses the new Team sub-routes when it ships.
- `archive/2026-08-closed-sessions/LLM-SHIFT-PLAN.md` — the AI tier gates (Pro + Corporate only) are referenced for the Bid Generator's LLM chat mode.
