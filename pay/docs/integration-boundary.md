# Integration boundary — what pay/ can import from app/

> This is the most important doc in this directory.
> The boundary is what makes the Phase 2 spin-out clean.
> If we blur it now, we pay for it later.

## What pay/ IS

`pay/` is a sibling product. It is a separate Worker, a separate D1 binding,
a separate package, with its own AGENTS.md, its own README, its own
deployment, its own roadmap.

In Phase 1, it lives inside the Tidy repo for distribution and infra
leverage. In Phase 2, it spins out as its own repo and entity.

## What pay/ IS NOT

`pay/` is NOT a feature of Tidy. It is NOT a Tidy module. It is NOT
allowed to import from `tidy/app/` for product logic.

When a Tidy engineer says "let's just add this to the bid flow," the
answer is no. The v1 has to ship as a Tidy-integrated-but-separate
product, with its own roadmap, its own metrics, its own PM (in our
heads, the user is the PM).

## What pay/ CAN import from app/ (or shared)

- **Types** — domain types (Tidy invoice, customer, org) that we depend on
- **Auth helpers** — better-auth client/server utilities, if exposed
- **DB client** — Drizzle client setup, if exposed
- **Design tokens** — colors, typography, spacing, if we want to match Tidy's UI
- **Logger** — pino / structured logger setup
- **Test helpers** — Vitest config, test utilities

These should be exposed via a clean package boundary
(e.g., `tidy/app/packages/shared/` or a published internal package),
not via deep imports.

## What pay/ CANNOT import from app/

- **Bid logic** (`tidy/app/src/routes/bid/`)
- **CRM logic** (`tidy/app/src/routes/customer/`)
- **Scheduling logic** (`tidy/app/src/routes/team/`, `tidy/app/src/routes/jobs/`)
- **Billing logic** (`tidy/app/src/routes/billing/`)
- **PDF generation** (`tidy/app/src/routes/proposal/`)
- **Auth business logic** (the auth helpers are fine; the auth UI is not)
- **Any UI components that are Tidy-specific** (the dashboard chrome, the
  invoice editor, the bid form)

If pay/ needs a piece of logic from app/, the answer is:

- Either copy it (with attribution, with a "TODO: extract to shared" note)
- Or extract it to a shared package first, then import

## What pay/ exposes to app/ (the contract)

- **Payment intent creation API** — `POST /api/pay/intents` (called by Tidy's invoice editor when the SMB toggles fast-pay)
- **Payment status API** — `GET /api/pay/intents/:id` (called by Tidy's invoice list to show "paid" / "pending" / "failed")
- **Webhook events** — `payment.settled`, `payment.failed`, `payout.completed` (consumed by Tidy's notification system)
- **Dashboard data API** — `GET /api/pay/dashboard` (powers the Tidy Pay dashboard widget inside Tidy's dashboard)

This is a versioned API. v1 in Phase 1. Stable, documented, with
backwards-compat guarantees.

## The D1 boundary

Two options:

### Option A: Separate D1 database

- `tidy-prod` (Tidy)
- `tidy-pay-prod` (Pay)

**Pros:** Cleanest separation. Spin-out is a `wrangler d1 export` + `wrangler d1 import`. No schema collisions.

**Cons:** Cross-database joins are impossible. Need to sync org/customer IDs.

### Option B: Shared D1, separate schema

- `tidy-prod` (Tidy + Pay, different table prefixes)

**Pros:** Easier cross-queries. One DB to operate.

**Cons:** Schema pollution risk. Spin-out requires a `wrangler d1 export --table=pay_*` script.

**Default:** Option A (separate D1). Cleaner. The cross-DB join cost
is paid once (org/customer ID sync), and the spin-out is trivial.

## The auth boundary

Two options:

### Option A: Shared auth, pay/ verifies the JWT

- Tidy issues a JWT at sign-in
- pay/ validates the JWT using Tidy's public key
- pay/ never calls Tidy's auth server

**Pros:** Clean. No SPOF. pay/ is independent.

**Cons:** JWT validation library needs to be shared (or vendored).

### Option B: pay/ calls Tidy's auth API

- pay/ asks Tidy "is this user valid?"

**Pros:** Simpler implementation.

**Cons:** SPOF. Tidy outage breaks pay/ sign-in. Couples the two products.

**Default:** Option A (shared auth, JWT validation). Same as how
microservices handle auth. Standard pattern.

## What the boundary looks like in code

`pay/` will be a pnpm workspace member at `tidy/pay/`. Its
`package.json` will list its dependencies. It will not import
`@tidy/app-bid-logic` or similar; those don't exist and shouldn't.

If a Tidy engineer needs to use a pay/ utility from app/, they import
from `@tidy/pay-shared` (a small published package of types and
utilities), not from `tidy/pay/src/`.

## What we tell future agents

If a future agent (human or AI) is tempted to add a Tidy feature to
pay/ or a pay/ feature to Tidy, the answer is no. The products are
separate. If you need to share something, extract it first.

This doc is the rule. If a future decision contradicts this doc, update
this doc first, then make the decision.
