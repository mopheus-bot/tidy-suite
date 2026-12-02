# Pricing & Features V2 Plan

> **Status:** v2 plan, 2026-08-10 baseline + 2026-08-11 pricing revision.
> **Session closed 2026-08-11 07:30 EDT** — see
> [`PRICING-DECISION-LOG.md`](./PRICING-DECISION-LOG.md) for the full
> audit trail.
> **Author:** Morgan Getkin (AI-assisted; AI-assisted)
> **Pairs with:** `V2-PLAN.md` (v2 feature roadmap M0–M5) · `PRODUCT.md` ·
> `DESIGN.md` · `BRAND-VOICE.md`
> **Latest decisions:** see
> **[`PRICING-DECISION-LOG.md`](./PRICING-DECISION-LOG.md)** (2026-08-11).
> AI tied to bid count (Pro+ only). E-sign tied to bid count, DocuSign
> dropped from public surface. Recurring contracts capped
> (Solo 1 / Pro 50 / Business 250 / Corporate 1,000+ with "on request"
> disclaimer).
> **Scope:** pricing restructure, trial restructure, refund policy,
> e-sign policy, and five new features. The existing M0–M5
> milestone plan in `V2-PLAN.md` stays — this doc adds the pricing
> envelope around it and a feature-level build order for the new work.

---

## What changed in this conversation

This is the working doc for the pricing + features discussion that
started 2026-08-10. The user proposed a 2-category tier split
(Solo / Team) with a new Corporate tier at $139, plus five new
features. This doc captures the aligned state.

## Decisions locked (or to be locked by end of doc)

- **Two categories** — Solo (Free / Solo / Pro) and Team (Business / Corporate).
- **5 tiers, not 4** — Corporate is new at $139/mo.
- **$139, not $229** — Corporate dropped from $229 to $139 to widen the Business/Corporate gap from a steep $130/mo jump to a manageable $40/mo step. The $40 ladder ($59 → $99 → $139) reads clean.
- **Two kitchen-sink trials** — Solo trial unlocks Pro, Team trial unlocks Corporate.
- **Native e-sign replaces DocuSign on the public site** — DocuSign code
  stays in the codebase as an enterprise add-on for procurement-mandated
  deals but is never named in customer-facing copy.
- **Native e-sign is free and tied to bid count across all tiers** —
  1 envelope per signed bid. The "free kit" framing: included, no
  per-envelope cost, no DocuSign brand. Tied to the bid count so
  the cost scales linearly with the operator's actual usage.
- **AI drafting is locked to Pro and Corporate** — Free, Solo, and
  Business do not have AI. Pro and Corporate get AI on every bid
  (tied to bid count, not a separate monthly allowance). No per-month
  cap number is published.
- **No refunds** at any tier, monthly or annual. Cancel anytime, keep
  access until end of paid period, then fall to Free.
- **Solo tier gating for new features** — proposal tracking, manual
  invoicing, and 1 contract land on Solo. Autopay, capped contracts
  (50/250/by-request), and the in-app Owner's Dashboard land on Pro+.
  The morning email goes to all paid tiers.

---

## The 2-category model

### Why two categories

Solo operators and team operators have different jobs. Solo operators
*are* the business. Team operators *run* the business. Putting them on
the same pricing page mixes two buying motions. The split lets us:

- Match the public pricing page to the visitor's situation
  (solo vs. team) instead of asking them to self-locate in a 4-tier grid.
- Run two distinct trials with the right kitchen sink for each.
- Segment customers from day 1: "I'm solo" / "I have a team" is
  the first question at signup, and it stays attached to the org
  record for the customer's lifetime.

### Tier table — Solo category

| Capability | **Free** | **Solo** | **Pro** |
|---|---|---|---|
| Price | $0 | $24 | $59 |
| Users | 1 | 1 | up to 5 |
| Teams | 1 | 1 | 1 |
| Bids / month | 3 | 25 | 75 |
| Customers | 5 | 20 | 50 |
| Price profiles | 1 | 1 | 3 |
| AI drafting | — | — | tied to bid count |
| Native e-sign | 1 per signed bid | 1 per signed bid | 1 per signed bid |
| Branded share link + view tracking | — | ✓ | ✓ |
| Bid-send email | — | ✓ | ✓ |
| Per-org `@tidyhq.app` address | — | ✓ | ✓ |
| Recurring contracts | 0 | 1 | 50 |
| Recurring invoicing — manual | — | ✓ | ✓ |
| Recurring invoicing — autopay | — | — | ✓ |
| Better proposal tracking | — | ✓ | ✓ |
| Owner's Dashboard — in-app | — | — | ✓ |
| Owner's Dashboard — morning email | — | ✓ | ✓ |
| Onboarding | self-serve | + in-app checklist | + email series |
| Concierge support | — | 24h M–F | priority |

### Tier table — Team category

| Capability | **Business** | **Corporate** |
|---|---|---|
| Price | $99 | $139 |
| Users | up to 20 | 100+ |
| Teams | 1–5 | 20+ |
| Bids / month | 200 | 500+ |
| Customers | 150 | 1,000+ |
| Price profiles | 20 | 50+ |
| AI drafting | — | tied to bid count |
| Native e-sign | 1 per signed bid | 1 per signed bid |
| Branded share link + view tracking | ✓ | ✓ |
| Bid-send email | ✓ | ✓ |
| Per-org `@tidyhq.app` address | ✓ | ✓ |
| Own email domain (DKIM/SPF) | ✓ | ✓ |
| Recurring contracts | 250 | 1,000+ (specialized scaled pricing on request) |
| Recurring invoicing — manual + autopay | ✓ | ✓ |
| Better proposal tracking | ✓ | ✓ |
| Owner's Dashboard — in-app + email | ✓ | ✓ |
| White-glove onboarding | ✓ (1–2h) | ✓ + dedicated CSM |
| Concierge support | priority | dedicated + named |
| Package deals | — | request only |

**Note on Corporate "+" floors.** The numbers shown for Corporate
(100+ users, 20+ Teams, 500+ bids/mo, 1,000+ customers, 50+ price
profiles, 1,000+ recurring contracts) are floors — the *minimum*
included with the $139/mo base price. Real limits are negotiated
per-org based on actual usage. Specialized scaled pricing on request
for operators running well above the floor. We don't have a formal
"scaled pricing model" yet — the Specialized Scaled Pricing model is
on the v2 roadmap.

### What changed from v1

- **Business is now Team-tier**, no longer the top of the Solo category.
- **"Organizations" renamed to "Teams"** in user-facing
  copy. The internal data model still uses the `organizations` table
  and `orgId` columns — that's the technical term and stays for
  engineering reasons. The user-facing label becomes "Teams" because
  it's the most direct metaphor — a Team is a group of people working
  together, and an org is a team of operators (Solo: 1 person,
  Business: up to 20 people, Corporate: 100+). Every marketing
  surface (pricing, trial, landing, app) uses "Teams" in the
  user-facing copy.
- **Pro now allows up to 5 users** (was 1 in v1). The 5-user cap
  covers a solo operator with occasional helpers (assistant, partner)
  on a single Team, without crossing into "team management" territory.
  Team management is the Business threshold (1–5 Teams).
- **Business now caps at 20 users** (was 100 in v0.8). Use case:
  5 locations × 4 staff on one Team, OR 1–5 Teams at any user count
  up to 20. The 20-user cap keeps Business honest: 20+ users is
  Corporate territory.
- **Business now caps at 150 customers** (was 1,000 in the
  v0.8 → v0.9 plan). The customer cap is a meaningful Business/
  Corporate differentiator. Corporate has a 1,000+ customer floor
  (specialized scaled pricing on request above the floor).
- **Business now caps at 20 price profiles** (was unlimited in v1).
  20 is enough for the 5-location operator with 2–3 profiles per
  site (daytime, nighttime, weekend). 20+ profiles is corporate-tier
  territory. This is the third Business/Corporate differentiator
  (alongside the 1,000-customer cap and the 20-Team cap).
- **Future v2 work is Corporate-only.** Custom workflows and
  built-in CRM land on Corporate, not on Business. This widens the
  Business/Corporate gap from "scale" to "capability" — Business
  gives you more rooms; Corporate gives you a different tool. The
  deferred-features list in the compare table reflects this: Custom
  workflows and Built-in CRM are Corporate-only, not Business-or-Corporate.
- **Corporate is new.** $139/mo, 20+ Teams, AI tied to bid
  count, 1,000+ recurring contracts (specialized scaled pricing on
  request), e-sign tied to bid count.
- **Path 3 (own email domain) is Business+**, not Business-only-was-already-the-case.
- **All paid tiers get native e-sign for free, tied to bid count.**
  DocuSign is no longer priced into the Solo/Pro/Business envelopes,
  and the "DocuSign available on request" line is removed from
  Corporate.

---

## Trial structure (the two-kitchen-sink model)

At signup, the user picks one:

- **"I'm solo"** → 14 days of **Pro** (kitchen sink for the Solo
  category: Free + Solo + Pro unlocked, single-user, 1 org).
- **"I have a team"** → 14 days of **Corporate** (kitchen sink for the
  Team category: Business + Corporate unlocked, single-org starting
  state with up to 5 Teams unlockable, full user count, full feature
  set including the Owner's Dashboard).

### Trial mechanics (unchanged from v1)

- No card required for either trial.
- Day 7 — health check email ("how's it going, here's what you
  haven't tried yet").
- Day 12 — nudge ("trial ends in 2 days, here's what you'll lose if
  you fall back to Free").
- Day 14 — convert or fall back to Free. The trial converts to
  the tier the user picked, not the trial ceiling. (A solo trial
  converts to Pro, not Free; a team trial converts to Business or
  Corporate based on org count, not the Corporate ceiling.)

### Why this is better than v1

v1's trial was "everyone gets 14 days of Business" — a single
all-encompassing trial that conflated the two buying motions. The
new model:

- Matches the visitor's actual situation at signup.
- Segments the customer from day 1 (solo vs. team).
- Tells the operator what they're actually buying into.
- The team trial starts at 1 org to keep the conversion moment
  sharp — adding more Teams is the natural upsell from Business to
  Corporate.

---

## Refund policy

**No refunds at any tier, monthly or annual.** This applies to:

- Monthly subscriptions (no prorated credit on cancellation).
- Annual subscriptions, when they ship in v2 (no prorated refund of
  the unused portion).
- Trial-to-paid conversions (the trial was free; the first paid
  month is the first paid month).
- Add-on purchases (future one-time fees, future add-on tiers).

### What "no refunds" means in practice

- Cancel anytime. Self-serve for monthly after v2 ships the billing
  portal; concierge-assisted until then.
- Keep the paid tier until the end of the current paid period, then
  auto-fall to Free. No data loss, no extra charge.
- Annual (v2) — keep access until the end of the year paid for, then
  auto-fall. No prorated credit for early cancel.

### Where this gets captured

- `/pricing` FAQ — already partial in v1 ("No refund, no prorated
  credit on monthly"). Reframed in v2 to make the policy explicit.
- `/terms` — full terms text (legal review required).
- Stripe checkout flow — terms acceptance checkbox (legal review
  required; doesn't ship without it).
- `app/billing` page — "Cancel anytime, no refunds" notice at the
  cancel button.

### Why no refunds

Two reasons. One: the trial is the refund. Operators get 14 days
of the full product before any money changes hands, so by the
time the first charge hits they know what they're buying. Two:
the margins on Solo and Pro don't absorb refund processing
overhead, and we want to keep those prices as low as they are.
No-refunds is the price of $24/mo.

---

## Native e-sign policy (DocuSign removed)

### The move

- **Ship native e-sign for all tiers, free, tied to bid count.**
  1 envelope per signed bid. Replaces the DocuSign caps
  (10 / 30 / 100 envelopes/mo) and the $0.50/envelope overage. No
  envelope count anywhere in v2 — the bid count IS the natural cap.
- **Drop DocuSign from the public site entirely.** No mention in
  pricing, marketing, or in-app copy. The integration code stays
  in the codebase as a hidden enterprise add-on for the rare
  procurement-mandated deal — not deleted, just not exposed.
- **No "DocuSign available on request" line on Corporate.** The
  previous v2 plan had a request-only path for procurement-mandated
  deals; that path is being deprioritized in favor of leaning fully
  into the native kit. If a Corporate prospect needs DocuSign, it
  becomes a sales conversation handled by the team directly, not a
  pricing-page feature.

### Will this kill trust?

No. Three reasons:

1. SMB cleaning operators don't buy on the brand name of the
   e-sign provider. They buy on "is it binding" and "does the PDF
   look professional." Native answers both.
2. The ESIGN Act (15 USC §7001) + UETA make any e-signature with
   intent + consent + record retention legally enforceable. A typed
   name + IP + user agent + timestamp + PDF SHA-256 hash stored
   immutably in R2 is binding. The brand on the audit-trail page
   doesn't matter to a court.
3. Reference points — HelloSign (Dropbox Sign), PandaDoc, BoldSign,
   SignWell all built native e-sign without DocuSign and survived.
   The DocuSign overage ($0.50/envelope) is a real cost, and the
   caps are a UX tax on operators. The "free kit" framing — free
   as in no per-envelope cost, tied to bid count — removes both.

### Why "tied to bid count" instead of "unlimited"

E-sign is the one feature where the cost is genuinely negligible at
any realistic scale (storage-only, not token-based). The original
v2 plan said "unlimited" because the cost story is solid. The 2026-08-11
pricing review revised this to "tied to bid count" for two reasons:

1. **Consistency with the new AI framing.** If AI is tied to bid
   count, e-sign should be too — otherwise the cap story is
   inconsistent and an auditor asks why.
2. **Honest cost framing.** "1 envelope per signed bid" is more
   defensible than "unlimited" when the operator asks "but what
   if I sign 10,000 envelopes." The bid count IS the natural cap
   in this product; surfacing it makes the model legible.

The DocuSign comparison ("we don't charge per envelope") is preserved
in the FAQ. We're trading "unlimited" (more aspirational) for "tied
to your bid count" (more honest) at zero loss of competitive
positioning.

### Legal posture (must be in place before GA)

- ESIGN/UETA-compliant audit trail visible on the signed PDF:
  signer name, IP, user agent, timestamp (UTC), PDF SHA-256 hash
  pre- and post-signature, immutable R2 storage.
- Intent capture — explicit "I agree" + typed-name confirmation,
  not just a click. Two-factor optional for high-value contracts
  (Pro+ feature, not v1).
- Tamper-evident storage — R2 with object lock OR write-once
  pattern with hash chain to D1. Audit-trail page in `/app/signatures/:id`
  shows the full chain. Document the legal posture in a `docs/E-SIGN-COMPLIANCE.md`
  (legal review required before GA; not in this plan's scope but
  blocks the e-sign feature from shipping).

### What the codebase changes

- Add `lib/e-sign/` — the native signing flow (typed name + audit
  trail + R2 storage + signed PDF generation).
- Keep `lib/docusign/` in the codebase, behind a `org.docusign_enabled`
  flag. Default off. Admin-only enable.
- Remove the DocuSign envelope counts from `usage_events` metering.
  Add a new event type for native sign completion (for analytics
  only, no cap).

---

## The 5 new features

### 1. Better proposal tracking

**What it is.** Replace the binary "viewed once" tracking with full
proposal-engagement telemetry: open counts, last-viewed timestamp
(minutes/hours ago), section-level reads (which page of the proposal
the recipient spent time on), forwarded-to-other-domain detection,
and decision-maker-open detection (recipient domain ≠ known contact
domain → flag for review).

**Why it matters.** This is the sales-tooling layer the bid pipeline
is currently missing. The "🔥 Bayside Tower just reopened your
$6,700/mo proposal" notification goes from a feature idea to a
single SQL query.

**Tier gating.** Solo+ (replaces the binary view tracking on
branded share links). Free keeps no tracking (print-and-sign flow).

**Build order.** 1st of the 5. Cheap, fast, sales leverage.

**Dependencies.** None — extends the existing `routes/share.ts`
view-tracking flow. New `proposal_view_events` table for the
section-level + open-count telemetry.

**Milestone mapping.** V2-PLAN.md's M0 alongside AI bid review
(the M0 milestone becomes "the cheap wins for the wedge":
ACH + AI review + native e-sign + better tracking).

**Effort estimate.** S–M. 2–3 weeks.

---

### 2. Recurring contracts

**What it is.** A new `contracts` table with: start date, renewal
date, billing frequency (monthly / quarterly / annual), monthly
contract value (MCV), annual contract value (ACV), scope, price
increase schedule (annual % or fixed-amount bumps with effective
dates), status (active / paused / ended), link to customer and to
the originating bid. A contract is the spine for recurring invoicing
and the Owner's Dashboard.

**Why it matters.** This is the data model that makes Tidy manage
the actual business, not just the bid. Once Tidy manages the
contract, customers have a much harder time leaving — the contract,
the invoicing, and the dashboard all live in Tidy, and migrating
out is a real project. Lock-in by accretion, not by lockfile.

**Tier gating.**

- Free: 0 contracts.
- Solo: 1 contract (the tease — operators feel the gap when they
  win a second one).
- Pro: 50 contracts. Enough for a solo operator with a handful of
  steady commercial accounts.
- Business: 250 contracts. Enough for a 5-location operator with
  50 accounts per location.
- Corporate: 1,000+ contracts (specialized scaled pricing on
  request). The high end becomes a sales conversation, not a
  self-serve toggle, because contracts drive monthly invoicing (1
  Resend email per active contract + 1 Stripe relay call if autopay
  is on + D1 row) and the cost scales linearly. Operators running
  well above 1,000 contracts get a specialized scaled quote.

**Why the cap.** Contracts are the actual scaling cost driver, not
bids. A Corporate user running 1,000 active contracts does 1,000
Resend emails/mo, 1,000 D1 invoice rows, and a non-trivial chunk of
the Resend free tier *per org*. "Unlimited" was the v1 default and
it's the v1 hole — the cap exists to keep the unit economics
defensible as we scale. See `PRICING-DECISION-LOG.md` §3.3 for the
full analysis.

**Build order.** 2nd of the 5. The data model blocks invoicing
autopay and the Owner's Dashboard, so it ships first.

**Dependencies.** None for the data model itself. Downstream
features (invoicing, dashboard) depend on it.

**Milestone mapping.** M1 in V2-PLAN.md ("the closed loop"). The
contracts table is what makes the closed loop close.

**Effort estimate.** M. 2–3 weeks for schema + CRUD + bid-to-
contract conversion flow (won bid → contract with one click).

---

### 3. Recurring invoicing + autopay

**What it is.** For each active recurring contract, Tidy auto-
generates an invoice on the contract's billing date (default: the
1st of the month), emails it to the customer's billing contact via
Path 1/Path 3 from-address, charges the stored payment method if
the customer has authorized autopay, marks the invoice paid, and
fires a "payment received" notification to the operator. Failure
flow: Stripe `payment_intent.payment_failed` webhook → invoice
status `failed` → dunning email sequence (Day 0 / Day 3 / Day 7)
→ operator notification if customer is past Day 7.

**Why it matters.** This is the lock-in. Once Tidy charges the
operator's customer $4,850/mo on Tidy's billing rail, the
operator doesn't leave Tidy. Migration cost is now: re-create the
contracts, re-store the payment methods, re-set the dunning. Real
work, not a config export.

**Tier gating.**

- Free: no invoicing (no contracts to invoice).
- Solo: manual invoicing only. Operator generates the invoice,
  sends it, marks it paid when the ACH hits. No autopay.
- Pro+: full autopay via stored card / ACH. Stripe Invoicing API
  or Stripe Subscriptions with invoice.finalize + auto_advance.

**Build order.** 3rd of the 5. Depends on contracts (data model)
and on the existing `invoices` table (one-time invoice plumbing
already shipped). Plugs in, doesn't replace.

**Dependencies.**

- Recurring contracts (feature #2).
- Existing `invoices` table + Stripe plumbing (already shipped).
- Customer payment-method storage — `customer_payment_methods`
  table; add PCI-compliant tokenization via Stripe Setup Intents.

**Milestone mapping.** M1 in V2-PLAN.md. Sits next to email/SMS
sequences in the closed-loop milestone.

**Effort estimate.** L. 4–6 weeks. The bulk is the failure /
dunning flow, not the happy path.

**Refund policy interaction.** Autopay-generated invoices follow
the same no-refund policy as manual invoices. If a customer is
overcharged, the operator issues a credit note (Tidy v2.5 feature,
not this milestone) — Tidy doesn't reverse the Stripe charge
automatically.

---

### 4. Owner's Dashboard ("Good Morning, Mike")

**What it is.** A real-time dashboard for organization owners.
For each org the owner controls, a daily morning brief:

- **Headline numbers** — current monthly contract revenue,
  annualized revenue, estimated monthly profit (configurable
  margin), outstanding invoices, pipeline.
- **Revenue trend** — 6-month sparkline of monthly contract
  revenue.
- **Engagement signal** — recent bid reopens, hot proposals
  (re-opened in the last 24h), expiring contracts (renewal in
  the next 30 days).
- **Inbox** — outstanding invoice list, top 5 unpaid.

**Per-org, not per-user.** Each org has one owner. The owner
sees the org's dashboard. Multi-org owners (the Corporate case)
see all their orgs as separate cards on a single dashboard view,
with a combined "across all orgs" headline.

**Rendered two ways:**

- **In-app** — `/app/today`, the landing page for the app for
  org owners. Replaces the existing `app.ts` stats dashboard for
  owners. Non-owners (members) still see the existing dashboard.
- **Email** — the "Good morning, Mike" email fires at 5am
  local per org. For multi-org owners, one consolidated email
  with sections per org.

**Why it matters.** This is the daily habit. Once operators open
Tidy every morning for the brief, Tidy is the operating system.
The brief requires contracts + invoices + proposals to be solid,
so it ships after the data model and the billing rail exist.

**Tier gating.**

- Free: no dashboard. The empty Free app is the bid calculator
  + customer list, no revenue numbers (nothing to show).
- Solo: morning email only. The brief is the hook. The in-app
  dashboard is the upgrade path.
- Pro+: in-app dashboard + email.

**Build order.** 4th of the 5. Depends on contracts + invoicing
+ better tracking. The last piece of the daily-habit story.

**Dependencies.**

- Recurring contracts (feature #2) for revenue numbers.
- Recurring invoicing (feature #3) for outstanding invoice list.
- Better proposal tracking (feature #1) for the engagement
  signals.
- Existing `renderDashboard` in `app.ts` is the starting point;
  the new dashboard wraps or replaces it for owners.

**Compute / cost posture.** The rollup is **not real-time.** A
Worker Cron runs at 5am per org (in the org's timezone) and
writes the dashboard state to a `org_dashboard_cache` table.
Reads are a single SELECT. No N+1, no per-request aggregations.
Overage risk: zero.

**Milestone mapping.** M2 in V2-PLAN.md. Sits alongside mobile-
first bidding mode as the "wedge + daily habit" milestone.

**Effort estimate.** M. 3–4 weeks. Schema + cron + email template
+ in-app view + per-org timezone handling.

**Brand-voice note.** The dashboard is labeled **"Today"** in the
nav (per BRAND-VOICE.md — terse, declarative, no jargon). The
email subject is **"Good morning, Mike"** (per the captured lines
in BRAND-VOICE.md). The empty state is the actual greeting.
Never "Owner's Dashboard" in customer-facing copy.

---

### 5. Native e-sign (the DocuSign replacement)

**What it is.** A native in-app e-sign flow. The customer receives
the bid share link, scrolls through the proposal, hits a "Sign this
proposal" button, types their full legal name, ticks an "I agree"
checkbox, optionally re-confirms with email 2FA (Pro+), and
submits. Tidy generates the signed PDF, attaches the audit trail
page (signer name, IP, user agent, UTC timestamp, PDF SHA-256
hash pre- and post-signature), stores both immutably in R2, and
flips the bid status to `signed` + auto-creates a contract if the
proposal is recurring.

**Why it matters.** Free, tied to bid count, no per-envelope cost, no
DocuSign caps, no DocuSign brand. The UX is identical from the
customer's perspective. The operator saves the DocuSign cost and
the envelope-count anxiety. Legal compliance is on us, not DocuSign.

**Tier gating.** All tiers. 1 envelope per signed bid. The bid
count IS the natural cap. The audit trail is visible to everyone
(operator + customer download).

**Build order.** 5th of the 5 in build sequence, but can run
in parallel with #1 (better tracking) since they touch different
parts of the bid lifecycle. Build #1 first if forced to serialize;
e-sign is a bigger lift (legal review + audit-trail UI) but more
isolated from the rest of v2.

**Dependencies.**

- Legal review — blocks GA, not engineering work.
- Existing `routes/bids.ts` (`pending_signature` status) and
  `routes/share.ts` (share link with view tracking) — the new
  e-sign flow replaces the DocuSign CTA in both.
- R2 object lock or write-once hash chain — see "Legal posture"
  in the e-sign + DocuSign policy section.

**Milestone mapping.** V2-PLAN.md's M0 (the "cheap wins" milestone).
e-sign is the cheapest big win in v2 because it removes a real
cost line and a UX tax.

**Effort estimate.** M. 3–4 weeks of engineering. Plus 1–2 weeks
of legal review (paralysis-able; start legal review in week 1 of
the milestone).

---

## LLM cap policy

The single most expensive variable in Tidy's stack is the LLM API
cost (per AI bid draft, per AI bid review, per future AI features).
The v1 policy is "no unlimited LLM at any tier — caps keep server
load predictable and prevent abuse." This stays the rule. The
v2 caps:

| Tier | AI drafts / month | Overage | Soft daily cap |
|---|---|---|---|
| Free | 3 | — (lock at cap) | — |
| Solo | 25 | — (lock at cap) | — |
| Pro | 100 | — (lock at cap) | — |
| Business | 200 | — (lock at cap) | — |
| Corporate | 2,000 | $0.10/draft | 50/day |

**Why these numbers.**

- Pro at 100 is enough for a steady-state solo operator drafting
  one bid per workday. Overage not exposed — the feature locks
  until monthly rollup, and the user gets a "you've drafted 100
  bids this month, here's what's still on the AI side" message.
- Business at 200 covers a 5-user team at ~40 drafts/user/month
  (one per workday + some). Same lock-at-cap policy.
- Corporate at 2,000 is the unlock. The $0.10/draft overage is
  above our cost (~$0.01-0.05/draft at current LLM rates,
  depending on model + bid length), so it's a margin-positive
  product, not a cost-recovery. The 50/day soft cap is the abuse
  guard — no Corporate customer should ever hit 50 drafts in a
  day legitimately, and a 50/day cap on a 2,000/month limit
  protects against the 1-in-1000 customer who tries to use Tidy
  as a generic LLM farm.

---

## Build order (full v2 picture)

This combines V2-PLAN.md's M0–M5 with the 5 new features in this
doc. The two plans run in parallel — the new features slot into
the existing milestones where they fit, with their own
sub-ordering inside each milestone.

| # | Milestone | Weeks | Cumulative | What ships |
|---|---|---|---|---|
| 1 | **M0 — cheap wins** (ACH, AI bid review, **better proposal tracking**, **native e-sign**) | 4 | 4 | Business+ upsell; e-sign removes DocuSign cost |
| 2 | **M1 — closed loop, part 1** (**recurring contracts** data model) | 3 | 7 | Data model for contracts; bid-to-contract one-click |
| 3 | **M1 — closed loop, part 2** (**recurring invoicing + autopay**) | 5 | 12 | Stripe autopay; dunning; happy path + failure flow |
| 4 | **M1 — closed loop, part 3** (customer portal, email/SMS sequences — from V2-PLAN.md) | 7 | 19 | Won-customer relationship surface |
| 5 | **M2 — wedge + habit** (mobile bidding mode + **Owner's Dashboard**) | 5 | 24 | Daily-habit hook; the "Good morning, Mike" email |
| 6 | **M3 — crew-side scheduling + timekeeping** (from V2-PLAN.md, gated on paying users) | 7 | 31 | First crew-side feature |
| 7 | **M4 — crew-side checklists + iOS** (from V2-PLAN.md) | 9 | 40 | Full crew-side surface |
| 8 | **M5 — segment templates** (from V2-PLAN.md, content not code) | 2 | 42 | v2.5 closed |

**Solo dev assumption.** With a co-developer or contractor, the
M0–M2 phase collapses by ~30%. With a dedicated iOS dev, M4 alone
halves. These numbers are the solo-dev floor.

**Two-trial rollout note.** The two kitchen-sink trials (Solo
trial = Pro, Team trial = Corporate) ship as part of M0. The
pricing page refactor (Solo / Team split) ships alongside. The
refund-policy copy refresh ships in the same milestone.

---

## Open questions

These are still TBD. Pick before M0 starts.

1. **Solo tier contract count.** Currently 1 — the "tease" for
   upgrading. Alternative: 0, keep contracts Pro+. Vote is 1,
   flag if you want 0.
2. **Free tier contract count.** Currently 0. Vote is 0, flag
   if you want 1.
3. **Team trial starting state.** Currently 1 org, expand to 5
   on conversion. Alternative: 5 orgs from day 1. Vote is the
   soft handhold.
4. **Annual pricing.** Not in v2 scope (v1 monthly only). When
   annual lands, the no-refund policy extends to annual with
   no prorated credit. Flag if you want a refund window on
   annual (e.g. 30 days) for the v2 launch.
5. **Public pricing page refactor structure.** Solo / Team
   sections side by side, or Solo first then Team below?
   Default: side-by-side on desktop, stacked on mobile.
6. **DocuSign enterprise add-on pricing.** Currently "request
   only" with no price. When the first Corporate deal asks for
   it, what's the price? (My guess: $50–$200/mo add-on
   depending on envelope volume. Not blocking the public
   launch.)
7. **E-sign legal review.** Who owns the legal review? Solo
   dev (me) can draft the legal posture doc, but a lawyer
   needs to sign off before GA. Not a blocker on engineering
   work; a blocker on the GA date for the e-sign feature.
8. **Owner's Dashboard timezone handling.** Each org's
   morning email fires at 5am in the org's timezone. Where
   does the timezone come from? Org settings (manual entry),
   or the org owner's profile timezone on signup? Default:
   org settings, set during Path 3 onboarding or manually.
9. **Public pricing page refactor — keep "trial" CTA on every
   tier card, or one CTA per category?** Vote is one CTA per
   category (cleaner), but the existing one-CTA-per-card
   pattern is established. Flag if you want to keep it.

---

## What this plan does NOT include

- **Annual plan** — v1 monthly only. v2 defers annual to v2.5
  or v3. The no-refund policy extends to annual when it ships.
- **AI features beyond bid review + proposal tracking** — AI-
  generated email copy, AI chatbot for the customer portal, etc.
  v3+.
- **Public API + webhooks** — v3 per PRODUCT.md.
- **Multi-language / multi-currency** — v3, but Spanish is
  high-ROI for TX/CA/FL; promote to v2.5 if beta users ask.
- **QuickBooks integration** — v3.
- **Custom workflows** — v2 in V2-PLAN.md. Still deferred.
- **Built-in CRM** — v2 in V2-PLAN.md. Still deferred.
- **Native Android** — explicitly out of scope per PRODUCT.md.
  PWA covers Android.
- **DocuSign in the public marketing site** — gone. Code stays
  as a hidden enterprise add-on, not advertised.

---

## Success criteria for v2 done (combined)

Per V2-PLAN.md, v2 is "done" when:

- [ ] ≥50% of Business+ orgs have at least 1 active crew member
      logging timekeeping events (gated on M3–M4)
- [ ] Crew-side features account for ≥25% of WAU
- [ ] Corporate tier is ≥10% of paid team-tier orgs (was "Apex" in the
      earlier draft; Apex was retired in the v0.9 pricing review — see
      DESIGN.md §6.1)
- [ ] Customer portal is used by ≥30% of won customers

Pricing + new features add:

- [ ] Corporate tier is ≥10% of paid team-tier orgs within 6
      months of M0 launch
- [ ] Native e-sign captures ≥95% of all signatures (DocuSign
      add-on is <5% of signatures)
- [ ] Recurring autopay covers ≥40% of recurring invoices
      (60% manual is fine; the lock-in is when the customer
      has authorized Tidy to charge)
- [ ] Owner's Dashboard morning email open rate is ≥60% within
      the first 30 days of org activation (the daily-habit
      signal)

---

## Next steps (not now, after sign-off)

- [ ] Update `V2-PLAN.md` with the cross-references to the new
      features in this doc (M0–M2 feature lists need a refresh).
- [ ] Update `/pricing` and `/trial` to the new structure
      (Solo / Team sections, two trial CTAs, no DocuSign
      mentions, no-refund FAQ).
- [ ] Update `/terms` for the no-refund policy (legal review).
- [ ] Stripe checkout flow — terms acceptance checkbox, refund
      disclosure in the cancel flow.
- [ ] Schema work — `contracts`, `customer_payment_methods`,
      `proposal_view_events`, `org_dashboard_cache`.
- [ ] `docs/E-SIGN-COMPLIANCE.md` (legal review) before native
      e-sign GA.
- [ ] Cron self-reminder set when the other agent finishes
      and we kick off M0.
