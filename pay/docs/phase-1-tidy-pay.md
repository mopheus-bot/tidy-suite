# Phase 1 — Tidy Pay v1

> Detailed plan for the only thing we're building right now.
> See `../ROADMAP.md` for the trigger conditions to Phase 2.

## The v1 surface

### SMB side (Tidy UI)

- A toggle on every invoice: "Get paid in 4 hours"
- A "Pay" link that includes the fast-pay option
- A dashboard widget: today's pending fast-pay, today's expected deposits
- A reconciliation export (CSV + QuickBooks IIF)

### Customer side (buyer checkout)

- A landing page: business name, amount, "Pay in 4 hours" CTA + "Pay by ACH (free)" CTA
- Card form (Stripe Elements) for the fast-pay path
- ACH debit form (Plaid + Stripe ACH or banking partner equivalent) for the free path
- Confirmation page with receipt download

### Operator side (Tidy + Pay backoffice)

- Daily settlement report
- Per-invoice audit trail
- Banking partner reconciliation
- Cash flow forecast widget

## v1 deliverables (engineering)

| Deliverable | Notes |
|---|---|
| Hono Worker at `tidy/pay/` | Separate from `tidy/app/`. See `tech-stack.md`. |
| D1 schema | `invoices`, `payment_intents`, `settlements`, `payouts`. See `integration-boundary.md`. |
| Stripe Checkout / Elements integration | Card surface. PCI scope minimal. |
| Plaid + ACH integration | Free-path surface. |
| USDC on Base | Internal rail, invisible. |
| Banking partner integration | TBD — Stripe Treasury, Column, or Bridge. |
| Tidy UI integration | "Get paid in 4 hours" toggle. New invoice page, dashboard widget. |
| Customer checkout page | Standalone at `pay.tidy.app` (or path) — pending naming. |
| Reconciliation export | CSV + QuickBooks IIF. |
| Same-day ACH off-ramp | Per banking partner. |

## v1 deliverables (non-engineering)

| Deliverable | Notes |
|---|---|
| Banking partner contract | Required before any code. |
| Compliance counsel (banking + FinCEN) | Required before any customer money moves. |
| Marketing page | Tidy marketing site gets a `/pay` section. |
| Sales enablement | For Tidy's existing 1-on-1 sales motion. |
| Support runbook | How to handle a stuck payout, a chargeback, an AML flag. |

## v1 risks and mitigations

| Risk | Mitigation |
|---|---|
| Banking partner falls through | Two partners in parallel during contracting. |
| Customer chargebacks on USDC-funded card payments | Dispute window per banking partner; reserve policy. |
| Same-day ACH fails for some banks | Fallback to next-day ACH; surface ETA honestly to SMB. |
| Customer doesn't know what "USDC" is | They don't need to. Card surface is the default. |
| SMB confuses 0.3% with Stripe's 2.9% | Onboarding copy. Show the math. |
| USDC depegs (Circle insolvency, regulatory event) | Banking partner holds USD reserves; USDC is a routing layer, not a store of value. ≤4 hour exposure. |
| Card-funded USDC sourcing gets expensive | Direct USDC funding for crypto-native customers (later). Negotiate Circle / Coinbase Institutional at volume. |
| Banking partner freezes funds (Synapse-style) | Diversify across two partners in Phase 1; counsel on "agent of" contracts. |
| PCI scope expansion | Never touch card data. SAQ-A only. |

## v1 timeline (rough)

- **Month 0:** Green light, banking partner selected, compliance counsel engaged.
- **Month 1–2:** Banking partner integration, Stripe + Plaid integration, Worker skeleton, D1 schema.
- **Month 3:** Internal alpha. Tidy team uses it for vendor invoices. 10 real transactions.
- **Month 4:** Closed beta. 20 Tidiest customers. Real money, real invoices, real reconciliation.
- **Month 5–6:** Public beta. Marketing site goes up. Public docs. 200 customers.
- **Month 7–9:** GA. Ramp to 1,000 customers, 10,000 invoices.

This is a guess. Real timeline depends on banking partner integration speed, which we can't predict until we sign.

## v1 success criteria

After 6 months at GA:

- 1,000+ active service businesses using Tidy Pay
- 10,000+ invoices paid via the rail
- 30%+ opt-in rate on the "Get paid in 4 hours" prompt (Tidy users, on invoices where it's offered)
- 0.3% take rate (less than Stripe's 2.9% + $0.30) — actual take rate negotiated with banking partner
- Same-day settlement working at >95% of US banks (excluding credit unions)
- <1% support tickets per transaction
- Zero regulatory findings

If we miss any of these, we have a Phase 1 problem, not a Phase 2 opportunity.

## v1 cost estimate

| Category | Estimate |
|---|---|
| Engineering (1 senior FT for 6 months, fully loaded) | $150K–$200K |
| Banking partner integration fees | $20K–$50K |
| Compliance counsel + audit | $30K–$100K |
| Banking partner per-transaction fees (until volume scales) | $20K–$50K (first 6 months) |
| Buffer (20%) | $50K–$100K |
| **Total** | **$270K–$500K** |

We lose money on per-transaction margin in v1 (see `../DESIGN.md` §5). The v1 budget covers the build; the v1 P&L covers the loss. That's the cost of validating the wedge.
