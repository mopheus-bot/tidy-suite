# PRICING-DECISION-LOG.md — v3 (2026-08-18, fairness cap + per-user overage)

> **Status (2026-08-18, 07:00 EDT):** **v3 LOCKED.** The v3 pricing
> revision collapses the v0.9.1 ($24/$59/$99/$139) prices into
> **$19 / $39 / $69 / $119 floor + $1.50/user beyond 100**. The Free
> tier expanded to 10 bids/mo + 15 customers (a "real free tier").
> The headline rule: **margin cap at 2–2.5x of cost on every paid
> tier**, and **the per-user overage rate is linear with no bulk
> discount** (passes the cheap-stack savings to the teams).
>
> **What's new in v3 vs. v2 (2026-08-11):**
> - Solo: $24 → **$19** (-21%)
> - Pro: $59 → **$39** (-34%)
> - Business: $99 → **$69** (-30%)
> - Corporate: $139 floor → **$119 floor + $1.50/user beyond 100** (-15% at the floor, linear above)
> - Free: 3 bids/mo → **10 bids/mo**, 5 customers → **15 customers**
> - Solo users: 1 → **up to 2** (TIER-AUDIT §3.6 fix applied)
> - Solo contracts: 1 → **5** (TIER-AUDIT §3.3 fix applied)
> - AI on Business: ✓ (TIER-AUDIT §3.1 fix applied)
> - Schedule Lite on Business: ✓ (TIER-AUDIT §3.2 fix applied)
> - Customer Portal Lite on Business: ✓ (TIER-AUDIT §3.4 fix applied)
> - **`free_tier_override` column** on `organizations` for internal TidySuite team accounts (Morgan → lifetime Corporate, Prav → lifetime Business)
> - Per-user overage model on Corporate (linear $1.50/user, no bulk discount, 2-2.5x margin)
> - Internal accounts auto-migrate (no real customers yet, all test accounts)
>
> **What's in the propagation (when you say "go"):**
> - `app/public/pricing.html` — tier card prices + comparison table + schema.org Offer + FAQ + overage matrix
> - `app/public/trial.html` — the "Converts to Pro at $X/mo" / "Converts to Corporate at $Y/mo" lines
> - `app/public/index.html` — pricing mentions in hero / footer / OG tags
> - `app/wrangler.toml` — Stripe price ID env vars (after Stripe dashboard update — manual, requires your hand)
> - `app/src/db/schema.ts` — `free_tier_override` column
> - New migration `app/migrations/00XX_free_tier_override.sql`
> - `app/src/lib/auth-middleware.ts` — `effectiveTier()` helper update
> - D1 SQL: `UPDATE organizations SET free_tier_override = 'corporate' WHERE id = '<morgan_org_id>'` + same for Prav
> - 3 marketing-page price-display tests
> - 1 `effectiveTier()` test
>
> **What changed since the v2 closeout (2026-08-13):**
>
> | Date | Change | Lives in |
> |---|---|---|
> | 2026-08-15 | v2 marketing-refresh story + landing page + 4 personas locked | `MARKETING-REFRESH.md` |
> | 2026-08-17 | TIER-AUDIT identifies 12 gaps (AI on Business, Schedule Lite on Business, etc.) | `TIER-AUDIT.md` |
> | 2026-08-18 | v3 pricing revision locked (fairness cap, per-user overage, Free expansion) | this file + `DESIGN.md` §6 + `MARKETING-REFRESH.md` §2.3 |
> | TBD | Marketing page rewrites (pricing.html, trial.html, index.html) + Stripe config + the propagation | follow-up commit |
> | TBD | TIER-AUDIT fixes in code (Solo users 1→2, Solo contracts 1→5, AI on Business, Schedule Lite on Business, Customer Portal Lite on Business) | follow-up commit |
> | TBD | `free_tier_override` migration + 2 row updates | follow-up commit |

## What this is

A working decision log for the v3 pricing revision. The v3 changes
collapse the prior v0.9.1 prices, expand the Free tier, add the
per-user overage model, and lock the `free_tier_override` mechanism
for internal accounts. The internal pricing model is in
[`DESIGN.md`](./DESIGN.md) §6 (v3, locked 2026-08-18). The marketing
surface is in [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) §2.3
(locked 2026-08-18).

## Where the current state lives

- **Canonical pricing model** — [`DESIGN.md`](./DESIGN.md) §6 (v3, locked 2026-08-18) — the per-tier table + the Corporate overage model + the per-tier cost data + the `free_tier_override` mechanism.
- **Marketing pricing page** — [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) §2.3 (locked 2026-08-18) — the locked pricing table + the "Why Tidy" comparison.
- **v2 archive (2026-08-11 session)** — [`archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) — the working decision log for the v2 pricing simplification pass.
- **Tier metering (AI / contracts / users / e-sign)** — code in `app/src/lib/usage-events.ts` + `app/src/routes/bids.ts:457` (AI cap) + `app/src/lib/auth-middleware.ts` (effective tier after the `free_tier_override` change).
- **Marketing pricing follow-ups (the TIER-AUDIT fixes + the marketing page rewrites)** — [`TIER-AUDIT.md`](./TIER-AUDIT.md), [`DESIGN.md`](./DESIGN.md) §6.1, [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) §2.3.

## v3 rationale (2026-08-18, per user direction)

- **Fairness cap on margin:** the 10x cost ceiling from the prior
  framing was the absolute hard cap, but the user wanted tighter —
  the 2.5x target is the floor of "fair." Actual multiples (1.97x
  at the Corporate floor, 2.4–5.4x across the paid tiers) sit
  comfortably between the floor and the ceiling.
- **Per-user overage, no bulk discount:** the user's stated rule is
  "no discount with massive usage, just pass the savings of our
  cheap stack onto the teams." The $1.50/user linear rate (2.5x of
  per-user cost) is constant regardless of org size. A 1,000-user
  company pays $1.46/user average (because the $119 floor is
  amortized); a 100-user company pays $1.19/user. The overage
  itself is constant.
- **Free tier expansion:** 3 bids/mo → 10 bids/mo, 5 customers → 15
  customers. "Real free" without cannibalizing Solo (Solo is
  "manual invoicing + branded share" — value-add beyond volume).
- **`free_tier_override` mechanism:** the 2 internal TidySuite team
  accounts (Morgan's `morgan@tidyhq.app` org + Prav's
  `billing@example.com` org) get lifetime Corporate /
  Business features with no billing. All other test accounts
  auto-migrate to the new pricing for their current tier.

## v3 cost basis (internal, NEVER published)

Per [`DESIGN.md`](./DESIGN.md) §6.5, the per-tier cost at the v3
prices (assuming realistic SMB SaaS distribution, $0.10/LLM call,
Stripe 2.9% + $0.30/txn, Resend $0.40/1K past 50K free tier,
DocuSeal $20/mo flat):

| Tier | Price | Cost | Margin | Multiple |
|---|---:|---:|---:|---:|
| Solo | $19 | $3.55 | $15.45 | 5.35x |
| Pro | $39 | $9.71 | $29.29 | 4.02x |
| Business | $69 | $23.67 | $45.33 | 2.92x |
| Corporate (floor) | $119 | $55.33 | $63.67 | 1.97x |
| Corporate (per user, 101+) | $1.50/user | $0.50-0.80/user | $0.70-1.00/user | 1.9–3.0x |

**At 1,000 paid customers (120 Solo / 50 Pro / 20 Business / 10
Corporate), MRR ~$5,200 (vs. $9,200 at v2 prices), total COGS ~$1,200,
gross margin ~77%.** Healthy, less than v2's 85%, but fair.

## File propagation list (when implementing)

When the user says "go" on the v3 propagation, the work is:

### Marketing page (`app/public/pricing.html`)

- **Tier card "Limits" lists** — 5 cards × Users / Teams / Price
  Profiles / Bids / Customers / Contracts. New prices ($19 / $39 /
  $69 / $119+ / Free 10 bids 15 customers).
- **Comparison table** — Limits section + AI bid drafting row +
  Recurring contracts row + Free expansion.
- **"Why these prices" cards** (the section rewritten on 2026-08-11) —
  re-touch for the new numbers. The "fairness cap" frame replaces
  the "cheaper than one lost bid" frame.
- **Pricing footnotes** — the inline notes under the tier grids.
- **Pricing FAQ** — at least 6 answers reference limits and need updates.
- **Corporate overage matrix** — new section: "$1.50/user beyond 100,
  linear, no bulk discount. The per-user price doesn't change as
  you grow."

### Worker code

- `app/src/db/schema.ts` — add `free_tier_override` to `organizations`
- New migration `app/migrations/00XX_free_tier_override.sql`
- `app/src/lib/auth-middleware.ts` — `effectiveTier()` helper
- D1 SQL: 2 row updates (Morgan + Prav)
- `app/wrangler.toml` — Stripe price ID env vars (after Stripe dashboard update)
- TIER-AUDIT code fixes (1-line each): Solo 1→2 users, Solo 1→5 contracts, AI on Business, Schedule Lite on Business, Customer Portal Lite on Business

### Design docs

- `docs/DESIGN.md` §6 (v3, this commit) ✅ DONE
- `docs/MARKETING-REFRESH.md` §2.3 + §6.1 + §6.3 (v3, this commit) 🟡 PARTIAL 2026-08-18 15:38 EDT — v3 copy + free-tier section + Why Tidy table + trust signals shipped in `app/public/index.html`; the 3 image_synthesize overview images replaced with real 2K captures (commits `4b87dfb` + `41de132`); the v3 `free_tier_override` mechanism (Prav lifetime business, Morgan lifetime corporate) shipped in `4b87dfb`. Open polish (next session if user wants): light-mode captures (current all dark), close-the-topnav-popup re-capture, specific copy edits. See `docs/MARKETING-REFRESH-REDO-2026-08-18.md` for the full plan.
- `docs/PRICING-DECISION-LOG.md` (v3 entry, this commit) ✅ DONE
- `docs/AEO-SEO-STRATEGY.md` — the schema.org product snippets (next)
- `docs/TIER-AUDIT.md` — the feature/tier matrix refresh (next)
- `docs/BRAND-VOICE.md` — no change (voice is voice)
- `docs/PRODUCT.md` — the customer profile + the pricing references (scan + update)

### Tests

- `app/src/__tests__/v2-m2-plus-h9-1-notification-foundation.test.ts` — no change
- `app/src/__tests__/...marketing-pricing.test.ts` (NEW) — 3 price-display tests
- `app/src/__tests__/...effective-tier.test.ts` (NEW) — 1 `effectiveTier()` test

Roughly **8 marketing-page changes**, **2 code changes** (the
`free_tier_override` migration + the `effectiveTier()` helper), and
**5 doc updates** (this commit). Plus 5 TIER-AUDIT code fixes
(follow-up commit). Plus Stripe dashboard work (manual, requires
your hand). ~2-3 days of work total once you say "go."
