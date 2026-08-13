# PRICING-DECISION-LOG.md — STUB

> **ARCHIVED 2026-08-13.** This doc captured the v2 pricing-session
> decision log (2026-08-11). Session closed 2026-08-11 07:30 EDT.
> Full text: [`archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md).

## What this was

A working decision log for the 2026-08-11 pricing simplification
pass. Three open decisions resolved (AI tied to bid count, e-sign
tied to bid count with DocuSign dropped, recurring-contracts cap
added), Corporate "+" floor rule applied, full surface propagation
shipped. DocuSign integration plan was SHELVED in favor of
DocuSeal-as-v1 + native-e-sign-as-v2.

## What changed since

| Date | Change | Lives in |
|---|---|---|
| 2026-08-12 | DocuSeal integration shipped (v1 e-sign provider) | [`DOCUSEAL.md`](./DOCUSEAL.md) |
| 2026-08-13 | DocuSign fully removed from public-facing copy | `AGENTS.md`, [`BETA.md`](./BETA.md), `PRODUCT.md` §10a |
| 2026-08-13 | Deferred "sign on share page" UI → Phase 1/2 of [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) | [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) |
| 2026-08-13 | Recurring-contracts cap enforcement → v2 M1 (closed loop) | [`V2-PLAN.md`](./V2-PLAN.md) M1 |
| 2026-08-13 | Specialized Scaled Pricing for Corporate → v2 roadmap | [`V2-PLAN.md`](./V2-PLAN.md) |

## Where the current state lives

- **Canonical pricing model** — [`DESIGN.md`](./DESIGN.md) §6.1 (tier table) + `app/public/pricing.html` (the actual surface).
- **Tier metering (AI / contracts / e-sign)** — code in `app/src/lib/usage-events.ts` + `app/src/routes/bids.ts:457` (AI cap).
- **v2 pricing working doc** — archived below; the working version for the 2026-08-11 session, not the current state.
- **Pricing follow-ups (caps, scaled model, native e-sign UI)** — [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md), [`V2-PLAN.md`](./V2-PLAN.md).
