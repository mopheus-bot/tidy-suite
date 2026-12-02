# ROADMAP-2026-Q3 — The Path A plan: web MVP + iOS app, complete package in v1

> **Status (2026-08-23 20:50 EDT):** LOCKED + W4 SPIKE PASSED. The user decided on 2026-08-22 to ship Tidy as a complete package: office + customer in the browser, crew in a native iOS app, with the AR square-footage scanner as the wedge. This doc captures the architectural decision, the 4-month timeline, the gates, and the immediate-week actions.
>
> **2026-08-23 update:** W4 SwiftUI + ARKit spike PASSED on real iPhone Pro with LiDAR. Path A unblocked. See [`M4-IOS-AR-MOBILE.md`](./M4-IOS-AR-MOBILE.md) §7.1 + `ios/TidyCrew/docs/SPIKE.md` for the spike report. The 2nd-deploy fix for the RoomPlan post-processing dismiss lifecycle is in place. W5+ work: build out Today / Schedule / Profile tabs with real API calls.
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-22)
> **Pairs with:** [`M4-IOS-AR-MOBILE.md`](./M4-IOS-AR-MOBILE.md) (the iOS app + AR spec) · [`M3.5-FIELD-OPS.md`](./M3.5-FIELD-OPS.md) (the field-ops UX layer that M4 extends) · [`PRICING-V4.md`](./PRICING-V4.md) (the v4 pricing model + the take-home projection) · [`BETA.md`](./BETA.md) (the design partner program) · [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) (the organic acquisition channel) · [`PRODUCT.md`](./PRODUCT.md) (the canonical product spec) · [`FUTURE-WORK.md`](./FUTURE-WORK.md) (the deferred work)
>
> **Brand:** Tidy / TidySuite. Not TidySuite.
>
> **Distribution:** INTERNAL — not for client distribution.

---

## 0. TL;DR

- **Architecture:** Path A — web MVP (office + customer) + native iOS app (crew), shipped in parallel. Complete package in v1.
- **Wedge:** the AR square-footage scanner (ARKit + RoomPlan + LiDAR). The 2026 differentiator that incumbents (CleanGuru, Jobber, ZenMaid) can't match.
- **Timeline:** 4 months from today (2026-08-22). Web beta-ready by Oct 1. iOS feature-complete by Oct 31. First paid customer by mid-November. iOS app on App Store by early December.
- **The single biggest risk:** Swift experience. The W4 SwiftUI + ARKit spike was the gate that determined whether Path A proceeds or falls back to Path B. **Gate passed 2026-08-23** (see `ios/TidyCrew/docs/SPIKE.md`).
- **The immediate week:** Apple Developer signup ✓ (account exists, unfunded — fund in W10 before TestFlight) + SwiftUI spike ✓ (PASSED) + start web dev + Apollo setup + AEO content kickoff.

---

## 1. The architectural decision (Path A)

The user has decided to ship Tidy as a complete package in v1. This is a deliberate scope decision, not scope creep. Three architectural points are firm:

1. **Office + customer = desktop browser.** The office user (owner, estimator, office manager) is on a laptop, bidding work and managing the business. Browser is the right surface. The user is explicit: "DESKTOP-ONLY TOOL for the office and customer side."
2. **Crew = native iOS app.** Field workers need a real iOS app — App Store install, push notifications, native camera/GPS, offline-capable, ARKit for the wedge. PWA on iOS Safari doesn't deliver this.
3. **AR scanner = the wedge.** No incumbent cleaning SaaS has it. The M3.5 PWA surfaces (drag-and-drop, photos, GPS, route opt) are table stakes; the AR scanner is the 2026 differentiator.

### 1.1 Why this architecture, not the alternatives

| Option | Office | Customer | Crew | Verdict |
|---|---|---|---|---|
| **Path A (chosen)** | Browser | Browser | Native iOS | ✅ Right for v1 |
| **Path B (web only)** | Browser | Browser | Browser (PWA on iOS) | Fallback if Swift spike fails |
| **Path C (100% native)** | Native iOS | Native iOS | Native iOS | ❌ Solo-dev suicide, 12+ months |
| **Path D (web + native for everything)** | Web + iOS | Web + iOS | Web + iOS | ❌ Two codebases, doubled dev work |

Path A is the only architecture that delivers the complete package in a 4-month solo-dev timeline. The M4 spec details how the iOS app is built (SwiftUI shell + WKWebView + 4 native modules, the Jobber/Housecall Pro pattern).

### 1.2 The Lawnly framing, decoded

The user said "we want to copy the feature set of Lawnly." Lawnly is a free lawn-care marketplace; their feature set is the field-ops parity target. Tidy adopts Lawnly's features as table stakes, not as a competitive position. Tidy competes with CleanGuru / Jobber / ZenMaid on **pricing** (75-90% under per-seat per PRICING-V4 §5) and **the AR wedge** (no incumbent has it). The bid calculator (PRODUCT.md §1) is the secondary wedge for office buyers.

---

## 2. The 4-month timeline

| Phase | Weeks | Dates | Web | iOS | Gate |
|---|---|---|---|---|---|
| **Phase 1: Web foundation** | W1-W3 | Aug 22 → Sep 12 | UI, UX, Get Started, PDFs, flow tests, AEO pages, mobile cleanup, DnD | — | W3: web app feature-complete |
| **Phase 2: Web polish + iOS scaffold** | W4-W7 | Sep 13 → Oct 10 | Bug bash, AEO content production, marketing site | W4: Apple signup + Swift spike. W5-W7: SwiftUI shell + WebView + 3 native modules | **W5: web beta-ready.** W7: iOS app builds + runs |
| **Phase 3: iOS native modules + integration** | W8-W11 | Oct 11 → Nov 7 | Beta feedback, bug fixes, conversion optimization | W8-W10: AR scanner + native bridge + 7 crew routes. W11: TestFlight internal | **W10: iOS feature-complete.** W11: TestFlight with 5 design partners |
| **Phase 4: Beta closes + public launch** | W12-W15 | Nov 8 → Dec 5 | Beta closes, partners convert (free 12mo per BETA.md), public marketing site live, first paid customers | TestFlight internal → external. Apple App Store submission. | **W15: first paid customer. iOS app on App Store.** |
| **Phase 5: Revenue + iterate** | W16+ | Dec 6+ | AEO content compounding, Apollo cold-call cadence, customer feedback | iOS app updates from real crew feedback | first $1K MRR, first $5K MRR |

### 2.1 The 5 gates

| Gate | When | What it means | Decision |
|---|---|---|---|
| **W3** | Sep 12 | Web app is feature-complete, all 8-9 dev items shipped | Proceed to web polish + iOS scaffold |
| **W5** | Sep 26 | **Web beta-ready.** 5 design partners can onboard and bid real work | Beta starts |
| **W7** | Oct 10 | iOS app builds + runs on a real iPhone Pro with the WebView | iOS work continues |
| **W10** | Oct 31 | **iOS feature-complete.** AR scanner + 4 native modules + 7 crew routes work end-to-end | TestFlight internal |
| **W15** | Dec 5 | **First paid customer. iOS app on App Store.** | Public launch |

The W4 SwiftUI + ARKit spike is the informal pre-gate for the iOS work. If the spike fails, fall back to Path B (web MVP only, iOS as v2 fast-follow) and the v1 launch slips to Q1 next year.

---

## 3. The take-home projection (anchored to this timeline)

Per PRICING-V4.md + the take-home model from the 2026-08-22 conversation, with the Path A timeline:

### 3.1 Y1-5 take-home (base case, Florida sole-prop, ~75% post-tax)

| Year | EOY MRR | EOY ARR | Customers | Gross profit | Op cost | Take-home (75%) |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | $9.5K | $114K | 182 | $82K | $7K | $56K |
| 2 | $28K | $336K | 410 | $242K | $38K | $153K |
| 3 | $58K | $696K | 720 | $502K | $145K | $268K |
| 4 | $98K | $1.18M | 1,080 | $847K | $248K | $449K |
| 5 | $155K | $1.86M | 1,500 | $1,340K | $385K | $716K |

**Cumulative 5-year take-home: $1.64M.** The M4 iOS app unlocks the Business+ tier (the $99/mo M3.5 field-ops surface) at full feature parity, which is the ARPU driver for the cold-call motion.

### 3.2 The Y1 month-by-month

| Month | New paid | Total MRR | Take-home (mo) | Notes |
|---:|---:|---:|---:|---|
| 1 (Sep) | 0 | $0 | $0 | Dev only |
| 2 (Oct) | 0 | $0 | $0 | Beta running, no revenue |
| 3 (Nov) | 4 | $156 | $0 | First paid customer (organic or cold-call) |
| 4 (Dec) | 7 | $448 | $108 | Cold-call cadence starts |
| 5 (Jan) | 11 | $982 | $359 | AEO/SEO compounds |
| 6 (Feb) | 16 | $1,787 | $756 | First $1K MRR threshold |
| 7 (Mar) | 20 | $2,855 | $1,295 | |
| 8 (Apr) | 24 | $4,288 | $2,031 | First $4K MRR |
| 9 (May) | 28 | $5,739 | $2,777 | |
| 10 (Jun) | 33 | $7,505 | $3,694 | |
| 11 (Jul) | 39 | $9,534 | $4,751 | $10K MRR run-rate |
| 12 (Aug '27) | ~44 | ~$12K | ~$5,800 | First full year of revenue complete |

**Year 1 cumulative take-home: ~$22K.** Month 12 run-rate: ~$5,800/mo. The Path A iOS app doesn't change the Y1 numbers materially (iOS app ships Dec 1, gives 1 month of crew-attached revenue in Y1), but it sets up Y2 well — the iOS app drives upgrades to Business+ and reduces churn on the field-ops surface.

---

## 4. The immediate week (W1 actions)

| When | What | Time | Why this week |
|---|---|---|---|
| **Mon/Tue** | Apple Developer account signup | 30 min | 1-3 day approval; can't ship iOS without it |
| **Tue/Wed** | SwiftUI + ARKit spike: scan a room, return sqft | 5-7 days | The W4 gate for Path A. If it doesn't work, fall back to Path B before sinking more time |
| **Wed/Thu** | Start web dev: UI fixes + Get Started page + mobile cleanup | 1 week | Independent of iOS, ships whether Path A or B |
| **Thu/Fri** | Apollo setup: Florida SMB list + cold-call script | 1-2 days | Ready to dial the moment web is beta-ready (Oct 1) |
| **Weekend** | AEO content kickoff: "Tidy vs ZenMaid" comparison post | 1-2 days | AEO needs 3-6 months to rank; starting now means it ranks by Feb |

**Don't start cold-calling until the web app is beta-ready.** Dialing before the product is solid wastes your one shot at a first impression. Oct 1 is the dial date.

---

## 5. The pre-revenue tracker (W1-W11)

This is what the user fills in weekly until the first paid customer. After that, the post-revenue tracker from the 2026-08-22 conversation takes over.

| Week | Dev milestones | Marketing/AEO shipped | Outbound prep | Cash in bank | Hours on Tidy | Status |
|---|---|---|---|---|---|---|
| W1 (Aug 22-28) | ___ / UI fixes, Get Started, PDF re-check | ___ / AEO pieces live | Apollo list: ___ contacts | $___ | ___ | ⬜ |
| W2 (Aug 29-Sep 4) | ___ / DocuSeal/Stripe/email tests | ___ / AEO pieces live | Apollo: dial script + ___ researched | $___ | ___ | ⬜ |
| W3 (Sep 5-11) | ___ / Mobile cleanup, AEO pages | ___ / Comparison pages live | Apollo: ___ warm leads identified | $___ | ___ | ⬜ |
| **W4 (Sep 12-18)** | ___ / DnD fixes, web polish | ___ / 1st blog post live | Apple Developer signup + **SwiftUI spike** | $___ | ___ | **GATE: Path A or B?** |
| **W5 (Sep 19-25)** | **Beta-ready: full feature pass + mobile QA** | Marketing site live, AEO in production | Apollo: ___ qualified leads queued | $___ | ___ | **GATE: ready for beta?** |
| W6 (Sep 26-Oct 2) | 5 design partners onboarded | n/a (private beta) | Apollo: 100 dials/wk, build pipeline | $___ | ___ | |
| W7 (Oct 3-9) | Beta running, weekly check-ins | n/a | Cold-call cadence starts | $___ | ___ | |
| W8 (Oct 10-16) | Beta continues, bug fixes | AEO content calendar in production | Apollo: ___ qualified leads in pipeline | $___ | ___ | |
| W9 (Oct 17-23) | Beta continues | 2nd AEO piece live | Apollo: ___ dials/wk | $___ | ___ | |
| **W10 (Oct 24-30)** | **iOS feature-complete.** TestFlight internal. | Marketing site updates | Apollo: ___ dials/wk | $___ | ___ | **GATE: iOS ready?** |
| W11 (Oct 31-Nov 6) | Beta closes, partners convert | Public launch prep | Apollo: 200 dials/wk | $___ | ___ | |
| **W12-W15 (Nov 7-Dec 5)** | Public launch, AEO content cadence | All AEO pieces live | Apollo: full cadence | $___ | ___ | **GATE: first paid customer?** |

The 3 GATE rows (W4, W5, W10, W15) are decision points. Each gate is go/no-go based on the columns to the left.

---

## 6. The Path A risks + fallbacks

| Risk | Likelihood | Impact | Fallback |
|---|---|---|---|
| SwiftUI spike fails in W4 | Medium-High | Path A invalid; iOS work pauses | Fall back to Path B (web MVP only). iOS becomes a v2 fast-follow. v1 launch slips to Q1 next year. |
| iOS App Store rejection | Medium | 1-2 week delay | Submit again with fixes. TestFlight internal continues. |
| AR scanner unreliable in real conditions | Low-Medium | Wedge is gone | Fall back to manual-measurement wedge. AR scanner is v2. |
| Solo dev burnout from context-switching | Medium | Slow progress on both | Strict time-boxing: web 9-1, iOS 1-5. The W5 + W10 gates are hard deadlines. |
| Crew doesn't have LiDAR devices | Medium | Wedge is unusable in field | Reposition the AR scanner as an office-estimator tool, not a field-crew tool. |
| Beta feedback forces a web rebuild | Low | Path A timeline slips | The web is feature-complete before beta. Rebuild = scope cut elsewhere. |

**The single most likely failure mode is the W4 SwiftUI spike failing.** That's the gate that determines whether Path A is realistic. If the spike shows the SwiftUI + ARKit + RoomPlan stack is reliable, the iOS work proceeds. If not, the user falls back to Path B without sunk cost.

---

## 7. The single source-of-truth files

The Path A work is captured in 3 docs. Updates should land here:

| Doc | What it captures | When to update |
|---|---|---|
| **[`ROADMAP-2026-Q3.md`](./ROADMAP-2026-Q3.md)** (this doc) | The 4-month plan, the gates, the immediate-week actions | When the plan changes (rare) |
| **[`M4-IOS-AR-MOBILE.md`](./M4-IOS-AR-MOBILE.md)** | The iOS app + AR scanner spec | When the iOS architecture changes |
| **[`M3.5-FIELD-OPS.md`](./M3.5-FIELD-OPS.md)** | The web-side field-ops surface that M4 extends | When the M3.5 surface changes |

Adjacent docs that should be reviewed for consistency:

- **[`PRODUCT.md`](./PRODUCT.md)** §3: the "v1 office-first" framing needs updating now that crew is in v1 scope
- **[`FUTURE-WORK.md`](./FUTURE-WORK.md)** §1.5: M2-MOBILE-BIDDING is absorbed into M4; renumber
- **[`BETA.md`](./BETA.md)**: the 5 design partners now also test the iOS app via TestFlight (W11+)
- **[`PRICING-V4.md`](./PRICING-V4.md)** §4.1: the M3.5 field-ops surface ships on Business+; the iOS app is the same surface for crews, no tier change

---

## 8. Decisions locked (2026-08-22)

- **Path A locked.** Web MVP + iOS in parallel, complete package in v1.
- **Office/customer = desktop browser. Crew = native iOS app.** No office iOS app.
- **AR scanner = the wedge.** LiDAR-required, ARKit + RoomPlan. 2026 differentiator.
- **4-month timeline to first paid customer + iOS app on App Store.**
- **W4 SwiftUI + ARKit spike is the gate.** Failure → fall back to Path B.
- **No cold-calling until web is beta-ready (Oct 1).** Don't waste the first impression.
- **First paid customer target: mid-November.** iOS app on App Store: early December.

---

**Next step:** the user starts the W1 actions: Apple Developer signup, SwiftUI spike prep, web dev on the 8-9 items from the dev list, Apollo setup, AEO content kickoff. The M4 spec is the source of truth for the iOS work. The W4 gate is the inflection point — Path A or Path B.
