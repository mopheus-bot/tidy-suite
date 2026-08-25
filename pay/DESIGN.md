# Tidy Pay — Design

> Canonical product design. Read this before writing any product copy.
> Per Tidy convention, marketing pages are simplifications; canonical wording lives here.
> **Locked:** 2026-08-25

## 0. The pitch in one paragraph

Service businesses (cleaning, HVAC, plumbing, landscaping) and their B2B
customers settle invoices in 30/60/90 days. The SMB is starved for working
capital. The customer knows it. The cost of the slow payment is hidden in
the SMB's price. **Tidy Pay is the rail that collapses that to 4 hours —
for the SMB it's a "Get paid faster" button on every invoice; for the
customer it's a checkout link; for the operator it's invisible.** Stablecoin
economics underneath; ACH off-ramp at the end; the SMB never holds crypto.

## 1. The user, the moment, the wedge

**The user:** Owner/operator of a 1–50 person service business. Cleaning
companies are the v1 wedge (Tidy's existing user base). HVAC, plumbing,
landscaping come in v1.5+.

**The moment:** They send an invoice. The customer doesn't pay for 30 days.
The SMB is short on cash to make payroll. The owner calls the customer and
asks "can you pay this faster?" — and the answer is usually "no, our AP
runs on the 15th."

**The wedge:** The "Get paid in 4 hours" button on the invoice. The
customer can pay ACH (free) or USDC (0.3% — half of Stripe's 2.9% + $0.30).
The SMB gets USDC, off-ramps to their bank, has cash the same day. The
crypto is invisible to both sides.

**What we beat:**

- **Stripe Connect:** 2.9% + $0.30, 2-day settlement. We charge 0.3% and settle in 4 hours.
- **ACH:** free, but 2–3 days. We match the price and beat the time.
- **Wire:** $25–$50 flat, 1-day. We beat the price and match the time.
- **"Crypto" solutions (BitPay, Coinbase Commerce):** require the SMB to opt into a crypto wallet, hold volatile assets, and manage tax. We make the crypto invisible.

## 2. What we ship in v1

### 2.1 The SMB-side experience

- Every Tidy invoice gets a "Get paid in 4 hours" toggle (opt-in per invoice)
- When toggled, the invoice link gets a "Pay fast" CTA in addition to the standard "Pay"
- The SMB sees real-time status: pending → paid → settled → bank deposit expected
- Same-day ACH off-ramp to the SMB's existing bank account
- Daily payout by default; threshold-based (TBD) for higher-volume SMBs

### 2.2 The customer-side experience

- Email/SMS: "Invoice from [Business]. Pay in 4 hours for 0.3% or pay by ACH in 2–3 days free."
- Checkout page: business name, amount, two buttons ("Pay fast — 0.3%" / "Pay free — 2–3 days")
- Pay fast: card or USDC wallet (most customers will use card; the rail is USDC underneath)
- Pay free: ACH debit, 2–3 day settlement to the SMB
- No crypto branding. No "blockchain." No "decentralized." Just a button.

### 2.3 The operator-side experience

- Daily reconciliation report (QuickBooks export, CSV)
- Per-invoice audit trail (when paid, when settled, when bank deposit hit)
- Cash flow forecast: "X invoices are pending fast-pay, you should see $Y by EOD"
- Optional: "Auto-enroll all invoices in fast-pay" toggle

## 3. What we do NOT ship in v1

- No chain. No token. No whitepaper.
- No consumer crypto wallet. The buyer pays with a card; we use the card proceeds to source USDC.
- No mobile app. Web only for v1. iOS in v1.5 if usage warrants.
- No multi-currency. USD only for v1.
- No international. US only for v1.
- No programmatic API. SMBs use the Tidy UI. (API comes in Phase 2.)
- No white-label. Only Tidy users.
- No "stablecoin rewards" or "yield on your balance." That's a different product, and a regulatory nightmare.

## 4. The crypto layer (invisible to the user)

We do not expose crypto to the user. The crypto is an internal optimization:

1. SMB's customer pays $1,000 via card or USDC
2. We hold $1,000 (or USDC equivalent) in a banking partner omnibus
3. We source USDC at a known rate (Binance / Circle / Coinbase Institutional — internal routing)
4. We hold USDC for ≤4 hours
5. We initiate same-day ACH to the SMB's bank
6. ACH clears; SMB has the cash

**Why USDC and not a faster rail?** USDC on Base settles in seconds and is
operationally well-understood. A same-day ACH is the bottleneck; the
on-chain side is invisible. We could route over Solana for cheaper gas; we
could use a non-USD stablecoin for a cross-border pilot; we don't do any
of that in v1.

**Why no token?** A token is a fundraising instrument in 2026, not a
product feature. We have no need to raise via a token sale. We will not
ship a token unless there's a real product reason (Phase 3 if ever).

## 5. The economic model

- **Customer side:** 0.3% on fast-pay, free on standard ACH.
- **SMB side:** Free. (We could charge the SMB 0.1% on top of the customer's 0.3%, but the wedge is "no cost to the SMB" — defer to v1.5 if at all.)
- **Our cost per fast-pay transaction (v1 economics):** card processing (1.5% + $0.10) + USDC sourcing (0.05%) + ACH ($0.10) + banking partner fee (TBD, ~0.1%) = ~1.7% per fast-pay transaction.
- **Our margin at v1 economics:** 0.3% − 1.7% = NEGATIVE. We lose money on fast-pay in v1.

**That's intentional.** v1 is for adoption, not margin. We win when:

- Volume gets us interchange-plus pricing (likely 1.0% + $0.05 by 10K invoices/month)
- Banking partner waives fees above a threshold
- We negotiate Circle / Coinbase Institutional volume pricing
- We can swap card-funded USDC for direct USDC funding for crypto-native customers

**At 50K invoices/month, target unit economics:**

- 1.0% card cost + 0.05% USDC + 0.05% ACH + 0.05% banking = 1.15% cost
- 0.3% take rate → still negative
- We need either a higher take rate (0.8%? 1.0%?) or a lower cost stack (direct USDC funding?)

**The honest v1 economic plan:** lose money on per-transaction margin, make it up in Tidy subscription attach (Tidy users on higher tiers use Pay). This is how Stripe Connect worked at launch. Validate the wedge first; optimize the unit economics after.

## 6. Compliance and risk

- **Banking partner:** TBD. Shortlist in `docs/regulatory-posture.md`. Required from day one of any code being written.
- **KYC:** SMBs are KYC'd at Tidy account creation (already exists). Customers paying via fast-pay do not need KYC for amounts under $5K/day (TBD with banking partner); over that, soft KYC (name + DOB + ID upload).
- **AML:** All flows through the banking partner's AML stack. We add nothing in v1.
- **State money transmitter:** Banking partner's license covers us in v1 (as an agent of the partner). Direct license is Phase 2.
- **OFAC:** Banking partner screens. We screen any direct USDC wallet addresses we touch.
- **PCI:** Card data never touches our server. Use Stripe Elements / Checkout for the card surface, USDC for the rest.

## 7. The Phase 2/3 handoff (for the agent reading this in 18 months)

If Phase 1 succeeds and we hit the trigger in `ROADMAP.md`, we spin out a
separate entity. The boundaries to keep clean NOW (in scaffolding) so the
spin-out is clean LATER:

- `pay/` has its own D1 database (or a clearly-scoped schema in shared D1)
- `pay/` has its own Worker, its own `wrangler.toml`
- `pay/` has its own `package.json`, separate from `app/`
- `pay/` has its own user identity model (or, at minimum, a clean shim that can be lifted out)
- `pay/` exposes a versioned API to `app/` (payment intent, settlement status, webhook events)
- `pay/` does NOT import from `app/` for product logic (only for shared types/utilities)

If any of these boundaries blur, the spin-out becomes a 3-month
disentanglement project. Don't blur them. See `docs/integration-boundary.md`.

## 8. Open questions (no decisions yet)

- **Banking partner:** Stripe Treasury, Column, Bridge, or Mercury. Need banking partner's product spec + pricing before we lock.
- **USDC rail:** Base, Solana, or Polygon. Default to Base; revisit at v1.5.
- **Take rate:** 0.3% (matches user expectation) vs 0.5% (closer to break-even) vs 0.8% (Stripe parity). Need a model.
- **Same-day ACH coverage:** which banks? Most US banks support it; some credit unions don't.
- **Customer KYC threshold:** $5K/day? $10K/day? Per-banking-partner requirement.
- **Whether to call this "Tidy Pay" or pick a name now that survives the Phase 2 spin-out.** See `docs/naming.md`.
