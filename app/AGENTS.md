# AGENTS.md — Tidy

> This file is read by AI coding agents (Morgan Getkin, Codex, Cursor, etc.) and by humans.
> It defines the rules of engagement for the Tidy codebase.

## Project

Tidy is a TidySuite product (NOT the authoring agent). New-age janitorial-business OS.
See `../docs/PRODUCT.md` for the canonical v1 scope, phasing, and open questions.

**Repo:** [github.com/tidy-test-account/tidy](https://github.com/tidy-test-account/tidy) — main branch tracks deployed state. CI runs on PRs and main.

## Stack (locked, do not deviate without explicit user sign-off)

- **Runtime:** Cloudflare Workers (V8 isolates, edge-native)
- **Framework:** Hono (NOT Express, NOT Next.js)
- **Language:** TypeScript strict mode
- **Database:** Cloudflare D1 (SQLite at the edge) via Drizzle ORM
- **Files:** Cloudflare R2 (logos, PDF assets, future photos) — v0.1 not bound
- **Auth:** better-auth (week 2) — v0.1 not bound
- **Email:** Resend (week 5) — v0.1 not bound
- **Payments:** Stripe (week 9) — v0.1 not bound
- **PDF:** @react-pdf/renderer (week 6) — v0.1 not bound
- **Tests:** Vitest
- **CI:** GitHub Actions (typecheck + lint + test on every PR)

## Working rules

1. **NO `next build` while `wrangler dev` is up** — they conflict on `.next/` and `.wrangler/`. If you need to build, kill `wrangler dev` first.
2. **NO `any`** — strict mode is on. Use `unknown` and narrow.
3. **NO money in floats** — all money is `integer` cents. Always.
4. **NO timestamps in DATETIME** — D1 SQLite has no native datetime. Use `integer('foo').notNull().default(sql\`(unixepoch() * 1000)\`)` (unix epoch ms).
5. **NO client-side React yet** — v0.1 is API only. React UI lands in week 2 with the auth-gated dashboard.
6. **NO committing `.dev.vars`** — it's git-ignored. Use `.dev.vars.example` for the shape.
7. **NO large PRs** — one feature per PR. Land small, land often.
8. **NO monogram drift** — Tidy has its own brand. NO the authoring agent marks. NO TidySuite marks either — Tidy IS the brand.

## File map (v0.5, week 5 — bid editing + templates + full UI)

```
app/
├── src/
│   ├── index.ts                # Hono app entry. Wires middleware + routes.
│   ├── lib/
│   │   ├── auth.ts             # better-auth instance factory (per-request).
│   │   ├── auth-middleware.ts  # requireAuth + parseJson + generateId helpers.
│   │   ├── page.ts             # Shared CSS + renderShell for /app/* HTML pages.
│   │   ├── bidding/
│   │   │   ├── calculator.ts          # Pure bidding calculator (week 4).
│   │   │   └── __tests__/calculator.test.ts  # 21 unit tests.
│   │   └── env.ts              # Env bindings interface.
│   ├── db/
│   │   ├── client.ts           # Drizzle D1 client factory.
│   │   └── schema.ts           # All v1 entities + better-auth tables.
│   ├── routes/
│   │   ├── health.ts           # /api/health + /api/ping.
│   │   ├── auth.ts             # better-auth catch-all at /api/auth/*.
│   │   ├── me.ts               # Protected: current user.
│   │   ├── orgs.ts             # Protected: list/get/create organizations.
│   │   ├── profiles.ts         # Protected: price profile CRUD (week 3).
│   │   ├── customers.ts        # Protected: customer CRUD (week 3).
│   │   ├── buildings.ts        # Protected: building + area CRUD (week 3).
│   │   ├── bids.ts             # Protected: bid CRUD + /calculate + side-by-side (week 4 + 5).
│   │   ├── bid-templates.ts    # Protected: bid template CRUD (week 5).
│   │   ├── app.ts              # /app HTML page (sign-in / dashboard).
│   │   ├── app-bids.ts         # /app/bids (list with filters)
│   │   ├── app-bids-new.ts     # /app/bids/new (bid builder with live preview)
│   │   ├── app-bid-detail.ts   # /app/bids/:id (view + duplicate + delete)
│   │   ├── app-profiles.ts     # /app/profiles (list + inline create + edit)
│   │   ├── app-customers.ts    # /app/customers (list + inline create)
│   │   └── app-buildings.ts    # /app/buildings (list + inline create)
│   └── __tests__/              # Vitest suites: health, auth, api surface.
├── migrations/
│   ├── 0000_sour_alex_wilder.sql    # Initial schema.
│   ├── 0001_fat_saracen.sql         # Adds org_id to buildings.
│   └── 0002_brave_peter_quill.sql   # Adds sqft to bid_line_items.
├── wrangler.toml         # Worker + D1 binding config.
├── drizzle.config.ts     # Drizzle Kit config.
├── .dev.vars.example     # Template for local dev secrets.
├── package.json
├── tsconfig.json         # Strict TS, noUncheckedIndexedAccess.
├── .gitignore
├── AGENTS.md             # ← you are here
└── README.md             # Setup, run, deploy.
```

## Common tasks

### Add a new entity

1. Add the table to `src/db/schema.ts` (Drizzle SQLite syntax).
2. Add an index for any field you query on. Hot paths:
   - `(org_id, status)` for any list
   - `(org_id, created_at)` for time-ordered lists
3. Add the type to `src/db/client.ts` if you need a new module.
4. Run `pnpm db:generate` to create the migration SQL.
5. Apply locally: `pnpm db:migrate:local`.
6. Apply prod: `pnpm db:migrate:prod` (only after deploy).

### Add a new route

1. Create `src/routes/<name>.ts`. Export a `Hono<{ Bindings: Env }>` instance.
2. Wire it in `src/index.ts` with `app.route('/api/<name>', <name>)`.
3. Test locally: `pnpm dev` → `curl http://localhost:8787/api/<name>`.

### Change the schema

1. Edit `src/db/schema.ts`.
2. `pnpm db:generate` → review the SQL in `migrations/`.
3. Apply locally. Run `pnpm dev` and verify.
4. Commit both the schema and the generated SQL.

## Boundaries

- The marketing site (CSS/HTML) lives in `../marketing/`, not here. Don't mix.
- The brand spec / design system lives in `../marketing/spec.md`, not here.
- The dashboard card **illustration language** (glassmorphic vs paper) lives in `../docs/ILLUSTRATION_LANGUAGE.md`. Read it before generating any new `illus-*.png` — locked-in by user 2026-08-09, do not freelance.
- The canonical product scope lives in `../docs/PRODUCT.md`, not here. If you need to change scope, edit PRODUCT.md, not the code.
- the authoring agent work goes elsewhere (`~/clients/`). This project is TidySuite.

## Out of scope (v0.7 — week 6 + polish done)

**Done (week 6):**
- [x] PDF generation: `POST /api/bids/:id/pdf` (pdf-lib) + R2 storage + `GET /api/bids/:id/pdf` stream
- [x] R2 bucket `tidy-assets` (binding `TIDY_ASSETS`) for PDF storage
- [x] Branded PDF template (cover, summary, line items, terms)
- [x] 5 PDF unit tests

**Done (week 6 polish):**
- [x] `visits_per_month` on `bids` (default 1, one-time)
- [x] `cover_subtitle` on `bids` (optional PDF cover subtitle)
- [x] Share links: `POST /api/bids/:id/share`, `GET /api/bids/:id/share`, `DELETE /api/bids/:id/share/:tokenId`
- [x] Public `GET /share/:token` (no auth, 30-day default expiry, revocable)
- [x] View tracking: first view auto-bumps bid to `viewed`, per-token viewCount + lastViewedAt
- [x] ESLint config (flat config, typescript-eslint)
- [x] 6 migrations applied (0000–0005)

**Done (v0.7 deferred-item polish — inline edit + multi-org + wrangler 4):**
- [x] Quick edit panel on /app/bids/:id for drafts (title, coverSubtitle, visitsPerMonth)
- [x] Multi-org switching via `tidy_active_org` cookie (HTTP-only, 1-year expiry)
- [x] `POST /api/orgs/switch` endpoint with membership verification
- [x] Org switcher dropdown in topbar on every /app page
- [x] All /app pages now use cookie-driven active org (not first org)
- [x] Wrangler upgraded from 3.114 to 4.120 (compatibility_date warning gone)

**Deferred:**
- User invites (multi-org exists; invite flow doesn't yet)
- Magic link / password reset / email verification
- React + Vite migration (the UI is server-rendered HTML + progressive enhancement; revisit in week 11)
- Bid lifecycle: send, view tracking, won/lost, follow-up cron (week 7)
- CRM: prospect pipeline + customer conversion (week 8)
- Invoicing + Stripe (week 9)
- Customer self-service + pay-by-link (week 10)
- Marketing site rebuild (week 11)
- Polish, design pass, mobile QA, internal beta (week 12)

## Phasing reminder

See `../docs/PRODUCT.md` §8 for the week-by-week plan. Week 6 is PDF generation + share links. Week 7 is the bid lifecycle (send, view tracking, won/lost, follow-up cron).
