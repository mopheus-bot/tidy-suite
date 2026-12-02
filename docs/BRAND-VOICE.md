# TidySuite brand voice

> **Status:** v2 — locked 2026-08-10 by user. v1 was for the old
> "Tidy" wordmark (purple monogram, cream "T"); v2 follows the
> rebrand to "TidySuite" (Outfit sans-serif, brand amber, animated
> brush-in). Edit freely in this file; new copy on /trial, /pricing,
> /, /about, /contact, and any future public-facing UI must follow
> the principles below.
> **Pairs with:** `DESIGN.md` (brand tokens, palette, the
> TidySuite wordmark in §5.3) · `PRODUCT.md` (positioning) ·
> `ILLUSTRATION_LANGUAGE.md` (visual).

The voice was captured from existing approved copy: the landing-page
hero + feature blocks, the FAQ answers, and the email subject lines
+ headlines in `app/src/lib/email-templates.ts`. Those are the source
of truth. When in doubt, look there for how a sentence should sound.

---

## Principles (10)

1. **First-name, casual when addressing the user.**
   "No customers yet, Mo?" — not "Dear customer."

2. **Punchy and short.** Sentences carry one idea. Em-dashes do real
   work, not decoration.

3. **Confident, comparison-anchored.** "You're ahead of 90% of
   operators." — not "we're the best."

4. **Sequential, narrative.** "Customers are in. Now for the math." —
   operator's arc, not feature dump.

5. **Specific and concrete.** "5 customers in TidySuite" — not
   "many customers."

6. **Humble about difficulty.** "the math part is the hardest" —
   name what's hard.

7. **Anti-friction.** "Hit a wall?" — assume the operator's stuck,
   not lazy.

8. **Honest about limits.** "Not in v1." "White-glove is reserved
   for Business." No silent deferrals.

9. **Terse, declarative feature names.** "Per-user price profiles."
   "Branded PDFs." No adverbs.

10. **TidySuite is a tool, not a service.** Talk about what the operator
    *does* in TidySuite, not what TidySuite *does* for the operator.

---

## Avoid (the leakage)

These are the categories of things that ended up on the public site
during v0.8/v0.9. They are not allowed.

- **Internal service names:** Resend, HubSpot, Stripe, Apollo, mmx,
  Cloudflare, TIDY_ASSETS, better-auth.
- **Database / code field names:** `usageEvents`, `trialEndsAt`,
  `trialConvertedAt`, `cron`, `webhook`, `endpoint`.
- **Internal jargon:** "the conversion engine", "auto-ping", "deal
  stage", "funnel", "cohort".
- **Implementation details:** "we track X from Y", "the score
  decides", "the API returns JSON".
- **Marketing fluff:** "revolutionary", "leverage", "unlocks",
  "powers", "ecosystem", "seamless", "cutting-edge", "innovative".
- **Weasel words:** "may", "could", "potentially", "help you to"
  (just say "you can").
- **Implementation framing:** "builds the bid", "renders the PDF"
  (use "you send a PDF").
- **Long compound sentences.** Break at 16 words.
- **The team referred to as a noun:** "the TidySuite team", "our
  engineers". Use "we" when appropriate, or name the action.

---

## Vocabulary cheatsheet

| Don't say | Say instead |
|---|---|
| leverage | use |
| utilize | use |
| in order to | to |
| ecosystem | the tools you already use |
| seamless | (delete the word) |
| cutting-edge | (delete) |
| revolutionary | (delete) |
| auto-ping | check in |
| personal note | (a note from us / we reach out) |
| the conversion engine | (delete, or describe the outcome) |
| HubSpot deal stage | (internal — never say) |
| `usageEvents` | (internal — never say) |
| `trialConvertedAt` | (internal — never say) |
| on the platform | in TidySuite |
| TidySuite team | we (when appropriate) or "the team" |
| Resend | (just "email" or "TidySuite") |
| cron / webhook | (never say) |
| unlocked | (just "you get" or "you can") |
| engagement | (delete, or just "use") |
| empower | (delete) |
| robust | (delete) |

---

## Captured lines (the source of truth — keep these handy)

**Headlines (landing page):**
- "From building walk-through to signed proposal in 20 minutes."
- "TidySuite is the bidding engine all cleaning companies actually want."

**Sharp / direct (landing page):**
- "You're losing bids to companies with bigger teams."
- "Not because they clean better — because they bid faster and look
  more expensive."
- "The math is fuzzy."
- "The proposal looks cheap."
- "You forget to follow up."
- "Two things that must be amazing. They are."
- "Real product. Not wireframes."
- "We measure more than the competition, so our bids are more
  accurate and faster to write." *(Tidy Go AR scanner wedge — the
  whole-room scan captures walls, floors, tables, toilets, sinks,
  windows, and every fixture in between, so the bid is built from
  the room itself instead of from the operator's memory. Use as a
  headline on the Tidy Go landing page + a pull-quote in the
  pricing page.)*

**Reframes (landing page):**
- "Lost the bid? It's not over."
- "Every other bid tool treats 'lost' as a graveyard. We treat it
  as a draft."
- "One click reopens a lost bid as a fresh draft — same line items,
  same history, same price profile."

**Declarative features (landing page, no fluff):**
- "Per-user price profiles"
- "Branded PDFs"
- "Bid pipeline"
- "CRM, no bloat"
- "Invoicing + Stripe"
- "Auto follow-up"
- "Mobile-first PWA"
- "And we're not done."

**Anti-marketing (landing page):**
- "Public. Transparent. No 'request a demo' gate."

**FAQ rhythm (landing page, staccato — no prepositions):**
- "No card needed for the trial. Day-7 health check by email.
  Day-12 nudge. Day-14 convert-or-fall-back-to-Free."

**Email subjects + headlines (locked 2026-08-10):**
- "Your first customer is 3 minutes away"
- "The math part is the hardest. We can help."
- "You're ahead of 90% of operators"
- "No customers yet, Mo?"
- "Customers are in. Now for the math."
- "You sent a bid, Mo."
- "Your TidySuite trial — 1 week in"
- "2 days left on your TidySuite trial"
- "Your TidySuite trial ended — here's what you built"

**Helpful footer (email + in-app):**
- "Hit a wall? Send a Concierge ticket — we'll fix it."

---

## Audit checklist for new copy

Before merging any new public-facing copy, run this checklist:

- [ ] No internal service names (Resend / HubSpot / Stripe / Apollo).
- [ ] No database / code field names (`usageEvents`, `trialEndsAt`).
- [ ] No "the conversion engine", "auto-ping", "deal stage", "funnel".
- [ ] No marketing fluff (leverage / unlock / seamless / robust / empower).
- [ ] Every sentence ≤ 16 words. Break long ones.
- [ ] At least one concrete number or fact per paragraph.
- [ ] The CTA verb is one of: add, send, build, try, start, open, get.
      Not: leverage, unlock, empower, discover.
- [ ] TidySuite is a tool: copy talks about what the *operator* does, not
      what TidySuite does for them.
- [ ] If something is deferred, it says so plainly: "Not in v1",
      "v2", "on the way". No silent deferrals.

---

## When in doubt

Read the captured lines section out loud. If your new copy doesn't
sound like one of them, rewrite until it does. The captured lines
are not a starting point — they are the destination.
