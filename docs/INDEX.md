# docs/ — canonical index

Single source of truth for which doc to open. Every file in this tree is either **canonical** (read this), **archive** (don't read unless looking up history), or **pending** (write it before the milestone starts).

> **Reading order for a new agent/session:** PRODUCT.md → TIER-AUDIT.md → FUTURE-WORK.md → RBAC.md → M3.5-FIELD-OPS.md (the active milestone). Everything else is reference.
> **Reading order for a new dev onboarding (workstation setup):** app/README.md → app/migrations/AGENTS.md (the canonical migration handbook, updated 2026-08-19 with the prod-runner wiring contract) → `pnpm tsx app/scripts/idempotent-migrate.ts` if you hit "table already exists" on `pnpm db:migrate:local`. `pnpm db:migrate:prod` is now the runner by default — the raw wrangler escape hatch is `pnpm db:migrate:prod:wrangler`.

## Recent changes (last 7 days)

| Date | What | Where to read |
|---|---|---|
| 2026-08-19 | **M3.5 plan captured (3 user-direction PRs + future polish)** — the M3.5 spec (`docs/M3.5-FIELD-OPS.md`) was extended with §6 implementation order update (PR 1: bid popup action matrix + DocuSeal removal on bids; PR 2: move-to-schedule backend + popup button for won bids; PR 3: schedule/dispatch fusion into `/app/schedule?view=week|day` with the tier gate dropped to Business+), §5.1 page list (the unified schedule page replaces the two V3 sub-apps), §1.1 dispatch board (the day view of the unified page), and §12 future polish (extendable week view 3-4 weeks out, clickable day → daily view, recurring rules, route-opt polish, bid-pipeline → schedule cross-link). The 3 PRs are sequenced in order: PR 1 ships first (the matrix + DocuSeal removal), then PR 2, then PR 3. The schedule/dispatch fusion locks in the user's "one page, two views" answer to the dispatch-vs-schedule question. | `docs/M3.5-FIELD-OPS.md` §1.1 + §5.1 + §6 + §12 |
| 2026-08-19 | **fix/migration-prod-runner-route rebased + merged to main** (the 0075-aware rebase that closed out the v0.10.8 runner route fix). The branch had been cut before the team-invite fix landed (PR #1) + the M3.5 ships (PR #2), so a naive merge would have deleted migration 0075 from the journal and silently broken every team-invite / team-remove insert. Conflict resolution: combined the branch's new prod-runner narrative (d1_migrations tracking, skip-if-already-recorded, script wiring, Rule for new ALTER-only migrations) with main's 0075-specific content (splitStatements caveat, CHECK-constraint widening recipe) in `app/migrations/AGENTS.md`. Two commits squashed into one (the runner fix + the docs update) since the AGENTS.md conflict straddled both. 1 test fix in `v2-m2-plus-h7d8-session-closeout.test.ts` (version chain extended to 0.10.8 with the prod-runner route fix provenance). 2605/2605 tests pass. Branch force-pushed + merged to main, then deleted. | `app/migrations/AGENTS.md` + `app/src/__tests__/v2-m2-plus-h7d8-session-closeout.test.ts` |
| 2026-08-19 | **Migration prod-runner route fix** (the systemic fix for the 0072 incident): `pnpm db:migrate:prod` now invokes `scripts/idempotent-migrate.ts --remote` instead of raw `wrangler d1 migrations apply`. Runner extended to `INSERT OR IGNORE` into `d1_migrations` after every successful migration (keeps wrangler's tracker in sync). `:wrangler` escape hatch preserved on both prod + local scripts. 2 new lock-in tests in `migration-idempotency.test.ts`: (a) every ALTER-only migration must have the canonical "runner script" header, (b) `db:migrate:prod` must invoke the runner (catches a future revert). `app/migrations/AGENTS.md` rewritten to document the contract. Prod D1's `d1_migrations` table reconciled (0072/0073/0074 rows inserted manually post-incident). | `app/scripts/idempotent-migrate.ts` + `app/package.json` + `app/migrations/AGENTS.md` + `app/src/__tests__/migration-idempotency.test.ts` |
| 2026-08-19 | **Team-invite popup fix (carve-out from H8.3)** — user reported "I invited someone and they didn't get the email." Root cause: `routes/team.ts` POST `/api/orgs/:id/invites` was the H8.3 refactor's 4th call site (compose + 303 redirect to preview page). The roster's "Invite a teammate" popup on `/app/team/roster` submits via JS `fetch()`, which follows 303 redirects transparently — the popup saw the final 200 with no JSON body, toasted "Failed", and bounced to `/app/team` while the `org_invites` row was silently inserted without ever sending the email. The fix reverts the H8.3 swap for this one call site (the popup UI is the verification surface itself — email + role + explicit "Send invite" CTA, no body to edit, so the preview-and-send step adds no value). The 3 other H8.3 call sites (bid-sent, invoice-reminder, lost-bid re-engagement, customer-portal-invite) keep the compose + preview pattern. Companion fixes: (a) migration 0075 widens `email_log.type` CHECK constraint to include `'team_invite'` + `'team_remove'` (the prod D1 had a CHECK constraint added by an unrecorded wrangler execute; Drizzle's enum was TypeScript-only so the no-op migration 0075 didn't update the constraint and every insert failed at the DB layer — fixed by adopting the migration 0028 table-copy + DROP + RENAME recipe + recreating the 2 email_log triggers that get dropped with the table); (b) DELETE `/api/orgs/:id/members/:userId` writes a `team_remove` audit row to `email_log` for symmetry; (c) `routes/app-team-overview.ts` CTA flipped from `?invite=1` to `?invite=new` (the `?invite=1` deep-link silently did nothing — `entity-popup.ts` only treats `?invite=new` as the create-mode trigger); (d) cancel-invite + remove-member handlers in `app-team-roster.ts` use a new `reloadWithoutEntityParams()` helper that strips `?invite` / `?member` from the URL before reload (the plain `window.location.reload()` preserved the query param, the popup infra re-opened the popup for the now-deleted entity, the user landed on an empty form). 12 new lock-in tests + 3 legacy tests updated. 2602/2602 tests pass. 2 deploys: Worker `45564a30-…` (team-invite fix), Worker `8ab3da89-…` (reload fix). | `app/src/routes/team.ts` + `app/src/routes/app-team-roster.ts` + `app/src/routes/app-team-overview.ts` + `app/migrations/0075_email_log_team_types.sql` + `app/src/__tests__/v2-m3-5-team-invite-direct-send.test.ts` + `app/src/__tests__/v2-m2-plus-h8-3-call-site-refactor.test.ts` + `app/src/__tests__/v2-m2-plus-h8-4-tier-gates.test.ts` + `app/src/__tests__/v2-m1-pr1c-polish.test.ts` |
| 2026-08-19 | UI sweep: 3 fixes shipped together per user direction (visible unfinished copy / leaked IIFE / pill on login) — (1) `notificationBellScript()` IIFE leaked as visible text on every `/app/*` page (function returned bare IIFE without `<script>` wrapper; `page.ts` `renderShell` emitted it AFTER the main shell script's `</script>` so the browser parsed the 120-line IIFE as plain body text) — fixed by wrapping the return in `<script>...</script>` matching sibling `topbarPillScript()`; (2) `renderPortalShell` rendered the realtime topbar pill on `/portal/login` (the pill tried to open an SSE connection with no session cookie + showed "Connecting…" forever on the unauthenticated login surface) — fixed by gating the pill + its IIFE on `orgName` (a proxy for "customer is signed in"); the login page + customer settings sub-pages pass `orgName: null` per existing convention and don't need the pill; (3) "Monthly billing · annual coming in v2" / "— annual coming in v2" appeared on 4 tier cards across `/` (Solo, Pro) and `/pricing` (Solo, Business) — replaced with "Monthly billing" per the AGENTS.md "NO 'coming soon' on public-facing surfaces" rule. 3 new regression tests + 2 pre-existing tests updated. 2590/2590 tests pass. Deployed Worker `dc71a05e-…` (100% traffic). | `app/src/lib/notifications-client.ts` + `app/src/lib/portal-render.ts` + `app/public/index.html` + `app/public/pricing.html` + `app/src/__tests__/v2-m2-plus-h9-3-notification-bell.test.ts` + `app/src/__tests__/v2-m2-plus-h5-7-3-sp-customer-portal-pills.test.ts` |
| 2026-08-19 | M3.5 crew cap live-verified against tidyhq.app (10/10 assertions: 5 members under cap, 6th rejected with 422 crew_at_cap, size-override toggle, 6th add with override on, dispatch/board shape, 7th blocked after re-enforce, audit log + no-op short-circuit). Migration 0072 (crews.size_override) applied to prod D1. The `verify-m3-5-crew-cap.cjs` script is the live-verify home for this cap; the auth rate-limit bucket (5 failed → 15 min lock) requires manual clear between runs. | `app/scripts/verify-m3-5-crew-cap.cjs` |
| 2026-08-19 | M3.5 dispatch drag-and-drop ship (PR #2 — on top of the crew cap PR #1): day view (6am-10pm hourly buckets, crew-member columns, unassigned swimlane) + drag-drop (assign/unassign, time-shift, drop on job) + overlap validation (409 crew_conflict) + audit log `dispatch_updated` + `schedule_entry_updated` realtime event. Week view kept as `?view=week` for at-a-glance. 29 new source-read tests. The "crews as columns" view is deferred (the dispatch page uses per-crew-member columns; the dispatch/board endpoint from PR #1 is ready for the swap). | `app/src/routes/app-team-dispatch.ts` + `app/src/routes/schedule.ts` + `app/src/lib/realtime-client.ts` + `app/src/__tests__/v2-m3-5-dispatch-drag-drop.test.ts` |
| 2026-08-19 | M3.5 crew cap (5-member resource guard) ship: 5-member cap check on POST /api/crews/:id/members (422 crew_at_cap) + POST /api/crews/:id/size-override endpoint (owner/admin, audit-logged) + GET /api/crews/dispatch/board + '/app/team/crews' UI shows 'X of 5' badge + 'Allow more' / 'Re-enforce cap' buttons. 28 new source-read tests. | `app/src/routes/api-crews.ts` + `app/src/routes/app-team-crews.ts` + `app/src/__tests__/v2-m3-5-crew-cap.test.ts` |
| 2026-08-19 | Migration journal backfilled (idx 0–75 contiguous) + 22 hand-written migrations hardened with IF NOT EXISTS guards + new idempotent runner script + 17-case migration sanity vitest | `app/migrations/AGENTS.md` |
| 2026-08-19 | M3.5 schema shipped: geocoded_at, size_override, job_photos, route_optimizations (4 migrations + 2 Drizzle tables) | `docs/M3.5-FIELD-OPS.md` §3 + `app/src/__tests__/m3-5-schema.test.ts` |
| 2026-08-19 | v3 propagation: tier caps enforced on POST /api/bids + /api/customers (Free=10/15, Solo=25/20/2 users, Business=200/150/20); AI drafting now Business+ (was Corporate-only); Schedule gate moved Business+; org features JSON column for MFA exemption | `app/src/lib/tier-limits.ts` + `app/src/lib/org-features.ts` |
| 2026-08-18 | Marketing refresh ship (real screenshots + XSS hardening + effectiveTier tests) | `docs/MARKETING-REFRESH.md` |
| 2026-08-17 | H1.1 v4 SAML SSO ship (CF Access API refactor + SAML domain protection) | `app/src/routes/api-org-sso.ts` |
| 2026-08-17 | H9 Notifications + H10 Onboarding ship | `app/src/routes/api-notifications.ts` |

## Canonical (read these)

| Doc | Purpose | Status | Size |
|---|---|---|---|
| `AEO-SEO-STRATEGY.md` | Acquisition strategy (AEO + SEO content marketing). Runs in parallel with engineering. | PLAN | 28K |
| `BETA.md` | Beta cohort plan + design-partner outreach. | in flight | 12K |
| `BID-GENERATOR.md` | Bid Generator workspace/chat/AI spec + shipped PRs. | PR 0 + PR 1 + PR 3 shipped | 48K |
| `BRAND-VOICE.md` | TidySuite brand voice rules — required for any public-facing copy. | v2 locked 2026-08-10 | 6K |
| `CUSTOMER-PORTAL.md` | Customer portal Phases 1–5 spec. Phase 1 (DocuSeal wrapper) shipped. | Phase 1 shipped | 32K |
| `DB-HARDEN.md` | H0–H10 foundation layer spec — RBAC, login, SP, audit, queryByOrg, realtime, RLS, customer role, email preview, notifications, onboarding. Per-PR implementation logs in archive. | H0–H10 shipped | 478K |
| `DESIGN.md` | Canonical design system (brand tokens, components, page structure) + pricing model (v3). | v0.8 | 188K |
| `DOCUSEAL.md` | DocuSeal e-sign integration spec + native e-sign v2 plan. | shipped 2026-08-12 | 22K |
| `FUTURE-WORK.md` | Future-milestone umbrella: 6 gaps, M0–M5 status, post-launch revenue review trigger. | PLAN | 17K |
| `IA-V3.md` | V3 information architecture + topnav + popup pattern (canonical for V3 surfaces). Per-PR implementation log in archive. | DRAFT v0.9 | 145K |
| `ILLUSTRATION_LANGUAGE.md` | Illustration style guide for product mockups. | (no header) | 12K |
| `INDEX.md` | This file. | (meta) | 3K |
| `MARKETING-REFRESH.md` | Marketing refresh: story, landing, trust signals, competitive positioning. | (current) | 28K |
| `M3.5-FIELD-OPS.md` | **Active spec.** Field-ops UX: drag-and-drop dispatch, photos, GPS, route opt, team settings. | Q1–Q14 locked 2026-08-19 | 43K |
| `PRODUCT.md` | Canonical v1 scope + phasing + open questions + risks. | v1 in build | 23K |
| `RBAC.md` | Role model (7 roles) + capability matrix (41 caps). H0. | SHIPPED 2026-08-15 | 43K |
| `SECURITY-POSTURE.md` | Security controls (2FA, rate limits, secrets, audit). | (no header) | 16K |
| `TIER-AUDIT.md` | Tier-to-feature matrix + pricing jump review + customer role + per-org-required pattern. | PLAN | 42K |
| `UI-UX-ROADMAP.md` | V2 M2+ design surface (dashboards, role chips, capability matrix, email preview, notifications, onboarding). | PLAN, locked | 40K |
| `V2-M3-SCHEDULING-TIMEKEEPING.md` | M3 schema spec (schedule_entries, time_entries, crews, geofence). Schema shipped in v2 M1 PR3. | schema shipped; field-ops in M3.5 | 19K |

**Total canonical: 20 docs (~1.55MB, was ~1.85MB before PR 3).**

## Archived (`archive/2026-08-closed-sessions/`, historical only)

Don't open unless you're looking up historical context. **Total archived: 12 docs (~880KB).**

| Doc | Why archived |
|---|---|
| `archive/2026-08-closed-sessions/A11Y-SWEEP.md` | Passes 1–13 shipped; new passes go in IA-V3.md |
| `archive/2026-08-closed-sessions/BID-GENERATOR-pr1-polish-history.md` | PR 1 polish history (per-commit changelog) |
| `archive/2026-08-closed-sessions/DB-HARDEN-implementation-log.md` | H0–H10 per-PR implementation logs (commit hashes, deploy Worker IDs, live-verify scripts) |
| `archive/2026-08-closed-sessions/IA-V3-implementation-log.md` | V3 per-PR implementation logs (PR-0 through PR-G + v0.7.2–v0.7.12 polish deploys) |
| `archive/2026-08-closed-sessions/DASHBOARD-V2.md` | Dashboard refresh shipped 2026-08-12 |
| `archive/2026-08-closed-sessions/LLM-SHIFT-PLAN.md` | Levels 1+2 shipped; Level 3 lives in BID-GENERATOR.md |
| `archive/2026-08-closed-sessions/MARKETING-REFRESH.md` | Pre-redo version (root `MARKETING-REFRESH.md` is current) |
| `archive/2026-08-closed-sessions/NAV-RESTRUCTURE.md` | V2 topnav shipped; superseded by V3 in IA-V3.md |
| `archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md` | v2→v3 decision audit trail |
| `archive/2026-08-closed-sessions/PRICING-V2.md` | Pre-v3 pricing baseline; canonical in DESIGN.md §6 |
| `archive/2026-08-closed-sessions/V2-M1.md` | M1 milestone complete; per-PR changelog kept for history |
| `archive/2026-08-closed-sessions/V2-PLAN.md` | M0–M5 milestone map superseded by FUTURE-WORK.md |

## Future specs to write (per FUTURE-WORK.md §1.5)

- `M2-MOBILE-BIDDING.md` — mobile-first bidding mode. **Trigger:** H0–H8 ~50% done.
- `M4-CHECKLISTS-INSPECTIONS.md` — checklists + inspections + native iOS shell. **Trigger:** M2 ~50% done.
- `M5` — TBD (advanced CRM / automation / AI assistant / multi-org dashboard).
