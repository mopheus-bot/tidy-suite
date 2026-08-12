# NAV-RESTRUCTURE.md — Topnav + URL hierarchy + popup pattern

> **Status:** spec, awaiting sign-off · 2026-08-11. Bid Generator tab-subnav update 2026-08-12.
> **Author:** Morgan Getkin (with user sign-off)
> **Pairs with:** `PRODUCT.md` §4 · `DESIGN.md` §6 · `DASHBOARD-V2.md` · `V2-PLAN.md` · `BID-GENERATOR.md` (Q11-15: nav override, chooser URL, v1/v2/v3 labels, illustration picks, matchesPrefix)
> **Brand:** Tidy / TidySuite. Not TidySuite. No TidySuite monogram anywhere.
> **Audience:** Solo dev, future AI coding agents, future maintainers.
> **Distribution:** **INTERNAL** — not for client distribution.

---

## 0. Context (read first)

The signed-in topnav currently carries 12 items + the hamburger. That's a sea of amber words in a row. The dashboard already provides 11 feature cards covering every page in `/app/*`. The topnav duplicates the dashboard's role and adds visual noise to the operator's daily scan.

This doc locks in the new structure:

1. **Topnav: 3-4 high-level tabs** — each tab is a domain, not a single page.
2. **URLs follow a file-path hierarchy** — `/app/pipeline/customers/:id/buildings/:buildingId` is the path; the popup renders the surface.
3. **Detail view AND add are modal popups** — both served by query params on the parent page, not separate URLs.
4. **Inline editing is the default for every property on every entity** — only specific things get a different pattern.
5. **Visual standard is the prospects list page** — cream cards, filter bar at top, data-attribute-encoded rows, inline transitions, popups served from data attrs.

The restructure cuts the number of distinct URL surfaces per entity from ~4 to ~1, which is roughly a 50% cut in pages to maintain.

---

## 1. Topnav (locked)

**Order:** Pipeline → Team → Invoicing → Dashboard

**3-tab or 4-tab?** Default: **4 tabs** (`[Pipeline] [Team] [Invoicing] [Dashboard]`). Dashboard is the in-app `/app` home — different from the marketing `/` landing — so it gets an explicit tab. The brand mark (TidySuite wordmark) goes to `/`.

| Tab | URL | What it is |
|---|---|---|
| **Pipeline** | `/app/pipeline` | The workflow hub. Kanban view as the default; sub-routes for customers, prospects, bids, profiles, lost. |
| **Team** | `/app/team` | The people surface. Members, crews, schedule, timesheet, role assignment. |
| **Invoicing** | `/app/money` | Money. Invoices as the default; sub-route for contracts (when M1 ships). |
| **Dashboard** | `/app` | The in-app home. Widgets, KPIs, process flows, feature cards. |

**Hamburger (right side, unchanged shape, Billing already added 2026-08-11):**

- Switch organization (only when `orgs.length > 1`)
- Profile · Settings · Billing · Concierge
- Sign out

---

## 2. URL hierarchy

Each tab is a directory under `/app/`. Sub-resources are nested by ownership, not by UI surface.

```
/app                            → Dashboard (tab 1, default in-app home)

/app/pipeline/                  → kanban view (the default Pipeline page)
  /app/pipeline/bids/           → bids list
    /app/pipeline/bids/new      → create (popup on bids list, ?new=1)
    /app/pipeline/bids/:id      → detail (popup, ?bid=:id)
  /app/pipeline/customers/      → customers list
    /app/pipeline/customers/:id → detail (popup, ?customer=:id)
      ?building=:buildingId     → building popup (nested)
      ?profile=:profileId       → price-profile popup (the rate this customer uses)
  /app/pipeline/prospects/      → prospects list
    /app/pipeline/prospects/:id → detail (popup, ?prospect=:id)
      ?profile=:profileId       → price-profile popup
  /app/pipeline/profiles/       → global rate library (the only place profiles are managed as a set)
  /app/pipeline/lost/           → lost-bids re-engage (replaces /app/lost-bids)

/app/team/                      → members list (the default Team page)
  /app/team/members/:id         → member detail (popup, ?member=:id)
  /app/team/crews/              → crew teams list (M3)
    /app/team/crews/:id         → crew detail (popup, ?crew=:id)
  /app/team/schedule/           → week view (M3, replaces /app/schedule)
  /app/team/timesheet/          → timesheet (M3, replaces /app/timesheet)
  /app/team/invite/             → invite flow

/app/money/                     → invoices list (the default Money page)
  /app/money/invoices/:id       → invoice detail (popup, ?invoice=:id)
  /app/money/contracts/         → contracts (v2 M1, deferred, route not registered)
  /app/money/contracts/:id      → contract detail (v2 M1, deferred)

# Crew surface (M3, separate auth — magic-link, not session)
# Lives OUTSIDE the /app/team/ hierarchy because the user is different
# (the field worker, not the office).
  /app/crew/                    → today's jobs (crew landing)
  /app/crew/schedule/           → this week
  /app/crew/history/            → past 30 days
  /app/crew/me/                 → profile + clocked-in status
  /app/crew/sign-in/            → magic-link request

# Hamburger
  /app/profile
  /app/org-settings
  /app/billing
  /app/concierge

# Public / internal (unchanged)
  /share/:token
  /pay/:invoiceId
  /invite/:token
  /admin
  /app/admin/concierge
```

**Note on `/app/team` vs `/app/team/members/:id`:** the default `/app/team` is the members list. There is no separate "members" sub-route — the list IS the default. Sub-routes only exist for entities that have their own list distinct from the parent (crews, schedule, timesheet).

---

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
- **Back button behaves like navigation.** The bfcache + cache-buster pattern from PR 4 still applies (the existing bfcache/beforeunload fix).
- **Refresh restores state.** URL is the source of truth.
- **Share-link works.** A link to `/app/pipeline/customers/?customer=cust_123` opens the popup for that customer.
- **Halves the pages to maintain.** Each entity goes from 4 surfaces (list, detail, new, edit) to 1 + a popup.

### 3.3 Visual standard — the prospects list page

**Reference implementation: `/app/pipeline/prospects/` (the new home of `app-prospects.ts`).** Every list page follows this pattern:

- **Filter bar at the top of a cream card:** title + count + filter links + sort dropdown + search. All in one row.
- **Empty state:** a separate card with a CTA. Never a dead-end "Nothing here."
- **Each row is a card with data attributes** carrying every field the popup needs. Click a row → popup opens from the data attrs, no extra fetch.
- **Inline transitions on cards** (e.g. status pills with a dropdown of allowed transitions). The pill click opens a small menu, picks a value, patches the server, updates the row.
- **Popup rendered from data attrs** — single source of truth, no client-side state divergence.

### 3.4 The "richer popup" exceptions

Two entities need richer popups than the flat "view + edit fields" pattern:

- **Bids** — the popup includes a sub-list of line items. Each line item is editable inline within the popup. The line-item add is itself a small form within the popup. This is "the bid workspace inside a popup."
- **Invoices** — the popup includes payment history (a list of payments) + the line items + the aging state. Richer than a flat edit.

Everything else is a flat popup. The visual shell is the same; the content density differs.

### 3.5 The "full page" exceptions

These stay as full pages, not popups:

- **Bid PDF preview** — the PDF is the whole point. A popup can't host an iframe-sized document meaningfully.
- **Customer-facing `/share/:token`** — already exists, different audience (the customer, not the operator).
- **Crew surface `/app/crew/*`** — separate user, separate auth, mobile-first. Not part of the office's nav.
- **The Bid Generator workspace itself** — see `BID-GENERATOR.md`. Three-column layout with live PDF preview. The workspace IS the page; the bid is the popup on it.

### 3.6 What does NOT get a popup

- **List pages themselves** — they're the canonical URL.
- **Brand-mark → / navigation** — that's a redirect to marketing, not a popup.
- **Cross-tab links** — clicking a customer name in the invoices popup takes you to `/app/pipeline/customers/?customer=:id` (a new page, not a nested popup). Don't nest popups across tabs.

### 3.7 Form-parity refinements (v0.12.18–20, locked 2026-08-12)

The popup pattern in §3 is the structural recipe (one URL, query
params, inline edit). The form-parity refinements are the visual
recipe that every entity-popup on `/app/*` now follows. Three
shipped iterations — all on `tidyhq.app` 2026-08-12 — converged on
one canonical row layout. See `DESIGN.md` §5.1c for the full CSS
spec; this section is the "why" and "what to do when adding a new
popup."

**v0.12.18 — Form-parity v1 (the basics):** the form-section label
inside the popup flipped from right-aligned to left-aligned (eyebrow
size: 14px monospace, uppercase, 0.06em letter-spacing). The
form-section and form-footer inside the popup were compacted for
visual rhythm. The bid popup's action strip merged INTO the
form-footer-right (alongside "View full bid →") — the separate
`entity-popup-actions` div is now omitted via the `renderActions`
check. The page-side JS still finds every action via
`querySelectorAll('[data-action^="popup-"]')` so the move didn't
require JS changes.

**v0.12.19 — Form-parity v2 (right-bound values + "Enter Text" + wider bid):**
the form-row switched from `grid 1fr auto auto` to `display: flex`
with `flex: 1 1 auto` on the label and `flex: 0 0 auto; margin-left:
auto` on the form-mode div. The suffix moved INSIDE the form-mode
view/create div (rendered before the form-value), so the row reads
"Wage: $/hr 22.50" instead of "Wage: 22.50 $/hr". The empty-field
"Enter Text" helper added via `.form-value:empty::before { content:
'Enter Text'; }`. The bid popup bumped to 960px max-width (default
720px) because 9-10 form rows + Pricing + 4-8 action buttons
cramped at 720px. Dashboard "Import" buttons renamed to "Import Data"
in `app/src/routes/app.ts:168-173` and
`app/src/lib/dashboard-render.ts:363`.

**v0.12.20 — Form-parity v3 (fixed columns + bigger clickable field + footer spacing):**
the flex layout was content-sized (the value column was `auto`, so
long values pushed it wider than short values, making the form look
uneven). v0.12.20 switched the form-row to a fixed-column grid:
`grid-template-columns: 35% 1fr`. Every row has the same column
layout regardless of value text length. The form-value became a
visibly padded inline-block box (`padding: 6px 12px; min-width: 100px;
background: rgba(0,0,0,0.02); border: 1px solid rgba(0,0,0,0.08)`)
so empty fields are obviously clickable — the "Enter Text" helper
text sits inside this padded box, extending the clickable area to
the full 65% column width. The form-mode cell switched from
`display: flex` to `display: block; text-align: right` (flex
containers convert inline-block children to block-level flex items
that fill the column). The form-footer got more even spacing:
`margin-top: 32px; padding-top: 20px; padding-bottom: 32px` — total
72px between the last button and the card's bottom edge.

**When you add a new entity-popup, follow the recipe in
`DESIGN.md` §5.1c.** The full CSS spec is there. The shared helper
is `renderEntityFieldRow()` in `app/src/lib/entity-popup.ts`, which
emits the suffix inside the form-mode view/create divs and outputs
the form-value span. The `readEntityFromCardWithForm()` wrapper (in
the same file) supports camelCase data-attr lookups; the base
`readEntityFromCard()` does NOT — use the wrapper for new popups.
The `FieldRowOpts.inputType` union now includes
`'datetime-local' | 'date' | 'time'` for schedule entry popups.

**The bespoke popups not on the form-parity pattern:** customers,
buildings, invoices, and lost-bids still have their own bespoke
popups (predate the v0.12.18-20 form-parity era). They can be
migrated to the form-parity helper for consistency — the helper is
universal and the CSS applies to any `.entity-popup-body` — but
the migration is deferred. The bid popup is the only one that uses
the form-parity pattern + a per-entity card width override; the
others use the form-parity pattern at the default 720px.

---

## 4. Inline edit — the default

**Every property on every entity is inline-editable by default.** The user clicks a cell (or a clearly-marked region), the field becomes an input, blur saves.

**Only specific things get a different pattern:**

- **Bid line items** — rich editor inside the bid popup (table of line items, each row editable).
- **Customer / building logos** — image upload widget.
- **Bid PDF preview** — read-only iframe.
- **Profile / building data-entry inside a customer page** — the popup itself IS the inline edit, not a cell.

**What this means in practice:**

- A customer's `name`, `contactName`, `contactEmail`, `contactPhone`, `notes` are all inline-editable on the customer popup. Click a value, edit, blur to save.
- A building's `name`, `address`, `sqft`, `numRooms`, `segment`, `notes` are all inline-editable on the building popup.
- A bid's `title`, `coverSubtitle`, `visitsPerMonth`, `status` are all inline-editable on the bid popup (line items are the special case).

**The visual indicator:** a subtle pencil icon or dotted underline appears on hover for inline-editable cells. The cell becomes a `<input>` or `<select>` on click. Blur or `Enter` saves. `Esc` cancels.

---

## 5. What "kills" / what survives

The user's question: "any old, stale, or unused pages after this need to either be worked in, accessible, or killed."

### 5.1 Kills (top-level destinations that go away)

| Old route | New home | Reason |
|---|---|---|
| `/app/buildings` | Inside `/app/pipeline/customers/?customer=:id?building=:id` | Buildings are properties of customers. The global "all buildings" list is mostly noise. |
| `/app/lost-bids` | `/app/pipeline/lost` | Lives inside Pipeline. |
| `/app/schedule` (M3) | `/app/team/schedule` | Schedule is part of the people surface. |
| `/app/timesheet` (M3) | `/app/team/timesheet` | Timekeeping is part of the people surface. |

### 5.2 Survives as a top-level destination

| Route | New home | Reason |
|---|---|---|
| `/app/profiles` | `/app/pipeline/profiles` | The rate library IS a global resource. Operators maintain a library of profiles and assign them to customers. |
| `/app/import` | Stays as `/app/import` (single use, reachable from Dashboard card) | CSV import is a one-time onboarding action. Doesn't need a tab. |
| `/app/admin/concierge` | Stays | Internal TidySuite-team tool. |
| `/admin` | Stays | Internal admin. |
| `/share`, `/pay`, `/invite` | Stays | Public. Different audience. |

### 5.3 The redirect map

PR 1 (the URL move) registers redirects for every old URL → new URL. The site stays live throughout the migration.

| Old | New |
|---|---|
| `/app/customers` | `/app/pipeline/customers` (301) |
| `/app/customers/:id` | `/app/pipeline/customers?customer=:id` (301) |
| `/app/customers/:id/buildings` | `/app/pipeline/customers?customer=:id` (301, opens customer popup with buildings tab) |
| `/app/prospects` | `/app/pipeline/prospects` (301) |
| `/app/prospects/:id` | `/app/pipeline/prospects?prospect=:id` (301) |
| `/app/bids` | `/app/pipeline/bids` (301) |
| `/app/bids/new` | `/app/pipeline/bids?new=1` (301) |
| `/app/bids/:id` | `/app/pipeline/bids?bid=:id` (301) |
| `/app/pipeline` | `/app/pipeline` (no change) |
| `/app/profiles` | `/app/pipeline/profiles` (301) |
| `/app/lost-bids` | `/app/pipeline/lost` (301) |
| `/app/buildings` | `/app/pipeline/customers` (301, "Buildings live inside customers") |
| `/app/buildings/:id` | `/app/pipeline/customers?customer=:customerId&building=:id` (301) |
| `/app/invoices` | `/app/money` (301) |
| `/app/invoices/:id` | `/app/money?invoice=:id` (301) |
| `/app/team` | `/app/team` (no change) |
| `/app/team/invite` | `/app/team?invite=1` (301) |
| `/app/schedule` (M3) | `/app/team/schedule` (301) |
| `/app/schedule/new` (M3) | `/app/team/schedule?new=1` (301) |
| `/app/schedule/:id` (M3) | `/app/team/schedule?entry=:id` (301) |
| `/app/timesheet` (M3) | `/app/team/timesheet` (301) |

**All redirects are 301 (permanent).** The old URLs are deprecated; the new URLs are the canonical.

### 5.4 Nothing else is "dead"

Every existing page is reachable and has a use. The only "kill" is `/app/buildings` top-level. Everything else is a URL move, not a feature removal.

---

## 6. Build order (4 PRs)

Each PR is independently shippable. The site stays live throughout (PR 1 ships redirects so old URLs still work).

### PR 1 — URL move + tab restructure

- Add the new route mounts: `/app/pipeline/*`, `/app/team/*`, `/app/money/*`.
- Keep the OLD route mounts (still serves the same pages) with 301 redirects to the new URLs.
- Update `APP_TOPNAV` in `src/lib/page.ts` to: `[Pipeline, Team, Invoicing, Dashboard]`.
- Add the tab sub-nav renderers (a `<nav class="tab-subnav">` component) used inside each tab's default page.
- Add the per-entity popup infrastructure: a `<dialog data-entity-popup>` element + the JS that reads query params and opens the right popup.
- Update dashboard feature cards to point at the new URLs.

**No visual redesign yet** — this is purely a URL move. Same pages, new addresses.

**Tests:** redirect tests (old → new, no infinite loops), topnav tests (4 items, correct order, no Billing).

### PR 2 — The popup pattern on the prospects page (reference implementation)

- Refactor `/app/pipeline/prospects` to follow the canonical pattern: cream card list + data-attribute-encoded rows + popup.
- The popup serves BOTH the detail view AND the new-prospect form. The "New" CTA opens the same popup with empty fields.
- Inline status transitions stay (already on prospects).
- Lock the pattern — every other list page follows this exact shape.

**Tests:** popup open/close, query-param activation, refresh restores, back button closes, inline edit + blur saves.

### PR 3 — The popup pattern on the other list pages

Refactor each list page to the canonical pattern:

- `/app/pipeline/customers` — popup for detail + new.
- `/app/pipeline/bids` — the "richer popup" pattern (line items sub-list inside the popup).
- `/app/pipeline/profiles` — popup for detail + new.
- `/app/pipeline/lost` — popup for detail (re-engage actions inline).
- `/app/team` (members) — popup for detail + new (invite stays as a separate flow).
- `/app/money` (invoices) — the "richer popup" pattern (payment history inside).

Each is a separate commit. The prospects refactor is the reference; subsequent pages can be done in parallel or sequentially.

### PR 4 — M3 mounts at the new URLs

- When M3 ships, the office-side schedule + timesheet routes mount at `/app/team/schedule/*` and `/app/team/timesheet/*` (NOT `/app/schedule/*` and `/app/timesheet/*`).
- The old `/app/schedule/*` and `/app/timesheet/*` URLs get 301 redirects.
- The crew surface stays at `/app/crew/*` (different auth).

---

## 6a. Pipeline tab-subnav shape (locked 2026-08-12)

The Pipeline tab's sub-nav (the pill bar that sits below the page-head on every Pipeline page) is the SAME on every page in the section. The items are exported as `PIPELINE_SUBNAV_ITEMS` from `app/src/lib/page.ts` and rendered via the `PIPELINE_SUBNAV(currentPath)` helper. Every Pipeline page calls it.

| Label | href | matchesPrefix (active-state override) |
|---|---|---|
| Pipeline | `/app/pipeline` | — |
| **Bid Generator** | `/app/pipeline/bids/generator` | `/app/pipeline/bids` *(so the tab is active on both the chooser AND the bids list)* |
| Customers | `/app/pipeline/customers` | — |
| Prospects | `/app/pipeline/prospects` | — |
| Profiles | `/app/pipeline/profiles` | — |
| Lost | `/app/pipeline/lost` | — |

**Why "Bid Generator" instead of "Bids":** per the Bid Generator nav override (locked 2026-08-12, see `BID-GENERATOR.md` Q11), the tab now points to the new chooser (`/app/pipeline/bids/generator`). The bids LIST is reachable only via the **"All Bids"** button on the Pipeline page (replaces the old "List view" button).

**Why `matchesPrefix`:** the "Bid Generator" tab points to the chooser, but the bids list (`/app/pipeline/bids`) is part of the same section. Without the override, the active state would fall through to "Pipeline" (the longest prefix match). With `matchesPrefix: '/app/pipeline/bids'`, the active-state matcher uses that prefix instead of the href, so the tab stays lit on BOTH the chooser and the list.

**Matching logic update (2026-08-12):** the `TabSubnavItem` type in `app/src/lib/page.ts` has a new optional `matchesPrefix` field:

```ts
type TabSubnavItem = {
  href: string;
  label: string;
  matchesPrefix?: string;  // overrides the URL used for active-state matching
};
```

`renderTabSubnav` uses `matchesPrefix ?? href` for the longest-prefix-match logic. Other sections (Team, Invoicing/Dashboard) don't use `matchesPrefix` — exact + prefix-with-slash matching is sufficient there.

**Used by:** `app/src/routes/app-bids-pipeline.ts` (kanban), `app/src/routes/app-bids.ts` (bids list), `app/src/routes/app-bid-generator.ts` (chooser), `app/src/routes/app-customers.ts`, `app/src/routes/app-prospects.ts`, `app/src/routes/app-profiles.ts`, `app/src/routes/app-lost-bids.ts`. 7 files total.

---

## 7. Decisions locked

| # | Decision | Locked by | Date |
|---|---|---|---|
| 1 | Topnav: `[Pipeline] [Team] [Invoicing] [Dashboard]`, 4 tabs | User 2026-08-11 | 2026-08-11 |
| 2 | Third tab name: **Invoicing** (not Money, Finance, Books) | User 2026-08-11 | 2026-08-11 |
| 3 | Detail view AND add are modal popups. Inline edit on detail popup. | User 2026-08-11 | 2026-08-11 |
| 4 | Inline edit is the default for every property on every entity. Only specific things get a different pattern. | User 2026-08-11 | 2026-08-11 |
| 5 | Visual standard: the prospects list page. Filter bar + cream card list + data-attribute rows + popups. | User 2026-08-11 | 2026-08-11 |
| 6 | Buildings: kill top-level destination, live inside customers as a sub-resource. | User 2026-08-11 | 2026-08-11 |
| 7 | Profiles: keep as a global rate library at `/app/pipeline/profiles`. | User 2026-08-11 | 2026-08-11 |
| 8 | Crew surface stays at `/app/crew/*` (separate auth, mobile-web). | User 2026-08-11 | 2026-08-11 |
| 9 | Schedule + Timesheet live under Team (`/app/team/schedule`, `/app/team/timesheet`). | User 2026-08-11 | 2026-08-11 |
| 10 | Hamburger: Profile · Settings · Billing · Concierge · Sign out. Billing already moved 2026-08-11. | User 2026-08-11 | 2026-08-11 |
| 11 | Contracts: deferred to v2 M1. URL forward-compat only (no route registered). | User 2026-08-11 | 2026-08-11 |
| 12 | All old URLs get 301 redirects to the new URLs. The site stays live throughout. | User 2026-08-11 | 2026-08-11 |
| 13 | **Pipeline tab-subnav update (2026-08-12):** "Bids" item renamed to **"Bid Generator"** and repointed to `/app/pipeline/bids/generator` (the chooser). Bids list is reachable only via the "All Bids" button on the Pipeline page. `PIPELINE_SUBNAV_ITEMS` extracted to `app/src/lib/page.ts` as the shared constant. `matchesPrefix` field added to `TabSubnavItem` to keep the tab active on both the chooser and the list. | User 2026-08-12 | 2026-08-12 |
| 14 | **Form-parity refinements (v0.12.18–20, 2026-08-12):** every entity-popup follows one canonical row layout — fixed 35% / 65% grid columns, padded form-value box with "Enter Text" empty-field helper, suffix before value, even form-footer spacing (32/20/32), per-entity max-width (default 720px, bid 960px), action buttons merged into form-footer-right. See `DESIGN.md` §5.1c for the full CSS spec. | User 2026-08-12 | 2026-08-12 |

## 8. Open questions

None — all decisions locked 2026-08-12. Sign-off is on the model.

## 9. Sign-off checklist

- [x] User confirms 4-tab topnav (`[Pipeline] [Team] [Invoicing] [Dashboard]`). *(locked 2026-08-11)*
- [x] User confirms the URL hierarchy in §2. *(locked 2026-08-11)*
- [x] User confirms the popup pattern in §3 (detail = popup, add = popup, inline edit default). *(locked 2026-08-11)*
- [x] User confirms the prospects list page as the visual standard. *(locked 2026-08-11)*
- [x] User confirms the redirect map in §5.3. *(locked 2026-08-11)*
- [x] User confirms nothing in the current route inventory is "dead" (only `/app/buildings` top-level is killed). *(locked 2026-08-11)*
- [x] User confirms the Pipeline tab-subnav update (PR 0, 2026-08-12). *(locked 2026-08-12)*
- [ ] User confirms the popup pattern in §3 (detail = popup, add = popup, inline edit default).
- [ ] User confirms the prospects list page as the visual standard.
- [ ] User confirms the redirect map in §5.3.
- [ ] User confirms the build order in §6.
- [ ] User confirms nothing in the current route inventory is "dead" (only `/app/buildings` top-level is killed).

## 10. Cross-references

- `PRODUCT.md` §3 (target customer) — explains who uses the tabs.
- `DESIGN.md` §3 (auth + org model) — explains how the active-org cookie affects tab rendering.
- `DESIGN.md` §4 (API surface) — the API routes mostly don't change; this doc is about UI surface.
- `DASHBOARD-V2.md` — the dashboard cards re-render to point at the new URLs in PR 1.
- `BID-GENERATOR.md` — the bid creation flow is its own surface inside `/app/pipeline/bids/new` (or `/app/pipeline/bids?new=1`).
- `V2-PLAN.md` — M3 (scheduling + timekeeping) uses the new Team sub-routes when it ships.
- `LLM-SHIFT-PLAN.md` — the AI tier gates (Pro + Corporate only) are referenced for the Bid Generator's LLM chat mode.

---

**End of nav restructure spec. Next step: sign-off, then PR 1 (URL move + redirects + topnav update).**
