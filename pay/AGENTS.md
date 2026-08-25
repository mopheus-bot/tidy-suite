# AGENTS.md — Tidy Pay

> Read by AI coding agents and humans. Defines the rules of engagement for the
> `pay/` module. **Status: scaffolding only. No implementation has started.**
> Do not write code, do not add dependencies, do not add a `package.json` yet.

## What this is

Tidy Pay is a TidySuite product: a B2B payment rail for the real
service economy, built on top of stablecoin economics. v1 ships as a
Tidy-integrated product. v2+ may spin out as a separate regulated entity.

- **Repo path:** `tidy/pay/` (sibling of `tidy/app/`, `tidy/marketing/`, `tidy/ios/`)
- **Product line:** TidySuite (NOT the authoring agent; NOT Tidy; NOT yet "Tidy Pay" — see `docs/naming.md`)
- **Status:** Scaffolding only. No code. No dependencies. No Worker. No D1 binding.

## Stack (proposed, NOT locked)

Match Tidy wherever possible:

- **Runtime:** Cloudflare Workers
- **Framework:** Hono
- **Language:** TypeScript strict
- **Database:** D1 (SQLite) via Drizzle (separate binding)
- **Crypto:** USDC on Base (primary), Solana (secondary) — no decision yet, see `docs/tech-stack.md`
- **Banking partner:** TBD — see `docs/regulatory-posture.md`

Stack is **proposed, not committed.** Do not add a `package.json`, `wrangler.toml`,
`tsconfig.json`, `migrations/`, or `src/` until the stack is locked in
`DESIGN.md` and the user has explicitly approved.

## Working rules

1. **DO NOT implement until the user says so.** This module is in scaffolding mode. The docs describe the plan. The code does not exist yet.
2. **DO NOT add `package.json` / `wrangler.toml` / `tsconfig.json` / `migrations/` / `src/` / `test-stubs/` / `scripts/` yet.** Adding these without an approved plan locks decisions that should stay open.
3. **DO NOT import from `tidy/app/` for product logic.** The pay/ module is a sibling, not a feature. See `docs/integration-boundary.md`. Shared types and utilities are fine via a published internal package, never via deep imports.
4. **DO spell it `tidy-software/` not `motheus-software/`.** Project root: `/Users/mo/Documents/tidy-software/tidy/pay/`. Verify before every write. This is a recurring bug — see user memory.
5. **DO spell the brand `tidy` not `motheus`.** Same rule. Applies to docs, code, commits, deploys, marketing.
6. **DO follow Tidy's hard rules by extension:** no floats for money (integer cents), TypeScript strict, no committing `.dev.vars`, no `pnpm build` while `wrangler dev` is up (if/when those tools are added).
7. **DO keep the `pay/` boundary clean.** Anything that's "the product" goes here. Anything that's "Tidy the SaaS" stays in `app/`. The boundary is what makes Phase 2 (spin-out) a 1-week task instead of a 3-month disentanglement.
8. **DO read `DESIGN.md` before writing any product copy.** Marketing pages are simplifications, canonical wording lives in the design doc. Same rule as Tidy.
9. **DO update the relevant doc, not the README, when the plan changes.** README is the entry point. Each topic has its own doc under `docs/`.
10. **DO NOT use "the authoring agent" branding on anything pay/-related.** the authoring agent is the studio. TidySuite is the product line that Tidy and Pay both sit under. See `docs/naming.md`.
11. **DO NOT commit anything to git without explicit user approval.** This scaffolding is in the working tree. The user reviews, edits, then commits.

## Where the canonical plan lives

- `README.md` — entry point, what this is, current status, what's NOT here
- `ROADMAP.md` — the three-phase plan (Phase 1, Phase 2, Phase 3) and decision gates
- `DESIGN.md` — the product thesis and v1 design (canonical)
- `docs/phase-1-tidy-pay.md` — v1 detailed plan
- `docs/phase-2-stablecoin.md` — trigger conditions and plan for the regulated spin-out
- `docs/phase-3-chain.md` — when a chain makes sense (probably not)
- `docs/regulatory-posture.md` — US regulatory landscape, banking partner shortlist
- `docs/naming.md` — the naming decision (Tidy Pay vs TidySuite Pay vs new identity)
- `docs/tech-stack.md` — proposed stack, what's committed, what's open
- `docs/integration-boundary.md` — what pay/ can import from app/, what it cannot
- `docs/competitors.md` — the parity landscape (Jobber, Housecall Pro, ServiceTitan, ZenMaid, BidGuru, Bridge, Coinbase Commerce, etc.)
