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
9. **NO internal jargon on public-facing copy** — anything generated on the marketing site (`app/public/*.html`) must follow the voice in `../docs/BRAND-VOICE.md`. No internal service names (Resend, HubSpot, Stripe, Apollo), no code field names (`usageEvents`, `trialEndsAt`), no "the conversion engine" / "auto-ping" / "deal stage" / "funnel". Read the voice doc before writing any public copy.

## Pricing context

The pricing surface lives in two places: the marketing page
(`app/public/pricing.html`) and the canonical design doc
(`../docs/PRICING-V2.md`). Tier limits and the metering model are
captured in **`../docs/PRICING-DECISION-LOG.md`** (created 2026-08-11).

**v2 pricing model locked 2026-08-11. Session closed 2026-08-11
07:30 EDT.** Three open decisions resolved + full propagation shipped:

- AI drafting: locked to Pro and Corporate only, tied to bid count
  (Pro=75, Corporate=500). No per-month cap number published.
- E-sign: **DocuSeal** is the v1 e-sign provider (wired up
  2026-08-12 per `../docs/DOCUSEAL.md`). 1 envelope per signed bid
  on every tier, no per-envelope fee. The DocuSign path in
  `../docs/DESIGN.md` §20 is fully removed as of 2026-08-13 — the
  comparison section on `pricing.html` is still "TidySuite vs
  DocuSign" (fair pricing comparison), but the underlying
  provider is DocuSeal, not DocuSign. Native e-sign remains the
  v2 plan. See `../docs/PRICING-DECISION-LOG.md` §1a and
  `../docs/DOCUSEAL.md`.
- Recurring contracts: capped per tier (Solo 1 / Pro 50 / Business
  250 / Corporate 1,000+ with "on request" disclaimer).

**Before touching pricing copy, code, or limits:**

1. Read `../docs/PRICING-DECISION-LOG.md` first — the status header
   and §1 "Known gaps" tell you what's resolved and what's deferred.
2. Read `../docs/PRICING-V2.md` for the canonical rationale + tier
   tables. The Corporate "+" floor rule is documented in §"Decisions
   locked" and in `PRICING-DECISION-LOG.md` §2a.
3. Cross-check the marketing page tier cards, the comparison table,
   the "Why these prices" section, the "TidySuite e-sign vs DocuSign"
   section, AND the FAQ — they all need to stay in sync. FAQ drift
   is the most common bug.
4. Read `../docs/LLM-SHIFT-PLAN.md` §"Tier-based metering (v2 —
   revised 2026-08-11)" for the LLM metering model. The cap is the
   tier's bid count, not a separate monthly allowance.
5. Read `../docs/DESIGN.md` §6.1 (canonical tier table) and §20
   header (DocuSeal v1, native e-sign v2 plan — DocuSign removed
   2026-08-13).
6. **Money in cents, never floats.** Tier prices and Stripe price
   IDs are the canonical source; the marketing page reads from
   them at build/deploy time when possible.

**Known follow-ups (do not block current state):**

- **Native e-sign UI on the share page** (sign form + POST /sign
  endpoint + `bid_signatures` table migration). Deferred to v2
  follow-up per user direction 2026-08-11 07:20. See
  `PRICING-DECISION-LOG.md` §1a.
- **Recurring-contracts cap enforcement.** The cap is a marketing
  policy until the contracts feature ships (v2 M1, "the closed
  loop"). Add `enforceContractCap(orgId)` when the
  `POST /api/contracts` route lands. See `PRICING-DECISION-LOG.md`
  §1b.
- **Specialized Scaled Pricing model for Corporate.** On the v2
  roadmap. When it ships, the "+" floors stay as base entitlement;
  the scaled model kicks in for orgs blowing well above the floor.
  See `PRICING-DECISION-LOG.md` §2a.

## Deploy

Live at `https://tidyhq.app` (apex) + `https://www.tidyhq.app` (subdomain, 301s to apex). The `tidy.tidyhq.app` domain is fully retired — DNS records removed, worker routes cleared, no CNAMEs in the `tidyhq.app` zone match `tidy`. **Never re-add it.** Future hostnames must go through the same setup flow (CF zone → add to worker via `wrangler deploy --domains` → add DNS records).

**Wrangler multi-domain caveat (locked 2026-08-10):** the `routes = []` array in `wrangler.toml` with `custom_domain: true` only binds ONE custom domain per deploy. The second domain (e.g. `www.`) silently fails to attach (Worker returns HTTP 530 on the missing hostname). To bind multiple custom domains, use the `--domains` flag passed once per name:

```
pnpm exec wrangler deploy --domains tidyhq.app --domains www.tidyhq.app
```

A plain `pnpm deploy` (which reads `wrangler.toml`) will lose the `www.` binding on every run. If the apex or www 530s after a deploy, the fix is to re-run with `--domains` (or both, if both were lost). Verified live 2026-08-10.

**Email (locked 2026-08-10):** the multi-tenant architecture is Path 0 (Tidy brand, `Tidy <hello@tidyhq.app>` as `RESEND_FROM`) / Path 1 (per-org `emailFrom`, set in `/app/org-settings`) / Path 2 (Tidy subdomain via `TIDY_MAIL_DOMAIN` env, code-ready but apex not acquired) / Path 3 (operator's own domain, white-glove). CF Email Routing on `tidyhq.app` is enabled; catch-all `*@tidyhq.app` → `tidy-test-account@proton.me`. MX records (route1/2/3.mx.cloudflare.net) + DKIM (`cf2024-1._domainkey`) + SPF (`include:_spf.mx.cloudflare.net include:_spf.resend.com`) + Resend DKIM (`resend._domainkey`) are all in the zone. See `../docs/DESIGN.md` §6.4 for the full tier table and §10a.6 for the path detail.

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

## Email architecture (locked in 2026-08-10, user said "user-specific environment")

Full plan in `docs/DESIGN.md` §10a. Three paths on a spectrum:

- **Path 1 (shipped 2026-08-10)** — polished manual. Owner adds a domain in /app/org-settings, Tidy POSTs to Resend, shows DNS records as copy-paste blocks, auto-polls every 30s for verification, auto-fills the FROM when status='verified'. Includes a "Test send" button so the operator can verify the FROM works in their inbox before relying on it. "Use the shared sender" one-click fallback. Implementation: `lib/email.ts` (domain helpers), `routes/orgs.ts` (CRUD + test-email), `routes/app-org-settings.ts` (UI).
- **Path 2 (shipped 2026-08-10, code domain-agnostic)** — Tidy-owned subdomain. When `TIDY_MAIL_DOMAIN` env is set, the /app/org-settings page shows a "Use a `tidy.app` address" card. Operator picks a slug (3-32 chars, lowercase + digits + hyphens, no reserved words), Tidy auto-derives `{Org Name} <hello@{slug}.{TIDY_MAIL_DOMAIN}>`. Zero DNS, zero Resend setup on the operator's side. Implementation: `lib/mail-slug.ts` (validation + resolver), `routes/orgs.ts` (PATCH accepts `mailSlug`, GET /mail-slug/check for live validation), `routes/app-org-settings.ts` (UI). Schema: `organizations.mail_slug` + partial unique index (migration 0016). The **apex domain Tidy owns is not yet decided** — the env var is, the code is. When TidySuite buys the apex + sets up wildcard DKIM in Resend, the code lights up for every operator.
- **Path 3 (shipped 2026-08-10)** — per-tenant Cloudflare API. Operator grants a scoped CF API token (`Zone:DNS:Edit` for one zone), Tidy auto-adds the Resend records, polls for verification, flips the FROM. Zero operator DNS work. The token is **AES-GCM encrypted at rest** in `organizations.cfApiTokenEncrypted` (key from env `TIDY_TENANT_SECRET_ENCRYPTION_KEY`); decrypted only inside `lib/tenant-cf-setup.ts` at the moment of the API call, never logged. Recommended scope: `Zone:DNS:Edit` for one zone (NOT account-wide). Implementation: `lib/cloudflare.ts` (typed CF API client + Resend→CF record mapper), `lib/tenant-crypto.ts` (AES-GCM wrapper), `lib/tenant-cf-setup.ts` (orchestrator), `routes/orgs.ts` (4 endpoints: GET status, POST connect, DELETE disconnect, POST resync), `routes/app-org-settings.ts` (Path 3 card with connect form + connected state + auto-poll). Schema: `organizations.cf_api_token_encrypted` + `organizations.cf_account_id` + `organizations.cf_zone_id` (migration 0017). The card only renders when `TIDY_TENANT_SECRET_ENCRYPTION_KEY` is set — when unset, it shows a single-line "disabled on this environment" notice.

- **FROM address** — **per-org, owner-configurable**. Each org stores its own `emailFrom` on `organizations.emailFrom` (format: `"Name <email@domain>"` or `"email@domain"`). The route layer reads it first; falls back to `env.RESEND_FROM` when null. Owner-only edit via `PATCH /api/orgs/:id` and `/app/org-settings`. **The org owner is responsible for verifying their sending domain in Resend** (resend.com/domains) before the field actually works — unverified domains make Resend reject the send with a 422, and the re-engage route surfaces that error to the operator.
- **BCC address** — per-user via `users.forwardingEmail` (set on `/app/profile`, edited via `PATCH /api/me`). The re-engage flow BCCs the operator so they have a record in their main inbox. If `forwardingEmail` is null, the email is sent without a BCC and the UI nudges the operator to set one.
- **Why per-user BCC and not per-org** — the operator's main inbox is theirs regardless of which org they're currently viewing. They might own two orgs (a janitorial company + a commercial-cleaning LLC) and want every re-engage from either org to land in the same personal inbox. The per-user field captures that.
- **Why per-org FROM and not per-user** — the FROM represents "who is this email from" — i.e. the business entity sending. The operator might work for a business; the business is the sender, not the individual operator. Per-org matches the customer's mental model and the way Resend's domain verification works.
- **When you add a new "Tidy sends an email" feature** (e.g. `bid_sent`, `invoice_sent`) — wire it the same way: read `c.get('org')` (or look up the org row), pass `from: org.emailFrom` and `bcc: [user.forwardingEmail]` to `sendEmail()`. The pattern is in `routes/lost-bids-api.ts`; copy from there. The `sendEmail()` helper in `lib/email.ts` already accepts a per-call `from` override (overrides env.RESEND_FROM); the route just has to plumb it through.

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
