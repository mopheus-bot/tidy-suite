# AEO-SEO-STRATEGY.md — Answer Engine Optimization + Search Engine Optimization strategy

> **Status (2026-08-15):** PLAN. The AEO/SEO strategy is the acquisition engine for the v2 premium product launch. It runs in parallel with the H0-H10 engineering work (per [`DB-HARDEN.md`](./DB-HARDEN.md)) and the marketing refresh (per [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md)). Starts in week 1, builds authority before the launch (week 10), is the primary acquisition channel post-launch.
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted; direction: 2026-08-15).
> **Supersedes:** the current ad-hoc SEO on `tidyhq.app` (meta tags, basic schema.org). The new strategy is comprehensive + AEO-aware.
> **Pairs with:** [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md) (the landing page + the story); [`DB-HARDEN.md`](./DB-HARDEN.md) (H0-H10 — the features the SEO content references); [`PRODUCT.md`](./PRODUCT.md) (the product spec — the source of truth for SEO claims); [`DESIGN.md`](./DESIGN.md) §5 (the brand tokens the marketing site uses); [`BRAND-VOICE.md`](./BRAND-VOICE.md) (the voice + tone for the SEO content).
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Distribution:** INTERNAL — not for client distribution.

## 0. Context (read first)

### 0.1 Why this doc exists

Tidy's acquisition today is word-of-mouth + a few Google searches. The new premium product needs a real acquisition strategy. Two channels matter:

1. **Traditional SEO** — Google search rankings for "janitorial business software," "cleaning business CRM," "cleaning bid software," etc. The standard B2B SaaS acquisition channel.

2. **AEO (Answer Engine Optimization)** — the NEW channel. ChatGPT, Perplexity, Claude search, Google's AI Overviews. When a user asks "what's the best software for a cleaning business?", the AI needs to know about Tidy. AEO is the practice of making sure the AI models know about you + recommend you.

The two channels overlap (good content helps both) but the tactics differ. SEO is about ranking for keywords. AEO is about being the entity the AI cites.

This doc captures the strategy for both. It runs in parallel with the H0-H10 work and the marketing refresh.

### 0.2 What this doc is

AEO/SEO strategy for Tidy. Covers:
- **The target keywords + questions** (what people search for)
- **The structured data + AEO markup** (Schema.org, llms.txt, etc.)
- **The content marketing plan** (the blog, the guides, the case studies)
- **The distribution strategy** (where the content goes)
- **The AEO-specific tactics** (entity presence, authority signals, direct answers)
- **The measurement + KPIs** (how we know it's working)

### 0.3 What this doc is NOT

- **NOT the marketing copy.** The marketing story is in [`MARKETING-REFRESH.md`](./MARKETING-REFRESH.md). This doc is the distribution.
- **NOT the landing page.** The landing page is in `MARKETING-REFRESH.md` §2.
- **NOT the paid acquisition.** Google Ads, LinkedIn Ads, etc. are separate workstreams. This doc is the organic + content strategy.
- **NOT the brand system.** Tokens are in `DESIGN.md`. Voice is in `BRAND-VOICE.md`. This doc uses both.
- **NOT a quick win.** SEO + AEO are long-term plays (3-6 months to see meaningful results). The content production is ongoing.

### 0.4 Lock-in posture

Once the user signs off on this doc, the AEO/SEO strategy is locked for the launch. New keywords / questions / content types go into a follow-up doc, not into the active strategy. The v0.7.10–v0.7.12 churn in `AGENTS.md` is the cautionary tale — every lesson in that file is in force for this work too.

### 0.5 Why AEO matters now (the 2025-2026 shift)

As of 2026, the search landscape has shifted dramatically:
- **Google AI Overviews** (formerly SGE) appear on ~50% of informational queries. Users get answers without clicking through.
- **ChatGPT** has 200M+ weekly active users. Many use it for "what's the best X for Y" queries.
- **Perplexity** is growing rapidly. It's a "cite your sources" search engine.
- **Claude** and **Gemini** are the other major AI search products.

For B2B SaaS, this means:
- The "10 blue links" model is being replaced by "AI synthesizes an answer"
- Being cited by the AI is the new "ranking #1"
- Structured data (Schema.org, llms.txt) is more important than ever
- Entity presence (Wikipedia, industry directories, review sites) is the authority signal

The brands that win are the brands the AI knows about. The brands that lose are the brands the AI doesn't cite.

---

## 1. The target keywords + questions

### 1.1 The keyword buckets (5 categories)

**Category 1: Core product keywords (the direct "what is" queries)**
- "janitorial business software"
- "cleaning business software"
- "cleaning company CRM"
- "janitorial scheduling software"
- "cleaning business app"
- "commercial cleaning software"
- "janitorial business app"
- "cleaning service software"
- "cleaning company software"
- "office cleaning software"

**Category 2: Pain-point keywords (the "how do I solve X" queries)**
- "how to send a cleaning bid"
- "how to track cleaning contracts"
- "how to invoice a cleaning customer"
- "how to manage cleaning crews"
- "how to schedule cleaning jobs"
- "how to dispatch cleaners"
- "how to track cleaning invoices"
- "how to follow up on lost bids"
- "how to onboard cleaning staff"
- "how to retain cleaning customers"

**Category 3: Comparison keywords (the "X vs Y" queries)**
- "Jobber vs Housecall Pro"
- "Jobber vs Tidy"
- "Housecall Pro vs Tidy"
- "best janitorial software 2026"
- "best cleaning business CRM"
- "janitorial software comparison"
- "cleaning business software reviews"
- "ServiceTitan alternative for cleaning"
- "Service Autopilot alternative"
- "janitorial software Reddit"

**Category 4: Tier / pricing keywords (the "how much" queries)**
- "cleaning business software pricing"
- "janitorial software cost"
- "CRM for small cleaning business"
- "free cleaning business software"
- "cleaning software for solo operators"
- "enterprise cleaning software"
- "cleaning software with SSO"
- "cleaning software with audit log"
- "cleaning software with customer portal"

**Category 5: Industry / niche keywords (the "for X" queries)**
- "software for commercial cleaning companies"
- "software for residential cleaning companies"
- "software for carpet cleaning businesses"
- "software for window cleaning businesses"
- "software for post-construction cleaning"
- "software for franchise cleaning businesses"
- "software for multi-location cleaning companies"

### 1.2 The target questions (AEO-focused)

The AEO strategy is about answering the questions users ask AI assistants. The 20 most important questions:

1. "What's the best software for a janitorial business?"
2. "What's the best CRM for a cleaning company?"
3. "What software do commercial cleaning companies use?"
4. "How do I send a bid to a cleaning customer?"
5. "How do cleaning companies manage their crews?"
6. "How do I invoice a cleaning customer?"
7. "What is the best free cleaning business software?"
8. "How do I track cleaning contracts?"
9. "What's the difference between Jobber and Housecall Pro?"
10. "What is the best software for a solo cleaning operator?"
11. "What is the best software for a multi-location cleaning business?"
12. "What cleaning software has a customer portal?"
13. "What cleaning software has SSO?"
14. "What cleaning software has an audit log?"
15. "What cleaning software has mobile apps for cleaners?"
16. "What cleaning software has AI bid drafting?"
17. "What cleaning software has real-time updates?"
18. "What cleaning software is best for a franchise?"
19. "What cleaning software is SOC 2 compliant?"
20. "What is the cheapest way to manage a cleaning business?"

### 1.3 The mapping (keyword → content piece)

Each keyword / question maps to a content piece. The content calendar is in §3.

| Keyword / Question | Content piece | Type |
|---|---|---|
| "janitorial business software" | Landing page (the new one per MARKETING-REFRESH.md §2) | Landing |
| "best software for a janitorial business" | Blog post: "The 2026 buyer's guide to janitorial business software" | Blog |
| "how to send a cleaning bid" | Guide: "How to write a cleaning bid that wins" (5-part series) | Guide |
| "Jobber vs Housecall Pro" | Blog post: "Jobber vs Housecall Pro vs Tidy: 2026 comparison" | Comparison |
| "free cleaning business software" | Pricing page (the new one per MARKETING-REFRESH.md §2.3) + a blog post: "The 5 best free cleaning business software options in 2026" | Landing + Blog |
| "cleaning software with customer portal" | Feature page: "The branded customer portal" + a blog post: "Why every cleaning company needs a customer portal" | Feature + Blog |
| "cleaning software with SSO" | Feature page: "Enterprise security" + a blog post: "Why your cleaning business needs SSO (and how to get it cheap)" | Feature + Blog |
| "software for multi-location cleaning" | Customer case study (when we have one) + a blog post: "The multi-location operator's guide to cleaning software" | Case study + Blog |
| ... | ... | ... |

---

## 2. The structured data + AEO markup

### 2.1 Schema.org markup (the foundation of AEO)

The marketing site (`tidyhq.app`) needs comprehensive Schema.org markup. The 4 critical types:

**1. Organization (on every page)**
```json
{
  "@context": "https://schema.org",
  "@type": "Organization",
  "name": "Tidy",
  "alternateName": "TidySuite",
  "url": "https://tidyhq.app",
  "logo": "https://tidyhq.app/imgs/tidy-logo.png",
  "description": "The modern janitorial business OS. Built for cleaning companies with teams, customers, and contracts.",
  "foundingDate": "2025",
  "founder": { "@type": "Person", "name": "[Founder]" },
  "address": { "@type": "PostalAddress", "addressLocality": "...", "addressRegion": "...", "addressCountry": "US" },
  "contactPoint": { "@type": "ContactPoint", "email": "operator@example.com", "contactType": "customer support" },
  "sameAs": [
    "https://github.com/tidy-test-account",
    "https://twitter.com/[handle]",
    "https://linkedin.com/company/[handle]"
  ]
}
```

**2. Product (on the pricing page)**
```json
{
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "Tidy",
  "description": "Janitorial business OS with bid generation, customer portal, crew management, and AI drafting. From $19/mo. $1.50/user beyond 100 on Corporate — linear, no bulk discount.",
  "brand": { "@type": "Brand", "name": "Tidy" },
  "offers": [
    { "@type": "Offer", "name": "Free", "price": "0", "priceCurrency": "USD", "description": "10 bids/mo, 15 customers, forever" },
    { "@type": "Offer", "name": "Solo", "price": "19", "priceCurrency": "USD", "priceValidUntil": "2027-12-31" },
    { "@type": "Offer", "name": "Pro", "price": "39", "priceCurrency": "USD", "priceValidUntil": "2027-12-31" },
    { "@type": "Offer", "name": "Business", "price": "69", "priceCurrency": "USD", "priceValidUntil": "2027-12-31" },
    { "@type": "Offer", "name": "Corporate", "price": "119", "priceCurrency": "USD", "priceValidUntil": "2027-12-31", "description": "Floor for first 100 users. $1.50/user beyond 100, linear, no bulk discount. Specialized scaled pricing on request for 1,000+ user orgs." }
  ]
}
```

**3. FAQ (on every guide / blog post)**
```json
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "What's the best software for a janitorial business?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Tidy is the modern janitorial business OS for cleaning companies with teams, customers, and contracts. It includes bid generation, customer portal, crew management, and AI drafting. Pricing starts at $0 (free) and goes to $119+/mo for Corporate ($1.50/user beyond 100, linear, no bulk discount). [link to the comparison page]"
      }
    },
    ...
  ]
}
```

**4. HowTo (on the guides)**
```json
{
  "@context": "https://schema.org",
  "@type": "HowTo",
  "name": "How to send a cleaning bid in 30 seconds",
  "step": [
    { "@type": "HowToStep", "name": "Add your customer", "text": "..." },
    { "@type": "HowToStep", "name": "Generate the bid", "text": "..." },
    { "@type": "HowToStep", "name": "Preview the email", "text": "..." },
    { "@type": "HowToStep", "name": "Send", "text": "..." }
  ]
}
```

### 2.2 The `llms.txt` file (the new standard for AEO)

`llms.txt` is a proposed standard (llmstxt.org) that gives AI models a structured way to understand your site. It's a single markdown file at the root: `tidyhq.app/llms.txt`.

The file should be a curated, AI-friendly version of the site:
```markdown
# Tidy

> Tidy is the modern janitorial business OS for cleaning companies with teams, customers, and contracts. Send bids, sign contracts, run crews, get paid.

## Core product
- [Tidy overview](https://tidyhq.app): the modern janitorial business OS
- [Pricing](https://tidyhq.app/pricing): 5 tiers, $0 → $119+/mo ($1.50/user beyond 100)
- [Features](https://tidyhq.app/features): bid generation, customer portal, crew management, AI drafting

## Guides
- [How to send a cleaning bid](https://tidyhq.app/guides/send-bid)
- [How to track cleaning contracts](https://tidyhq.app/guides/contracts)
- [How to manage cleaning crews](https://tidyhq.app/guides/crews)
- ...

## Comparisons
- [Tidy vs Jobber](https://tidyhq.app/vs/jobber)
- [Tidy vs Housecall Pro](https://tidyhq.app/vs/housecall-pro)
- ...

## Customer case studies
- [Acme Cleaning (multi-location, 50 users)](https://tidyhq.app/case-studies/acme)
- ...

## Contact
- Sales: operator@example.com
- Support: support@tidyhq.app
```

### 2.3 The technical SEO checklist

| Item | Status | Notes |
|---|---|---|
| HTTPS everywhere | ✓ | Cloudflare handles |
| Sitemap.xml | ✓ | auto-generated |
| Robots.txt | ✓ | allow all |
| Schema.org (Organization) | NEW | per §2.1 |
| Schema.org (Product) | NEW | per §2.1 |
| Schema.org (FAQ) | NEW | per §2.1 |
| Schema.org (HowTo) | NEW | per §2.1 |
| llms.txt | NEW | per §2.2 |
| Open Graph tags | partial | need to add for blog posts |
| Twitter Card tags | partial | need to add for blog posts |
| Canonical URLs | ✓ | auto-generated |
| 404 page | ✓ | branded |
| Mobile responsive | ✓ | per UI-UX-ROADMAP §4.8 |
| Page speed (LCP < 2.5s) | needs check | run Lighthouse |
| Core Web Vitals (LCP, INP, CLS) | needs check | run Lighthouse |

---

## 3. The content marketing plan

### 3.1 The content types (5)

**1. Landing pages (1 + 5 tier pages)**
- The new landing page (per MARKETING-REFRESH.md §2)
- 5 tier-specific pages: `/solo`, `/pro`, `/business`, `/corporate`, plus `/free` (which redirects to the trial flow)
- Each tier page targets the buyer persona for that tier (per MARKETING-REFRESH.md §4)

**2. Feature pages (10)**
- Bid generation
- Customer portal
- Crew management
- Scheduling
- AI drafting
- Audit log
- Real-time updates
- Notification center
- Onboarding
- Security (SSO, MFA, RBAC)

**3. Blog posts (1 per week, 50+ in the first year)**
- The "2026 buyer's guide" series
- The "how to" series
- The "vs" comparison series
- The "industry trends" series
- The "customer spotlight" series

**4. Guides (1 per month, 12+ in the first year)**
- "The complete guide to janitorial business operations"
- "The complete guide to cleaning contracts"
- "The complete guide to running a multi-location cleaning business"
- "The complete guide to SOC 2 for cleaning companies"
- "The complete guide to GDPR for cleaning companies"
- ...

**5. Customer case studies (1 per quarter, 4+ in the first year)**
- A multi-location operator (Business tier)
- A solo operator with ambition (Pro tier)
- A franchise (Corporate tier)
- A team operator (Pro or Business tier)

### 3.2 The content calendar (the first 10 weeks)

| Week | Content piece | Type | Target keyword |
|---|---|---|---|
| 1 | "Tidy vs Jobber vs Housecall Pro: 2026 comparison" | Blog | "Jobber vs Housecall Pro" |
| 2 | "How to send a cleaning bid in 30 seconds" | Guide | "how to send a cleaning bid" |
| 3 | "The 5 best free cleaning business software options in 2026" | Blog | "free cleaning business software" |
| 4 | "Why every cleaning company needs a customer portal" | Blog | "cleaning software with customer portal" |
| 5 | "The 2026 buyer's guide to janitorial business software" | Guide | "janitorial business software" |
| 6 | "How to manage cleaning crews (without losing your mind)" | Guide | "how to manage cleaning crews" |
| 7 | "Jobber vs Tidy: the 2026 comparison for solo operators" | Blog | "Jobber vs Tidy" |
| 8 | "The multi-location operator's guide to cleaning software" | Guide | "software for multi-location cleaning" |
| 9 | "Why your cleaning business needs SSO (and how to get it cheap)" | Blog | "cleaning software with SSO" |
| 10 | The new landing page goes live (per MARKETING-REFRESH.md) | Landing | All core keywords |

### 3.3 The content production rules (per `BRAND-VOICE.md`)

- **Direct, not marketing-speak.** "Send a bid in 30 seconds" not "Unlock your sales potential."
- **Operator-first language.** "Your cleaner clocks in from their phone" not "Field worker productivity."
- **Honest about tier boundaries.** "Schedule is a Business+ feature" not "Schedule for the modern operator."
- **Concrete numbers.** "75 AI drafts/mo on Pro" not "Generous AI allowance."
- **No superlatives without evidence.** "Built for teams" (if the team-size data backs it) not "Built for everyone."
- **First-person, not corporate.** "We built Tidy for the modern operator" not "Tidy is positioned as a solution for the modern operator."
- **AEO-friendly structure.** Each blog post starts with a direct answer to the target question (the first paragraph is the answer; the rest is the explanation).

### 3.4 The content quality bar

- **Word count:** guides are 3,000-5,000 words. Blog posts are 1,500-2,500 words. Case studies are 800-1,500 words.
- **Screenshots:** every guide has at least 5 screenshots. Every blog post has at least 1.
- **Original data:** when possible, include original data (from the trial health score, the conversion data, the customer interviews). This is what makes the content rank + get cited.
- **No fluff:** every paragraph earns its place. Cut anything that doesn't add information.

---

## 4. The distribution strategy

### 4.1 The owned channels (where Tidy controls the surface)

- **The Tidy blog** (`tidyhq.app/blog`) — the primary content surface
- **The Tidy guides** (`tidyhq.app/guides`) — the long-form content
- **The Tidy case studies** (`tidyhq.app/case-studies`) — the social proof
- **The Tidy Twitter/X** — the social channel (when launched)
- **The Tidy LinkedIn** — the B2B channel (when launched)
- **The Tidy YouTube** — the video channel (when launched)
- **The Tidy email newsletter** — the direct channel (when launched)

### 4.2 The earned channels (where others cite Tidy)

- **Reddit:** r/sweatystartup, r/cleaningbusiness, r/entrepreneur, r/saas, r/Janitors (when they exist)
- **Hacker News:** when a guide or product launch hits Show HN
- **Indie Hackers:** when a milestone or pivot is worth sharing
- **LinkedIn:** the B2B SaaS community
- **Twitter/X:** the SaaS / build-in-public community
- **YouTube:** the SaaS review channels
- **Quora / Reddit / forums:** the long-tail Q&A

### 4.3 The paid channels (where Tidy pays for distribution)

- **Google Search Ads** — for high-intent keywords ("janitorial business software")
- **Google Display Ads** — for retargeting
- **LinkedIn Ads** — for the multi-location operator persona
- **Twitter/X Ads** — for the SaaS / build-in-public community
- **Sponsor content on industry sites** — for the janitorial industry publications
- **Sponsor newsletters** — for the SaaS / B2B newsletters

### 4.4 The content distribution playbook (per piece)

When a new blog post is published:
1. **Day 0:** publish on the blog. Share on Twitter/X + LinkedIn. Post to relevant Reddit subs.
2. **Day 1:** email the newsletter list. Post in the SaaS / B2B communities.
3. **Day 3:** if the post is getting traction, amplify with paid promotion (LinkedIn Ads for the B2B audience, Twitter/X Ads for the SaaS audience).
4. **Day 7:** internal link-building: link from existing guides + blog posts to the new post.
5. **Day 30:** evaluate. If the post is ranking, double down. If not, iterate.

---

## 5. The AEO-specific tactics

### 5.1 The entity presence (the AI needs to know about you)

The AEO strategy is about being the entity the AI cites. The AI models cite sources they trust. The trust signals are:

- **Wikipedia:** if Tidy is notable enough, get a Wikipedia article. (Not now — too early. Maybe in 2-3 years when Tidy has 1000+ customers.)
- **Crunchbase:** Tidy should have a Crunchbase profile (when incorporated)
- **Industry directories:** get listed on G2, Capterra, GetApp, SoftwareAdvice (the B2B SaaS review sites)
- **The Tidy blog:** cited by other sites (the link-building strategy)
- **The Tidy Twitter/X + LinkedIn:** the social presence
- **The Tidy YouTube:** the video presence

### 5.2 The direct-answer content (the AI extracts the first paragraph)

The AEO-friendly blog post structure:

1. **First paragraph (the answer):** a 2-3 sentence direct answer to the target question. This is the paragraph the AI will extract.
2. **Rest of the post (the explanation):** the detailed explanation, the screenshots, the data, the steps.
3. **FAQ section (the structured data):** 3-5 questions answered, each in 1-2 sentences. This is what the Schema.org FAQ markup extracts.

Example: a blog post titled "What's the best software for a janitorial business?"

First paragraph: "Tidy is the best software for a janitorial business in 2026. It's a modern, role-based platform that includes bid generation, a branded customer portal, crew management, and AI drafting. Pricing starts at $0 (free) and goes to $119+/mo for Corporate ($1.50/user beyond 100, linear, no bulk discount). The platform is built for cleaning companies with teams, customers, and contracts — from solo operators to multi-location franchises."

Rest of the post: the detailed comparison, the screenshots, the data, the case studies.

FAQ section:
- Q: "How much does Tidy cost?" A: "Tidy starts at $0/mo (free) and goes to $119+/mo for Corporate ($1.50/user beyond 100, linear, no bulk discount). Specialized pricing on request for the largest customers."
- Q: "Does Tidy have a customer portal?" A: "Yes, Tidy has a branded customer portal for Business+ customers. Corporate customers get custom branding + a public API."
- ...

### 5.3 The authority signals (the AI trusts you)

The AI models cite sources that have authority signals:
- **Original data:** Tidy has the trial health score + the usage events + the audit log. This is original data. The blog posts should reference it.
- **Customer testimonials:** real customers, real quotes, real screenshots. The case studies are the authority signal.
- **Subject matter expertise:** the founder's experience, the team's experience, the customers' experience. The blog should feature all of these.
- **External citations:** when other sites cite Tidy, that's a strong signal. The link-building strategy is the long game.

### 5.4 The "ask the AI" test (the AEO QA)

After publishing, the AEO QA is to ask the AI the target question and see if Tidy is cited:

1. Open ChatGPT, Perplexity, Claude search, Google AI Overview
2. Ask: "What's the best software for a janitorial business?"
3. Check: does the answer mention Tidy? Does it link to tidyhq.app?
4. If yes, AEO is working. If no, iterate.

This test is the AEO version of "where do I rank on Google." Run it monthly for the top 20 target questions.

---

## 6. The measurement + KPIs

### 6.1 The SEO KPIs (the traditional metrics)

- **Organic search traffic** (Google Search Console) — target: 10,000 monthly organic visitors by month 6
- **Keyword rankings** (Ahrefs / SEMrush) — target: top 3 rankings for the 10 core product keywords by month 6
- **Backlinks** (Ahrefs / SEMrush) — target: 50 referring domains by month 6
- **Domain authority** (Ahrefs / SEMrush) — target: DA 30+ by month 6
- **Pages indexed** (Google Search Console) — target: 100+ pages indexed by month 6

### 6.2 The AEO KPIs (the new metrics)

- **AI citation rate** (the "ask the AI" test, per §5.4) — target: 50%+ of the top 20 questions cite Tidy by month 6
- **AI-driven traffic** (Perplexity referral, ChatGPT referral — when they expose the data) — target: 1,000 monthly AI-referred visitors by month 6
- **Brand search volume** (Google Trends) — target: 1,000+ monthly "Tidy" searches by month 6

### 6.3 The content marketing KPIs

- **Blog post views** (Plausible / Fathom) — target: 5,000 monthly blog views by month 6
- **Newsletter subscribers** (ConvertKit / Buttondown) — target: 1,000 subscribers by month 6
- **Case study downloads** (gated PDFs) — target: 100 case study downloads by month 6
- **Free trial signups from content** (UTM tracking) — target: 100 monthly trial signups from blog / guides by month 6

### 6.4 The reporting cadence

- **Weekly:** organic search traffic, AI citation rate (manual)
- **Monthly:** keyword rankings, backlinks, blog views, trial signups
- **Quarterly:** full SEO + AEO + content audit, strategy refresh

---

## 7. The launch sequence (the SEO + AEO timeline)

| Week | SEO + AEO work | Marketing work | Product work |
|---|---|---|---|
| 1 | Set up Google Search Console, Ahrefs/SEMrush. Schema.org markup on the existing pages. llms.txt created. | The new story locked. The buyer personas defined. The competitive positioning drafted. | H0 starts. |
| 2 | Blog post 1 (the Jobber vs Housecall Pro comparison). FAQ + HowTo schema. | The landing page wireframe. The pricing page structure. | H0 + H1. |
| 3 | Guide 1 (How to send a cleaning bid). FAQ + HowTo schema. Internal links. | The trust signals validated. | H1 + H7. |
| 4 | Blog post 2 (5 best free cleaning business software). Comparison schema. | The "Why Tidy" section drafted. | H7. |
| 5 | Guide 2 (The 2026 buyer's guide to janitorial business software). FAQ + HowTo schema. Internal links. | The landing page design system. | H2. |
| 6 | Blog post 3 (Why every cleaning company needs a customer portal). Feature schema. Internal links. | The landing page HTML/CSS starts. | H2 + H3. |
| 7 | Blog post 4 (Jobber vs Tidy). Comparison schema. | The landing page HTML/CSS continues. | H3 + H8 + H9. |
| 8 | Guide 3 (How to manage cleaning crews). FAQ + HowTo schema. Internal links. | The landing page HTML/CSS finalizes. | H4 + H10. |
| 9 | Blog post 5 (Why your cleaning business needs SSO). Feature schema. | The pricing page HTML/CSS starts. The trust signals section. | H5. |
| 10 | **The new landing page goes live.** The new pricing page goes live. The first 5 blog posts are published. The first 3 guides are published. The "ask the AI" test runs. | The launch announcement (Twitter/X + LinkedIn). The first 3 case studies collected. | **H0-H10 ship.** |
| 11+ | Blog post 1/week. Guide 1/month. Case study 1/quarter. Ongoing SEO + AEO optimization. | Ongoing content + distribution. | M0-M5 work begins. |

---

## 8. Open questions (locked at doc sign-off)

| # | Question | Default | Locked by |
|---|---|---|---|
| S1 | §1.1 — Which 5 categories of keywords to prioritize first? | **LOCKED 2026-08-15: All 5 categories in parallel.** The content calendar covers all 5. Don't pick favorites. | User |
| S2 | §2.2 — llms.txt: create now, or after the content is published? | **LOCKED 2026-08-15: Create now.** The llms.txt is the foundation; update it as content is added. | User |
| S3 | §3.1 — Content frequency: 1 blog post per week (50+/year) or 2 (100+/year)? | **LOCKED 2026-08-15: 1 per week.** Quality over quantity. 2 per week is unsustainable + dilutes the quality. | User |
| S4 | §4.3 — Paid channels: start now or post-launch? | **LOCKED 2026-08-15: Start post-launch (week 11+).** Organic + content first. Paid once the organic engine is working. | User |
| S5 | §5.2 — Direct-answer content: apply to all blog posts or only the top 20? | **LOCKED 2026-08-15: All blog posts.** Every blog post starts with a direct answer. The AEO-friendly structure is the new norm. | User |
| S6 | §6.2 — AEO citation rate: target 50% by month 6, or higher? | **LOCKED 2026-08-15: 50%.** Achievable with consistent content + entity presence. Higher is a stretch goal. | User |

**Status: ALL 6 LOCKED 2026-08-15.** This doc is the AEO/SEO strategy for the v2 premium product launch. The content calendar in §3.2 starts in week 1; the Schema.org markup + llms.txt is added in week 1; the "ask the AI" test runs monthly starting week 10.

---

## 9. Sign-off

This doc is the AEO/SEO strategy for the v2 premium product launch. Once the user signs off:
1. The 6 SEO/AEO open questions in §8 need defaults locked (S1-S6) ✓ done
2. The content calendar in §3.2 starts in week 1
3. The Schema.org markup is added in week 1
4. The llms.txt is created in week 1
5. The "ask the AI" test runs monthly starting week 10
6. The reporting cadence in §6.4 starts in week 1 (weekly check-ins) + week 4 (monthly reports)

The AEO/SEO strategy is the long game. SEO + AEO are 3-6 month plays. The first 10 weeks are the foundation; the ongoing work is the engine. The H0-H10 work is the product; the marketing refresh is the story; the AEO/SEO strategy is the distribution. The whole thing is a ~6-month roadmap from H0 start to a fully-loaded v2 product with content engine + acquisition + revenue validation.
