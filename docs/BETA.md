# BETA.md — Design-Partner Cohort Tracker

> **Status:** in flight · 2026-08-13
> **Author:** Morgan Getkin (AI-assisted; with user)
> **Pairs with:** `PRODUCT.md` §11 (v1 launch gates) · `PRODUCT.md` §13.2 (no-cohort risk) · `A11Y-SWEEP.md` (the audit we run the cohort through)
> **Brand:** TidySuite. TidySuite product.
> **Audience:** Solo dev, future AI coding agents, future maintainers.
> **Distribution:** **INTERNAL** — not for client distribution. Cohort members see a short onboarding form, not this doc.

---

## 0. Why this doc exists

`PRODUCT.md` §11 defines seven success gates for the v1 launch. Six of the seven are **observables, not aspirationals** — they're things we can only know by sitting next to a real operator while they bid real work in Tidy. The codebase can be market-ready; the **product-market fit signal is what we don't have yet**.

§13.2 names this as the #1 risk to v1. The mitigation is *"name this in week 1, hunt for ops aggressively, fall back to a public landing-page waitlist if no private cohort."* This doc is the tracking system that turns the risk into something measurable.

**The test for whether this doc is working:** after the week-13 retrospective, can I point to a row in §3 and say "this person closed a bid using the PDF, and here's the time-on-task"? If yes, this doc did its job. If no, the v1 launch gates are not actually closed.

---

## 1. Recruitment — how we find design partners

**The funnel (locked):**

1. **Personal network first** (highest-trust, fastest onboarding). Cleaning operators you or your direct network know. Friends, family, former colleagues, anyone in commercial janitorial or residential maid service.
2. **Industry network second.** LinkedIn outreach to small-shop owners (1-5 crews) in NJ / NY / PA / CA / TX / FL. Use the agape engagement (`~/clients/agape/`) as a credibility reference (anonymized: "we cut a counseling center from $1,788/yr WordPress hosting to $15/yr Cloudflare Pages"). Operators know operators — one warm intro unlocks five.
3. **Public landing-page waitlist third.** The marketing site already captures beta applications at `https://tidyhq.app/#beta` (real form, posts to `/api/intake/prospect`). Pull from the waitlist if the private network doesn't yield 5 by week 6.

**What we ask of a design partner (the pitch, in writing):**

> You'll use Tidy for 4 weeks to bid real work in your cleaning business. We'll give you early access, an onboarding call, and a direct line to the founder. In return, we ask for ~30 minutes/week of your time — a short screen-share session, a 5-question feedback form, and permission to track (anonymized) how you use the tool. **First 5 partners get the Solo tier free for 12 months** on launch. After that, the standard pricing applies.

**Why "5 partners" specifically:** §11 gate #1 says 5. Anything fewer and the cohort signal is too thin. Anything more and the solo-dev onboarding cost becomes a bottleneck.

**Stop conditions:**

- If we don't have 3 partners by week 6 → activate the public waitlist funnel.
- If we don't have 5 partners by week 10 → either extend the private beta (re-cut §11) or public-launch anyway with the cohort we have (and document the smaller-cohort caveat in the launch post).

---

## 2. Onboarding — the standard flow

Every partner goes through the same onboarding. Same doc, same order, same artifacts. We measure the time-on-task against the §11 gate #4 (median < 20 min from building-info to sent-PDF).

**Pre-onboarding (before the call):**
- Create a Tidy account at `https://tidyhq.app/app?mode=signup&tier=pro` (Pro trial, not Free, so they get full AI drafting + DocuSeal e-sign envelopes during the beta).
- Verify email, set org name (their company name).
- Set a price profile (default values fine — we'll tune together on the call).
- Add at least one customer + one building (real or test).

**The onboarding call (60 min, screen-share):**
1. **0-10 min:** Background. How many bids/month, what does their current bidding flow look like (clipboard? Excel? QuickBooks? other SaaS?), what's the slowest part?
2. **10-25 min:** Walk through their real bid in Tidy. Pick an actual upcoming bid — building they're going to walk next week — and bid it live in the tool. *This is the time-on-task measurement.*
3. **25-40 min:** Walk the PDF proposal. Open the generated PDF, walk every section, point out what would change before they sent it to the customer.
4. **40-55 min:** Open questions. Anything broken, confusing, missing.
5. **55-60 min:** Schedule the first weekly check-in (recurring, 30 min).

**Post-onboarding (after the call):**
- Send a one-page "cheat sheet" with the things they hit on the call (the URLs, the keyboard shortcuts, the specific gotchas).
- Add the partner to §3.
- Log the onboarding date + first-bid attempt data.

---

## 3. Cohort roster — the table

**Format:** one row per partner. Anonymized if you prefer (P1, P2, …), or named if they consent. **Anonymization is the default** — names only with explicit consent. The product is anonymous; the cohort should be too.

| ID | Segment | Recruited via | Onboarded | First bid sent | First bid closed | Bids sent (4wk) | Bids closed (4wk) | Median time-to-sent-PDF | Last NPS | Last check-in | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| P1 | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _recruiting_ |
| P2 | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _recruiting_ |
| P3 | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _recruiting_ |
| P4 | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _recruiting_ |
| P5 | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _—_ | _recruiting_ |

**Status values:** `recruiting` → `onboarding` → `active` → `completed` → `converted` (paying) | `churned` (dropped out, with reason in §4).

**Segment values:** `commercial` (offices/medical/schools) · `residential` (maid service) · `mixed` (both).

**Last NPS values:** integer 0-10. The standard NPS question, asked at the end of each weekly check-in: *"On a scale of 0-10, how likely are you to recommend TidySuite to a fellow cleaning business owner?"*

---

## 4. Per-partner notes — the qualitative log

For each partner, one short subsection. **One paragraph per weekly check-in**, dated. Free-form. Capture: what they did, what broke, what they liked, what they wished for. **The wish-list items feed v1.5 / v2.**

### P1 — _segment_, recruited via _source_, onboarded YYYY-MM-DD

**Week 1 (YYYY-MM-DD):** _notes_

**Week 2 (YYYY-MM-DD):** _notes_

**Week 3 (YYYY-MM-DD):** _notes_

**Week 4 (YYYY-MM-DD):** _notes_

**Wish list (cumulative, deduped):**
- _—_

**Conversion:** _status / date / tier_

---

### P2 — _segment_, recruited via _source_, onboarded YYYY-MM-DD

_… same shape …_

---

## 5. Success gates tracker — the §11 checklist

This is the visible artifact. **Updated weekly.** Each gate has: pass/fail, date observed, evidence link (which row in §3 or which entry in §4).

| Gate | Source | Pass/fail | Date | Evidence |
|---|---|---|---|---|
| 1. 5 design-partner operators signed up by week 12 | §3 | ❌ | _—_ | _0/5 onboarded_ |
| 2. Each has produced ≥ 3 bids inside the tool | §3 (4wk total) | ❌ | _—_ | _0/5 hit the threshold_ |
| 3. Each has closed ≥ 1 bid using the PDF proposal | §3 (first-closed col) | ❌ | _—_ | _0/5 closed a bid_ |
| 4. Median time-from-building-info to sent-PDF < 20 min | §3 (median col) | ❌ | _—_ | _—_ min (sample < 3)_ |
| 5. NPS from beta cohort ≥ 40 | §3 (last-NPS col) | ❌ | _—_ | _—_ (sample < 3)_ |
| 6. No P0 bugs in week-13 retrospective | §6 | ❌ | _—_ | _—_ |
| 7. One paying customer (any tier) by week 14 | §3 (conversion col) | ❌ | _—_ | _0/5 converted_ |

**Computed NPS (Promoters 9-10 minus Detractors 0-6, in %):** _—_ (sample < 3). The standard NPS math. Anything ≥ 40 is "world-class for B2B SaaS in the first 90 days."

**v1 launch decision rule (locked 2026-08-13):** flip the marketing site from "Apply to the private beta" to "Start free" **only when** gates 1-3 + 7 are all pass. Gates 4-6 are stretch goals, not launch blockers (a small cohort + an early NPS of 30 is still a launch signal, not a stop signal — we can iterate post-launch).

---

## 6. Bug log — the P0 / P1 catch

Captured from the weekly check-ins. Each row: date, partner, severity, summary, fix status. Severity per the standard (P0 = data loss / can't-bid / can't-invoice; P1 = degrades the bid flow significantly; P2 = cosmetic / nice-to-have; P3 = nit).

| Date | Partner | Sev | Summary | Fix | Verified |
|---|---|---|---|---|---|
| _—_ | _—_ | _—_ | _—_ | _—_ | _—_ |

**P0 count at week 13:** _—_ (gate #6). If > 0, the launch is delayed by one cycle and a re-test is required before flipping the marketing site.

---

## 7. Weekly cadence — the rhythm

**Mondays:** founder pulls the §3 table, fills in any new data from the prior week, writes a 1-paragraph summary at the top of the doc.

**Tuesdays or Wednesdays (one slot/partner):** 30-min weekly check-in with each active partner. Standard agenda:
- 5 min: what did you bid this week?
- 10 min: any blockers? (Log to §6.)
- 10 min: anything missing? (Log to §4 wish-list.)
- 5 min: NPS question (0-10), log to §3.

**Fridays:** if any new data this week, update §3 and §5. If a P0 dropped, escalate to "today's fix" — the v1.5 backlog otherwise.

**End of week 4 per partner:** mark `completed`. Move to the "completed" sub-list. Run the 4-week retrospective question ("would you pay for this?"). Log to §3 conversion column.

---

## 8. What we DON'T do with the cohort

- **Don't A/B test them.** They're 3-5 people, not 50. Every partner gets the same product, the same onboarding, the same weekly call. Per-person variance dominates the signal.
- **Don't ask them to fill out a long survey.** The 5-question post-call form is the upper limit. Anything more and we lose the weekly cadence.
- **Don't promise features.** If they ask for X and X is in the v2 doc, point to the doc. Don't commit to v2 features based on cohort asks — that's a recipe for over-scoping (cf. §13.1).
- **Don't show them each other's data.** Even anonymized, the cohort should not see the cohort. One-on-one, not group.
- **Don't pay them.** First 5 partners get 12 months of Solo free (gate-incentive), not cash. Cash incentives attract mercenary feedback.

---

## 9. After the cohort — what happens to this doc

**Scenario A (v1 launch proceeds per §5 decision rule):** archive `BETA.md` to `docs/archive/beta-2026-Q3.md`. Open `BETA-V2.md` for the next round (cohort 2, v1.5 features).

**Scenario B (v1 launch delayed):** keep `BETA.md` active. Add a new §10 "What we learned" that informs the v1.5 cut.

**Scenario C (we never get 5 partners, fall back to public waitlist):** keep `BETA.md` but rename to `BETA-WAITLIST.md` and track the public-waitlist funnel instead. The §3 columns change (Recruited-via becomes "waitlist position", "Last NPS" stays). Update §11 to use waitlist-derived gates.

---

## 10. Decisions locked (2026-08-13)

- **Q1: Should the cohort see the bid calculator's "what-if" comparison side-by-side during onboarding, or save that for week 2?** Locked: **week 1, side-by-side.** The what-if comparison IS the wedge that beats CleanGuru's static calculator (per `PRODUCT.md` §1 "Per-user custom bid calculator"). Pushing it to week 2 means a new operator has to learn the data-entry flow first, then unlearn it when the comparison surfaces. Locked 2026-08-13, user sign-off. Apply during the 0-25 min "Walk through their real bid" block of the §2 onboarding call.

- **Q2: Do we record the onboarding calls?** Locked: **yes, with explicit consent.** The 5-question post-call form catches the verbal signal; recording catches the body language, the hesitation on a specific field, the moment the operator looks confused. Re-watching is the single highest-leverage feedback tool for the first 3 partners. Consent captured at the start of each call ("Mind if I record for my own notes? I won't share the recording."). Recording lives on the founder's local drive, not in Tidy's R2. Deleted after 4 weeks.

- **Q3: What do we do if a partner wants to bring in their own customer/prospect data?** Locked: **encourage it, with a delete-my-data path.** Real data is the validation — synthetic test data hides the real friction. Onboarding §2 step 0 mentions this: "Add at least one customer + one building (real or test)." Default to real. The "delete my data" path is a per-customer export + hard-delete that the partner can request at any weekly check-in; the founder commits to a 24-hour SLA on the delete. This respects §8 ("what we don't do") — we don't sell the data, we don't aggregate it, we don't keep it past the cohort.

---

**End of beta-cohort tracker. Next step: fill in P1 in §3, run onboarding, log the first weekly check-in.**
