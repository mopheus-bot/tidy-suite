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
- The canonical product scope lives in `../docs/PRODUCT.md`, not here. If you need to change scope, edit PRODUCT.md, not the code.
- the authoring agent work goes elsewhere (`~/clients/`). This project is TidySuite.

## Out of scope (v0.5 — week 5 done)

**Done (week 5):**
- [x] Bid editing: PATCH /api/bids/:id (title, building, profile, areas — recalculates)
- [x] Bid duplication: POST /api/bids/:id/duplicate
- [x] Bid templates: /api/bid-templates CRUD
- [x] Side-by-side calculate: `POST /api/bids/calculate` with `profileIds[]`
- [x] sqft denormalized on `bid_line_items`
- [x] Server-rendered UI for /app/bids, /app/bids/new, /app/bids/:id, /app/profiles, /app/customers, /app/buildings
- [x] Live preview in the bid builder (debounced fetch)

**Deferred:**
- User invites + multi-org switching via cookie
- Magic link / password reset / email verification
- React + Vite migration (the UI is server-rendered HTML + progressive enhancement; revisit in week 11)
- PDF generation (week 6)
- Bid lifecycle: send, view tracking, won/lost, follow-up cron (week 7)
- CRM: prospect pipeline + customer conversion (week 8)
- Invoicing + Stripe (week 9)
- Customer self-service + pay-by-link (week 10)
- Marketing site rebuild (week 11)
- Polish, design pass, mobile QA, internal beta (week 12)
- ESLint config (pre-existing repo issue — no eslint.config.js)

## Phasing reminder

See `../docs/PRODUCT.md` §8 for the week-by-week plan. Week 5 (now) is bid lifecycle (edit, duplicate, templates, side-by-side) + the bid-builder UI. Week 6 is PDF generation.
