# Tidy Pay — Roadmap

> **Status:** Three-phase plan. Phase 1 is the only thing we've committed to.
> Phases 2 and 3 are conditional on Phase 1 succeeding.
> **Locked:** 2026-08-25

## Phase 1 — Tidy Pay v1 (the only thing we're building)

**Timeline:** 6–9 months from green light.
**Cost:** $200K–$500K (mostly eng + banking partner integration).
**Form:** Inside the Tidy repo, sibling of `app/`, `marketing/`, `ios/`.
**Entity:** Tidy (same corporate entity).
**Brand:** TBD — see `docs/naming.md`.

**What we ship:**

- Tidy users can offer their B2B customers a "Pay in 4 hours" option on every invoice
- Buyer-side checkout link (invisible whether they pay ACH or USDC)
- Same-day ACH off-ramp to the service business's bank
- USDC on Base as the underlying rail (invisible)
- Reconciliation + accounting hooks (QuickBooks export)

**What we do NOT ship:**

- No chain
- No token
- No separate brand
- No mobile app
- No white-label for non-Tidy users
- No consumer crypto wallet
- No multi-currency (USD only)
- No international (US only)
- No programmatic API for non-Tidy users (Tidy UI only)

**Success criteria (after 6 months of GA):**

- 1,000+ active service businesses using Tidy Pay
- 10,000+ invoices paid via the rail
- 30%+ opt-in rate on the "Get paid in 4 hours" prompt (Tidy users, on invoices where it's offered)
- 0.3% take rate (less than Stripe's 2.9% + $0.30) — actual take rate negotiated with banking partner
- Same-day settlement working at >95% of US banks (excluding credit unions)
- <1% support tickets per transaction
- Zero regulatory findings

**Decision gate to Phase 2:** any of:

- 5,000+ active service businesses using Tidy Pay, OR
- $50M+ ARR equivalent in payment volume, OR
- A banking partner explicitly asks us to be a regulated issuer

If none of those triggers, we stay in Phase 1 and tune economics.

## Phase 2 — Regulated stablecoin / payments entity (12–18 months after Phase 1 trigger)

**Timeline:** 12–18 months from decision.
**Cost:** $1M–$3M (regulatory is the real cost).
**Form:** Separate corporate entity, separate repo, separate cap table.
**Entity:** New — Tidy Pay Inc. / TidySuite Pay Inc. / [name from `docs/naming.md`].
**Brand:** Whatever we picked in `docs/naming.md`.

**What changes:**

- Tidy is a customer, distribution partner, and equity holder — not a parent
- Regulated reserves, Big 4 audit, NYDFS / state money transmitter licenses
- API-first product (Bridge / Stripe Treasury style developer surface)
- Banking partnership locked in: Stripe Treasury, Column, or Bridge
- Compliance team hired (CCO, BSA officer)

**What we do NOT build:**

- No chain (that's Phase 3, and probably never)
- No L1 token
- No consumer-facing wallet

**Success criteria:**

- $200M+ annual payment volume
- 50+ developer customers using the API
- Regulatory exam passed (FinCEN, state)

## Phase 3 — Chain (only if the chain is the moat)

**Timeline:** 9–15+ months from decision.
**Cost:** $500K–$2M.
**Form:** Possibly another entity. Possibly the Phase 2 entity with a chain product.
**Realistic chance this happens:** ~20%. The chain is almost never the moat in 2026.

**When this makes sense:**

- Need programmable money at the protocol level (escrow, multi-currency, atomic settlement)
- Need settlement on a chain that doesn't depend on a single L1's governance
- Have a thesis that the chain is the *only* way to express the product

**When this does NOT make sense (the default):**

- USDC on Base already does everything we need
- An L2 is a $500K–$2M bet on a thesis that's been wrong for ~80% of 2024–2026 launches
- Hyperliquid and dYdX v4 are the only recent app-chains that earned their place, and each had something the chain was the only way to express

**What we would build if we got here:**

- OP Stack or Arbitrum Orbit L2
- Native account abstraction (no seed phrases for SMBs)
- Native compliance module (optional, opt-in)
- B2B primitives at the protocol level: programmable escrow, invoice NFTs, transfer restrictions
- Settles to Ethereum (or another L1 if there's a reason)

## What "earn its place" means across all phases

For Tidy Pay to be a TidySuite-Software-grade product, it must satisfy all five:

1. **Real user problem** — SMB B2B settlement. The service business gets paid faster; the customer doesn't have to think about it.
2. **Real distribution** — Tidy user base for v1; developer API for v2; ecosystem for v3.
3. **Real regulatory posture** — Banking partner + counsel + audit from day one of any phase that holds customer funds.
4. **Real differentiation** — Not "we're faster/cheaper." The differentiation: *we serve a user no one else serves, with a UX no one else has, in a way that fits how they already work.*
5. **A story for the 99.5% of US SMBs who don't use crypto** — "Crypto" is not the product. "Get paid in 4 hours instead of 47 days" is the product.

If any of those five is missing, we don't ship.
