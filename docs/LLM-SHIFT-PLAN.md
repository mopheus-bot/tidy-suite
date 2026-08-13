# LLM-SHIFT-PLAN.md — STUB

> **ARCHIVED 2026-08-13.** This was the 3-level calculator-evolution
> plan (Smart defaults → Building templates → Draft with AI). v0.9
> scope locked 2026-08-09. Levels 1+2 shipped. Level 3 in
> [`BID-GENERATOR.md`](./BID-GENERATOR.md) "Build with AI" entry point.
> Session closed 2026-08-11 07:30 EDT (metering revision). Full text:
> [`archive/2026-08-closed-sessions/LLM-SHIFT-PLAN.md`](./archive/2026-08-closed-sessions/LLM-SHIFT-PLAN.md).

## What this was

The plan to evolve the bid builder from a 7-field data-entry form
into a Tidy-proposes / user-confirms flow:

- **Level 1 (Smart defaults)** — auto-load building → areas → profile, hide advanced. Shipped.
- **Level 2 (Building templates)** — segment → pre-filled area template (Office/Medical/School/etc.). Shipped.
- **Level 3 (Draft with AI)** — LLM parses natural-language bid description → areas. **Now lives in [`BID-GENERATOR.md`](./BID-GENERATOR.md) "Build with AI" entry** (`/app/pipeline/bids/ai-draft`).

## Why "chat-first" was rejected

The user proposed chat-first. Rejected for the v0.9 path because:
cost math (15K bids/mo × 3-5 LLM calls = $225-$1500/mo, eats Solo
margin), latency tax (chat round-trips 2-8s vs <100ms form update),
"what do I say?" empty-box problem, LLM failure modes, and the same
UX effect achievable without LLM (defaults + templates). Full
rejection rationale in the archive.

## What changed since

- 2026-08-11 — LLM metering model revised (tied to bid count, not monthly cap). Pro=75, Corporate=500. Per the pricing decision log.
- 2026-08-12 — "Draft with AI" wired into the Bid Generator chooser as a tier-gated entry point (Pro + Corporate only).

## Where the current state lives

- **Bid Generator (the new bid creation flow, includes "Build with AI")** — [`BID-GENERATOR.md`](./BID-GENERATOR.md).
- **Calculator engine** — `app/src/lib/bidding/calculator.ts` (unchanged from L1-L2 ship).
- **Pricing + metering for AI** — [`archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) §3.1.
- **Code** — `app/src/routes/bids.ts:457` (AI cap enforcement), `app/src/lib/usage-events.ts:llmMonthlyLimitForTier()`.
