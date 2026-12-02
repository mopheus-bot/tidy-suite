# PRODUCT.md

> **Project name:** Tidy (locked 2026-08-07)
> **Project root:** `tidy/` on disk (renamed from `bid-lite/` 2026-08-07)
> **Product line:** TidySuite
> **Status:** v1 in build — week 2 starting
> **Author:** Morgan Getkin · 2026-08-07
>
> **Canonical tagline (locked 2026-08-09):**
> _"From building walk-through to signed proposal in 20 minutes. Tidy is the bidding engine all cleaning companies actually want."_
> Used as the hero on `app/public/index.html` (title, og:title, hero h1, lede).
> Replaces the earlier "Bid in 15 minutes. Win the work." line.

---

## 0. The pitch in one paragraph

A modern janitorial-business OS for commercial AND residential cleaning companies (1–50 crews). CleanGuru showed the market exists; we ship the *new-age-era* version — beautiful PWA, mobile-first, AI-assisted bidding, and a bidding engine that lets each operator tune their own wage/overhead/profit/productivity numbers. The wedge is the bid. Everything else is table stakes once the bid wins.

## 1. North star — the two things that must be amazing in v1

These are the user's calls, not my opinions. They drive every design decision.

1. **Per-user custom bid calculator.** No more "use the industry average" — each operator's calculator is theirs. Wage, overhead %, profit margin, productivity rate (sq ft/hour by task type), consumables per sq ft, region. Saved as a **price profile**. Switching profiles mid-bid. Comparing two profiles side by side ("what if I added a 5% margin?"). This is the wedge that beats CleanGuru's static calculator.

2. **Professional PDF proposal that a janitorial owner hands to a building manager.** Branded cover page, the operator's logo, the building's name, every line item, the workloading math, terms, signature line. Looks like it came from a $10K/year agency. PDF is the artifact that closes the deal.

If v1 nails these two things, we win. Everything else is supporting cast.

## 2. Why we beat CleanGuru (in writing)

| Where CleanGuru loses | What we do |
|---|---|
| 2013-era WordPress UI, dated visuals | Modern PWA, dark mode, micro-interactions, mobile-first |
| Native iOS/Android apps, web is an afterthought | PWA on every device — install-to-homescreen, no app store |
| Generic static bid calculator | Per-operator **price profile** with what-if comparison |
| Functional-but-ugly PDFs | Designed, branded, agency-grade PDFs |
| Hidden pricing behind "free trial" gate | Public pricing, transparent tiers, a free tier (not just trial) |
| No AI | LLM-assisted bid review, recommended-bid range, email-draft-from-CRM |
| Email automation is basic (auto-follow-up only) | Smart sequences: stale-bid nudges, post-bid-thank-you, post-loss re-engage |
| Customer portal is thin | Self-service: see invoices, request service, message the team, pay online |
| 7 modules, all 12 years old, all half-baked | 4 modules in v1, each shipped well, the rest added when we earn the right|
| Per-user pricing, no team model | Org + seats model from day one (cleaner Stripe billing) |

We don't win by being a 1:1 clone with prettier CSS. We win by *deleting* 30% of their features, *deepening* the ones that matter, and *adding* what 2026 can do that 2013 couldn't.

## 3. Target customer

**Market scope (v1):** commercial cleaning (offices, medical, schools) AND residential cleaning (maid service, recurring cleans, move-in/out). Two segments, one engine. CleanGuru only really serves commercial — we serve both with the same bidding engine, different task taxonomies (loaded as price profile templates).

**Primary buyer (v1):** small cleaning business owner-operator running 1–5 crews, who also bids the work themselves. Today they use a clipboard, a Google Doc, and QuickBooks. They lose bids to bigger companies because their proposals are slow and ugly. They want a **professional bid in under 20 minutes** (the canonical success metric, anchored by the tagline).

**Primary daily user (v2+):** the mobile cleaning crews themselves. Field workers, in-truck, on-site. This is *why* the v2/v3 features (scheduling, timekeeping, checklists, inspections, native iOS) exist — they're for the crew, not the office. v1 is office-first because the office is what wins the work; v2+ is crew-first because the crew is what executes it.

**Secondary buyer:** multi-crew shops (5–20 crews) where bidding is done by an office manager or sales rep. Same problem, multi-user.

**Out (v1):** enterprise (50+ crews, multi-region). Different sale, different problem. Not v1.

## 4. Feature inventory — phased

### v1 (MVP) — what ships in ~12 weeks of focused build

**Bidding engine** (the heart)
- Per-user price profile (wage, overhead %, profit %, productivity rates by task, consumables per sq ft, region)
Price profile templates: **commercial-office** (sqft, rooms, surfaces, frequency) AND **residential-maid** (bedrooms, bathrooms, deep-clean add-ons, weekly/biweekly/monthly cadence) — both ship in v1
- Building intake: name, address, sq ft, # rooms, surfaces, frequency (commercial) OR bedrooms, bathrooms, sqft, add-ons (residential)
- Area/room measurement tool (manual entry + future floorplan upload)
- Workloading: sq ft + tasks → hours
- Consumables calculator
Price recommendation engine (rule-based in v1, AI-augmented in v2)
- Side-by-side price profile comparison
- Bid lifecycle: draft → sent → viewed → won/lost
- Branded PDF proposal generation (the second north-star item)
- Bid templates
- Email follow-up automation (stale-bid nudge at day 3, 7, 14)
- Public "request a quote" intake form (lead capture from the marketing site)

**CRM**
- Customers (won bids → become customers)
- Prospects (lost bids / cold leads)
- Pipeline view: kanban (Lead → Quoted → Won → Active → Lost)
- Notes, contacts, basic email logging

**Invoicing**
- Auto-generated invoice from a won bid
- Branded PDF invoice
- Stripe payment: card + ACH
- Payment status, aging report, late-payment reminder emails
- Customer self-service: view + pay invoice via link (no login required)

**Auth + orgs**
- Email + Google OAuth
- Org model: company has N users, M locations
- Seat-based billing via Stripe
Single tenant per org (we don't do B2B2B white-label in v1)

**Marketing site (the public-facing site)**
- Landing page
- Features (1 page per module)
- Pricing
- About / Contact
- Lead-capture "request a demo" form → CRM prospect

### v2 — after we have paying users telling us what to build

Every feature here is built for the **mobile cleaning crew** (the field worker), not the office — that's why they don't ship in v1, which is office-first. Each one is explicitly documented because we cut it from v1 and we owe it to ourselves to remember it exists.

**Scheduling** — **PARTIALLY SHIPPED (2026-08-19).** Schema + crew_id + recurring materialization shipped in v2 PR3 (2026-08-14). Gate moved to Business+ (was Corporate-only) per the v3 pricing revision. **NOT shipped:** drag-and-drop week view, daily dispatch route optimization, 5-member crew cap, before/after photos, GPS check-in. Those land in[`FIELD-OPS.md`](./FIELD-OPS.md) (spec pending, target ~3-week build). Crews need to know where to be; office needs to dispatch. v1 doesn't have either — office doesn't lose bids because of it.
**Timekeeping** (PWA clock-in, geofence the job site, simple timesheet). Crews clock in when they arrive. v1 is for the office; we don't pay crew wages in v1. spec at[`DESIGN.md`](./DESIGN.md) (geofence per-building radius), (sticky bottom button), (timesheet view), (GPS permission UX). All 4 locked. Build ships.
**Checklists** (template-based, photo + signature). Crews confirm what they cleaned. v1 doesn't need this — the office bids the work, the crew is somebody else's problem. spec pending.
**Inspections (QC)** (photo + signature, customer-acknowledged). Quality control. Important, but v1 buyers (small operators) are doing this on a clipboard today. Move when v2 ships. spec pending.
**AI bid review** (LLM reads the bid + customer history, suggests adjustments). Now that we have bid history, the LLM has something to learn. v1 has no history. **AI drafting shipped 2026-08-19 for Pro+Business+Corporate** (was Pro+Corporate only — TIER-AUDIT).
**Customer portal** (self-service dashboard, request service, message team). Self-service is for AFTER the customer is won. v1 ends at "won"; v2 adds the relationship. Per TIER-AUDIT: Customer Portal Lite is Business+; Customer Portal Pro (branded) is Corporate-only. Spec at[`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) (Phases 1-5).
**Mobile-first bidding mode** (a tiny PWA screen optimized for measuring-on-site, e.g., measuring a building's lobby with the phone camera). For the office or the on-site estimator. spec pending.
- **Email/SMS automation** (sequences beyond the simple stale-bid nudge). Sequences need history.
**ACH payments** (lower Stripe fees for the operator). Stripe ACH is straightforward but adds complexity to the invoice flow. v1 cards only.
**Native iOS app** (PWA is good enough in 2026, but a native iOS app for crews is a force-multiplier once we have scheduling + timekeeping + checklists to surface. Pinned to v2; promote to v3 if we don't have resources.)

### v2.5 — bidding module expansion (content, not code)

The bidding engine is built around a price profile + task taxonomy. New bidding *modules* = new price profile templates + new task types, no engine rebuild. v2.5 ships the rest of the segments CleanGuru covers:

- **Carpet cleaning** (per-room, per-sqft, soil-level factor)
- **Window cleaning** (per-pane, per-story, interior/exterior)
- **Move-in/out cleaning** (flat-rate by sqft, with checklist add-ons)
- **Post-construction cleaning** (debris factor, hourly or per-sqft)
- **Disinfecting** (special pricing per sqft, electrostatic add-on)

### v3 — once we have revenue and design partners asking for more

- **QuickBooks integration** (sync invoices both ways)
- **Public API + webhooks**
- **Multi-language** (Spanish first — Texas, California, Florida are huge markets)
- **Multi-currency**
**Native iOS app — promote from v2 if v2 didn't ship it** (depends on crew-side traction)

### Out of scope — never (or "not in this decade")

- Native Android app (PWA covers Android; revisit only if Play Store discoverability matters)
- White-label / agency mode
- Multi-region tax handling (Stripe Tax when we get there)
Custom domains per org (later, but not v1)

## 5. The marketing site vs. the SaaS app

Two separate deployments, same brand.

| | Marketing site | SaaS app |
|---|---|---|
| URL | `tidyhq.app/whatever` or `get[TBD].com` (TBD) | `app.[TBD].com` |
| Stack | Static — Astro or Vite+React on Cloudflare Pages | PWA — React + Vite on Cloudflare Pages |
| Auth | None | Email + Google OAuth |
| Data | MDX content + lead form | D1 + R2 + Stripe + Resend |
| Build time | 1 week (separate from the app) | 10–11 weeks (this is the v1)|

Lead-capture form on the marketing site POSTs to a Worker → writes to D1 → notifies the founder → creates a CRM prospect for follow-up.

## 6. Architecture — concrete stack

```
Frontend:     React 18 + Vite + Tailwind + shadcn/ui · PWA (vite-plugin-pwa)
Backend:      Hono on Cloudflare Workers
Database:     Cloudflare D1 (SQLite, edge-replicated)
ORM:          Drizzle ORM (CF-native, type-safe)
Auth:         better-auth (email + Google OAuth, sessions in D1)
Files:        Cloudflare R2 (logos, PDF assets, future photos)
Email:        Resend (transactional + sequences)
Payments:     Stripe (subscriptions + one-off invoices + ACH in v2)
PDF:          HTML + browser print-to-PDF (`app/src/lib/pdf-html.ts`, v0.11.14 proper fix for the WASM trap) — see `docs/PDF-PLAN.md` for the full architecture + 3 paths back to @react-pdf/renderer / Yoga (all off-Worker)
Cron:         Cloudflare Cron Triggers (stale-bid nudges, invoice aging)
Observability: Logflare → Axiom (or just `wrangler tail` in dev)
```

**Why this stack:** it matches the TidySuite pattern (Cloudflare-first), edge-native (fast anywhere in the US), cheap to operate (D1 + Workers free tier covers first ~100 customers), and Hono is the right size for a solo dev (less ceremony than Next.js, more structured than raw Workers).

**Why not Next.js:** CF Pages + Next.js works but the deploy story is rougher (workers-opennext vs @cloudflare/next-on-pages are still moving). Hono + Vite is simpler. We can always migrate to a Node host later if we outgrow Workers.

**Why not Supabase:** Supabase is great, but D1 keeps us in the Cloudflare ecosystem, which is the point. TidySuite lives in CF.

## 7. Data model — sketch (v1 entities only)

```
organizations        id, name, stripe_customer_id, created_at
users                id, org_id, email, role (owner/admin/cleaner), created_at
sessions             id, user_id, expires_at (managed by better-auth)
price_profiles       id, org_id, name, wage, overhead_pct, profit_pct,
                       productivity (jsonb: task → sq_ft_per_hour),
                       consumables_per_sqft, region, is_default
customers            id, org_id, name, address, contact_name, contact_email,
                       contact_phone, notes, created_at
prospects            id, org_id, source (web_form/referral/etc), name, contact,
                       status (new/contacted/quoted/won/lost), created_at
buildings            id, customer_id, name, address, sqft, num_rooms, notes
areas                id, building_id, name, sqft, surface, notes
bids                 id, org_id, customer_id, building_id, price_profile_id,
                       status (draft/sent/viewed/won/lost), total_cents,
                       sent_at, viewed_at, decided_at, follow_up_count
bid_line_items       id, bid_id, area_id, task, hours, rate_cents, total_cents
bid_attachments      id, bid_id, r2_key, filename, content_type
bid_templates        id, org_id, name, line_items (jsonb)
invoices             id, org_id, customer_id, bid_id, status (draft/sent/paid/overdue),
                       subtotal_cents, tax_cents, total_cents, due_date
invoice_line_items   id, invoice_id, description, qty, rate_cents, total_cents
payments             id, invoice_id, stripe_payment_id, amount_cents, status, paid_at
email_log            id, org_id, customer_id, type, subject, body, sent_at,
                       resend_message_id, opened_at, clicked_at
audit_log            id, org_id, actor_id, action, target_type, target_id, created_at
```

(I'll add indexes per query. The hot ones are: `bids(org_id, status)`, `customers(org_id)`, `invoices(org_id, status)`, `email_log(org_id, sent_at)`.)

## 8. Phasing — week-by-week (12 weeks to private beta)

| Week | Build |
|---|---|
| 1 | Cloudflare + Hono + D1 + Drizzle scaffolding, the repo rules doc, CI via GitHub Actions, dev environment, first deploy |
| 2 | Auth (better-auth, email + Google), org model, user invites, seat-based billing skeleton |
| 3 | Price profile CRUD, customer CRUD, building/area CRUD |
| 4 | **Bidding engine v1** — calculator: sqft + tasks + price profile → hours + cost + price|
| 5 | **Bidding engine v2** — bid draft, line items, save, edit, duplicate|
| 6 | **PDF proposal generation** (HTML + browser print-to-PDF, branded TidySuite design matching the v5 design archive — see `docs/PDF-PLAN.md` for the v0.11.14 retro + the 3 paths back to Yoga)|
| 7 | Bid lifecycle: send, view tracking, won/lost, follow-up cron (day 3, 7, 14) |
| 8 | CRM: prospect capture from web form, kanban pipeline, customer conversion on bid-won |
| 9 | Invoicing: auto-generate from bid, branded PDF, Stripe integration, payment links |
| 10 | Customer self-service: pay-by-link invoice page (no login), aging report, late emails |
| 11 | Marketing site (5 pages: landing, features, pricing, about, contact) |
| 12 | Polish, design pass, dark mode, mobile QA, internal beta with 3–5 cleaning operators |

After week 12: v2 work begins in parallel with billing iteration based on beta feedback.

## 9. Pricing — locked (TidySuite; current model in [`PRICING.md`](./PRICING.md))

**Model: monthly subscription, not one-time.** This product has server costs (Workers, D1, R2, Resend, Stripe fees) and continuous value (new bid templates, follow-up sequences, new bidding modules, security updates). One-time pricing would force us to charge 12+ months upfront, which kills the entry barrier for the buyer and is unsustainable for us. **Monthly subscription, with annual discount for owners who hate subscriptions.**

Five tiers: **Free**, **Solo**, **Pro**, **Business**, **Corporate**. Two kitchen-sink trials at signup: "I'm solo" → 14 days of Pro; "I have a team" → 14 days of Corporate. Both end with convert-or-fall-back-to-Free; the operator can convert directly from the billing page.

| Tier | Price | Users | Bids/mo | Customers | Contracts | Onboarding |
|---|---|---|---|---|---|---|
| **Free** | $0 | 1 | 10 | 15 | — | Self-serve welcome email |
| **Solo** | **$19/mo** | 1 | Unlimited | Unlimited | Unlimited | Self-serve + in-app checklist |
| **Pro** | $49/mo | 5 | Unlimited | Unlimited | Unlimited | Self-serve + onboarding email series |
| **Business** | $99/mo | 12 | Unlimited | Unlimited | Unlimited | **White-glove (1–2h with the team)** |
| **Corporate** | **$149/mo** | 30 | Unlimited | Unlimited | Unlimited | **White-glove + dedicated CSM** |

**Corporate** bills **$1.99 per extra seat** on top of its 30-user cap, metered
through Stripe. The lower tiers hard-cap and send the operator to the next
floor instead. Volume is uncapped on every paid tier: the caps that used to
sit in the table are gone, and the user cap is what a tier is for. The full
model, including the reasoning behind each number, is in
[`PRICING.md`](./PRICING.md).

Stripe handles the billing. Free tier is a real free tier (not just a 14-day trial) so an operator can stay free forever at low volume — that's a long-game acquisition channel.

**Why $19 not $39 for Solo:** the bidding engine replaces a part-time estimator's time (~$1,500-2,000/mo of value). $19/mo is well under that. The v3 revision (2026-08-18) dropped Solo from $24 to $19 to be the most aggressive fair pricing in janitorial SaaS — ties ZenMaid Starter ($19) at the headline, but with significantly more features (RBAC, customer portal, email preview, real-time, notifications, AI). **The v4 revision (2026-08-21, per[`PRICING.md`](./PRICING.md))** uncapped volume on every paid tier and replaced the bid/customer/contract caps with metered $1.99/seat overage on Corporate — Tidy's per-seat pricing is now 75-90% under ZenMaid at every meaningful team size, on every tier. The new headline is no longer "ties ZenMaid" — it's "undercuts ZenMaid per-seat by 75-90%."

> **Note on what changed since this doc was first written (Aug 2026):** the original proposal had 3 tiers (Free Solo Pro) at $0/$59/$129 plus an Enterprise tier at $299. The rebrand to **TidySuite** and v0.9 pricing review collapsed those into 4 paid tiers (Solo $24, Pro $59, Business $99, Corporate $139) plus Free $0. **The v3 pricing revision (2026-08-18) further collapsed to Solo $19, Pro $39, Business $69, Corporate $119 floor + $1.50/user beyond 100** — the headline rule is "margin cap at 2-2.5x of cost on every paid tier, per-user overage is linear with no bulk discount." The Corporate tier replaces the proposed Enterprise tier — same shape (multi-org, dedicated CSM, custom workflows), different name, lower price point. Apex/Enterprise are deferred — see[`ROADMAP-2026-Q3.md`](./ROADMAP-2026-Q3.md). See [`DESIGN.md`](./DESIGN.md) (v3, locked 2026-08-18) for the canonical pricing model +[`PRICING.md`](./PRICING.md) for the v3 decision log.

**Why not one-time $59:** a one-time payment prices in 12+ months of server costs and 12+ months of feature work upfront. The buyer either can't afford it or we lose money. The free-tier + monthly sub is the right shape.

## 10. Open questions — we need to decide these

1. **Name.** **Tidy** is the locked product name (2026-08-07). Deployed at `tidyhq.app`. Domain TBD — when ready, point a real domain at the surge deployment (or migrate to Cloudflare Pages in week 11).
2. **Distribution — SEO is the starting point.** (Resolved 2026-08-07.) Marketing site built with a serious SEO posture from week 1: schema.org structured data, fast load times, canonical URLs, blog-able content (targeting the operator's actual search queries: "how to bid a commercial cleaning contract", "janitorial pricing per square foot", "residential cleaning checklist", etc.). Paid ads and partnerships deferred — no revenue to fund them yet. Sub-questions: who writes the SEO content? When does the blog start? What's our keyword list? (Resolve by week 8.)

**v0.2 deployment status (2026-08-07):** SaaS app is **live at `https://tidyhq.app`**. Custom domain on Cloudflare Workers, D1 backend (`tidy-prod`, ID `00000000-0000-0000-0000-000000000001`, region ENAM). Smoke test passed: signup → cookie set → `/api/me` returns user+session → `/api/orgs` returns the auto-created org with `role: owner`. The custom domain + SSL cert was provisioned by Cloudflare automatically on first deploy.

**v0.2.1 (2026-08-07):** Marketing site moved from `https://tidyhq.app` (now torn down) to `https://tidyhq.app/`, served via Cloudflare Workers Assets. The SaaS app lives at `https://tidyhq.app/app`. Marketing assets (HTML, images, video) are in `tidy/app/public/`. The canonical Tidy URL is now `https://tidyhq.app`.
3. **Beta cohort.** Do we have 3–5 cleaning operators in our network to onboard as design partners? (If not, this blocks the week-12 internal beta.) — need to answer by week 6. **Open: this is the #1 risk to v1 — see **
4. **Compliance.** Stripe handles PCI. Resend handles CAN-SPAM. We need a privacy policy + terms (boilerplate, not custom). A11y — WCAG 2.1 AA is the floor, table-stakes for SaaS in 2026.
5. **Data export.** Operators will ask "can I get my data out?" — yes, CSV/JSON export for all entities from day one. Cheap to build, expensive to retrofit.
6. **Pricing validation.** See — Solo at $59/mo is a guess. Validate with the beta cohort, freeze at public launch.

## 10a. Future work — documented, not done

These are the things we explicitly deferred to keep the v1 launch focused. Each one has a clear "when" trigger.

**Beta form (mailto → real form).** The marketing site v0.1 used a `mailto:` link for the "Apply for the beta" CTA. **Done 2026-08-13.** Real form now posts to `/api/intake/prospect` (Worker → D1 → Resend → CRM prospect) with a rotated intake token. See `tidy/app/public/index.html` for the form, `tidy/app/src/routes/intake.ts` for the route.
- **Inside Tidy mockup images.** All 4 intended product screenshots are now live (PDF, pipeline, bidding calculator, invoice). The bidding-calculator mockup was refreshed 2026-08-13 — the original `illus-bids-2k-tilted.png` (Acme Corp, Roofing labor) was replaced with a TidySuite-brand, janitorial-content version (Bayside Tower, SF, $5,840/mo, three line items). See `app/public/imgs/` for the canonical set.
- **Real domain + SSL.** Deployed at `tidyhq.app` for demo. Real domain + Cloudflare Pages migration when we name the product.
**SEO content (blog, schema-rich content marketing).** Sub-questions in
**Native iOS app** (v2 — see).
**Customer portal, public API, multi-language, multi-currency, QuickBooks integration** (v2/v3 — see).

## 11. What success looks like at v1 launch

- 5 design-partner operators signed up by week 12
- Each has produced at least 3 bids inside the tool
- Each has closed at least 1 bid using the PDF proposal
- Median time-from-building-info to sent-PDF < 20 minutes
- NPS from beta cohort: ≥ 40
- No P0 bugs in week 13 retrospective
- One paying customer (any paid tier) by week 14

If we hit those, we open the marketing site publicly and start the v2 work.

## 12. Decisions logged (so we don't relitigate)

- **Stack:** Cloudflare-first (Hono + Workers + D1 + R2). No Next.js. No Supabase.
**Brand:** TidySuite (rebranded from "Tidy" in v0.9). TidySuite product, not the platform. Own brand. No the platform monogram anywhere.
**Mobile:** PWA. No native mobile app in v1. Crew-side features (scheduling, timekeeping, checklists, native mobile) are deferred to v2. See docs/ROADMAP-2026-Q3.md.
**Market scope:** commercial AND residential cleaning from day one. v1 ships both price profile templates.
**Phasing:** v0.9.1 private beta in progress; v1 public launch on milestone. Then v2.
**Pricing model (locked 2026-08-18, v3):** Monthly subscription with annual discount. Free tier is forever-free. **Solo $19, Pro $39, Business $69, Corporate $119 floor + $1.50/user beyond 100** (linear, no bulk discount). The v3 revision's headline rule is "margin cap at 2-2.5x of cost on every paid tier, per-user overage is linear with no bulk discount." See[`DESIGN.md`](./DESIGN.md) `docs/ROADMAP-2026-Q3.md` V3 entry. Apex/Enterprise (originally proposed at $299) is deferred to v2.
- **Distribution:** SEO-first from the marketing site.
**User split:** v1 = office-side (bidding, invoicing, branded share links, DocuSeal e-sign envelopes). v2+ = crew-side (scheduling, timekeeping, checklists, inspections, native mobile). The office wins the work; the crew executes it.
**Out of scope v1:** see Locked.

## 13. Risks (top 3, in priority order)

1. **We over-scope.** CleanGuru has 7 modules for a reason. If we let the bid engine creep into invoicing before the bid is right, we ship a mediocre everything. **Mitigation:** the calendar. 12 weeks, or we cut, not slip.
2. **No beta cohort.** If we ship into a vacuum, we don't learn. **Mitigation:** name this in week 1, hunt for ops aggressively, fall back to a public landing-page waitlist if no private cohort.
3. **PDF rendering at scale.** The current architecture (`app/src/lib/pdf-html.ts` HTML + browser print-to-PDF) has no Worker memory limit because it's just a string render. The trade-off is browser-dependent pagination (HTML `page-break-inside: avoid` is less reliable than Yoga's auto-wrap) and the 1-extra-click print dialog friction. For 1-2 page docs (the 90% case) this is invisible. For 3+ page contracts + 50+ line item proposals, the trade-off may show up. **Mitigation:** see `docs/PDF-PLAN.md` for the 3 paths back to `@react-pdf/renderer` / Yoga (off-Worker DO render, external PDF service, scheduled cron → R2) and the trigger to revisit.

---

**End of v1 scope doc. Next step: review, react, then we name the product and start week 1.**
