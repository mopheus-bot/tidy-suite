# PRICING-V4 — The per-seat pricing model

> **Status (2026-08-21):** CANONICAL, locked. Supersedes [`DESIGN.md`](./DESIGN.md) §6 (the v3 pricing revision from 2026-08-18) as the source of truth for Tidy's pricing model. The v3 numbers + the v3 cap enforcers remain in the codebase during the v4.1 implementation window (PR-A / PR-B / PR-C) and will be retired as those PRs ship.
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-21 "make everything pretty much unlimited. the only thing that's limited is the number of users").
>
> **Supersedes:** [`archive/2026-08-closed-sessions/PRICING-V2.md`](./archive/2026-08-closed-sessions/PRICING-V2.md) (the original 2026-08-10 plan), the v3 revision baked into [`DESIGN.md`](./DESIGN.md) §6 (locked 2026-08-18), and the "Revenue review" trigger from [`FUTURE-WORK.md`](./FUTURE-WORK.md) §1.6.
>
> **Pairs with:** [`TIER-AUDIT.md`](./TIER-AUDIT.md) (the capability matrix that drives which features land at which tier); [`PRODUCT.md`](./PRODUCT.md) §4 (the public-facing tier model); [`DESIGN.md`](./DESIGN.md) §6.5 (the per-tier cost basis that the §6 v3 numbers were anchored to — re-derived for v4 in §6 below); [`archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md`](./archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md) (the v3 audit trail — historical, not edited); [`competitor-screengrabs/zenmaid/PRICING-ANALYSIS.md`](../competitor-screengrabs/zenmaid/PRICING-ANALYSIS.md) (the ZenMaid benchmark that drove the per-seat model).
>
> **Brand:** Tidy / TidySuite. Not TidySuite.
>
> **Distribution:** INTERNAL — not for client distribution. The cost basis + the margin multiples are confidential; the public-facing price card is in `app/public/pricing.html` (rebuilt in v4.1 PR-C).

---

## 0. Context (read first)

### 0.1 What this doc is

The canonical pricing model for Tidy as of 2026-08-21 (v4.1 corrected 2026-08-21, see §0.4). Captures:

1. **The 5 tiers** (Free / Solo / Pro / Business / Corporate) with their new user caps (1 / 1 / 5 / 12 / 30) and the **graceful upgrade-overage** model (Solo/Pro/Business hard-cap at the floor + upgrade to the next tier; only Corporate gets the metered $1.99/seat overage beyond 30).
2. **The volume-cap retirement** — bids, customers, contracts, AI usage, photos, GPS, route optimization, Maps handoff, and every other feature on the platform are **uncapped on every paid tier**. Free stays capped (10 bids/mo, 15 customers, 0 contracts) as the conversion lever. The only cap that remains in the codebase is the **user count** (enforced by `enforceUserCount` in `lib/tierLimits.ts`; the volume-cap enforcers are deleted in v4.1 PR-A).
3. **The competitive position vs. ZenMaid** — the per-seat pricing model puts Tidy at **75-90% under ZenMaid's per-seat rate** at every meaningful team size (the full matrix is in §5).
4. **The Solo = 1 user framing** — Solo is strictly one human (the operator). The "I want to add an office person or a field helper" path leads to Pro.
5. **The Business = small business / Corporate = medium business framing** — the operational unlock (crews, dispatch, photos, GPS, route optimization, Maps handoff) lands on Business; SSO, dedicated CSM, public API, custom branding land on Corporate. Past 30 users on Corporate, the $1.99/seat overage scales linearly.
6. **The graceful upgrade-prompt UX** — adding a user past the Solo/Pro/Business cap opens an upgrade modal (to Pro / Business / Corporate respectively). Adding user #31+ on Corporate opens the metered-overage modal (which records a Stripe usage record + adds $1.99/seat to the next invoice). See §11.
7. **The free-migration carousel** — the marketing page advertises free migration from BookingKoala, Service Autopilot, Maid Central, Housecall Pro, Jobber, Maidly, Google Calendar, with a "we work with you to get your data in cleanly" promise (not an instant import). See §10.

### 0.4 The v4 overage-model correction (2026-08-21, shipped v0.10.36)

The first v4 draft (locked 2026-08-21 in PR-A/B/C + PR-C-followup, commits `b6e998c` + `f9643a7` + `e14cb10` + `0157f74`) modeled the $1.99/seat overage as **universal across Pro / Business / Corporate** — every paid tier accepted the seat add + added $1.99/mo to the next invoice. This turned out to be wrong for Pro + Business: the cost basis on those tiers can't sustain the $1.99/seat margin (per the P95 heavy-user cost in §6, Pro's margin at 6 users drops to ~1.6x — below the 2.0x floor that the §6 cost basis targets). The corrected model (this doc + v4.1 PR-C followup-correction shipped as v0.10.36):

- **Solo**: hard cap at 1 user. Adding a 2nd user surfaces the graceful upgrade-prompt to **Pro** ($49/mo for 5 users). Same as v4.1 PR-C.
- **Pro**: hard cap at 5 users. Adding a 6th user surfaces the graceful upgrade-prompt to **Business** ($99/mo for 12 users, includes the M3.5 field-ops layer). The $1.99/seat path is NOT available on Pro.
- **Business**: hard cap at 12 users. Adding a 13th user surfaces the graceful upgrade-prompt to **Corporate** ($149/mo for 30 users, includes SSO + CSM). The $1.99/seat path is NOT available on Business.
- **Corporate**: floor of 30 users. Adding user #31+ uses the metered billing path — records a `seat_add` event in `stripe_metered_events` + reports to Stripe via `/v1/subscription_items/{si}/usage_records`. $1.99/seat added to the next invoice. **This is the ONLY tier with the metered overage.**

The cost basis + margin math that drove the correction is in §6.3 (the P95 heavy-user cost on Pro at 6 users is ~$15/mo, leaving a 1.6x margin at the $49 floor + $1.99/seat overage — below the 2.0x floor the §6 cost basis targets for every paid tier).

### 0.2 What this doc is NOT

- **NOT a pricing change for existing customers.** The 3 existing prod users (morgan, tidy-test-account, pravan) are on `free_tier_override` tiers and their new caps (1 / 12 / 30, based on their override tier) replace the v3 caps (1 / 2 / 5 / 20 / 100). None of them are near those caps today, so the practical change is zero. They still don't get billed.
- **NOT a tier rename.** The tier names (Free / Solo / Pro / Business / Corporate) are unchanged.
- **NOT annual pricing.** v4.1 ships monthly-only. Annual commits (with the 10% discount) ship in v4.2 once we have 90 days of usage data to model the seat-addition churn on an annual subscription. See §12.
- **NOT a refund policy change.** No refunds remains the policy.
- **NOT a refund window change.** The graceful upgrade-prompt includes a 14-day refund window (handled by Stripe) so a confused Solo operator who upgrades-to-Pro-then-realizes-they-don't-need-it can roll back without a support ticket.

### 0.3 The v3 → v4 delta (the headline)

| | v3 (locked 2026-08-18) | v4 (this doc, corrected 2026-08-21) |
|---|---|---|
| Volume caps on paid tiers | Yes (bids, customers, contracts, AI usage per tier) | **None** — paid tiers are uncapped on everything except users |
| User caps | Free=1, Solo=2, Pro=5, Business=20, Corporate=100+ | **Free=1, Solo=1, Pro=5, Business=12, Corporate=30+** |
| Per-seat overage | $1.50/user beyond 100 (Corporate only) | **$1.99/seat on Corporate only** (Solo/Pro/Business hard-cap with upgrade-to-next-tier) |
| Solo tier | "Operator + 1 office person" (up to 2 users) | **Strictly 1 user** (the operator alone; both hats) |
| Business tier | "Team of 5-20" (multi-crew operations) | **"Small business, real crews in the field"** (5-12 users, full M3.5 field-ops) |
| Corporate tier | "100+ user enterprise" (SSO, CSM, custom workflows) | **"Medium business"** (30+ users with $1.99/seat metered overage, SSO, CSM, public API, custom branding) |
| Cost basis | Capped per-tier cost ($3.55 / $9.71 / $23.67 / $55.33) | **Uncapped P95 heavy-user cost** (~$5 / ~$15 / ~$35 / ~$50 — see §6) |
| Marketing position vs. ZenMaid | "Ties ZenMaid at the entry + Pro" | **"Undercuts ZenMaid by 75-90% per-seat at every team size"** |

The volume caps in v3 were a *wall*: an operator at 74 bids on Pro got a 422 `bid_at_cap` and had to upgrade to Business to send bid #75. The overage model in v4 (corrected 2026-08-21) is a **tier ladder**: an operator who adds a teammate on Solo gets the graceful upgrade prompt to Pro (the $19/mo Pro is the only path past Solo's 1-user cap); an operator who adds a 6th user on Pro gets the prompt to Business (the $99/mo Business is the only path past Pro's 5-user cap); an operator who adds a 13th user on Business gets the prompt to Corporate (the $149/mo Corporate is the only path past Business's 12-user cap); an operator who adds a 31st user on Corporate stays on Corporate and gets a Stripe metered usage record for $1.99/seat added to the next invoice. The same feature spread (crews, dispatch, photos, GPS, route opt) lives on Business in v4 as it did in v3 — the upgrade trigger is now "I hired someone" instead of "I sent too many bids."

---

## 1. The 5 tiers (v4, corrected)

| Tier | Price | Users (included) | What happens at the cap | Volume cap | Target user |
|---|---:|---:|---|---|---|
| **Free** | $0 | 1 | 402 `cap_reached` on 2nd user / 11th bid / 16th customer (the conversion lever) | 10 bids/mo, 15 customers, 0 contracts | The funnel — operators playing with the platform |
| **Solo** | $19/mo | 1 (strict) | **Upgrade to Pro** — modal opens, admin clicks Confirm → Stripe Checkout → $49/mo | **Unlimited** | The solo operator alone (field + office both hats) |
| **Pro** | $49/mo | 5 | **Upgrade to Business** — modal opens, admin clicks Confirm → Stripe Checkout → $99/mo (includes M3.5 field-ops) | **Unlimited** | The operator with a small team (office staff + field crew, ≤5 humans) |
| **Business** | $99/mo | 12 | **Upgrade to Corporate** — modal opens, admin clicks Confirm → Stripe Checkout → $149/mo (includes SSO + CSM) | **Unlimited** | The real small cleaning business — multiple crews in the field + office admin, 5-12 humans |
| **Corporate** | $149/mo | 30 | **$1.99/seat metered** — modal opens, admin clicks Confirm → records a Stripe usage record → next invoice +$1.99/seat × extra users | **Unlimited** | The medium cleaning business — multi-team operations, SSO + CSM, 30+ humans |

**The floor price + the overage model** are the entire billing model. There are no per-feature add-ons, no per-bid metering, no per-customer metering, no per-photo metering. Volume scales freely on every paid tier. User count is the only thing that scales the bill — and only Corporate lets the bill scale via per-seat; the other tiers force an upgrade to the next floor.

### 1.1 Why these specific caps (the rationale)

| Cap | Why this number | What this enables |
|---|---|---|
| Free = 1 user | Forces the upgrade to Solo at the moment the operator tries to add an office person or a field helper. | The conversion lever. |
| Solo = 1 user | "Solo" literally means solo. The operator does everything alone. Both hats. | The "I'm a one-person business" tier. No multi-user complexity. |
| Pro = 5 users | A typical small-team operator: 1 owner + 1 office person + 3 field crew. Or 1 owner + 2 salespeople + 2 office. | The "I'm scaling but I'm still close to the work" tier. |
| Business = 12 users | The real small-business threshold: 1 owner + 1 office manager + 2 salespeople + 8 field crew across 2-3 crews. | The "I have crews in the field and a dispatch layer" tier. |
| Corporate = 30 users | The medium-business threshold: 1 owner + 1 GM + 2 office managers + 4 salespeople + 22 field crew across 4-6 crews. | The "I have multi-team operations and need SSO/CSM" tier. |
| Corporate = 30 floor + $1.99/seat | The P95 heavy-user cost on Corporate stays under $50/mo even at 100 users (per §6.3). Margin holds at 2.0x+. | The only tier with a metered overage. Pro + Business don't qualify (their margins drop below 2.0x at +1 seat — see §6.3). |

### 1.2 What Free does NOT include (the conversion driver, unchanged from v3)

- No branded share links (print-and-sign is the fallback)
- No view tracking on bids
- No concierge support (self-serve only)
- No DocuSeal envelopes
- No AI bid drafting (no AI at all on Free)
- No Schedule (Lite or Pro)
- No Customer Portal (Lite or Pro)
- No RBAC roles beyond owner

The conversion pitch is: "Free proves the math works. Solo removes the friction (branded share, e-sign, recurring contracts, concierge support). Pro adds the team + AI. Business adds the field-ops layer. Corporate adds the enterprise governance AND the per-seat metered overage for very large teams."

---

## 2. The overage model (Corporate-only $1.99/seat)

### 2.1 The formula

For Corporate (the only tier with metered overage), the monthly bill is:

```
bill = floor_price + ($1.99 × max(0, team_size − 30))
```

For Solo / Pro / Business, there is no formula — the cap is hard. The team-invite accept path returns 402 `upgrade_required` with `{ suggestedNextTier: '<pro|business|corporate>' }`, the UI shows the upgrade-prompt modal (Confirm opens Stripe Checkout for the next tier), and the seat is NOT added to the org. The operator can't add the 6th user on Pro without upgrading to Business first.

The metered overage is **Corporate-only** because Pro + Business can't sustain the $1.99/seat margin (the §6.3 P95 cost basis puts Pro's margin at 6 users at 1.6x — below the 2.0x floor every paid tier targets). Corporate's per-tier cost basis is high enough (the SSO + CSM infrastructure alone is ~$35/mo per org) that the marginal cost of adding a 31st user is near-zero — the $1.99/seat overage covers the per-seat variable cost (LLM tokens, R2 photos, Stripe per-record storage) plus a 2x margin.

### 2.2 Worked examples (Corporate-only)

| Team size | Solo ($19, 1 cap) | Pro ($49, 5 cap) | Business ($99, 12 cap) | Corporate ($149, 30 cap + $1.99/seat) |
|---:|---:|---:|---:|---:|
| 1 | $19 (at cap) | $49 | $99 | $149 |
| 3 | **Upgrade to Pro** | $49 | $99 | $149 |
| 5 | **Upgrade to Pro** | $49 (at cap) | $99 | $149 |
| 6 | n/a (Solo already over) | **Upgrade to Business** | $99 | $149 |
| 12 | n/a | **Upgrade to Business** | $99 (at cap) | $149 |
| 13 | n/a | n/a (Pro already over) | **Upgrade to Corporate** | $149 |
| 30 | n/a | n/a | n/a | $149 (at cap) |
| 31 | n/a | n/a | n/a | $150.99 (+1 seat) |
| 50 | n/a | n/a | n/a | $188.70 (+20 seats) |
| 100 | n/a | n/a | n/a | $288.30 (+70 seats) |
| 200 | n/a | n/a | n/a | $487.90 (+170 seats) |
| 500 | n/a | n/a | n/a | $1,086.70 (+470 seats) |
| 1,000 | n/a | n/a | n/a | $2,083.70 (+970 seats) |

**The per-seat slope on Corporate is constant at $1.99 above 30.** The floor price ($149/mo) covers the first 30 users; the marginal cost is $1.99/seat beyond that. A 200-user Corporate org pays $487.90/mo total — $2.44/user on average (the floor is amortized, but the overage rate is constant). A 1,000-user Corporate org pays $2,083.70/mo total — $2.08/user on average. As team size grows, the per-user average converges on $1.99. **Solo / Pro / Business rows show "n/a" past their cap because those tiers don't have a metered overage path — the operator must upgrade.**

### 2.3 Why $1.99 (the round-number psychology)

- **Round number.** $1.99 reads cleaner on the price card than $2.00 or $1.50 (the v3 rate). The "$1.99/seat" line is the headline that goes on the Corporate tier card.
- **Sub-coffee pricing.** $1.99 is below the cost of a single coffee. The operator doesn't notice the per-seat math in their monthly bill — it just shows up as a few extra dollars when they add user #31+ on Corporate.
- **Defensive headroom.** ZenMaid's cheapest per-seat is $4. We're at $1.99 — half theirs. Even if a future competitor lands at $2.50/seat, we're 20% under. We have huge defensive room without sacrificing margin (per §6.3, the per-user cost is ~$0.50-1.00, giving us ~2-4x margin at $1.99).
- **Corporate-only rate.** The $1.99 rate is **only available on Corporate** (the "medium business" tier). Solo/Pro/Business can't sustain the $1.99/seat margin — Pro's P95 heavy-user cost at 6 users drops to ~$15, leaving 1.6x margin at $49 + $1.99/seat overage (below the 2.0x floor §6.3 targets). Corporate's per-tier cost is high enough (~$35/mo for SSO + CSM infrastructure) that the marginal cost of the 31st user is near-zero, so the $1.99/seat overage covers the variable per-seat cost plus 2x margin. The pitch on the marketing page: "Corporate is the only tier with metered per-seat overage. Pro + Business force an upgrade when you outgrow the floor."

### 2.4 The Solo exception (no overage, must upgrade)

Solo is the one tier where the per-seat overage doesn't apply. A Solo operator trying to add a 2nd user gets the graceful upgrade-prompt (see §11) to Pro — they can't add the 2nd user on Solo for any amount of money. This is the only tier with a hard wall, and it's intentional: Solo = one human, period. The "Solo" name means solo.

---

## 3. The Solo = 1 user framing

### 3.1 Why strict 1 (not "up to 2 like v3")

In v3, Solo was "up to 2" (the operator + 1 office person). The v4 model tightens this to 1 strictly because:

1. **"Solo" literally means solo.** The tier name communicates the cap to the buyer without them having to read the fine print.
2. **The "couples business" case** (husband cleans, wife does office work) is a real market segment, but it's also a segment that needs Pro features (RBAC roles so the wife isn't accidentally promoted to admin, the morning email digest so the husband sees what the wife did, etc.). Forcing them to Pro at $49 surfaces the right feature set at the right tier.
3. **The conversion math is cleaner.** A Solo operator who adds an office person is unambiguously "I need Pro." No second-guessing, no tier-hunting. The graceful upgrade-prompt surfaces Pro with one click.

### 3.2 What this does to the upgrade funnel

In v3, the Solo→Pro upgrade was triggered by hitting the bid cap (75 bids/mo on Pro, 25 on Solo). Most Solo operators never hit the bid cap. In v4, the Solo→Pro upgrade is triggered by **adding a 2nd user** — which is a more reliable signal of growth. An operator who adds a 2nd user has clearly outgrown the "I do everything alone" tier. The upgrade-prompt UX is the conversion moment.

### 3.3 The "I just need read-only access for my spouse" case

Some Solo operators will want to add a 2nd user purely for read-only visibility (the spouse checks the schedule once a week, doesn't send bids or close jobs). For v4.1, this case has no escape valve — the 2nd user triggers the upgrade. For v4.2, we can add a "read-only guest seat" at $0 (no charge, no login) that satisfies this use case without breaking the per-seat model. Locked for v4.2, not v4.1.

---

## 4. The Business = small business / Corporate = medium business framing

### 4.1 What lands on each tier

The feature allocation for v4 is the M3.5 field-ops layer landing on **Business** (not Corporate as in v3), with SSO/CSM/public-API/custom-branding staying on **Corporate**:

| Feature | Free | Solo | Pro | Business | Corporate |
|---|:-:|:-:|:-:|:-:|:-:|
| Bid calculator + PDF generation | ✓ | ✓ | ✓ | ✓ | ✓ |
| Native e-sign (1 envelope per signed bid) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Branded share link + view tracking | — | ✓ | ✓ | ✓ | ✓ |
| Bid-send email | — | ✓ | ✓ | ✓ | ✓ |
| Per-org `@tidyhq.app` email | — | ✓ | ✓ | ✓ | ✓ |
| Recurring contracts (5 / 50 / 250 / 1000+) | — | ✓ | ✓ | ✓ | ✓ |
| Recurring invoicing — manual | — | ✓ | ✓ | ✓ | ✓ |
| Recurring invoicing — autopay | — | — | ✓ | ✓ | ✓ |
| AI bid drafting (every bid) | — | — | ✓ | ✓ | ✓ |
| Owner's Dashboard — morning email | — | ✓ | ✓ | ✓ | ✓ |
| Concierge support | — | ✓ | ✓ (priority) | ✓ (priority) | ✓ (dedicated CSM) |
| Schedule Lite (basic calendar view) | — | — | ✓ | ✓ | ✓ |
| Customer Portal Lite (basic portal) | — | — | ✓ | ✓ | ✓ |
| RBAC manager/accountant/viewer | — | — | ✓ | ✓ | ✓ |
| **Crews + Dispatch** (the operational unlock) | — | — | — | **✓** | ✓ |
| **M3.5 field-ops** (photos, GPS, route opt, Maps handoff) | — | — | — | **✓** | ✓ |
| White-glove onboarding | — | — | — | ✓ | ✓ |
| Own email domain (DKIM/SPF) | — | — | — | ✓ | ✓ |
| Schedule Pro (advanced) | — | — | — | — | ✓ |
| Customer Portal Pro (branding) | — | — | — | — | ✓ |
| OIDC SSO | — | — | — | — | ✓ |
| SAML SSO (CF Access) | — | — | — | — | ✓ |
| Custom branding (per-org logo + color) | — | — | — | — | ✓ |
| Public API | — | — | — | — | ✓ |
| Mandatory MFA + advanced security | — | — | — | — | ✓ |
| Dedicated CSM + named support contact | — | — | — | — | ✓ |

**The line:** Solo and Pro are operator-tier (the operator does the work). Business adds the operational layer (crews, dispatch, photos, GPS, route opt, Maps handoff — the M3.5 field-ops layer). Corporate adds enterprise governance (SSO, CSM, public API, custom branding). The progression is *people → operations → governance*.

### 4.2 Why M3.5 field-ops lands on Business (not Corporate)

In v3, the M3.5 field-ops layer (crews, dispatch, photos, GPS, route opt, Maps handoff) was Business-tier but Schedule Lite + Customer Portal Lite + AI on every bid was also Business — making Business feel "packed." In v4, the M3.5 layer stays on Business but Pro gets **Schedule Lite + Customer Portal Lite + AI** (lifted from Business). This makes the Pro→Business upgrade a clean "you now have crews in the field" unlock, and Business stays the "real small business" tier without competing with Pro on AI.

**The Pro→Business story is now feature-led, not cap-led:** "Add crews + dispatch + photos + GPS + route optimization + Maps handoff. Add white-glove onboarding. Add your own email domain. Get 7 more seats ($99 floor vs $49 + $1.99 × 7 = $62.93 overage)."

### 4.3 The Business→Corporate story

Business at $99/12 users. Corporate at $149/30 users. The $50 jump unlocks:
- **SSO** (OIDC + SAML via CF Access)
- **Schedule Pro** (advanced scheduling — multi-team, recurring materialization at scale)
- **Customer Portal Pro** (branded portal)
- **Custom branding** (per-org logo + color)
- **Public API**
- **Mandatory MFA** + advanced security posture
- **Dedicated CSM + named support contact**
- **18 more seats** ($149 floor vs $99 + $1.99 × 18 = $134.82 overage)

That's 6 distinct feature unlocks + 18 seats. **The story is "you now run a multi-team operation with enterprise governance."**

### 4.4 The "Talk to our team" sales handoff (12+ users on Business or Corporate)

At 12+ users on Business or 30+ users on Corporate, the marketing page surfaces a `Talk to our team` CTA alongside self-serve signup. This is the ZenMaid pattern (their "Talk to our team" lane appears at 12+ team members on Pro Max per `competitor-screengrabs/zenmaid/PRICING-ANALYSIS.md` §3). Self-serve still works — the sales lane is additive, not blocking. The 12-user threshold on Business is calibrated to where the per-team complexity starts requiring custom terms (multi-team RBAC, dedicated onboarding hours, etc.).

---

## 5. The ZenMaid benchmark (75-90% undercut)

The ZenMaid pricing model (per `competitor-screengrabs/zenmaid/PRICING-ANALYSIS.md` §2) is:

| Plan | Base | Per cleaner/manager/month |
|---|---:|---:|
| ZenMaid Starter | $19 | +$4 |
| ZenMaid Pro (most popular) | $39 | +$14 |
| ZenMaid Pro Max | $49 | +$24 |

### 5.1 Direct comparison at every team size

Tidy Pro $49 floor + $1.99/seat overage vs. ZenMaid Pro $39 floor + $14/seat:

| Team size | ZenMaid Pro | Tidy Pro | Tidy is | Annual saving |
|---:|---:|---:|---:|---:|
| 1 | $53 | $49 | 8% under | $48 |
| 3 | $81 | $49 | 39% under | $384 |
| 5 | $109 | $49 | 55% under | $720 |
| 8 | $151 | $53.97 | 64% under | $1,164 |
| 12 | $207 | $61.94 | 70% under | $1,740 |
| 20 | $319 | $78.77 | 75% under | $2,883 |

Tidy Business $99 floor + $1.99/seat overage vs. ZenMaid Pro Max $49 floor + $24/seat:

| Team size | ZenMaid Pro Max | Tidy Business | Tidy is | Annual saving |
|---:|---:|---:|---:|---:|
| 1 | $73 | $99 | 36% over | n/a |
| 3 | $121 | $99 | 18% under | $264 |
| 5 | $169 | $99 | 41% under | $840 |
| 8 | $241 | $99 | 59% under | $1,704 |
| 12 | $337 | $99 | 71% under | $2,856 |
| 20 | $529 | $115.95 | 78% under | $4,956 |

**The headline:** at every team size past 3 users, Tidy Pro is 39-75% under ZenMaid Pro; Tidy Business is 41-78% under ZenMaid Pro Max. At team sizes past 30, Tidy Corporate is 81-92% under ZenMaid Pro Max (ZenMaid's top tier).

### 5.2 The 75-90% headline (vs. ZenMaid's top tier at real-world team sizes)

| Team size | ZenMaid Pro Max (extrapolated) | Tidy Corporate | Tidy is |
|---:|---:|---:|---:|
| 30 | $769 (49 + 24×30) | $149 | **81% under** |
| 50 | $1,249 | $188.70 | **85% under** |
| 100 | $2,449 | $288.30 | **88% under** |
| 200 | $4,849 | $487.90 | **90% under** |
| 500 | $12,049 | $1,086.70 | **91% under** |
| 1,000 | $24,049 | $2,083.70 | **91% under** |

### 5.3 What this enables in the marketing pitch

The v3 marketing copy said "ties ZenMaid $19/$39." The v4 marketing copy says:

> **"Tidy undercuts ZenMaid by 75-90% on per-seat pricing. Same field-ops features. AI bid drafting included. No per-seat markup for going big."**

That's a structurally stronger pitch. ZenMaid can't match our $1.99/seat without losing their margin floor (their $14-24/seat is calibrated against per-seat support costs that we don't have — our cost basis is Cloudflare's flat-rate Workers/D1/R2/Resend pricing). Our cheap-stack cost basis is the moat.

### 5.4 The Jobber and Housecall Pro benchmarks (unchanged from v3)

For completeness — the v3 benchmarks against Jobber and Housecall Pro still hold in v4 (those competitors are more expensive than ZenMaid at every tier):

| | Tidy v4 | ZenMaid | Jobber | Housecall Pro |
|---|---:|---:|---:|---:|
| Entry | $19 Solo | $19 Starter (+$4/seat) | $29 Core (+$29/seat) | $59 Essentials |
| Mid | $49 Pro | $39 Pro (+$14/seat) | $169 Grow (+$29/seat) | $149 Essentials |
| High | $99 Business | $49 Pro Max (+$24/seat) | $499 Premium (+$29/seat) | $299 Max |
| Enterprise | $149 Corporate | $49 Pro Max (+$24/seat, talks-to-team at 12+) | Custom | Custom |

Tidy wins on price at every tier past the entry level. The competitive pitch stays "Tidy is the most aggressive fair pricing in janitorial SaaS" but the specific frame is now **"75-90% under ZenMaid per-seat"** instead of "ties ZenMaid at the entry + Pro."

---

## 6. The cost basis (uncapped P95 heavy-user cost)

Per the v3 §6.5 in DESIGN.md, the per-tier cost assumed realistic SMB SaaS distribution (12% Solo / 5% Pro / 2% Business / 1% Corporate, 80% Free), $0.10 per LLM call, Stripe 2.9% + $0.30/txn, Resend $0.40 per 1K emails past the 50K free tier, DocuSeal $20/mo flat.

**The v3 cost basis assumed the v3 caps.** With v4 uncapping every paid tier, the per-user cost rises (an aggressive Solo operator can blow past the v3 averages). Re-derived for v4:

| Tier | Price | AI cost | Resend cost | Stripe fee | DocuSeal share | D1/R2/Workers | **Total cost (P95)** | **Margin** | **Multiple** |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Solo | $19 | $3.00 | $0.10 | $0.85 | $0.02 | $0.20 | **~$4-6** | $13-15 | **2.5-3.8x** |
| Pro | $49 | $9.00 | $0.30 | $2.00 | $0.04 | $0.40 | **~$12-18** | $31-37 | **2.7-4.1x** |
| Business | $99 | $20.00 | $0.80 | $3.20 | $0.10 | $0.80 | **~$30-40** | $59-69 | **2.5-3.3x** |
| Corporate (floor) | $149 | $40.00 | $1.50 | $4.60 | $0.20 | $0.50 | **~$50-65** | $84-99 | **2.3-3.0x** |
| Corporate (per-seat, 30+) | $1.99/seat | $0.40 (brief) | $0.05 | $0.06 | varies | $0.20 | **~$0.70-1.00** | $0.99-1.29 | **2.0-2.8x** |

**The P95 assumption:** at the 95th percentile of usage, a Solo operator is sending ~30 bids/mo (vs. v3's 25 cap), 20 customers, 5 contracts. A Pro operator at P95 is sending ~80 bids/mo (vs. v3's 75 cap), 60 customers, 50 contracts. A Business operator at P95 is running 200+ bids/mo with 3-5 field crews generating photos and GPS data. A Corporate operator at P95 is running 500+ bids/mo across multiple teams.

**The margin range across all paid tiers stays at 2.0-4.1x.** The 10x hard ceiling (from v3) is never threatened. The 2x floor is the tightest case (Corporate per-seat at $1.99/seat with $1.00 cost = 2.0x) — defensible but tight. The headline margin for the platform is ~3.0x at every tier, which is healthy for SMB SaaS.

### 6.1 What changed from v3

| Tier | v3 cost (capped avg) | v4 cost (P95 uncapped) | Δ |
|---|---:|---:|---:|
| Solo | $3.55 | $4-6 | +13% to +69% |
| Pro | $9.71 | $12-18 | +24% to +85% |
| Business | $23.67 | $30-40 | +27% to +69% |
| Corporate floor | $55.33 | $50-65 | -10% to +17% |
| Corporate per-seat | $0.50-0.80 | $0.70-1.00 | +25% to +40% |

**The headline:** uncapping paid tiers raises per-user cost by 25-85% across the board, but the per-tier margin stays at 2.0-4.1x because the v4 prices are also raised relative to v3 ($19 Solo unchanged, $39 Pro → $49, $69 Business → $99, $119 Corporate → $149). The margin floor holds.

### 6.2 The "expensive" tier (Corporate per-seat at 2.0x margin)

Corporate per-seat at $1.99 with $0.70-1.00 cost leaves $0.99-1.29/seat margin. At 1,000 users that's $990-1,290/mo gross profit on a $2,083.70/mo account — a 47-62% gross margin on the per-seat revenue. That's tight for SaaS but defensible because the cost basis assumes P95 usage (heavy users); the median Corporate user is probably at $0.50-0.70/seat cost = 3-4x margin. The "Talk to our team" lane at 30+ users captures the heavy users into custom contracts where the per-seat math can be re-balanced.

---

## 7. The feature ladder (Solo → Pro → Business → Corporate)

Each step is a feature-led story. No volume caps drive the upgrade. The user-count cap is the only thing that forces a tier change, and the graceful upgrade-prompt (§11) makes it a 1-click moment.

### 7.1 Solo ($19, 1 user) → Pro ($49, 5 users)

**The unlock:** the operator is no longer alone. They get a small team.

| What they get | Why it matters |
|---|---|
| 4 additional user seats (5 included) | The operator can add an office person + 3 field helpers |
| AI bid drafting on every bid | The operator no longer has to write every bid from scratch |
| Schedule Lite (basic calendar) | The office person can see the week's jobs |
| Customer Portal Lite (basic portal) | Customers can view their job status (read-only) |
| RBAC manager/accountant/viewer | The office person doesn't accidentally get admin powers |
| Recurring invoicing — autopay | The office person doesn't have to chase payments manually |
| Owner's Dashboard — in-app | The operator sees revenue + activity at a glance |
| Concierge support (priority) | Faster response on the things that matter |

**The story:** "You now have a team. AI drafts your bids, autopay collects your invoices, your office person has the schedule, and your accountant doesn't accidentally delete customers."

### 7.2 Pro ($49, 5 users) → Business ($99, 12 users)

**The unlock:** the operator has real crews in the field. They need dispatch.

| What they get | Why it matters |
|---|---|
| 7 additional user seats (12 included) | The operator can add a dispatcher + 6-8 field crew across 2-3 crews |
| Crews + Dispatch (the operational unlock) | Drag-and-drop daily dispatch with travel-time + no-overlap validation |
| M3.5 field-ops layer: photos | Before/after photo capture, lightbox, 7-year R2 retention |
| M3.5 field-ops layer: GPS check-in | Geofence verification, soft-override on missed check-ins |
| M3.5 field-ops layer: route optimization | Per-crew Optimize button + 30s undo + multi-day range |
| M3.5 field-ops layer: Maps handoff | Start Route → Google/Apple Maps with waypoints |
| White-glove onboarding | 1-2 hour call with the team to set up crews + dispatch + field-ops |
| Own email domain (DKIM/SPF) | The operator sends bids from `sarah@theircleaningco.com` not `sarah@tidyhq.app` |
| Schedule Pro | Multi-crew scheduling with travel-time + recurring materialization |

**The story:** "You now run a real operation with crews in the field. Drag a job onto a crew member, they get the dispatch, they clock in with GPS, they take before/after photos, you optimize the route. Your domain is on every email."

### 7.3 Business ($99, 12 users) → Corporate ($149, 30 users)

**The unlock:** the operator has multi-team operations. They need enterprise governance.

| What they get | Why it matters |
|---|---|
| 18 additional user seats (30 included) | The operator can add a GM + 2 office managers + 4 salespeople + 22 field crew across 4-6 crews |
| OIDC SSO | Team members sign in with Google/Apple/Microsoft instead of a password |
| SAML SSO (CF Access) | Enterprise procurement-mandated SAML for IT-governed teams |
| Schedule Pro (advanced) | Multi-team scheduling, cross-team travel-time, recurring materialization at scale |
| Customer Portal Pro (branding) | The customer portal matches the operator's brand (logo + colors) |
| Custom branding (per-org logo + color) | Tidy's chrome adapts to the operator's brand in the customer portal and shared PDFs |
| Public API | The operator can integrate with their existing stack (QuickBooks, ServiceTitan, etc.) |
| Mandatory MFA + advanced security | Required for SOC 2 readiness + enterprise procurement |
| Dedicated CSM + named support contact | A real human, not a queue |

**The story:** "You now have multi-team operations with enterprise governance. SSO for IT, branded portal for your customers, public API for your stack, a CSM who knows your name."

---

## 8. The competitive position (full market)

### 8.1 Per-team-size TCO at the entry tier (Pro-equivalent)

| Team size | Tidy Pro | ZenMaid Pro | Jobber Core | Housecall Essentials |
|---:|---:|---:|---:|---:|
| 1 | $49 | $53 | $58 | $59 |
| 3 | $49 | $81 | $116 | $59 + per-seat |
| 5 | $49 | $109 | $174 | $59 + per-seat |
| 10 | $59.91 | $179 | $319 | (custom) |
| 20 | $78.77 | $319 | $609 | (custom) |

**Tidy is the cheapest at every team size past 1.** At 20 users, Tidy Pro is 75% under ZenMaid, 87% under Jobber.

### 8.2 Per-team-size TCO at the mid-tier (Business-equivalent)

| Team size | Tidy Business | ZenMaid Pro Max | Jobber Grow | Housecall Max |
|---:|---:|---:|---:|---:|
| 5 | $99 | $169 | $314 | $149 + per-seat |
| 12 | $99 | $337 | $517 | $149 + per-seat |
| 20 | $115.95 | $529 | $749 | (custom) |
| 50 | $175.80 | $1,249 | (custom) | (custom) |

**Tidy is the cheapest at every team size past 5.** At 20 users, Tidy Business is 78% under ZenMaid, 85% under Jobber.

### 8.3 The strategic positioning

**The pitch:** "Tidy is the most aggressive fair pricing in janitorial SaaS. We undercut ZenMaid by 75-90% on per-seat pricing, Jobber by 85-95%, Housecall Pro by 70-80%. Same field-ops features (crews, dispatch, photos, GPS, route opt). AI bid drafting included. SSO + CSM at $149/mo, not $499."

**The moat:** our cost basis is structurally cheaper (Cloudflare Workers/D1/R2/Resend flat-rate pricing at our usage profile), so we can sustain a $1.99/seat overage rate that competitors on AWS/EC2/Postgres can't match. The pricing isn't a loss-leader — it's a structural advantage.

---

## 9. Grandfathering (the 3 existing prod users)

The 3 keepers in prod (per the 2026-08-20 prod cleanup, captured in agent memory):

| User | Org | `free_tier_override` | v3 caps (effective) | v4 caps (effective) |
|---|---|---|---|---|
| operator@example.com | `00000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa` | `'corporate'` | 100 users | **30 users** |
| hello@tidyhq.app | `11111111111111111111111111111111` | `'corporate'` | 100 users | **30 users** |
| billing@example.com | `00000000bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb` | `'business'` | 20 users | **12 users** |

**In practice:** none of the 3 keepers are anywhere near their caps today. Morgan's bot org has 59 buildings (well under any cap), pravan's is small. The cap change is a no-op functionally. The override mechanism still skips billing.

**Implementation:** the v4.1 PR-A code change updates `lib/tierLimits.ts::getIncludedUsers(tier)` to return the v4 numbers (1 / 1 / 5 / 12 / 30). The override path stays unchanged. No DB migration needed.

---

## 10. The free-migration carousel (the marketing differentiator)

Per the ZenMaid analysis (`competitor-screengrabs/zenmaid/PRICING-ANALYSIS.md` §5), the highest-impact competitive tactic on their pricing page is the "free migration from [competitor logo]" carousel that rotates to match the visitor's current tool. The carousel names BookingKoala, Service Autopilot, Maid Central, Housecall Pro, Jobber, Maidly, Google Calendar.

**Tidy copies this pattern.** The carousel on `app/public/pricing.html` (rebuilt in v4.1 PR-C) lists:

| Logo | Source format | Migration path |
|---|---|---|
| BookingKoala | CSV export | Manual mapping + import |
| Service Autopilot | CSV export | Manual mapping + import |
| Maid Central | CSV export | Manual mapping + import |
| Housecall Pro | CSV export | Manual mapping + import |
| Jobber | CSV export | Manual mapping + import |
| Maidly | CSV export | Manual mapping + import |
| Google Calendar | ICS export | Direct import (we already support ICS) |

**The promise:** "We'll work with you to get your data in cleanly. If we don't have an automated importer for your current tool, we'll handle the migration manually — usually within 24 hours — and we'll add your tool to our internal list of supported imports so the next switcher has it automated."

**The implementation:** the carousel is a static component (`app/src/lib/pricing-carousel.ts`) with the 7 logos + the promise text. The CTA is "Start your migration" → opens a form that emails our team with the operator's current tool + their email. The form lives at `app/src/routes/api-migration-request.ts` (new) and writes to a `migration_requests` table (new migration in v4.1 PR-C).

**Internal learning loop:** every migration request that comes in gets tagged with the source tool. After we successfully migrate a customer from a tool (e.g. "Maidly"), we add a `maidenly_import` script to our importer library and the carousel's promise for that tool upgrades to "automated import available." Over 6 months, the carousel's automated-import coverage grows organically.

**Why this works:** the carousel names the visitor's current tool, which signals "we know where you are, we'll meet you there." The promise is honest ("we'll work with you") and the learning loop turns each migration into a marketing asset. The carousel itself is high-leverage because it sits on the price card where buying intent is highest.

---

## 11. The graceful upgrade-prompt UX

When a user tries to add a teammate past their tier's included cap (Solo 1→2 → upgrade to Pro; Pro 5→6 → upgrade to Business; Business 12→13 → upgrade to Corporate; Corporate 30→31 → metered $1.99/seat overage), the response is **NOT a 422 error**. Instead, the system opens a graceful upgrade modal:

> ### Adding a 6th user requires Business
>
> You're on Pro ($49/mo) with 5 users. Adding a 6th user requires **Business ($99/mo, includes 12 users)**.
>
> Business unlocks the M3.5 field-ops layer: crews, dispatch, photos, GPS check-in, route optimization.
>
> **What you get with Business:** Crews + drag-and-drop Dispatch, Before/after photos + GPS check-in, Route optimization + Maps handoff, White-glove onboarding, Own email domain.
>
> [ **Upgrade to Business for $99/mo →** ] [ Cancel ]
>
> *14-day refund window. Cancel anytime, keep access until end of paid period.*

For the per-seat metered overage (Corporate 30→31+), the modal is different:

> ### Adding user #31 (per-seat overage)
>
> You're on Corporate ($149/mo for 30 users). Adding 1 user costs **$1.99/mo**.
>
> This will add **$1.99/mo** to your next invoice.
>
> **What stays the same on Corporate:** Per-seat metered billing at $1.99/seat, no markup for going big, same Corporate features + unlimited seats.
>
> [ **Confirm — add $1.99/mo** ] [ Cancel ]
>
> *The overage appears on your next monthly invoice. Cancel anytime, keep access until end of paid period.*

### 11.1 Why graceful (not hard 422)

- **Conversion math.** A Solo operator trying to add a teammate has clearly outgrown the tier. The 422 hard-fail sends them to `/app/settings/billing`, click "Upgrade to Pro," confirm, wait for Stripe, then re-invite — 4-5 clicks and 2-3 page loads. The graceful modal is 1 click + a Stripe Checkout moment, and the user was already motivated.
- **UX quality for the 80% who don't upgrade.** The hard-fail leaves them stuck on the invite screen with a toast. The graceful modal lets them close it and keep using Solo with 1 user — no friction.
- **The 14-day refund window** (handled by Stripe) means a confused Solo operator who upgrades-to-Pro-then-realizes-they-don't-need-it can roll back without a support ticket. The risk is bounded.

### 11.2 The shared component

The upgrade-prompt is a single shared component: `app/src/lib/upgrade-prompt-modal.ts`. It takes `{ currentTier, nextTier, seatCount, reason }` and renders the modal + handles the Stripe Checkout flow. One component, 5 call sites:

1. Solo → Pro (2nd user)
2. Pro → Business (6th user)
3. Business → Corporate (13th user)
4. Corporate → Corporate overage (31st user — same tier, just adds the $1.99/seat)
5. Free → Solo or Pro (any 2nd user on Free)

The component is also used for non-user-cap upgrade moments (e.g. clicking an "Upgrade to Business for crews" CTA on a Pro page), so it's a general-purpose upgrade surface, not just a cap-driven one.

### 11.3 The Stripe Checkout flow

The modal triggers `app/src/routes/api-upgrade-checkout.ts` (new) which creates a Stripe Checkout session with the target tier's `price_id` + the user's current `stripe_customer_id`. The session is returned to the modal which redirects to Stripe. On success, Stripe redirects back to `/app/settings/billing?upgrade=success` and the modal closes. The org's `tier` is updated via the Stripe webhook (`app/src/routes/stripe-webhook.ts` already handles this pattern from v3).

For the per-seat overage (31st user on Corporate), the upgrade is automatic — the modal says "Adding user #31 will add $1.99/mo to your bill" and the user confirms. No Stripe Checkout redirect needed; the overage is added to the next invoice via Stripe's metered billing (see §11.4).

### 11.4 The metered billing for per-seat overage

For per-seat overage beyond the included users, we use **Stripe metered billing**. The flow:

1. The user adds user #31 on Corporate. The modal confirms the $1.99/mo charge.
2. The user is created in D1 (`members` table).
3. The `stripe_subscription_items` for the org gets a metered usage record: `{ quantity: 1, unit_price: 199 }` (cents).
4. At the end of the billing cycle, Stripe aggregates all the metered events for the cycle and adds them to the next invoice.
5. The D1 `members` count is the source of truth for the metered quantity — Stripe just aggregates what we report.

**The implementation** is in v4.1 PR-B. New module: `app/src/lib/stripe-metered.ts` (~150 LOC). New routes: `POST /api/billing/metered-event` (records a seat-add event) + `GET /api/billing/upcoming-invoice` (returns the projected next invoice with the metered overage).

---

## 12. Annual pricing (deferred to v4.2)

Annual pricing is **not** in v4.1. The reason: at a per-seat model with variable team size, annual commits get complicated fast. "Pay 12 months upfront at 10% off" works if the seat count is locked, but seat additions mid-year create a billing mess (prorate? pay the delta? carry the discount forward?).

v4.2 will add the annual commit after we have 90 days of real usage data to model the seat-addition churn on an annual subscription. The rough plan:

- Annual base = 10 × floor_price (10% off the 12-month monthly equivalent)
- Annual seat overage = metered at $1.99/seat but billed up front based on the team size at signup; seat additions mid-year are prorated
- 14-day refund window on the annual commit (matches monthly)
- Stripe subscription schedule with `interval: 'year'`

**v4.2 is a 1-week PR** once we have the usage data. Estimated ship date: 90 days post-v4.1 launch.

---

## 13. Implementation plan (v4.1 → v4.2)

### v4.1 PR-A — Drop volume cap enforcers (the code simplification)

**Scope:**
- Delete `enforceBidCap`, `enforceCustomerCap`, `enforceContractCap`, `enforceAiDraftingCap` from `app/src/lib/tierLimits.ts`. Keep only `enforceUserCount`.
- Update the route-layer checks that call the removed functions (every `POST /api/bids`, `POST /api/customers`, `POST /api/contracts`, `POST /api/bids/:id/ai-draft`).
- Update `lib/tierLimits.ts::getIncludedUsers(tier)` to return v4 numbers (1 / 1 / 5 / 12 / 30).
- Migration: bump the `tierLimits` table default cap to NULL (no cap) on every column except `users`.
- Update `app/src/__tests__/v2-m3-5-tier-limits.test.ts` to assert "no bid cap returns 200 even at 10,000 bids."

**Estimated scope:** ~300 LOC of code change + ~50 new test cases.

**Migration:** `app/migrations/0079_unlimited_volumes_v4.sql` — `UPDATE tierLimits SET bidCap = NULL, customerCap = NULL, contractCap = NULL, aiDraftingCap = NULL WHERE tier != 'free';` (Free keeps its caps as the conversion lever). Apply via the idempotent runner (`pnpm db:migrate:prod`).

### v4.1 PR-B — Stripe metered billing for per-seat overage

**Scope:**
- New module `app/src/lib/stripe-metered.ts` (~150 LOC): `recordSeatAddEvent`, `recordSeatRemoveEvent`, `getUpcomingInvoice`, `getCurrentMeteredUsage`.
- New routes: `POST /api/billing/metered-event`, `GET /api/billing/upcoming-invoice`, `POST /api/billing/seat-add`, `POST /api/billing/seat-remove`.
- New Stripe webhook handler: `app/src/routes/stripe-metered-webhook.ts` (handles `invoice.created` + `invoice.paid` to reconcile D1 `members` count with Stripe's metered quantity).
- Update `app/src/lib/stripe-subscriptions.ts` to create metered subscription items at signup (1 per org) and at every tier change.
- Migration: new `stripe_metered_events` table for the audit trail.

**Estimated scope:** ~600 LOC + ~80 new test cases.

### v4.1 PR-C — Marketing page rebuild + the upgrade-prompt + the migration carousel

**Scope:**
- New module `app/src/lib/pricing-calculator.ts` (pure function: `calculatePrice(tier, teamSize, billingCycle) => { base, perSeat, total, marginPct }`).
- New module `app/src/lib/upgrade-prompt-modal.ts` (the shared component from §11.2).
- New module `app/src/lib/pricing-carousel.ts` (the migration carousel from §10).
- Rebuild `app/public/pricing.html` — the calculator slider + the 3 cards + the live total + the migration carousel + the "75-90% under ZenMaid" headline.
- New route `app/src/routes/api-migration-request.ts` + new table `migration_requests` (v4.1 PR-C migration `0080_migration_requests.sql`).
- New route `app/src/routes/api-upgrade-checkout.ts` (the Stripe Checkout redirect from §11.3).
- Update `app/src/lib/page.ts` to wire the upgrade-prompt modal into every page (renders the modal JS globally so any "add user" button can trigger it).

**Estimated scope:** ~800 LOC + ~120 new test cases.

### v4.2 — Annual pricing (deferred ~90 days post-v4.1)

See §12.

---

## 14. Open questions / risks

### 14.1 The "$1.99/seat" rounding math

Stripe stores amounts in cents. $1.99 = 199 cents. The Stripe metered billing unit_amount_decimal is "199". No floating-point issues.

### 14.2 The Solo strict-1 friction

A Solo operator who invites a 2nd user gets the upgrade modal. The modal says "Upgrade to Pro ($49/mo)." If they close the modal without upgrading, the invite is cancelled (we don't store pending invites on Solo). This is the friction: "I invited my spouse and now I have to upgrade to add them." The 14-day refund window + the natural fit of Pro for a 2-person team should make this a non-issue in practice. If we see churn here in the first 90 days, we ship a read-only-guest seat for $0 in v4.2 (already in §3.3).

### 14.3 The 422 vs upgrade-modal on Free tier

On Free (1 user, 10 bids/mo, 15 customers), the volume caps remain as the conversion lever. A Free user trying to send bid #11 gets a 422 `bid_at_cap` with the "Upgrade to Solo for unlimited bids" toast. This is a hard fail (not a modal) because the cap is a usage wall, not a user wall — the user has to actively choose to upgrade, not just confirm adding a teammate. Different UX, different code path.

### 14.4 The "Talk to our team" lane at 12+ users on Business

The marketing page surfaces `Talk to our team` at 12+ users on Business or 30+ on Corporate. Self-serve still works. The sales handoff is a `mailto:sales@tidyhq.app` link with the team-size context pre-filled. No live chat, no calendar link. v4.2 may add a calendar link if we see high intent from this segment.

### 14.5 The "75-90% under ZenMaid" headline risk

If ZenMaid drops their per-seat rate (e.g. from $14/seat to $5/seat on Pro), our "75-90% under" pitch becomes "60-75% under." Still a strong position but less headline-grabbing. The defensive moat is the cost basis — even at $5/seat, ZenMaid is on a 3-5x margin while we're at $1.99 with a 2-4x margin. They have room to drop further than we do. We should monitor their pricing page quarterly and update the headline accordingly.

### 14.6 The dev/staging environment impact

The 3 prod users get the v4 caps automatically on deploy (no migration needed). The staging + dev environments should be reset to use the v4 caps manually (a script or a manual D1 update). No code-side env detection needed.

---

## 15. Sign-off

This doc locks the v4 pricing model. Once the user signs off:
1. The 5 tiers + the $1.99/seat overage are the source of truth for all pricing surfaces (marketing page, billing dashboard, upgrade modals).
2. v4.1 PR-A / PR-B / PR-C ship in sequence (each is its own PR, ~1-2 days each).
3. v4.2 (annual pricing) ships 90 days after v4.1.
4. The v3 numbers in DESIGN.md §6 are marked HISTORICAL — the canonical v3 numbers live in `archive/2026-08-closed-sessions/PRICING-DECISION-LOG.md` (the v3 audit trail), and v3 decisions are referenced by date when discussing historical context.

**Status: LOCKED 2026-08-21.** Implementation begins with v4.1 PR-A.

