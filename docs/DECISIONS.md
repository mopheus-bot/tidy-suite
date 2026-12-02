# Decisions

A chronological log of the decisions that shaped TidySuite, the alternatives that were rejected, and the reasoning
behind each choice.

Read it alongside `docs/CONTRIBUTING.md`, which describes the rules a change has to follow. Entries are ordered oldest
first and carry the calendar date the decision was taken, so the history reads as constraints narrowing rather than a
list of preferences. Where a decision was later reversed, the older entry is kept and marked `Superseded by`, and the
newer entry says what it replaces. One entry predates the log's first dated record — the stack section carries no date
of its own, so it is dated with the earliest date the log records (2026-08-09). Where the source log records a decision
without stating an alternative, this file says so rather than inventing one.

## Runtime stack: Hono on Cloudflare Workers, D1 with Drizzle, TypeScript strict

**Date:**2026-08-09
**Status:**Accepted

The stack was locked at the start of the engineering log and has not been revisited: Cloudflare Workers (isolates,
edge-native) running Hono, TypeScript in strict mode, D1 (SQLite at the edge) through Drizzle ORM, R2 for files,
better-auth, Resend, Stripe, Vitest, and GitHub Actions running typecheck, lint, and test on every pull request.

**Alternatives considered**
- Express and Next.js — ruled out explicitly when Hono was chosen.
- A client-side React application — ruled out for the initial phase; the UI is server-rendered HTML with progressive
  enhancement, and a React + Vite migration was deferred rather than adopted. Libraries that compile WebAssembly at
  runtime — ruled out for the production request path (see 2026-08-26).

**Why**

Edge-native execution and strict typing give a product that deploys as a Worker publish rather than a container
rollout, and strict mode keeps the routing and schema layers honest.

**Consequences**
- Server-rendered HTML is the only viable UI approach, so charts are inline SVG rather than a client library.
- SQLite's limits — no `ALTER TABLE ... MODIFY COLUMN`, no `ADD COLUMN IF NOT EXISTS`, no native DATETIME — forced the
  hand-managed journal, the idempotent runner, and the table-recreate recipe for CHECK-constraint widening. The Workers
  runtime also caps PBKDF2 iterations at 100,000.

## Multi-tenant email: three paths on a spectrum

**Date:**2026-08-10
**Status:**Accepted

Operators who send from their own domain need different amounts of help, so the email architecture ships three paths,
all implemented the same day. Path 1 is manual: the owner adds a domain in `/app/org-settings`, Tidy posts to Resend,
shows the DNS records as copy-paste blocks, polls every 30 seconds for verification, auto-fills the FROM address once
the status is `verified`, and offers a "Test send" button plus a one-click fallback to the shared sender. Path 2 is a
Tidy-owned subdomain: the operator picks a slug of 3–32 lowercase characters, digits, and hyphens with no reserved
words, and Tidy derives `{Org Name} <hello@{slug}.{TIDY_MAIL_DOMAIN}>` with zero DNS work for the operator. Path 3 is a
per-tenant Cloudflare API: the operator grants a scoped Cloudflare API token, Tidy adds the Resend DNS records itself,
polls, and flips the FROM address.

**Alternatives considered**
- Per-user FROM addresses — rejected. The FROM address represents the business entity sending, so it is a property of
  the organisation, and it matches how Resend's domain verification works. Per-org BCC addresses — rejected for the
  opposite reason: the operator's inbox is theirs regardless of which organisation they are viewing, and an operator may
  own two organisations and want every message from either in the same personal inbox.
- An account-wide Cloudflare API token — rejected in favour of `Zone:DNS:Edit` scoped to one zone. Shipping only one
  path — the source log records three paths as a spectrum and records no single-path alternative.

**Why**

The operator population is heterogeneous: some will never touch DNS, some have staff who will, some do not care
whose domain the message comes from. Path 2 needs nothing from the operator and is code-ready ahead of the domain it
depends on — the environment variable and the code ship, the apex domain is a purchase decision not yet made.

**Consequences**
- Path 3 stores the token AES-GCM encrypted at rest in `organizations.cfApiTokenEncrypted`, keyed by
  `TIDY_TENANT_SECRET_ENCRYPTION_KEY`, and decrypts it only inside `app/src/lib/tenant- cf-setup.ts` at the moment of
  the API call, never logging it. Its card renders only when that variable is set; otherwise the page shows a one-line
  "disabled on this environment" notice.
- The FROM address lives on `organizations.emailFrom`; the route layer reads it first and falls back to
  `env.RESEND_FROM`. The owner must verify their sending domain in Resend — an unverified domain makes Resend reject
  with a 422, and the re-engage route surfaces that error rather than swallowing it.

## Pricing model: AI drafting on bid count, e-sign provider, contract caps

**Date:**2026-08-11
**Status:**Superseded by "Pricing rework: per-seat overage and uncapped volume" (2026-08-21)

Three open pricing questions were resolved together: AI drafting is restricted to the Pro and Corporate tiers and tied
to bid count rather than a published monthly allowance; DocuSeal is the first-party e-sign provider, wired on
2026-08-12, with one envelope per signed bid on every tier and no per-envelope fee, and the DocuSign path was removed
entirely on 2026-08-13; and recurring contracts are capped per tier.

**Alternatives considered**

The source log records these as three open questions resolved in one session. It records no
alternatives for any of them, so none are invented here.

**Why**

The pricing surface lives in two places — the public pricing page and the canonical pricing decision log — and
both have to change together. The log names FAQ drift as the most common bug when the pricing pages change.

**Consequences**
- Three follow-ups were deliberately deferred: the native e-sign UI on the share page; enforcement of the recurring-
  contracts cap (a marketing policy until the contracts feature ships, at which point `enforceContractCap(orgId)`
  belongs on the contracts creation route); and a specialised scaled pricing model for the top tier.
- The bid-signing part of this decision was withdrawn on 2026-08-19: a bid is bait, and signatures belong on contracts
  and invoices, so the bid-signing route was deleted while the provider, its webhook route, and the two signature email-
  log types stayed for the contract flow.

## Tier gating: one stub helper, one route-layer gate

**Date:**2026-08-14
**Status:**Accepted

Every tier-gated page renders through `renderUpgradeStub` from `app/src/lib/upgrade-stub.ts`. The helper renders a
single cream card whose heading reads "X is a Y feature", with a one-sentence pitch and a "View plans" call to action
pointing at `/app/billing`; it takes `featureName` (title-cased), `requiredTier` (from the `Tier` union in
`app/src/lib/auth-middleware.ts`), and `pitch`. The taxonomy at the time was `free` (the default for new organisations),
`solo`, `pro`, `business`, and `corporate`, with scheduling and timekeeping reserved for the top tier; the ladder was
revised nine days later.

**Alternatives considered**
- Per-organisation opt-in for tiered features — rejected. Tier gates are billing decisions, so the tier is the gate and
  there is no per-organisation opt-in.
- Hiding gated features from lower tiers — rejected (see 2026-08-19). A tier check in the route layer alone — rejected.
  The stub and the route gate are a pair: the stub is the friendly surface, the gate is the secure one.

**Why**

One helper means one place to change the upsell copy, one place to audit, and one consistent look for every
gated surface. The route layer still calls `requireTier` and `hasTierAtLeast`, so the API cannot be bypassed by a
direct POST.

**Consequences**
- Adding a tier-gated page means running the audit: grep for `if (!hasTierAtLeast(tier, '...'))` and confirm each hit
  renders through `renderUpgradeStub`. The audit currently covers the schedule, dispatch, timesheet, both
  communications surfaces, the templates page, and the building-templates page.
- One bug in this pattern is silent: the page middleware must set `c.set('user', ...)` from the session *before* the
  tier check. `c.get('user')` returns `null` if nobody set it, and a tier check against a `null` user returns a 302 to
  `/` — the marketing site — which is confusing rather than explanatory. The original middleware was exactly that shape,
  and the schedule and dispatch pages 302'd to `/` until it was fixed.

## The migration journal is hand-managed, not generated

**Date:**2026-08-19
**Status:**Accepted

`meta/_journal.json` is the canonical index of which migrations have been applied, and it is hand-managed: drizzle-kit
normally rewrites the whole file on every `pnpm db:generate`, and in this project it must not. A migration is added one
of two ways. Either the SQL file is written by hand — preferred for hot fixes and small schema changes — with a header
comment carrying the rationale, a drizzle-kit-compatible filename of the form `NNNN_snake_name.sql`, and `IF NOT EXISTS`
guards on every `CREATE TABLE`, `CREATE INDEX`, and `CREATE TRIGGER` statement so re-running against an already-migrated
database is a no-op; the journal entry is then added by hand by copying the last entry, bumping `idx`, setting the new
`tag`, and setting `when` to a Unix-ms timestamp greater than the previous entry. Or `pnpm db:generate` is used for
changes driven by `schema.ts` that drizzle-kit should author, in which case the new entry is appended automatically and
the rest of the journal must remain byte-identical.

**Alternatives considered**
- Letting drizzle-kit own the journal — rejected, for the reason below.
- Dropping the journal and tracking applied state only in the database — the source log records no such alternative.

**Why**

Many migrations were applied straight to production with `wrangler d1 execute <db> --file=...` over the weeks
around the cutover on 2026-08-14 and the later propagation on 2026-08-18. drizzle-kit has no record of those runs. If it
regenerates the journal it produces brand-new entries with different SQL from what is actually in production, and the
next migration run tries to re-apply schema that is already there.

**Consequences**
- Recovery when the journal is overwritten is mechanical: diff `meta/_journal.json`; if any existing entries changed
  their SQL, drizzle-kit is proposing to re-apply and those changes must be rejected; revert the journal and re-add only
  the new entry by hand. The generated migration file itself is fine to keep — it just needs re-indexing.
- The journal is a third thing to keep in sync with both `schema.ts` and production, and a migration can exist as a file
  and still never have been applied. Check the journal for the next available index and filename before naming a new
  migration: two migrations were once numbered the same.

## The idempotent runner is the only default path to production

**Date:**2026-08-19
**Status:**Accepted

`pnpm db:migrate:prod` runs `scripts/idempotent-migrate.ts --remote` and `pnpm db:migrate:local` runs the same script
locally; raw wrangler survives only as an escape hatch behind `pnpm db:migrate:prod:wrangler` and `pnpm
db:migrate:local:wrangler`. The runner reads the database's own migration tracking table at startup and skips anything
already recorded there, applies only migrations the journal has and the tracker does not, records into the tracker after
every successful apply and never before, and splits statements in a way that handles `BEGIN...END` trigger blocks,
`BEGIN TRANSACTION...COMMIT`, and drizzle's `--> statement-breakpoint` separator. It treats "table already exists",
"duplicate column name", "index already exists", "trigger already exists", and "view already exists" as idempotency
violations rather than failures, aborting with a clear error pointing at the failing migration for anything else.

**Alternatives considered**
- Keeping raw `wrangler d1 migrations apply` and repairing the tracker by hand — rejected after the incident below.
- A dry-run preflight that reports what would be applied — the source log records no such alternative.

**Why**

`pnpm db:migrate:prod` was running raw wrangler and failed with "duplicate column name: size_override" on a
migration because a prior live verification had applied the column without recording the migration. The schema was
correct and the tracker was stale, so every subsequent run failed until the missing rows were inserted by hand.

**Consequences**
- SQLite has no `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, so a set of migrations in this repository consists only of
  `ALTER TABLE` statements. The runner is what makes them re- appliable: it catches "duplicate column name" and treats
  it as success. Every such migration must carry this exact header comment, and a lock-in test fails the build if it is
  missing:

```sql
-- Migration uses ALTER TABLE statements (no CREATE). -- Idempotent: the runner script (scripts/idempotent-migrate.ts)
-- handles ALTER idempotency by catching "duplicate column name" -- errors and treating them as success.
```

- The runner is only safe for ALTER-only migrations: its statement splitter naively splits on `;`, which breaks trigger
  blocks containing internal semicolons, so those migrations must be applied with `wrangler d1 migrations apply
  --remote`, which sends the whole file as one. That incident was itself silent — the runner failed on the trigger
  recreations while wrangler worked. The runner's wiring is itself locked by a test that reads `package.json` and
  asserts that `db:migrate:prod` invokes the runner.

## CHECK-constraint widening needs a table recreate

**Date:**2026-08-19
**Status:**Accepted

SQLite cannot alter a CHECK constraint in place — there is no `ALTER TABLE ... MODIFY COLUMN` for it — so widening the
allowed values of a constrained column means recreating the table. The canonical recipe, established by two migrations,
is: turn foreign keys off, create `<table>_new` with the same shape and the wider constraint, copy the rows across, drop
the original table, rename the new table into place, recreate the indexes with `IF NOT EXISTS`, recreate the triggers,
and turn foreign keys back on.

**Alternatives considered**
- A no-op migration — shipped once, and rejected by the incident below.
- Validating the value in application code and leaving the constraint alone — the source log records no such
  alternative.

**Why**

The recipe is not optional garnish. SQLite drops a table's triggers when the table is dropped, so the per-table
`org_id_required` insert and update triggers have to be recreated from the original trigger definitions — copy them
verbatim. If they are not, the migration sanity test's trigger-count floor fails, and the missing triggers are silent.

**Consequences**
- The incident that produced the rule is worth reading whole, because the failure was not obvious. A migration shipped
  as a no-op `SELECT 1` that claimed to widen an enum but did not: drizzle's `text('type', { enum: [...] })` is a
  TypeScript-level construct and did not update the SQLite CHECK constraint that had been added to production by an
  unrecorded direct execution. The no-op shipped, and the first invite attempt failed at the database layer. The fix was
  the table-recreate recipe above.
- The rule that came out of it: always query the live production schema before writing a migration that touches a CHECK
  constraint, because the schema declared in the initial migration file may not match what is actually running. Verify
  the recipe before declaring victory — check the table definition in `sqlite_master`, check that the row count matches
  the pre-migration count, and check that the triggers are back.

## Per-organisation opt-in for strict-policy features

**Date:**2026-08-19
**Status:**Accepted

Strict-policy features are not tier-gated. Each one has a boolean toggle in the `organizations.features` JSON column,
defaulting to `false` — the feature is available but not required. An owner or admin flips the toggle on the team
settings page, and the route layer reads the toggle and enforces accordingly. The pattern applies to photos required,
GPS required, clock-in lead-only, and to strict policies still to come: requiring crew-lead approval of schedule
changes, requiring a customer signature on completion, requiring a two-person team on jobs longer than four hours.

**Alternatives considered**
- Tier-gating these features — rejected. Enforcement here is a UX choice the operator makes about their own crew, not a
  billing decision.
- A column per feature on the organisations table — rejected. The JSON column means a new flag needs no schema
  migration.

**Why**

The distinction the log draws is the whole design: tier gating is for resources, where the cap is a billing
decision and the tier is the cap; the per-organisation pattern is for features, where enforcement is a UX choice. The
two mechanisms are not interchangeable, and the two-factor gate is explicitly outside both — it is a security control on
the natural tier, and the per-organisation `mfa_exempt` flag is its opt-out for special cases such as test accounts and
enterprise contracts.

**Consequences**
- `app/src/lib/org-features.ts` is the canonical module: the `OrgFeatures` type, `validateOrgFeatures` which strips
  unknown keys and rejects non-boolean values, `safeParseOrgFeatures` which handles both the string and the JSON-mode
  shapes, `getOrgFeatures(db, orgId)` for the read, and `isMfaExempt(features)` as the one exemption helper.
- Adding a flag means three things and no migration: add it to `KNOWN_KEYS`, add the route-layer check, and add the
  toggle to the team settings page. The cost is that the flags live in a JSON column, so the database cannot enforce
  them and every consumer has to go through the module and handle both possible JSON shapes.

## Gated features are shown greyed out, not hidden

**Date:**2026-08-19
**Status:**Accepted

Every team settings toggle is visible at every tier, but for tiers below Business it is rendered greyed out and opaque.
The cursor changes to "not-allowed" on hover and a click opens an upgrade modal. The standing rule is that every feature
behind a `requireTier` gate gets this treatment on the user-facing side.

**Alternatives considered**
- Hiding gated controls entirely — rejected, for the reason below.
- A separate, stripped-down page per tier — rejected: one page renders for every tier and only the lock state changes.

**Why**

The log gives three reasons. Lower tiers see what they are missing, so the toggle exists and the price to enable
it is the upsell; hiding it entirely leaves a user wondering whether the product does that at all. The visual gate is
paired with a route-layer `requireTier` check, so a direct POST cannot bypass it — the greyed-out UI is the friendly
surface and the route gate is the secure one. And one UI for all tiers means less code, less maintenance, and less
confusion.

**Consequences**
- The page render checks the organisation's effective tier. At Business or above the full UI renders; at lower tiers the
  same UI renders with `data-locked="true"` and the greyed-out classes, and the toggle stays in the DOM with `pointer-
  events: none`.
- The upgrade modal links to `/app/billing?from=<feature>` and carries a deep link back after the upgrade. The route
  layer — for example the team settings update endpoint — is the only thing that enforces the gate, so the greyed-out
  state must never be mistaken for it. The cost is that every gated surface now has two render states to keep in sync.

## Pricing rework: per-seat overage, uncapped volume, new user caps

**Date:**2026-08-21
**Status:**Accepted — replaces the 2026-08-11 pricing model

The pricing model was reworked around a single metered dimension. Five tiers with new user caps: Free 1, Solo 1 (strict
— "Solo" literally means solo), Pro 5, Business 12, Corporate 30. A universal $1.99 per seat overage across Pro,
Business, and Corporate replaces the earlier model in which only the top tier paid a per-user rate beyond a much higher
threshold. Volume is uncapped on every paid tier — bids, customers, contracts, AI usage, photos, GPS, route
optimisation, and every other feature; only the user count stays capped — while Free keeps a small allowance as the
conversion lever. The price ladder is $19 / $49 / $99 / $149, with margin holding at 2.0–4.1x against the revised cost
basis, and upgrade prompts use a shared modal rather than a hard rejection, with a 14-day refund window.

**Alternatives considered**
- Keeping tiered feature caps alongside the seat count — rejected. The rework makes volume uncapped so that the only
  lever is seats.
- Keeping the earlier top-tier-only overage rate — rejected in favour of a universal rate.

**Why**

The rework was driven by a competitor moving to a base plus per-seat model. The pricing spec's full matrix
positions the product 75–90% per-seat under that competitor at every meaningful team size — at 100 seats, $2,449 per
month against $288.30 per month, which is 88% under. The seats-only model also makes the commercial model expressible as
a single metered quantity rather than a matrix of per-feature counters.

**Consequences**
- Two things had to be operationalised rather than merely specified: a metered-billing table and module implementing the
  $1.99 per-seat overage, including an idempotency key per seat event so a retried write fails fast; and a shared
  pricing-calculator module so the public pricing page and the billing module agree on the per-seat rate from one
  constant instead of two.
- "Uncapped" is a paid-tier property, not a global one — Free keeps its allowance. The cost is that the ladder, the seat
  caps, and the per-seat rate now have to agree across the marketing page, the billing module, and the pricing
  calculator.

## Dashboard widgets have four density tiers

**Date:**2026-08-23
**Status:**Accepted

Widgets have four density tiers keyed to their width, expressed as the widget's size attribute. The compact tier stacks
the numeric widgets to a single column at any width, drops the sub-line, and reduces the value size; the normal tier is
the default. The expanded tier gives the non-list widgets richer visuals — a 30-day revenue sparkline, a
period-over-period delta chip, aging buckets, and won and contacted conversion rates — backed by seven new fetchers, and
the hero tier gives the three most data-rich widgets a top-three list card beside their existing tiles.

**Alternatives considered**
- Client-side chart libraries — rejected. The sparkline is roughly fifty lines of TypeScript producing a `viewBox` SVG,
  with no library and no client bundle cost. The trade-off is no zoom, pan, or hover tooltip; the data is glanceable and
  the page is static.
- Height as a resize dimension — rejected. Height stays at the user's density setting and only width changes, because
  the new visuals are width-driven and conflating the two would break the saved-layout schema.

**Why**

A resize handle already changed the widget's size attribute and triggered a per-widget refetch, but the non-list
widgets rendered identical content at every size, so widening a widget with sparse data left a wide empty card.

**Consequences**
- Two rules came out of it, and both generalise. Enrich the payload at the endpoint, not at the renderer: the enrichment
  function mutates the payload in place before the renderer runs and is a no-op below the expanded tier, so the normal
  path pays zero extra query cost, and the renderer reads from the payload without knowing or caring whether enrichment
  happened. And width-only resize was the right call.
- The expanded and hero tiers need extra queries, paid only at their own sizes. Two gaps are recorded as known work
  rather than as decisions: two widgets sit in narrower grids so their expanded visuals cannot be reached by resizing,
  and the initial paint of a saved expanded layout still shows normal visuals, because the batch widget endpoint takes
  no per-widget size and does not enrich — the single-widget endpoint already does this correctly.

## The Safari compositing fix, after six failed attempts

**Date:**2026-08-25
**Status:**Accepted — replaces the positioning change committed as the fix on 2026-08-24

The navigation popup was hidden behind the page content in real Safari. The fix is at the ancestor and never at the
descendant: move `backdrop-filter` off the topbar and onto a `::before` pseudo-element, so the popup's containing-block
walk finds no `backdrop-filter` ancestor and `position: fixed` resolves to the viewport. The topbar loses its blur and
its background and becomes transparent; the pseudo-element carries the dark purple and the blur, with `position:
absolute; inset: 0; z-index: -1; pointer-events: none`.

**Alternatives considered**
- Changing the popup's positioning — tried six times and rejected.
- Headless WebKit as the verification gate — rejected; it does not reproduce the compositing behaviour.
- Dropping the frosted-glass effect — rejected. The pseudo-element approach keeps the visual identical.

**Why**

The history is the point, and it is worth reading in full rather than as a tidy one-paragraph fix. Six
successive fixes were attempted and deployed, and every one of them failed in real Safari while reporting a pass in the
automated browser. The common wrong assumption was that the popup was trapped because of `position: absolute`, and that
changing it to `position: fixed` would let it escape to the viewport. The sixth attempt made exactly that change and was
committed as the actual fix; real Safari still showed the popup hidden. The real cause is that an ancestor with
`backdrop-filter` — or `transform`, `filter`, `perspective`, `contain: paint/strict/content`, `will-change:
transform/filter`, or `isolation: isolate` — creates a Safari compositing layer that traps all positioned descendants,
`position: absolute` and `position: fixed` alike. A fixed-position popup inside a fixed-position blurred topbar is
painted under the page content as soon as it extends below the topbar's height. The sixth attempt's commit message,
which claimed that a fixed-position popup escapes the topbar's compositing layer, was wrong, and the fixing commit says
so explicitly.

**Consequences**
- The pseudo-element is a child of the topbar and not an ancestor of the popup, which is what makes the fix work; the
  popup's own `position: fixed`, z-index, and JavaScript positioning on hover are unchanged, because that change was
  correct for bounding-box-based positioning — it just was not sufficient.
- The rendered topbar carries two classes, so the rule was duplicated and the first deploy shipped with only one of them
  fixed; live verification in real Safari caught the still-broken second rule and forced a redeploy. Twelve lock-in
  tests now assert that both selectors have no blur and a transparent background, that the pseudo-element has the blur
  and the expected positioning, that the popup is fixed rather than absolutely positioned, and that a code comment
  documenting the fix exists.
- Verification is the second lasting change: the automated browser is a false friend for this class of bug, because
  headless WebKit does not trigger the same compositing layer ordering. A helper driving real macOS Safari through
  `safaridriver` is now the canonical verification path for Safari-specific bugs; its known limitation is that
  WebDriver's pointer movement does not dispatch CSS `:hover` reliably, so hover- triggered surfaces are forced open
  through a script evaluation before the screenshot — the screenshot still uses real GPU compositing, so the bug
  surfaces even though the trigger does not.
- The rule recorded after the saga is blunt: when the user reports a browser-specific bug, after one failed iteration,
  ask for a screenshot or stop iterating. Six commits of "tried this, still broken" is not progress, it is noise.

## PDF rendering: HTML in the Worker, PDF from the browser's print dialog

**Date:**2026-08-26
**Status:**Accepted — replaces the React-based PDF renderer committed and deployed the same day

HTML is the production renderer. The route serves a self-contained HTML page that renders the product's own document
design, and the user prints it to PDF through the browser's built-in print dialog. The renderer lives in
`app/src/lib/pdf-html.ts` and exposes proposal, invoice, and contract renderers plus drop-in wrappers for the older
input shape; the preview route is `app/src/routes/bid-pdf-preview.ts`, and the proposal and invoice helpers live in
`app/src/routes/bids.ts` and `app/src/routes/invoices.ts`. The rendered HTML blob is stored in object storage at
`bids/:id/proposal.html` and `invoices/:id/invoice.html` with `Content-Type: text/html; charset=utf-8`, and the existing
storage-key column tracks the path.

**Alternatives considered**
- The React-based PDF renderer in the Worker — tried, deployed, and rejected: every PDF request failed.
- A pre-compiled WebAssembly bundle declared in `wrangler.toml` — allowed in principle, not used for this renderer.
- Rendering off-Worker — a Durable Object, a Container, or a scheduled job writing to object storage — allowed in
  principle, not used for this renderer.

**Why**

The React PDF renderer was moved into the production route and deployed live on 2026-08-26; every PDF request
then failed with `Aborted(CompileError: WebAssembly.instantiate: Wasm code generation disallowed by embedder)`.
Cloudflare Workers disallow `WebAssembly.instantiate` at runtime by default, so any library that JIT-compiles
WebAssembly at runtime is silently broken in the Worker. The canonical offender is the React PDF renderer, which uses
Facebook's Yoga flexbox engine — a WebAssembly module requiring runtime instantiation. The same-day hotfix replaced the
route with the HTML renderer.

**Consequences**
- The standing rule is now that no library requiring runtime WebAssembly code generation may sit in the production
  request path. The detection rule is concrete: before adding any dependency to `app/package.json`'s `dependencies`,
  grep the package source for `WebAssembly.instantiate`, `WebAssembly.compile`, and `new WebAssembly.Module`. If those
  calls exist in the runtime path, the library cannot be used.
- The allow-list is a pure JavaScript library; a library that ships a pre-compiled `.wasm` file bundled through
  `[[rules]]` in `wrangler.toml` with `type = "CompiledWASM"`, which compiles at build time and instantiates at runtime
  against the pre-compiled module and is therefore allowed; running the renderer off the Worker; or returning HTML from
  the Worker and using the browser's print-to-PDF, which is what shipped.
- The approved design variants are preserved in `app/src/lib/pdf-archive.tsx` as the design archive and remain runnable
  offline via `pnpm exec tsx scripts/render-all.mjs`, which produces valid PDFs locally for design review; that
  archive is not in the production request path. The visual design in the HTML renderer must stay in lockstep with it —
  if you change one, change the other — and that lockstep is a manual convention rather than something the build
  enforces. The cost is one extra click for the user, in exchange for a production path with no server- side
  WebAssembly.
