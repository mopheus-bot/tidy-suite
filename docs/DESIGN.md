# DESIGN.md — Tidy

> **Project name:** Tidy (locked 2026-08-07)
> **Project root:** `tidy/` on disk (renamed from `bid-lite/`)
> **Product line:** TidySuite (NOT the authoring agent; Tidy IS the brand)
> **Author:** Morgan Getkin · 2026-08-07
> **Audience:** Solo developer, future AI coding agents, future maintainers.
> **Distribution:** **INTERNAL** — not for client distribution.
> **Status:** v0.8 — color refresh shipped (purple brand), design doc + growth infra next.

> This document is the **technical spec** for whoever builds or maintains Tidy.
> It pairs with `PRODUCT.md` (scope, phasing, market). When this file is silent
> on product questions, defer to PRODUCT.md. When PRODUCT.md is silent on
> technical questions, defer to this file. When they conflict, this file wins
> on implementation, PRODUCT.md wins on positioning.

---

## 0. Context (Read First)

Tidy is the SaaS arm of TidySuite. The companion to the authoring agent
(the agency arm that builds websites for small businesses). Tidy ships the
software that runs a cleaning business; the authoring agent ships the website that
gets the cleaning business customers in the first place. Together they form
a pipeline: **the authoring agent delivers a site → Tidy manages the customers that
site brings in.**

This doc covers the v0.8 design (week 6 done, week 7 in progress, week 12
internal beta). Free-tier awareness is baked in from day one — every binding
that costs money has a budget ceiling that's an order of magnitude under the
beta's expected load.

### 0.1 Source-of-truth inventory

| Doc | Scope |
|---|---|
| `docs/PRODUCT.md` | North star, customer profile, feature inventory, 12-week phasing, market positioning. **What we're building and why.** |
| `docs/DESIGN.md` (this file) | Tech stack, schema, API, auth, brand tokens, pricing tiers, growth infra (HubSpot, Apollo, trial), PDF template, per-org isolation proof. **How it's built.** |
| `docs/LLM-SHIFT-PLAN.md` | Calculator evolution (Levels 1-3): smart defaults, building templates, "Draft with AI." Per-form metering rules. **How the LLM is integrated.** |
| `app/AGENTS.md` | Repo-level rules (no `any`, no floats for money, no `next build` while `wrangler dev`, etc.). |
| `app/README.md` | Local dev + deploy runbook. |
| `the agency design notes` | The the authoring agent (agency) design doc. Sister project. |

When this doc disagrees with PRODUCT.md, PRODUCT.md wins. When this doc
disagrees with AGENTS.md, AGENTS.md wins (the rules are non-negotiable).

### 0.2 What Tidy is NOT

- **Not the authoring agent.** Different brand, different product. the authoring agent
  builds websites; Tidy is the SaaS those businesses use. The the authoring agent
  monogram NEVER appears on Tidy. The Tidy monogram NEVER appears on TidySuite
  Code deliverables.
- **Not a marketplace.** Tidy is a single-tenant SaaS. Each customer is an
  organization; each organization has its own data. No cross-org data
  leakage, ever.
- **Not a public bid marketplace.** Operators don't see each other's bids.
- **Not a CRM (yet).** The "CRM" feature is week 7+ infra — the HubSpot
  integration is for Tidy's own sales pipeline first, embedded CRM for
  Tidy users later.

---

## 1. Tech Stack (locked 2026-08-07, do not deviate without sign-off)

| Layer | Choice | Why |
|---|---|---|
| Runtime | **Cloudflare Workers** (V8 isolates) | Free tier generous (100K req/day, 10ms CPU/req). Edge-native. |
| Framework | **Hono** | Tiny, fast, Workers-native. |
| Language | **TypeScript strict** | No `any`, no floats for money, no `Date` for timestamps. |
| Database | **Cloudflare D1** (SQLite at the edge) | Free tier: 5M rows read/day, 100K written/day. Drizzle ORM. |
| Files | **Cloudflare R2** (binding `TIDY_ASSETS`) | Free tier: 10GB-month, 10M Class A ops, 100M Class B ops, no egress. Used for PDF proposals. |
| Auth | **better-auth** (Drizzle adapter) | Email + password, session cookies, multi-org membership. |
| Email | **Resend** (planned week 7) | 100 emails/day, 3,000/month free tier. For bid-sent + follow-up cron. |
| Payments | **Stripe** (planned week 9) | Per-org subscription billing. NOT live yet. |
| CRM | **HubSpot** (week 7) | Free for the master account; Tidy users don't get their own HubSpot in v1. |
| Lead gen | **Apollo.io** (week 7) | B2B lead search + enrichment. Free tier has credit limits. |
| Tests | **Vitest** | Fast, ESM-native, no browser needed. |
| CI | **GitHub Actions** | Typecheck + lint + test on every PR. |
| Lint | **ESLint 9** (flat config) | typescript-eslint. `!any` rule disabled (TS strict already enforces). |
| PDF | **pdf-lib** | Pure JS, no React bundle, runs in Workers. |

### 1.1 Explicitly Rejected

- **React + Vite** (UI is server-rendered HTML + progressive enhancement).
  Revisit in week 11 (marketing site rebuild) — but not for the SaaS app.
- **Floats for money.** All money is integer cents. Always.
- **`Date` for timestamps in D1.** All timestamps are integer unix epoch ms.
- **React-PDF.** Pure-JS pdf-lib is smaller and faster for v1's single template.
- **Apollo.io with URL query params.** Apollo deprecated that — use the
  `X-Api-Key` header. (Got this in the key-file deprecation notice.)
- **Resend URL params.** Use the `Authorization: Bearer` header on
  `https://api.resend.com/emails`.

---

## 2. Domain Model

Drizzle SQLite schema (`app/src/db/schema.ts`). All entities are org-scoped
unless explicitly global.

### 2.1 Auth (better-auth core)

`user`, `session`, `account`, `verification` — hand-written to match
better-auth 1.x Drizzle SQLite expectations.

### 2.2 Org + membership

- `organizations(id, name, createdBy, stripeCustomerId, settings, createdAt, updatedAt)`
- `members(id, orgId, userId, role, invitedBy, invitedAt, acceptedAt, ...)`
  — `role` is `owner | admin | member`. v0.1 is single-org per user, v0.7+
  is multi-org with cookie-driven active org.

### 2.3 Bidding engine (the wedge)

- `priceProfiles(id, orgId, name, isDefault, wagePerHourCents, overheadPct, profitPct, productivity JSON, consumablesPerSqftCents, region, ...)`
  — one calculator per profile. Productivity is a JSON map of `task → sqft/hour`.
- `customers(id, orgId, name, address, contactName/Email/Phone, notes, ...)`
- `prospects(id, orgId, source, name, contact*, status, notes, ...)`
  — separate from customers. Prospects are leads; customers are wins.
- `buildings(id, orgId, customerId?, prospectId?, name, address, sqft, numRooms, segment, notes, ...)`
  — `segment` is `commercial | residential`. Drives the task taxonomy.
- `areas(id, buildingId, name, sqft?, surface?, task?, notes)` — sub-spaces.
- `bids(id, orgId, customerId?, prospectId?, buildingId?, priceProfileId?, title, status, totalCents, visitsPerMonth, coverSubtitle?, sentAt?, viewedAt?, decidedAt?, followUpCount, pdfR2Key?, ...)`
  — `status` is `draft | sent | viewed | won | lost`.
- `bidLineItems(id, bidId, areaId?, description, task?, sqft, hoursX100, rateCentsPerHour, totalCents, sortOrder)`
  — denormalized snapshot. `hoursX100` is `hours * 100` to avoid floats.
- `bidTemplates(id, orgId, name, lineItems JSON, ...)`
- `bidAttachments(id, bidId, r2Key, filename, contentType, sizeBytes)` — future.

### 2.4 Invoicing (week 9, not live)

- `invoices`, `invoiceLineItems`, `payments` — defined for completeness.
  Stripe binding enables this in week 9.

### 2.5 Email + audit (week 7+)

- `emailLog(id, orgId, customerId?, prospectId?, bidId?, type, subject, resendMessageId, openedAt?, clickedAt?, sentAt)`
  — type is `bid_sent | bid_followup | invoice_sent | invoice_reminder | welcome | beta_application`.
- `bidShareTokens(id, bidId, orgId, token, expiresAt, lastViewedAt?, viewCount, label?, createdBy?, createdAt, revokedAt?)`
  — 64-hex tokens, 30-day default expiry, revocable. Powers `/share/:token`.

### 2.6 Growth infra (week 7, this doc's focus)

- `auditLog(id, orgId, actorId?, action, targetType?, targetId?, metadata?, createdAt)`
  — v0.8: minimal; expanded as instrumentation lands.
- `usageEvents(id, orgId, userId, type, metadata?, createdAt)` — **week 7**
  — `type` ∈ `signup | login_returned | profile_created | customer_created |
  building_created | bid_created | bid_pdf_generated | bid_shared |
  bid_status_changed`. Server-side hooks on the existing routes.
- `usageRollups(orgId, date, countsJson, activeUsers)` — **week 7**
  — daily cron rolls events into this; powers the trial health score.
- `trialEvents(id, orgId, type, metadata?, createdAt)` — **week 7**
  — `type` ∈ `trial_started | trial_health_changed | concierge_ticket_opened
  | concierge_ticket_resolved | converted | extended | expired`. Powers
  HubSpot sync + Resend day-7/day-12 emails.

### 2.7 Conventions

- All IDs are text (ULID-style or generateId = UUID-stripped). `generateId()`
  helper in `app/src/lib/auth-middleware.ts`.
- All money is `integer` cents. **Never floats.**
- All timestamps are `integer` unix epoch ms. D1 SQLite has no native datetime.
  Default: `default(sql\`(unixepoch() * 1000)\`)`.
- All dates indexed for time-ordered lists: `(orgId, createdAt)` index.
- All status fields indexed: `(orgId, status)` index.
- Soft deletes are **not** in v1. Clean deletes + CSV export for backup.

---

## 3. Auth + Org Model

### 3.1 Session resolution

- `better-auth` provides the session cookie (`tidy.session_token`).
- `requireAuth` middleware (`app/src/lib/auth-middleware.ts`) reads the
  session, then resolves the active org from the `tidy_active_org` cookie.
- Fallback order: cookie → user's first org (by `createdAt ASC`).

### 3.2 Active-org cookie

- `tidy_active_org` cookie, `httpOnly`, `sameSite=Lax`, 1-year expiry.
- Set on:
  - First authenticated request (auto-sticky default).
  - `POST /api/orgs` (creator becomes owner, cookie = new org).
  - `POST /api/orgs/switch` (user-initiated).
- Read on every authenticated request. If cookie points to an org the user
  isn't a member of, fall back to first org and re-set cookie.
- The org switcher in the topbar renders for any user with >1 org; the
  dropdown is suppressed for single-org users.

### 3.3 Multi-org switching

- `GET /api/orgs` → `{ orgs: [...with isActive] }`
- `POST /api/orgs/switch` → `{ ok, org }` + sets cookie
- `GET /api/orgs/active` → `{ org }` (cookie-driven)

### 3.4 Role model

- `owner` — created the org, can do everything. First user.
- `admin` — can invite, manage members, edit settings. Future.
- `member` — can use the app, can't manage org. Default for invites.

Invites are **not** in v0.8 (deferred). Multi-org exists; invite flow
doesn't yet. Single-user-per-org is the common case.

### 3.5 Sign-in / sign-out UX contract (locked 2026-08-10)

Three things have to be true for the sign-in and sign-out flows to feel
right. All three are real bugs we've shipped and re-shipped; locking
them here so the next pass doesn't re-litigate.

**1. Set-Cookie commit race.** The sign-in `fetch('/api/auth/sign-in/email')`
returns `Set-Cookie` headers. Browsers commit cookies asynchronously;
navigating immediately with `window.location.href` can race the commit
and the next request goes out without the session cookie. The form's
`waitForSessionThenNavigate(attempts, delayMs)` helper in
`app/src/routes/app.ts` polls `/api/auth/get-session` until it returns
**200 with a non-null `data.session`** (NOT just 200 — better-auth
returns 200 + `null` when no session is readable; verified live
2026-08-10) before navigating. Hard cap: 20 attempts × 100ms = 2s. The
non-null check is the load-bearing line; the `r.ok` check alone fires
on the first poll (200 + null) and the user lands back on the form.

**2. bfcache (back/forward cache).** Safari + Chrome + Firefox cache the
full HTML response in the bfcache on top-level navigation. The user
sees the **previous** page state after sign-in or sign-out ("page
behind"): after sign-in, the form (cached); after sign-out, the
dashboard (cached, even though the new request has no session).
`Cache-Control: no-store` on `/app/*` does NOT fully prevent this —
Chrome + Safari's bfcache implementations ignore it for top-level
navigations. Two layers of defense:

- **`pageshow` handler in `renderShell`** (`app/src/lib/page.ts`) —
  every signed-in `/app/*` page AND the sign-in form force-reload on
  bfcache restoration via `event.persisted`. Belt: makes any cached
  `/app` page refetch fresh.
- **URL cache-buster** — the sign-in polling helper navigates to
  `/app?b=<Date.now()>`; the sign-out handler navigates to `/?b=<Date.now()>`.
  The bfcache is keyed on the full URL, so different `?b=` values are
  different cache entries. Suspenders: even if the bfcache somehow
  restores, the pageshow handler reloads.

Playwright headless tests do NOT reproduce the bfcache case (Playwright
disables bfcache in new contexts). Regression test:
`app/scripts/test-bfcache-login.cjs` — full sign-up → sign-out → "Log
in" → sign-in flow. Must show the form after sign-out + login click
(not the cached dashboard), and the dashboard after re-signing-in.

**3. No-cache on `/app/*`.** Every `/app/*` response carries
`Cache-Control: no-store` via a Hono middleware in
`app/src/index.ts`. Prevents stale 302 redirects from being cached (a
previous bug — `c.redirect('/app/sign-in')` cached the bad Location
header and the browser kept redirecting to the dead route even after
the source was fixed). Also covers the 200 dashboard render, the 302
redirect, and the 404 from the notFound handler.

**Forward rules:**

- Any future redirect on the `/app/*` surface MUST be a 302 to a route
  that exists. A redirect to a non-existent route surfaces as a JSON
  404 from the 404 handler — confusing to users.
- The `pageshow` handler MUST stay. Don't remove it. bfcache
  restoration without the reload is a one-render flash of the wrong
  state — subtle, but it erodes trust every login.
- The `?b=` URL cache-buster on sign-in and sign-out is a defense-in-
  depth, not a primary fix. If the bfcache + pageshow handler combo
  ever stops working, the URL busting will still prevent stale
  restoration. Keep both.

---

## 4. API Surface

All routes JSON. Auth via session cookie (set by better-auth). Mounted at
`/api/*`. HTML pages live at `/app/*`.

### 4.1 Core

- `POST /api/auth/sign-up/email` · `POST /api/auth/sign-in/email` · `POST /api/auth/sign-out` · `GET /api/auth/session` (better-auth catch-all)
- `GET /api/me` — current user
- `GET /api/orgs` · `GET /api/orgs/active` · `POST /api/orgs` · `POST /api/orgs/switch`

### 4.2 CRM (week 3)

- `GET/POST /api/profiles` · `GET/PATCH/DELETE /api/profiles/:id` · `POST /api/profiles/:id/default`
- `GET/POST /api/customers` · `GET/PATCH/DELETE /api/customers/:id`
- `GET/POST /api/buildings` · `GET/PATCH/DELETE /api/buildings/:id` · `POST/PATCH/DELETE /api/buildings/:id/areas` · `POST/PATCH/DELETE /api/buildings/:id/areas/:areaId`

### 4.3 Bidding (week 4)

- `POST /api/bids/calculate` — pure preview, no DB write. Supports `profileIds[]` for side-by-side.
- `POST /api/bids` — calculate + save as draft
- `GET /api/bids?status=` · `GET /api/bids/:id` · `PATCH /api/bids/:id` · `DELETE /api/bids/:id`
- `POST /api/bids/:id/duplicate` · `POST /api/bids/:id/pdf` · `GET /api/bids/:id/pdf`
- `POST /api/bids/:id/share` · `GET /api/bids/:id/share` · `DELETE /api/bids/:id/share/:tokenId`
- `GET /share/:token` — public, no auth

### 4.4 Templates (week 5)

- `GET/POST /api/bid-templates` · `GET/PATCH/DELETE /api/bid-templates/:id`

### 4.5 Growth (week 7+)

- `POST /api/bids/:id/send` — email the bid (Resend) + share link + log
- `POST /api/bids/:id/status` — mark `won` or `lost` (with `decidedAt`)
- `POST /api/concierge/tickets` — submit a trial support request
- `GET /api/admin/trial-health/:orgId` — for the TidySuite team (admin-gated)
- `POST /api/cron/followups` — internal cron handler (Cloudflare scheduled event)

### 4.6 HTML pages (server-rendered)

- `/app` — dashboard (or sign-in form)
- `/app/bids` · `/app/bids/new` · `/app/bids/:id` · `/app/bids?status=...`
- `/app/profiles` · `/app/customers` · `/app/buildings`
- `/app/admin` — TidySuite-team-only: trial health + HubSpot sync status
- `/app/concierge` — public-ish support form during trial

---

## 5. Brand Tokens

See `app/src/lib/page.ts` (CSS variables) and `app/src/lib/pdf.ts` (PDF colors).

### 5.1 Palette (v0.9)

| Token | Hex | Use |
|---|---|---|
| `--ink` | `#241538` | **Page background.** Dark indigo-purple (was near-black `#0E0B08` until v0.9). Not a flat fill — see §5.1a for the surface treatment (radial wash + 1px inner top highlight). |
| `--ink-2` | `#2e1a45` | Card background on the page (slightly lighter than `--ink` so cards "lift" off the page). |
| `--ink-3` | `#38234f` | Deeper card, badge fills, topbar (slightly more saturated; reads as a "highlight" surface). |
| `--paper` | `#F5EFE6` | Primary text on dark |
| `--paper-2` | `#D4CABA` | Secondary text |
| `--paper-3` | `#8B7E70` | Tertiary text, hints |
| `--primary` | `#663399` | **RebeccaPurple.** Brand accent: buttons, links, focus, active states, brand mark. (Was terracotta `#E07856` until v0.8.) |
| `--primary-deep` | `#4F2670` | Hover/active primary |
| `--primary-glow` | `rgba(102, 51, 153, 0.12)` | Subtle active-state tint |
| `--primary-shine` | `rgba(167, 139, 250, 0.14)` | **NEW v0.9.** The lavender wash at the top of the page (see §5.1a). Same hue family as the dashboard module-card hover glow. |
| `--primary-shine-2` | `rgba(196, 132, 252, 0.08)` | **NEW v0.9.** Secondary radial wash, sits behind the primary wash at the top-right. |
| `--accent-yellow` | `#E8B847` | **NEW v0.9.** Saturated yellow-gold for spot accents (the brand mark, important CTAs, the module hover glow highlight). Distinct from `--amber` which keeps the existing warm voice. |
| `--amber` | `#E8B847` | **BRIGHTENED v0.9** (was `#D4A055`). Secondary accent: badges, "viewed" state, eyebrows. Brighter, more saturated — pairs with the new purple background instead of getting lost in it. |
| `--success` | `#6B9E6E` | "won" badge, success toasts |
| `--danger` | `#C75A3C` | "lost" badge, danger toasts, destructive buttons |
| `--warn` | `#E8B847` | Warnings (matches the brightened amber for v0.9). |
| `--rule` | `rgba(245, 239, 230, 0.12)` | Hairline dividers |
| `--rule-strong` | `rgba(245, 239, 230, 0.22)` | Heavier dividers |

**Implementation note:** the existing `rgba(212, 160, 55, …)` and `rgba(102, 51, 153, …)` color-mix calls scattered through `app/src/lib/page.ts` need to be re-audited in the v0.9 PR. The hexes shift; the existing `color-mix(in srgb, var(--primary) 78%, transparent)` calls keep working because they reference the token, not the raw hex. Anything that hard-codes the OLD amber hex (`#D4A055` or `rgb(212, 160, 55)`) needs to be flipped to the new token.

### 5.1a Surface treatment (v0.9)

`--ink` is the page background, but it isn't a flat fill. The page reads as a *surface* with depth — lit from above, not a slab. The treatment:

```css
body {
  background:
    /* Lavender wash, top-center, soft falloff. */
    radial-gradient(ellipse 80% 50% at 50% -10%,
      var(--primary-shine), transparent 60%),
    /* Secondary wash, top-right, more diffuse. */
    radial-gradient(ellipse 60% 50% at 85% 0%,
      var(--primary-shine-2), transparent 60%),
    /* Base. */
    var(--ink);
  /* 1px inner top highlight — gives the top edge a subtle "rim"
     so the background doesn't read as an infinite void. */
  border-top: 1px solid rgba(167, 139, 250, 0.10);
}
```

**Why not a flat fill:** the previous near-black (`#0E0B08`) was matte on purpose — it let the cream cards do the visual heavy lifting. With `--ink: #241538`, the page is *already* a color. A flat fill would read as a single slab of purple, which is moodier than we want. The radial wash + rim highlight makes the page feel lit from above and gives the cream cards *more* contrast (cream-on-purple-dark is louder than cream-on-near-black).

**Tuning lever:** the alpha on `--primary-shine` and `--primary-shine-2` is the brightness dial. Too high (>0.20) and the page looks like a night club; too low (<0.06) and the wash is invisible. The values above (0.14 / 0.08) are the starting point — adjust in the build, not on paper. The same wash is reused on the topbar (which is `rgba(36, 21, 56, 0.85)` over the body bg, with `backdrop-filter: blur(8px)` to pick up the wash through the glass).

### 5.1b Page structure (v0.12, locked 2026-08-12)

The cream card is the design system's primary surface. Every page on
`/app/*` lifts its content onto cream; the dark page background only
shows through the topbar, the gutter around the shell, and the dialog
backdrops. The class hierarchy is fixed — do not freelance.

| Class | When to use | Visual |
|---|---|---|
| `.cream-section` | Page-level wrapper. The whole content area is one big cream card. Use on long pages with multiple sub-cards (bid detail, invoice detail, org settings, profiles list). | `--paper` bg, gold 1px rim, soft purple wash, 32/36px padding, full bleed inside `.shell`. |
| `.cream-card` | A single dominant card on a page. Use on narrow forms and detail pages where one card IS the page content (schedule-new, schedule-detail, sign-in flow, invite-accept, pay, intake). | Same as cream-section but 36/40px padding. May set `max-width` inline for narrow forms. |
| `.cream-card-sm` | A sub-card inside a cream parent. Use for alert banners, summary cards, inline forms, "per visit" / "linked" cards, empty-state CTAs. | `--paper` bg, gold 1px rim, smaller wash, 18/22px padding, 14px radius. |
| `.entity-popup-card` | Detail popups for a customer / building / prospect / profile. Modal/overlay style with header. | Cream card variant tuned for popups; uses the same nested color rules as the others. |
| `.picker-dialog` / `.quick-create-dialog` | Native `<dialog>` popovers for selecting or quickly creating a building / customer / profile from inside the bid workspace (and any future picker flow). | Cream card behind a transparent padding ring (the click-outside target). See §11 picker dialogs. |

**Deprecated — do not use:**

- `.card` (the dark `--ink-2` card). It was the v0.8 default and now
  fights the cream system. Any HTML still using `class="card"` is
  migration debt. Grep target: `class="card"` in `app/src/routes/*.ts`.
  Convert to `cream-card-sm` for sub-cards, `cream-card` for dominant
  single cards, or `entity-popup-card` for popups.

**Nested color rules (the "parent-cream-card functionality"):**

When a class from the table above wraps a child element, the child's
colors auto-flip to dark-on-cream so the nesting stays readable. This
is what makes the system feel like one cohesive surface rather than a
stack of disconnected cards. The rules live in
`app/src/lib/page.ts` §"Cream-card variant system" and cover, at minimum:

- Headings: `h1`, `h2` → `var(--ink)`
- Labels: `.field label`, `.card-label`, `.kv-label` → dark
- Body text: `.card-value`, `.card-sub`, `.kv-value`, `.muted`,
  `.field-hint`, `.lede`, `.page-sub` → dark-tinted
- Code: `<code>` → dark on subtle ink wash
- Tables: `.table`, `.table th`, `.table td` → cream-toned bg,
  dark text
- Buttons: `.btn-ghost` → dark text (was light-tan, invisible on
  cream); the v0.11 pill system adds its own cream override
- Filter pills: `.filter-group a`, `.filter-group a.active` →
  dark + purple active wash
- Eyebrow: `.eyebrow` → `#5a2ca0` (deeper purple, readable on cream)

**The two intentional exceptions (do not migrate to cream):**

- `app-crew.ts` and `app-crew-sign-in.ts` use `cream-card-sm` with a
  dark inline override (`background:var(--ink-2); border:1px solid
  var(--rule)`). That's the crew sign-in flow on a phone — dark
  surface for outdoor readability. The class name is a hook, the
  visual is intentionally not cream.
- `app-import.ts` uses its own `import-card` / `dropzone` classes for
  the CSV upload flow. Cream-tinted when active, but the dropzone
  visual is its own thing.

**The three public dark surfaces (intentionally NOT on the cream system):**

These are customer-facing / public routes, not `/app/*` admin. They
ship their own complete dark CSS and assume a dark page background.
Do not migrate them to cream — they live in a different visual
register by design (admin is cream, public is dark).

- `app/src/routes/pay.ts` — the customer payment page. Uses its own
  `.card`, `.amount`, `.line-item`, `.totals`, `.btn`, `.status-*`
  classes tuned for the dark surface. Different audience (the
  customer paying the invoice) than the /app admin.
- `app/src/routes/share.ts` — the public bid-share landing page.
  Customer opens the operator's share link, sees a branded bid
  overview. Dark by design.
- `app/src/routes/app-crew-sign-in.ts` — already noted above; the
  same customer-facing dark surface, on mobile.

When a new public surface ships, default to dark unless the page is
clearly an `/app/*` admin view. The cream system is an admin thing;
the public surface is its own thing.

**When you add a new page:**

1. Decide: cream-section (long page, multiple sub-cards) or
   cream-card (narrow form, one dominant card).
2. Wrap your content in the chosen class inside `.shell`.
3. For sub-sections inside a cream-section, use `cream-card-sm`.
4. For detail popups (entity detail overlays), use
   `entity-popup-card`.
5. For picker/quick-create dialogs, use `.picker-dialog` /
   `.quick-create-dialog` (see §11).
6. Grep your new file for `class="card"` — if you find any, migrate
   them before merging.

### 5.1c Entity-popup form-parity pattern (v0.12.18–20, locked 2026-08-12)

Every entity-popup on `/app/*` follows one canonical row layout. The
pattern is the same whether the popup is for a customer, profile,
prospect, bid, schedule entry, invoice, or building — same column
widths, same field affordance, same footer spacing. The visual
recipe is locked; do not freelance.

**Three iterations, one pattern.** v0.12.18 fixed the form-section
label and compacted spacing. v0.12.19 right-bound the values and
added the "Enter Text" empty-field helper. v0.12.20 fixed the column
widths and made the clickable field a visibly padded box. All three
shipped on `tidyhq.app` 2026-08-12. Net effect: every popup is now
visually identical, content-driven, and easy to scan.

#### 5.1c.1 The form-row grid (35% / 1fr)

The form-row is a CSS grid with `grid-template-columns: 35% 1fr`,
`gap: 20px`, `align-items: center`. The label column is always 35% of
the row width; the value column is always the remaining 65%. No more
staggered columns: previously the value column was sized to its
content (auto), so a long value like "Daytime commercials" pushed the
value column wider than a short value like "20", and the labels
drifted row to row.

```css
.entity-popup-body .form-row {
  display: grid;
  grid-template-columns: 35% 1fr;
  gap: 20px;
  padding: 14px 0;
  align-items: center;
}
```

#### 5.1c.2 The form-value box (the clickable field)

The form-value is a padded inline-block box with a subtle background
+ border, so empty fields are visibly a clickable area — the "Enter
Text" helper text sits inside this box, not floating in space. On
hover the box tints purple; on focus (click-to-edit active) the box
turns white with a purple border.

```css
.entity-popup-body .form-row .form-value {
  display: inline-block;
  width: fit-content;
  max-width: 100%;
  padding: 6px 12px;
  border-radius: 6px;
  min-width: 100px;
  text-align: right;
  background: rgba(0, 0, 0, 0.02);
  border: 1px solid rgba(0, 0, 0, 0.08);
  transition: background 120ms ease, border-color 120ms ease;
}
.entity-popup-body .form-row .form-value:hover {
  background: rgba(167, 139, 250, 0.10);
  border-color: rgba(102, 51, 153, 0.30);
}
.entity-popup-body .form-row .form-value:focus,
.entity-popup-body .form-row .form-value:focus-within {
  background: #fff;
  border-color: var(--primary);
  outline: none;
}
```

**Why `width: fit-content`:** without it, an inline-block child of a
flex container becomes a block-level flex item that fills the column.
With `fit-content`, the form-value is the exact width of its content
— "22.50" is ~50px, "Daytime commercials" is ~150px, "Enter Text" is
~70px — and all are right-aligned to the same edge. `max-width: 100%`
keeps long values from overflowing the cell.

#### 5.1c.3 The value cell (display: block, NOT flex)

The form-mode view/create div AND the bid popup's wrapper span
(which has no class) both use `display: block; text-align: right;
min-height: 38px; padding: 4px 0`. They do NOT use flex: flex
containers convert inline-block children to block-level flex items
that fill the column. The form-value is `display: inline-block` with
`width: fit-content`; in a block + text-align: right cell, the
inline-block form-value is right-aligned and sized to its content.

**Bug pinned (do not repeat):** the first attempt kept
`display: flex; justify-content: flex-end` on the cell, which made
the form-value fill the entire 65% column. "Pinewood Bank" was
rendering in a 450px box instead of a 120px box. Fix: switch the
cell to `display: block; text-align: right` and add `width: fit-content`
on the form-value.

#### 5.1c.4 Suffix BEFORE value (swap keys and values)

The suffix (e.g. "$/hr", "%") is a child of the form-mode view/create
div, rendered INSIDE the wrapper, and comes BEFORE the form-value in
the DOM. The row reads as "Wage: $/hr 22.50" instead of
"Wage: 22.50 $/hr". The suffix is muted (50% alpha) and monospace so
it doesn't compete with the value visually.

```css
.entity-popup-body .form-row .form-suffix {
  font-size: 14px;
  color: rgba(0, 0, 0, 0.5);
  font-weight: 500;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  white-space: nowrap;
}
```

#### 5.1c.5 "Enter Text" helper for empty fields

When the form-value span is empty (no data), show "Enter Text" as a
muted italic helper, right-bound to sit where the value would be. The
helper text sits INSIDE the padded `.form-value` box (5.1c.2), so
the empty field is a substantial clickable area — not a thin floating
text. Clicking "Enter Text" triggers the same inline-edit flow as
clicking a real value.

```css
.entity-popup-body .form-value:empty::before {
  content: 'Enter Text';
  color: rgba(0, 0, 0, 0.35);
  font-style: italic;
  font-weight: 400;
}
.entity-popup-body .form-value:empty:hover::before {
  color: rgba(102, 51, 153, 0.6);
}
```

The rule is universal: any `.form-value:empty` in any entity-popup
gets the helper. The server-rendered HTML no longer emits `—`
placeholders for empty values; the CSS handles the empty state.

#### 5.1c.6 Form-footer spacing (even rhythm at the bottom)

The user wanted: bottom of page content → spacing → footer buttons →
spacing → actual bottom of page. So the form-footer gets:

- `margin-top: 32px` (was 16px) — clear separation from the last
  form-row or Pricing section above.
- `padding-top: 20px` (was 14px) — breathing room between the
  `border-top` divider and the first row of buttons.
- `padding-bottom: 32px` (was 0) — clear separation between the
  buttons and the bottom of the popup card.

The form-section gets `margin-top: 24px` (was 14px) so the section
header (e.g. "PRICING") is visually distinct from the form rows above.
The entity-popup-card padding-bottom is bumped to 40px (was 28px) so
the footer's `padding-bottom: 32px` lands with breathing room.

```css
.entity-popup-body .form-section { margin-top: 24px; padding-top: 14px; }
.entity-popup-body .form-footer {
  margin-top: 32px;
  padding-top: 20px;
  padding-bottom: 32px;
}
.entity-popup-card { padding: 32px 40px 40px; }
```

Total bottom spacing: 32px (form-footer padding-bottom) + 40px
(card padding-bottom) = 72px between the last button and the card's
bottom edge. The form-footer-right uses `flex-wrap: wrap;
justify-content: flex-end` so 4-8 action buttons wrap cleanly to
multiple rows on narrower popups.

**The full-page form (e.g. profile-create page) is unchanged.** The
scoped `.entity-popup-body` prefix keeps the spacing rules inside
popups only — the full-page forms keep their original 16/14px values
because they have more vertical breathing room in their own context.

#### 5.1c.7 Per-entity card widths

The entity-popup-card default max-width is 720px. The bid popup is
wider (960px) because it has 9-10 form rows + a Pricing section + a
footer with 4-8 action buttons; at 720px the popup scrolled
vertically on most laptops and the rows were cramped. The override:

```css
[data-entity-popup="bid"] .entity-popup-card { max-width: 960px; }
```

All other popups (prospects, customers, schedule, profile, invoice,
building, lost-bid) stay at the 720px default. The shared
`bidPopupConfig()` in `app/src/lib/bid-popup.ts` is what uses the
`data-entity-popup="bid"` attribute to trigger the wider rule.

#### 5.1c.8 Action buttons live inside the form-footer

The bid popup's per-status action buttons (Mark as sent, Mark as won,
Mark as lost, Delete, Re-engage, etc.) all live inside the
`form-footer-right` div alongside the "View full bid →" navigation
link. The separate `entity-popup-actions` div below the form-footer
is omitted (returns `''` from `BID_POPUP_ACTIONS()`). This creates a
single divider, single button row — the previous double-divider
visual (form-footer border-top + actions border-top) was visually
noisy.

The page-side JS still finds every action via
`querySelectorAll('[data-action^="popup-"]')` and
`[data-popup^="action-"]` — moving the buttons from a separate div
into the form-footer-right doesn't change how the JS locates them.
`flex-wrap: wrap; justify-content: flex-end` on the form-footer-right
keeps the buttons tidy when there are 4-8 of them.

#### 5.1c.9 Form-section label inside the popup

The base `.form-section-label` is right-aligned (used in full-page
forms where it sits next to a value, same as form-row's label).
Inside the popup the row layout flips (label on the left, value on
the right) but the form-section label is OUTSIDE a row — the
right-alignment looked "stuck on" against the left-aligned form. Fix:
scope the override to `.entity-popup-body` so the form-section label
left-aligns inside popups and keeps its right-aligned behavior in
the full-page forms where it actually reads well.

```css
.entity-popup-body .form-section-label {
  text-align: left;
  font-size: 14px;
  color: rgba(0, 0, 0, 0.55);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-weight: 600;
  margin: 0 0 8px;
  font-family: ui-monospace, 'JetBrains Mono', monospace;
}
```

The section title is shrunk to an eyebrow size (14px, uppercase,
0.06em letter-spacing, JetBrains Mono) so it reads as a "label" of
the rows below, not a competing primary heading — the form-name pill
above is the visual title, the section title is a category.

#### 5.1c.10 CSS-in-template-literal gotcha

**Do not put backticks in CSS comments inside TypeScript template
literals.** The TS parser interprets the backtick as the end of the
template literal and then tries to parse the rest of the CSS as
TypeScript code. The compiler produces 5+ "expected ';'" errors
that look like CSS issues but are actually TS parser errors. Use
plain words in comments: "grid-column 2" instead of
"`grid-column: 2`".

#### 5.1c.11 Files

- `app/src/lib/page.ts` — the grid + form-value + footer + form-section
  rules. Source of truth for every pop-up row layout.
- `app/src/lib/entity-popup.ts` — the `.entity-popup-card` padding
  (32/40/40), the per-entity `[data-entity-popup="bid"]` width
  override (960px), and the `readEntityFromCardWithForm()` wrapper
  that supports camelCase data-attr lookups.
- `app/src/lib/bid-popup.ts` — shared `bidPopupConfig()` used by
  `app-bids-pipeline.ts`, `app-bids.ts`, and `app-lost-bids.ts`. The
  popup body has 9-10 form rows + a Pricing section + a footer with
  4-8 action buttons. The lost-bids popup has its own bespoke shape
  (create mode + "Lost on" date + "Last contact" + "Re-engage"
  actions) and does NOT use the shared config — it stays as a
  separate `lost-bid` entity.
- `app/src/routes/app-bids-pipeline.ts` — page-side
  `rehydrateFromCard` removes the `—` placeholders for empty
  customerName/profileName/buildingName (the CSS picks it up).

### 5.2 Typography

- **Headings:** Fraunces (serif, opsz 9..144, weight 500–600)
- **Body:** Inter (sans, weights 400/500/600/700)
- **Mono:** JetBrains Mono (mono, weights 400/500) — codes, IDs, cents
- **Eyebrow:** JetBrains Mono, 11px, 0.18em letter-spacing, uppercase, amber

### 5.3 Brand mark

- **v0.9.3 (locked 2026-08-10) — Modern sans-serif "TidySuite" with one-time
  brush-in animation. Applies to ALL pages — marketing, dashboard, auth,
  pay, invite-accept.**
  - **Wordmark:** `TidySuite` rendered in **Outfit** (Google Fonts), mixed case
    (`T` uppercase, `idy` lowercase, `OS` uppercase). Brand amber `#E8B847`.
    The `T` (brand-mark) is set at weight 800 for slight emphasis; the rest
    of the wordmark is weight 700. Both at 22px (same size) so the whole
    word reads as one cohesive word with no visible gap between `T` and
    `i` (the flex container uses `gap: 0` and `align-items: baseline`).
  - **One-time animation.** Every character of the wordmark brushes in
    left-to-right with a per-letter stagger (0.10s between letters) when
    the page loads, then HOLDS in the final state. Each letter animates
    from `opacity:0; translateY(8px); scale(0.9); blur(2.5px)` to
    `opacity:1; translateY(0); scale(1); blur(0)` over 0.9s using
    `cubic-bezier(0.2, 0.8, 0.2, 1)`. The keyframe uses `both` fill mode
    so the final state is preserved. No loop, no fade-out, no redraw.
    Reload the page to see the animation again.
  - **All navbar items yellow, on every page.** Every `.nav-link` (marketing
    pages) and `.topnav a` (dashboard) is rendered in `--amber: #E8B847`.
    Hover state is a brighter `#F5D678` on a low-alpha amber wash. The
    dashboard's active state (`.topnav a.active`) keeps the purple-gradient
    pill + cream text for clear visual distinction.
  - **Applies everywhere:** all 8 marketing pages (`index`, `about`,
    `contact`, `pricing`, `privacy`, `terms`, `trial`, `404`), the
    dashboard (`app/src/lib/page.ts` topbar used on every `/app/*` page),
    sign-in / sign-up (`app/src/routes/app.ts` auth-card), invite-accept
    (`app/src/routes/invite-accept.ts` — 4 brand instances), and the
    payment pages (`app/src/routes/pay.ts` — 2 brand instances).
  - **Favicon:** SVG, 32×32, `--primary-deep: #4F2670` square (`rx=6`) with
    a heavy Outfit `T` (font-weight 800) in `--amber: #E8B847`.
  - **Accessibility:** the animation respects `prefers-reduced-motion: reduce`
    — when the user has motion-reduced, the wordmark renders statically
    with full opacity and no transforms. Wordmark text is marked
    `aria-hidden="true"` on the per-letter spans and surfaced via the
    `aria-label="TidySuite — home"` on the parent `<a class="brand">`.
  - **Aria-label everywhere:** "TidySuite — home" on every page's brand link
    (or just "TidySuite" on the dashboard since the wordmark sits inside the
    app shell).
  - **Replaces:** the v0.9.2 cursive "tidyos." with looping animation.
    The user asked for the same warm brand feel but with a modern, heavier
    sans-serif treatment and a one-time (not looping) reveal.

- **v0.9.2 (superseded 2026-08-10)** — Cursive "tidyos." with looping
  brush-out animation. Live for ~3 hours before the user asked to swap
  the font to a modern sans-serif and stop the loop. The Allura cursive
  + 6.5s loop is no longer in the codebase. Kept here as historical
  record of the iteration.

- **v0.9.1 — Logo decision deferred.** The current "T" monogram is the v0.8 mark
  and ships in production. The full wordmark + monogram lockup is an open question
  (see §14). On 2026-08-10 we generated six candidate directions into
  `_logos-options/` (3 monogram refinements: sparkle, tab, sweep; 3 wordmark
  lockups: Fraunces serif, modern sans, italic with spark). The actual decision
  — which monogram accent, which typographic voice for the wordmark, whether to
  ship a lockup at all or refine the monogram alone — gets made in a follow-up
  conversation. Until then, the v0.8 monogram is the source of truth in the
  codebase; no code changes here until the decision lands.

  **Superseded 2026-08-10** — see v0.9.2 then v0.9.3 above. The
  `_logos-options/` directions were not selected; the live-animated cursive
  wordmark (v0.9.2) and then the modern sans-serif TidySuite (v0.9.3) are the
  chosen direction. The PNGs in `_logos-options/` and the raster
  `_wordmark-v*.png` / `_tmonogram-v*.png` from the early v0.9.2 candidate
  round are kept for historical reference but are not the source of truth.

- **v0.8 (frozen, no longer in code):** 32×32 SVG, `#663399` square
  (`rx=6`), cream `#F5EFE6` "T" in Georgia/serif. Same mark in favicon.
  The PDF cover footer used a 6pt purple rule + cream "Tidy" mark.

### 5.4 Earth-tone → purple evolution (v0.5 → v0.9)

- v0.5: `--terra: #E07856` (warm clay)
- v0.6: same
- v0.7: same
- v0.8: `--primary: #663399` (RebeccaPurple). `--terra/-deep` kept as
  backwards-compatible aliases of `--primary/-deep`.
- v0.9: **page background shifts** from near-black `#0E0B08` to dark
  indigo-purple `#241538`. New `--primary-shine` / `--primary-shine-2`
  radial washes bring the lavender panel-border glow up to the page
  level. Amber brightens from `#D4A055` to `#E8B847` so the secondary
  accent doesn't get swallowed by the new background. Surface treatment
  (radial wash + 1px inner top highlight) replaces the v0.8 flat fill —
  see §5.1a.

The brand mark also evolved:
- v0.5: dark "T" on terracotta (ink-on-clay)
- v0.8: cream "T" on purple (paper-on-primary, higher contrast)
- v0.9: **logo decision deferred** — see §5.3. The existing "T" monogram
  is unchanged in code. The wordmark + monogram lockup is in
  `_logos-options/` pending a follow-up conversation.
- v0.9.2: **cursive "tidyos." with live brush-out animation** — see §5.3.
  Allura web font, brand amber, per-letter stagger reveal on a 6.5s loop.
  All nav links flipped to amber. v0.8 monogram replaced everywhere
  (navbar, favicon). Static raster og.png still TODO.
- v0.9.3: **modern sans-serif "TidySuite" with one-time brush-in animation** —
  see §5.3. Outfit web font (weight 700-800), brand amber, same per-letter
  stagger but plays ONCE on page load and holds (no loop). Same "TidySuite"
  wordmark across all pages — marketing, dashboard, auth, pay, invite-accept.

---

## 6. Pricing Tiers (v3, locked 2026-08-18 — fairness cap + per-user overage)

The the authoring agent engagement model is **mockup → deposit → demo → launch**:
a one-time website build at a fixed price ($500–$2,500), delivered in 1–2
weeks, supported by a real local developer. That's the "conversion contract"
that brings a cleaning company into the TidySuite ecosystem.

Tidy is the **subscription extension** of that model. After launch,
the cleaning company subscribes to Tidy to manage the customers their
new website brings in. The pricing thesis: **a cleaning company that
just paid $1,500 for a website is highly motivated to subscribe to the
$19–$119/mo tool that makes the website pay off.**

### 6.1 Tiers (v3 pricing revision 2026-08-18 — fairness cap)

Five tiers: **Free**, **Solo**, **Pro**, **Business**, **Corporate**.
**No Apex tier.** v3 collapsed the v0.9.1 ($24/$59/$99/$139) prices
into 4 paid tiers ending at **Corporate $119/mo floor + $1.50/user
beyond 100**. The v3 revision's headline rule (per user direction
2026-08-18): **margin caps at 2–2.5x of cost on every paid tier**, and
**the per-user overage rate is linear with no bulk discount** (passes
the cheap-stack savings to the teams, no markup for going big).

The v3 revision (per [`PRICING-DECISION-LOG.md`](./PRICING-DECISION-LOG.md)
v3 entry 2026-08-18) locked these rules:

1. **Margin cap at 2–2.5x of cost on every paid tier.** The 10x cost
   ceiling from the prior framing is the absolute hard cap; the
   target is 2.5x. Per-tier cost data in §6.5 below.
2. **E-sign is native, tied to bid count** (1 envelope per signed bid
   on every tier). The DocuSign integration is **SHELVED** — the
   signature provider is DocuSeal; we pay $20/mo for the unlimited
   plan and pass it through at no per-envelope fee. Fixed cost, no
   surprises.
3. **Recurring contracts are capped per tier** (Solo 1 / Pro 50 /
   Business 250 / Corporate 1,000+ with "on request" disclaimer).
4. **Corporate user overage is linear at $1.50/user beyond 100** (the
   included floor). 2.5x of per-user cost; no bulk discount. The
   $119 floor covers the first 100 users; beyond that, every user
   is exactly $1.50. Per-user cost is internal — never published.
5. **`free_tier_override` column** on `organizations` for internal
   TidySuite team accounts (see §6.6). Lifetime Corporate for the
   user's own account; lifetime Business for the second team
   account. These never get billed.

| Tier | Price | Users | Teams | Profiles | Bids/mo | Customers | Contracts | AI | E-sign | Onboarding |
|---|---|---|---|---|---|---|---|---|---|---|
| **Free** | $0 | 1 | 1 | 1 | 10 | 15 | — | — | 1/signed bid | Self-serve welcome email |
| **Solo** | $19/mo | up to 2 | 1 | 1 | 25 | 20 | 5 | — | 1/signed bid | Self-serve + in-app checklist |
| **Pro** | $39/mo | up to 5 | 1 | 3 | 75 | 50 | 50 | every bid | 1/signed bid | Self-serve + onboarding email series |
| **Business** | $69/mo | up to 20 | 1–5 | 20 | 200 | 150 | 250 | every bid | 1/signed bid | **White-glove (1–2h with the team)** |
| **Corporate** | **$119/mo floor** + $1.50/user beyond 100 | 100+ included | 20+ | 50+ | 500+ | 1,000+ | 1,000+* | every bid | 1/signed bid | **White-glove + dedicated CSM** |

\* Corporate "+" floors on bids/customers/contracts are the base
entitlement. Real limits are negotiated per-org based on actual usage;
specialized scaled pricing on request for operators running well
above the floor. See [`PRICING-DECISION-LOG.md`](./PRICING-DECISION-LOG.md)
v3 entry.

**Free tier expansion (v3, 2026-08-18):** Free went from 3 bids/mo + 5
customers to **10 bids/mo + 15 customers** — a "real free tier" that
proves the math works without cannibalizing Solo (Solo is "manual
invoicing + branded share" — value-add beyond volume).

**Two kitchen-sink trials** at signup:

- **"I'm solo"** → 14 days of **Pro** (kitchen sink for the Solo
  category). Converts to Pro at $39/mo on day 14.
- **"I have a team"** → 14 days of **Corporate** (kitchen sink for
  the Team category). Converts to Corporate at $119/mo floor + $1.50/user
  beyond 100 on day 14.

Both trials end with convert-or-fall-back-to-Free. No card required
for either.

**All tiers get:**
- Native e-sign (1 envelope per signed bid, every tier — see §20 v2).
- Branded share links (with view tracking) on the bid — except Free
  which is print-and-sign on paper.
- OAuth (Google, Apple, Microsoft) sign-in.
- Tidy brand emails (Path 0 §10a.2).

**Tier-gated features (Solo+):**
- Concierge support (24h response, M-F).
- Per-org `emailFrom` (Path 1 §10a.4) for personal branding.
- Bid-send email (`bidSent` template).
- Signed-PDF viewer + signed-PDF download.

**Business-only:**
- Multi-user (up to 20).
- Multi-Team (1–5).
- White-glove onboarding (see §22).
- Path 3 from-address (`sarah@acmecleaning.com` — the operator's own
  domain, TidySuite team verifies DKIM/SPF on white-glove call).
- Schedule Lite (basic calendar view, H7d).
- Customer Portal Lite (basic portal, H7d).
- AI drafting on every bid.

**Corporate-only:**
- Multi-entity / multi-Team up to 20+ Teams.
- Dedicated CSM + named support contact.
- v2 roadmap features: custom workflows, built-in CRM, Schedule Pro,
  Customer Portal Pro.
- Mandatory MFA (Q1.1) + OIDC SSO + SAML SSO via CF Access.
- Custom branding (per-org logo + color).
- Public API (Phase 5).
- Per-user overage: $1.50/user beyond 100 (linear, no bulk discount).

**Nobody has unlimited LLM access.** Per-form `bid_sent` events fire
regardless. The 2026-08-18 revision kept AI tied to bid count instead
of a separate monthly allowance, and now includes Business in the
AI tiers (per TIER-AUDIT §3.1 fix). Per-tier caps are no longer
published as a number; the marketing says "AI on every bid."

**Per-tier feature flags (locked, no scope creep):**

| Feature | Free | Solo | Pro | Business | Corporate |
|---|---|---|---|---|---|
| Bid calculator | ✓ | ✓ | ✓ | ✓ | ✓ |
| PDF generation | ✓ | ✓ | ✓ | ✓ | ✓ |
| Share link (print-and-sign) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Share link with view tracking | — | ✓ | ✓ | ✓ | ✓ |
| Bid-send email | — | ✓ | ✓ | ✓ | ✓ |
| Native e-sign (1/signed bid) | ✓ | ✓ | ✓ | ✓ | ✓ |
| AI bid drafting | — | — | ✓ (every bid) | ✓ (every bid) | ✓ (every bid) |
| Concierge support | — | ✓ | priority | priority | dedicated + named |
| Multi-user | — | up to 2 | up to 5 | up to 20 | 100+ (+$1.50/user) |
| Multi-Team | — | — | — | 1–5 | 20+ |
| Recurring contracts | — | 5 | 50 | 250 | 1,000+ |
| OAuth providers | ✓ | ✓ | ✓ | ✓ | ✓ |
| Self-serve onboarding | ✓ | ✓ | ✓ | ✓ | ✓ |
| White-glove onboarding | — | — | — | ✓ | ✓ + dedicated |
| Path 1 from-address (per-org brand) | — | ✓ | ✓ | ✓ | ✓ |
| Path 3 from-address (own domain) | — | — | — | ✓ | ✓ |
| Schedule Lite | — | — | — | ✓ | ✓ |
| Schedule Pro (advanced) | — | — | — | — | ✓ |
| Customer Portal Lite | — | — | — | ✓ | ✓ |
| Customer Portal Pro (branding) | — | — | — | — | ✓ |
| MFA required (Q1.1) | — | — | — | — | ✓ |
| OIDC SSO | ✓ | ✓ | ✓ | ✓ | ✓ |
| SAML SSO (CF Access) | — | — | — | — | ✓ |
| Custom branding | — | — | — | — | ✓ |
| Public API | — | — | — | — | ✓ |
| Custom workflows | — | — | — | — | v2 roadmap |
| Built-in CRM | — | — | — | — | v2 roadmap |

### 6.2 Pricing rationale (v3, 2026-08-18)

- **$19/mo Solo** = ~$228/yr per seat. Below the cost of a single lost
  bid from a bad PDF, which a solo cleaning operator loses weekly.
  The $19 is the "I want to pay something but not $39" step — softens
  the jump from $0 to Pro. 5.35x of $3.55 cost.
- **$39/mo Pro** = ~$468/yr per seat. Same ROI logic as Solo. AI
  drafting on every bid + autopay + dashboard. 4.02x of $9.71 cost.
  Ties ZenMaid Pro ($39) — same price, more features (RBAC, customer
  portal, email preview, real-time, notifications, AI).
- **$69/mo Business** = ~$828/yr. Covers the cost of white-glove
  onboarding (1-2 hours of CSM time per customer, ~$50-100 in real
  cost). Multi-user + multi-org + Schedule Lite + Customer Portal
  Lite + AI. 2.92x of $23.67 cost. Undercut Housecall Essentials
  ($149) by 54% + Jobber Grow ($169) by 59%.
- **$119/mo Corporate floor + $1.50/user beyond 100** = 1.97x of $55.33
  cost at the floor for typical usage; 2.5x+ for heavy users via the
  per-user overage. Undercut Housecall Max ($299) by 60%, Jobber
  Premium ($499) by 76%, Jobber's per-user add-on ($29/user) by 95%.
- **$0 Free** = funnel. Same shape as the authoring agent's free mockup.
  Tidy Free → Tidy Solo or Business (after trial) uses the same
  pattern. The v3 expansion (10 bids/mo, 15 customers) is generous
  enough to prove the math works without cannibalizing Solo.
- **No unlimited LLM access at any tier.** Caps keep server load
  predictable and prevent abuse.

### 6.3 The Corporate overage model (v3, 2026-08-18)

The Corporate floor is $119/mo and covers the first 100 users. Beyond
100, every additional user is **$1.50/user/mo, linear, no bulk
discount**. The per-user overage is the headline differentiator
versus Jobber's $29/user add-on and Housecall Pro's per-seat pricing.

**How the $1.50/user rate was set (internal, never published):**
- Per-user cost at scale (100+ users) is in the typical range, with
  the headline cost drivers being the morning brief email, the
  Stripe fee on the per-user revenue, and the shared DocuSeal cost
  ($20/mo flat split across the org).
- 2.5x of the typical per-user cost lands at approximately $1.50/user.
  This is the floor of "fair" — anywhere in 2–2.5x margin range.
- The "$1.50/user linear, no bulk discount" pitch passes the
  cheap-stack savings to the teams: a 1,000-user org pays
  $109 + $1.50×900 = $1,459/mo, or $1.46/user — cheaper per user
  than a 100-user org ($109 + $1.50×0 = $109 = $1.09/user) only
  because the floor is amortized. The overage itself is constant.

**Per-org pricing at scale (using the v3 model):**

| Org size | Total monthly | Per-user average |
|---|---:|---:|
| 100 users | $119 | $1.19 |
| 150 users | $194 | $1.29 |
| 200 users | $269 | $1.35 |
| 500 users | $719 | $1.44 |
| 1,000 users | $1,469 | $1.47 |
| 5,000 users | $7,469 | $1.49 |

**The Corporate "+" on bids / customers / contracts** (500+ bids,
1,000+ customers, 1,000+ contracts) is the **base entitlement**.
Real limits are negotiated per-org; specialized scaled pricing on
request for operators running well above the floor. These are NOT
self-serve overage items — exceeding them is a sales conversation,
not a metered add-on.

**The per-user cost and the margin are NEVER published.** The
marketing page can show "$1.50/user beyond 100, linear, no bulk
discount" but does NOT show our per-user cost or our margin. The
"Tidy doesn't add a markup for going big" pitch is the public
frame; the cost analysis is internal-only in §6.5.

### 6.4 Free tier economics (v3, 2026-08-18)

- **Free tier expansion:** v3 increased Free from 3 bids/mo + 5
  customers to **10 bids/mo + 15 customers**. The expansion is
  generous enough to prove the math works without cannibalizing
  Solo (Solo is "manual invoicing + branded share" — value-add
  beyond volume).
- **Cost per free-tier user:** D1 row reads (~50/day for active
  bidding), R2 PDF storage (~50KB/active bid × 10 bids/mo = 500KB),
  Workers invocations (low).
- **Free tier D1 budget:** 5M reads/day ÷ 100K free users = 50
  reads/user/day. We're using 0.0007% of free D1 reads in beta.
- **Free tier R2 budget:** 10GB-month ÷ 100K users × 500KB = 50% of
  free R2 at 100K users. This is the line item that breaks first at
  scale; budget for it.
- **Verdict:** Free tier is **at least** 100x under budget for the
  beta. No billing trigger risk until ~10K active free users.

### 6.5 Per-tier cost data (internal, NEVER published)

This is the cost basis for the 2.5x margin cap. Per
[`PRICING-DECISION-LOG.md`](./PRICING-DECISION-LOG.md) v3 entry
(2026-08-18), the cost data assumes realistic SMB SaaS distribution
(12% Solo / 5% Pro / 2% Business / 1% Corporate, 80% Free), $0.10 per
LLM call (mmx 8B rate), Stripe 2.9% + $0.30/txn, Resend $0.40 per 1K
emails past the 50K free tier, DocuSeal $20/mo flat.

| Tier | Price | AI cost | Resend cost | Stripe fee | DocuSeal share | D1/R2/Workers | **Total cost** | **Margin** | **Multiple** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Solo | $19 | $2.50 | $0.05 | $0.85 | $0.02 | $0.13 | **$3.55** | $15.45 | 5.35x |
| Pro | $39 | $7.50 | $0.20 | $1.73 | $0.02 | $0.26 | **$9.71** | $29.29 | 4.02x |
| Business | $69 | $20.00 | $0.50 | $2.60 | $0.05 | $0.52 | **$23.67** | $45.33 | 2.92x |
| Corporate (floor) | $119 | $50.00 | $1.00 | $3.75 | $0.20 | $0.38 | **$55.33** | $63.67 | 1.97x |
| Corporate (per user, 101+) | $1.50/user | $0.30 (brief) | — | $0.04 (Stripe on $1.50) | varies | $0.16 | **~$0.50–0.80** | $0.70–1.00 | 1.9–3.0x |

**The 10x hard ceiling on margin multiple is the absolute upper
bound.** The 2.5x target is the floor of "fair." The actual
multiples (1.97x at the Corporate floor, 2.4–5.4x across the
paid tiers) sit comfortably between the floor and the ceiling.

**At 1,000 paid customers (120 Solo / 50 Pro / 20 Business / 10
Corporate), MRR ~$5,200 (vs. $9,200 at v2 prices), total COGS ~$1,200,
gross margin ~77%.** Healthy, less than v2's 85%, but fair.

### 6.6 The `free_tier_override` mechanism (v3, 2026-08-18)

For internal TidySuite team accounts that should never be billed:

- New column on `organizations`: `free_tier_override text` (nullable).
  Values: `'corporate'` | `'business'` | `null`.
- The `effectiveTier()` helper resolves: `org.free_tier_override ??
  org.stripeSubscriptionTier`.
- Internal accounts get the override set; the Stripe subscription is
  never created (or is canceled and the override takes over).
- Migration: `app/migrations/00XX_free_tier_override.sql` (2-line ALTER).

**Locked-in overrides as of 2026-08-18:**
- Morgan (morgan@tidyhq.app) → `'corporate'`. The user's own account.
  Lifetime Corporate features, no billing.
- Prav (billing@example.com) → `'business'`. The second team
  account. Lifetime Business features, no billing.
- All other test accounts (including the tidy-test-account testing org
  under tidy-test-account@proton.me, which is the Morgan Getkin testing account)
  are auto-migrated to the new pricing for their current tier.

### 6.7 What Free does NOT include (the conversion driver)

- No branded share links. Free users get the public PDF download, but
  no `/share/:token` link with view tracking. The fallback: customer
  prints and signs on paper (per §20.13).
- No view tracking. The user can't see if their customer opened the PDF.
- No Concierge support. They're on their own.
- No DocuSign envelopes. Print-and-sign is the fallback.

### 6.3 Free-tier economics (unchanged from v0.8)

- **Cost per free-tier user:** D1 row reads (estimate ~50/day for active
  bidding), R2 PDF storage (~50KB/active bid × 3 bids/mo = 150KB).
- **Free tier D1 budget:** 5M reads/day ÷ 100K free users = 50 reads/user/day.
  We have 7 free users in beta; we're using 0.0007% of free D1 reads.
- **Free tier R2 budget:** 10GB-month ÷ 100K users × 150KB = 15% of free
  R2. We have 5 PDFs in storage using 0.0005% of free R2.
- **Verdict:** Free tier is **at least** 100x under budget for the beta.
  No billing trigger risk until ~10K active free users.

### 6.4 What Free does NOT include (the conversion driver)

- No branded share links. Free users get the public PDF download, but
  no `/share/:token` link with view tracking. The fallback: customer
  prints and signs on paper (per §20.13).
- No view tracking. The user can't see if their customer opened the PDF.
- No Concierge support. They're on their own.
- No DocuSign envelopes. Print-and-sign is the fallback.
- No per-org `emailFrom` (Path 1). All Tidy emails come from
  `Tidy <hello@tidyhq.app>`.
- The 14-day Business trial unlocks all of the above. The "Free"
  tier is a fully-functional calculator; "Business" is the closed-loop
  sales workflow.

### 6.5 From-address tiers (2026-08-10, updated 2026-08-11)

Three paths exist for the email `From:` address on every Tidy-sent
message (the lost-bids re-engage flow today; bid-sent, invoice-sent,
trial-expiry, etc. in v2). Tier gating determines which paths an org
can use. The architectural detail is in §10a.6 (Path 1 + Path 2); this
section is the tier table.

| Path | What it is | Free | Solo | Pro | Business | Corporate |
|---|---|---|---|---|---|---|
| **Path 0 — Tidy brand** | `Tidy <hello@tidyhq.app>` (env.RESEND_FROM fallback). Operator never configures anything. | ✓ default | ✓ default | ✓ default | ✓ default | ✓ default |
| **Path 1 — Personal forwarder at brand domain** | Operator sets `organizations.emailFrom` to any `@tidyhq.app` address (e.g. `Mo <customer@example.com>`). The address is a forwarder to the operator's actual inbox (CF Email Routing catch-all handles this). | — | ✓ | ✓ | ✓ | ✓ |
| **Path 2 — Tidy subdomain** | Operator picks a slug; `emailFrom` is auto-derived as `{Org} <hello@{slug}.tidy.app>`. Requires Tidy to own a wildcard-DKIM apex (separate domain, e.g. `tidy.app`). | — | — | — | — (defer; requires apex domain) | — (defer) |
| **Path 3 — Operator's own domain** | Operator's own `sarah@acmecleaning.com`. TidySuite team verifies their domain in Resend + adds DKIM/SPF records to their zone during white-glove onboarding. | — | — | — | ✓ | ✓ |

**Why this shape:**

- **Free = brand only.** Every Tidy email they send (or receive on
  Tidy's behalf) comes from `Tidy <hello@tidyhq.app>`. Replies still
  route to the operator's real inbox via the catch-all forwarder
  (`*@tidyhq.app` → `tidy-test-account@proton.me`). This keeps the brand
  visible to the operator's customers — they see "Tidy" on every
  email — and it eliminates the "what address should I use?" config
  burden.
- **Solo+ = Path 1 unlocked.** Operators who want a *personal touch*
  (their own name in the From header, replies to their own brand
  forwarder) can set `emailFrom` to anything at `@tidyhq.app`. No DNS
  work required, no Resend verification per operator — the apex is
  already verified.
- **Business = Path 1 + Path 3 unlocked.** Path 3 is the operator's
  own domain (DKIM + SPF added to their zone during white-glove
  onboarding — see §22). Path 2 (Tidy subdomain via apex) is deferred
  until the apex domain is acquired.

### 6.6 Annual pricing (deferred to v2)

Monthly only for v1. Annual = 20% off is the standard SaaS pattern,
but it adds a billing-code path (subscription items, proration, mid-cycle
upgrades) that isn't load-bearing for v1. v2 conversation.

### 6.7 What v1 explicitly does NOT ship (deferred)

- **CRM (HubSpot) integration** — was in Business per the v0.8 doc;
  deferred to v2. The v0.8 §8 work is aspirational; v1 doesn't ship it.
  When it returns, it'll be a separate Corporate-tier add-on or a v2
  module.
- **No Apex tier.** The v0.9.1 pricing review collapsed the original
  3-tier proposal ($59/$129/$299) into 4 paid tiers ending at
  **Corporate $139/mo**. v1 stops at Corporate. The original
  "Apex/Enterprise" concept is retired — Corporate IS the new top.
  Crew-side features (scheduling, timekeeping, native mobile) ship
  on Corporate per `V2-M3-SCHEDULING-TIMEKEEPING.md`.
- **Per-tier feature flags for the implementation layer** — the
  tier table above is the source of truth, but the route-level
  enforcement (`requireTier('solo' | 'pro' | 'business')`) needs
  per-flag middleware beyond the single `requireTier(min)` I shipped
  in PR G. That's a v2 refactor unless we add it now. v1 can use a
  helper that checks the org's tier and the feature's minimum tier
  in one call (e.g., `requireFeature('share_links', 'solo')`).

**The personal `customer@example.com` strategy (locked 2026-08-10):**

The TidySuite founder's own usage:
- Sign up on Resend (resend.com) with `customer@example.com` (forwarder
  to `tidy-test-account@proton.me` via the catch-all)
- Verify `tidyhq.app` in Resend (adds DKIM CNAMEs to the CF zone;
  CF's auto-created SPF is extended to include Resend's
  `include:_spf.resend.com`)
- Set their own org's `emailFrom` to `customer@example.com` in
  `/app/org-settings` — Path 1, on the Business+ tier
- Resend sends as `Mo <customer@example.com>`; replies go to
  `tidy-test-account@proton.me` via the catch-all

This gives the founder a personal, branded from-address without
managing a separate mailbox.

**Implementation references:**

- `app/src/lib/mail-slug.ts` — `resolveOrgFrom(org, env)` returns
  the resolved `from` + `source` (`path2_subdomain` | `path1_manual`
  | `env_default`); the route layer plumbs it into Resend.
- `app/src/routes/orgs.ts:202` — `PATCH /api/orgs/:id` updates
  `emailFrom` (owner-only).
- `app/AGENTS.md` — the per-org `emailFrom` field is owner-editable
  and falls back to `env.RESEND_FROM` when null. The route layer
  reads `c.get('org')` and passes `from: org.emailFrom` to
  `sendEmail()`.

**Tier-gating is NOT yet implemented in the code.** The
`emailFrom` field is currently free for any tier. Tier enforcement
is a v2 (M0) task: add a check in the `PATCH /api/orgs/:id` route
that rejects `emailFrom` updates on the Free tier with a 402
Payment Required + an upsell message. The path-2 subdomain
generation lives in `mail-slug.ts:validateMailSlug` — the
`TIDY_MAIL_DOMAIN` env var gates Path 2 entirely (it's not set in
v1; Path 2 is reserved for v2 when the `tidy.app` apex is acquired).

---

## 7. Trial Mechanic (week 7)

The 14-day free trial is the conversion engine. Every new signup enters
a 2-week Business-tier trial. The trial ends, the user gets a "Convert
to paid" CTA. If they convert, Stripe kicks in. If they don't, they
fall back to the Free tier.

### 7.1 Schema

- `organizations.trialEndsAt` — set on first org creation, 14 days out.
- `organizations.trialConvertedAt` — null until conversion.
- `organizations.convertedByUserId` — who flipped the switch.

### 7.2 Lifecycle

| Day | Event | What happens |
|---|---|---|
| 0 | Signup | `trialEndsAt = now + 14d`. Org is in trial. All Business features unlocked. |
| 1 | First login return | `usageEvents.login_returned` fires. |
| 7 | Mid-trial | Resend email: "Here's your trial health" (uses `usageRollups`). HubSpot Deal stage bumps to "Engaged" (health ≥ 30) or "At Risk" (health < 30). |
| 12 | Trial ending | Resend email: "2 days left — anything broken I'll fix for you." HubSpot Deal stage bumps to "Convert-Ready" (health ≥ 70) or "Needs Outreach" (health < 70). |
| 14 | Trial end | If `trialConvertedAt` is null, all Business features turn off. User falls back to Free. HubSpot Deal stage = "Expired". Resend email: "Trial ended, here's what you built." |
| Anytime | Manual convert | TidySuite team flips `trialConvertedAt` in the admin (Stripe is week 9 — until then, conversion is a manual flag). HubSpot Deal stage = "Won". |

### 7.3 Trial health score

Computed from `usageEvents` over the last 7 days:

| Signal | Points |
|---|---|
| `profile_created` | 25 |
| `customer_created` or `building_created` | 15 |
| `bid_created` | 25 |
| `bid_pdf_generated` | 20 |
| `bid_status_changed` to `won` | 15 |
| `login_returned` (≥ 1 return after signup day) | 10 |

Max: 100. Buckets:
- **< 30** — at risk. "Needs outreach" deal stage.
- **30–69** — engaged. Continue the trial.
- **≥ 70** — convert-ready. Aggressive sales motion.

The signal mix is intentional: the highest-value actions (PDF + won bid)
are worth the most. A user who only creates a profile (25) is exploring;
a user who wins a bid (15) is paying for the tool.

### 7.4 Concierge support

A "Concierge" link in the topbar, visible during trial (and to Business
tier after). Routes to a Tidy-hosted form (subject + body) that:
1. Creates a `concierge_tickets` D1 row (week 7 schema)
2. Creates a HubSpot Engagement note on the trial Contact
3. Logs a `usageEvents.concierge_ticket_opened` event
4. Sends a Resend email to the TidySuite team with the user's recent activity
   (from `usageEvents`)

If a trial user opens 3+ tickets in 7 days, auto-bump HubSpot Deal stage
to "high-intent" and ping the TidySuite team via Resend.

This is the conversion lever: "we'll fix anything broken for you during
trial, no questions asked." A user who has had 3 personal interactions
with the team converts at a dramatically higher rate than one who hasn't.

---

## 8. HubSpot Integration (week 7)

Two layers, intentionally separate. The first ships this week. The second
is a longer-term product play.

### 8.1 Layer 1 — Operational (TidySuite's sales pipeline)

The TidySuite team uses HubSpot to manage Tidy's own sales pipeline. Every
Tidy signup creates a HubSpot Contact + Deal; usage milestones bump the
Deal stage. The TidySuite team sees the whole trial pipeline in their
HubSpot dashboard.

**Bindings:**
- `HUBSPOT_API_KEY` — Personal Access Key (legacy `hapikey`) or Private
  App Token. Currently the legacy PAT is in
  `your password manager` (portal `000000000`).
- `HUBSPOT_PORTAL_ID` — the 9-digit portal ID, used for direct URLs.

**Sync events:**

| Tidy event | HubSpot action |
|---|---|
| User signup | Create Contact (email, name) + Deal in stage "Trial" |
| `profile_created` | Deal stage = "Engaged" (health ≥ 30) |
| `bid_pdf_generated` | Deal stage = "Active" (health ≥ 50) |
| Trial `trialEndsAt` reached | Deal stage = "Convert-Ready" (≥ 70) or "At Risk" (< 30) |
| `trialConvertedAt` set | Deal stage = "Won" |
| `concierge_ticket_opened` | Add Engagement note on Contact |
| 3+ tickets in 7 days | Deal stage = "High-Intent" |

**Implementation:**
- `src/lib/hubspot.ts` — thin wrapper. `createContact`, `createDeal`,
  `updateDealStage`, `addEngagement`, `addToList`.
- `src/lib/usage-events.ts` — `record(db, orgId, userId, type, metadata)`.
  Hooks called from existing routes. After every event, fire
  `syncHubSpot(orgId, eventType)` async (fire-and-forget; log failures).
- The HubSpot wrapper uses `?hapikey=...` query param auth (the legacy PAT
  format). When TidySuite regenerates as a Private App Token, switch to
  `Authorization: Bearer` header — no other code change.

### 8.2 Layer 2 — Product (CRM as a Tidy Business feature) — future

A future Corporate-tier (or v2 add-on) includes a CRM. The design has
two options; pick one when we get there:

**Option A: TidySuite-master with segments.** All Tidy CRM data lives in
TidySuite's HubSpot account, segmented per Tidy org via custom properties
or tags. Tidy users never have a HubSpot login; they see a CRM-shaped
view in Tidy's UI, powered by HubSpot under the hood.

**Option B: Each Tidy user connects their own HubSpot.** OAuth flow. Tidy
becomes a HubSpot integration partner. Per-tenant data isolation is
free; per-tenant API rate limits and cost are not.

**My recommendation: Option A for v1, Option B for v2.** Option A is
simpler to ship and lets Tidy control the UX. Option B is the right
answer long-term but requires HubSpot Marketplace listing + a paid
HubSpot account for each Tidy user ($20–$90/mo per seat = friction).

**Status: deferred.** Operational layer ships this week. Product layer
is a v0.9+ conversation.

---

## 9. Apollo.io Integration (week 7)

Apollo finds leads, HubSpot tracks them, Tidy converts them.

### 9.1 Use case

The TidySuite team uses Apollo to build a custom lead list of cleaning
business owners in target geos (e.g. "Owner" + "Janitorial" + "Florida",
employee count 1–25, revenue $250K–$5M). Cross-reference with existing
HubSpot customers (skip duplicates) → export a clean list.

### 9.2 Bindings

- `APOLLO_API_KEY` — in `your password manager`
- Apollo API uses the `X-Api-Key` header, NOT URL params (deprecation
  notice received 2026-08-07).

### 9.3 Implementation

- `src/lib/apollo.ts` — `searchPeople(filters)`, `enrichContact(email)`,
  `enrichCompany(domain)`.
- The custom lead list is built in `scripts/build-lead-list.ts` (a CLI
  script, not a /app route — runs in CI or on demand via
  `pnpm run leads:build`). It queries Apollo, cross-references HubSpot,
  writes a CSV to `app/data/lead-list-YYYY-MM-DD.csv`.

### 9.4 Free-tier awareness

Apollo free tier: 10,000 credits/month, 50 credits per search.
10K / 50 = 200 searches/month. One lead-list build = 1 search
(cross-reference is local). That's 200 build runs per month, way more
than needed.

---

## 10. Resend Email Integration (week 7)

### 10.1 Bindings

- `RESEND_API_KEY` — `wrangler secret put RESEND_API_KEY` (not yet set; awaiting TidySuite)
- `RESEND_FROM` — `wrangler.toml` var. Default: `"Tidy <[email protected]>"`
  for testing, or `"Tidy <[email protected]>"` once verified.

### 10.2 Templates

- `bid_sent` — "Your proposal is ready" with share link + PDF attached
- `bid_followup_day_7` — "Your trial health" summary
- `bid_followup_day_12` — "Trial ends in 2 days" reminder
- `trial_expired` — "Your trial ended, here's what you built"
- `concierge_notification` — to TidySuite team when a trial user opens a ticket
- `welcome` — on signup

All inline-CSS for Gmail/Outlook compatibility. Brand-locked (purple
header rule, Fraunces title, Inter body).

### 10.3 Free-tier awareness

- Resend free tier: 100 emails/day, 3,000/month.
- Trial emails per user: ~3 (day 7, day 12, end). For 100 active trials
  per month, that's 300 emails — well under 3,000.
- We will NOT hit the daily cap unless we onboard 100+ trials in a single
  day, which would be a great problem.

---

## 10a. Multi-tenant email architecture (v1, locked 2026-08-10)

User pushback, verbatim: *"if a user want to send a proposal to a client, why is it sending to or from me? like this needs to be user-specific environment."* Every operator in the SaaS should send email as themselves, not as the dev's Resend account. The operator is not technical — they don't know DNS, API keys, or Resend. Three paths on a spectrum, each trading operator setup for control. **All three are in scope**, but the rollout order is Path 1 → Path 3 → Path 2 (Path 2 requires Tidy to own a domain, which is a separate infra decision).

### 10a.1 Why three paths

- The default (no per-org config) just works — Resend's free-tier sender
  `Tidy <onboarding@resend.dev>` is owned by TidySuite-bot@proton.me. The
  *visible* FROM in the email is the Resend free-tier address, not Mo's
  personal email. Most operators don't notice or care.
- Operators who *do* care fall into two camps: (a) they want their own
  domain in the FROM for branding ("hello@moescleaning.com", not
  "Tidy <onboarding@resend.dev>"), (b) they're on Cloudflare and would
  love to skip the DNS work entirely.
- Path 2 (Tidy-owned subdomain) is the most magical UX but the biggest
  infra commitment. We do it when we have the bandwidth to own a domain
  + wildcard certs.

### 10a.2 Per-org data model (locked 2026-08-10)

| Column | Type | Purpose |
|---|---|---|
| `organizations.emailFrom` | TEXT NULL | The FROM for this org's emails. Format: `"Name <email@domain>"` or `"email@domain>"`. Null = fall back to env.RESEND_FROM. Set via PATCH /api/orgs/:id (owner-only) and edited at /app/org-settings. |
| `organizations.resendDomainId` | TEXT NULL | The Resend domain ID (from `POST /domains`). Used to poll verification status. Set when the operator adds a custom domain in /app/org-settings. |
| `organizations.cfApiTokenEncrypted` | TEXT NULL | Per-tenant Cloudflare API token (AES-GCM encrypted, key from env). Path 3 — operator grants scope to their DNS zone, Tidy auto-adds records. |
| `organizations.cfAccountId` | TEXT NULL | The CF account id the verified token belongs to. Populated when the token is first verified via `GET /user`. Path 3. |
| `organizations.cfZoneId` | TEXT NULL | The CF zone ID for the operator's domain. Resolved when the token is first used (`GET /zones?name=X`). Cached so we don't re-look-up on every poll. Path 3. |

### 10a.3 Route layer (current)

```ts
// lib/email.ts sendEmail signature
sendEmail(env, { from?, to, subject, html, text, bcc?, replyTo?, tags? })

// Route (e.g. lost-bids-api.ts) reads org config:
const orgEmailFrom = orgRow[0]?.emailFrom || undefined;
await sendEmail(env, { from: orgEmailFrom, to: partyEmail, bcc: [...] });
```

Precedence: `message.from` > `env.RESEND_FROM`. The route surfaces
`sentFrom` in the response so the UI can confirm "sent as X".

### 10a.4 Path 1 — Polished manual (shipped 2026-08-10)

Operator flow:

1. Goes to `/app/org-settings` (linked from topnav, /app/team, /app dashboard).
2. Sees "FROM address" field. Default is empty (uses the shared sender).
3. To set their own: enters `"Moes Cleaning Co <hello@moescleaning.com>"` → saves.
4. Optionally, adds a "Domain" so we can show DNS records and verify before sending.
   - Clicks "Add domain" → enters `moescleaning.com` → we POST /domains on Resend.
   - Page shows the DNS records (SPF, DKIM, DMARC) as copy-paste blocks.
   - Polls every 30s for verification status; badge flips from "Pending" to "Verified" when Resend confirms.
5. "Test send" button: sends a real test email to the operator's own address
   (or forwarding email if set) so they can verify the FROM works in
   their inbox BEFORE relying on it.
6. "Use shared sender" link: clears `emailFrom` + `resendDomainId`. One-click fallback.

What the operator never sees: Resend API calls, DNS verification logic, polling.
What the operator DOES do: paste 3 DNS records into their DNS provider (Cloudflare / Route53 / GoDaddy). 5 minutes, one-time.

**Why this is enough for 80% of operators:** most won't bother with custom FROM. The shared sender works, the email goes out, the customer doesn't care. The polished manual flow exists for the operators who care about branding.

### 10a.5 Path 3 — Per-tenant Cloudflare API (shipped 2026-08-10)

Operator flow:

1. Goes to `/app/org-settings`. Sees a new "⚡ Path 3 · Connect Cloudflare" card (only rendered when `TIDY_TENANT_SECRET_ENCRYPTION_KEY` is set on the environment).
2. Creates a Cloudflare API token at `dash.cloudflare.com/profile/api-tokens` (UI link is right there). Uses the "Edit zone DNS" template, or custom with `Zone:DNS:Edit` scope for one zone. ~30 sec, 2 clicks.
3. Pastes the token + their email domain into Tidy's form. Hits Connect.
4. Tidy verifies the token (`GET /user/tokens/verify`) and gets the operator's CF account info (`GET /user`) — shows "this is the account you're connecting as" in the response.
5. Tidy finds the zone for the domain (`GET /zones?name=X`) — operator's CF account must already contain the zone (they add the domain to CF first, like any CF user).
6. Tidy reuses the org's existing Resend domain if one is set (Path 1), or creates a new one (`POST /resend.com/domains`).
7. Tidy maps each Resend DNS record to CF format and adds it (`POST /zones/:id/dns_records`). Idempotent: skips records that already exist with matching name+content. DKIM TXT, SPF, return-path MX, send CNAME — all the records Resend needs.
8. Tidy encrypts the token (AES-GCM-256) and persists `cfApiTokenEncrypted` + `cfAccountId` + `cfZoneId` to the org row.
9. UI auto-polls Resend every 30s for verification. When Resend reports `status: "verified"`, the page reloads — `GET /api/orgs/:id/domain` (Path 1's endpoint) auto-sets `emailFrom = domain.name`.

**What the operator sees in the UI when Path 3 is active:**
- Pre-connect: form with API token (password field) + email domain + a "Get one here" link to CF's token page. Submit shows "Connecting…" then "Connected. N record(s) added."
- Connected: zone id, CF account id, Resend status badge (Pending → Verified ✓), "Resync records" + "Disconnect" buttons.
- The existing Path 1 "Sending domain" section shows the DNS records (in case the operator wants to verify what was added) and the Resend status, with the same 30s auto-poll.

**Why Path 3 over Path 1:** Path 1 is "operator copies 3-4 DNS records into CF" (5 min, error-prone). Path 3 is "operator pastes a token, Tidy does the rest" (30 sec). Same end-state (operator's domain, custom FROM), no Resend setup either way.

**Why Path 3 over Path 2:** Path 2 (`@tidy.app`) is simpler (no token, no CF account needed) but the FROM is on Tidy's domain. Path 3 keeps the FROM on the operator's own domain. For a real business, the operator's own domain is the right answer.

**Tradeoff:** only works for Cloudflare users (~70% of small-business operators per CF market share). Non-CF operators fall back to Path 1 (manual DNS) or Path 2 (Tidy subdomain).

**Security model:**
- The CF API token is **encrypted at rest** using AES-GCM-256. Key is `TIDY_TENANT_SECRET_ENCRYPTION_KEY` (32 bytes, base64 — generate with `openssl rand -base64 32`). Set via `wrangler secret put` in prod.
- The same key is used for every tenant. Losing the key means losing access to every encrypted token (operators would have to reconnect Path 3 — a 30-second re-paste).
- The token is **decrypted only at the moment of the API call**, inside `lib/tenant-cf-setup.ts` (and `lib/cloudflare.ts`). Never logged, never sent to the client, never included in error messages.
- Recommended scope: `Zone:DNS:Edit` for **one zone** (not account-wide). The token can edit DNS for one specific zone, nothing else. The operator can revoke at any time from the CF dashboard.
- AES-GCM is authenticated encryption — tampered ciphertext throws on `decrypt()`, so the route layer surfaces 500 to the operator if the row was tampered with.

**Recommended CF API token scope:**
- Template: "Edit zone DNS" (CF's preset)
- Permissions: `Zone` → `DNS` → `Edit`
- Zone Resources: `Include` → `Specific zone` → `[select the zone you want to send from]`
- TTL: optional expiry, recommended ≤ 1 year
- The UI links directly to `dash.cloudflare.com/profile/api-tokens` with the right template pre-selected (when CF supports deep links — fallback to the generic page).

**Resend → CF record mapping** (in `lib/cloudflare.ts:mapResendRecordToCf`):
- Resend returns MX records as `"<priority> <host>"` (e.g. `"10 feedback-smtp.us-east-1.amazonses.com"`). CF's API takes them as separate `content` + `priority` fields. The helper parses the priority out, throws on unparseable values.
- TTL: Resend's `"Auto"` → CF's `1` (CF's auto sentinel). Numeric strings parse to integers.
- Records Resend needs (DKIM, SPF, MX, return-path) must NOT be proxied through CF (orange-cloud). CF's API defaults `proxied: false` for non-A/AAAA records; we don't set it explicitly.

**Schema (migration 0017):**
- `organizations.cf_api_token_encrypted` (TEXT NULL) — AES-GCM-encrypted token
- `organizations.cf_account_id` (TEXT NULL) — populated when the token is first verified
- `organizations.cf_zone_id` (TEXT NULL) — cached zone id (we don't re-look-up on every poll)

**Route surface (owner-only, in `routes/orgs.ts`):**
- `GET    /api/orgs/:id/connect-cloudflare` — get status (any member)
- `POST   /api/orgs/:id/connect-cloudflare` — body: `{ apiToken, domain }` — connect
- `DELETE /api/orgs/:id/connect-cloudflare` — disconnect (clears the encrypted fields, leaves the DNS records + Resend domain alone)
- `POST   /api/orgs/:id/connect-cloudflare/resync` — re-add any Resend records missing from the zone (operator accidentally deleted one)

**Disconnects don't delete DNS records.** The records are harmless to leave; the operator can delete them in CF manually if they want. We also don't delete the Resend domain — Path 1's `resendDomainId` is independent of Path 3.

**Token rotation:** if the operator revokes the CF token (or it expires), Path 3 stops working — the next status poll returns 401. The UI surfaces "token expired, please reconnect" and the operator goes through Connect again. No data loss — the encrypted token is just replaced.

### 10a.6 Path 2 — Tidy-owned subdomain (shipped 2026-08-10)

Operator flow:

1. Goes to `/app/org-settings`, sees a "✦ Use a `tidy.app` address" card (only rendered when `TIDY_MAIL_DOMAIN` env var is set).
2. Types a slug — the form does a live availability check (`GET /api/orgs/:id/mail-slug/check?slug=X`) so the operator sees green ✓ / red ✗ as they type.
3. Hits Save. Server validates the slug (regex + reserved words + length + uniqueness across orgs), stores it on `organizations.mail_slug`, and the route layer auto-derives `emailFrom` as `{Org Name} <hello@{slug}.{TIDY_MAIL_DOMAIN}>`.
4. Done. No DNS, no Resend setup. The next re-engage email goes out as `Moes Cleaning Co <hello@moescleaning.tidy.app>`.

**Why this is the magic option:** zero operator skill required. Tidy owns the apex domain (e.g. `tidy.app`) with **wildcard DKIM** registered in Resend. Every subdomain (`moescleaning.tidy.app`, `acme.tidy.app`, etc.) is automatically verified by the wildcard — no per-subdomain DNS or Resend setup.

**Slug rules** (in `lib/mail-slug.ts`): 3-32 chars, lowercase a-z / 0-9 / hyphens, no leading/trailing hyphen, no consecutive hyphens, no reserved words (`www`, `api`, `admin`, `tidy`, `mail`, `postmaster`, etc.). Uniqueness across all orgs is enforced by a partial unique index in the DB (migration 0016) plus an application-layer check that returns a clean 409 on collision.

**Display name is the org name** (or a title-cased slug if the org hasn't set a name yet). Operators who want a different display name edit the org's name field on the same page.

**Env vars:**
- `TIDY_MAIL_DOMAIN` — the apex Tidy owns (e.g. `tidy.app`). When unset, the Path 2 card is hidden in the UI. **No code change needed to swap domains** — flip the env var, redeploy.
- `TIDY_MAIL_FROM_PREFIX` — default `hello`. Override to `team` / `contact` / etc. if you want a different local part.

**Infrastructure required (one-time, manual setup — not part of the code):**
1. Buy the apex domain (e.g. `tidy.app` via Cloudflare Registrar, Namecheap, Porkbun — ~$15/yr).
2. Add it to Resend as a domain. In Resend's dashboard: Domains → Add Domain → enter `tidy.app` → choose "Wildcard" DKIM (Resend's `*.tidy.app` selector). Resend will return DNS records to add.
3. Add the Resend DNS records to the apex domain in Cloudflare (or your DNS provider):
   - DKIM TXT for `*.tidy.app` (the wildcard selector Resend returns)
   - SPF (optional but recommended): TXT for `tidy.app` → `v=spf1 include:_spf.resend.com ~all`
   - Return-path MX (if you want bounce handling): MX for `send.tidy.app` → Resend's priority
4. Wait for Resend to verify the domain (usually 5-30 minutes).
5. Set `TIDY_MAIL_DOMAIN=tidy.app` in wrangler.toml (or as a wrangler secret) and deploy.

**Schema (migration 0016):**
- `organizations.mail_slug` (TEXT NULL) — the slug the operator picked
- Partial unique index on `mail_slug` WHERE NOT NULL (multiple orgs with NULL slugs are fine; non-null slugs must be unique)
- Resolved `emailFrom` is **not stored** — it's derived on every read by `lib/mail-slug.ts:resolveOrgFrom()`. This means changing the org name or `TIDY_MAIL_DOMAIN` env var takes effect immediately with no migration.

**Precedence** (in `lib/mail-slug.ts:resolveOrgFrom`):
1. `org.mailSlug` + `env.TIDY_MAIL_DOMAIN` set → auto-derived `{Org} <hello@{slug}.tidy.app>` (Path 2)
2. `org.emailFrom` set → that (Path 1 — manual custom domain)
3. `env.RESEND_FROM` → shared Resend free-tier sender

**What the operator sees in the UI when Path 2 is active:**
- The "Email FROM address" field is disabled and shows a note "Currently overridden by your Path 2 slug below. Clear the slug to edit this field."
- A new "✦ Use a `tidy.app` address (zero setup)" card shows the slug as a chip + the derived FROM. "Clear slug" button drops it.
- A "Use the shared sender" button at the bottom of the page clears everything in one click.

**What the operator never sees:** Resend API, DNS records, DKIM keys, MX records. They pick a slug and that's it.

### 10a.7 Forwarding email (per-user, locked 2026-08-10)

Distinct from per-org FROM. The forwarding email is the **BCC** for any
email Tidy sends on the operator's behalf. Set on `/app/profile` (per-user,
not per-org — the operator's main inbox is theirs regardless of which
org they're currently viewing). When null, no BCC. Resend accepts the
BCC alongside `to`.

### 10a.8 Operator experience summary

| Path | Setup time | Operator skill | FROM looks like |
|---|---|---|---|
| (default, no org config) | 0 min | none | `Tidy <onboarding@resend.dev>` |
| Path 1 (manual) | ~5 min, one-time | "I can paste a value into a DNS form" | `Moes Cleaning Co <hello@moescleaning.com>` |
| Path 2 (Tidy subdomain) | 0 min | none | `Moes Cleaning Co <hello@moescleaning.tidy.app>` |
| Path 3 (Cloudflare) | ~1 min, one-time | "I can create a CF API token" | same as Path 1 |

Path 1 shipped 2026-08-10. Path 2 shipped 2026-08-10 (code is domain-agnostic — the env var decides what domain Tidy "owns"; we ship the code, you buy the domain when you're ready; apex domain TBD). Path 3 shipped 2026-08-10.

### 10a.9 Future email work (deferred)

- **Path 2 is shipped, but the apex domain Tidy owns is not yet decided** — the code is domain-agnostic (read from `TIDY_MAIL_DOMAIN` env). When TidySuite is ready to buy + set up the apex, set the env var and Path 2 is live for every operator. The wildcard DKIM is the hard part of the infra setup. Decision deferred to a future TidySuite spend cycle.
- **Per-tenant Resend API keys (v3)** — each org has their own Resend account + quotas + billing. Real production cutover for a multi-tenant SaaS. Not in scope until we have paying customers at scale.
- **Tidy-owned app apex** (separate from the email apex) — if Tidy ever wants its own home (`tidy.app` for the app itself, not just email), that's a separate infrastructure decision. The current app is at `tidyhq.app` and works fine.

---

## 10b. PDF template layout

The bid proposal and the invoice both render to a single US-Letter PDF via `app/src/lib/pdf.ts`.

- **Proposal**: **v3 redesign (locked 2026-08-11)** — TidySuite brand refresh + adaptive layout by item count. See §10b.2.
- **Invoice**: **v3 redesign (locked 2026-08-11)** — TidySuite brand refresh + adaptive layout by item count. Same cap rules as the proposal. See §10b.7.

### 10b.1 Why one-page

The v1 PDF is a one-page document. Bids with > 16 line items trip a `P_MAX_LINE_ITEMS` guard and throw a clear error directing the operator to the v2 long-bid template. The vast majority of cleaning bids fit (typical bid is 4-12 areas); forcing one page keeps the customer-facing artifact tight and makes the printed/signed copy a single sheet. **Invoices use the same cap (16)** — see §10b.7.

### 10b.2 Proposal v3 redesign (locked 2026-08-11)

The proposal PDF was rebuilt top-to-bottom on 2026-08-11 to match the TidySuite brand and ship the operator's "show your work" ask. Locked in via the `app/scripts/sample-bid-v3.mjs` sample, the design is:

**Top block (header):**
- T monogram (22×22 purple square, cream "T")
- "Cleaning Proposal" — 32pt Times Bold Italic, ink color
- Date in top-right (9pt, ink-soft)
- Thin purple rule under the title

**Customer block (subtitle):**
- Customer name — 14pt Helvetica Bold, ink
- Site address — 10pt Helvetica, ink-soft

**LINE ITEMS table:**
- Each row: main row + sub-line
  - Main row: description left, freq + price right (11pt main, 10pt freq, 11pt price)
  - Sub-line indented 18pt: `x1 · 2,000 sqft · 4.5 hrs · $58.00/hr` (9pt helv, ink-soft)
  - Hairline rule between rows
- Sub-categories (`count`, `sqft`, `hours`, `rate`) are toggleable per bid — see `bids.show_sub_categories` JSON column. Default = all four on.

**SCOPE OF WORK block:**
- Eyebrow + 4-6 bullets, 14pt apart
- Default bullets cover service schedule, what's included, walkthrough cadence, pricing validity, cancellation, payment terms
- Override via `input.scopeLines` (and the per-bid scope is also configurable in the bid form — future slice)

**Bottom block (anchored to bottom of page):**
- "Monthly Total" label + 28pt Times Bold Italic amount, ink
- Hairline rule, then `ACCEPTED BY` / `DATE` labels + signature lines (INK_2 mid-tone)
- "From" branding right-aligned (operator name + email + phone) — sits just above the footer rule
- TidySuite · tidyhq.app + `Proposal · YYYY-MM-DD` footer

**Adaptive layout by line-item count** (locked 2026-08-11):

| Count | Layout | Body font | Spacing | Total size | SCOPE bullets |
|------:|--------|----------:|---------|-----------:|--------------:|
| 1-4 | 1-column, full v3 | 11pt | 16/16/18 | 28pt | 6 |
| 5-8 | 1-column, compressed | 10pt | 12/10/12 | 24pt | 4 |
| 9-16 | 2-column | 9pt | 12/8/14 | 22pt | 4 |
| 17+ | **throw** "use long-bid template" | — | — | — | — |

**Rule (2026-08-11): after 8 items → 2-column.** This is the v3 hard-cap strategy. The 1-column can't fit more than ~4 items with the 6-bullet SCOPE block + 28pt total + sig + From + footer. The 5-8 compressed branch uses tighter spacing and 4-bullet SCOPE to fit one page. The 9-16 branch splits the table into two columns (8 per column) with tighter font. The 13-16 sub-branch bumps `itemsEyebrowY` from 540 → 560 so the sig block + From + footer have breathing room at the bottom of the page (without this, the 16-item case lands the sig line at y=118 with From at y=86, only 32pt apart and visually crammed). Anything beyond 16 throws with a clear "use the long-bid template" message — that's a future slice.

**Sample scripts (the design source of truth):**
- `app/scripts/sample-bid-v3.mjs` — 4 items, canonical v3 1-column (the design lock-in)
- `app/scripts/sample-bid-v3-hardcap.mjs` — 16 items, 1-column (overflows, kept as the "what doesn't fit" reference)
- `app/scripts/sample-bid-v3-hardcap-2col.mjs` — 16 items, 2-column (the hard-cap strategy)
- `app/scripts/sample-bid-v3.mjs` — the design source of truth

### 10b.3 Header layout (proposal v3, locked 2026-08-11)

The proposal v3 header is intentionally simple: a single "Cleaning Proposal" line with a T monogram, date in the top-right, and a thin purple rule. No eyebrow / title / subtitle stack — that's a v0.9 carryover that didn't match the TidySuite brand. The v3 layout:

```
[ T ]   Cleaning Proposal                                August 11, 2026
─────────────────────────────────────────────────────────────────────────
```

Concrete rules:
- T monogram (22×22 purple square, cream "T") at the top-left, 72pt from the page edge.
- "Cleaning Proposal" — 32pt Times Bold Italic, ink color, immediately to the right of the monogram. Position: `MARGIN_X + monoSize + 14` for x, baseline at the monogram's top + `monoSize - 6`.
- Date (9pt Helvetica, ink-soft) in the top-right, right-aligned, baseline aligned with the title cap.
- Purple rule (0.75pt, primary) drawn 28pt below the monogram's bottom, spanning the full content width.

### 10b.4 Signature block (proposal v3, locked 2026-08-11)

The v3 signature block is the standard legal-doc pattern, sandwiched between the Monthly Total and the "From" branding:

```
─── (thin rule above the block) ───────────────────────────
ACCEPTED BY                            DATE
_______________________________        ______________________
                  (blank space for the signature)
```

Concrete rules:
- Thin rule (0.5pt, hairline) drawn 28pt BELOW the total amount baseline.
- "ACCEPTED BY" label (8pt, bold, ink-soft) on the left, "DATE" label on the right, both in the SAME row.
- Signature line: starts 90pt right of the left margin, runs 200pt wide, drawn 16pt below the label baseline.
- Date line: 130pt wide, drawn on the right side.
- Line color: INK_2 (mid-tone between INK and INK_SOFT) — softer than the heavy rule, but visible against the cream paper.
- "From" branding sits 30pt below the signature line baseline, right-aligned, 9pt helv ink-soft. Format: `From <name>  ·  <email>  ·  <phone>`.

### 10b.5 Files touched (proposal v3, locked 2026-08-11)

- `app/src/lib/pdf.ts` — full rewrite of `renderBidProposal` (v0.9 → v3). The new renderer uses the TidySuite brand tokens (ink `#241538`, paper `#F5EFE6`, primary purple `#663399`, hairline `#C7BEB1`), 32pt Times Bold Italic headline, 2-column adaptive table for >8 items, SCOPE block, sig block, and "From" branding.
- `app/src/lib/__tests__/pdf.test.ts` — 24 tests covering both proposal and invoice, including: 1-col ≤8, 2-col 9-16, invoice 13-16 compact branch, overflow guard at 17+ (proposal) and 17+ (invoice), sub-category toggles, custom scope lines, PAID stamp, tax row.
- `app/src/db/schema.ts` — added `count INTEGER DEFAULT 1` and `freq TEXT DEFAULT 'monthly'` to `bidLineItems`; added `showSubCategories TEXT` to `bids`.
- `app/migrations/0025_bid_line_items_count_freq.sql` — `bid_line_items` gets `count` + `freq`.
- `app/migrations/0026_bids_show_sub_categories.sql` — `bids` gets `show_sub_categories` (JSON array of `count`/`sqft`/`hours`/`rate`).
- `app/src/routes/bids.ts` — `renderBidPdf` passes `count`, `freq`, and parsed `showSubCategories` to the renderer. PATCH handler validates + serializes `showSubCategories`.
- `app/src/routes/app-bid-detail.ts` — quick-edit form gains 4 sub-category checkboxes; wires the JSON to the PATCH body.
- `app/scripts/sample-bid-v3.mjs` — design source of truth (4 items, canonical v3).
- `app/scripts/sample-bid-v3-hardcap.mjs` — 16 items in 1 column (overflows; reference for "what doesn't fit").
- `app/scripts/sample-bid-v3-hardcap-2col.mjs` — 16 items in 2 columns (the hard-cap strategy).
- `app/src/lib/page.ts` — `.check` class for the inline checkbox row.
- `app/scripts/sample-invoice-v3.mjs` — invoice v3 design source of truth (4 items, sent status). Set `status: 'paid'` to preview the PAID stamp.

### 10b.6 Invoice v3 redesign (locked 2026-08-11)

The invoice PDF was rebuilt on 2026-08-11 to match the proposal v3 brand language. Same TidySuite brand tokens, same T monogram, same big italic serif headline style, same adaptive layout. Locked in via `app/scripts/sample-invoice-v3.mjs`.

**Top block (same as proposal):**
- T monogram (22×22 purple square, cream "T")
- "Invoice" — 32pt Times Bold Italic, ink
- Issue date in top-right (9pt, ink-soft)
- Thin purple rule under the title

**Customer + meta block (two columns under the title):**
- **BILL TO** (left) — customer name, contact, address, email, phone
- **Invoice meta** (right) — Invoice # / Issued / Due / Status
  - `paid` → primary (purple), bold
  - `overdue` → red `#C75A3C`, bold
  - `sent` → ink, bold
  - `draft` → ink-soft, bold

**LINE ITEMS table:**
- Columns: Description (left) · Qty · Rate · Total (right)
- No sub-line (no math breakdown on invoices — that's the proposal's job)
- Hairline rules between rows
- Per-line description; no truncation in 1-col mode (long descriptions fit in 2-col by wrapping; v1 caps the width at 1-col for now)

**PAYMENT TERMS block (full width, mirrors the proposal's SCOPE):**
- Eyebrow + 3 bullets at 14pt apart
- Default bullets: due date, late fee, reference number
- Override via `input.paymentTerms`

**Totals block (right-aligned under the thin rule):**
- Subtotal (right-aligned amount)
- Tax (only when `taxCents !== 0`)
- **Total Due** — big italic serif, the visual hero (28pt for 1-col ≤4, 24pt for 1-col 5-8, 22pt for 1-col 9-12, 18pt for 1-col 13-16)

**Bottom block:**
- Optional Notes (above From, if `input.notes` is set)
- "From" branding (right-aligned, above footer)
- Footer: TidySuite · tidyhq.app + `Invoice · <number>`

**Adaptive layout by line-item count** (matches the proposal):

| Count | Layout | Body font | Spacing | Total Due size |
|------:|--------|----------:|---------|---------------:|
| 1-4 | 1-column, full v3 | 11pt | 24pt row gap | 28pt |
| 5-8 | 1-column, compressed | 10pt | 18pt row gap | 24pt |
| 9-12 | 1-column, tight | 9pt | 20pt row gap | 22pt |
| 13-16 | 1-column, compact | 8pt | 14pt row gap | 18pt |
| 17+ | **throw** "use a multi-page template" | — | — | — |

**Rule (2026-08-11): the invoice stays 1-column for ALL item counts.** The invoice has 4 columns (Description + QTY + RATE + TOTAL) which is 2x the proposal's column count. 2-column layouts don't have enough horizontal space for those 4 columns without truncating descriptions aggressively, so the invoice is 1-column throughout. The cap was raised from **12 to 16** on 2026-08-11 after the user pointed out that the 16-item max case had the totals crashing into the From / footer block. The 13-16 branch uses even tighter settings (8pt body, 3pt+3pt padding, 14pt row gap, 7pt PAYMENT TERMS, 18pt Total Due) so 16 items fit on a single page with room for PAYMENT TERMS + Subtotal + Total Due + From + footer below. 17+ throws with a clear "use a multi-page template" message.

**PAID stamp** (top-right, rotated -12°, primary at 22% opacity, 80pt helvBold):
- Only renders when `status === 'paid'`
- Sits over the line items table area (at y=380) so the totals at the bottom stay clean
- Status field in the meta block also flips to "PAID" in primary (purple), bold
- Bigger and more visible than the v0.9 stamp (was 64pt at 18% opacity)

### 10b.7 Why the same template for invoices

### 10b.6 Why the same template for invoices

The customer-facing PDF artifact needs to feel like the same product. The invoice and the proposal share a brand mark, header layout, signature block, footer treatment, and totals typography. Two visually different documents would signal "this came from two different systems" — which is true (different routes) but should not be visible. The lockstep is intentional; if we ever want to diverge, that's a v2 conversation.

---

## 10c. LLM per-form budget (v0.9, locked 2026-08-10)

The "Draft with AI" button on the bid builder is metered per-form, not per-LLM-call. The detail is in `docs/LLM-SHIFT-PLAN.md` §"Tier-based metering" + §"Level 3 — Draft with AI." The summary that lives in DESIGN.md:

- One `llm_bid_draft` event per click, regardless of how many internal
  round-trips the route makes (Call 1 for areas + metadata is
  always fired; Call 2 for optional profile suggestion is fired only
  if no profile is picked AND the description has segment cues).
- Event emission moves from `app/src/lib/llm.ts` (the LLM wrapper)
  to `app/src/routes/bids.ts:POST /draft-with-llm` (the route
  handler). The lib is silent; the route is the unit of metering.
- The `usage_events` schema is unchanged. Only the emission site
  moves.
- The 2026-08-11 pricing revision locked AI to Pro and Corporate
  only and tied the cap to bid count instead of a separate monthly
  allowance. Per-form metering is unchanged in shape (1
  `llm_bid_draft` event per "Draft with AI" click); the cap is now
  the tier's bid count (Pro=75, Corporate=500). Free / Solo /
  Business get 0 (route layer returns 403 `tier_not_eligible`). See
  [`PRICING-DECISION-LOG.md` §3.1](./PRICING-DECISION-LOG.md#resolved-decisions-2026-08-11-0656-edt).

**Why per-form:** operators think in bids, not in API round-trips.
Per-form keeps the budget simple ("you have 3 AI drafts this month
on Free") and avoids punishing complex bids (a 20-area bid shouldn't
burn 20× a 1-area bid's worth of budget). The LLM does more work for
complex bids; that's our cost, not theirs. Per-area was considered
and rejected because it would push operators toward simpler LLM
outputs (the wrong direction — we want richer AI drafts, not
shorter ones).

**The fields the LLM fills (v0.9, locked):** title, coverSubtitle,
visitsPerMonth, areas. Customer/building/profile remain
operator-picked (the LLM can *suggest* a profile in Call 2 but
doesn't auto-set it; the operator confirms in the form).

---

## 11. Conversion Paths

### 11.1 Apollo → the authoring agent (existing)

Apollo finds cleaning-company leads → TidySuite team pitches website
(mockup → deposit → demo → launch). Closed deals become Tidy prospects.

### 11.2 the authoring agent → Tidy (new)

When a the authoring agent client signs a website engagement, the proposal
includes a Tidy Business subscription as a value-add. "We'll build your
site AND give you the tool to manage the customers it brings in." The
client gets a 14-day free trial of Tidy Business on delivery day.

This is the **the authoring agent → Tidy conversion contract** — the biggest
money-maker per the 2026-08-07 strategy session.

### 11.3 Tidy Free → Tidy Business (new, week 7)

Free user signs up, explores the bidding engine, hits the 14-day Business
trial CTA, converts to paid via Stripe (week 9). Until Stripe lands, the
conversion is a manual flag set by the TidySuite team (HubSpot Deal stage
"Closed-Won").

### 11.4 Tidy trial → Tidy Business (week 7)

The core SaaS conversion loop. 14-day trial of Business features →
Concierge support → health-score signals → Resend day-7/day-12 emails →
HubSpot Deal stage nudges → TidySuite team outreach → conversion.

---

## 12. Free-Tier Awareness (Cloudflare + 3rd-party budgets)

| Service | Free tier | Beta usage (estimate) | Headroom |
|---|---|---|---|
| Cloudflare Workers | 100K req/day, 10ms CPU/req | ~50 req/day (7 users) | 2000x |
| Cloudflare D1 | 5M rows read/day, 100K written/day | ~50 reads, ~10 writes/day | 100Kx |
| Cloudflare R2 | 10GB-month storage, 10M Class A / 100M Class B ops | ~5 PDFs (~25KB total), 0 ops | ∞x |
| Better-auth | Free (open source) | N/A | ∞ |
| Resend | 100 emails/day, 3,000/month | ~3 emails/trial × 30 active trials = 90/month | 33x |
| HubSpot | Free CRM (up to 5 users, 1M contacts) | 1 user (TidySuite team), ~50 trial contacts | 20Kx |
| Apollo.io | 10K credits/month, 50/search | 1 search/month (lead list build) | 200x |
| Stripe | Free until first charge | N/A (not live) | — |

No billing triggers. Beta is comfortable 2–3 orders of magnitude under
any limit. The first thing that would scale-pressure is Workers CPU
duration (10ms/req). PDF rendering at ~50–100ms is the largest CPU
spend; mitigated by the fact that R2 stores the PDF after first render,
so repeat reads are 0 CPU.

---

## 13. Phasing Status

| Week | Scope | Status |
|---|---|---|
| 1 | Worker + D1 + health check | ✅ Done |
| 2 | Auth (better-auth) + org management + sign-in UI | ✅ Done |
| 3 | Price profile + customer + building/area CRUD | ✅ Done |
| 4 | Bidding engine v1 (calculator + draft bids) | ✅ Done |
| 5 | Bid editing + UI + side-by-side + templates | ✅ Done |
| 6 | PDF generation (R2 + pdf-lib) | ✅ Done |
| 6 polish | visitsPerMonth + share links + coverSubtitle | ✅ Done |
| v0.7 polish | Inline-edit panel + multi-org switching + Wrangler 4 | ✅ Done |
| **v0.8 brand** | **Color swap to RebeccaPurple** | **✅ Done (this commit)** |
| **v0.8 design** | **Design doc (this file)** | **🚧 In progress** |
| **v0.8 growth** | **Trial schema + usage tracking + HubSpot + Apollo + concierge** | **⏳ Next** |
| **v0.8 email** | **Multi-tenant email architecture (per-user BCC + per-org FROM) — §10a.1 Path 1** | **✅ Done (2026-08-10)** |
| **v0.8 email** | **Path 2 — Tidy-owned subdomain (code shipped; apex domain TBD) — §10a.6** | **✅ Code done (2026-08-10)** |
| **v0.9 theme** | **Dark purple `--ink: #241538` + brighter amber `#E8B847` + radial wash surface treatment — §5.1 / §5.1a** | **⏳ Next (this PR)** |
| **v0.9 PDF** | **Header + signature block rework + same template for invoices — §10b** | **⏳ Next (this PR)** |
| **v0.9 isolation** | **Per-org isolation proof script — §15** | **⏳ Next (this PR)** |
| **v0.9 LLM** | **Per-form budget (event moved to route layer) + multi-call (areas + metadata + optional profile) — §10c / LLM-SHIFT-PLAN.md §Level 3** | **⏳ Next (this PR)** |
| **v0.9 empty-bid** | **Re-render form with inline error on missing title** | **⏳ Next (this PR)** |
| **v0.9 logo** | **Modern "TidySuite" + one-time brush-in + amber nav links (all pages) — §5.3** | **✅ Done (2026-08-10)** |
| 7 (original) | Bid lifecycle: send, view tracking, won/lost, follow-up cron | ⏳ Superseded by v0.8 growth (wider scope) |
| 8 | CRM: prospect pipeline + customer conversion | ⏳ Future |
| 9 | Invoicing + Stripe | ⏳ Future |
| 10 | Customer self-service + pay-by-link | ⏳ Future |
| 11 | Marketing site rebuild (React + Vite?) | ⏳ Future |
| 12 | Polish, design pass, mobile QA, internal beta | ⏳ Future |

### 13.1 Deferred (with reasons)

- **User invites** — multi-org exists; invite flow doesn't yet. Single-
  user-per-org is the common case in beta.
- **Magic link / password reset / email verification** — Resend binding
  lands in week 7 alongside the trial email templates. Magic link is
  a day-2 addition.
- **React + Vite migration** — UI is server-rendered HTML + progressive
  enhancement; revisit in week 11 (marketing site) or never (the SaaS
  is intentionally simple).
- **Tidy users' own HubSpot accounts (Layer 2 product CRM)** — see §8.2.

---

## 14. Open Questions

1. **Resend `from` address.** Use `onboarding@resend.dev` for beta (no
   setup), or set up a verified domain like `tidyhq.app`? Domain setup
   unlocks real branding in the email client; `onboarding@resend.dev`
   gets the work done but looks scammy.
2. **Apollo lead-list owner.** The TidySuite team runs lead gen manually
   today (spreadsheet + Apollo UI). The CLI script is a force-multiplier
   but still needs a human to act on the output. Who owns the weekly
   lead-list review?
3. **Concierge SLAs.** When a trial user opens a Concierge ticket, how
   fast does the TidySuite team respond? "Within 1 business day" is the
   baseline. Anything stricter?
4. **Trial extension policy.** When a trial user is at health ≥ 70 on
   day 14, do we auto-extend by 7 days, or push them to convert? Auto-
   extension is the friendlier move but can mask friction. Recommend
   "auto-extend once, then expire" — give them a second wind, but
   don't let trials run forever.
5. **HubSpot Private App Token migration.** The current PAT in
   `hubspot-and-apollo-key.txt` is the legacy `hapikey` format. Modern
   HubSpot recommends Private App Tokens for new integrations. Generate
   a new one and switch the wrapper to `Authorization: Bearer`? Zero
   code change, just secret rotation. (Filed as a follow-up — not
   blocking.)
6. **Logo / wordmark decision.** ✅ **Resolved 2026-08-10 — v0.9.3** —
   modern sans-serif "TidySuite" wordmark in Outfit (Google Fonts), brand
   amber, with per-letter brush-in animation that plays ONCE on page
   load and holds (no loop). All navbar links (marketing + dashboard
   + auth + pay + invite-accept) flipped to amber. v0.8 "T" monogram
   replaced everywhere (navbar, favicon, auth-card). See §5.3. The
   `_logos-options/` PNGs are kept as historical reference but are NOT
   the source of truth. Still TODO: static `og.png` with the new
   wordmark.
7. **Two-factor authentication.** Locked out of v0.9.1 (deferred to
   v2+). Tidy targets solo-operator cleaning businesses; the threat
   model is "operator forgets their password," not "enterprise user
   gets phished." 2FA adds signup friction without unlocking the
   trial→paid funnel. **Revisit when:** a paying customer asks, the
   product moves up-market (multi-user orgs with seat-level roles),
   or SOC 2 pressure comes from a larger customer. better-auth has
   TOTP support, so the cost is low when we want it. See §19.8.
8. **Email verification on email/password signup.** Today
   better-auth auto-signs in on signup (no email verification). When
   §19 (OAuth) lands, an account-linking edge case opens: a user
   signs up with `alice@gmail.com` (no verify), then signs in with
   Google (verified), and we link the accounts — the previously-
   unverified email is now linked to a verified Google identity.
   Mitigation is to require verification on email/password signup.
   Small PR; defer to after §19 ships so we can test the linking
   behavior end-to-end before adding friction.

---

## 15. Per-org isolation proof (locked 2026-08-10)

The SaaS is multi-tenant: the org is the tenant, and every DB query
in `app/src/routes/*.ts` filters by `orgId` from the active org. The
membership table (`members`) is the source of truth for "which orgs
the current user belongs to," re-verified on every request. The
`requireAuth` middleware resolves `c.get('org')` from session →
`members` lookup; the `tidy_active_org` cookie is re-verified against
`members` on every request. If the cookie points to an org the user
isn't a member of, it falls back to the first org and re-sets the
cookie. No bid in another org should ever be readable.

This section captures the script that *proves* it. Shipped as a
test, not a one-shot.

### 15.1 Script

`app/scripts/verify-org-isolation.ts` — a Vitest-runnable
integration test (or a standalone `pnpm tsx` script) that:

1. Connects to the target D1 (local or prod — see §15.3).
2. Creates two scratch orgs (`org-a` and `org-b`) with two scratch
   users (`user-a` and `user-b`), one member per org. Names are
   synthetic; no real data touched.
3. Creates one bid per org with synthetic titles ("Isolation Test
   Bid A" / "Isolation Test Bid B"), synthetic dollar amounts, no
   real customer or building references.
4. Logs in as `user-a` (sets the session cookie).
5. Asserts the following — every assertion must pass:
   - `GET /api/bids` (list) returns only `org-a`'s bid. `org-b`'s
     bid is NOT in the response.
   - `GET /api/bids/:id-b` (direct fetch of the other org's bid)
     returns 404. Not 403 — 404. The route treats the bid as not
     found because the `orgId` filter excludes it.
   - `GET /api/bids/:id-a` (own org's bid) returns 200 with the
     expected bid.
   - `DELETE /api/bids/:id-b` returns 404 (can't delete the other
     org's bid).
   - `PATCH /api/bids/:id-b/status` returns 404 (can't transition
     the other org's bid's status).
6. Switches to `org-b` via `POST /api/orgs/switch`, re-runs the
   same set of assertions, mirrored. `user-b` sees only `org-b`'s
   bid, can't touch `org-a`'s.
7. Tears down: deletes the scratch bids, members, orgs, and users.
   Idempotent — re-runnable without leaving residue.

### 15.2 Output redaction

The script's stdout is redacted by default. Real dollar amounts and
customer names are never logged. The output format:

```
[ok] setup: 2 orgs, 2 users, 2 bids
[ok] user-a: list shows 1 bid (id-a)
[ok] user-a: direct fetch of id-b → 404
[ok] user-a: direct fetch of id-a → 200
[ok] user-a: delete id-b → 404
[ok] user-a: status change id-b → 404
[ok] user-b (after switch): list shows 1 bid (id-b)
[ok] user-b: direct fetch of id-a → 404
[ok] teardown: 0 scratch rows
[done] 8/8 assertions passed
```

The actual `id-a` / `id-b` strings are printed so an operator can
cross-reference, but bid titles, customer names, and dollar amounts
are redacted to `***` even in debug mode. This is mandatory: the
script is safe to run against prod D1 without leaking real data
into the test logs.

### 15.3 Run target

Default: **prod (live)**. The script's `--target=local` flag
switches to the local D1 for fast iteration; `--target=prod` hits
the deployed D1 via the live Worker. The script is wired into CI
as a non-blocking scheduled check (week 12) but is also runnable
on-demand via `pnpm tsx app/scripts/verify-org-isolation.ts
--target=prod`.

The prod run is safe because (a) the scratch orgs/users/bids are
fully synthetic, (b) the teardown removes every row, (c) the
output is redacted, (d) the script refuses to run if any of the
scratch names match existing real org/user names (defensive
collision check before insert).

### 15.4 Why this matters

The tenancy boundary is the load-bearing primitive for the whole
SaaS. If a user could read another org's bids, the product is
broken at a level we cannot ship past. The proof script turns a
"trust me, the code looks right" claim into a "the test runs
green against prod every week" claim. The script is the artifact
that survives personnel changes — the next person who maintains
the bidding routes inherits the test, not just the trust.

### 15.5 Open

- **CI wiring:** scheduled check is week 12. For now, the script
  is on-demand only. Run it before any deploy that touches the
  bidding routes, the auth middleware, or the membership table.
- **Other surfaces to prove:** the same isolation boundary should
  hold for customers, buildings, profiles, and (future) invoices.
  Today only bids are proved. Expand the test to cover the other
  entities as they get their own integration tests (week 8+).

---

## 16. Stripe — subscription billing (Scope A, locked 2026-08-10)

Wires Stripe to the existing trial / tier schema so the Free → Business
conversion is a self-serve, paid flow. Scope A only — no Customer
Portal polish, no Corporate-tier feature gating, no Tidy's own invoicing
replacement. The other two slices (B + C) are deferred to week 10+.

### 16.1 What "Scope A" means in one paragraph

A "Convert to Business" button on the operator's billing page opens
Stripe Checkout in a new tab. On successful payment, Stripe fires a
webhook to Tidy's `/api/stripe/webhook`. Tidy verifies the signature,
looks up the org by `stripeCustomerId`, and flips `tier` to `business`
plus `trialConvertedAt` to the conversion timestamp. On subscription
cancellation or payment failure (after the dunning window), Tidy flips
`tier` back to `free` and clears `trialConvertedAt`. That's it — no
Customer Portal UI, no Corporate gating, no Tidy-native invoicing.

### 16.2 Schema (no new tables)

`organizations` already has `stripeCustomerId`, `tier`, `trialEndsAt`,
`trialConvertedAt`, `convertedByUserId` (v0.8 added these). Scope A
needs no new columns. The Stripe customer ID is created lazily on the
first "Convert" click, not on signup (avoids creating Stripe customers
for users who never convert).

### 16.3 Stripe Price IDs (config) — v0.9.1

```toml
# wrangler.toml [vars]
STRIPE_PRICE_SOLO = "price_xxx_solo_monthly"     # $24/mo (PR C)
STRIPE_PRICE_PRO = "price_xxx_pro_monthly"       # $59/mo (PR C)
STRIPE_PRICE_BUSINESS = "price_xxx_business_monthly"   # $99/mo (PR C)
STRIPE_PRICE_APEX = "price_xxx_monthly"          # reserved for v2
```

Stored as `vars` (not secrets) — Stripe price IDs are not secret. The
APEX price ID is reserved for the future; Scope A only uses BUSINESS.

```bash
# Set via wrangler secret put
STRIPE_SECRET_KEY=sk_live_...   # or sk_test_... for staging
STRIPE_WEBHOOK_SECRET=whsec_...
```

### 16.4 Routes (v0.9.1)

| Route | Purpose | Notes |
|---|---|---|
| `POST /api/billing/checkout` | Create a Stripe Checkout Session (subscription mode) for the active org | Body: `{ tier: 'solo' \| 'pro' \| 'business' }`. Returns `{ url }` for client-side redirect. Lazy-creates the `stripeCustomerId` on first call. Idempotent per (orgId, tier). Returns 503 if Stripe not wired. |
| `POST /api/stripe/webhook` | Stripe → Tidy. Verifies signature, handles subscription events. | **No auth middleware.** The signature is the auth. Idempotent via `stripe_events` table (new) — see §16.5. Returns 200 for known event IDs (retry suppression). |
| `POST /api/billing/convert` | Manual convert (no Stripe needed) | TidySuite team uses this to convert the current org out-of-band. Body: `{ tier: 'business' }` (defaults to 'business'). Sets `trialConvertedAt = now` and `tier` to the chosen tier. Owner-only. Lives at /api/billing/convert (not /api/orgs/:id/convert) because Hono's `app.route()` replaces prior mounts at the same path — mounting under /api/orgs would shadow the existing orgs router. Uses `c.get('org')` instead of a path param. |
| `GET /app/billing` | Operator's billing page | Shows current plan, trial countdown, tier picker (Solo/Pro/Business) with "Convert to <tier>" buttons, and a "Migrate to subscription" callout while the trial is active. New HTML route. Renders inside the same `shell` (topbar + cream-section) as `/app`. |

### 16.5 Stripe events idempotency (new table)

Stripe retries webhooks on 5xx. To avoid double-processing, the webhook
route writes a `stripe_events` row keyed by `event.id` (the unique
event ID from Stripe) BEFORE doing the work. If the row already exists,
the route returns 200 immediately (Stripe considers the retry delivered).
If the work throws, the row is rolled back (no entry written), Stripe
retries, and the work runs again. This is the standard pattern.

```sql
CREATE TABLE stripe_events (
  id TEXT PRIMARY KEY,           -- Stripe event.id (e.g. evt_xxx)
  type TEXT NOT NULL,             -- customer.subscription.updated, etc.
  org_id TEXT,                    -- resolved from the event payload
  payload TEXT NOT NULL,          -- raw JSON for debugging
  processed_at INTEGER NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE SET NULL
);
CREATE INDEX stripe_events_org_idx ON stripe_events (org_id);
```

### 16.6 Webhook event handling

| Stripe event | Tidy action |
|---|---|
| `checkout.session.completed` | Sets `stripeCustomerId` on the org (if not already), records the `stripe_events` row, fires no tier change yet. The `metadata.tier` on the session is the tier the customer picked (Solo/Pro/Business). |
| `customer.subscription.created` | If status is `active` or `trialing`: `tier` becomes the value from `metadata.tier` (Solo/Pro/Business), `trialConvertedAt = now` (only if null). |
| `customer.subscription.updated` | If status flipped to `active` from `trialing`/`past_due`: `trialConvertedAt = now`. If status flipped to `past_due` from `active`: leave tier as-is for the dunning window (Stripe handles retry). If status is `canceled` or `unpaid`: `tier = 'free'`, clear `trialConvertedAt`. |
| `customer.subscription.deleted` | `tier = 'free'`, clear `trialConvertedAt`. |
| `invoice.payment_succeeded` | If the org was `past_due` and is now `active`: re-set the tier from `metadata.tier` (re-assertion in case the demote path ran during dunning). |
| `invoice.payment_failed` | No tier change (Stripe retries). Just record for debugging. |

**Tier resolution from the subscription:** the tier is encoded in
`checkout_session.metadata.tier` (set when we created the checkout).
Stripe copies `metadata` through to the subscription, so the webhook
reads it from `subscription.metadata.tier` on every event. No
checkout-session round-trip needed.

The dunning window is configured in Stripe's Customer Portal settings
(we don't manage it). Default is 3 retries over 3 weeks; if all fail,
Stripe fires `customer.subscription.deleted` and Tidy demotes.

### 16.7 Test mode (v0.9.1 PR C)

Until `STRIPE_SECRET_KEY` (test or live) is set in prod, the route layer
returns 503 for `/api/billing/checkout` and `/app/billing` renders a
"Stripe not configured" notice instead of the checkout buttons. The
webhook rejects all requests (signature verification fails against
the missing webhook secret). The dev workflow uses Stripe test mode
(`sk_test_...` + `whsec_...`), which the TidySuite team configures
locally for end-to-end testing before flipping to live.

**Where to set the keys:**
- Local: `.dev.vars` in `app/` (gitignored), values from
  `your password manager` (out of repo).
- Prod: `pnpm exec wrangler secret put STRIPE_SECRET_KEY` and
  `pnpm exec wrangler secret put STRIPE_WEBHOOK_SECRET` from `app/`.
- Price IDs: `wrangler.toml [vars]` (not secret — Stripe price IDs
  are public, scoped to the Stripe account's connected product).

### 16.8 What's NOT in Scope A (deferred)

- **No Customer Portal.** Operators who want to update their card or
  cancel can email TidySuite support. The portal is week 10+ polish.
- **No Corporate-tier feature gating.** Corporate is reserved in the
  schema (`tier` enum) and in the price-ID config, but the route
  layer treats Business and Corporate identically for v1. Adding
  the gate is its own PR when the Corporate launch gets its own
  design doc section.
- **No Tidy-native invoicing replacement.** §13 has invoicing at
  week 9. Scope A leaves Tidy's own invoice system untouched;
  Stripe handles its own invoices for the subscription.
- **No dunning UI.** Stripe's email dunning is sufficient for v1.

### 16.9 Files touched (v0.9.1 PR C)

- `app/src/routes/billing.ts` — new (GET /app/billing, POST /api/billing/checkout, POST /api/orgs/:id/convert)
- `app/src/routes/stripe-webhook.ts` — new (POST /api/stripe/webhook, no auth, handles subscription events)
- `app/src/lib/stripe.ts` — already shipped (v0.8, week 9, for one-time invoice Checkout + webhook verify)
- `app/src/lib/stripe-subscriptions.ts` — new (typed subscription Checkout helper + metadata helpers)
- `app/migrations/0019_stripe_events.sql` — new table (idempotency log keyed by `event.id`)
- `app/src/db/schema.ts` — add `stripeEvents` table + index
- `app/wrangler.toml` — add `STRIPE_PRICE_SOLO`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_BUSINESS` (vars); note `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` (secrets, already documented in §1.2 of AGENTS.md)
- `app/src/lib/email-templates.ts` — add `subscriptionConfirmed` template (fired on `customer.subscription.created`)
- `app/src/index.ts` — mount the new routes
- `app/src/routes/billing.ts` (HTML render) — uses the same `shell` and `cream-section` wrappers as `/app` for visual consistency

### 16.10 Why Scope A is the right MVP cut

The conversion engine is "free signup → 14-day Business trial →
self-serve convert to a paid tier (Solo $24, Pro $59, Business $99)."
Scope A is the load-bearing step in that engine. The other slices
(B: Customer Portal polish, C: Corporate
gating) are real but they don't unblock the trial→paid loop. Per
AGENTS.md "land small, land often," Scope A ships first as a single
PR; B and C land in their own PRs when we have paying customers
asking.

### 16.11 /app/billing page design (v0.9.1 PR C, locked 2026-08-10)

Cream-card aesthetic matching `/app`. Three states:

**State 1 — Free (no trial, never paid):** "Pick a plan" headline,
3 tier cards in a horizontal row (Solo $24, Pro $59, Business $99)
with the feature highlights from §6.1. Each card has a "Choose
<plan>" button that POSTs to `/api/billing/checkout` and redirects
to Stripe. The "Convert" callout disappears (they never had a
trial). The page also surfaces "Cancel anytime" + the trial
incentive ("Try Business free for 14 days — start the trial from
the pricing page") so the operator doesn't feel locked out of
Business features.

**State 2 — Trial (Business, daysRemaining > 0):** Trial countdown
banner at the top (reuses the existing `trialBanner` component from
`page.ts`). Below: a "Subscribe to keep your Business plan"
section with 3 tier cards (Solo/Pro/Business — Business is the
default selected since they're already on it). "Choose Solo/Pro"
notes the downgrade ("You'll lose multi-user, multi-org, white-glove
onboarding"). "Choose Business" notes "Your trial converts to a
$99/mo subscription — cancel anytime in Stripe." All 3 buttons
POST to `/api/billing/checkout`.

**State 3 — Active subscription (Solo/Pro/Business, trialConvertedAt set):**
"You're on Business" headline, current tier card highlighted with
a "Active" pill in amber. The other 2 cards are still rendered
but with "Switch to Solo / Switch to Pro / Switch to Business"
labels. Below: a "Billing history" link (opens Stripe Customer
Portal in a new tab — but per §16.8 the portal isn't wired in v1,
so the link is a `mailto:tidy-test-account@proton.me` for now). At the
bottom: "Cancel your subscription" danger button → opens a
"mailto:tidy-test-account@proton.me?subject=Cancel my Tidy
subscription" with the org id + tier prefilled.

**State 4 — Expired (tier='free', trialEndsAt was set in the past):**
"Pick a plan to get back to Business" — same as State 1 but with
a one-line "Your 14-day trial ended" callout above the tier cards.

**Empty / error state — Stripe not configured:** When
`STRIPE_SECRET_KEY` is unset, the page renders with a "Stripe
billing is offline — email tidy-test-account@proton.me to convert"
notice. The tier cards still render (so the operator sees the
pricing), but all 3 buttons are disabled and the help text points
to the email fallback. This is the dev/staging experience and is
the state the prod app is in until the TidySuite team sets the keys.

**No-PostCSS, all CSS via inline `<style>` block** matching the
in-app aesthetic. The page is `renderShell({ env: 'signed-in',
title: 'Billing', body })` so the topbar + cream-section
wrappers come for free.

---

## 17. Trial completeness (locked 2026-08-10)

The trial cron + email system (`src/cron.ts`, 482 lines) is fully
wired. What's missing is the *outcome* side: what happens at trial
end, what does the operator see, and how do they convert. This
section captures the four sub-items that close the loop.

### 17.1 PR A — Welcome email + operator BCC for trial emails

**What:** Add a `welcome` email template (sent on signup, immediately
after the org is created). Add per-user BCC for the day-7 / day-12 /
expired trial emails using `users.forwardingEmail` (§10a.7 already
added the field; we just don't pass it to the cron yet).

**Why:** A "welcome" email confirms the trial is active and links to
`/app/dashboard` with the org's first checklist. The BCC means the
operator gets a copy of every trial email in their main inbox — even
if they signed up with a `scratch.tidyhq.app` address for testing.
Right now the cron only sends to the org owner's signup email.

**Files:**
- `app/src/lib/email-templates.ts` — add `welcomeEmail()` template
- `app/src/lib/auth.ts` — in `databaseHooks.user.create.after`, after
  the org is created, fire the welcome email
- `app/src/cron.ts` — accept the owner's `forwardingEmail` and pass
  it as `bcc` to `trySendEmail`
- `app/src/lib/__tests__/email-templates.test.ts` — add tests for the
  new template

### 17.2 PR B — Tier-gating on routes

**What:** Add a `requireTier('free' | 'business' | 'corporate')` middleware
that reads the active org's tier from D1 and short-circuits with 402
(Payment Required) if the tier doesn't match. Apply to:
- `POST /api/bids/:id/share` (Business+)
- `GET /share/:token` (Business+ at the org whose bid is being shared;
  the public view doesn't gate, but the operator's ability to CREATE
  the share link does)
- Any other tier-dependent feature discovered during the PR

**Why:** The day-12 email tells the operator *"you'll lose share
links, PDF tracking, concierge support"* when the trial ends. The
code doesn't actually enforce this. A free-tier user today can still
create share links, send bid PDFs to customers, and use the public
view page. The promise is a lie.

**Grandfather question:** Tidy has ~7 beta users (per AGENTS.md).
None of them have hit trial-end yet. The first user whose trial
expires *will* see their share links stop working. We can either
(a) ship the gate and break that one user's existing links (the
customer-facing links will 404; the operator can re-create them after
converting), or (b) soft-launch — only gate NEW share links for free
tier, leave existing ones active. (a) is cleaner. (b) is friendlier.
**Default to (a) unless a paying customer asks otherwise.**

**Files:**
- `app/src/lib/auth-middleware.ts` — add `requireTier()` middleware
- `app/src/routes/bids.ts` — gate `POST /:id/share`
- `app/src/routes/share.ts` — gate `GET /:token` (org-side: the
  operator's tier must be Business+ for the link to render; the
  customer's view stays public regardless)
- `app/scripts/verify-org-isolation.ts` — extend to assert that a
  free-tier user gets 402 from `POST /:id/share`

### 17.3 PR C — `/app/billing` page + manual convert (deferred to §16)

**What:** Build `/app/billing` (HTML) showing the org's current plan,
trial countdown, and a "Convert to Business" button. The button calls
`POST /api/billing/checkout` (§16), which opens Stripe Checkout.
After successful payment, Stripe's webhook (§16) flips the org to
`business` and the day-7/12/expired emails stop firing.

**Why:** Without a billing page, the trial email's "convert" CTA
goes nowhere. The operator clicks the link in the email, lands on
404, and gives up.

**Files:** covered in §16.4 + §16.9.

### 17.4 PR D — `usageRollups` table + trial extension (auto-extend once)

**What:** Add a `usage_rollups` table (already in §7.3 design) with a
daily cron that aggregates `usage_events` into per-org daily counts.
Add a trial-extension rule: if the org is at `daysRemaining = 0` and
`health.score >= 70` and has no prior `trial_extended` event, extend
the trial by 7 days and record the event. If the second trial also
expires, demote to free (no third extension).

**Why:** Daily rollups let the health score compute against an
aggregate rather than a per-event scan (cheap, scales). The
auto-extend-once rule is the friendlier version of §7.4's "auto-extend
once, then expire" — implemented as a database-driven rule rather than
a manual decision by TidySuite.

**Files:**
- `app/migrations/0019_usage_rollups.sql` — new table
- `app/src/db/schema.ts` — add `usageRollups` table
- `app/src/cron.ts` — daily rollup job (insert/update per-org-per-day
  count of each event type), plus the trial-extension branch
- `app/src/lib/usage-events.ts` — add `getOrCreateDailyRollup()` helper
  called by the cron

### 17.5 Ordering

The four PRs land in this order: **A (welcome + BCC) → B (tier-gating)
→ C (Stripe + /app/billing) → D (rollups + extension).** A is the
smallest user-visible win. B is the load-bearing "free tier actually
means free" change — but it breaks one beta user's existing share
links if we default to (a). C is the money engine and depends on
§16. D is polish.

**Cross-dependency:** PR C depends on §16 (Stripe) — they're the same
work. Splitting them across two PRs adds coordination cost for no
gain. Land §16 + 17.3 in one PR.

### 17.6 PR D shipped (2026-08-10) — implementation notes

Locking what PR D actually shipped so future changes have a
reference. Decision points where the implementation diverged
from the §17.4 spec, captured here:

**1. The rollup table was already in prod from a previous
partial session** — schema: `(id, orgId, date, counts,
activeUsers, healthScore)` with index `usage_rollups_org_date_idx`
on `(orgId, date)`. We did NOT add a new migration; we used
the existing table as-is. (Original spec said "per-org-per-day
count of each event type" — the JSON `counts` column gives
us the same effect in one row per (org, day) without a wide
table.)

**2. Column names: `date` (not `dayKey`), `activeUsers` (JSON
array), `healthScore` (int).** The existing schema uses
`date` as a YYYY-MM-DD string in UTC. The JSON `activeUsers`
column stores the distinct user IDs that triggered any
event that day — D1 doesn't have native arrays, JSON is
fine for the small N of users in beta.

**3. The rollup cron is idempotent and re-runnable.** It
walks every (orgId, date) pair in `usage_rollups` and
re-aggregates from `usage_events` for that day. Adding an
event AFTER the rollup ran means the next cron tick
re-computes and the late event is included. Cost: ~N
rollup rows × O(events on that day). Cheap for v1 because
usage_events is bounded per org per day (a busy operator
might have 50 events; a quiet one has 0).

**4. Trial extension threshold is `health.score >= 70`,
matching the `convert_ready` bucket.** The spec said "if
the org is at `daysRemaining = 0` and `health.score >= 70`"
— that's the `convert_ready` bucket from §7.3. An org in
`convert_ready` is "doing the work, but not paying yet." A
7-day extension gives them a clearer runway to convert
without manual intervention. Idempotency: the
`trial_extended` event type is the marker; if any row of
that type exists for the org, no second extension.

**5. The extension adds 7 days to the CURRENT trialEndsAt
if it exists, else 7 days from now.** Edge case: an org
whose trial already expired (trialEndsAt = null) shouldn't
be revived by the auto-extend rule. The check is "trial
not yet expired + 0 days remaining" — we only extend
trials that are about to expire today. If trialEndsAt is
null, the org is already on free tier; auto-extend doesn't
revive.

**6. The `expireTrial` flow is unchanged.** The auto-extend
runs BEFORE the expire check in the cron (same pass, same
`processOrg` function). If extension fires, the org
skips expiry for 7 more days. If extension is ineligible
(health < 70 OR already extended), the existing expire
path runs unchanged.

**7. The auto-extend email is silent — no operator-facing
email.** The day-12 (`day12Email`) and the day-14 trial
recap already cover the "your trial ends in 2 days" and
"your trial ended" copy. The auto-extend is a quiet win
for the operator; an email would be noise. The team
sees the `trial_extended` event row in HubSpot + the
audit log. Forward path: if usage shows operators are
confused by the silent extension, add a "your trial was
extended 7 days" email to the extend branch.

**Files changed:**
- `app/src/lib/usage-events.ts` — `getOrCreateDailyRollup()` +
  `aggregateDay()` helpers + `UsageRollup` type
- `app/src/cron.ts` — `processUsageRollups()` pass + the
  trial-extension branch in `processOrg`
- `app/src/lib/__tests__/usage-events.test.ts` — 6 new
  cases for the rollup helpers

---

## 18. Self-service password reset (locked 2026-08-10)

Adds a "Forgot password?" link to the sign-in form. Operator enters
their email, gets a Resend email with a one-time link, clicks the
link, sets a new password, signs in.

### 18.1 Why add it

The current flow has email + password only. If the operator forgets
their password, the only recovery path is "email TidySuite support" —
which is unacceptable for a self-serve SaaS. better-auth has a
built-in forgot-password flow; the work is mostly templates + a route
binding.

### 18.2 Routes

| Route | Purpose |
|---|---|
| `POST /api/auth/request-password-reset` | Takes `{ email }`. Sends a reset email. Always returns 200 (don't leak whether the email exists). |
| `POST /api/auth/reset-password` | Takes `{ token, newPassword }`. Verifies the token (issued in the email, TTL 1 hour), updates the user's password hash, marks the verification row consumed. |
| `GET /app/reset-password?token=...` | The HTML form the email link lands on. Renders a "set new password" form. Server-rendered. |

The routes are handled by better-auth's built-in handlers; we wire
them up in `app/src/lib/auth.ts` and provide the email template.

**Note on the route name:** the §18 spec said `forget-password` but
better-auth 1.6.x actually exposes this as `request-password-reset`.
The sign-in form's JS handler POSTs to the actual path. If
upgrading better-auth, double-check the path hasn't changed.

### 18.3 Email template

`passwordReset(input)` in `app/src/lib/email-templates.ts`:
- Subject: "Reset your Tidy password"
- Body: 1-paragraph "click the link below to set a new password. The
  link expires in 1 hour."
- CTA: `${BETTER_AUTH_URL}/app/reset-password?token=${resetToken}`
- Footer: standard "if you didn't request this, ignore this email"

The `RESEND_FROM` is used as the from-address (per the per-org FROM
hierarchy in §10a.2 — fall back to env.RESEND_FROM, no per-org
override needed for password reset since the operator's own email
inbox is the destination).

### 18.4 Files touched

- `app/src/lib/email-templates.ts` — add `passwordReset` template
- `app/src/lib/auth.ts` — wire `forgetPassword` + `resetPassword`
  handlers to the new template
- `app/src/routes/app.ts` (or a new `app/src/routes/app-auth.ts`) —
  add the sign-in form's "Forgot password?" link + the
  `/app/reset-password` HTML route
- `app/src/lib/__tests__/email-templates.test.ts` — add tests

### 18.5 What this does NOT do

- No password rotation policy (no "expire every 90 days" nonsense).
- No "show last login" / "active sessions" UI.
- No email verification on signup (better-auth currently auto-signs in
  on signup; we can revisit when we add OAuth — see §19.6).

### 18.6 PR E shipped (2026-08-10) — implementation notes

Locking what PR E actually shipped. Decision points captured:

**1. better-auth's `emailAndPassword.sendResetPassword` callback
is the only hook we use.** better-auth 1.6.x exposes this as a
single callback that fires on `POST /api/auth/forget-password`. It
receives `{ user, url, token }` and we own the email content.
The verification row + token generation + `POST /api/auth/reset-password`
are all better-auth's. We just compose the email body.

**2. We DON'T use better-auth's default reset-password page.**
better-auth's `GET /reset-password/:token?callbackURL=...`
endpoint is a redirect shim that adds the token to a callback
URL. We bypass it entirely: the email link points directly to
`${BETTER_AUTH_URL}/app/reset-password?token=${token}` (our
branded page). The form on that page POSTs `{ newPassword, token }`
to `/api/auth/reset-password`, which better-auth handles as
usual. Reason: better-auth's default page has no TidySuite branding
and a "powered by better-auth" footer; not the operator experience
we want.

**3. Token storage lives in the existing `verification` table.**
better-auth creates a row with `identifier = "reset-password:<token>"`
and `value = user.id`. The token is consumed on successful
password reset. TTL is the better-auth default (1 hour, via
`emailAndPassword.resetPasswordTokenExpiresIn`).

**4. The reset-password HTML route is mounted at `/app/reset-password`,
NOT at `/reset-password`.** `/app/*` is the signed-in surface
per the AGENTS.md routing convention. The route is public (no
auth required) — the token IS the auth. A signed-in user who
hits this URL with a valid token can reset their password
(their old session is invalidated by better-auth after the
update).

**5. The "Forgot password?" link on the sign-in form is a
styled text link below the password field.** When clicked,
it swaps the form for a single-email "send reset link" view
(no password field). On submit, POSTs to
`/api/auth/forget-password`. Always returns the same success
message regardless of whether the email exists (no email
enumeration).

**6. The reset-password form has a single password field
+ a "confirm password" field.** Client-side validation ensures
they match. Minimum 8 chars, matching the signup rule.

**7. After a successful reset, the user is redirected to
`/app?reset=success` and the form shows a "Password reset.
Sign in." message.** better-auth doesn't auto-sign-in after
a password reset (the user typed a new password, they should
authenticate with it).

**Files changed:**
- `app/src/lib/email-templates.ts` — `passwordReset` template
- `app/src/lib/auth.ts` — `emailAndPassword.sendResetPassword` callback
- `app/src/routes/app.ts` — Forgot password link + 2-step form
  swap + reset-password HTML page at `/app/reset-password`
- `app/src/lib/__tests__/email-templates.test.ts` — 4 new cases

---

## 19. OAuth providers — Google + Apple + Microsoft (locked 2026-08-10)

Adds "Sign in with Google" / "Sign in with Apple" / "Sign in with
Microsoft" buttons alongside the existing email + password flow. The
goal is to reduce signup friction for the SMB operator market.

### 19.1 Why add it

- **Google is the highest-leverage move for our market.** Most US
  small-business operators already have a Google account. One-click
  signup (vs. typed email + password + verify) is the single biggest
  funnel improvement available.
- **Apple is mandatory for any future iOS app** (App Store guideline
  4.8). Adding it now means we don't have to retrofit when the
  iOS app shows up.
- **Microsoft is a nice-to-have** for operators using work accounts.
  Cheap to add, broadens the funnel.

### 19.2 Design: in addition to, not instead of, email/password

The OAuth buttons sit alongside the existing email + password form.
The user picks one. Reasons:
- Some operators don't have or want a Google account (the user said
  "we need to add password reset" — they want the password option).
- Removing email/password creates a hard dependency on a third-party
  IdP that could rate-limit, change terms, or go down.
- better-auth's `account` table already supports both — adding
  providers is config, not schema.

### 19.3 Configuration

```toml
# wrangler.toml [vars]
GOOGLE_CLIENT_ID = "..."
GOOGLE_CLIENT_SECRET = "..."   # secret, not var
APPLE_CLIENT_ID = "..."         # aka Services ID
APPLE_CLIENT_SECRET = "..."     # secret
APPLE_KEY_ID = "..."            # for the .p8 JWT signing key
APPLE_PRIVATE_KEY = "..."       # secret, the .p8 file contents
MICROSOFT_CLIENT_ID = "..."
MICROSOFT_CLIENT_SECRET = "..."  # secret
```

The Apple private key is a multi-line PEM; `wrangler secret put` handles
it. better-auth's Apple provider expects the key contents as a string.

### 19.4 Routes

| Route | Purpose |
|---|---|
| `GET /api/auth/sign-in/social?provider=google` | better-auth handler. Returns a redirect to Google's OAuth consent screen. |
| `GET /api/auth/callback/:provider` | OAuth callback. better-auth exchanges the code, creates the user (or links to existing if email matches), sets the session cookie. |
| `GET /api/auth/account` (or similar) | "Link a new sign-in method" — for an existing user to add Google to their email-password account. |

These are mostly better-auth boilerplate; the work is in the
configuration + the UI.

### 19.5 UI

The sign-in page (`/app`) gets a "or" divider + three buttons:
- "Continue with Google" (Google's brand guidelines: white button,
  multicolor G logo, Roboto/Google Sans)
- "Continue with Apple" (Apple's brand guidelines: black button, white
  Apple logo, SF Pro)
- "Continue with Microsoft" (Microsoft's brand guidelines: white
  button, 4-color squares logo, Segoe UI)

The buttons are server-rendered `<a>` tags (no JS), which points to
`/api/auth/sign-in/social?provider=X`. The button labels use the
exact wording + colors each brand requires (Apple in particular is
strict about the "Continue with Apple" wording).

For the signup page (if separate from sign-in), same buttons.

### 19.6 Account linking

When a user signs up via Google with `alice@gmail.com`, and later tries
to sign in with email/password using the same email, better-auth's
default is to create a SECOND user. We want to link them: if the email
already exists, attach the Google provider to the existing user (don't
create a duplicate). better-auth's `accountLinking` config does this.

This is also the right place to flag a security concern: unverified
email addresses. A user could sign up with email/password using
`alice@gmail.com` (no verification), then sign in with Google using
the same email (Google verifies the email). If we link, the user
suddenly has a "verified" Google account on a previously-unverified
email. The mitigation is to require email verification on the
email/password signup (which we currently don't do). That's its own
small PR — see §14 open questions.

### 19.7 Files touched

- `app/wrangler.toml` — add OAuth config (vars + secrets list in comments)
- `app/src/lib/auth.ts` — register the Google / Apple / Microsoft
  providers on the better-auth instance, configure accountLinking
- `app/src/lib/page.ts` — add the social-button CSS + the brand-
  compliant button styles
- `app/src/routes/app.ts` — render the buttons on the sign-in form
- `app/src/lib/__tests__/auth.test.ts` (new) — test that
  `/api/auth/sign-in/social?provider=X` returns a redirect URL

### 19.8 What's deferred

- **2FA / TOTP** — open question §14.6. Not load-bearing for the
  trial→paid funnel. Defer until a paying customer asks or we move
  up-market.
- **GitHub / Discord / Facebook** — wrong audience. Skip.
- **Passkeys / WebAuthn** — interesting, but adds significant UI
  complexity. v2+ conversation.
- **SSO / SAML** — for enterprise. Week 14+.

## 20. Bid e-sign workflow — v2 plan: native, SHELVED: DocuSign

> **Status (2026-08-12):** DocuSeal is now wired (PR DocuSeal,
> 2026-08-12). The native e-sign flow uses DocuSeal as the signature
> provider — `POST /api/bids/:id/send-for-signature` creates a
> DocuSeal submission with the bid PDF, the customer signs in
> DocuSeal's hosted signing page, and the `POST /api/docuseal-webhook`
> event sink logs `signature_request` + `signature_completed` to
> the Outbound view. We pay $20/mo for the unlimited-envelopes plan
> (locked in 2026-08-12) and pass it through at no per-envelope fee.
>
> **Prior status (2026-08-11):** The DocuSign integration plan below
> was **SHELVED**. The 2026-08-11 pricing revision swapped the
> entire e-sign model to native (no DocuSign, on any tier, including
> a "request only" path for Corporate). The plan and rationale for
> the v2 native e-sign feature is in
> [`PRICING-V2.md` §"Native e-sign policy"](./PRICING-V2.md#native-e-sign-policy-docu-sign-removed)
> and
> [`PRICING-DECISION-LOG.md` §3.2](./PRICING-DECISION-LOG.md#resolved-decisions-2026-08-11-0656-edt).
> The actual sign UI on the share page is a v2 follow-up deliverable
> (deferred per user direction 2026-08-11 07:20 EDT — see
> [`PRICING-DECISION-LOG.md` §1a](./PRICING-DECISION-LOG.md#1a-native-e-sign-ui-on-the-share-page-deferred-to-v2-follow-up)).
>
> **What's true now (post-2026-08-12):** Two paths exist for sending
> a bid for signature: (1) the share link — the customer opens the
> share link, sees the PDF inline in the browser, and the operator
> tracks views; (2) the DocuSeal path — the operator clicks
> "✍️ Send for signature" on the bid detail page, the bid PDF +
> recipient info goes to DocuSeal, DocuSeal emails the customer a
> signing link, the customer signs in DocuSeal's hosted UI, and
> the webhook fires back to mark the bid as signed. The "1 envelope
> per signed bid" marketing claim is structurally true: there's no
> per-envelope charge to us, so we don't pass one to the user.
>
> The DocuSign content below is preserved as a historical reference
> for the v0.9.1 plan. It is **not the v2 plan** — the v2 plan is
> native e-sign only, no DocuSign integration.

### 20.0 v2 plan: native e-sign (the actual plan)

**Locked 2026-08-11.** No DocuSign integration. The customer-facing
e-sign flow lives entirely inside TidySuite:

**Cost model.** 1 envelope per signed bid on every tier. No
per-envelope cost, no per-seat markup. Storage-only cost (R2) is
negligible at any realistic scale. The bid count IS the natural
ceiling — no separate "AI drafts" or "e-sign" meter to manage.

**The "send a bid" flow (v2):**

1. Operator clicks "Send" on a bid (any tier).
2. `POST /api/bids/:id/send` creates a share token, fires the
   `bidSent` email to the customer's contact email.
3. Customer opens `/share/:token` — sees the PDF inline, branded, with
   view tracking.
4. **v2 follow-up (deferred):** customer clicks "Sign this proposal"
   on the share page, types name + "I agree", submits. The signature
   is recorded (`bid_signatures` table) and the bid status flips
   from `viewed` to `signed`. **Until the v2 follow-up ships, the
   customer prints + signs + scans (Free) or replies with intent
   (paid).**

**Why "tied to bid count" instead of "unlimited":** consistency with
the AI framing (also bid-count tied), and an honest cap. The bid
count IS the natural ceiling on e-sign envelopes. Surfacing it
makes the model legible instead of "vibes-based marketing."

**Why no DocuSign:** the comparison is preserved on the public
pricing page ("TidySuite e-sign vs DocuSign" section) but DocuSign is
no longer a product surface. No integrations, no envelopes, no
fallback path, no "request only" tier. Native is the only path.

**Implementation status:**
- ✅ Share-link flow works on every tier (Free, Solo, Pro, Business,
  Corporate). The 503 placeholder is gone.
- ✅ View tracking works on every tier.
- ✅ Branded share links with view tracking work on Solo+.
- ⏳ Sign UI on the share page itself — v2 follow-up.
- ⏳ `bid_signatures` table + POST /sign endpoint — v2 follow-up.
- ⏳ Signed-PDF generation with embedded signature + audit trail —
  v2 follow-up (optional).

**See also:** [`PRICING-V2.md` §"Native e-sign (the DocuSign replacement)"](./PRICING-V2.md#5-native-e-sign-the-docusign-replacement)
for the broader native e-sign feature spec (5th of the 5 v2
features, ships after the contracts feature).

**Authoritative phasing:** [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) is the customer-portal plan. Phase 1 (v1.0.x) ships a Tidy-branded wrapper on top of DocuSeal — `/share/:token/sign` + `/share/:token/signed` — so the customer never sees `docuseal.com`. Phase 2 (v1.5) rips DocuSeal out and ships native e-sign in the browser. This section's "Implementation status" reflects the new phasing: Phase 1 wraps the existing v1 (so the share-page view tracking stays unchanged), Phase 2 delivers the in-app sign UI + `bid_signatures` table + signed-PDF burn. Marketing stays quiet on the "sign on the Tidy portal" claim until the wrapper actually ships.

---

---

### 20.0 [HISTORICAL — v0.9.1] DocuSign integration

The MVP flow: org creates a bid → operator clicks "Send for signature"
→ customer receives a DocuSign envelope with the bid PDF + a sign-here
tab → customer signs in DocuSign's UI → DocuSign fires a webhook →
Tidy downloads the signed PDF → bid status flips to `signed` →
operator sees the signed PDF in the bid detail.

This is the load-bearing automation for the "close the deal" loop.
Without it, the operator has to print, hand-deliver, and re-scan
signed copies — friction that loses bids.

> **NOTE:** This entire section is the DocuSign-era plan. The 2026-08-11
> pricing revision replaced it with native e-sign (see §20 header).
> The content below is preserved for historical reference only — do
> not implement.

### 20.1 Provider choice: DocuSign (with a swap path)

Locked: **DocuSign.** Reasons:
- Gold standard in the US SMB market — cleaning-business operators
  already know the "check your email for DocuSign" pattern.
- Legal/compliance settled (ESIGN Act, UETA, e-IDAS in EU). The
  audit trail is built-in.
- Tidy doesn't need to handle signature crypto, replay attacks, or
  certificate management.
- JWT auth (integration key + user ID + RSA key) is server-to-server
  with no user interaction.

**Swap path (deferred):** the design routes everything through an
internal abstraction (`app/src/lib/esign.ts`). Swapping to Dropbox
Sign or BoldSign means re-implementing the provider in
`lib/esign/docusign.ts` + a sibling `lib/esign/dropbox-sign.ts`. The
rest of the system is unchanged. Don't do this unless the DocuSign
per-envelope pricing becomes a problem.

### 20.2 The "send" workflow — the prerequisite that's actually missing

Before any DocuSign work, the "send a bid to the customer" path
needs to exist. Today the bid status enum has `sent` but
`draft → sent` only flips a flag — no email, no envelope, nothing
the customer ever sees. This is the load-bearing prerequisite.

**The fix:** `POST /api/bids/:id/send` becomes the canonical "send"
action. The route:

1. Validates the bid is in `draft` (or `lost` — re-send).
2. Tier-gates the DocuSign path (Business+ required, see §20.3).
3. **Free tier:** creates a `bidShareTokens` row (already exists per
   §2.5), emails the customer the `bidSent` template with the share
   link. Customer opens the link, sees the bid, prints and signs
   on paper. Status flips to `sent`.
4. **Business+ tier:** creates a DocuSign envelope (see §20.4),
   records `docusignEnvelopeId` + `docusignEnvelopeStatus = 'sent'`.
   DocuSign emails the customer. Status flips to `pending_signature`.
5. Updates `sentAt` on first send, idempotent on retry.
6. Records `usage_events.type = 'bid_sent'` (already in the enum).

**Why a new route, not extending `PATCH /api/bids/:id/status`:**
the status route is a pure flag flip. The send action has external
side effects (email, DocuSign envelope, R2 upload) and deserves its
own route for clearer error handling and observability. The status
route stays for non-send transitions (`sent → viewed`, `viewed → won`
or `lost`, etc.).

### 20.3 Tier gating — Business+ required for e-signature

Per §17.2 (PR B), tier-gating is a load-bearing fix because the
day-12 email's promise of "no share links after trial" is currently
a lie. The DocuSign flow lands with the tier-gating work, since
"send for signature" is the most visible tier-dependent feature.

**Rule:** `POST /api/bids/:id/send` is allowed for any tier (Free
gets the share-link-only path, Business+ gets the DocuSign path).
The DocuSign path requires `tier === 'business' || tier === 'corporate'`.
The `requireTier('business')` middleware from §17.2 wraps the
DocuSign-specific code path; the share-link path runs for any tier.

**Grandfather question (also from §17.2):** first user whose trial
expires will see their share links stop working. Default to (a)
hard break. The e-sig workflow means the Free tier experience is
"share link, print, sign" — that's still functional, just lower-fidelity
than DocuSign.

### 20.4 DocuSign envelope creation

For Business+ tier, the send route:

1. Renders the bid PDF via `app/src/lib/pdf.ts` (existing).
2. Uploads the PDF to DocuSign as the envelope document.
3. Adds a sign-here tab at the bottom of the document (anchor
   string: `"sig:customer"`, falls back to a fixed Y position on
   the signature line).
4. Adds a single recipient: the bid's customer `contactEmail`, name
   from `contactName`. Role: `signer`.
5. Sets the envelope status to `sent` (DocuSign emails the customer).
6. Stores `docusignEnvelopeId` + `docusignEnvelopeStatus = 'sent'`
   + `sentAt = now()` on the bid row.
7. Records a `bid_envelope_created` usage event.

**Returns:** `{ ok: true, envelopeId, signHereUrl }`. The
`signHereUrl` is the embedded signing URL — used for v2 in-app
signing. For MVP we just tell the operator "envelope sent, customer
will get an email."

### 20.5 Webhook — DocuSign → Tidy

`POST /api/docusign/webhook` — no `requireAuth` middleware. The
DocuSign HMAC signature is the auth. Verifies the signature against
`env.DOCUSIGN_WEBHOOK_SECRET` (HMAC-SHA256 of the raw body).

Events Tidy cares about:

| DocuSign event | Tidy action |
|---|---|
| `envelope-sent` | (informational) — record `envelope_status_changed` event, log. |
| `envelope-delivered` | (informational) — record event, log. |
| `envelope-completed` | (load-bearing) — see §20.6. |
| `envelope-declined` | Flip bid status to `declined`. Record event. The "declined" reason text is stored in `bids.docusignDeclineReason` for the operator's view. |
| `envelope-voided` | Flip bid status back to `draft` (so the operator can re-send). Record event. |
| `recipient-completed` | (informational) — log who signed when. |

**Idempotency:** new `docusign_events` table keyed by
DocuSign's notification ID (unique per event, like Stripe's
`event.id`). If the row exists, the webhook returns 200 immediately
and DocuSign considers the retry delivered. Same pattern as
`stripe_events` (§16.5).

### 20.6 Envelope completed — the load-bearing handler

When DocuSign fires `envelope-completed`:

1. Look up the bid by `docusignEnvelopeId`.
2. Download the signed PDF from DocuSign
   (`GET /envelopes/{id}/documents/{docId}` — the "combined" PDF
   with the customer's signature baked in).
3. Upload to R2 at `bids/{bidId}/signed.pdf`. Set
   `bids.signedPdfR2Key = 'bids/{bidId}/signed.pdf'`.
4. Flip `bids.status = 'signed'`, `bids.signedAt = now()`.
5. Record a `bid_status_changed` usage event (`from: 'pending_signature',
   to: 'signed'`) — this is the same event the existing status
   transition route records, so the trial health score picks it up
   (§7.3: 15 points for won, but for free tier the score still
   benefits from a signed bid since it's a high-intent action).
6. Email the operator: a new `bidSignedByCustomer` template —
   "Customer signed! View the signed copy: {link}". Uses the
   operator's `forwardingEmail` for BCC.
7. Sync to HubSpot: bump the deal stage to "Signed" (or whatever
   the equivalent is — the HubSpot wrapper needs a new stage
   value, see §20.9).

### 20.7 Signed PDF viewer

`GET /api/bids/:id/signed-pdf` — streams the signed PDF from R2. If
`bids.signedPdfR2Key` is null, returns 404 with a clear error. 403
if the active org doesn't own the bid (the §15 isolation proof must
hold for this route too — extend the script in PR B).

`GET /app/bids/:id/signed` — the HTML view. Renders a PDF viewer
(embedded `<iframe>` with the signed PDF stream) + a metadata
panel: "Signed by [name] on [date]. IP: [ip]. Audit ID: [envelopeId]."
The audit panel re-uses the metadata DocuSign includes in the
envelope-completed payload (we should store it on `bids.signedMetadata`
JSON for the operator's view).

### 20.8 Status machine extension

Current: `draft → sent → viewed → won | lost`.

New (Business+ tier):
```
draft → sent                    (free-tier share-link send)
draft → pending_signature       (business+ DocuSign send)
pending_signature → signed      (envelope-completed webhook)
pending_signature → declined    (envelope-declined webhook)
pending_signature → sent        (re-send via share link, edge case)
pending_signature → draft       (envelope-voided webhook, re-send)
signed → won                    (operator marks won)
sent → viewed                   (free-tier share link opened)
sent → won                      (operator marks won, paper-signed)
```

`viewed` still exists for the Free tier's share-link flow. The
status machine is the union of both paths.

The `BID_STATUS_TRANSITIONS` map (in `app/src/routes/bids.ts:1054`)
gets updated to include the new edges. The `PATCH /:id/status`
route stays as the pure-flag-flip endpoint for non-send transitions.

### 20.9 Schema additions (new migration `0020_docusign.sql`)

```sql
ALTER TABLE bids ADD COLUMN docusign_envelope_id TEXT;
ALTER TABLE bids ADD COLUMN docusign_envelope_status TEXT;
  -- 'created' | 'sent' | 'delivered' | 'completed' | 'declined' | 'voided'
ALTER TABLE bids ADD COLUMN docusign_decline_reason TEXT;
ALTER TABLE bids ADD COLUMN signed_at INTEGER;        -- epoch ms
ALTER TABLE bids ADD COLUMN signed_pdf_r2_key TEXT;  -- 'bids/{id}/signed.pdf'
ALTER TABLE bids ADD COLUMN signed_metadata TEXT;    -- JSON: who/when/ip/envelopeId

CREATE TABLE docusign_events (
  id TEXT PRIMARY KEY,                  -- DocuSign notification ID
  envelope_id TEXT NOT NULL,
  type TEXT NOT NULL,                    -- envelope-sent, envelope-completed, etc.
  payload TEXT NOT NULL,                -- raw JSON
  org_id TEXT,                           -- resolved from the bid
  bid_id TEXT,                           -- resolved from the envelope
  processed_at INTEGER NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE SET NULL,
  FOREIGN KEY (bid_id) REFERENCES bids(id) ON DELETE SET NULL
);
CREATE INDEX docusign_events_envelope_idx ON docusign_events (envelope_id);
CREATE INDEX docusign_events_org_idx ON docusign_events (org_id);
```

`bids.status` enum needs to expand to include `pending_signature`,
`signed`, and `declined`. SQLite doesn't have native enums, but the
Drizzle schema uses a string column with a check constraint. The
migration adds the new values.

### 20.10 Configuration (wrangler.toml + secrets)

```toml
# wrangler.toml [vars]
DOCUSIGN_USER_ID = "..."          # Tidy user ID in DocuSign
DOCUSIGN_ACCOUNT_ID = "..."       # DocuSign account/server ID
DOCUSIGN_BASE_PATH = "https://demo.docusign.net/restapi"  # sandbox
# Prod base path: "https://www.docusign.net/restapi"
DOCUSIGN_INTEGRATION_KEY = "..."  # JWT integration key
DOCUSIGN_RSA_PRIVATE_KEY = "..."  # the .pem file contents (secret, multi-line)
DOCUSIGN_WEBHOOK_SECRET = "..."   # HMAC for webhook verification
```

The RSA private key is the trickiest: it's a multi-line PEM and
`wrangler secret put` handles that with `<<<` heredoc syntax. The
build process reads it once at deploy time, signs the JWT, and
caches the access token in memory until it expires (~1 hour).

### 20.11 Files touched

- `app/src/lib/esign.ts` — new internal abstraction
- `app/src/lib/esign/docusign.ts` — new DocuSign provider implementation
- `app/src/lib/email-templates.ts` — add `bidSent` (already exists, may
  need polish), `bidSignedByCustomer`
- `app/src/routes/bids.ts` — add `POST /:id/send` (the new canonical
  "send" action with tier-gating)
- `app/src/routes/docusign-webhook.ts` — new webhook handler
- `app/src/routes/bids.ts` — add `GET /:id/signed-pdf`
- `app/src/routes/app-bid-detail.ts` — add "View signed PDF" link +
  signed-pdf inline viewer
- `app/migrations/0020_docusign.sql` — new columns + docusign_events
  table + bids.status enum expansion
- `app/src/db/schema.ts` — add the new columns + table
- `app/wrangler.toml` — DocuSign config (vars + secrets)
- `app/src/lib/hubspot.ts` — add `signed` deal stage (new HubSpot
  stage value, requires TidySuite team to add the stage in HubSpot
  before deploy)
- `app/scripts/verify-org-isolation.ts` — extend with an
  envelope-lifecycle test (mock DocuSign or use a sandbox envelope)

### 20.12 PRs (3 PRs, ordered by risk/visibility)

- **PR G — "send" workflow + tier-gating.** Builds the
  `POST /api/bids/:id/send` route. Free tier gets the share-link
  email (uses the existing `bidSent` template). This unblocks the
  current "send" gap. Lands with §17.2 (the `requireTier` middleware).
  ~150 lines. No DocuSign yet.
- **PR H — DocuSign integration.** Adds the DocuSign provider,
  envelope creation, webhook handler, signed-PDF storage, status
  extensions. Requires DocuSign sandbox account + API credentials.
  ~300 lines + a new migration.
- **PR I — signed-PDF viewer + operator notification.** Adds the
  HTML viewer on the bid detail, the `bidSignedByCustomer` email,
  HubSpot deal-stage sync. ~80 lines.

PR G is the most user-visible fix (it actually makes the "send"
button do something). PR H is the value-add. PR I is polish.

### 20.13 Per-org DocuSign account (Path 0 default, Path 1 opt-in)

Mirrors the per-org email architecture in §10a.1. Two paths, each
operator gets a sensible default and an opt-in upgrade.

#### 20.13.1 Why two paths

- **Path 0 (TidySuite master account) is the default.** Every DocuSign
  envelope goes through the TidySuite team's account. The operator
  configures nothing. Customer receives a DocuSign email from the
  TidySuite-branded DocuSign account. Simpler for the user; TidySuite
  eats the DocuSign seat cost (~$45/user/mo for the Send
  permission, but the TidySuite account can share one user across
  many senders if configured).
- **Path 1 (operator's own DocuSign account) is the opt-in upgrade.**
  The operator connects their DocuSign account via OAuth. Tidy
  stores the refresh token (encrypted, AES-GCM-256 — same primitive
  as §10a.5). When sending, Tidy uses the operator's account. The
  customer sees the DocuSign email from the operator's own brand.
  This is what the user asked for: the operator's own DocuSign
  account, integrated into Tidy.

**Why this matters:** cleaning companies that already have a
DocuSign account (and a relationship with a Notary or legal team
that uses the same account) want to KEEP their existing workflows
and audit trails. Tidy is a layer on top of their DocuSign, not
a replacement. The TidySuite account is fine for new operators who
don't have a DocuSign presence yet; the operator's own account is
the right answer for established businesses.

#### 20.13.2 Path 0 — TidySuite master account (default)

- The `DOCUSIGN_*` secrets in `wrangler.toml` (per §20.10) are
  the TidySuite team's DocuSign integration.
- Every envelope sent goes through the TidySuite account.
- The DocuSign email-from-address is `TidySuite <noreply@tidy-test-account.com>`
  (or whatever TidySuite configures).
- The audit trail on the TidySuite account shows the envelope, but
  Tidy's `email_log` is the operator's primary audit view.

**When to use:** all MVP traffic. Path 1 is the upgrade; Path 0 is
the default for everyone until they opt in.

#### 20.13.3 Path 1 — operator's own DocuSign account (opt-in)

- The operator initiates OAuth from `/app/org-settings` → "Connect
  your DocuSign account" button.
- Tidy redirects to DocuSign's OAuth consent screen. The operator
  grants Tidy permission to send envelopes on their behalf (scope:
  `signature`).
- DocuSign redirects back to `/api/docusign/oauth/callback` with an
  auth code.
- Tidy exchanges the code for access + refresh tokens. Stores the
  refresh token encrypted (AES-GCM-256, key from
  `env.TIDY_TENANT_SECRET_ENCRYPTION_KEY` — same primitive as the
  CF API token in §10a.5). The access token is used immediately
  and discarded (DocuSign access tokens are short-lived; refresh
  tokens last ~30 days, with re-prompt on expiry).
- Tidy stores `docusign_connected_account_id`,
  `docusign_connected_user_id`, `docusign_connected_account_name`,
  `docusign_connected_at` on the org row.
- From that point on, every DocuSign envelope for that org uses
  the operator's account. The DocuSign email-from-address is the
  operator's own brand.

**Security model:** the OAuth refresh token is the operator's
DocuSign credentials. Same risk profile as the per-org CF API token
in §10a.5: encrypted at rest, decrypted only at the moment of the
API call, never logged, never sent to the client. Recommended scope
is `signature` only (no account-admin permissions). The operator
can revoke at any time from DocuSign's connected apps dashboard.

**Tier gating:** Path 1 is **Business+ only.** The OAuth flow
itself is gated behind `requireTier('business')`. The default
Path 0 is available to any tier. Rationale: the value of
"send-from-your-own-DocuSign-account" is a Business feature, not a
Free feature. TidySuite is the only one paying for DocuSign on the
Free tier; if a Free operator wants their own DocuSign, they pay
$99/mo for Business first.

#### 20.13.4 Schema additions (extending §20.9)

The migration `0020_docusign.sql` adds:

```sql
ALTER TABLE organizations ADD COLUMN docusign_connected_account_id TEXT;
ALTER TABLE organizations ADD COLUMN docusign_connected_user_id TEXT;
ALTER TABLE organizations ADD COLUMN docusign_connected_account_name TEXT;
ALTER TABLE organizations ADD COLUMN docusign_connected_at INTEGER;
ALTER TABLE organizations ADD COLUMN docusign_refresh_token_encrypted TEXT;
  -- AES-GCM-256, key from TIDY_TENANT_SECRET_ENCRYPTION_KEY
  -- Same primitive as organizations.cf_api_token_encrypted (§10a.5)
ALTER TABLE organizations ADD COLUMN docusign_connected_user_email TEXT;
  -- for display at /app/org-settings
```

The columns are all nullable. Path 0 (default) has them all null;
Path 1 (opt-in) has them populated.

#### 20.13.5 Routes

| Route | Purpose | Tier |
|---|---|---|
| `GET /api/orgs/:id/docusign/connect` | Returns the DocuSign OAuth URL (or 404 if `DOCUSIGN_INTEGRATION_KEY` is unset). Client-side redirect. | Business+ only |
| `GET /api/docusign/oauth/callback` | OAuth callback. Exchanges the code for tokens. Stores the encrypted refresh token on the org. Redirects to `/app/org-settings`. | Business+ only |
| `DELETE /api/orgs/:id/docusign/connect` | Disconnects (clears the encrypted fields). The org falls back to Path 0. | Business+ only |
| `GET /api/orgs/:id/docusign/status` | Returns `{ connected: bool, accountName?, connectedAt?, userEmail? }` for the org-settings UI. | any |

The connect/disconnect routes are owner-only. The status route is
any member (read-only).

#### 20.13.6 Sending with the right account

When `POST /api/bids/:id/send` runs on a Business+ org:

```
if org.docusign_refresh_token_encrypted:
  refresh token, get access token, send envelope via operator's account
else:
  use the TidySuite master account env vars
```

The `lib/esign/docusign.ts` provider has two methods:
- `sendViaTidySuiteMasterAccount(env, envelope)` — uses the env
  secrets
- `sendViaOrgAccount(env, orgId, envelope)` — fetches the
  encrypted refresh token, refreshes the access token, sends

Both return the envelope ID + sign-here URL. The route layer
picks based on the org's connection state.

#### 20.13.7 Webhook

DocuSign's webhook is account-specific (you register a webhook
URL per DocuSign account). The webhook URL is the same for both
paths: `https://tidyhq.app/api/docusign/webhook`. DocuSign's
"Connect Key" (HMAC) is the same secret for the TidySuite account
and the operator's account — we use `DOCUSIGN_WEBHOOK_SECRET`
for verification regardless of which account sent the envelope.

The webhook handler looks up the bid by `docusign_envelope_id`
(already stored on the bid row), processes the event. No change
to the §20.5 webhook logic — just the same handler for both
account types.

#### 20.13.8 Files touched (extending §20.11)

- `app/src/lib/esign/docusign.ts` — extend with `sendViaOrgAccount()`
- `app/src/lib/tenant-crypto.ts` — already has the AES-GCM primitive
  (used by §10a.5 for the CF token); reuse
- `app/src/lib/docusign-oauth.ts` (new) — OAuth code-exchange +
  token-refresh helpers
- `app/src/routes/orgs.ts` — add the 4 routes from §20.13.5
- `app/src/routes/app-org-settings.ts` — add the "Connect your
  DocuSign account" card (UI for §20.13.5 status + connect/disconnect)
- `app/wrangler.toml` — `TIDY_TENANT_SECRET_ENCRYPTION_KEY` as a
  secret (already needed for §10a.5; ensure the same key is used)
- `app/src/lib/__tests__/esign-docusign.test.ts` (new) — unit tests
  for the per-org token refresh + encrypted-at-rest guarantees

#### 20.13.9 Updated PRs (extending §20.12)

PR G stays the same (send workflow + tier-gating, no DocuSign).

PR H becomes **DocuSign Path 0** — the TidySuite master account flow.
Envelopes go through the TidySuite team. Operator doesn't connect
anything. ~300 lines.

**PR H.5 (new) — DocuSign Path 1 (operator OAuth).** Adds the
"Connect your DocuSign account" card to `/app/org-settings`. OAuth
flow + encrypted token storage + per-org envelope sending.
~150 lines. **Likely its own PR so PR H ships without requiring
the OAuth implementation to be done.**

PR I stays the same (signed-PDF viewer + operator notification).

#### 20.13.10 What this does NOT do

- **No per-user (member-level) DocuSign account.** The org has one
  connection. If the org has multiple operators, they all share
  the org-level DocuSign account. Per-member DocuSign would mean
  per-member OAuth + per-member token storage, which is v2+.
- **No DocuSign admin operations.** The scope is `signature` only.
  Tidy can't create envelopes on behalf of the operator's admin
  workflows (templates, web forms, etc.). v2+.
- **No shared TidySuite account billing.** The TidySuite team's
  DocuSign account pays for the Path 0 envelopes. Per-envelope
  pricing adds up; if TidySuite wants to recover the cost, that
  becomes a v2 metering question (count envelopes per org, bill
  back if over a threshold).

---

### 20.14 What's deferred (v2+)

- **Embedded signing** — show the DocuSign signing UI in an iframe
  inside the app instead of via email. Better UX (operator can
  hand the customer a tablet in person), but adds UI complexity.
- **Bulk send** — send the same bid to multiple customers (e.g. for
  RFP-style bidding). Low priority for a SaaS targeting solo
  operators.
- **Templates** — DocuSign templates for repeated boilerplate
  (warranty, terms, etc.) per industry. v2 conversation.
- **SMS-based signing** — DocuSign's SMS delivery option. v2.
- **Per-member DocuSign connections** — v2 if multi-user orgs
  become a thing.
- **BoldSign / Dropbox Sign provider alternative** — v2 if the
  DocuSign per-envelope pricing becomes a problem. The
  `lib/esign/` abstraction is the swap path; one new file
  (`lib/esign/boldsign.ts`) plus a one-line preference toggle.
- **TidySuite account cost recovery** — if Path 0 envelope volume
  becomes material, v2 work to bill back to high-volume operators
  (or move them to Path 1).

---

## 21. Topbar hamburger menu (locked 2026-08-10)

The current topbar (`app/src/lib/page.ts:2393`) renders five
separate items in the right-hand `user-info` group: org picker
dropdown, Profile link, Settings link, Concierge link, and Sign
out button. On small screens the user-email is hidden, but the
rest of the items still take significant horizontal space.

**The fix:** collapse the five items into a single hamburger
button that opens an on-brand popup. The hamburger lives in the
topbar; the popup is positioned absolute, top-right, dismisses
on outside click or Escape.

### 21.1 Hamburger button

A 36×36 circular button in the topbar's right-hand group. Sits
to the right of the brand mark + topnav. Renders three horizontal
lines (or a custom 3-bar SVG). Has `aria-label="Open menu"` and
`aria-expanded="false"` (toggles to `"true"` when open). On
click, toggles the popup's `hidden` attribute and updates
`aria-expanded`.

### 21.2 Popup structure

The popup is a `.topbar-menu` div, positioned absolute,
`top: 100%; right: 0;` (relative to the hamburger button's
parent). Width: 280px. Background: cream card (`var(--paper)`)
with a 1px purple border and a soft drop shadow. Three sections
separated by thin dividers:

```
┌─────────────────────────────────┐
│ Acme Cleaning Co. ✓             │  ← org name + active check
│ Switch organization  ▾          │  ← section label
├─────────────────────────────────┤
│ Profile                         │  ← nav links
│ Settings                        │
│ Concierge                       │
├─────────────────────────────────┤
│ Sign out                        │  ← destructive, danger color
└─────────────────────────────────┘
```

**Section 1 — Org picker** (only rendered when the user has more
than 1 org). Shows the active org at the top with a checkmark.
Below it, other orgs the user is a member of. Clicking a row
POSTs to `/api/orgs/switch` and reloads (the existing switch
behavior).

**Section 2 — Quick links.** Profile → `/app/profile`. Settings →
`/app/org-settings`. Concierge → `/app/concierge`. Each is a
plain `<a>` styled as a menu row (no underline, full row
clickable).

**Section 3 — Sign out.** The only destructive action. Text in
`var(--danger)`, with a subtle hover state.

### 21.3 Behavior

- **Outside click closes** the popup. Click on a menu item
  navigates / fires the action (sign out calls `/api/auth/sign-out`
  then redirects to `/`).
- **Escape key closes** the popup.
- **Open state is per-page-load** — closing the popup doesn't
  persist; reopening the page resets to closed. We don't
  store this in localStorage (the popup is transient UI, not
  a preference).
- **Mobile-first:** on screens < 600px, the hamburger is the
  only nav affordance in the topbar. On larger screens, the
  hamburger still replaces the five items — keeps the topbar
  clean and consistent across breakpoints.
- **Focus management:** when the popup opens, focus moves to
  the first menu item. Tab cycles through the menu items.
  Shift+Tab cycles backward. Escape closes and returns focus
  to the hamburger button.

### 21.4 On-brand styling

The popup reuses the existing `.cream-card-sm` aesthetic (cream
background, purple border, soft shadow) but sized for the
topbar context:

```css
.topbar-menu {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 8px;
  width: 280px;
  background: var(--paper);
  border: 1px solid color-mix(in srgb, var(--primary) 30%, transparent);
  border-radius: 14px;
  padding: 6px;
  box-shadow:
    0 0 36px 8px rgba(167, 139, 250, 0.18),
    0 12px 32px rgba(0, 0, 0, 0.45),
    0 2px 6px rgba(0, 0, 0, 0.25);
  z-index: 100;
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
}
.topbar-menu-section { padding: 6px 0; }
.topbar-menu-label {
  font-family: ui-monospace, 'JetBrains Mono', monospace;
  font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--paper-3);
  padding: 8px 12px 4px;
}
.topbar-menu-item {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 9px 12px;
  border: 0;
  background: transparent;
  border-radius: 8px;
  color: var(--ink);
  font: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  text-decoration: none;
  transition: background 150ms ease, color 150ms ease;
}
.topbar-menu-item:hover { background: var(--rule); }
.topbar-menu-item.danger { color: var(--danger); }
.topbar-menu-item.danger:hover { background: rgba(199, 90, 60, 0.12); }
.topbar-menu-divider {
  height: 1px;
  background: var(--rule);
  margin: 4px 0;
}
```

### 21.5 Files touched

- `app/src/lib/page.ts` — replace the current `topbarRight` HTML
  with the hamburger button + popup. Add the CSS for the
  popup. Wire the open/close JS in the existing topbar IIFE.
- `app/src/routes/app.ts` (or the new `app/src/routes/app-billing.ts`
  if it lands) — the topbar is shared. No changes needed beyond
  `page.ts`.
- (Optional) `app/src/lib/__tests__/page.test.ts` — assert the
  hamburger renders when `user` is set, and the popup HTML is
  correct.

### 21.6 Migration path

This is a UI-only change. No schema, no routes, no new
dependencies. The five existing routes (`/app/profile`,
`/app/org-settings`, `/app/concierge`, `/api/orgs/switch`,
`/api/auth/sign-out`) all still work — the popup just becomes
the new entry point.

**Open question:** should the hamburger button also work as
the avatar (showing the operator's initials as a circle)? That
would be a small visual identity win. Default for MVP: a plain
3-line hamburger icon. v2 can swap to an avatar-circle if
the design calls for it.

---

## §22 Onboarding (v0.9.1)

Onboarding is the **final step** in the user's path to a working bid.
No signup is "done" until either the user has a PDF in their hand
(self-serve) or has been walked through setup by a TidySuite team
member (white-glove). Two flows, one per pricing tier cluster.

### 22.1 Goals

- The user has a working bid in their hand within 5 minutes of
  signup, no matter the tier.
- The user gets a follow-up cadence (in-app + email) for the first
  14 days that drives them to the "first sent bid" milestone.
- Business-tier users get a human in their first 24 hours, and a
  real setup call within 1 week.

### 22.2 Self-serve flow (Free, Solo, Pro)

**In-app checklist (post-signup, on `/app/dashboard`):**

A 4-step checklist visible on the dashboard for the first 14 days,
then collapsed into a "Help" link. Each step has a `mark complete`
state stored in `organizations.onboardingState` (JSON blob, see
§22.5).

| # | Step | Auto-marks complete when | Visible to |
|---|---|---|---|
| 1 | **Add your first customer** | `customers` row count goes 0 → 1 | All tiers |
| 2 | **Build your first bid** | A bid's status moves to `draft` AND `customerId` is set | All tiers |
| 3 | **Generate a PDF** | Bid's `pdfGeneratedAt` is set | All tiers |
| 4 | **Send the bid** | Bid's `sentAt` is set (Solo+); for Free: replaced with "Print-and-sign on paper" guidance + PDF link | All tiers (Free swaps step 4) |

Steps 1 and 2 have CTAs that link to the relevant page with a
"first-run" empty state. Step 3 and 4 are passive — they auto-mark
on the right event, and the operator sees the green check appear
next time they hit the dashboard.

**Email series (Resend, automated, via cron):**

| Day | Subject | Template | What it does |
|---|---|---|---|
| 0 (signup) | "Welcome to Tidy" | `welcomeEmail` (§17.1) | Confirms signup, links to dashboard, BCC to `users.forwardingEmail` |
| 3 | "Your first bid is 3 minutes away" | `onboardingDay3` | Reminder if `customers` count is still 0; "here's how to use the calculator" tip if they have customers but no bids yet |
| 7 | "Share your bid like a pro" | `onboardingDay7` | Walks through share link + (Solo+) the DocuSign envelope flow |
| 14 | "Trial recap" | `trialRecap` (Business only) | "Your trial ends in X days. Here's what you've sent, here's what Business unlocks." Sent only to Business trials; Solo/Pro just get the standard `trialExpiringEmail` from cron.ts |

The day-3 and day-7 emails are sent by the existing cron tick in
`app/src/cron.ts` — they check `organizations.onboardingState` for
which emails have been sent (idempotency) and the org's current
state (don't send "add your first customer" if they already have 5).

**In-app persistence:**

```sql
-- migration 0021_onboarding.sql
ALTER TABLE organizations ADD COLUMN onboardingState TEXT;
-- JSON: { checklist: { customer: bool, bid: bool, pdf: bool, sent: bool },
--          emailsSent: { day3: number, day7: number, day14: number },
--          collapsedAt: number | null }
```

Why local JSON, not a separate table: 4 booleans + 3 timestamps per
org, queried once per dashboard load. A separate `onboarding_progress`
table would be 4+ rows × N orgs for zero benefit. The JSON is small
enough to read+parse in a single D1 row read.

### 22.3 White-glove flow (Business only)

White-glove is a one-time setup, not a managed-service relationship.
Triggered when an org's `tier` becomes `business` (either via the
14-day trial starting, or via a manual upgrade from the dashboard
once PR C / Stripe lands).

**Day 0 (signup or tier-up):**

1. `welcomeEmail` fires (same as self-serve).
2. `app/src/lib/crm.ts` (new helper) pings `tidy-test-account@proton.me`
   via Resend with subject `[Tidy white-glove] new Business signup:
   {orgName} {orgId}`. Body includes the signup email, `forwardingEmail`
   if set, and the org's first dashboard activity (so the TidySuite
   team has context before the call).
3. The TidySuite founder (sole CSM in v1) sees the ping and emails
   the operator within 24 hours (using `forwardingEmail` if set,
   else signup email) to schedule the 1-2 hour setup call.

**Setup call agenda (1-2 hours, video call):**

1. **Walk through the operator's actual workflow** — what kinds of
   jobs, what frequency, what they currently use (pen + paper,
   Excel, another SaaS). 15 min. *Why: this is the part that makes
   Tidy feel like theirs, not a generic tool.*
2. **Import the operator's first 5 customers** — TidySuite team does
   this live on the call, using whatever spreadsheet or contact
   list the operator has. 15 min.
3. **Build the operator's first real bid together** — using a real
   customer from the imported list, real pricing, real add-ons.
   TidySuite team drives; operator watches and learns. 30 min.
4. **Set up email branding (Path 1 default, Path 3 opt-in):**
   - **Path 1 (default for Business):** set
     `organizations.emailFrom` to a per-operator forwarder
     (e.g. `Mo <mo@tidyhq.app>`). No DNS work. 5 min.
   - **Path 3 (opt-in):** if the operator has their own domain
     (`sarah@acmecleaning.com`), the TidySuite team adds DKIM CNAMEs
     + SPF include to the operator's CF zone live on the call,
     verifies the domain in Resend, then sets the org's `emailFrom`
     to the new address. 20 min. *This is the only step that can
     blow up; if the operator's DNS is on a non-CF registrar, we
     provide the records and follow up async.*
5. **Set up DocuSign (Path 0 default, Path 1 opt-in):**
   - **Path 0 (default for Business):** nothing to do. Tidy's
     master DocuSign account is already wired (PR H).
   - **Path 1 (opt-in for Business):** the operator OAuth-grants
     Tidy's DocuSign app for their own account (§20.13). 10 min.
6. **Q&A + next-steps.** 15 min. Confirm the operator knows how to
   reach Concierge, where the dashboard is, what to do when their
   first real bid is ready to send.

**Post-call:**

- TidySuite team member writes a 5-min Loom walkthrough of the
  operator's specific setup, drops the link in the org's notes
  (a `concierge_tickets` row tagged `white-glove-summary`).
- A 7-day check-in email fires (`whiteGloveCheckin` template):
  "Hey, it's been a week since we set you up. Did your first
  DocuSign envelope go out? Anything broken?"
- A 30-day check-in email fires (same template): "Trial's
  ending in X days. Want to talk about converting, or about
  extending if you're not ready?"

### 22.4 What white-glove does NOT cover

- **Ongoing account management.** White-glove is one-time setup,
  not managed service. After the 30-day check-in, the operator is
  on the standard Concierge path (§7.4).
- **Custom integrations.** No HubSpot sync, no QuickBooks export,
  no Zapier. v2+; would be Corporate-tier or a v2 add-on.
- **Phone support.** All Concierge + white-glove is async email
  via the Concierge form. The 1-2h setup call is the only sync
  touchpoint in v1.

### 22.5 Files touched

**Self-serve (ships as PRs in v0.9.1 sequence, no tier-gating):**

- `app/migrations/0021_onboarding.sql` (new) — `onboardingState`
  TEXT column on `organizations`
- `app/src/db/schema.ts` — add `onboardingState: text('onboarding_state')`
  to the `organizations` table definition
- `app/src/lib/email-templates.ts` — `onboardingDay3`,
  `onboardingDay7`, `trialRecap` templates
- `app/src/cron.ts` — schedule day-3, day-7, day-14 emails;
  idempotency via `onboardingState.emailsSent`; skip if checklist
  already has `sent: true` for that day
- `app/src/lib/page.ts` — add the in-app checklist widget HTML +
  CSS to `/app/dashboard`; tiny client JS to mark steps complete
  via a `POST /api/onboarding/checklist` endpoint
- `app/src/routes/app-dashboard.ts` — read `onboardingState` and
  pass it to the template
- `app/src/routes/onboarding.ts` (new) — `POST /api/onboarding/checklist`
  with `{ key: 'customer' | 'bid' | 'pdf' | 'sent' }` body; updates
  the JSON column; also auto-fires the right event when a step
  becomes complete (for analytics)

**White-glove (separate PR after Stripe ships):**

- `app/src/lib/crm.ts` (new) — `notifyWhiteGloveSignup(orgId)` that
  composes the context email and sends it via Resend to
  `tidy-test-account@proton.me`
- `app/src/lib/email-templates.ts` — `whiteGloveCheckin` template
- `app/src/lib/auth.ts` — wire the `notifyWhiteGloveSignup` call
  into the `databaseHooks.user.create.after` path, gated on
  `org.tier === 'business'`
- `app/src/cron.ts` — fire the 7-day and 30-day check-ins (only
  for orgs where `tier === 'business'` AND `onboardingState` is
  not null)

### 22.6 PR sequencing

White-glove is Business-only. Business doesn't exist without Stripe.
So the sequence is:

1. **PR A (welcome email)** — §17.1, ships first. Foundation.
2. **PR J (in-app checklist + day-3/day-7 emails)** — lands with
   or just after PR A. Pure additive, no tier-gating. The
   checklist renders for everyone, but step 4 ("Send the bid")
   swaps to print-and-sign guidance for Free.
3. **PR C (Stripe + /app/billing)** — Business tier becomes real.
   White-glove pings can be unblocked but won't fire until the
   cron has `tier === 'business'` data to query.
4. **PR K (white-glove pings + check-in templates)** — fires the
   TidySuite ping on Business signup, wires the 7-day and 30-day
   check-ins. The actual setup call is a human process, not code.
5. **PR D (rollups + trial extension)** — already sequenced.
   No change. Trial extension uses the same Concierge path;
   white-glove is a separate track.

### 22.7 Open questions

- **Should the checklist be dismissible?** A solo operator with
  50 existing customers might find it patronizing. Default: yes,
  one click to collapse, "Help" link in the topbar to bring it
  back. Confirm with user.
- **White-glove CSM scaling.** v1 assumes 1 CSM (the TidySuite
  founder). If Business signups exceed 5/week, the 24h-reply
  guarantee breaks. v2 conversation; for v1, the Concierge
  form's auto-reply documents the 24-business-hour expectation.
- **Day-14 email vs existing `trialExpiringEmail`.** Today the
  cron sends a trial-expiring email at day-12. If day-14 is the
  checklist end, do we still need a separate operational email,
  or merge? Default: keep both, different intents (operational
  vs onboarding recap). The day-14 `trialRecap` is the "look
  what you've done" message; `trialExpiringEmail` is the "your
  access ends in 2 days" warning.
- **Should `notifyWhiteGloveSignup` block the signup response?**
  Today the auth hook is sync. If the Resend send takes 500ms,
  the user sees a slow signup. Default: fire-and-forget via
  `ctx.waitUntil()` (the `ExecutionContext` from the Worker),
  don't block the HTTP response. Confirm with user.

### 22.9 PR K shipped (2026-08-10) — implementation notes

Locking what PR K actually shipped so future changes have a
reference. Decision points where the implementation diverged
from the §22.3 spec, captured here so a future reader doesn't
have to reverse-engineer the code:

**1. The TidySuite ping goes to `tidy-test-account@proton.me`, not the
founder's personal email.** §22.3 said "TidySuite founder" but in
practice the team inbox is the right target — it's monitored by
the same person, has the same response time, and the TidySuite
Code brand spec (tidy-test-account@proton.me) treats it as the
canonical operator contact. The template subject line is
`[Tidy white-glove] new Business signup: {orgName} {orgId}`.

**2. Two templates, not one.** §22.3 had `whiteGloveCheckin` for
the 7-day and 30-day follow-up but no template for the
internal TidySuite ping. Split: `whiteGloveSignupInternal` for
the day-0 ping (TidySuite-facing, sent to `tidy-test-account@proton.me`),
`whiteGloveCheckin` for the 7-day and 30-day operator-facing
check-ins. Two distinct audiences, two distinct templates.

**3. Ping fires on every org that has `tier === 'business'` at
signup, not just trial-start.** All new signups start in a
14-day Business trial (§22.2), so the ping fires unconditionally
in the auth hook — no `if (org.tier === 'business')` filter
needed. The manual `/api/billing/convert` path also fires the
same ping (the existing handler was the right wiring point —
the org just converted to Business, treat it like a new signup
for the white-glove path).

**4. Idempotency for the 7-day and 30-day check-ins lives in
`onboardingState.emailsSent`.** Reusing the same JSON column
that PR J introduced. New keys: `day7_checkin` and
`day30_checkin`. The cron checks the timestamp before sending
and records it after. Atomic-ish read-modify-write, same
pattern as PR J. Worst case under a race: two sends of the
same template, which is a recoverable nuisance (not a billing
event).

**5. Cron pass: `processWhiteGloveCheckins`.** Runs alongside
the existing trial cadence in `app/src/cron.ts`. Targets orgs
where `tier === 'business'` AND `onboardingState` is non-null.
The 7-day check-in fires between day 7 and day 8 of org life;
the 30-day check-in between day 30 and day 31. After 30 days
the org is out of the white-glove flow (per §22.4 — "white-glove
is one-time setup, not managed service").

**6. Fire-and-forget Resend send.** `trySendEmail` is called
without `ctx.waitUntil()` — the auth hook is already wrapped in
a try/catch and a failure here doesn't break signup. The cost
of `ctx.waitUntil()` is plumbing we'd need for marginal latency
benefit; the Resend API typically responds in <300ms anyway.

**7. Forwarding-email BCC does NOT apply to white-glove
emails.** The internal ping goes to `tidy-test-account@proton.me`,
so there's no operator to BCC. The 7-day / 30-day check-ins go
to the operator's signup email — if they later set
`users.forwardingEmail`, the BCC happens in the existing
`sendDayEmail` / `expireTrial` patterns. PR K doesn't add a
new BCC path; it just calls the existing template.

**Files changed:**
- `app/src/lib/email-templates.ts` — `whiteGloveSignupInternal`
  + `whiteGloveCheckin` templates
- `app/src/lib/crm.ts` (new) — `notifyWhiteGloveSignup()` helper
- `app/src/lib/auth.ts` — wires the ping into
  `databaseHooks.user.create.after`
- `app/src/cron.ts` — `processWhiteGloveCheckins` pass
- `app/src/routes/billing.ts` — fires the same ping from
  `/api/billing/convert`
- Tests in `app/src/lib/__tests__/email-templates.test.ts` and
  `app/src/lib/__tests__/crm.test.ts` (new)

### 22.8 What's deferred (v2+)

- **Onboarding for CRM users** — when CRM ships in v2, add a
  "Import your contacts from HubSpot" step to the checklist.
- **Onboarding for invoice users** — when invoicing ships, add
  a "Set up your first invoice template" step.
- **In-app video tutorials** — Loom-style embeds on each
  checklist step. Out of scope for v1; the day-3/day-7 emails
  can carry the video links for now.
- **Per-locale onboarding** — the email series is English-only
  in v1. Spanish + Portuguese land in v2 if customer demand
  shows up in the concierge tickets.
- **White-glove for Solo/Pro upgrades from Free** — only
  Business triggers white-glove in v1. A solo operator who
  upgrades from Free to Pro does NOT get a human call. v2
  could add a 30-min "upgrade" call for Solo+ if conversion
  data shows it moves the needle.

---

**Last updated:** 2026-08-10 (v0.9 — dark purple background, brighter
amber, surface treatment, PDF header + signature re-layout, logo
decision deferred, per-org isolation proof; v0.9.1 — Stripe Scope A,
trial completeness A/B/C/D, self-service password reset, OAuth
providers (Google + Apple + Microsoft), DocuSign e-signature
integration for bid signing, Free/Solo/Pro/Business pricing
tiers, §22 onboarding (self-serve + Business white-glove))
**Next:** PR A (welcome email, §17.1), PR J (in-app checklist +
day-3/day-7 emails, §22.2), PR H (DocuSign Path 0, §20.12), PR H.5
(DocuSign Path 1, §20.13), PR I (signed-PDF viewer, §20.7), PR C
(Stripe + /app/billing, §16), PR D (rollups + trial extension,
§17.4), PR K (white-glove pings + check-in templates, §22.3),
§18 (password reset), §19 (OAuth), and the original v0.9 work
(PDF header/sig, empty-bid error, LLM per-form, landing page
update, §21 hamburger menu implementation).
