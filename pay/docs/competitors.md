# Competitors

> Per TidySuite convention: when a competitor is named, their
> standard features are the baseline for our product, not stretch goals.
> Customers compare side-by-side.

## Direct competitors (Tidy space, with payments)

### Jobber

- **What they do:** Field service management for home service businesses
  (cleaning, HVAC, plumbing, landscaping, etc.)
- **Payments:** Stripe Connect integration. Customer can pay invoice via
  card or ACH. 2.9% + $0.30 take rate. 2-day settlement to the SMB.
- **What we beat:** 4-hour settlement vs 2-day. 0.3% take rate vs 2.9%.
  Same-day ACH.
- **What we don't beat (in v1):** Jobber's feature breadth. Jobber is
  mature, has scheduling, routing, quoting, customer comms, etc.
- **Implication:** Tidy's bid calculator is the wedge vs Jobber's
  feature breadth. Tidy Pay is the wedge vs Jobber's payments.

### Housecall Pro

- **What they do:** Same as Jobber. Slightly more consumer-friendly UX.
- **Payments:** Same. Stripe-powered. 2.9% + $0.30. 2-day settlement.
- **What we beat:** Same as Jobber.
- **What we don't beat:** Housecall Pro has deeper integrations with
  Angi / HomeAdvisor / Google Local Services. SMB acquisition motion.

### ServiceTitan

- **What they do:** Enterprise field service management. $200K+ ARR
  customers.
- **Payments:** ServiceTitan Payments, in-house. Custom take rate.
  Same-day payouts available for higher tiers.
- **What we beat:** Tidy is for the 1–50 crew segment. ServiceTitan
  is for the 50–500 crew segment. We don't compete for the same
  customer. But if Tidy Pay is the wedge, it pulls smaller customers
  up from spreadsheets before ServiceTitan pulls them in.
- **Implication:** ServiceTitan Payments is the long-term competitor
  for Tidy Pay if Tidy's customers grow into ServiceTitan's segment.

### ZenMaid

- **What they do:** Cleaning-company-specific SaaS. Recurring jobs,
  residential focus.
- **Payments:** Stripe-powered. 2.9% + $0.30.
- **What we beat:** Same as Jobber.
- **What we don't beat:** ZenMaid's cleaning-specific features
  (recurring-job templates, residential pricing).

### BidGuru

- **What they do:** Per the user's mental model, a bidding/quoting tool
  for service businesses.
- **Payments:** TBD; need to verify. Likely Stripe-powered.
- **What we beat:** Tidy Pay is a payment wedge, not a bidding wedge.
  Tidy vs BidGuru is a separate question (Tidy's calculator is the
  wedge there).

## Crypto-adjacent competitors

### Bridge (acquired by Stripe for $1.1B, Nov 2024)

- **What they do:** Stablecoin API for businesses. USDC issuance,
  on/off ramps, payout-as-a-service.
- **Why it matters:** Stripe paid $1.1B for this. The market validated
  that stablecoin infra is the play, not chains.
- **What we beat:** Bridge is API-only, no SMB UX. They serve fintechs
  and exchanges, not service businesses. Our SMB wedge is underserved.
- **What we don't beat:** Bridge's banking relationships, regulatory
  posture, Stripe's distribution.

### Coinbase Commerce

- **What they do:** Consumer-tilted crypto payments for merchants.
  Buyer pays with a Coinbase account or direct wallet.
- **Why it matters:** It's the de facto "merchant accepts crypto" product.
- **What we beat:** Coinbase Commerce requires the SMB to opt into a
  crypto wallet and hold volatile assets. We make the crypto invisible.
  We also do 4-hour settlement, not next-day.

### BitPay

- **What they do:** Same as Coinbase Commerce, older.
- **What we beat:** Same as Coinbase Commerce. Plus: BitPay is not
  optimized for USDC specifically; they do BTC and a basket of coins.

### Request Finance

- **What they do:** Crypto invoicing for freelancers and SMBs.
  International focus.
- **What we beat:** Request Finance is freelancer-tilted. They don't
  do US B2B with ACH off-ramp. They also expose the crypto to the user
  (wallet, network selection, etc.).

### Superfluid / Sablier

- **What they do:** Streaming payments (real-time, per-second).
  Crypto-native.
- **What we beat:** Different product. Streaming payments don't help
  an SMB get paid faster on a one-off invoice.

### Circle (USDC issuer)

- **What they do:** USDC issuance and the underlying reserve.
- **What we beat:** Nothing. Circle is a partner, not a competitor.
  We use their USDC. If we ever issue our own stablecoin (Phase 2+),
  we're a competitor; in v1, we're a customer.

### Stripe (Stripe Connect, Stripe Treasury, etc.)

- **What they do:** Payments + banking-as-a-service.
- **What we beat:** 0.3% take rate vs Stripe Connect's 2.9% + $0.30.
- **What we don't beat:** Stripe's distribution, brand, banking
  relationships, engineering depth.
- **Implication:** Stripe is a partner in v1 (Stripe Elements, Plaid,
  potentially Stripe Treasury) AND a competitor in v1.5+ (Stripe Pay
  could be a feature). The partnership is more important than the
  competition in v1; the calculus changes in v2.

## What "earn its place" means in the competitive context

For Tidy Pay to be a TidySuite-Software-grade product, it must match
Jobber / Housecall Pro / ZenMaid on payments parity, then beat them
on the wedge (settlement time, take rate). The wedge is the
differentiation, not the parity.

In v1, parity with Stripe Connect on UX (hosted checkout, payment
methods, receipts) is the floor. Below that, we lose to incumbents on
basics. Above that, we have a chance on the wedge.

In v2, parity with Bridge on API + regulatory posture is the floor.
Below that, developers don't take us seriously. Above that, we have a
chance on the SMB UX wedge.

If we ever get to v3 (chain), parity with Hyperliquid on chain
performance + audit posture is the floor. Below that, the chain is
embarrassing. Above that, the chain might earn its place.

## What we read quarterly

- Bridge's product updates (their blog, their docs)
- Stripe's product updates (especially Connect + Treasury)
- Coinbase's product updates (especially Commerce)
- Plaid's product updates
- USDC / Circle's reserve attestations
- Jobber / Housecall Pro / ZenMaid's product launches (to spot when they add fast-pay or same-day settlement)
- Banking-partner-specific product updates (Column, Mercury, etc.)
