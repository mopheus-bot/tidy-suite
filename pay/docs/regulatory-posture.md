# Regulatory posture

> The US regulatory landscape for a B2B payments product using stablecoins.
> This is a lay-of-the-land, not legal advice. Get counsel before any code.
> **Drafted:** 2026-08-25

## What regulators we touch (Phase 1)

In Phase 1, we touch:

- **Stripe / Plaid (PCI):** Card data never hits our server. We use Stripe
  Elements and Plaid Link. We are SAQ-A eligible.
- **Banking partner (FinCEN / state):** TBD. The partner's license covers
  us as an agent. We register with FinCEN as an MSB if the partner
  requires it.
- **USDC issuer (Circle / Coinbase Institutional):** Internal routing
  layer. No direct regulatory exposure in v1, but we have to OFAC-screen
  any direct USDC wallet addresses we touch.

That's it. Phase 1 is intentionally small.

## What regulators we touch (Phase 2)

Phase 2 adds:

- **FinCEN (direct):** MSB registration, BSA/AML program, suspicious
  activity reports, currency transaction reports.
- **NYDFS:** BitLicense if we operate in NY, or partner with a BitLicense
  holder.
- **State money transmitter licenses:** ~30+ states require direct
  licensing. Some allow "agent of" relationships.
- **CFPB:** If we extend credit (we don't in v1, but AR financing in v2+).
- **OCC:** If we want a national bank charter (we don't, in this decade).
- **SEC:** If our API product or any token we issue is deemed a security.
  We avoid this by not issuing a token.

## What regulators we touch (Phase 3)

Phase 3 adds:

- **Token classification:** If we ever issue a token (we don't plan to),
  SEC / CFTC classification risk.
- **OFAC:** Sanctions screening for any on-chain transactions we touch.
- **State virtual currency licensing:** If our chain's native asset is
  deemed a "virtual currency" under state law (varies by state).

## Banking partner shortlist

For Phase 1, we need a partner that:

- Holds customer funds (USD + USDC)
- Initiates same-day ACH
- Provides API + dashboard
- Has a regulatory posture we can ride
- Charges a fee that lets us hit a 0.3% take rate

**Candidates:**

### Stripe Treasury

- **Pros:** API quality, brand, Tidemark program
- **Cons:** Stripe Connect exists; we might be competing with our partner
- **Pricing:** TBD, typically per-account + per-transaction

### Column (bank)

- **Pros:** Bank charter, API-first, platform play
- **Cons:** Newer, less proven
- **Pricing:** Per-account + per-transaction; volume-based

### Bridge (Stripe-owned as of 2024)

- **Pros:** Stablecoin-native, API quality
- **Cons:** Acquired by Stripe; may compete with us eventually
- **Pricing:** Per-transaction; volume-based

### Mercury

- **Pros:** SMB-friendly, great UX
- **Cons:** Not a payments processor; doesn't do USDC issuance at scale
- **Pricing:** Per-account + per-ACH

### Lead Bank / Synapse / Treasury Prime

- **Pros:** Banking-as-a-Service
- **Cons:** Banking-as-a-Service has had a rough year (Synapse meltdown 2024)
- **Pricing:** Per-account + per-transaction; partner programs vary

### Cross River Bank / Celtic Bank

- **Pros:** Established BaaS, fintech-friendly
- **Cons:** Compliance-heavy, slower integration
- **Pricing:** Per-account + per-transaction; partner programs vary

**Recommendation:** Open conversations with Column and Bridge in
parallel. Decide based on (a) integration speed, (b) same-day ACH
coverage, (c) USDC handling, (d) willingness to support our
sub-merchant-of-Tidy model.

## Counsel shortlist (not endorsements)

For Phase 1:

- General fintech counsel (any firm with a stablecoin practice)
- BSA/AML consultant for the program design

For Phase 2:

- Money transmitter licensing counsel (multiple firms, all competent)
- Banking regulatory counsel (separate specialty)

## Risk register

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Banking partner freezes customer funds | Low | High | Diversify across two partners in Phase 1. |
| USDC depegs | Low | High | ≤4 hour exposure. Banking partner holds USD reserves. |
| State regulator sends a letter | Medium | Medium | Counsel from day one. Response playbook. |
| Stripe / Plaid outages | Medium | Low | Failover to banking partner's hosted checkout. |
| Customer chargebacks spike | Medium | Medium | Reserve policy. Dispute SLA. |
| PCI scope expansion | Low | High | Never touch card data. SAQ-A only. |
| OFAC screening fails on a USDC wallet | Low | Medium | Don't touch direct USDC addresses in v1. Route through banking partner. |
| Banking partner exits BaaS | Medium | High | This is the Synapse 2024 risk. Pick partners with diversified business models. |
| BitLicense scope in NY | High | Medium | Banking partner's license should cover us; verify. |
| Reg-E dispute loss | Medium | Medium | Customer service is the first line of defense. Refund SLA. |
