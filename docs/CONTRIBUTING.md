# Contributing to TidySuite

TidySuite is a multi-tenant SaaS for commercial cleaning companies. The backend is Hono running on Cloudflare
Workers, with D1 (SQLite at the edge) accessed through Drizzle ORM and better-auth for authentication. A
separate native iOS app covers field scanning.

This guide is the operating manual for changing the backend. It is deliberately specific: exact file paths,
exact patterns, and the reasoning behind the rules that are not obvious from the code. If a rule here and the
code disagree, the code is the bug. Decisions that shaped the codebase — including the ones that were
reversed, and why — are recorded in `docs/DECISIONS.md`.

## Stack

The stack is locked. Deviating from it requires explicit sign-off before you start, not after.

| Layer | Choice | Used for |
|---|---|---|
| Runtime | Cloudflare Workers (isolates, edge-native)| Everything that serves a request |
| Framework | Hono | Routing, middleware, the Worker entry point |
| Language | TypeScript, strict mode | All application and library code |
| Database | Cloudflare D1 (SQLite at the edge) via Drizzle ORM | All persistent state |
| File storage | Cloudflare R2 | Logos, PDF assets, job and scan photos |
| Auth | better-auth | Users, sessions, OAuth, MFA |
| Email | Resend | Outbound operator and customer email |
| Payments | Stripe | Checkout, subscriptions, metered seat overage |
| PDF | HTML in the Worker + the browser's print dialog | Proposals, invoices, contracts |
| Tests | Vitest | Unit, source-read, and integration suites |
| CI | GitHub Actions | Typecheck, lint, and test on every pull request |

Two consequences of the runtime choice shape everything else: the UI is server-rendered HTML with progressive
enhancement (a React + Vite migration is deferred and is not to be started without sign-off), and Workers
disallow `WebAssembly.instantiate` at runtime, so no library that JIT-compiles WebAssembly may sit in the
production request path.

- **PDF:**HTML is the production renderer. `app/src/lib/pdf-html.ts` builds a self-contained HTML page that
  the browser turns into a PDF through its own print dialog, so the Worker never touches a PDF library. The
  approved React-PDF design work — 33 proposal, invoice and contract variants — is preserved in
  `app/src/lib/pdf-archive.tsx` as the offline design archive, runnable with
  `pnpm exec tsx scripts/render-all.mjs` for design review and never in the production request path. The two
  must stay in lockstep: if you change the design, change the HTML renderer to match.

- **PDF:**HTML is the production renderer. `app/src/lib/pdf-html.ts` builds a self-contained HTML page that
  the browser turns into a PDF through its own print dialog, so the Worker never touches a PDF library. The
  approved React-PDF design work — 33 proposal, invoice and contract variants — is preserved in
  `app/src/lib/pdf-archive.tsx` as the offline design archive, runnable with
  `pnpm exec tsx scripts/render-all.mjs` for design review and never in the production request path. The two
  must stay in lockstep: if you change the design, change the HTML renderer to match.

- **PDF:**HTML is the production renderer. `app/src/lib/pdf-html.ts` builds a self-contained HTML page that
  the browser turns into a PDF through its own print dialog, so the Worker never touches a PDF library. The
  approved React-PDF design work — 33 proposal, invoice and contract variants — is preserved in
  `app/src/lib/pdf-archive.tsx` as the offline design archive, runnable with
  `pnpm exec tsx scripts/render-all.mjs` for design review and never in the production request path. The two
  must stay in lockstep: if you change the design, change the HTML renderer to match.

- **PDF:**HTML is the production renderer. `app/src/lib/pdf-html.ts` builds a self-contained HTML page that
  the browser turns into a PDF through its own print dialog, so the Worker never touches a PDF library. The
  approved React-PDF design work — 33 proposal, invoice and contract variants — is preserved in
  `app/src/lib/pdf-archive.tsx` as the offline design archive, runnable with
  `pnpm exec tsx scripts/render-all.mjs` for design review and never in the production request path. The two
  must stay in lockstep: if you change the design, change the HTML renderer to match.

## Getting started

Prerequisites: Node.js 20+, pnpm 11+, and the Wrangler CLI (installed with the dependencies).

```bash
cd app/ pnpm install cp .dev.vars.example .dev.vars   # edit only if you need OAuth pnpm dev
```

`pnpm dev` runs `wrangler dev`, which spins up a local Worker with a local D1 SQLite database under
`.wrangler/state/`. Smoke test from a second terminal:

```bash
curl http://localhost:8787/api/health   # → { "status": "ok", "checks": { "db": "ok" } } curl
http://localhost:8787/api/ping     # → { "pong": true, "ts": ... }
```

First-time D1 setup:

```bash
pnpm wrangler login pnpm wrangler d1 create tidy-prod   # copy database_id into wrangler.toml pnpm db:generate
pnpm db:bootstrap:local pnpm dev
```

`db:bootstrap:local` builds the local database from the journal. Use it
for a fresh clone; `db:migrate:local` is the runner for a database that
already exists and cannot build one from empty — the reason is in
[`MIGRATIONS.md`](./MIGRATIONS.md).

Common commands: `pnpm dev` (local Workers + D1), `pnpm typecheck` (`tsc --noEmit`), `pnpm lint`, `pnpm
lint:queries` (the raw-query CI guard), `pnpm format` (Prettier), `pnpm test` (the query guard, then `vitest
run`), `pnpm test:watch`, `pnpm db:generate` (Drizzle generates the SQL migration from the schema), `pnpm
db:bootstrap:local` (build the local database from the journal), `pnpm
db:migrate:local` and `pnpm db:migrate:prod` (apply migrations through the idempotent runner), `pnpm
db:migrate:local:wrangler` and `pnpm db:migrate:prod:wrangler` (raw wrangler — escape hatches only), `pnpm
db:studio`, `pnpm deploy`, `pnpm deploy:staging`.

`pnpm deploy` must bind every hostname explicitly: `wrangler deploy --domains tidyhq.app --domains
www.tidyhq.app`. The `routes = ` array in `wrangler.toml` with `custom_domain: true` binds only ONE custom
domain per deploy; the second silently fails to attach and the Worker returns HTTP 530 on the missing
hostname. A plain deploy that reads `wrangler.toml` loses the `www.` binding on every run.

## Project layout

| Path | Responsibility |
|---|---|
| `app/src/index.ts` | Hono app entry. Wires middleware and routes |
| `app/src/lib/` | Shared libraries: auth, page shell, pricing, email, dashboards |
| `app/src/lib/auth.ts` | better-auth instance factory (per-request) |
| `app/src/lib/auth-middleware.ts` | `requireAuth`, the `Tier` union, `TIER_RANK`, `hasTierAtLeast`|
| `app/src/lib/upgrade-stub.ts` | `renderUpgradeStub` — the tier-gate page stub|
| `app/src/lib/org-features.ts` | The per-organisation feature-flag module |
| `app/src/lib/page.ts` | Shared CSS + `renderShell` for every `/app/*` HTML page, plus the topbar|
| `app/src/lib/email.ts` | `sendEmail` and the domain helpers|
| `app/src/lib/mail-slug.ts` | Subdomain slug validation and resolution |
| `app/src/lib/cloudflare.ts` | Typed Cloudflare API client and the Resend-to-Cloudflare record mapper |
| `app/src/lib/tenant-crypto.ts` | AES-GCM wrapper for tenant credentials |
| `app/src/lib/tenant-cf-setup.ts` | The per-tenant DNS setup orchestrator |
| `app/src/lib/pdf-html.ts` | The production PDF renderer (HTML) |
| `app/src/lib/pdf-archive.tsx` | The approved design archive — offline, not in the request path |
| `app/src/lib/dashboard-widgets.ts` / `dashboard-render.ts` | Widget fetchers / widget renderers |
| `app/src/lib/bidding/calculator.ts` | The pure bidding calculator |
| `app/src/db/client.ts` | Drizzle D1 client factory |
| `app/src/db/schema.ts` | All entities plus the auth tables — the schema source of truth |
| `app/src/routes/` | HTTP route modules; `app-*.ts` render HTML, everything else is JSON |
| `app/src/__tests__/` and `app/src/lib/__tests__/` | Vitest suites |
| `app/migrations/` | Migration SQL plus the hand-managed journal |
| `app/migrations/meta/_journal.json` | The canonical index of applied migrations |
| `app/scripts/` | CI guards, the migration runner, verification scripts |
| `app/wrangler.toml` | Worker, D1, and R2 bindings |
| `docs/` | Product spec, design docs, pricing docs, decision log |

## Working rules

1. **No `next build` while `wrangler dev` is up**— they conflict on `.next/` and `.wrangler/`. If you need to
   build, kill `wrangler dev` first.
2. **No `any`**— strict mode is on. Use `unknown` and narrow.
3. **No money in floats**— all money is integer cents. Always.
4. **No timestamps in DATETIME**— D1 SQLite has no native datetime. Use
   `integer('foo').notNull.default(sql\`(unixepoch * 1000)\`)` (unix epoch ms).
5. **No client-side React**— the UI is server-rendered HTML with progressive enhancement.
6. **No committing `.dev.vars`**— it is git-ignored. Use `.dev.vars.example` for the shape.
7. **No large pull requests**— one feature per pull request. Land small, land often.
8. **No brand drift**— TidySuite has its own brand and is the brand. Do not introduce marks belonging to any
   other product or organisation.
9. **No internal jargon on public-facing copy**— anything generated for the marketing site
   (`app/public/*.html`) must follow the voice in `docs/BRAND-VOICE.md`: no internal service names (Resend,
   HubSpot, Stripe, Apollo), no code field names (`usageEvents`, `trialEndsAt`), no "the conversion engine" /
   "auto-ping" / "deal stage" / "funnel".
10. **No raw card data anywhere in app code.**The PCI-compliant payment path is fixed: Stripe Checkout
    (hosted page) for customer payments, Checkout subscription mode for tier upgrades, and metered
    `usage_records` for overage; the card is collected by `checkout.stripe.com` directly, so the Worker never
    sees a PAN. Enforced by `app/scripts/pci-guard.mjs`, which fails CI and the git pre-commit hook if any
    production source adds an `<input>` named `cardNumber` / `cvc` / `expiry` / `pan`, POSTs directly to
 `//charges` / `//payment_methods` / `//tokens` / `//sources`, or calls `stripe.charges.create` /
    `stripe.paymentIntents.create` / `stripe.tokens.create`. The guard runs on `pnpm pretest` + `predeploy` +
    `postinstall` + the git hook. Need to process a card for some reason? Use Stripe Checkout / Setup Intents
    / Elements — never bypass the guard.
11. **No `subRouter.post/get/...` AFTER `parentRouter.route('/', sub)`.**Hono's `route` is a **snapshot
    binding**, not a reference, so any handler registered after the `route` call is invisible at runtime —
    and the failure mode is HTTP 500 with body `{"error":"internal_server_error","message":"Responses may only
    be constructed with status codes in the range 200 to 599, inclusive."}`, not a 404. Register all sub-
    router handlers FIRST, then call `parentRouter.route` as the LAST line before `export default
    parentRouter`. This is a silent runtime bug that passes TypeScript checks. Locked by
    `app/src/__tests__/billing-route-composition.test.ts`.
12. **No `backdrop-filter` on a stacking-context ancestor of a positioned child popup.**Safari compositing-
    layer trap: such an ancestor (also `transform`, `filter`, `perspective`, `contain: paint/strict/content`,
    `will-change: transform/filter`, `isolation: isolate`) creates a compositing layer that traps ALL
    positioned descendants — `position: absolute` AND `position: fixed` — so they are painted relative to the
    ancestor, not the viewport. The fix is ALWAYS at the ancestor: move the `backdrop-filter` to a `::before`
    pseudo-element (`background: rgba(...); backdrop-filter: blur(8px); z-index: -1; pointer-events: none;`).
    The pseudo is a child, not an ancestor of the popup, so the containing-block walk finds no `backdrop-
    filter` ancestor. The rendered topbar carries two classes, so every selector that sets it has to be
    stripped. See `docs/DECISIONS.md` for the incident history.
13. **No libraries that require runtime WebAssembly code generation in the production request path.**Workers
    block `WebAssembly.instantiate` at runtime with `Aborted(CompileError: WebAssembly.instantiate: Wasm
    code generation disallowed by embedder)`, so any library that JIT-compiles WASM at runtime is silently
    broken in the Worker. Before adding any dependency to `app/package.json` `dependencies`, grep the package
    source for `WebAssembly.instantiate` / `WebAssembly.compile` / `new WebAssembly.Module`; if those calls
    exist in the runtime path, the library cannot be used. The allow-list: a pure-JS library; a library that
    ships a pre-compiled `.wasm` file you bundle via `[[rules]]` in `wrangler.toml` with `type =
    "CompiledWASM"` (compile at build time, instantiate at runtime — this IS allowed); running the renderer
    off-Worker; or returning HTML from the Worker and using the browser's print-to-PDF.
14. **Redirects must preserve the operator's explicit query parameters.**When a 301 redirect adds a default
    parameter (for example `?view=day`), it may only add it when the original URL does not already carry one;
    blindly appending produces `?view=week&view=day`, and the browser uses the last value, silently overriding
    the operator's choice. Use the URL API to set the parameter only when it is missing. The `mergeQueryParam`
    helper in `app/src/index.ts` factors the pattern.
15. **Hover popups close on explicit intent only.**The navigation popup closes on Escape, a pointer press
    outside the topbar, focus moving outside the wrap and the popup, or hovering a different parent tab —
    never on `mouseleave` from the open surface. This matches the Radix / Headless UI / Reach UI pattern.
    State-change animations are paint-only (`opacity`); a `transform`-based animation causes a layout reflow
    that breaks `:has` re-evaluation and produces "hover state lost" flicker.
16. **Two-factor authentication is required at the top tier.**The MFA check returns true for the top tier;
    the global MFA middleware is applied to every `/api/*` route, and the page-level middleware in
    `app/src/routes/app.ts` redirects every `/app/*` page to the enrolment page until the signed-in user has
    enrolled. The one-time password lives on the user's phone, so there is no server-side bypass. The per-
    organisation `mfa_exempt` flag is the opt-out for special cases such as test accounts and enterprise
    contracts.

## Common tasks

### Add a new entity

1. Add the table to `app/src/db/schema.ts` (Drizzle SQLite syntax).
2. Add an index for any field you query on. Hot paths: `(org_id, status)` for any list, `(org_id, created_at)`
   for time-ordered lists.
3. Add the type to `app/src/db/client.ts` if you need a new module.
4. Create the migration: either run `pnpm db:generate` for a schema-driven change, or hand-write the `.sql`
   file. Read `docs/MIGRATIONS.md` first — the journal is hand-managed and the ALTER-only case has a mandatory
   header comment.
5. Apply locally: `pnpm db:migrate:local` (the idempotent runner — safe for any schema state; it reads the
   migration tracking table first and skips already-applied migrations). On a clone that has never had a
   database, run `pnpm db:bootstrap:local` first — the runner cannot build a database from empty.
6. Apply to production: `pnpm db:migrate:prod` (the same runner, `--remote`). The runner records into the
   tracking table after every successful apply, so the tracker stays in sync. Use `pnpm
   db:migrate:prod:wrangler` only as an escape hatch if the runner is broken.

### Add a new route

1. Create `app/src/routes/<name>.ts`. Export a `Hono<{ Bindings: Env }>` instance.
2. Wire it in `app/src/index.ts` with `app.route('/api/<name>', <name>)`. If the route is a sub-router,
   register all of its handlers before calling `parentRouter.route`.
3. Test locally: `pnpm dev`, then `curl http://localhost:8787/api/<name>`.
4. If the route serves an HTML page, follow the `app-*.ts` naming convention and check the route-to-file
   mapping below — some surfaces have both a list route and an Overview route, served by different files.

### Change the schema

1. Edit `app/src/db/schema.ts`.
2. Generate or hand-write the migration SQL and review it in `app/migrations/`.
3. Apply locally. Run `pnpm dev` and verify.
4. Commit both the schema and the SQL, and add the journal entry (see `docs/MIGRATIONS.md`).
5. If you widen a CHECK constraint, use the table-recreate recipe — SQLite cannot alter a CHECK constraint in
   place.

## Architecture patterns

### Tier gate

**What it is.**A feature reserved for a tier. The tier ladder and the rank table live in
`app/src/lib/auth-middleware.ts` (`Tier`, `TIER_RANK`, `hasTierAtLeast`).

**Why.**Tier gating is for **resources**, where the cap is a billing decision and the tier is the cap. There
is no per-organisation opt-in for a tiered feature.

**The shape.**Every tier-gated page renders through `renderUpgradeStub` from `app/src/lib/upgrade-stub.ts`
— a single cream card reading "X is a Y feature", a one-sentence pitch, and a "View plans" call to action
pointing at `/app/billing`. It takes `featureName` (title-cased), `requiredTier`, and `pitch`. The route layer
still calls `requireTier`, so a direct POST cannot bypass the gate.

**Two traps.**The page's sub-app middleware must set `c.set('user', ...)` from the session **before**the
tier check — `c.get('user')` returns `null` if nobody set it, and a tier check against a `null` user returns a
302 to `/`, sending the operator to the marketing site instead of explaining anything. And when you add a
tier-gated page, run the audit: grep for `if (!hasTierAtLeast(tier, '...'))` and confirm every hit renders
through `renderUpgradeStub`.

### Per-organisation required flag

**What it is.**A strict-policy feature that an organisation can require of its own crew. The flags live as
booleans in the `organizations.features` JSON column, defaulting to `false` — available but not required.

**Why.**This is the counterpart to tier gating, and the distinction is the whole design: tier gating is for
resources (a billing decision), the per-organisation flag is for features (a UX choice the operator makes
about their own crew).

**The shape.**`app/src/lib/org-features.ts` is the canonical module: `OrgFeatures`, `validateOrgFeatures`
(strips unknown keys, rejects non-boolean values), `safeParseOrgFeatures` (handles both the string and the
JSON-mode shapes), `getOrgFeatures(db, orgId)`, and `isMfaExempt(features)`. The owner or admin flips the
toggle on the team settings page; the route layer reads the toggle and enforces accordingly. Adding a flag
means three things and no schema migration: add the key to `KNOWN_KEYS`, add the route-layer check, and add
the toggle to the team settings page. **Out of scope for this pattern:**tier-gated features and resource caps
(the tier is the gate), and the two-factor gate (a security control on the natural tier, with `mfa_exempt` as
its own per-organisation opt-out).

### Show-but-greyed-out

**What it is.**A gated feature is rendered greyed out and opaque rather than hidden. The cursor changes to
"not-allowed" on hover and a click opens an upgrade modal.

**Why.**Lower tiers see what they are missing, so the toggle exists and the price to enable it is the upsell;
hiding it entirely leaves a user wondering whether the product does that at all. One UI for every tier means
less code, less maintenance, and less confusion.

**The shape.**The page render checks the organisation's effective tier. At Business or above, the full UI
renders. Below that, the same UI renders with `data-locked="true"` and the greyed-out classes, and the toggle
stays in the DOM with `pointer-events: none`. The upgrade modal links to `/app/billing?from=<feature>` with a
deep link back after the upgrade. The route layer is the only thing that enforces the gate — the greyed-out
state is the friendly surface, the route check is the secure one.

### Multi-tenant email

**What it is.**Three paths for an organisation to send from its own domain, all shipped.

**Why.**Operators differ in how much help they want: some will never touch DNS, some have staff who will,
some do not care whose domain the message comes from.

**The shape.**
- **Path 1 — manual.**The owner adds a domain in `/app/org-settings`; Tidy posts to Resend, shows the DNS
  records as copy-paste blocks, polls every 30 seconds for verification, and auto-fills the FROM address once
  the status is `verified`. There is a "Test send" button and a one-click fallback to the shared sender.
- **Path 2 — Tidy-owned subdomain.**When `TIDY_MAIL_DOMAIN` is set, the operator picks a slug (3–32
  characters, lowercase + digits + hyphens, no reserved words) and Tidy derives `{Org Name}
  <hello@{slug}.{TIDY_MAIL_DOMAIN}>`. Zero DNS for the operator. Schema: `organizations.mail_slug` plus a
  partial unique index.
- **Path 3 — per-tenant Cloudflare API.**The operator grants a scoped Cloudflare API token (`Zone:DNS:Edit`
  for one zone, NOT account-wide); Tidy adds the Resend records, polls, and flips the FROM. The token is AES-
  GCM encrypted at rest in `organizations.cfApiTokenEncrypted`, keyed by `TIDY_TENANT_SECRET_ENCRYPTION_KEY`,
  and decrypted only inside `app/src/lib/tenant-cf-setup.ts` at the moment of the API call, never logged. The
  card renders only when that environment variable is set.

Implementation lives in `app/src/lib/email.ts`, `app/src/lib/mail-slug.ts`, `app/src/lib/cloudflare.ts`,
`app/src/lib/tenant-crypto.ts`, `app/src/lib/tenant-cf-setup.ts`, `app/src/routes/orgs.ts`, and
`app/src/routes/app-org-settings.ts`.

**FROM and BCC.**The FROM address is per-organisation (`organizations.emailFrom`, owner-configurable, falling
back to `env.RESEND_FROM`) because it represents the business entity sending, and that matches how Resend's
domain verification works. The BCC address is per-user (`users.forwardingEmail`) because the operator's inbox
is theirs regardless of which organisation they are viewing. When you add a "Tidy sends an email" feature,
read `c.get('org')` (or look up the org row), pass `from: org.emailFrom` and `bcc: [user.forwardingEmail]` to
`sendEmail`, and copy the pattern from `app/src/routes/lost-bids-api.ts`.

### Route and file naming

**What it is.**Several surfaces have both a "list" route and an "Overview" route, served by different files
whose names do not match the URL paths.

**Why.**The file-name signal — with or without the `-overview` suffix — is too easy to miss in autocomplete,
so the URL pattern is the reliable disambiguator. A polish pass once edited the wrong pair of files and had to
be reverted.

**The shape.**`/app/prospects` is `app-prospects-overview.ts` and `/app/prospects/list` is
`app-prospects.ts`; `/app/customers` is `app-customers-overview.ts` and `/app/customers/list` is
`app-customers.ts`; `/app/team` is `app-team-overview.ts`. Before editing a route handler, grep
`app/src/index.ts` for the `app.route(...)` line to confirm which file serves the URL.

### Overview-card pattern

**What it is.**A parent `.cream-card` containing N `.cream-card-sm` children. It is used on four pages and no
others: the Prospects Overview, the Customers Overview, the Team Overview, and the crews page.

**Why.**It groups a page's sections into one visual card. It is scoped tightly because applying it more
widely produced a design the maintainer did not want. Do not add it to any other page without explicit
sign-off.

### Service provider authentication

**What it is.**Service providers have their own authentication context — their own cookie, session table,
middleware, and routes at `/api/sp` — separate from better-auth.

**Why.**Providers are not users. They have a different lifecycle, deactivation model, and retention policy;
forcing them into the user model would give them either organisation-wide read access through a fake viewer
role, or a parallel auth system anyway.

**The shape.**`app/src/lib/service-provider-auth.ts`, `app/src/lib/auth-sp-middleware.ts`,
`app/src/routes/sp.ts`. Passwords use PBKDF2-SHA256 at 100,000 iterations — the Workers runtime cap, which
rejects 600,000 with "Pbkdf2 failed: iteration counts above 100000 are not supported" — and the encoded string
is self-describing (`pbkdf2$N$salt$hash`) so a future iteration bump does not invalidate existing hashes. The
session cookie is `HttpOnly; Secure; SameSite=Lax; Path=/` and is mutually exclusive with the user session
cookie.

## Boundaries

- **The marketing site is not the app.**The static marketing pages live in `app/public/*.html` and are served
  as Workers Assets. Do not mix application code into them, and keep their copy to `docs/BRAND-VOICE.md`.
- **The brand spec and design system are not defined in this app.**Do not freelance a new visual language
  here.
- **The dashboard card illustration language**is defined in `docs/ILLUSTRATION_LANGUAGE.md`. Read it before
  generating any new `illus-*.png`.
- **Product scope lives in `docs/PRODUCT.md`, not in the code.**If you need to change scope, edit that
  document, not the implementation.
- **Deferred, and not to be started without sign-off:**the React + Vite migration; customer self-service and
  pay-by-link; the native e-sign UI on the share page.
- **Deferred until its feature exists:**enforcement of the recurring-contracts cap — add
  `enforceContractCap(orgId)` when the contracts creation route lands.
- **Pricing changes are not copy edits.**The tier ladder, the seat caps, and the per-seat rate have to agree
  across the marketing page, the billing module, and the pricing calculator at the same time.

## Testing

Vitest is the only test runner. Suites live in `app/src/__tests__/`, `app/src/lib/__tests__/`, and
`app/src/routes/__tests__/`.

The dominant convention is the **source-read lock-in test**: read the source file as text and assert a
specific shape — a CSS rule, a registration order, a comment, a constant — rather than exercising runtime
behaviour. This is what pins the rules that TypeScript cannot see.

Conventions for a new test:

Name the file after the rule it pins, and organise the assertions into numbered sections (``, ``, …) so
  a failure points at the section.
- **Pin the invariant, not the mechanism.**Assert that the symptom is gone, not the mechanism used to address
  it — so a different fix still passes. A test that locks in a band-aid as the fix is worse than no test at
  all; one such file was deleted for exactly that reason.
- Every new `*Script` helper that emits client-side IIFEs must wrap its return in `<script>...</script>` and
  should add a source-read test that asserts the wrapper.
- A new organisation-scoped table needs an entry in the raw-query CI guard allowlist (`app/scripts/ci-guard-
  raw-queries.ts`); the guard catches raw delete and update calls on organisation-scoped tables.

The migration sanity test, `app/src/__tests__/migration-idempotency.test.ts`, runs against in-memory SQLite
and verifies that every migration in the journal has a matching `.sql` file; that every hand-written CREATE
TABLE / INDEX / TRIGGER carries an `IF NOT EXISTS` guard; that every ALTER-only migration carries the
canonical runner header; that `pnpm db:migrate:prod` invokes the idempotent runner rather than raw wrangler;
that the runner reads the migration tracking table at startup and skips migrations already recorded there; and
that the full set applies cleanly to a fresh database. It is skipped when the `sqlite3` binary is unavailable.

End-to-end verification scripts live in `app/scripts/verify-*.cjs` and run against the deployed app; they are
the counterpart to the source-read tests for behaviour that only shows up end to end. CI runs typecheck, lint,
and test on every pull request, and `pnpm test` runs the query guard before Vitest. The PCI guard runs on
`pretest`, `predeploy`, `postinstall`, and the git pre-commit hook.

### The path guard

`app/scripts/typo-preflight.mjs` exists because of a specific, expensive bug. macOS filesystems are
case-insensitive but not typo-tolerant: a misspelled path does not fail, it creates a second directory that
quietly swallows every file written into it. That happened here more than once — a stray
`~/Documents/motheus-software/` directory appeared beside the working copy and silently absorbed writes.

The guard runs six checks, and any failure is a non-zero exit:

1. `pwd` and `git rev-parse --show-toplevel` must not contain the trap word.
2. The caller's own `argv` must not contain it either — the typo usually enters through a command line.
3. The stray `motheus-software` directory must not exist next to the working copy.
4. Any source file in the repository that mentions the trap word must be on the allow-list. A bare mention
   outside the allow-list is a typo, not a document.
5. The paths in `git status --porcelain` must not contain it.
6. The repo root isn't the repository — the script refuses to run from anywhere else, so the scan covers the
   whole tree.

The script is wired into `postinstall`, `pretest`, `predeploy`, and the git pre-commit hook. The hook itself
is not tracked in git, because `.git/hooks` is not versioned: `app/scripts/install-git-hooks.sh` copies
`app/scripts/typo-preflight.git-hook.example` into `.git/hooks/pre-commit` and makes it executable. Run the
install script once after cloning. Bypass the hook only in an emergency, with `git commit --no-verify`.

## Migrations

Full reference: `docs/MIGRATIONS.md`. Two rules matter most.

**Rule 1 — the journal is hand-managed, and ALTER-only migrations carry a header.**
`app/migrations/meta/_journal.json` is the canonical index of applied migrations. drizzle-kit normally
rewrites the whole file on every `pnpm db:generate`; here it must not, because many migrations were applied
straight to production and drizzle-kit has no record of them. Hand-write the `.sql` file, add `IF NOT EXISTS`
guards to every CREATE TABLE / INDEX / TRIGGER, and add the journal entry by hand (copy the last entry, bump
`idx`, set the new `tag`, set `when` to a Unix-ms timestamp greater than the previous entry). A migration
whose only statements are `ALTER TABLE ... ADD COLUMN` must carry this exact header, because the lock-in test
fails the build without it:

```sql
-- Migration uses ALTER TABLE statements (no CREATE). -- Idempotent: the runner script
(scripts/idempotent-migrate.ts) -- handles ALTER idempotency by catching "duplicate column name" -- errors and
treating them as success.
```

**Rule 2 — the migration tracking table is bookkeeping, not proof.**It can claim a migration was applied when
the SQL never ran. After any apply that touches a table, run `PRAGMA table_info(...)` and `SELECT sql FROM
sqlite_master WHERE type='table' AND name='<table>'` for the affected tables and confirm the schema actually
changed. "No migrations to apply" is not evidence on its own.

**Two more things to know.**`pnpm db:migrate:prod` goes through the idempotent runner; the raw-wrangler
variants are escape hatches only, and the runner is not safe for migrations whose triggers contain internal
semicolons — those must be applied with `wrangler d1 migrations apply --remote`, which sends the whole file as
one. And widening a CHECK constraint requires the table-recreate recipe (copy into `<table>_new`, drop,
rename, recreate indexes and triggers), because SQLite cannot alter a CHECK constraint in place — and the
triggers must be recreated or they are silently lost.
