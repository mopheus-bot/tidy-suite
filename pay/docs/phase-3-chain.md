# Phase 3 — A chain (probably never)

> Triggered by Phase 2 success. This doc describes when and how.
> **Realistic chance we ever build this:** ~20%.

## When this makes sense

A chain is the answer if, and only if, we need a primitive the existing
L1/L2 ecosystem can't provide. In 2026, that's a short list:

1. **Programmable escrow at the protocol level** — not a smart contract
   wrapper, but a base-layer primitive that any wallet can use. Useful
   for: B2B milestones, contingent payouts, dispute resolution.
2. **Multi-currency atomic settlement** — the buyer pays in EUR, the
   seller receives in USD, atomically, with the FX happening inside the
   transaction. Useful for: international B2B.
3. **On-chain compliance module** — KYC, sanctions screening, transfer
   restrictions as protocol features, not as third-party middleware.
   Useful for: regulated issuers, RWA tokenization.
4. **Cost economics that USDC on Base can't match** — sub-cent per
   transaction, predictable. Useful for: micro-payments, high-frequency
   settlement.

If Phase 2 has product requirements that hit 2+ of these, Phase 3 makes sense.

If Phase 2's product roadmap is "more B2B features, more banks, more
countries" — Phase 3 is the wrong answer. USDC on Base already does the
crypto part. The non-crypto part is the work.

## When this does NOT make sense (the default)

The chain is almost never the moat in 2026. The moats are:

- Banking relationships
- Compliance posture
- Distribution
- Developer ecosystem
- Brand trust

A chain gives you none of those. Hyperliquid, dYdX v4, and Worldcoin are
the only recent app-chains that earned their place, and each had
something the chain was the *only* way to express:

- **Hyperliquid:** a perpetual-futures DEX where the order book, the
  matching engine, and the validator set are the same system. The chain
  is the product.
- **dYdX v4:** same — a perp DEX that needed its own chain for
  performance + governance reasons.
- **Worldcoin / World Chain:** a chain optimized for proving-human
  identity, on a chain that the World App could natively use.

Our product is not that. Our product is "SMBs get paid faster." A chain
doesn't help. The chain would be a marketing artifact, and a $1M
marketing artifact is a bad trade.

## If we ever build this

**Choice of stack:**

- **OP Stack (Bedrock):** default in 2026. Used by Worldcoin, Coinbase's Base, Zora, Mode.
- **Arbitrum Orbit:** if we need Arbitrum-specific tooling or ecosystem.
- **Polygon CDK:** if we want to settle to Polygon and benefit from their ecosystem.

**Default:** OP Stack. Most battle-tested, most documented, most ecosystem.

**What we would build:**

- Native account abstraction (no seed phrases for SMBs — they sign in with email)
- Native compliance module (KYC, sanctions, transfer restrictions)
- B2B primitives at the protocol level: programmable escrow, invoice NFTs
- Settles to Ethereum (or Base, depending on gas economics)
- Validator set: TBD. Probably a small set of banking partners + the entity itself.

**What we would NOT build:**

- A token (we'd issue USDC, not a governance token, for the foreseeable future)
- A consumer wallet
- A DEX
- An L1 (we'd be an L2 / app-chain)
- A bridge (we'd use canonical messaging to Ethereum or Base)

## Phase 3 cost estimate

| Category | Estimate |
|---|---|
| Engineering (2–4 FT, fully loaded, 9–15 months) | $500K–$1.5M |
| Audit (chain + bridge + contracts) | $300K–$800K |
| Sequencer infrastructure | $100K–$300K / year |
| Validator onboarding + operations | $100K–$200K / year |
| Legal (token? probably not. Chain? maybe.) | $100K–$300K |
| Buffer (30%) | $300K–$600K |
| **Total first 18 months** | **$1.4M–$3.7M** |

This is the most expensive "we'll think about it later" in the company. Don't commit to it without a Phase 2 product reason.

## What we tell the user if Phase 3 ever starts

If we ever build a chain, it's because Phase 2 hit a wall that
USDC-on-Base couldn't get past. The public message would be technical
and specific. We would NOT say "we're a blockchain company." We would
say "we built a settlement layer optimized for SMB B2B payments, because
existing chains couldn't do X." X is concrete. The chain is the
implementation detail, not the marketing.
