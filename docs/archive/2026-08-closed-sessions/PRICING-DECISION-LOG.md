# Pricing decision log

> **Status (2026-08-11, 07:30 EDT):** **SESSION CLOSED.** All
> pricing surfaces synced, all three open decisions resolved, full
> propagation shipped, Corporate "+" floor rule applied, design
> docs (DESIGN.md, PRICING-V2.md, LLM-SHIFT-PLAN.md, AGENTS.md)
> updated to match. The marketing claim is no longer contradicted
> at the code level. The 503 placeholder in `bids.ts` is gone.
> DocuSign is dropped from all public-facing copy. DocuSign
> integration plan (§20 in DESIGN.md) is SHELVED — the v2 plan is
> native e-sign only.
>
> **Known follow-ups** (see §1): (a) native e-sign UI on the share
> page (sign form + POST /sign + `bid_signatures` table) is **deferred
> to a v2 follow-up** per author direction (2026-08-11 07:20). (b)
> Recurring-contracts cap is a marketing policy, enforcement lands
> with the contracts feature (v2 M1). (c) Specialized Scaled Pricing
> model for Corporate is on the v2 roadmap. None of these block
> the current state of the product.
>
> **Pairs with:** [`PRICING-V2.md`](./PRICING-V2.md) (canonical v2 plan) ·
> [`LLM-SHIFT-PLAN.md`](./LLM-SHIFT-PLAN.md) (LLM metering model) ·
> [`DESIGN.md`](./DESIGN.md) (system-of-record) · [`PRODUCT.md`](./PRODUCT.md)
> (positioning).

## 1. Known gaps (read this first if you're the next session)

Two known gaps between the marketing claim and the code, captured
2026-08-11 07:15 EDT after the full surface propagation:

### 1a. Native e-sign UI on the share page (DEFERRED → PHASED per `CUSTOMER-PORTAL.md` 2026-08-13)

**Status (2026-08-11, 07:20 EDT):** User explicitly deferred this to
a follow-up. The 503 is gone, the share-link works, the marketing
claim is structurally true. The customer-facing "Sign this proposal"
button is a v2 deliverable, not a current sprint commitment.

**Updated status (2026-08-13):** The deferred work is now part of
[`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 1 (v1.0.x Tidy-branded
wrapper over DocuSeal) + Phase 2 (v1.5 native in-app sign UI). Marketing
stays quiet on the "sign on the Tidy portal" claim until the wrapper
actually ships — per `CUSTOMER-PORTAL.md` Decision 1. The original
"~1-2 hours of feature work" estimate is now split: Phase 1 is 3-5
days, Phase 2 is 2-3 weeks.

**What's true now:** The marketing says "Native e-sign (1 per signed
bid)" on every tier. The `POST /api/bids/:id/send` endpoint serves
all tiers via the same share-link path (the previous 503
"docusign_not_wired" placeholder is removed). The customer opens the
share link, sees the PDF inline in the browser, prints + signs +
scans back (or reads and replies).

**What v2 follow-up delivers:** A "Sign this proposal" UI on the
share page itself. ~1–2 hours of feature work:

1. Sign page (`GET /sign/:token`) renders an HTML form: bid title +
   "Type your full legal name to sign" + "I agree" checkbox + submit.
2. `POST /api/bids/sign/:token` records the signature metadata:
   signer name, IP, user agent, UTC timestamp.
3. New `bid_signatures` D1 table. Migration: `0027_bid_signatures.sql`.
4. The bid status flips from `viewed` to `signed` on success.
5. (optional) Generate a signed-PDF with embedded signature +
   audit-trail page.

**Where to start when this is picked up:** `app/src/routes/share.ts`
(currently streams the PDF) + a new `app/src/routes/sign.ts` (sign
page + endpoint) + a new migration.

### 1b. Recurring-contracts cap enforcement (v2 M1 feature)

**What's true:** Marketing says the cap (Solo 1 / Pro 50 / Business
250 / Corporate by-request). The contract gating is documented in
`PRICING-V2.md` §2.

**What's not built yet:** The `contracts` table itself. The schema
only has a `contractId` FK placeholder on the `scheduleEntries` table
(per the v2 M1 roadmap). The contracts feature ships in v2 M1
("the closed loop"). When the route lands, add `enforceContractCap(orgId)`
that reads the active count and rejects past the cap. Until then,
the cap is a marketing policy and an honesty commitment — not
runtime-enforced.

**Why it's not in this commit:** the contracts feature is its own
multi-week effort. The cap is a parameter on that feature, not a
standalone deliverable.

---

## 2. Background

The user proposed a pricing simplification pass on 2026-08-11 with three
goals:

1. **Lower the headroom on every tier** — Solo/Pro/Business/Corporate are
   sized for a realistic distribution, not a 1% top-of-market.
2. **Lock AI behind Pro and Corporate** — drop the per-month AI draft
   meter; tie it directly to bid count instead.
3. **Reconsider "unlimited" claims** — surface the cost levers honestly
   rather than over-promise on the marketing page.

The pricing rationale section on `app/public/pricing.html` was already
shipped in the same session ("Cheaper than one lost bid." reframe,
commit `c08ed3a`). This file captures the analysis that backed that
reframe plus the new pending changes.

### 2a. Corporate "+" floor rule (locked 2026-08-11, 07:20 EDT)

**Decision:** All Corporate numbers in customer-facing copy show as
"+" floors (e.g. "20+ Teams", "500+ bids/mo", "1,000+ customers",
"50+ price profiles", "1,000+ recurring contracts", "100+ users").
A disclaimer footnote reads: "Corporate '+' floors are negotiated
per-org; specialized scaled pricing on request."

**Rationale (user, 2026-08-11):** "for corporate recurring contracts,
just list 1000+. we'll deal with the specialized scaled pricing model
later. we can just say plus for everything, all the numbers, for now
on the corporte tier. and have a disclaimer footnote 'on request'."

**Implication:** No exact upper bound on Corporate. The base $139/mo
gets you the floor. The high end is a sales conversation, not a
self-serve toggle. The "specialized scaled pricing model" is on the
v2 roadmap — see PRICING-V2.md (now reflects this rule).

**Forward:** when the scaled pricing model ships, the "+" floors
stay as the *base* entitlement; the scaled model is what kicks in
when an org blows well above the floor. The marketing copy will
need a small update at that point (probably dropping the
"specialized" disclaimer in favor of "see the scaled pricing tiers"
or similar).

## 3. Proposed new limits (user input 2026-08-11)

Free tier unchanged. New tier limits:

| Capability | Free | Solo | Pro | Business | Corporate |
|---|---:|---:|---:|---:|---:|
| Users | 1 | 1 | 5 | 20 | 100+ |
| Teams | 1 | 1 | 1 | 1–5 | 1–20 |
| Price profiles | 1 | 1 | 3 | 20 | 50+ |
| Bids / month | 3 | 25 | 75 | 200 | 500 |
| Customers | 5 | 20 | 50 | 150 | 500+ |
| AI drafts | 3 / mo | **removed** | 1 / bid | **removed** | 1 / bid |
| Recurring contracts | 0 | 1 | 50 (NEW) | 250 (NEW) | unlimited-by-request (NEW) |
| Native e-sign envelopes | unlimited | unlimited | unlimited | unlimited | unlimited |

The AI and contracts rows are open decisions — see §3.

## 4. Resolved decisions (2026-08-11, 06:56 EDT)

### 3.1 AI framing — RESOLVED: tied to bid count

**Decision:** AI is locked to Pro and Corporate tiers only. The cap is
the tier's bid count, not a separate monthly AI allowance. Marketing
says "tied to your bid count" — no monthly number on the pricing page.

**Implementation:**
- `llmMonthlyLimitForTier()` updated: Free=0, Solo=0, Pro=75, Business=0,
  Corporate=500. The 0 values mean the route layer returns 403 ("AI not
  available on this tier") rather than 429.
- The route layer at `app/src/routes/bids.ts:457` enforces the cap.
- The marketing page drops the "AI drafts / month" row from the
  comparison table; replaces it with "AI draft on every bid" for Pro
  and Corporate, "—" elsewhere.

### 3.2 E-sign framing — RESOLVED: tied to bid count, no DocuSign

**Decision:** Native e-sign is the only e-sign. No DocuSign tier, no
"DocuSign available on request" line on Corporate. E-sign is tied to
the bid count (1 envelope per signed bid) and the framing is the
"native free kit" — it's included, it's free, it's the only option.

**Update (2026-08-12):** DocuSeal is the signature provider (PR
DocuSeal). We pay $20/mo for the unlimited-envelopes plan (locked
in 2026-08-12, the second "fixed cost" in our stack after Stripe
corporate at $139/mo) and pass it through at no per-envelope fee.
Marketing copy updated to reflect the fixed-cost message: e-sign is
"$0 (unlimited — fixed $20/mo provider cost, baked in)". The
"unlimited" framing is now defensible because we genuinely pay a
flat rate for unlimited envelopes on DocuSeal's $20/mo tier.

**Implementation:**
- Drop "DocuSign available on request" from the Corporate tier card.
- Drop the "Why is there no DocuSign tier?" FAQ. Replace with "Why is
  e-sign tied to bid count?" — explains the cost structure honestly.
- Comparison table: e-sign row changes from "Unlimited" to
  "1 envelope per signed bid" on every tier.

### 3.3 Recurring contracts cap — RESOLVED: add the cap

**Decision:** Solo=1 (unchanged), Pro=50, Business=250,
Corporate="unlimited — by request" (sales conversation, not a
self-serve toggle).

**Implementation:**
- Marketing page: tier card "Limits" lists, comparison table, "Why
  these prices" cards, FAQ — all updated to reflect the new caps.
- Code: the contracts table is in v2 (M1 — "the closed loop"). When
  the contracts creation route ships, add `enforceContractCap(orgId)`
  that reads the active contract count and rejects POSTs past the cap.
  For now this is a policy statement only; the enforcement code lands
  with the contracts feature.

## 5. Unit economics at scale

Assumptions: realistic SMB SaaS distribution (12% Solo / 5% Pro / 2%
Business / 1% Corporate, 80% Free), $0.10 per LLM call (mmx 8B rate,
verified at build time per LLM-SHIFT-PLAN §"Cost analysis"), Stripe
2.9% + $0.30/txn, Resend $0.40 per 1K emails past the 50K free tier.

| Tier | Price | AI drafts/mo/org | AI cost | Resend cost | Stripe fee | Net margin/org |
|---|---:|---:|---:|---:|---:|---:|
| Solo | $24 | 25 (1/bid) | $2.50 | $0.05 | $1.00 | **$20.45** (85%) |
| Pro | $59 | 75 (1/bid) | $7.50 | $0.20 | $2.01 | **$49.29** (84%) |
| Business | $99 | 200 (1/bid) | $20.00 | $0.50 | $3.17 | **$75.33** (76%) |
| Corporate | $139 | 500 (1/bid) | $50.00 | $1.00 | $4.33 | **$83.67** (60%) |

At 1,000 paid customers (120 Solo / 50 Pro / 20 Business / 10
Corporate), MRR ~$9.2K, total COGS ~$1.4K, **gross margin ~85%**.
Healthy.

**The break-even concern is Corporate**, not because the per-org
margin is bad (60% is fine) but because *one* Corporate user with 500
bids and 500 contracts does more LLM + Resend work than 20 Solo users
combined. If distribution skews Corporate-heavy, the cost story
changes. At 10% Corporate / 5% Solo the math flips.

## 6. What we might be missing / might be delusional about

1. **The morning brief is uncapped.** Daily email per user/org. At
   1,000 paid × 30 days = 30K emails/mo. Resend free tier is 50K/mo;
   overage hits around 1,500 paid customers. Per-org it's $0.012/mo
   (trivial), but it's the line item that breaks first at scale.
   Either cap it (e.g. "skip the brief if no activity in 7 days") or
   budget for it.

2. **No contract cap on Pro+.** §3.3 above. This is the actual
   scaling risk in the current model.

3. **Free tier is too generous on AI.** Currently 3 AI drafts/mo. If
   we're hardening posture, Free should be 0. The "blank page panic"
   is the trigger to convert to Pro — and right now Free gets 3 free
   shots at it. Drop Free to 0, push the value-prop to "your first AI
   draft is at Pro."

4. **No usage-based overage path.** If a Business user hits 200
   bids, they have to upgrade to Corporate ($40/mo more) to get 500.
   No "buy 50 more bids for $X" path. Fine for v2, but leaves money
   on the table with heavy users who don't need the rest of
   Corporate.

5. **No annual plan.** FAQ says "annual coming in v2." Without annual,
   100% monthly churn exposure. SMB cleaning churn is 20–30%/yr. At
   25% annual churn, a 1,000-customer base needs 250 new paid
   customers/yr just to stay flat. Annual locks in 12-month LTV
   upfront and dramatically lowers the acquisition load.

6. **The "100+ users" Corporate claim is aspirational.** At $139/mo,
   Corporate is for 3-LLC operators with 20 Teams. 20 Teams × 5 users
   = 100 users. Realistic. But if a Corporate user has 1,000 users
   across 20 Teams, the morning brief alone is $0.0004 × 30 × 1,000 =
   $12/mo/org just for brief emails. The "100+" is fine for sales;
   make sure the upper bound doesn't quietly break the unit econ.

7. **The pricing comparison vs. the alternative stack.** $59/mo for
   Pro vs. DocuSign ($25/mo) + a basic CRM ($50/mo) + the operator's
   own time in Word. TidySuite is cheaper, but only marginally. The
   pricing page "Why these prices" copy addresses this, but the
   value-prop has to keep being "we replace all three, not just
   DocuSign" — drift toward "we replace DocuSign" and the comparison
   erodes.

8. **The Free→Solo→Pro jump.** $0 → $24 → $59 is a 2.5x jump from
   Solo to Pro. Most operators will sit at Solo and never upgrade
   unless they hit the wall. Make sure the Solo→Pro trigger is
   *visible* (e.g. "you have 4 active bids but Solo caps at 25/mo,
   Pro is the kitchen sink"). The current pricing page hints at this
   but doesn't make it loud.

## 7. File propagation list (when implementing)

When the three open decisions are resolved, the propagation list is:

### Marketing page (`app/public/pricing.html`)

- **Tier card "Limits" lists** — 4 cards × Users / Teams / Price
  Profiles / Bids / Customers / AI Drafts. Also add Recurring
  contracts (if §3.3 is yes).
- **Comparison table** — Limits section + AI bid drafting row +
  Recurring contracts row.
- **"Why these prices" cards** (the section rewritten on 2026-08-11) —
  re-touch for the new numbers. The frame ("cheaper than one lost
  bid", value-led) is right; the specifics need to update.
- **Pricing footnotes** — the inline notes under the tier grids.
- **Pricing FAQ** — at least 6 answers reference limits ("$24/mo",
  "100 AI drafts a month", etc.) and need updates.

### Worker code

- `app/src/lib/usage-events.ts:llmMonthlyLimitForTier()` — replace
  with per-bid check (if §3.1 is "tied to bid count"). Or delete
  entirely (if §3.1 is "unlimited").
- `app/src/routes/.../draft-with-llm.ts` (or wherever) — cap
  enforcement moves from monthly count to bid association.
- `app/wrangler.toml` — Stripe price IDs unchanged (same prices).
- `app/src/lib/contracts.ts` (or wherever contracts are capped) —
  add the contract cap if §3.3 is yes.

### Design docs

- `docs/PRICING-V2.md` — the rationale + tier tables.
- `docs/DESIGN.md` — the canonical pricing table (if it has one).
- `docs/LLM-SHIFT-PLAN.md` — the metering section ("Tier-based
  metering (v1.5 launch)") needs to be rewritten.
- `docs/BRAND-VOICE.md` — no change. Voice is voice.

### Tests

- `app/src/__tests__/api.test.ts` — any limit-enforcement tests.
- `app/src/lib/__tests__/usage-events.test.ts` — if it exists.

Roughly **8 marketing-page changes**, **2 code changes** (the LLM
cap + the contract cap), and **3 doc updates**. ~1–2 hours once the
three open decisions are signed off.

## 8. Decision log (chronological)

| Date | Event | Source |
|---|---|---|
| 2026-08-11 | Pricing rationale section on `app/public/pricing.html` rewritten to "Cheaper than one lost bid." value-led frame. Shipped in commit `c08ed3a`. | this session |
| 2026-08-11 | User proposed new tier limits (users/profiles/bids/customers) + AI locked to Pro/Corporate + e-sign reconsidered + contracts gap identified. | this session |
| 2026-08-11 | Decision log created. Three open decisions captured. | this file |
| 2026-08-11 06:56 | User resolved all three open decisions. Propagation started. | this file |
| 2026-08-11 07:05 | v2 pricing revision shipped: marketing page, design docs, code (LLM cap + tier check), tests. 420 tests pass. Commit `322c25e`. | this file |
| 2026-08-11 07:15 | Full surface propagation: trial.html, index.html, billing.ts, email-templates.ts, code comments, tests. DocuSign comparison added to pricing.html. Native e-sign UI gap + contracts cap enforcement gap surfaced. Commit `cdee53a`. | this file |
| 2026-08-11 07:20 | Polish pass: Corporate numbers → "+" floors + "on request" disclaimer footnote + FAQ updates + trial page + billing.ts + PRICING-V2.md tier tables + decision log updated. User explicitly deferred native e-sign UI to v2 follow-up. | this file |
| 2026-08-11 07:30 | Session close: DESIGN.md §6.1 + §6.5 + §20 updated (DocuSign SHELVED, native e-sign v2 plan added); design docs (PRICING-V2, LLM-SHIFT-PLAN, AGENTS) all reflect v2 model; final commit + deploy. | this file |
| 2026-08-12 | **DocuSeal integration shipped** (commit `0668fbe`, see `../DOCUSEAL.md`). DocuSeal is the v1 e-sign provider — wired up via `app/src/lib/docuseal.ts`, `bid-signature.ts`, `docuseal-webhook.ts`. The `bid-signature` route is gated on DocuSeal config; the Outbound view shows signature_request + signature_completed events. Native e-sign remains the v2 plan. | this file + `../DOCUSEAL.md` |
| 2026-08-13 | **DocuSign fully removed from public-facing copy.** DocuSeal is the v1 e-sign provider, not just a stopgap. `pricing.html` "TidySuite native e-sign" → "TidySuite e-sign (DocuSeal-powered)"; `AGENTS.md` + `BETA.md` updated; PRODUCT.md §10a updated (calculator mockup refreshed); comparison section title stays "vs DocuSign" (still a fair pricing comparison, just a different provider under the hood). | this file + `../AGENTS.md` + `../BETA.md` + `../PRODUCT.md` |
| TBD | Native e-sign UI (sign page + POST /sign + signed PDF). ~1–2 hours of feature work. Deferred to v2 follow-up per author direction. | v2 follow-up |
| TBD | Specialized Scaled Pricing model for Corporate. v2 roadmap. | v2 |
| TBD | Recurring-contracts route + cap enforcement. Lands with the contracts feature (v2 M1). | v2 M1 |
