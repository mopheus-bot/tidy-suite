# MARKETING-REFRESH.md — Marketing-side refresh: story + landing page + positioning

> **Status (2026-08-18, end of day, 15:38 EDT):** 🟡 **PARTIAL — pricing + trial DONE; landing page copy DONE per §2; real screenshots in place; v3 free_tier_override mechanism in place (a collaborator lifetime business, Morgan lifetime corporate).** The v3 pricing revision (commit `78eecba` + Stripe price IDs `35293ac`) and the v2 landing page (`6743496`) shipped today. The 3 image_synthesize overview images (`0ede0bc`) are REPLACED with real Playwright captures at 2K (commit `41de132`, see `app/public/imgs/shot-dark-*.png`). The free-tier expansion IS in the landing page (line 2030 of `app/public/index.html` — "The free tier is a real free tier — 10 bids, 15 customers, forever"). The v3 `free_tier_override` mechanism (migration 0069 + `effectiveTier()` helper + 9 tests + 2 row updates) is committed in `4b87dfb`. The sign-in page JSON/HTML/CSS leak is defensively closed in `41de132` (portal.ts `innerHTML` → `createElement` + `textContent`). **Remaining polish (next session, if user wants):** (a) explicit light-mode screenshot capture (current captures are all dark because the app uses `data-theme="dark"`, not media query — the Playwright `colorScheme: 'light'` doesn't override it); (b) topnav popup stays open in the 3 overview captures (the script clicks the parent tab but the popup persists) — re-capture with the popup closed; (c) any specific copy edits the user wants on the landing page (per the "this looks like ass" feedback from 2026-08-18 15:11 EDT — the v3 copy is in but the user can call out specific lines for polish). The full redo plan + the open ops are in [`MARKETING-REFRESH-REDO-2026-08-18.md`](./MARKETING-REFRESH-REDO-2026-08-18.md).
>
> Original status (pre-2026-08-18): PLAN. The marketing-side refresh is a cross-cutting workstream that runs in parallel with the H0-H10 engineering work. It captures the new story (for the premium product), the new landing page (matching the H0-H10 features), the trust signals (SOC 2, GDPR, encryption, etc.), and the competitive positioning (vs. Jobber, Housecall Pro, etc.). Ships when H0-H10 ship. **v3 pricing revision 2026-08-18** (per author direction): the pricing page now reflects the fairness-cap model (Free / $19 / $39 / $69 / $119+ with $1.50/user beyond 100).
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-15, v3 pricing 2026-08-18).
> **Supersedes:** the current `app/public/index.html`, `app/public/pricing.html`, `app/public/trial.html` — the marketing site copy that says "v1 launches, sign up, get started." That copy is now outdated. The new copy is captured here.
> **Pairs with:** [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md) (the search strategy that drives traffic to the new landing page); [`DB-HARDEN.md`](./DB-HARDEN.md) (H0-H10 — the features the marketing claims reference); [`RBAC.md`](./RBAC.md) (the 7-role model that's a major marketing claim); [`UI-UX-ROADMAP.md`](./UI-UX-ROADMAP.md) (the 9 design enhancements that show in the marketing screenshots); [`TIER-AUDIT.md`](./TIER-AUDIT.md) (the pricing structure the marketing reflects); [`FUTURE-WORK.md`](./FUTURE-WORK.md) (the M0-M5 features the marketing teases); [`PRODUCT.md`](./PRODUCT.md) (the product spec — the source of truth for the marketing claims); [`DESIGN.md`](./DESIGN.md) (the brand tokens + the canonical pricing model); [`BRAND-VOICE.md`](./BRAND-VOICE.md) (the voice + tone guide — the marketing copy follows it).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 Why this doc exists

Tidy's current marketing site says "v1 launches, sign up, get started." That's the v1 story. The v2 story is different: Tidy is now a premium product for serious janitorial-business operators. The features have changed (RBAC, customer portal, email preview, notifications, onboarding). The audience has refined (mid-market to enterprise, not solo-only). The pricing has shifted (per the 12 TIER-AUDIT fixes).

The marketing site needs a refresh. This doc captures the new story + the new landing page + the new positioning. It runs in parallel with the H0-H10 engineering work so the marketing claims match the product on day 1.

### 0.2 What this doc is

A marketing-side plan for the premium product launch. It covers:
- **The new story** (the narrative shift from "v1 calculator" to "premium product")
- **The new landing page** (the page structure + the copy)
- **The pricing page refresh** (per the 12 TIER-AUDIT fixes)
- **The trust signals** (SOC 2, GDPR, encryption, etc.)
- **The competitive positioning** (vs. Jobber, Housecall Pro, etc.)
- **The buyer personas** (refined from the RBAC roles)
- **The launch sequence** (when each piece goes live)

### 0.3 What this doc is NOT

- **NOT the AEO/SEO strategy.** That's in [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md). This doc is the messaging; that doc is the distribution.
- **NOT the product spec.** Product is in [`PRODUCT.md`](./PRODUCT.md). This doc references the product claims, doesn't redefine them.
- **NOT the brand system.** Tokens are in [`DESIGN.md`](./DESIGN.md). Voice is in [`BRAND-VOICE.md`](./BRAND-VOICE.md). This doc uses both.
- **NOT the engineering roadmap.** That's in [`DB-HARDEN.md`](./DB-HARDEN.md). This doc is the marketing side.
- **NOT a sales deck.** Sales decks are separate docs per persona. This doc is the public-facing marketing.

### 0.4 Lock-in posture

Once the user signs off on this doc, the marketing copy is locked for the launch. New claims mid-launch go into a follow-up doc, not into the active launch. The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for the marketing refresh too.

### 0.5 Brand voice (per `BRAND-VOICE.md`)

The marketing copy follows the locked brand voice:
- **Direct, not marketing-speak.** "Send a bid to your customer" not "Unlock your sales potential."
- **Operator-first language.** "Your cleaner clocks in from their phone" not "Field worker productivity."
- **Honest about tier boundaries.** "Schedule is a Business+ feature" not "Schedule for the modern operator."
- **No superlatives without evidence.** "Built for teams" (if the team-size data backs it) not "Built for everyone."

---

## 1. The new story (narrative shift)

### 1.1 The v1 story (what we're moving away from)

**Tagline:** "Tidy is a janitorial business OS."

**The narrative:** "v1 launches, sign up, get started. The calculator helps you create bids. The templates save you time. The free kit covers solo operators."

**The problem with the v1 story:**
- "OS" is a vague claim — Tidy is a calculator + templates + (some) invoicing, not a full OS
- "Sign up, get started" is a feature, not a story
- The free-kit framing undersells the paid tiers
- The narrative doesn't differentiate Tidy from Jobber, Housecall Pro, etc.

### 1.2 The v2 story (the new direction)

**Tagline options (3 to choose from):**

1. **"Tidy: the janitorial business OS for serious operators."**
2. **"Tidy: built for the modern cleaning business."**
3. **"Tidy: send bids, sign contracts, run crews, get paid."**

**The narrative:** "Tidy is the modern janitorial-business platform. Built for cleaning companies with teams, customers, and contracts. Send a bid to your customer in 30 seconds. Preview every email before it goes out. Your crew clocks in from their phone. Your customer signs from theirs. Every action is logged. Every role is scoped. From the solo operator with 3 customers to the multi-location franchise with 200+."

**The v2 story has 4 pillars:**

1. **Modern UX** — mobile-first, real-time, role-aware. "The first janitorial SaaS that doesn't feel like 2010."
2. **Premium security** — RBAC, MFA, OIDC SSO, audit logs. "Built for SOC 2 / GDPR / HIPAA from day 1."
3. **Customer-facing surfaces** — branded customer portal, service provider app, customer messaging. "Your customers sign from theirs, not yours."
4. **Operator-focused AI** — AI bid drafting, smart re-engagement. "Tidy drafts the bid so you don't have to."

### 1.3 The narrative shift

The v1 narrative was about the **tools** (calculator, templates, invoicing). The v2 narrative is about the **outcomes** (close more bids, run crews efficiently, get paid faster, scale to multi-location).

The v1 pricing was about the **free kit**. The v2 pricing is about the **serious operator** (the pricing structure per the 12 TIER-AUDIT fixes is now feature-led, not volume-led).

The v1 customer was the **solo operator**. The v2 customer is the **team operator** with 1-200 users, 1-1000 customers, 1-50 crews, multi-location ambition.

---

## 2. The new landing page (page structure + copy)

### 2.1 The page structure (top to bottom)

**Section 1: Hero**
- Headline: "Tidy: the modern janitorial business OS."
- Subhead: "Send bids, sign contracts, run crews, get paid. From solo to multi-location, with role-based access, mobile-first crew apps, and a branded customer portal."
- Primary CTA: "Start free trial" (large, top-right)
- Secondary CTA: "See it in action" (link to a 2-minute demo video)
- Visual: a hero screenshot showing the topnav with the role chip + the new subtabs

**Section 2: The 4 pillars (the new features)**
- 4 cards, one per pillar:
  1. **Modern UX** — "Mobile-first, real-time, role-aware. Your team works on their phones, not their desks."
  2. **Premium security** — "RBAC with 7 roles. MFA for Corporate. OIDC SSO with Google, Okta, Azure. Audit log for every action."
  3. **Customer-facing** — "Your customers sign from theirs. Your crew clocks in from theirs. Branded portal for the serious operator."
  4. **AI for operators** — "Tidy drafts the bid so you don't have to. Smart re-engagement for lost bids. Built for the modern team."

**Section 3: The 3 dashboards (the new surfaces)**
- 3 screenshots side by side: `/app` (org), `/app/sp` (crew), `/portal` (customer)
- "One product, three apps. Org app for you, crew app for your team, portal for your customer. Each with scoped access, mobile-first UX, and a role-aware surface."

**Section 4: How it works (the 4-step flow)**
- Step 1: Add a customer
- Step 2: Generate a bid (with AI drafting)
- Step 3: Preview the email + send
- Step 4: Customer signs from the portal → contract created → crew schedules the visit
- (Each step is a screenshot + a 1-line description)

**Section 5: Tiers (the new pricing)**
- 5 tier cards: Free / Solo / Pro / Business / Corporate
- Each card shows: price, key features, "Most popular" badge on Pro
- Per the 12 TIER-AUDIT fixes:
  - AI on Pro + Business + Corporate
  - Schedule Lite on Business+ (Schedule Pro on Corporate)
  - Customer Portal Lite on Business+ (full portal + branding + API on Corporate)
  - Solo: 2 users, 5 contracts (raised from 1)
  - Decoupled AI: 75 drafts/mo on Pro, 200 on Business, 500+ on Corporate
  - Concrete support SLAs: 24h/4h/1h/30min

**Section 6: Trust signals (the security story)**
- "Built for SOC 2 / GDPR / HIPAA from day 1."
- "Encryption at rest + in transit. Per-org data isolation. Audit log for every action. Role-based access with 7 roles."
- (When SOC 2 audit completes, add the SOC 2 badge)
- "Data export + deletion on request (GDPR-ready)."
- "Cloudflare-hosted on edge. 99.99% uptime. Built on Workers + D1 + R2."

**Section 7: Testimonials (when we have them)**
- 3 quotes from real customers (post-launch)
- Each quote: name + company + role + the specific feature they love

**Section 8: The "Why Tidy" section (competitive positioning)**
- Comparison table: Tidy vs. Jobber vs. Housecall Pro
- Per the §6 below

**Section 9: Final CTA**
- "Start your free trial. 14 days of Pro, no card required."
- "Talk to sales" (link for Corporate)

### 2.2 The copy principles (per `BRAND-VOICE.md`)

- **Direct, not marketing-speak.** "Send a bid in 30 seconds" not "Unlock your sales potential."
- **Operator-first language.** "Your cleaner clocks in from their phone" not "Field worker productivity."
- **Honest about tier boundaries.** "Schedule is a Business+ feature" not "Schedule for the modern operator."
- **Concrete numbers.** "75 AI drafts/mo on Pro" not "Generous AI allowance."
- **No superlatives without evidence.** "Built for teams" (if the team-size data backs it) not "Built for everyone."

### 2.3 The pricing page (per the v3 pricing revision 2026-08-18)

The pricing page is the most important page on the marketing site. It's the conversion point. The new structure (v3, 2026-08-18):

| Tier | Price | What you get | The hook |
|---|---|---|---|
| **Free** | $0 | 1 user, 10 bids/mo, 15 customers, 0 contracts | "Try it free. 10 bids, 15 customers, forever." |
| **Solo** | $19/mo | up to 2 users, 25 bids/mo, 20 customers, 5 contracts, manual invoicing, branded share | "For the solo operator with a few steady clients" |
| **Pro** | $39/mo | up to 5 users, 75 bids/mo, 50 customers, 50 contracts, AI drafting on every bid, autopay, dashboard, Owner's Dashboard in-app | "Most popular. For the solo operator with ambition." |
| **Business** | $69/mo | up to 20 users, 200 bids/mo, 150 customers, 250 contracts, crews + dispatch, Schedule Lite, Customer Portal Lite, AI on every bid, own email domain, white-glove onboarding | "For the team operator with multiple locations" |
| **Corporate** | **$119/mo floor** + $1.50/user beyond 100 | 100+ users included, 500+ bids/mo, 1,000+ customers, 1,000+ contracts, AI on every bid, MFA, OIDC SSO, SAML via CF Access, customer portal pro, custom branding, public API, dedicated CSM | "For the multi-location franchise. Specialized scaled pricing on request." |

The "Most popular" badge goes on Pro at $39 (the typical solo+ambition
conversion). The "$1.50/user beyond 100, linear, no bulk discount"
pitch is the headline differentiator for Corporate — versus Jobber's
$29/user add-on and Housecall Pro's per-seat pricing.

**Tidy is the most aggressive fair pricing in janitorial SaaS:**
- $19 / $49 / $99 / $149 undercuts Housecall Pro ($59 / $149 / $299) by 30-67% (v4 prices)
- $19 / $49 / $99 / $149 undercuts Jobber ($29 / $80 / $169 / $199 / $349 / $499) by 34-88% (v4 prices)
- **$1.99/seat overage undercuts ZenMaid's $4-$24/seat by 50-92%** — the headline pitch per [`PRICING-V4.md`](./PRICING-V4.md) §5 is "75-90% under ZenMaid per-seat at every meaningful team size, on every tier"
- The 2-4x margin cap on every tier is internal — never published. The public pitch is "Tidy doesn't add a markup for going big."

---

## 3. The trust signals (the security story)

### 3.1 Today (what we can claim)

- **Encryption in transit:** HTTPS everywhere (Cloudflare handles this)
- **Encryption at rest:** D1 + R2 are encrypted at rest by Cloudflare
- **Per-org data isolation:** every query scoped by orgId (H4 will add the CI guard)
- **Audit log:** every meaningful action is recorded (H3 will surface it)
- **Role-based access control:** 7 roles with per-action permissions (H0)
- **Two-factor authentication:** TOTP for Corporate users (H1)
- **OIDC SSO:** Google, Apple, GitHub, Microsoft, Okta, Azure AD (H1)
- **Rate limiting + brute-force protection:** on auth endpoints (H1)

### 3.2 After H0-H10 ship (the "premium product" story)

- **MFA for Corporate:** required for all Corporate users (Q1.1)
- **SAML SSO via Cloudflare Access:** for the rare enterprise customer that demands SAML (Q8.1)
- **Immutable audit log:** every role change, every access, every action is logged (H3)
- **Anomaly detection:** the system emails the user on suspicious access patterns (H6)
- **Data export + deletion:** GDPR-ready (when added)
- **SOC 2 Type II audit:** when an enterprise customer demands it

### 3.3 The marketing claims (with truth gates)

| Claim | Truth gate |
|---|---|
| "Built for SOC 2 / GDPR / HIPAA from day 1" | Soft claim until SOC 2 audit completes. Can say "designed for SOC 2 readiness" today. |
| "Encryption at rest + in transit" | True today (Cloudflare handles both). |
| "Per-org data isolation" | True today (every query is orgId-scoped). Becomes "with CI guard" after H4. |
| "Audit log for every action" | True today (some actions). Becomes "immutable audit log with anomaly detection" after H3 + H6. |
| "Role-based access control" | True after H0. |
| "MFA for Corporate" | True after H1. |
| "OIDC SSO" | True after H1. |
| "SAML SSO" | True after CF Access is wired (Q8.1). |
| "Mobile-first crew app" | True after H2. |
| "Branded customer portal" | True after H7 + CUSTOMER-PORTAL.md Phase 3. |
| "Preview every email" | True after H8. |
| "Real-time updates" | True after H5. |
| "Notification center" | True after H9. |
| "Guided onboarding" | True after H10. |

---

## 4. The buyer personas (refined from the RBAC roles)

The RBAC refactor (H0) defines 7 org roles. The marketing site should target 4 of them as the primary buyer personas:

### Persona 1: The Solo Operator ("I'm solo")

- **Role:** owner (Solo tier)
- **Pain:** "I do everything. The bid, the schedule, the invoicing, the customer follow-up. I'm the business."
- **Hook:** "Stop running your cleaning business from your inbox. Tidy is the calculator + bid + invoice + customer tracking in one app."
- **Tier:** Solo ($19/mo) or Pro ($39/mo) if they have a partner

### Persona 2: The Growing Team ("I have a small team")

- **Role:** owner + admin + member (Pro tier)
- **Pain:** "We've outgrown the calculator. We have 3-5 people, 50+ customers, and we're losing track of who's doing what. We need a real tool."
- **Hook:** "The janitorial business OS for the team operator. AI drafting, autopay, Owner's Dashboard, white-glove onboarding."
- **Tier:** Pro ($39/mo) or Business ($69/mo) if they have multiple locations

### Persona 3: The Multi-Location Operator ("I have multiple locations")

- **Role:** owner + admin + manager + member + crew (Business tier)
- **Pain:** "We have 5 locations, 20+ people, 150+ customers. We need crews, dispatch, scheduling, and a customer portal. We can't run this on a spreadsheet."
- **Hook:** "The janitorial business OS for the multi-location operator. Crews, dispatch, Schedule Lite, Customer Portal Lite, your own email domain. Built for the modern franchise."
- **Tier:** Business ($69/mo) or Corporate ($119+/mo) if they need SSO, custom branding, public API

### Persona 4: The Enterprise Buyer ("I have compliance requirements")

- **Role:** owner + admin + manager + accountant + member + crew + viewer (Corporate tier)
- **Pain:** "We're a 500-person cleaning company. We need SOC 2, MFA, SSO, custom branding, audit logs, a dedicated CSM. We can't buy from a SaaS that doesn't have these."
- **Hook:** "The janitorial business OS for the enterprise. Mandatory MFA, OIDC + SAML SSO, immutable audit log, custom branding, public API, dedicated CSM. SOC 2 ready. Specialized scaled pricing."
- **Tier:** Corporate ($119+/mo) — specialized pricing on request

### Persona 5 (out of scope for v2 marketing): The Service Provider

- **Role:** service_provider (external user type, per H2)
- **Pain:** "I do cleaning for 3 different companies. Each one has their own system. I have to log in to 3 different places to clock in."
- **Hook:** "One app to clock in across all your clients. See your jobs, your schedule, your pay. Just you + your phone."
- **Tier:** N/A (the SP is invited by the operator, not a self-serve customer)

---

## 5. The launch sequence

The marketing refresh ships in 3 phases:

### Phase 1 (week 1-5, in parallel with H0-H3): Foundation
- The new story locked (per §1)
- The new landing page wireframe (in Figma or as a hand-drawn sketch — pick your tool)
- The new pricing page structure (per the 12 TIER-AUDIT fixes)
- The 4 buyer personas defined (per §4)
- The competitive positioning drafted (per §6)
- Trust signals listed (per §3)
- The launch sequence + timeline defined (per §5)

**Deliverables:** this doc is the foundation. The actual HTML/CSS for the landing page + pricing page is a separate workstream.

### Phase 2 (week 6-10, in parallel with H4-H8): Build
- The landing page HTML/CSS implementation
- The pricing page HTML/CSS implementation
- The "Why Tidy" comparison table
- The testimonial section (placeholder until we have real customers)
- The trust signal section
- The final CTA section

**Deliverables:** the new `app/public/index.html`, `app/public/pricing.html`, `app/public/trial.html`. Live on `tidyhq.app` when H0-H10 ship.

### Phase 3 (week 10+): Launch
- The new landing page goes live (week 10, when H0-H10 ship)
- The new pricing page goes live
- The AEO/SEO content calendar starts producing (per [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md))
- The first 3 customer testimonials collected (when we have them)
- The first 3 case studies published (when we have them)

**Deliverables:** the live marketing site + the first 3 testimonials + the first 3 case studies.

---

## 6. The competitive positioning

### 6.1 The "Why Tidy" comparison table

The marketing site has a "Why Tidy" section with a comparison table:

| Feature | **Tidy** | **Jobber** | **Housecall Pro** |
|---|---|---|---|
| Bid generation | ✓ (with AI) | ✓ | ✓ |
| Branded share link + view tracking | ✓ (all paid tiers) | ✓ (limited) | ✓ (limited) |
| E-sign | ✓ (native, all tiers) | ✓ (per envelope) | ✓ (per envelope) |
| Customer portal | ✓ (Business Lite / Corporate Pro) | ✗ | ✗ |
| Service provider app | ✓ (H2) | ✓ (limited) | ✓ (limited) |
| Crew management | ✓ (Business+) | ✓ | ✓ |
| Dispatch | ✓ (Business+) | ✓ | ✓ |
| Scheduling | ✓ Lite (Business+) / Pro (Corporate) | ✓ | ✓ |
| AI drafting | ✓ (Pro + Business + Corporate) | ✗ | ✗ |
| RBAC (7 roles) | ✓ (H0) | Limited | Limited |
| MFA + SSO | ✓ (Corporate) | Limited | Limited |
| Audit log | ✓ (H3) | Limited | Limited |
| Realtime updates | ✓ (H5) | Limited | Limited |
| Notification center | ✓ (H9) | Limited | Limited |
| Email preview before send | ✓ (H8) | ✗ | ✗ |
| Open API | ✓ (Corporate, Phase 5) | Limited | Limited |
| Custom branding | ✓ (Corporate) | Limited | Limited |
| Per-user overage | $1.50/user linear, no bulk discount | $29/user add-on | Per-seat pricing |
| Price | $0 → $119+/mo ($1.50/user beyond 100) | $29 → $499+/mo + $29/user | $59 → $299+/mo |

### 6.2 The key differentiators (the "Why Tidy" headline)

The 3 things that Tidy does that Jobber + Housecall Pro don't:
1. **Email preview before send** (H8) — every transactional email is reviewable
2. **Branded customer portal** (H7) — your customer signs from theirs, not yours
3. **Realtime updates + notification center** (H5 + H9) — the team stays in sync without polling

Plus the 2 things that are rare even in the B2B SaaS world:
4. **7-role RBAC with per-action permissions** (H0) — most B2B SaaS have 2-3 roles
5. **AI drafting on Pro+Business+Corporate** (per TIER-AUDIT fix) — most B2B SaaS gate AI to the top tier only

### 6.3 The marketing line

> "Tidy is the janitorial business OS for the modern operator. The only platform with email preview, a branded customer portal, realtime updates, and 7-role RBAC. From solo to multi-location. From $19/mo to $119+/mo, $1.50/user beyond 100 — linear, no bulk discount, no markup for going big."

---

## 7. Open questions (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| M1 | §1.2 — Pick the tagline: option 1, 2, or 3? | **LOCKED 2026-08-15: Option 3 — "Tidy: send bids, sign contracts, run crews, get paid."** The most direct, the most operator-focused, the most concrete. | User |
| M2 | §2.1 — Hero CTA primary: "Start free trial" or "See it in action"? | **LOCKED 2026-08-15: "Start free trial" (primary) + "See it in action" (secondary).** Trial-first is the B2B SaaS norm. | User |
| M3 | §2.3 — The "Most popular" badge goes on which tier? | **LOCKED 2026-08-15: Pro.** Pro is the typical solo+ambition conversion ($59/mo is the sweet spot). | User |
| M4 | §3.3 — "Built for SOC 2 / GDPR / HIPAA from day 1" — claim now (soft) or wait for the audit? | **LOCKED 2026-08-15: Soft claim today, hard claim when SOC 2 audit completes.** "Designed for SOC 2 readiness" is the safe language. | User |
| M5 | §4 — Which buyer persona is the primary target? | **LOCKED 2026-08-15: Persona 3 (multi-location operator).** This is the highest-LTV segment. The marketing site leads with multi-location. | User |
| M6 | §5 — Launch sequence: ship landing page when H0-H10 ship, or earlier? | **LOCKED 2026-08-15: Ship when H0-H10 ship.** Marketing claims match product on day 1. | User |

**Status: ALL 6 LOCKED 2026-08-15.** This doc is the marketing-side refresh for the v2 premium product launch. The new story + landing page + trust signals + competitive positioning + 4 buyer personas are all locked.

**v3 pricing revision (2026-08-18, per author direction):** the pricing
page (§2.3) + the "Why Tidy" comparison table (§6.1) + the marketing
line (§6.3) all updated to reflect the v3 fairness-cap model: Free /
$19 / $39 / $69 / $119+ with $1.50/user beyond 100. The internal
pricing model is in [`DESIGN.md`](./DESIGN.md) §6 (v3, locked
2026-08-18). The pricing structure is now the most aggressive fair
pricing in janitorial SaaS — undercuts Housecall Pro + Jobber by
30-80%, ties ZenMaid at the entry + Pro, and the per-user overage
($1.50/user linear, no bulk discount) is the headline differentiator
versus Jobber's $29/user add-on. The 2-2.5x margin cap and the
per-user cost analysis are internal-only (DESIGN.md §6.5); the public
marketing only shows the per-user price, not the cost or margin.

---

## 8. Sign-off

This doc is the marketing-side refresh for the v2 premium product launch. Once the user signs off:
1. The new story is locked (per §1)
2. The new landing page is built (per §2, in the 3-phase sequence per §5)
3. The trust signals are validated (per §3)
4. The 4 buyer personas are the targeting (per §4)
5. The launch sequence fires when H0-H10 ship (per §5)
6. The competitive positioning is the messaging (per §6)

The marketing launch is parallel to the H0-H10 engineering work. The landing page is built in week 6-10, goes live in week 10 when the product ships. The AEO/SEO content calendar (per [`AEO-SEO-STRATEGY.md`](./AEO-SEO-STRATEGY.md)) starts in week 1, builds authority before the launch, and is the primary acquisition channel post-launch.
