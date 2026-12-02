# V2 Plan — Office-Side First, Crew-Side Second

> **Status:** proposal · 2026-08-10 (updated 2026-08-10 to reflect TidySuite rebrand + Corporate tier)
> **Author:** Morgan Getkin (AI-assisted; approved for release pending)
> **Pairs with:** [`V2-M1.md`](./V2-M1.md) (v2 M1 detail; **MILESTONE COMPLETE 2026-08-15**) · [`DB-HARDEN.md`](./DB-HARDEN.md) (H0-H10 — the v2 M2+ foundation: RBAC, login UX, service providers, audit log, queryByOrg, Realtime, RLS recheck, customer role, email preview, notifications, onboarding) · [`RBAC.md`](./RBAC.md) (H0 — the role model refactor) · [`TIER-AUDIT.md`](./TIER-AUDIT.md) (the pre-launch tier-to-feature + customer role + pricing jump review) · [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) (the canonical design refinement doc for H0-H10) · [`FUTURE-WORK.md`](./FUTURE-WORK.md) (the 6 gaps + M2/M4 future milestones + the revenue review trigger) · [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) (the marketing-side refresh) · [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) (the AEO + SEO strategy) · `PRODUCT.md` §4 (v2 feature inventory) · `DESIGN.md` §6.1 (tiering)
> **Assumes:** solo dev, D1/R2/Workers stack unchanged, 4-week milestones.

## The pitch in one paragraph

PRODUCT.md §4 lists ten v2 features. They're not equally important. Half of
them are **office-side** (AI bid review, ACH, customer portal, email/SMS
sequences, mobile-first bidding mode) and ship on the same shape of code
as v1 — they're additive on top of the wedge. The other half are
**crew-side** (scheduling, timekeeping, checklists, inspections, native
mobile) and require a real product pivot from "office-first" to "office +
crew daily users." This doc splits v2 into two stages and orders the work
so the office-side stuff ships first, on revenue, and the crew-side pivot
is a deliberate decision funded by what we learn.

## What's on the v2 list (from PRODUCT.md §4)

> **Tier note (locked 2026-08-11):** the table originally listed these features
> as **Apex**-tier. **Apex is retired — Corporate ($139/mo) IS the new max tier**
> in the v0.9.1 pricing review. The crew-side features below land on
> **Corporate** (M3 — scheduling + timekeeping) per
> `V2-M3-SCHEDULING-TIMEKEEPING.md`. No "Apex-style" tier exists; if a
> future tier above Corporate lands, it'll be a new name, not a re-introduction
> of Apex. See DESIGN.md §6.1 for the current tier table.

| # | Feature | Side | Tier (current) |
|---|---|---|---|
| 1 | Scheduling (drag-drop week view, route optimization) | crew | **Corporate+** (v2) |
| 2 | Timekeeping (PWA clock-in, geofence, timesheet) | crew | **Corporate+** (v2) |
| 3 | Checklists (template-based, photo + signature) | crew | **Corporate+** (v2) |
| 4 | Inspections / QC (photo + signature, customer-acknowledged) | crew | **Corporate+** (v2) |
| 5 | AI bid review (LLM reads bid + history, suggests adjustments) | office | **Business+** |
| 6 | Customer portal (self-service dashboard, request service) | office | **Corporate+** (v2) |
| 7 | Mobile-first bidding mode (on-site measuring PWA) | office | **Business+** |
| 8 | Email/SMS automation (sequences beyond stale-bid nudge) | office | **Business+** |
| 9 | ACH payments (lower Stripe fees) | office | **Business+** |
| 10 | Native mobile app (for crews) | crew | **Corporate+** (v2) |

Plus v2.5 (content, not code): carpet, window, move-in/out,
post-construction, disinfecting — five new segment templates, no engine
rebuild. Pin to M5 below.

## The two-stage split

**Stage A — Office-side v2.** Five features that extend the v1 wedge
without changing who logs in every day. Every one of them either defends
the bid (AI review, ACH) or extends the won-customer relationship
(customer portal, sequences, mobile bidding). All five can ship on
Business+ pricing; none require the crew-side pivot.

**Stage B — Crew-side v2.** Five features that introduce a new daily
user: the field worker. This is a different product surface, a
different infra concern (offline, geofence, low-end Android), and a
different go-to-market. PRODUCT.md already pins this to "after we have
paying users telling us what to build." Don't pre-commit; fund it from
Stage A revenue.

## Stage A — Office-side v2 (proposed milestones)

### M0 — ACH payments + AI bid review (the cheap wins)

**Why first:** both extend code we already shipped. ACH is a Stripe
config + invoice flow change. AI bid review sits on top of the LLM infra
that already exists (Level 3 "Draft with AI", migration 0012 usage
events). Both are office-side, both unlock a Business+ sales motion.

- **ACH payments** — Stripe ACH on the invoice flow. v1 is cards-only.
  - Add `paymentMethodTypes: ['card', 'us_bank_account']` to checkout
  - ACH takes 4 business days; need `processing` state in invoice UI
  - Cap ACH at >$50 invoices (Stripe minimum) — surface in invoice form
  - **Effort:** S (3–5 days)
- **AI bid review** — LLM reads the bid + customer history, suggests
  price/profile adjustments
  - Reuse `usage_events_llm_draft` for metering; add new event type
  - "Review bid" button on the bid detail page; opens a side panel
  - LLM prompt needs bid JSON + last 5 bids for the same customer
    (history is v1-only, so v2-first is fine)
  - **Effort:** M (1.5–2 weeks)
- **Marketing:** ACH + AI review are the "Corporate vs Business" differentiator
  once Corporate lands; for now they're Business+ upsells from the trial
  conversion nudge.

**M0 total: ~3 weeks. Ships both as Business+ features; first v2 work
to land.**

### M1 — Customer portal + email/SMS sequences (the closed loop)

**Why second:** v1 ends at "won." M1 extends into the customer
relationship that the bid earned. Both are office-side but they change
the *shape* of who uses Tidy daily (the customer's customer, not the
operator). Both are gateway features to Corporate pricing.

- **Email/SMS sequences** — beyond the stale-bid nudge: post-bid thank
  you, post-loss re-engage (already shipped manually), onboarding drips
    for new customers, invoice-reminder sequences
  - DB: `sequences` + `sequenceSteps` + `sequenceEnrollments` tables
  - Worker Cron: nightly check for due enrollments
  - SMS via Resend (no — they don't do SMS) or Twilio (new binding)
  - **Effort:** L (3–4 weeks) — sequence builder UI is the bulk
- **Customer portal** — self-service dashboard, request service, message
  team, pay invoice
  - Public route (`/portal/:token`) — no auth, signed link from customer
  - Reuse the existing pay-by-link invoice flow
  - "Request service" creates a new bid in `prospect` state (CRM entry)
  - Messaging = simple in-app thread per customer
  - **Effort:** L (3–4 weeks)
  - **Tier:** Corporate-only. This is the moment Corporate pricing is justified.

**M1 total: ~7 weeks. Ships the closed loop. Corporate pricing becomes
defensible.**

**Authoritative scope:** [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) is the customer-portal plan. M1 (lite) ships magic-link auth + dashboard + message thread + invoice pay links in v2. M1 (full) is the "Tier: Corporate-only" feature above plus Phase 4 (org-level custom branding) from `CUSTOMER-PORTAL.md`. Per `CUSTOMER-PORTAL.md` §1 Decision 7, this doc's M1 scope is now downstream of the new plan doc; the "Public route (`/portal/:token`)" line above is superseded by `CUSTOMER-PORTAL.md` Phase 3 (magic-link auth replaces the share-token-as-portal-token approach).

### M2 — Mobile-first bidding mode (the wedge, again)

**Why third:** v1's wedge is the office-side bid. M2 takes the same
calculator to the building walkthrough. The user is still the
operator (or the office estimator), not the crew — but they're on
their phone, in the lobby, with a 200K sqft office building.

- On-site PWA mode: minimal UI, one-tap area add (with phone camera
  as a future floorplan input)
- Voice-to-text for notes (Web Speech API, free)
- Offline cache via Service Worker (the v1 PWA scaffold already
  install-to-homescreen; offline writes queue and sync)
- **Effort:** M (2–3 weeks) — UI is a thin shell over the existing
  calculator
- **Tier:** Business+ (it's still the operator)

**M2 total: ~3 weeks. Optional — defer to M3+ if M1 runs long.**

## Stage B — Crew-side v2 (deliberate pivot)

**Gate to start Stage B:** the trigger is paying users asking for crew
features, not a calendar date. Specifically, ≥3 Business+ users in
the same month explicitly request any of: scheduling, timekeeping,
checklists, inspections. Below that threshold, M0–M2 is the v2
release.

### M3 — Scheduling + timekeeping (the dispatch layer)

- **Scheduling** — drag-and-drop week view, crew assignments, route
  optimization (basic — nearest-neighbor on customer addresses, not
  a real OR-Tools solver)
- **Timekeeping** — PWA clock-in with geofence, simple timesheet
- These two ship together because the office needs to *assign* before
  the crew can *clock in*. No point shipping timekeeping without jobs
  to clock in to.
- New daily user: the field worker. New auth: phone-number or
  crew-member invite link, not just org-member email.
- **Effort:** XL (6–8 weeks) — new user model, new PWA surface, new
  DB tables, geofence API on Cloudflare Workers
- **Tier:** Corporate-only (v2)

### M4 — Checklists + inspections + native iOS shell

- **Checklists** — template-based, photo + signature
- **Inspections (QC)** — same shape, customer-acknowledged
- **Native iOS app** — Swift wrapper around the crew PWA; WebKit
  WkWebView is fine for v1 of the shell, native push later
- These three are the "executes the work" surface; M3 is the
  "schedules the work" surface. Together they complete the crew-side
  product.
- **Effort:** XL (8–10 weeks) — iOS shell alone is 2–3 weeks
- **Tier:** Corporate-only (v2)

## v2.5 — segment expansion (content, not code)

**M5 — Bidding module expansion** (parallel to M3/M4 if revenue
allows, or after M4):
- Carpet cleaning template (per-room, per-sqft, soil-level factor)
- Window cleaning template (per-pane, per-story, int/ext)
- Move-in/out template (flat-rate by sqft, with checklist add-ons)
- Post-construction template (debris factor, hourly or per-sqft)
- Disinfecting template (per sqft, electrostatic add-on)
- **Effort:** S per template (2–3 days each). M5 total: 2 weeks.
- **Tier:** All tiers; new templates become a Business+ differentiator

## Effort summary (solo dev, rough)

| Milestone | Weeks | Cumulative | What's shippable |
|---|---|---|---|
| M0 ACH + AI review | 3 | 3 | Business+ upsell; closes the LLM loop |
| M1 Sequences + portal | 7 | 10 | Corporate pricing defensible |
| M2 Mobile bidding mode | 3 | 13 | Wedge to the field |
| M3 Scheduling + timekeeping | 7 | 20 | First crew-side feature |
| M4 Checklists + inspections + iOS | 9 | 29 | Full crew-side |
| M5 Segment templates | 2 | 31 | v2.5 closed |

**Critical assumption:** these are solo-dev estimates. With a
co-developer or contractor, M3+M4 collapse by 30–40%. With a
dedicated iOS dev, M4 alone halves.

## Decisions to lock before starting

These are the open questions I won't guess on. Pick before M0 starts.

1. **Gate or no-gate for Stage B?** My recommendation: gate on
   ≥3 explicit customer requests, not a date. If you want a hard
   date, I'd say 6 months post-Beta-1 launch, not 3.
2. **Pricing change at M1?** Customer portal is the first true
   Corporate-only feature. M1 is the natural moment to introduce the
   Corporate tier. Alternatively, M1 features go into Business and
   Corporate becomes a future thing (defers revenue capture).
3. **SMS provider?** Resend doesn't do SMS. Twilio adds a binding
   and a new cost line. Options: (a) Twilio, (b) skip SMS in v2
   and do email-only sequences, (c) cheaper alternative (MessageBird,
   Plivo). Default: skip SMS in M1, add Twilio in M3 when crews need
   dispatch texts.
4. **iOS or PWA?** M4's native iOS app costs 2–3 weeks for the
   shell. PWA on iOS is good enough in 2026 (per PRODUCT.md). If
   the crew-side pivot is real, iOS is worth it; if it's a thin
   extension of v1, skip it.
5. **M0 first or M1 first?** My recommendation: M0 first (3 weeks,
   cheap, defends the wedge), then M1. Reverse order means we ship
   the harder customer-portal work before we've proven the office
   loop closes.

## What this plan does NOT include

- **AI features beyond bid review** (e.g. AI-generated email copy, AI
  chatbot for the customer portal). v3+.
- **Public API + webhooks** (v3 per PRODUCT.md).
- **Multi-language / multi-currency** (v3 — but Spanish is high-ROI
  for Texas/California/Florida; promote to v2.5 if beta users ask).
- **QuickBooks integration** (v3 — it's a long-tail integration
  nobody pays for until they have 50+ customers).
- **Native Android** (explicitly out of scope per PRODUCT.md — PWA
  covers Android).

## Success criteria for "v2 done"

Per PRODUCT.md, the v2 north star is the **mobile cleaning crew** as a
primary daily user. v2 is done when:

- [ ] ≥50% of Business+ orgs have at least 1 active crew member logging
      timekeeping events
- [ ] Crew-side features account for ≥25% of weekly active user count
- [ ] Corporate tier is ≥10% of paid orgs
- [ ] Customer portal is used by ≥30% of won customers (measured by
      `/portal/:token` visits)

If we hit 50% on the first two by 6 months post-M4, the pivot worked.
If not, the office-side thesis stands and we cut Stage B in half.

## Open questions for you

- Lock the gate vs. date decision for Stage B?
- Lock the M0-first vs. M1-first ordering?
- Skip SMS in M1, or wire Twilio now?
- Corporate tier at M1, or wait for M3?
- Should I draft the M0 spec doc (ACH + AI bid review in detail) as
  the next artifact, or do you want to amend this milestone plan first?
