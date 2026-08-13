# PRICING-V2.md — STUB

> **ARCHIVED 2026-08-13.** This was the working doc for the
> 2026-08-10/11 pricing + features conversation (760 lines, 5 tiers,
> Corporate at $139, AI locked to Pro+Corporate, native e-sign replaces
> DocuSign). Session closed 2026-08-11 07:30 EDT. Full text:
> [`archive/2026-08-closed-sessions/PRICING-V2.md`](./archive/2026-08-closed-sessions/PRICING-V2.md).

## What this was

The 2-category / 5-tier pricing plan (Solo: Free/Solo/Pro; Team: Business/Corporate).
Locked decisions: $139 not $229 for Corporate, the "+" floor rule for
all Corporate numbers, no refunds at any tier, native e-sign replaces
DocuSign on the public site, AI tied to bid count on Pro + Corporate,
recurring-contracts cap (Solo 1 / Pro 50 / Business 250 / Corporate by-request).

## What changed since

| Date | Change | Lives in |
|---|---|---|
| 2026-08-12 | DocuSeal integration shipped (v1 e-sign provider, $20/mo fixed cost) | [`DOCUSEAL.md`](./DOCUSEAL.md) |
| 2026-08-13 | DocuSign fully removed from public-facing copy | `AGENTS.md`, [`BETA.md`](./BETA.md) |
| 2026-08-13 | Customer portal plan v1.0.x → v2 split | [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) |
| 2026-08-13 | Recurring-contracts feature → v2 M1 | [`V2-PLAN.md`](./V2-PLAN.md) M1 |
| 2026-08-13 | Native e-sign UI → v1.0.x wrapper + v1.5 native | [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phases 1-2 |

## Where the current state lives

- **Canonical pricing model** — [`DESIGN.md`](./DESIGN.md) §6.1 (tier table) + `app/public/pricing.html`.
- **Pricing decisions audit trail** — [`archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md).
- **Customer portal (the 1st true Corporate-only feature)** — [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md).
- **Future v2 work** — [`V2-PLAN.md`](./V2-PLAN.md).
- **LLM metering model** — [`archive/2026-08-closed-sessions/LLM-SHIFT-PLAN.md`](./archive/2026-08-closed-sessions/LLM-SHIFT-PLAN.md) (Levels 1+2 shipped, Level 3 in [`BID-GENERATOR.md`](./BID-GENERATOR.md)).
