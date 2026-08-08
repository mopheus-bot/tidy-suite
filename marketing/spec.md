# Tidy — Landing Page Spec

> **Status:** v1 of the marketing site. Built before week 1 of the SaaS to validate positioning and seed the waitlist.
> **Product line:** TidySuite · janitorial-business OS (cleaning)
> **Working name:** "Tidy" (placeholder — find-and-replace when we name the real product)
> **Author:** Morgan Getkin · 2026-08-07

---

## 1. Project Context

**Brand story.** The cleaning industry is run on clipboards, Google Docs, and the willpower of owner-operators who bid the work at 10pm after the crews go home. The bidding is the wedge — every other piece of the business downstream depends on it. Existing tools (CleanGuru, ServiceAutoPilot, Jobber) were built in 2013 and look it. Tidy is the new-age version: modern, mobile-first, beautiful by default, and the bidding engine is the heart of the product.

**Mood.** Quiet confidence. Editorial. The visual opposite of a 2013 WordPress SaaS. Magazine-grade typography, cinematic video, dark-mode default, warm accents. This is not a "blue tech bro" product. It's the product a building manager would respect. It's the product an owner-operator would be proud to have open on a customer call.

**Intent.** Land a private beta cohort. Position as premium. Convert visitors to "join the waitlist."

---

## 2. Hero Section

**Pattern: Video-Led.** Muted autoplay background, cinematic, floating editorial headline. 100vh.

**Headline (display serif, 96–140px desktop / 56px mobile):**
> **Bid in 15 minutes.**
> **Win the work.**

**Subhead (body, 22px desktop / 18px mobile, max-width 580px):**
> The new-age bidding engine for cleaning operators. Per-user pricing math. Agency-grade PDFs. Follow-up that closes. Free for the first 5 beta operators.

**Primary CTA:** "Join the private beta" (terracotta filled button)
**Secondary CTA:** "See how it works" (cream outlined button, smooth-scroll to section 3)

**Hero visual:** cinematic slow-motion macro video of hands-on-surface (see §6 Asset Protocol).

**Background fallback color:** `#0E0B08` (matches the video's deepest shadow — keeps first-paint clean).

**No poster image.** Video autoplays muted, loops, and is the backdrop. Page background color matches the video's tone in case video fails to load.

---

## 3. Page Sections (in order)

| # | Section | Purpose | Pattern |
|---|---|---|---|
| 1 | Hero | Land the wedge | Video-led, massive editorial type |
| 2 | Trust bar | Authority, no BS | Single line, mono font, small caps |
| 3 | The problem | Pain framing | Three-column, restrained |
| 4 | The wedge | The two north-star features | Split: calculator + PDF |
| 5 | How it works | 3-step process | Numbered cards, animated on scroll |
| 6 | Features | Full v1 surface area | Bento grid, mixed sizes |
| 7 | Pricing | 4 tiers, public | Clean table, no marketing fluff |
| 8 | Beta recruitment | "Join the first 5" | Centered editorial block |
| 9 | FAQ | 5 questions | Accordion, restrained |
| 10 | Footer | Contact, brand | Minimal, mark + line |

---

## 4. Typography

**Display (h1, h2, large numbers):** `Fraunces` — variable serif, weight 300–700, optical sizing. Google Fonts.

**Body (paragraph, UI):** `Inter` — variable, weight 400–600. Google Fonts.

**Mono (eyebrow labels, prices, small caps):** `JetBrains Mono` — weight 400–500. Google Fonts.

**Type scale (desktop, fluid to mobile):**
- Hero headline: clamp(56px, 9vw, 140px)
- Section headline (h2): clamp(40px, 5vw, 80px)
- Subhead: clamp(18px, 1.6vw, 22px)
- Body: 17px / 1.6 line-height
- Eyebrow / small caps: 12px tracked +0.18em, mono, uppercase

**Letter-spacing:** display headlines tight (-0.02em), body normal, eyebrows wide.

---

## 5. Color System (STRICT — no blue, no purple)

| Token | Hex | Use |
|---|---|---|
| `--ink` | `#0E0B08` | Page background (dark mode default) |
| `--ink-2` | `#1A1410` | Surface / card background |
| `--ink-3` | `#2A1F1A` | Elevated surface, hover |
| `--paper` | `#F5EFE6` | Primary text on dark |
| `--paper-2` | `#D4CABA` | Secondary text, captions |
| `--paper-3` | `#8B7E70` | Tertiary text, dividers |
| `--terra` | `#E07856` | Primary accent — CTAs, links, highlights |
| `--terra-deep` | `#C75A3C` | Hover state, pressed |
| `--amber` | `#D4A055` | Secondary accent — selected states, badges |
| `--rule` | `rgba(245, 239, 230, 0.12)` | Hairlines, dividers |

**Light mode toggle:** YES. Default is dark, but a top-right switcher flips to:
- bg `#F8F4ED`, text `#1A1410`, accent unchanged. Slight warm cast, not pure white.

**Why this palette:** it's the opposite of "blue SaaS." It feels editorial, premium, and *warm* — appropriate for an industry that runs on personal relationships and trust, not dashboards.

---

## 6. Asset Protocol

### Hero video (priority)
- **Concept:** Slow-motion macro of a hand in a black nitrile glove wiping a polished stainless steel counter with a microfiber cloth, leaving a perfect streak-free finish. Soft morning light. Dust motes. Cinematic.
- **Prompt:** "Slow motion close-up of a hand in a black nitrile glove wiping a polished stainless steel counter with a microfiber cloth, leaving a perfect streak-free finish, soft morning light through frosted window, dust motes floating in the air, cinematic, shot on Arri Alexa, 50mm lens, f/1.8 shallow depth of field, hyper-realistic, 8k resolution, premium feel, atmospheric, meditative"
- **Specs:** 1080p (1920×1080), 6 seconds, MP4, muted autoplay, loop
- **Storage:** `marketing/videos/hero_loop.mp4`

### Calculator preview
- **Concept:** A glass-morphism floating card showing the per-user calculator: wage $18.50/hr, overhead 22%, profit 18%, productivity 2500 sqft/hr → 2.4 hrs × $54 = $129.60 per visit. Animated on scroll.
- **Render:** pure CSS / HTML — no image needed. Built inline in the section.

### PDF preview
- **Concept:** A floating "document" card showing a stylized proposal page (cover with logo placeholder, line items table, total). Subtle 3D tilt on hover. Scroll-pinned.
- **Render:** CSS — no image. Inline.

### Section background treatments
- Hero: video.
- All other sections: dark ink with subtle warm gradient overlays (radial, top-right corner, terra 8% → transparent).
- Section dividers: 1px rule (`--rule`).

---

## 7. Motion

- **Scroll reveals:** every section fades in (opacity 0 → 1) and slides up 24px on enter. Triggered at 15% viewport intersection. 600ms ease-out.
- **Hero headline:** split-text animation on first load. Each word: opacity 0 → 1, translateY 16px → 0, staggered 80ms. 800ms.
- **Calculator card:** numbers count up on first reveal (4 → 2.4 → $129.60). 1.2s.
- **CTA hover:** scale 1.02, terra-deep fill, 200ms ease.
- **Section transitions:** none. Page is single continuous scroll.
- **No parallax.** Avoids mobile jank.
- **Reduce motion:** `prefers-reduced-motion: reduce` → all animations disabled.

---

## 8. Tech Strategy

- **Stack:** static HTML5 + modern CSS (custom properties, container queries, grid, subgrid) + minimal vanilla JS (intersection observer, theme toggle, accordion).
- **No build step.** Direct file delivery.
- **No external CSS framework.** Tailwind not used — the design needs custom control and the bundle should stay tiny.
- **No external JS libraries.** ~200 lines of vanilla JS total.
- **Fonts:** Google Fonts via `<link rel="preconnect">` + display=swap.
- **Performance budget:** under 200KB total page weight (excluding video). LCP < 2.5s on 4G.
- **A11y:** semantic HTML, ARIA on accordion + nav, focus-visible rings, color contrast ≥ 4.5:1 (all approved palette colors meet this), keyboard nav.
- **SEO:** semantic headings, meta description, Open Graph + Twitter cards, JSON-LD `SoftwareApplication` schema, canonical URL, sitemap ready (added post-launch).
- **Favicon:** SVG monogram (placeholder T mark, easy to swap).

---

## 9. Page-specific copy

**Eyebrow (above hero):** `private beta · invite only`

**Section 3 — The problem (eyebrow + headline + 3 columns):**
- Eyebrow: `the problem`
- Headline: `You're losing bids to companies with bigger teams.`
- Sub: `Not because they clean better — because they bid faster and look more expensive.`
- Card 1: "You spend 4 hours per bid and the math is fuzzy."
- Card 2: "Your proposal looks like a Google Doc with a logo."
- Card 3: "You forget to follow up and the work goes cold."

**Section 4 — The wedge (split):**
- Eyebrow: `the wedge`
- Headline: `Two things that must be amazing. They are.`
- Left card: "Your numbers, your calculator." Body explains per-user price profile. Animated number preview.
- Right card: "A PDF that closes." Body explains branded proposal. Document mockup.

**Section 5 — How it works:**
- Eyebrow: `how it works`
- Headline: `Three steps. Under fifteen minutes.`
- Step 1: "Tell us about the building." Address, sqft, # rooms, surfaces, frequency. (Residential: bedrooms, bathrooms, add-ons.)
- Step 2: "Tidy does the math." Your price profile → workloading + consumables + price + 18% margin. Adjust on the fly.
- Step 3: "Send the PDF. Track the bid." Branded proposal lands in their inbox. You see when they open it. Stale-bid follow-up auto-fires.

**Section 6 — Features (bento grid):**
- Per-user price profiles (5+ per account)
- Branded PDF proposals
- Bid pipeline (draft → sent → viewed → won/lost)
- CRM (customers + prospects, kanban)
- Invoicing + Stripe payments
- Customer self-service pay-by-link
- Auto follow-up (day 3, 7, 14)
- Mobile-first PWA
- "And we're not done." — V2/v3 tease line.

**Section 7 — Pricing (4 tiers):**
Same as PRODUCT.md §9. Free / Solo $59 / Pro $129 / Business $299. Monthly + annual option. Public.

**Section 8 — Beta recruitment:**
- Eyebrow: `private beta`
- Headline: `Five operators. Free for life.`
- Body: "We're onboarding five cleaning operators to design v1 with us. You get the product free, forever, in exchange for 30 minutes of feedback every other week."
- CTA: "Apply for the beta" → mailto:hello@tidyhq.app (placeholder) or web3 form (Resend + D1) — start with mailto for v1, swap to form post-launch.

**Section 9 — FAQ:**
1. What does the free tier include?
2. Can I bring my data in from CleanGuru / Jobber / a spreadsheet?
3. Do you integrate with QuickBooks?
4. Is there a mobile app?
5. What happens to my data if I cancel?

**Section 10 — Footer:**
- Brand mark (T letterform in Fraunces)
- One line: "Built by [TidySuite]."
- Contact: hello@[TBD].so · GitHub link
- Copyright year

---

## 10. Constraints (non-negotiable)

- ❌ NO blue. NO purple. NO indigo. NO blurple. NO neon.
- ❌ NO placeholder image that 404s.
- ❌ NO low-resolution hero video (< 1080p).
- ❌ NO static poster image over the video.
- ❌ NO external dev server for "preview" — deploys go live only via `website_deploy`.
- ❌ NO the authoring agent monogram (this is a TidySuite product with its own brand).
- ✅ All `<img>` tags: `loading="lazy"` + `onerror="this.style.display='none'"`.
- ✅ Mobile-first. Verified at 375px, 768px, 1280px, 1920px.
- ✅ Reduced motion respected.
- ✅ Keyboard navigable. Visible focus rings.

---

## 11. Out of scope (this landing page)

- Real backend (the beta form will mailto for now)
- Analytics (deferred to post-launch)
- Cookie banner (deferred — no cookies used)
- Multi-language
- Blog / SEO content (separate effort, post-launch)
- A/B testing

---

**End of spec. Next: hero video, then HTML.**
