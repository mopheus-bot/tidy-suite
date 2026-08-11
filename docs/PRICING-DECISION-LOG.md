# Pricing decision log

> **Status (2026-08-11):** Analysis complete. Three open decisions pending
> user sign-off. Do not propagate pricing changes until those three are
> resolved.
>
> **Pairs with:** [`PRICING-V2.md`](./PRICING-V2.md) (canonical v2 plan) ·
> [`LLM-SHIFT-PLAN.md`](./LLM-SHIFT-PLAN.md) (LLM metering model) ·
> [`DESIGN.md`](./DESIGN.md) (system-of-record) · [`PRODUCT.md`](./PRODUCT.md)
> (positioning).

## 1. Background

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

## 2. Proposed new limits (user input 2026-08-11)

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

## 3. Open decisions (need user sign-off before propagation)

### 3.1 AI framing — "tied to bid count" vs "unlimited"

**Current state:** Per-month cap enforced in
`app/src/lib/usage-events.ts:llmMonthlyLimitForTier()`. Free=3, Solo=25,
Pro=100, Business=∞, Corporate=2000.

**Proposed:** Lock AI to Pro+ (drop from Free and Business) and meter
"1 AI draft per bid" instead of monthly. The cost scales linearly with
bids, which are themselves capped, so the cost story is defensible
without the "unlimited" marketing claim.

**Open question for user:** "Tied to your bid count" (my recommendation)
or "Unlimited at Pro and Corporate" (if the marketing punch matters more
than the cost story)? My take: tie-to-bid-count. "Unlimited" leaves no
cost lever and bites us when a heavy Corporate user drafts 500 times in
a week.

### 3.2 E-sign framing — "unlimited" vs "tied to bid count"

**Current state:** "Unlimited" on every tier, in the comparison table
and the FAQ. Backed by `app/src/lib/email.ts` + the signed-envelope
storage flow.

**Proposed:** Keep "unlimited" (it's the DocuSign antidote — the whole
point) but add a one-liner footnote explaining the cost structure:
"Unlimited e-sign at every tier; cost is storage-only, not token-based."

**Open question for user:** Keep "unlimited" + cost footnote (my
recommendation), or tie to bid count to match the AI framing? My take:
keep unlimited. The DocuSign comparison is the operator's existing
anxiety; don't give that up for internal consistency.

### 3.3 Recurring contracts cap — add or punt to v2

**Current state:** "Unlimited recurring contracts" on Pro+ per the
comparison table. Each contract drives monthly invoicing (1 Resend
email per active contract + 1 Stripe relay call if autopay is on + D1
row). PRICING-V2.md §2 confirms the design.

**The hole:** Contracts are the actual scaling cost driver, not bids.
A Corporate user running 1,000 active contracts does 1,000 Resend
emails/mo, 1,000 D1 invoice rows, and a non-trivial chunk of the
Resend free tier *per org*. PRICING-V2.md says "unlimited" but doesn't
price in the cost.

**Proposed:** Add a contract cap. Solo=1 (already there), Pro=50,
Business=250, Corporate="unlimited — by request" (i.e. the high end
becomes a sales conversation, not a self-serve toggle).

**Open question for user:** Add the cap I proposed, or punt to v2 and
accept the scaling risk? My take: add the cap. The Resend math gets
ugly fast and the v2 plan doesn't address it.

## 4. Unit economics at scale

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

## 5. What we might be missing / might be delusional about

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

## 6. File propagation list (when implementing)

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

## 7. Decision log (chronological)

| Date | Event | Source |
|---|---|---|
| 2026-08-11 | Pricing rationale section on `app/public/pricing.html` rewritten to "Cheaper than one lost bid." value-led frame. Shipped in commit `c08ed3a`. | this session |
| 2026-08-11 | User proposed new tier limits (users/profiles/bids/customers) + AI locked to Pro/Corporate + e-sign reconsidered + contracts gap identified. | this session |
| 2026-08-11 | Decision log created. Three open decisions captured. | this file |
| TBD | Open decisions resolved and propagated globally. | pending |
