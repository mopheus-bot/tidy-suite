# FUTURE-WORK.md — Future milestones, gap list, and the revenue review trigger

> **Status (2026-08-15):** PLAN. This doc captures the work that's NOT in the H0-H10 scope (per [`DB-HARDEN.md`](./DB-HARDEN.md)) but is part of the v2 roadmap + post-launch strategy. Includes the 6 gaps identified during the pre-launch review, the 2 future-milestone docs that need to be written before M2 and M4, and the trigger for the post-launch revenue review.
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-15).
> **Supersedes:** the v2 M2+ "what's next" notes that were scattered across archive/IA-V3.md, V2-PLAN.md, and the per-H docs. This doc is the umbrella for future scope.
> **Pairs with:** [`DB-HARDEN.md`](./DB-HARDEN.md) (H0-H10 — the foundation layer); [`V2-PLAN.md`](./archive/2026-08-closed-sessions/V2-PLAN.md) (M0-M5 — the feature layer); [`RBAC.md`](./RBAC.md), [`TIER-AUDIT.md`](./TIER-AUDIT.md), [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md), [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) (the canonical specs that all future work builds on); [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) and [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) (the marketing + acquisition strategy that runs in parallel with the engineering work).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 What this doc is

A capture of the work that lives OUTSIDE the H0-H10 scope but is still on the v2 roadmap. Three categories:

1. **The 6 gaps** that emerged from the pre-launch review — features that the H0-H10 work doesn't address but that the launch needs (or will need soon)
2. **The 2 future-milestone docs** — `M2-MOBILE-BIDDING.md` and `M4-CHECKLISTS-INSPECTIONS.md` — that need to be written before those milestones can start
3. **The revenue review trigger** — the post-launch step that re-evaluates cost analysis + pricing structure (the user's request: "we need a step at the end of all of this to re-evaluate our realistic cost analysis and our pricing structure")

This doc is the "everything that comes after H0-H10" reference. It gets updated as the roadmap evolves.

### 0.2 What this doc is NOT

- **NOT a roadmap.** The roadmap is [`DB-HARDEN.md`](./DB-HARDEN.md) §0.3 (H0-H10) + [`V2-PLAN.md`](./archive/2026-08-closed-sessions/V2-PLAN.md) (M0-M5). This doc is a complement.
- **NOT a sprint plan.** Each item in this doc is a future trigger, not a current commitment.
- **NOT the marketing plan.** Marketing is in [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) and [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md). This doc only cross-references them.
- **NOT a re-spec of the H0-H10 work.** The H0-H10 specs are locked. This doc is the gap analysis + future work, not a re-spec.

### 0.3 The 11-PR roadmap recap (H0-H10)

For context, the foundation layer:

| PR | Title | Effort | Ships |
|---|---|---|---|
| H0 | RBAC refactor | ~1 week | First |
| H1 | Login UX | ~1-2 weeks | H0 |
| H2 | Service providers | ~1-1.5 weeks | H0 (parallel with H1) |
| H3 | Audit log UI | ~3-5 days | H0 + H1 + H2 |
| H4 | queryByOrg + CI guard | ~2-3 days | H3 |
| H5 | Realtime | ~1-2 weeks | H4 |
| H6 | RLS recheck | ~1-2 days | H5.2 |
| H7 | Customer role | ~3-5 days | H0 (parallel with H1) |
| H8 | Email preview | ~1-2 weeks | H3 (parallel with H5) |
| H9 | Notifications | ~1-2 weeks | H3 (parallel with H5 + H8) |
| H10 | Onboarding tour | ~1 week | H0 (parallel with H8) |

**Total: ~10 weeks, +231 tests, 1291 running total.**

After H0-H10 ship, the v2 M2+ foundation is done. The next layer is the feature scope (M0-M5) + the marketing/acquisition push.

---

## 1. The 6 gaps (prioritized)

### 1.1 Gap 1: Error states + edge cases (MEDIUM, ~3-5 days)

**The gap:** the H0-H10 UI specs cover happy paths. What about:
- **Network failure during H8 email preview send** — the composition is in `outbound_emails` with status=`sending`; how does the UI recover? (recoverable: a cron job re-tries failed sends; the UI shows "sending..." with a retry button)
- **D1 transaction failure** — exactly what PR5 was about; D1 doesn't support `db.transaction()`; the H8 batch refactor is the workaround
- **Conflicting concurrent edits** — two users editing the same bid at the same time; last writer wins, no warning
- **Rate limits** — H1 adds rate limit on auth; what about API rate limits for the public API in Phase 5?

**Recommendation:** add a "failure modes" section to each H doc. Not a new PR — just doc updates. ~1 day per H doc. Then add the failure-mode tests to the live-verify scripts.

**Priority: MEDIUM.** Real bug surface, but each failure mode is rare.

### 1.2 Gap 2: A11y for the new UI surfaces (MEDIUM, ~3 days per H)

**The gap:** there's an `A11Y-SWEEP.md` doc, but the new UI surfaces (3 dashboards, role chips, capability matrix, email preview, customer portal wow moment, notification bell, onboarding tour) need explicit a11y testing. Screen reader support, keyboard nav, focus management, color contrast for the role chips.

**Recommendation:** add an a11y audit pass per H PR. Each H PR's `live-verify-prH*.ts` script includes:
- A screen reader check (NVDA or VoiceOver)
- A keyboard-only navigation check
- A color contrast check (the role chips, the event pills, the scope badges)
- A focus management check (modal traps, return focus after close)

**Priority: MEDIUM.** Required for SOC 2 readiness. Defer to a future doc update, but include in every H's live-verify script.

### 1.3 Gap 3: Public API spec (Phase 5 of CUSTOMER-PORTAL.md) (LOW, ~1 week when needed)

**The gap:** CUSTOMER-PORTAL.md Phase 5 lists the endpoints (POST /api/v1/bids, etc.) but no detailed spec. The auth model (per-org API key, scopes), rate limits (1000 req/hr per key), webhook retry (3 attempts, exponential backoff), sandbox environment — all sketched, not detailed.

**Recommendation:** when Corporate customers ask for the API, write a dedicated `API.md` doc. The CUSTOMER-PORTAL.md Phase 5 placeholder is enough for now.

**Priority: LOW.** No customer has asked yet.

### 1.4 Gap 4: SOC 2 / GDPR / HIPAA (LOW → CRITICAL, multi-month)

**The gap:** none of the new docs cover compliance. SOC 2 is a multi-month audit. GDPR requires data export + deletion (the customer can request "all my data" or "delete my account"). HIPAA requires specific security controls (encryption at rest, BAAs, etc.).

**Recommendation:** add a `COMPLIANCE.md` doc that captures the current state + the gaps. ~1 day. Then revisit when an enterprise customer demands SOC 2.

**Priority: LOW (but becomes CRITICAL when the first enterprise customer demands it).** SOC 2 is a 6-month audit. HIPAA is a similar timeline. GDPR is faster (the data export + deletion flows are doable in 1-2 weeks).

**The triggers:**
- An enterprise customer asks for SOC 2 in a procurement questionnaire → start the audit
- An EU customer asks for GDPR data export → build the data export flow
- A healthcare-adjacent customer asks for HIPAA → evaluate whether to pursue it (it's a significant investment)

### 1.5 Gap 5: Future-milestone docs (M2, M4, M5) (when ready)

**The gap:** V2-PLAN.md has M0-M5, but only M3 has a dedicated spec (`archive/V2-M3-SCHEDULING-TIMEKEEPING.md`). M2, M4, M5 are not in dedicated docs.

**Recommendation:** when each milestone is ready to start, write a dedicated spec:
- `M2-MOBILE-BIDDING.md` — mobile-first bidding mode. The bid form is redesigned for one-handed phone use. The bid is sent via the H8 email preview. The bid signature is via the H7 customer portal. Probably 2-3 weeks of work + 1 week of design.
- `M4-CHECKLISTS-INSPECTIONS.md` — checklists + inspections + native iOS shell. The checklists are a new entity (cleaning checklist, inspection checklist, completed-by, photo evidence). The native iOS shell is a Swift app that wraps the web app. Probably 3-6 months of work.
- `M5-?` — TBD. Likely "advanced CRM" or "automation" or "AI assistant" or "multi-org operator dashboard." Will be defined when M4 is closer to done.

**Priority: when ready to start each milestone.** The M2 spec should be written when H0-H8 are about 50% done. The M4 spec can wait until M2 is about 50% done.

### 1.6 Gap 6: The "revenue review" step (the post-launch financial re-evaluation) — DONE 2026-08-21, v0.10.31

**The user's request:** "we need a step at the end of all of this to re-evaluate our realistic cost analysis and our pricing structure - what's our bottom line, and how do we evenly spread?"

**The trigger:** after H0-H10 ship, with 30 days of real cost data.

**Status: DONE 2026-08-21.** The revenue review triggered early (the H0-H10 + M3.5 ships + the 2026-08-21 ZenMaid per-seat competitive shift gave us the cost + competitor data we needed). The deliverable is [`PRICING-V4.md`](./PRICING-V4.md), which supersedes the v3 model (DESIGN.md §6) and locks:

**The deliverable:** a `docs/PRICING-REVIEW.md` doc (or update TIER-AUDIT.md with a "cost analysis" section) that captures:
1. **The bottom line** (current state): $X revenue, $Y cost, $Z margin
2. **The per-tier breakdown** (the cost-per-tier table from [`TIER-AUDIT.md`](./TIER-AUDIT.md) §4.2, with actuals)
3. **The "even spread" target** (75-90% margin across paid tiers)
4. **The overage model** (usage-based add-ons for heavy users; e.g. heavy LLM users on Corporate who exceed the 500+ AI drafts/mo cap)
5. **The annual pricing** (10-20% discount for annual, locks in revenue, reduces churn)
6. **The "+" floor pricing for Corporate** — **DONE in v3 (2026-08-18)**: the per-user overage is now $1.50/user beyond 100, linear, no bulk discount. Heavy users (1,000+ bids/mo) trigger the per-user overage; the floor is $119/mo for the first 100 users. See [`DESIGN.md`](./DESIGN.md) §6.3 + [`PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) v3 entry.
7. **The cost trends** (LLM costs are dropping, but the new features add cost — the Realtime DOs, the email preview table, the customer portal storage, the notifications table)

**The timing:**
- H0-H10 ship (~10 weeks from start)
- 30 days of real cost data (~14 weeks from H0 start)
- 1 week to write the doc (~15 weeks from H0 start)
- Total: ~4 months from H0 start

**The doc becomes the input to the v3 pricing structure** (if we change anything) or the validation that the current structure works (if we don't).

**Priority: SCHEDULED.** Trigger is 30 days after H0-H10 ship.

### 1.7 Gap 7: M3.5 field-ops follow-ups — ALL SHIPPED

**Status:** All 10 M3.5 follow-up rows in this gap are DONE. The single canonical reference for what shipped, when, and which PR/commit/version carries the work is [`M3.5-FIELD-OPS.md`](./M3.5-FIELD-OPS.md) §6 (implementation-order table + closeout entries) and `INDEX.md` "Recent changes (last 7 days)" (the per-day changelog). Per-PR commit hashes + live-verify scripts live in the closed-session archive (`docs/archive/2026-08-closed-sessions/IA-V3-implementation-log.md` for the M3.5 PR series, `DB-HARDEN-implementation-log.md` for the H0–H10 foundation they stacked on top of). No duplication here.

**Future M3.5-style work:** when the next field-ops milestone (M6, M4 checklists, M5 advanced CRM) is scheduled, copy this stub pattern — the canonical list-of-items lives in the spec doc, the per-PR history lives in the archive, the per-day ship log lives in INDEX.md.

### 1.8 Gap 8: Tooling guard rails for cross-session agent continuity (DONE 2026-08-20, v0.10.20)

**The gap:** agents (both AI and human) make the same cross-session mistakes: typing `motheus` instead of `tidy` (h/o swapped — the agent has done this 3+ times across the project lifetime, each time auto-creating an empty `~/Documents/motheus-software/` directory that silently swallows file writes); running `wrangler deploy` without `--domains www.tidyhq.app` (silently drops the www binding); etc. The cost is hours of cleanup + the risk of data loss in the typo'd directory.

**The fix:** structural guards that fail loud at the earliest possible moment.

- **Typo-preflight guard (shipped 2026-08-20 as v0.10.20):** `app/scripts/typo-preflight.mjs` runs 6 checks (pwd, REPO_ROOT, argv, typo-dir existence, bare typo word in source, git status paths, canonical-root identity) and exits non-zero on any failure. Wired into package.json `postinstall` (which also installs the git pre-commit hook via `scripts/install-git-hooks.sh`), `pretest`, `predeploy`, plus the git hook itself. 27 source-read lock-in tests in `app/src/__tests__/typo-preflight.test.ts`. The typo dir was deleted in this session; the guard catches any future auto-creation.
- **Wrangler multi-domain (existing, AGENTS.md §"Deploy"):** documented the `--domains` flag and warned about the silent www-binding-loss failure mode.
- **Migration runner + drift repair (existing, `app/migrations/AGENTS.md`):** the idempotent runner is d1_migrations-as-source-of-truth; drift repairs apply via `wrangler d1 execute --file=` directly + the documented recipe.

**Pattern for future guards:** when a repeated mistake costs ≥30 minutes to recover from, ship a script that catches it at the entry point (postinstall / pretest / predeploy / git hook). Lock the script in with source-read tests. Document the failure mode + the script in AGENTS.md so future agents know it exists.

**Priority: DONE.**

### 1.9 Gap 9: Pricing model evolution (post-launch, ongoing)

**The gap:** the pricing model will keep evolving as we get real usage data, real churn data, and real competitor moves. PRICING-V4 is the 2026-08-21 baseline; v4.1 (code implementation), v4.2 (annual pricing), and v5+ (next-iteration) are all forward-looking.

**Trigger:** quarterly review (every 90 days) of:
- Per-tier cost basis (Cloudflare + Resend + Stripe + DocuSeal rates may change)
- Competitor pricing (ZenMaid per-seat rates, Jobber tier bumps, Housecall Pro feature additions)
- Usage distribution (Solo vs Pro vs Business vs Corporate + Free tier churn)
- Churn by upgrade trigger (Solo→Pro, Pro→Business, Business→Corporate)

**The deliverable:** v5 (or v4.x patches) of PRICING-V4.md, with the same canonical-doc structure.

**Priority: ONGOING.**

### Gap summary (the 10)
| # | Gap | Priority | Effort | Trigger |
|---|---|---|---|---|
| 1.1 | Error states + edge cases | MEDIUM | 3-5 days (doc updates + tests) | Add to each H's live-verify script |
| 1.2 | A11y for new UI | MEDIUM | 3 days per H | Add to each H's live-verify script |
| 1.3 | Public API spec | LOW | 1 week when needed | First Corporate customer asks |
| 1.4 | SOC 2 / GDPR / HIPAA | LOW → CRITICAL | multi-month | First enterprise customer asks |
| 1.5 | M2, M4, M5 spec docs | when ready | varies | When the milestone is ready to start |
| 1.6 | Revenue review (PRICING-V4.md) | DONE | 1 session (v0.10.31) | Shipped 2026-08-21 |
| 1.7 | M3.5 field-ops follow-ups | SCHEDULED | 2-3 weeks | When M3.5 cap ships to prod clean |
| 1.8 | Tooling guard rails | DONE | 1 session (v0.10.20) | Shipped |
| 1.9 | Pricing model evolution | ONGOING | 1 day/quarter | Quarterly review |
| 1.10 | /api/billing seat-metering 500 | MEDIUM | ~1 day | **DONE 2026-08-21, v0.10.38** — root cause was Hono route composition: the 4 v4.1 PR-B routes were registered on `api` AFTER `billing.route('/', api)`, leaving them invisible at runtime. Fix moves the route composition call to the end of `routes/billing.ts` + 11 source-read lock-in tests in `billing-route-composition.test.ts` + comment block. Live verified 2026-08-21: all 4 endpoints return 200 on tidyhq.app. The pre-existing `err.statusCode as 502 | 503 | undefined ?? 502 as 502` TypeScript-noise was also replaced with a clean `err.statusCode === 503 ? 503 : 502` mapping. |

### Gap 10 (CLOSED 2026-08-21, v0.10.38): `/api/billing/upcoming-invoice` + `/seat-add` + `/seat-remove` returned HTTP 500 on prod

**Closed.** Root cause was Hono route composition order in `app/src/routes/billing.ts`. The v4.1 PR-B commit (PR-B shipped v0.10.33 on 2026-08-21) added 4 new routes to `api` — `POST /seat-add`, `POST /seat-remove`, `POST /metered-event`, `GET /upcoming-invoice` — but did so AFTER the `billing.route('/', api)` call that composed `api` into the parent `billing` router. Hono's `route()` call binds a snapshot of the sub-router's routes at call time, so any `api.post/get/...` calls made AFTER the call were invisible to the parent app. At runtime, hitting any of the 4 URLs fell through to Hono's not-found path, which produced the cryptic `HTTP 500: {"error":"internal_server_error","message":"Responses may only be constructed with status codes in the range 200 to 599, inclusive."}`. Future agents: Hono's `route()` is a snapshot binding.

**Fix:** moved the route composition call (`const billing = new Hono(); billing.route('/', api); export default billing;`) to the END of `routes/billing.ts`, AFTER every `api.*` registration. Added a block comment at the old composition point documenting the bug + the rule ("register ALL routes on `api` first, THEN call `billing.route('/', api)` exactly once, AFTER every `api.*` registration"). Added 11 source-read lock-in tests in `app/src/__tests__/billing-route-composition.test.ts` that pin the structural ordering (4 sections: §1 structural ordering, §2 all 4 v4.1 PR-B routes exist on api, §3 the route-composition comment documents the bug + names the 4 routes, §4 skeleton for LIVE=1 integration test).

**Side cleanup:** the pre-existing `err.statusCode as 502 | 503 | undefined ?? 502 as 502` TypeScript-noise in both `/seat-add` and `/seat-remove` catch blocks (lines 511 + 553 in pre-fix billing.ts) was replaced with a clean `const status = err.statusCode === 503 ? 503 : 502;` — the prior expression parsed as a type position (the `as 502` was a type cast on a value), which worked by accident but was unreadable + could have hidden downstream issues. The intent was always "preserve 503 if Stripe is down, default to 502 otherwise"; the fix makes that explicit.

**Live verified 2026-08-21** on `tidyhq.app` (Worker `deadbeef-0000-4000-8000-000000000002`): `/api/billing/upcoming-invoice` returns `{orgId, periodStart, periodEnd, baseCents:14900, overageCents:0, totalCents:14900, netSeats:0, perSeatCents:199}` for the bot org; `/api/billing/seat-add` + `/seat-remove` + `/metered-event` return `{ok:true, eventId, stripeReported:false}`. All 4 endpoints return HTTP 200 with real auth.

**D1 cleanup:** 2 test rows (`stripe_metered_events` for `test-member-123`) were deleted after the live verify.
| 1.2 | A11y for new UI | MEDIUM | 3 days per H | Add to each H's live-verify script |
| 1.3 | Public API spec | LOW | 1 week when needed | First Corporate customer asks |
| 1.4 | SOC 2 / GDPR / HIPAA | LOW → CRITICAL | multi-month | First enterprise customer asks |
| 1.5 | M2, M4, M5 spec docs | when ready | varies | When the milestone is ready to start |
| 1.6 | Revenue review (PRICING-V4.md) | DONE | 1 session (v0.10.31) | Shipped 2026-08-21 |
| 1.7 | M3.5 field-ops follow-ups | SCHEDULED | 2-3 weeks | When M3.5 cap ships to prod clean |
| 1.8 | Tooling guard rails | DONE | 1 session (v0.10.20) | Shipped |
| 1.9 | Pricing model evolution | ONGOING | 1 day/quarter | Quarterly review |

---

## 2. The M0-M5 future-milestone map

The v2 roadmap has 6 milestones. The new structure (H0-H10) is the foundation. The M0-M5 milestones are the features.

| Milestone | Scope | Mapped to | Status | Doc |
|---|---|---|---|---|
| **M0** | ACH payments + AI bid review | Not in new docs | ACH: not started. AI bid review: Levels 1+2 shipped (LLM-SHIFT-PLAN.md), Level 3 in BID-GENERATOR.md | (none — split between ACH and AI bid review docs) |
| **M1** | Customer portal + email/SMS sequences | **H7** (customer role) + CUSTOMER-PORTAL.md Phases 1-5 | Phase 1 SHIPPED. Phases 2-5 specced. H7 adds the auth model. | [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) |
| **M2** | Mobile-first bidding mode | **Not in new docs** | No dedicated doc. UI-UX-ROADMAP §4.8 has "mobile-first" as a principle. | **NEEDS DOC: `M2-MOBILE-BIDDING.md`** |
| **M3** | Scheduling + timekeeping | **archive/V2-M3-SCHEDULING-TIMEKEEPING.md** + TIER-AUDIT §3.2 | **Partially shipped (2026-08-19).** Schema + crew_id + recurring materialization shipped in v2 M1 PR3. Gate moved to Business+ on 2026-08-19 (TIER-AUDIT §3.2). Field-ops UX (drag-and-drop, photos, GPS, route opt) lands in M3.5. | [`archive/V2-M3-SCHEDULING-TIMEKEEPING.md`](./archive/V2-M3-SCHEDULING-TIMEKEEPING.md) + [`M3.5-FIELD-OPS.md`](./M3.5-FIELD-OPS.md) (pending) |
| **M4** | Checklists + inspections + native iOS shell | **Not in new docs** | No dedicated doc. The native iOS shell is a major surface (3-6 months). | **NEEDS DOC: `M4-CHECKLISTS-INSPECTIONS.md`** |
| **M5** | Unknown | **Not in new docs** | V2-PLAN.md stops at M4. M5 is likely "advanced CRM" or "automation" or "AI assistant." | TBD |

**The H0-H10 work is a layer, not a replacement for M0-M5.** H0-H10 ships first (the auth + security + UX foundation). M0-M5 then ship on top, each using the new role model, capability matrix, email preview, notifications, onboarding.

**The dependency graph:**

```
H0 (RBAC)            ─┐
H1 (Login UX)         │
H2 (Service Providers)│── Foundation layer
H3 (Audit log UI)     │   (~10 weeks)
H4 (queryByOrg)       │
H5 (Realtime)         │
H6 (RLS recheck)      │
H7 (Customer role)    │
H8 (Email preview)    │
H9 (Notifications)    │
H10 (Onboarding)     ─┘
        │
        ▼
M0 (ACH + AI bid)    ─┐
M1 (Customer portal)  │  ← mostly there (H7 + CUSTOMER-PORTAL.md)
M3 (Scheduling)       │── Feature layer
M2 (Mobile bidding)   │   (TBD per milestone)
M4 (Checklists + iOS) │
M5 (?)               ─┘
        │
        ▼
+ Marketing (MARKETING-REFRESH.md)
+ AEO/SEO (AEO-SEO-STRATEGY.md)
+ Revenue review (PRICING-REVIEW.md, ~4 months from H0 start)
+ SOC 2 (when first enterprise customer asks)
```

---

## 3. The marketing + AEO/SEO strategy (cross-cutting)

The marketing + acquisition work runs in parallel with the engineering work. Two new docs:

- [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) — the marketing-side refresh (story + landing page + trust signals + competitive positioning)
- [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) — the AEO (Answer Engine Optimization) + SEO (Search Engine Optimization) strategy

**These are not engineering work — they're marketing work.** But they need to ship in parallel with the H0-H10 work because:
- The new landing page + new story needs to launch when the new features ship (so the marketing claims match the product)
- The AEO/SEO strategy needs to start before the features ship (so the content marketing has a head start)
- The revenue review needs the marketing data (conversion rate, CAC, LTV per tier)

**The timing:**
- H0-H10 ship (~10 weeks from start)
- Marketing refresh + AEO/SEO start in parallel (week 1 of H0)
- Marketing refresh ships when H0-H10 ship (week 10)
- AEO/SEO is ongoing (content production is a continuous effort)
- Revenue review: 30 days after H0-H10 ship (week 14)

---

## 4. The 4-step post-launch review (the "we shipped" sequence)

After H0-H10 ship, the next 4 steps are:

### Step 1 (week 10-11): Post-launch live-verify pass
- Every H has a live-verify script that ran during the PR
- Run all 11 live-verify scripts in sequence
- Confirm every feature works end-to-end
- The 1060 → 1291 tests + the live-verify confirm the foundation is solid

### Step 2 (week 11-12): Marketing refresh ship
- New landing page + new story goes live
- AEO/SEO content calendar starts producing
- The marketing claims match the product (per the H0-H10 work)

### Step 3 (week 14): Revenue review (per Gap 6)
- 30 days of real cost data
- `docs/PRICING-REVIEW.md` written
- Per-tier cost analysis + overage model + annual pricing + "+" floor pricing
- Decision: keep current pricing, adjust some tiers, or add usage-based add-ons

### Step 4 (week 15+): M0-M5 work begins
- M0: ACH + AI bid review (some already shipped)
- M2: Mobile-first bidding mode (the new `M2-MOBILE-BIDDING.md` doc is written first)
- M4: Checklists + iOS shell (the new `M4-CHECKLISTS-INSPECTIONS.md` doc is written when M2 is about 50% done)
- Each milestone uses the H0-H10 foundation

---

## 5. Open questions (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| F1 | §1.1 — Add error-state doc updates to each H's live-verify script, or wait for a real bug to surface? | **LOCKED 2026-08-15: Add to each H's live-verify script.** The "wait for a bug" approach is reactive; the upfront doc + test approach is proactive. | User |
| F2 | §1.2 — A11y for new UI: include in each H's live-verify, or do a single a11y pass after all H ship? | **LOCKED 2026-08-15: Include in each H's live-verify script.** Catching a11y issues at PR time is cheaper than a sweep after. | User |
| F3 | §1.4 — SOC 2 audit: start now, or wait for the first enterprise customer asking? | **LOCKED 2026-08-15: Wait for the first enterprise customer asking.** SOC 2 is a 6-month audit and $50-100K. Start it when revenue justifies. | User |
| F4 | §1.5 — M2 spec: write when H0-H8 are 50% done, or when M2 is ready to start? | **LOCKED 2026-08-15: Write when H0-H8 are 50% done (~week 5).** Lets us incorporate the role model + email preview + notifications into the M2 design. | User |
| F5 | §1.6 — Revenue review: 30 days after H0-H10 ship, or 60 days? | **LOCKED 2026-08-15: 30 days.** Enough data for a meaningful per-tier cost analysis. | User |
| F6 | §3 — Marketing refresh ship: when H0-H10 ship (week 10), or after 1 week of monitoring? | **LOCKED 2026-08-15: When H0-H10 ship.** Marketing claims match product on day 1. | User |

**Status: ALL 6 LOCKED 2026-08-15.** This doc is the umbrella for future work. The H0-H10 work is the foundation; the M0-M5 work is the features; the marketing + AEO/SEO work is the acquisition; the revenue review is the validation.

---

## 6. Sign-off

This doc is the umbrella for future work. Once the user signs off:
1. The 6 gaps are tracked (each has a trigger + a priority)
2. The 2 future-milestone docs (M2 + M4) get written at the right time
3. The marketing + AEO/SEO work starts in parallel with H0
4. The revenue review fires 30 days after H0-H10 ship
5. The M0-M5 work begins after the foundation is solid

The H0-H10 work is the foundation. M0-M5 are the features. Marketing + AEO/SEO are the acquisition. The revenue review is the validation. SOC 2 is the enterprise unlock. The whole thing is a ~6-month roadmap from H0 start to a fully-loaded v2 product with marketing + acquisition + revenue validation.
