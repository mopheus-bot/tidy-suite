# Tech stack (proposed, not locked)

> Match Tidy wherever possible. Add complexity only when we have to.
> **Status:** Proposed. Lock after banking partner selection + counsel review.

## Inherited from Tidy

| Layer | Choice | Why |
|---|---|---|
| Runtime | Cloudflare Workers | Tidy uses it. Same observability, same deploy model. |
| Framework | Hono | Tidy uses it. Familiar. |
| Language | TypeScript strict | Tidy uses it. |
| Database | D1 (SQLite) + Drizzle | Tidy uses it. Pay has its own D1 binding. |
| Tests | Vitest | Tidy uses it. |
| CI | GitHub Actions | Tidy uses it. |
| Lint/format | ESLint + Prettier | Tidy uses it. |

## To be added (TBD)

| Layer | Candidates | Default | Why |
|---|---|---|---|
| Crypto rail | USDC on Base, USDC on Solana, USDC on Polygon | USDC on Base | Lowest fees after Polygon; most ecosystem; institutional liquidity. |
| Card surface | Stripe Elements, Stripe Checkout | Stripe Elements | SAQ-A scope; we never touch card data. |
| ACH surface | Plaid + Stripe ACH, Plaid + banking partner ACH | Plaid + Stripe ACH | Familiar; SAQ-A scope. |
| Banking partner | Column, Bridge, Stripe Treasury | Open conversations | See `regulatory-posture.md`. |
| KYC | Persona, Alloy, banking partner's stack | TBD with partner | Don't build this. |
| OFAC screening | Chainalysis, banking partner's stack | TBD with partner | Don't build this. |
| Big 4 audit | EY, KPMG, Deloitte, PwC | TBD at Phase 2 | Not Phase 1. |
| Customer-side UI | Tidy UI (React), separate React app | Tidy UI for v1 | One codebase, one brand. Separate app in v1.5+ if Pay becomes a standalone surface. |

## Things we will NOT build

- **A consumer crypto wallet.** The buyer uses a card or a hosted wallet. We do not host a wallet.
- **A treasury management UI.** The SMB sees their Tidy balance; we don't build a treasury product.
- **A KYC stack.** We use a vendor or our banking partner's stack.
- **An OFAC screening stack.** Same.
- **A crypto custody product.** Banking partner holds USD; we hold ≤4 hours of USDC.
- **A chain.** Phase 3, if ever.
- **A token.** Never, unless Phase 3 product reason.
- **A smart contract.** USDC is a contract we don't deploy. If Phase 3, we deploy contracts but that's the chain's problem.

## Open stack questions

- **Customer-side UI in v1: Tidy UI vs separate React app?**
  - Tidy UI: one codebase, one brand, lower cost
  - Separate: cleaner separation, easier to spin out, different design system
  - Default: Tidy UI. Revisit at v1.5.

- **Hosted checkout page (customer-side): Stripe Checkout vs custom?**
  - Stripe Checkout: SAQ-A, fastest, but we can't add fast-pay + free ACH on the same page
  - Custom: more work, but unified UX
  - Default: Custom. Stripe Elements + Plaid on a custom page hosted on `pay.tidy.app` (or the chosen domain).

- **USDC wallet for direct crypto buyers (Phase 1.5+):**
  - Self-custody: buyer pays from their own wallet (no KYC needed, but small)
  - Hosted: we use a vendor (Privy, Magic, etc.) to host a custodial wallet
  - Default: Don't support in v1. v1.5+ if there's a customer segment asking for it.

## Stack constraints (from Tidy conventions)

- **No floats for money.** Integer cents. Same as Tidy.
- **No `any`.** TypeScript strict. Same as Tidy.
- **No large PRs.** One feature per PR. Same as Tidy.
- **No secrets in code.** Use `.dev.vars` (local) + Wrangler secrets (deployed). Same as Tidy.
- **No `pnpm build` while `wrangler dev` is up.** Same as Tidy.
- **All money fields are integer cents + unix epoch ms timestamps.** Same as Tidy.
- **No `next build`.** This is a Hono Worker, not Next.js. (Tidy's rule, applies here.)
- **Hono `route()` snapshot trap.** If/when we compose sub-routers, register all handlers on the sub-router BEFORE calling `parentRouter.route()`. (Tidy's v0.10.38 bug — applies to any Hono project.)
