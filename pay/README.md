# Tidy Pay

> **Status:** Scaffolding only. No implementation has started.
> **Project root:** `/Users/mo/Documents/tidy-software/tidy/pay/`
> **Product line:** TidySuite
> **Author:** Morgan Getkin · 2026-08-25

A B2B payment rail for the real service economy. v1 ships as a Tidy-integrated
product: service businesses on Tidy can offer their B2B customers a "Get paid
in 4 hours" option on every invoice. Stablecoin economics underneath. Crypto
is invisible to the user.

The thesis in one paragraph: every other "crypto for B2B" product is either
consumer-tilted (Coinbase Commerce, BitPay) or institutional-only (no SMB UX).
The largest real-economy segment in the US — small and mid-sized service
businesses settling invoices in 30/60/90 days — is unserved. Tidy owns the
front of that funnel. Pay is the rail.

## What's here

- `AGENTS.md` — module-level agent rules
- `ROADMAP.md` — three-phase plan (Path 1, Path 2, Path 3)
- `DESIGN.md` — the product thesis and v1 design
- `docs/` — canonical supporting docs

## What's NOT here (yet)

- No `package.json` — no dependencies until the stack is approved
- No `wrangler.toml` — no Worker until Phase 1 starts
- No `tsconfig.json` — no TS config until Phase 1 starts
- No `migrations/` — no D1 schema until Phase 1 starts
- No `src/` — no code
- No `test-stubs/` — no tests
- No `scripts/` — no tooling
- No `.gitignore` for pay/-specific secrets (Tidy root `.gitignore` is sufficient for now)
- No `wrangler` deploys
- No commits to git

This is by design. The plan is in the docs. The code waits for the green light.

## Where to start

- For the **why**: read `DESIGN.md`
- For the **when**: read `ROADMAP.md`
- For the **what-not-yet**: read `docs/naming.md` and `docs/regulatory-posture.md`
- For the **how it ships**: read `docs/phase-1-tidy-pay.md`
- For the **build**: there's nothing to build yet. Wait for the green light.

## Phase summary (one line each)

- **Phase 1 (Tidy Pay v1, 6–9 months, $200K–$500K):** App on the Tidy repo. SMBs offer "Get paid in 4 hours" on invoices. USDC on Base underneath. Same-day ACH off-ramp. Banking partner TBD.
- **Phase 2 (Regulated stablecoin / payments entity, 12–18 months, $1M–$3M):** Triggered by Phase 1 success. Spin out. FinCEN, state MTL, Big 4 audit. API-first.
- **Phase 3 (Chain, 9–15+ months, $500K–$2M, ~20% chance):** Only if the chain is the moat. Probably never. USDC on Base already does the crypto part.
