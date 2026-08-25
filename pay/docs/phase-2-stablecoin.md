# Phase 2 — Regulated stablecoin / payments entity

> Triggered by Phase 1 success. See `../ROADMAP.md` for the decision gate.

## What triggers this

Any of:

- 5,000+ active service businesses using Tidy Pay
- $50M+ ARR equivalent in payment volume
- A banking partner explicitly asks us to be a regulated issuer

## What changes in Phase 2

### Corporate

- New entity: Tidy Pay Inc. / TidySuite Pay Inc. / [name from `naming.md`]
- Tidy becomes a customer, distribution partner, and equity holder
- New cap table. New investors. New board.
- Banking partner becomes a direct counterparty (not a Stripe/Column reseller)

### Regulatory

- FinCEN MSB registration
- State money transmitter licenses (NYDFS, plus the states that require direct licensing — ~30+)
- BSA / AML program
- Big 4 audit
- Reserve attestation
- Compliance team: CCO, BSA officer, MLRO

### Product

- API-first (developers, not just Tidy users)
- Direct USDC issuance (TBD — Circle USDC, USDS, our own)
- Programmable payment primitives
- B2B-specific features: invoice linking, AR automation, tax reporting
- White-label for non-Tidy partners

### Tech

- Spin out of the Tidy repo: `tidy/pay/` → `~/Documents/tidy-software/<newname>/` (or wherever the new entity lives)
- Same stack: Hono + Workers + D1 + Drizzle
- New D1, new Worker, new `wrangler.toml`
- New corporate AWS/GCP account (if needed)
- New banking partner contract (likely a different one, more direct)

## What does NOT change

- The product thesis (B2B payment rail for the real service economy)
- The user (still SMBs, still B2B)
- The wedge (still "Get paid in 4 hours")
- The brand (still whatever we picked in `naming.md`)

## Phase 2 cost estimate

| Category | Estimate |
|---|---|
| Engineering (3–5 FT, fully loaded, 12–18 months) | $1M–$2M |
| Compliance team (CCO, BSA officer, MLRO) | $500K–$1M / year |
| Regulatory counsel + licensing | $300K–$800K |
| Big 4 audit + reserve attestation | $200K–$400K / year |
| Banking partner direct integration | $100K–$300K |
| Buffer (30%) | $400K–$800K |
| **Total first 18 months** | **$2.5M–$5.3M** |

Half of this is people. The licensing and audit are non-negotiable. This is why Phase 1 exists — to validate the thesis at $300K–$500K before committing to Phase 2's burn.

## Phase 2 risks

- **Regulatory rejection.** If FinCEN or NYDFS pushes back, we pause the entity and stay in Phase 1 with the existing banking partner relationship.
- **Banking partner falls through in Phase 2.** Direct banking relationships are hard. Stripe Treasury / Column / Bridge are resellers; we need a direct bank for issuance. This is a 6–12 month search.
- **The unit economics don't scale.** If we can't get below 1.0% blended cost, the 0.3% take rate never works. We'd need to either raise the take rate (and risk losing the wedge) or find a different model.
- **Circle / Tether event.** USDC issuer insolvency or USDC regulatory event would force a redesign. Diversify to USDS / PYUSD as a contingency, but not in v1.
- **Stripe launches a competing product.** Stripe Connect + Stripe Treasury already covers the rails; if Stripe ships a "Stripe SMB" product with fast-pay, our wedge narrows. Bridge acquisition (Nov 2024) suggests Stripe is thinking about this. Mitigation: be the SMB-UX layer, not the rail.

## What we tell the user when Phase 2 starts

When the trigger fires, the public message is:

> "Tidy Pay is becoming [newname]. Same product, same team, same mission — but as a regulated financial institution, not a SaaS feature. Tidy is our launch partner and largest customer. Our roadmap accelerates from here."

The internal message is the corporate structure change. Don't over-promise the product. Phase 2 is structural, not new product.
