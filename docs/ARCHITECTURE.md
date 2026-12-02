# Architecture

TidySuite is a multi-tenant SaaS for commercial cleaning companies. This
document describes how the system is put together: where the code lives,
how a request flows through it, how the data is partitioned, and which
decisions are load-bearing.

For the reasoning behind the choices, see
[`docs/DECISIONS.md`](DECISIONS.md). For the rules a contributor has to
follow, see [`docs/CONTRIBUTING.md`](CONTRIBUTING.md).

---

## 1. The shape of the system

```
                        ┌───────────────────────────┐
   browser ────────────▶│  marketing site           │  hand-written HTML/CSS
                        │  app/public/*.html        │  served as static assets
                        └───────────────────────────┘

   browser ────────────▶┌───────────────────────────┐
   iOS app  ───────────▶│  Worker  "tidy"           │  Hono
                        │  app/src/index.ts         │
                        └────────────┬──────────────┘
                                     │
        ┌────────────────────────────┼────────────────────────────┐
        │                            │                            │
┌───────▼────────┐          ┌────────▼─────────┐        ┌─────────▼─────────┐
│ D1 (SQLite)    │          │ R2               │        │ Durable Object    │
│ 67 tables      │          │ assets, photos,  │        │ ORG_REALTIME      │
│ org-scoped     │          │ scans            │        │ per-org realtime  │
└────────────────┘          └──────────────────┘        └───────────────────┘
                                     │
                             ┌───────▼────────┐
                             │ Stripe, Resend │  external integrations
                             │ HubSpot, etc. │
                             └────────────────┘
```

One Worker serves both the marketing site and the application. The
marketing pages are static assets bound to the same Worker
(`[assets] directory = "./public"`), so there is no second deployment
and no second origin to keep in sync. The Worker falls through to the
route table for anything that is not a static asset
(`not_found_handling = "none"`).

### Cloudflare bindings

| Binding | Kind | Used for |
|---|---|---|
| `DB` | D1 | The database. `tidy-prod` in production, `tidy-staging` in the staging environment |
| `TIDY_ASSETS` | R2 | Generated proposal documents, stored by key and served back |
| `TIDY_JOB_PHOTOS` | R2 | Before/after job photos |
| `TIDY_SCANS` | R2 | Room scans uploaded from the iOS app |
| `ORG_REALTIME` | Durable Object | One per organisation, for the live update channel |
| `EMAIL` | Send Email | Transactional mail through Cloudflare Email Service |
| `ASSETS` | Workers Assets | The marketing site |

Two cron triggers run on the Worker: one at 02:00 UTC for
housekeeping, one at 14:00 UTC for the nightly audit-log anomaly scan.

---

## 2. Module boundaries

The application code lives under `app/src/`, and the boundaries are
enforced by convention rather than by a build system.

| Directory | Responsibility |
|---|---|
| `src/index.ts` | The Worker entry point. Creates the Hono app, installs middleware, mounts every route module, exports the scheduled handler |
| `src/routes/` | HTTP handlers. A route parses the request, calls a library function, and shapes the response. Business rules do not live here |
| `src/lib/` | Business logic. One file per concern: `auth.ts`, `permissions.ts`, `tier-limits.ts`, `stripe.ts`, `db-safety.ts`, `geo.ts`, the bidding calculator, the PDF renderers |
| `src/db/schema.ts` | The Drizzle schema — the single definition of the 67 tables |
| `src/middleware/` | Cross-cutting request handling: authentication, Cloudflare Access, the service-provider and customer-portal session namespaces |
| `src/durable-objects/` | `OrgRealtimeDO`, the per-organisation realtime channel |
| `src/cron.ts` | The scheduled handler |
| `src/__tests__/` | The test suite |

The dependency direction is one-way: `routes` depends on `lib`,
`lib` depends on `db`, and nothing depends back up. A route module that
reaches into the schema directly to write a row is a bug — it is the
kind of bug the `ci-guard-raw-queries` script exists to catch.

---

## 3. The request path

```
request
  │
  ├─ cfAccessMiddleware        decode a Cloudflare Access cookie, if present
  │
  ├─ requireAuth               resolve the session
  │     └─ resolveActiveOrg    pick the active organisation
  │           ├─ the `tidy_active_org` cookie, if it is still a membership
  │           └─ otherwise the oldest organisation the user belongs to
  │
  ├─ requireMfaComplete        redirect to 2FA enrolment where the tier demands it
  │
  ├─ requireOrgRole            resolve the role, then the capability
  │
  └─ the route handler         reads c.get('org').id and passes it to a lib function
```

`resolveActiveOrg` is worth reading closely. The cookie holds an
organisation id, but the cookie is not trusted: the membership is
re-verified on every request against the `members` table, and a cookie
pointing at an organisation the user has since left is ignored. The
cookie exists only to make the choice sticky between requests, not to
authorise anything.

The same middleware chain has two sibling entry points for the other two
kinds of user in the system:

- **Service providers**sign in against a separate session namespace
  (`tidy_sp_session`), with their own tables, their own middleware, and
  invite-only accounts.
- **Customer portal users**sign in against `customer_portal_sessions`,
  by magic link or by password, and see only their own documents.

The three namespaces are mutually exclusive. A crew member is not an
office user, and a customer is not an employee.

---

## 4. The data model

### Tenancy

Every organisation-scoped table carries an `orgId` column (SQL column
`org_id`). The tables group into these domains:

| Domain | Tables |
|---|---|
| Identity | `user`, `session`, `account`, `verification`, `two_factor`, `auth_rate_limits` |
| Organisation | `organizations`, `members`, `permission_grants`, `org_invites`, `org_sso_config`, `org_sso_idp` |
| Bidding | `bids`, `bid_line_items`, `bid_attachments`, `bid_templates`, `bids_followups`, `bid_share_tokens`, `chat_sessions` |
| Pricing | `price_profiles`, `building_templates` |
| CRM | `customers`, `prospects` |
| Buildings | `buildings`, `areas`, `building_measurements`, `scan_photos` |
| Contracts | `contracts` |
| Invoicing | `invoices`, `invoice_line_items`, `payments`, `invoice_reminders`, `email_log`, `late_invoices` |
| Billing | `stripe_events`, `stripe_metered_events`, `usage_events`, `usage_rollups`, `trial_events`, `migration_requests` |
| Scheduling | `schedule_entries`, `crews`, `crew_members`, `crew_membership_history`, `time_entries`, `job_photos`, `route_optimizations` |
| Service providers | `service_providers`, `service_provider_credentials`, `service_provider_assignments`, `service_provider_audit_log`, `service_provider_invites`, `service_provider_sessions`, `service_provider_clock_events`, `service_provider_notes`, `service_provider_photos` |
| Customer portal | `customer_portal_sessions`, `customer_portal_audit_log`, `customer_invites`, `customer_credentials`, `customer_messages` |
| Notifications | `notifications`, `notification_preferences`, `outbound_emails` |
| Operations | `audit_log`, `concierge_tickets`, `lead_list_runs`, `dashboard_layouts` |

### Enforcing the partition

The partition is enforced in four independent layers, described in the
README. The layers worth understanding here:

**The helper.**`app/src/lib/db-safety.ts` exports `queryByOrg`,
`updateByOrg`, and `deleteByOrg`. Each applies the `orgId` predicate
before handing back the Drizzle builder, and `updateByOrg` exposes only
`.set`, so a caller cannot drop the filter. The parameter type is
`SQLiteTable & { orgId: AnyColumn }`: a table without an organisation
column cannot be passed, and the compiler says so.

**The CI guard.**`app/scripts/ci-guard-raw-queries.ts` parses the
route handlers, the library, and the cron entrypoint, and fails the
build if it finds a raw query against an organisation-scoped table
without the filter. It runs as the first half of `pnpm test`.

**The triggers.**Migrations `0058` and `0059` install triggers that
`RAISE(ABORT, ...)` on any insert or update that leaves `org_id` null.

**The detector.**`app/src/lib/anomaly-detector.ts` runs nightly and
looks for one actor or one IP address touching many organisations, and
for failed cross-tenant access attempts.

### Migrations

90 SQL files, 87 of them in the journal
(`app/migrations/meta/_journal.json`). The journal is maintained by
hand — see [`docs/MIGRATIONS.md`](MIGRATIONS.md) for why, and for the
idempotent runner that applies them.

---

## 5. Authorisation

Two separate mechanisms, deliberately not merged.

**Authentication**is better-auth: email and password, Google, GitHub,
and Microsoft Entra ID, with TOTP two-factor and magic links. Sessions
live in the `session` table and can be listed and revoked from
`/app/settings/security`.

**Authorisation**is a capability matrix. `app/src/lib/permissions.ts`
defines 46 capabilities and 7 roles — `owner`, `admin`, `manager`,
`accountant`, `member`, `viewer`, and `crew` on a separate axis — and
resolves `can(role, capability)` in one place. A route asks for a
capability; it does not compare role strings.

Feature gating on top of that is a different concern again: a tier
gate answers "does this organisation pay enough for this feature", and
is resolved through `getOrgEffectiveTier` and the `TIER_CAPS` table.

| Tier | Bids per month | Customers | Users |
|---|---|---|---|
| `free` | 10 | 15 | 1 |
| `solo` | unlimited | unlimited | 1 |
| `pro` | unlimited | unlimited | 5 |
| `business` | unlimited | unlimited | 12 |
| `corporate` | unlimited | unlimited | 30 |

Seat count is the only cap on a paid tier. The cap is enforced on
insert, so a race cannot push an organisation past its limit.

---

## 6. The proposal pipeline

This is the part of the system that closes a sale, so it is worth
following end to end.

```
a building's areas (square feet)
  │
  ├─▶ lib/bidding/calculator.ts   calculateBid()
  │     areas + price profile ──▶ hours, labour cost, consumables, margin
  │
  ├─▶ lib/bid-tax.ts              computeBidTotals()
  │     ──▶ subtotal, tax, total
  │
  ├─▶ lib/pdf-html.ts             renderBidProposalHTMLFromV3()
  │     ──▶ a self-contained HTML page: brand tokens inline, an embedded
  │         @page rule for Letter size, and a print button hidden by
  │         @media print
  │
  └─▶ routes/bids.ts
        POST /api/bids/:id/pdf    render, store the HTML in R2 under a key,
                                  return the key
        GET  /api/bids/:id/pdf    read the key from R2 and stream it back
        POST /api/bids/pdf/preview  the same, without a saved bid; the
                                  result is cached under a content-addressed
                                  key so the same input is rendered once
```

The response is `text/html`, not `application/pdf`. The Worker produces
the document; the browser's print dialog produces the PDF. The reason
is in [`docs/DECISIONS.md`](DECISIONS.md): the two libraries that could
render a PDF inside the Worker are either too primitive to lay out a
Proposal (`pdf-lib`) or require WebAssembly, which the Workers
isolate does not allow (`@react-pdf/renderer`).

A bid with more than 16 line items is rejected — a proposal that long
needs the long-bid template, and silently rendering an unreadable
document is worse than refusing.

---

## 7. Realtime

One Durable Object per organisation (`ORG_REALTIME`), reached through
the binding rather than by a separate service. The application pushes
an event into the object's storage and fans it out to the open
connections for that organisation.

The per-organisation sharding is what makes this safe: an event can
only ever be delivered to the organisation whose object received it.

---

## 8. The marketing site

Eight HTML pages and one stylesheet, hand-written: no framework, no
build step, no bundler. `app/public/index.html` is 2,315 lines and
`app/public/tidy.css` is 2,245 lines.

That is a deliberate choice for a pre-launch product with no traffic:
there is nothing to gain from a framework, and the site is served
directly from the Worker's asset binding. The one dynamic piece is the
pricing page's calculator, which is a small inline script over a
`TIER_CATALOG` array.

---

## 9. The iOS client

`ios/TidyGo/` is a native SwiftUI application — no web view — targeting
iOS 17. 63 Swift files, about 20,000 lines. It is an XcodeGen project:
`project.yml` is the source, `TidyGo.xcodeproj` is generated.

| Module | What it holds |
|---|---|
| `App/` | The app entry point, root navigation, entitlements |
| `API/` | The API client, the endpoint builder, the response models |
| `Auth/` | The session manager and the role mapping |
| `Modules/Camera/` | Photo capture for job photos |
| `Modules/GPS/` | Location and check-in |
| `Modules/OfflineCache/` | The local cache for field work without signal |
| `Modules/Scanner/` | The AR scanner, the RoomPlan processor, the USDZ exporter |
| `Scanner/` | The scanner views and the scan result model |
| `Tabs/` | The four tabs, plus the bid editor and the scanner wizard |

The scanner is the interesting one: ARKit and RoomPlan capture a room,
`RoomPlanProcessor` turns that into a `ScanResult` with per-category
areas, and the result becomes the input for a bid. The session
lifecycle rules — which are subtle, and which cost several failed
attempts to get right — are documented in [`docs/IOS.md`](IOS.md).

---

## 10. Testing

196 test files, 3,822 tests. The suite runs in about eight seconds.

| Kind | What it does |
|---|---|
| **Source-read tests** | Read a source file and assert it contains a specific string. The dominant style. Cheap, fast, and they pin an invariant that a refactor would otherwise break silently |
| **Unit tests** | Call a library function and assert on the result |
| **Integration tests** | Mount the Hono app against a mock D1 driver and exercise the routes |
| **Guard tests** | Assert that a rule stays in place — for example, that `pnpm db:migrate:prod` still invokes the idempotent runner, or that no WebAssembly import reaches the bundle |

The mock D1 driver is the reason integration tests are possible at all:
`app/test-stubs/cloudflare-workers.mjs` stands in for the one part of
the Cloudflare runtime that cannot resolve under Vitest.

The guard tests are the ones that carry the most weight over time. They
are cheap, and they turn a convention into an enforced rule.

---

## 11. Guardrails

Two scripts run in `postinstall`, `predeploy`, and `pretest`.

**`app/scripts/typo-preflight.mjs`**scans the repository for a known
misspelling of the project's own name, and checks the working directory,
the command line, and the paths of the files about to be changed. The
reason is filesystem behaviour rather than spelling: macOS filesystems
are case-insensitive but not typo-tolerant, so a misspelled directory
in a path creates a *second* directory that silently swallows writes.

**`app/scripts/pci-guard.mjs`**fails the build if raw card fields or
direct Stripe charge calls appear in production source. The product
never handles card data, and this is what keeps that true.

A third guard is a test rather than a script:
`app/scripts/ci-guard-raw-queries.ts` is the raw-query guard described
above, and it runs as part of `pnpm test`.

---

## 12. Deployment

`wrangler deploy` publishes the Worker to `tidyhq.app` and
`www.tidyhq.app` as custom domains, then runs the cache purge. The
staging environment deploys to a separate Worker with its own D1
database.

Secrets are set with `wrangler secret put` and never appear in
`wrangler.toml`. `app/.dev.vars` holds local development secrets and is
git-ignored; `app/.dev.vars.example` is the template, and every value
in it is optional — each integration degrades to a disabled feature
rather than a crash when its secret is absent.

The continuous integration pipeline is in
[`.github/workflows/ci.yml`](../.github/workflows/ci.yml): typecheck,
lint, and the test suite on Node, the iOS build and its tests on
macOS, and a secret scan over the whole history.
