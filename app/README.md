# Tidy — app

> The SaaS app for Tidy. Hono on Cloudflare Workers, D1 (SQLite) via Drizzle, vanilla TypeScript.

This is the SaaS app. The marketing site is in `../marketing/`. The product spec is in `../docs/PRODUCT.md`.

## Stack

- Hono on Cloudflare Workers
- D1 (SQLite) + Drizzle ORM
- TypeScript strict
- Vitest (tests), ESLint (lint), Prettier (format)

## Local dev

### Prerequisites

- Node.js 20+
- pnpm 11+
- Wrangler CLI (installed via `pnpm install`)

### Setup

```bash
cd app/
pnpm install
pnpm dev
```

`pnpm dev` runs `wrangler dev` which spins up a local Worker with a local D1 SQLite. The local D1 lives in `.wrangler/state/v3/d1/`.

### Smoke test

In another terminal:

```bash
curl http://localhost:8787/api/health
# → { "status": "ok", "checks": { "db": "ok" }, ... }

curl http://localhost:8787/api/ping
# → { "pong": true, "ts": 1234567890 }
```

### First-time D1 setup

The `wrangler.toml` references a `REPLACE_AFTER_WRANGLER_D1_CREATE` placeholder for `database_id`. To wire it up:

1. `pnpm wrangler login` (opens browser, requires Cloudflare account)
2. `pnpm wrangler d1 create tidy-prod` — copies the `database_id` from output
3. Paste it into `wrangler.toml` (replaces the placeholder)
4. Generate the initial migration: `pnpm db:generate`
5. Apply to local D1: `pnpm db:migrate:local`
6. Re-run `pnpm dev` to verify

For staging, repeat with a different D1 name and use the `[env.staging]` block in `wrangler.toml`.

## Deploy

### Status (2026-08-07)

**Live at `https://tidyhq.app`** — Worker name `tidy`, D1 binding `tidy-prod` (ID `be57cd31-286c-48e7-9b89-14c0f7039d13`, region ENAM). Custom domain on `tidyhq.app` is provisioned by Cloudflare on first deploy; SSL cert is auto-managed.

**Marketing site** is served from `app/public/` via Cloudflare Workers Assets at `https://tidyhq.app/`. The SaaS app is at `https://tidyhq.app/app`. The marketing site is no longer on surge.

### First-time setup (already done)

```bash
wrangler d1 create tidy-prod       # returns database_id
# Paste the database_id into wrangler.toml
wrangler d1 migrations apply tidy-prod --remote
# Generate a strong secret and pipe it in:
AUTH_SECRET=$(openssl rand -base64 48) && echo "$AUTH_SECRET" | wrangler secret put AUTH_SECRET
# (Optional) Google OAuth:
echo "$GOOGLE_CLIENT_ID" | wrangler secret put GOOGLE_CLIENT_ID
echo "$GOOGLE_CLIENT_SECRET" | wrangler secret put GOOGLE_CLIENT_SECRET
```

### Every deploy

```bash
pnpm typecheck
pnpm deploy
```

`pnpm deploy` runs `wrangler deploy`, which republishes the Worker and re-uses the existing custom domain route. D1 migrations must be applied separately (see above).

### Editing the marketing site

The marketing site is `app/public/index.html` + `app/public/imgs/*` + `app/public/videos/*`. Edit and re-deploy:

```bash
# 1. Edit app/public/index.html (or replace imgs/videos)
# 2. (Optional) Run `python3 -c "import playwright; ..."` to validate locally
# 3. pnpm deploy
```

The marketing page is server-rendered HTML. The header "Sign up" button links to `/app` (the SaaS sign-in form).

## Project structure

```
app/
├── src/
│   ├── index.ts          # Hono entry point
│   ├── lib/env.ts        # Env bindings (DB, future: R2, Stripe, Resend)
│   ├── db/
│   │   ├── client.ts     # Drizzle D1 factory
│   │   └── schema.ts     # All v1 entities (mirrors docs/PRODUCT.md §7)
│   └── routes/
│       └── health.ts     # /api/health, /api/ping
├── migrations/           # Drizzle-generated SQL
├── wrangler.toml         # Worker + D1 binding
├── drizzle.config.ts
├── package.json
├── tsconfig.json
├── AGENTS.md             # AI agent rules (read this if you're an agent)
└── README.md             # ← you are here
```

## v0.7 status (week 6 polish + deferred-item cleanup)

**v0.7 (deferred-item cleanup — inline edit + multi-org + wrangler 4):**
- [x] **Quick edit panel on `/app/bids/:id`** (deferred item #1) — drafts now expose a `Quick edit` card with title, coverSubtitle, and visitsPerMonth fields. Save calls PATCH /api/bids/:id; the page reloads to reflect the new values. For non-draft bids, a `Status` pill shows the current status (read-only — status changes land in week 7).
- [x] **Multi-org switching via cookie** (deferred item #2) — every page now uses the `tidy_active_org` cookie to pick the active org. The topbar renders an org switcher dropdown (only meaningful when the user has multiple memberships) on every /app page. `POST /api/orgs/switch` sets the cookie (HTTP-only, 1-year expiry) and verifies membership. `GET /api/orgs` and `GET /api/orgs/active` both honor the cookie. Auto-sticky: on first visit, the cookie is set to whichever org the user resolved to.
- [x] **Wrangler 4 upgrade** (deferred item #3) — `wrangler@3.114` → `wrangler@4.120`. The compatibility_date warning is gone. All migrations, deploys, and tests still pass.
- [x] 63 tests passing (was 59 at end of week 6)

**Free-tier awareness:**
- R2 free tier: 10 GB-month storage, 10M Class A ops, 100M Class B ops, no egress
- Tidy PDFs are ~50-200KB each; 10GB ≈ 50-100K PDFs. Plenty of headroom for beta.
- Workers free tier: 100K req/day, 10ms CPU/req — well within limits
- D1 free tier: 5M rows read/day, 100K rows written/day — well within limits

**Week 6 (PDF generation + week 6 polish):**
- [x] R2 bucket `tidy-assets` created and bound as `TIDY_ASSETS` in `wrangler.toml`
- [x] `src/lib/pdf.ts` — pure PDF renderer (pdf-lib, Workers-compatible)
  - Cover page: terracotta accent bar, "Proposal" headline, bid title + optional subtitle, date, prepared-for/prepared-by two-column block, site info
  - Page 2+: "Summary at a glance" (sqft, hours, profile wage, OH%, profit%), line items table, totals block, 5-line terms block
  - Earth-tone palette (deep ink + cream + terracotta + amber) matching the /app design system
  - Multi-page aware (cursorY tracking, auto page break)
- [x] `POST /api/bids/:id/pdf` — generate the PDF and save to `bids/{id}/proposal.pdf` in R2
- [x] `GET /api/bids/:id/pdf` — stream the PDF binary (with `Content-Type: application/pdf` and `Content-Disposition`)
- [x] Bid detail page (`/app/bids/:id`): "Generate PDF" / "Regenerate PDF" + "Download PDF" + "Share with customer" buttons
- [x] `pdfR2Key` column on `bids` tracks the R2 key
- [x] **`visitsPerMonth` column on bids** — monthly total in the PDF now matches the saved value; bid detail card shows "one-time" or "$X / month (N visits)" under the per-visit total
- [x] **Share links via signed tokens** — `POST /api/bids/:id/share` creates a 30-day-valid URL; public `GET /share/:token` serves the PDF (no auth); view tracking (auto-bumps bid to `viewed`, records per-token view_count + last_viewed_at); UI lists active shares with Revoke. D1 `bid_share_tokens` table; 64-hex tokens (32 random bytes).
- [x] **PDF coverSubtitle** — optional text rendered under the bid title on the PDF cover (e.g. "Q3 2026 refresh"); editable in the bid builder

**Free-tier awareness:**
- R2 free tier: 10 GB-month storage, 10M Class A ops, 100M Class B ops, no egress
- Tidy PDFs are ~50-200KB each; 10GB ≈ 50-100K PDFs. Plenty of headroom for beta.
- D1 free tier: 5M row reads/day, 100K row writes/day, 5GB storage
- Share tokens are 1 row each; 100K shared links = 100K rows. Well within.
- No billing triggers. No egress fees (we stream via Worker, not R2 public URL).

**Why pdf-lib, not @react-pdf/renderer (as the spec said):**
- @react-pdf/renderer requires bundling React into the Worker (~2x bundle size, slower cold start)
- pdf-lib is pure JS, no Node polyfills, runs natively in Workers
- For a single v1 template, the imperative API is faster to ship and easier to reason about
- Revisit @react-pdf in v2 if we ship multiple layout templates

**Why no Resend binding yet:**
- Share links cover the v1 use case (operator emails/texts/whatever the URL to the customer).
- No email infra = no third-party dep, no template-approval overhead, no "did the email land in spam?" problem.
- Resend is the right choice for week 7 (automated send + follow-up sequences).

**Deferred to week 7+:**
- [ ] Bid lifecycle: send, view tracking (UI), won/lost, follow-up cron
- [ ] CRM: prospect pipeline + customer conversion
- [ ] Invoicing + Stripe
- [ ] Customer self-service + pay-by-link
- [ ] Automated email send (Resend binding)
- [ ] PDF templates (multiple proposal layouts)
- [ ] visitsPerMonth UI control in the bid builder (currently the input is there but it's a one-time entry — works fine)

**Week 6 (PDF generation):**
- [x] R2 bucket `tidy-assets` created and bound as `TIDY_ASSETS` in `wrangler.toml`
- [x] `src/lib/pdf.ts` — pure PDF renderer (pdf-lib, Workers-compatible)
  - Cover page: terracotta accent bar, "Proposal" headline, bid title, date, prepared-for/prepared-by two-column block, site info
  - Page 2+: "Summary at a glance" (sqft, hours, profile wage, OH%, profit%), line items table (Description, Sqft, Hours, Rate, Total — right-aligned), totals block (Labor / Consumables / Overhead / Profit / Per visit / Monthly), 5-line terms block
  - Earth-tone palette (deep ink + cream + terracotta + amber) matching the /app design system
  - Multi-page aware (cursorY tracking, auto page break)
- [x] `POST /api/bids/:id/pdf` — generate the PDF and save to `bids/{id}/proposal.pdf` in R2
- [x] `GET /api/bids/:id/pdf` — stream the PDF binary (with `Content-Type: application/pdf` and `Content-Disposition`)
- [x] Bid detail page (`/app/bids/:id`): "Generate PDF" / "Regenerate PDF" + "Download PDF" buttons
- [x] `pdfR2Key` column on `bids` tracks the R2 key
- [x] 54 tests passing (was 47)

**Free-tier awareness:**
- R2 free tier: 10 GB-month storage, 10M Class A ops, 100M Class B ops, no egress
- Tidy PDFs are ~50-200KB each; 10GB ≈ 50-100K PDFs. Plenty of headroom for beta.
- No billing triggers. No egress fees (we stream via Worker, not R2 public URL).

**Why pdf-lib, not @react-pdf/renderer (as the spec said):**
- @react-pdf/renderer requires bundling React into the Worker (~2x bundle size, slower cold start)
- pdf-lib is pure JS, no Node polyfills, runs natively in Workers
- For a single v1 template, the imperative API is faster to ship and easier to reason about
- Revisit @react-pdf in v2 if we ship multiple layout templates

**Deferred to week 7+:**
- [ ] Bid lifecycle: send, view tracking, won/lost, follow-up cron
- [ ] CRM: prospect pipeline + customer conversion
- [ ] Invoicing + Stripe
- [ ] Customer self-service + pay-by-link
- [ ] PDF delivery to customer via email (currently the user downloads and emails manually)
- [ ] PDF templates (multiple proposal layouts)
- [ ] visitsPerMonth persisted on the bid (currently defaults to 1 in the PDF — not stored on the bid row yet)

**Week 5 (bid lifecycle + UI):**
- [x] `PATCH /api/bids/:id` — edit title, building, profile, areas (recalculates line items)
- [x] `POST /api/bids/:id/duplicate` — clone a bid as a new draft
- [x] Bid templates CRUD — `/api/bid-templates` (list, get, create, update, delete)
- [x] Side-by-side calculate — `POST /api/bids/calculate` accepts `profileIds: string[]` and returns calculations per profile
- [x] Added `sqft` to `bid_line_items` (schema migration `0002_brave_peter_quill.sql`) — line items are self-contained
- [x] Shared page CSS extracted to `src/lib/page.ts` (used by every `/app/*` page)
- [x] Authenticated UI pages (server-rendered HTML + progressive enhancement JS):
  - `/app/bids` — list with status filters
  - `/app/bids/new` — bid builder with live preview (debounced fetch to `/api/bids/calculate`)
  - `/app/bids/:id` — view, edit, duplicate, delete (drafts only)
  - `/app/profiles` — list + inline create + inline edit + set-default + delete
  - `/app/customers` — list + inline create + delete
  - `/app/buildings` — list + inline create + delete (with "+ Bid" link that pre-fills the builder)
- [x] Topnav added to every `/app/*` page (Dashboard, Bids, Profiles, Customers, Buildings)
- [x] 47 tests passing

**Deferred to week 6+:**
- [ ] PDF generation (week 6)
- [ ] Bid lifecycle: send, view tracking, won/lost, follow-up cron (week 7)
- [ ] CRM: prospect pipeline + customer conversion (week 8)
- [ ] Invoicing + Stripe (week 9)
- [ ] Customer self-service + pay-by-link (week 10)
- [ ] Marketing site rebuild (week 11)
- [ ] Polish, design pass, dark mode, mobile QA, internal beta (week 12)
- [ ] Bid edit (PATCH) form page (currently edit goes through the builder at `/app/bids/new?from=:id`)

## API surface (v0.5)

### Public

| Method | Path | Description |
|---|---|---|
| GET | `/` | Marketing site (served by Cloudflare Workers Assets from `public/`) |
| GET | `/app` | Sign-in form (when signed out) or dashboard (when signed in) |
| GET | `/api/health` | Health check + DB ping |
| GET | `/api/ping` | Liveness probe |
| ALL | `/api/auth/*` | better-auth catch-all (signin, signup, signout, oauth) |

### Protected (require session cookie)

| Method | Path | Description |
|---|---|---|
| GET | `/api/me` | Current session + user (JSON) |
| GET / POST | `/api/orgs` | List / create orgs |
| GET | `/api/orgs/active` | The user's "active" org (defaults to first) |
| GET / POST | `/api/profiles` | List / create price profiles |
| GET / PATCH / DELETE | `/api/profiles/:id` | Get / update / delete a price profile |
| POST | `/api/profiles/:id/default` | Mark a profile as the org's default |
| GET / POST | `/api/customers` | List / create customers |
| GET / PATCH / DELETE | `/api/customers/:id` | Get / update / delete a customer |
| GET / POST | `/api/buildings` | List / create buildings (filter `?customerId=` or `?prospectId=`) |
| GET / PATCH / DELETE | `/api/buildings/:id` | Get (with areas) / update / delete a building |
| POST | `/api/buildings/:id/areas` | Add an area to a building |
| PATCH / DELETE | `/api/buildings/:id/areas/:areaId` | Update / delete an area |
| GET / POST | `/api/bids` | List / create bids (POST = calculate + save draft) |
| GET | `/api/bids/:id` | Get a bid with line items |
| PATCH | `/api/bids/:id` | Edit a draft bid (recalculates line items if areas/profile change) |
| DELETE | `/api/bids/:id` | Delete a draft bid (sent/won/lost are archived in v2) |
| POST | `/api/bids/:id/duplicate` | Clone a bid as a new draft |
| POST | `/api/bids/calculate` | **Preview a bid** — accepts `profileId` (single) or `profileIds` (array, side-by-side) |
| GET / POST | `/api/bid-templates` | List / create bid templates |
| GET / PATCH / DELETE | `/api/bid-templates/:id` | Get / update / delete a template |

### Authenticated HTML pages

| Path | Description |
|---|---|
| GET | `/app` | Dashboard |
| GET | `/app/bids` | Bids list (filter `?status=draft\|sent\|viewed\|won\|lost`) |
| GET | `/app/bids/new` | Bid builder with live preview (also `?buildingId=` to prefill) |
| GET | `/app/bids/:id` | Bid detail (view, edit-link, duplicate, delete) |
| GET | `/app/profiles` | Price profiles list (`?new=1` for create form, `?edit=:id` for inline edit) |
| GET | `/app/customers` | Customers list (`?new=1` for create form) |
| GET | `/app/buildings` | Buildings list (`?new=1` for create form) |

## The calculator

The bidding engine v1 is a pure function: `calculateBid({ profile, areas, visitsPerMonth, defaultTask, minHoursPerVisit })` returns an itemized bid (line items, hours, costs, total) with no I/O.

Formula per visit:
- For each area: `hours = sqft / profile.productivity[task]`
- Labor: `sum(hours) * wagePerHourCents`
- Consumables: `sum(sqft) * consumablesPerSqftCents`
- Subtotal: labor + consumables
- Overhead: `subtotal * overheadPct / 100`
- Profit: `(subtotal + overhead) * profitPct / 100`
- Per visit: subtotal + overhead + profit
- Monthly: per visit × `visitsPerMonth`

Money is always integer cents. Hours stored as `hoursX100` (e.g. 2.4h = 240) on the DB line items, so the cached values are integer-safe.

### Example

```bash
# Create a price profile
curl -X POST http://localhost:8787/api/profiles \
  -H 'content-type: application/json' \
  -b cookies.txt \
  -d '{
    "name": "Daytime commercial",
    "wagePerHourCents": 2250,
    "overheadPct": 20,
    "profitPct": 15,
    "productivity": { "office": 2500, "restroom": 800, "lobby": 3000 },
    "consumablesPerSqftCents": 2,
    "isDefault": true
  }'

# Calculate a bid (no save)
curl -X POST http://localhost:8787/api/bids/calculate \
  -H 'content-type: application/json' \
  -b cookies.txt \
  -d '{
    "areas": [
      { "name": "Lobby", "sqft": 3000, "task": "lobby" },
      { "name": "Office A", "sqft": 5000, "task": "office" },
      { "name": "Restroom 1", "sqft": 400, "task": "restroom" }
    ],
    "visitsPerMonth": 22
  }'

# Save as a draft bid
curl -X POST http://localhost:8787/api/bids \
  -H 'content-type: application/json' \
  -b cookies.txt \
  -d '{
    "title": "Tower Bldg — Q3 nightly",
    "areas": [
      { "name": "Lobby", "sqft": 3000, "task": "lobby" },
      { "name": "Office A", "sqft": 5000, "task": "office" }
    ],
    "visitsPerMonth": 22
  }'
```

## The signed-in app (`/app`)

Open `https://tidyhq.app/app` in a browser. If you're signed in, you see the dashboard. If not, you see a sign-in / sign-up form (with tabs, inline validation, name field on sign-up).

The dashboard shows:
- "Welcome, [name]." with the user's email + user ID
- The user's organizations (with role: owner/admin/member)
- A grid of upcoming module cards (Bids, Customers, Invoices, Bid pipeline) — each tagged with the planned week
- A "Sign out" button that calls `/api/auth/sign-out` and redirects to `/`

## Auth setup

### Local dev

```bash
cp .dev.vars.example .dev.vars
# Edit .dev.vars if you want Google OAuth (otherwise email+password only)
pnpm dev
```

### First-time signup flow

1. `POST /api/auth/sign-up/email` with `{ email, password, name }`
2. better-auth creates the user, runs the `databaseHooks.user.create.after` hook
3. The hook auto-creates an Organization and a `members` row linking the user as `owner`
4. Session cookie is set on the response
5. Subsequent requests with the session cookie hit `/api/me` and `/api/orgs/*`

### Smoke test (with wrangler dev)

```bash
# In one terminal
pnpm dev

# In another
curl -X POST http://localhost:8787/api/auth/sign-up/email \
  -H 'content-type: application/json' \
  -c cookies.txt \
  -d '{"email":"you@example.com","password":"password123","name":"You"}'

curl -b cookies.txt http://localhost:8787/api/me
# → { "user": { ... }, "session": { ... } }

curl -b cookies.txt http://localhost:8787/api/orgs
# → { "orgs": [ { "id": "...", "name": "You's Cleaning Co.", "role": "owner" } ] }
```

### Google OAuth (optional)

1. Create OAuth credentials at https://console.cloud.google.com/apis/credentials
2. Authorized redirect URI: `http://localhost:8787/api/auth/callback/google` (dev) and your prod URL
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.dev.vars` (dev) or `wrangler secret put` (prod)
4. Google signin is auto-enabled when both env vars are set

## Common commands

| Command | What it does |
|---|---|
| `pnpm dev` | Local dev with `wrangler dev` (Workers + local D1) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm lint` | ESLint over `src/` |
| `pnpm format` | Prettier write |
| `pnpm test` | Vitest run |
| `pnpm db:generate` | Drizzle: generate SQL migration from schema |
| `pnpm db:migrate:local` | Apply migrations to local D1 (via idempotent runner; safe for any schema state) |
| `pnpm db:migrate:local:wrangler` | Apply migrations to local D1 (raw wrangler; escape hatch only) |
| `pnpm db:migrate:prod` | Apply migrations to remote D1 (via idempotent runner; safe for any schema state) |
| `pnpm db:migrate:prod:wrangler` | Apply migrations to remote D1 (raw wrangler; escape hatch only) |
| `pnpm db:studio` | Open Drizzle Studio (browse the DB) |
| `pnpm deploy` | `wrangler deploy` to Cloudflare |
| `pnpm deploy:staging` | Deploy to staging env |

## Boundaries

- **Brand:** Tidy has its own brand. No the authoring agent or TidySuite marks anywhere.
- **Marketing site:** lives in `../marketing/`. Don't add HTML/CSS here.
- **Spec:** lives in `../docs/PRODUCT.md`. If you change scope, edit that, not the code.

## Status of the wider project

- **Marketing site (demo):** live at `https://tidy-tidy.surge.sh`
- **SaaS app (this dir):** week 1 starting
- **Beta cohort:** not yet recruited — see `../docs/PRODUCT.md` §10
- **Name:** "Tidy" is a placeholder. Find-and-replace when we name the real product.
