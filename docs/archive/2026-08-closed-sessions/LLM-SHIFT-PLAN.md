# LLM Shift Plan — Calculator Evolution

> **Status:** v0.9 scope (locked 2026-08-09) + v2 metering revision
> (2026-08-11). **Session closed 2026-08-11 07:30 EDT** — see
> `PRICING-DECISION-LOG.md` §3.1 for the tied-to-bid-count decision
> and the audit trail.
> **Author:** Morgan Getkin (AI-assisted; AI-assisted).
> **Pairs with:** `PRODUCT.md` §4 (v2 AI bid review), §6.3 (free-tier conversion),
> `DESIGN.md` §8 (bidding engine) and the calculator at
> `app/src/lib/bidding/calculator.ts`.

## The problem we're solving

The current bid builder at `app/src/routes/app-bids-new.ts` is **a data-entry form** wrapped around a strong calculator. To get a number, the operator has to:

1. Type a bid title
2. Type a cover subtitle (optional but the field is right there)
3. Pick a price profile from a dropdown
4. Type a visits/month number (`22` for nightly M–F — but the operator has to know that)
5. Pick a customer
6. Pick a building
7. Click "Add area" → type a name → type sqft → pick a task
8. Repeat step 7 for every room
9. **Then** the per-visit total updates on the right

7+ fields of cognitive load before a number appears. The calculator underneath is
robust, fast, well-tested. **The wrapper is the problem.** The user feedback
was direct: *"this feels very much like a data entry site at the beginning.
it's very confusing. how could we simplify the ui/ux for the user? it needs
to feel like Tidy is building everything for the user, not the other way
around."*

The principle: **at every step, Tidy proposes, the user confirms or tweaks.**
The user should never have to *invent* something Tidy could *infer*.

We have the mmx token for LLM calls. We have subscription tiers that can
absorb a bounded amount of LLM cost. We have a calculator that already does
the math correctly. The shape of the fix is a three-level progression — form
defaults first (no LLM), templates second (data, no LLM), LLM as a button
third (opt-in, metered).

The form is the source of truth. The LLM is a faster path to the same form
state, opt-in, not a replacement for the form. See "Why not chat-first?" §
below for the reasoning.

---

## Sequencing

| Level | When | What | LLM? | Schema? | Effort |
|---|---|---|---|---|---|
| **1 — Smart defaults** | v0.9, this week | Defaults + auto-load + hide advanced | No | No | 1-2 days |
| **2 — Building templates** | v0.9 + 1 week, after Level 1 | Building type → pre-filled areas | No | Yes (1 table) | 3-5 days |
| **3 — Draft with AI** | v1.5, after ~50 bids in the system | LLM parses natural language → areas | Yes (mmx) | Maybe (usage metering) | 1-2 weeks |

Each level ships independently. Level 1 is a no-risk form change. Level 2
adds schema. Level 3 adds LLM cost to the operating budget.

---

## Why not chat-first (the user-pushed-back)?

The user proposed *"full send on llm-focus — chat-first interface? their
subscription payment definitely covers the llm calls."* This was considered
and rejected for the v0.9 path. Reasoning, in case we revisit:

1. **Cost math.** 100 active operators × 5 bids/day × 30 days = 15,000
   bids/mo. At 3-5 LLM calls per chat-driven bid × $0.005-0.02/call = $225 -
   $1,500/mo. That eats the entire margin of the Solo tier ($59/mo) per
   operator. The subscription covers *occasional* LLM use, not *every* bid.
2. **Latency tax.** Current form updates the preview in <100ms. Chat
   round-trips are 2-8s. Operators who build 5+ bids/day lose 30-60s/day
   *waiting*. That "feels slow" feeling kills the product.
3. **The "what do I say?" problem.** A new operator on a chat interface
   stares at an empty box. The form's structure *teaches* them how to think
   about a bid; the chat puts the burden of structure on the user.
4. **LLM failure modes.** When the LLM is down or slow (outages, rate
   limits, slow tokens), the chat is unusable. The form is unaffected.
5. **Same UX effect achievable without LLM.** Defaults + templates + auto-
   load areas from building = the same "Tidy builds for you" feeling, with
   no LLM cost, no latency, no failure mode. The LLM is most useful for the
   *complex* case, not the common one.

**The v1.5 escape hatch:** the "Draft with AI" button on the form. The form
remains the source of truth; the LLM is a faster path to the same form state
for the 20% of bids that don't fit the simple flow.

---

## Level 1 — Smart defaults (1-2 days, no schema, no LLM)

### Goal

Drop the cognitive load from 7+ fields to **2 clicks** for the common case:
operator picks a building → Tidy pre-fills everything from data already in
the system → operator sees a number. Tweak if needed. Save.

### UX (what the operator sees)

**Current** (`/app/bids/new`):
```
Bid title:        [_____________________________________]
Cover subtitle:   [_____________________________________]
Price profile:    [ Daytime commercial ▾ ]  Visits/mo: [ 1 ]
Customer:         [ — none — ▾ ]
Building:         [ — none — ▾ ]
Areas:
  [ name ] [ sqft ] [ task ▾ ]
  [ + Add area ]
[ Save as draft ]                 Per visit: $0.00
                                  Monthly:    $0.00
```

**After Level 1** (when a building is picked):
```
Bid title:        [ Tower B — Q3 nightly ]              ← auto-filled from building name
Price profile:    [ Daytime commercial ▾ ]  Visits/mo: [ 22 ]  ← default profile, 22
Customer:         [ Tower Office Group ▾ ]              ← auto-selected from building.customerId
Building:         [ Tower Office Group — 1500 Broadway ▾ ]  ← user picks
─── areas loaded from building: ───
  [ Lobby              ] [  3,000 ] [ lobby    ▾ ]
  [ Open office        ] [ 12,000 ] [ office   ▾ ]
  [ Restrooms          ] [  1,500 ] [ restroom ▾ ]
  [ Break room         ] [    800 ] [ office   ▾ ]
[ Save as draft ]                 Per visit: $312.40
  [ Show advanced ]                Monthly:    $6,872.80
```

The "Show advanced" disclosure collapses: cover subtitle, profile switching,
visits override. The 90% path is building → number.

### Defaults to apply

| Field | Default | Source |
|---|---|---|
| `profileId` | `isDefault` profile | `price_profiles` table |
| `visitsPerMonth` | 22 (nightly M–F) | Static; one-time is a toggle |
| `title` | `"{building.name} — proposal"` | Building name, if picked |
| `coverSubtitle` | Auto-generated, hidden in default view | e.g. "Q3 2026 nightly refresh" |
| `customerId` | `building.customerId` (auto-select) | Building → customer link |
| Areas | All `building.areas[]` pre-populated | `building.areas` table |
| Task per area | `area.task` (already on area) | Existing field |

If no building is picked: show the old form, with `profileId`, `visitsPerMonth`,
and `title` still defaulted.

### Files to change

- `app/src/routes/app-bids-new.ts` — render the new form layout. The
  `renderBidBuilder()` function gets a "compact" mode (advanced collapsed) and
  the area-rows-from-building JS gets a "pre-populate" path.
- `app/src/lib/bidding/calculator.ts` — no changes. The defaults are
  view-side, not calc-side.
- `app/src/lib/page.ts` — small CSS for the `<details>` disclosure + the
  pre-filled visual treatment (slight gold-foil edge on the first run to
  signal "Tidy set this for you, you can edit").

### What to NOT change

- The calculator (`calculator.ts`) — pure function, already correct.
- The bid API (`bids.ts` POST/calculate) — no schema changes.
- The mobile view — keep the same layout, just pre-fill the values.

### Acceptance test

- New operator with a `isDefault` profile, one building with 3 areas, no
  customers: clicks "+ New bid", picks the building, sees 3 area rows + a
  number within 1 second. Total fields filled by the user: 1 (the building
  picker). Total time to number: < 5 seconds.

### Open questions

- **22 visits/mo for the default feels presumptuous.** Should the default be
  1 (one-time) with "Most operators run nightly — switch to 22?" as a
  suggestion? Or always 22 with "Make this a one-time job" as the override?
  My lean: 22, because the success metric in `DESIGN.md` §8 is "median
  time-from-building-info to sent-PDF < 20 minutes" which assumes recurring
  work is the common case. But flag this for user input.

---

## Level 2 — Building templates (3-5 days, +1 schema migration)

### Goal

A new operator with **no data** can produce their first bid in under 60
seconds. The building *type* implies a *layout* implies *areas*. Tidy
proposes the areas, the operator confirms.

### UX (what the operator sees)

**Building form gets a new field:**
```
Building name:  [ Tower B ]
Address:        [ 1500 Broadway, NYC ]
Type:           [ Office ▾ ]    ← NEW
Sqft:           [ 25,000 ]
```

**On bid creation, picking an Office building with no areas shows:**
```
Building:    [ Tower Office Group — 1500 Broadway ▾ ]   (no areas yet)
┌──────────────────────────────────────────────────┐
│ ✦ Use the office template                        │
│   5 areas, sensible defaults, ~3,000 sqft each.  │
│   Edit any cell after — this is just a starting   │
│   point.                                          │
│   [ Use template ]   [ No, I'll enter my own ]   │
└──────────────────────────────────────────────────┘
```

"Use template" → all 5 areas pre-populated (Lobby 3,000, Open Office 12,500,
Restrooms 1,500, Conference 1,500, Break 1,500), task per area set from the
type's defaults, total updates live.

**"Starter estimate" for empty buildings (a Level 2+ v2 polish):**
> "A typical 25,000 sqft office costs $4,200-$5,800/month with your default
> profile. Click to build this bid."

One click → complete bid with a placeholder title. The operator edits from
there.

### Schema

New table: `building_templates`. One row per segment (Office, Medical,
School, Restaurant, Gym, Church, Bank, Co-working, Apartments, Daycare, etc.
— the segments already in `app/fixtures/sample-bids.csv`).

```sql
CREATE TABLE building_templates (
  id            TEXT PRIMARY KEY,
  segment       TEXT NOT NULL UNIQUE,         -- 'office', 'medical', ...
  label         TEXT NOT NULL,                 -- 'Office' / 'Medical-grade' / ...
  description   TEXT,
  -- Array of { name, default_pct_of_sqft, task, sort_order }
  -- where default_pct_of_sqft is the % of building sqft this area
  -- should default to (operator can override per-area).
  area_defaults TEXT NOT NULL,                 -- JSON, e.g. '[{"name":"Lobby","pct":12,"task":"lobby"}, ...]'
  -- Optional: hint text shown on the "Use template" card
  hint          TEXT,
  -- Audit
  created_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
```

Add a `segment` column to `buildings` (nullable, so existing buildings
aren't broken):
```sql
ALTER TABLE buildings ADD COLUMN segment TEXT REFERENCES building_templates(segment);
```

### Files to change / add

- `app/migrations/0011_building_templates.sql` — new migration (the 11th).
- `app/migrations/meta/0011_*.json` — Drizzle migration metadata.
- `app/src/db/schema.ts` — add `buildingTemplates` table + `segment` on
  `buildings`.
- `app/src/routes/building-templates.ts` — admin CRUD (read-only for
  non-admins; seeded data is fine for v1).
- `app/scripts/seed-building-templates.ts` — seeds the 10-11 segments from
  the test CSV + reasonable defaults.
- `app/src/routes/app-buildings.ts` — add the `segment` field to the
  building form.
- `app/src/routes/app-bids-new.ts` — implement the "Use template" prompt
  when a building with no areas is picked. Wire to the template.
- `app/src/routes/app-buildings.ts` — also: when creating a new building
  with a `segment` but no areas, offer to use the template inline.

### Template seed data (initial)

The 11 segments from `app/fixtures/sample-bids.csv` with reasonable area defaults:

| Segment | Areas (default % of sqft) |
|---|---|
| Office | Lobby 12, Open Office 50, Restrooms 6, Conference 6, Break 6, Hallways 20 |
| Medical-grade | Lobby 8, Exam Rooms 35, Restrooms 8, Offices 20, Reception 9, Hallways 20 |
| School | Classrooms 45, Restrooms 8, Cafeteria 12, Gym 12, Hallways 18, Offices 5 |
| Restaurant | Dining 45, Kitchen 20, Restrooms 8, Bar 10, Entry 7, Storage 10 |
| Gym | Workout floor 50, Locker rooms 15, Restrooms 5, Lobby 10, Office 5, Hallways 15 |
| Bank | Lobby 15, Teller 20, Offices 25, Vault 5, Restrooms 5, Hallways 30 |
| Church | Sanctuary 50, Fellowship 20, Restrooms 5, Kitchen 8, Offices 7, Hallways 10 |
| Co-working | Open desks 50, Phone booths 5, Restrooms 8, Kitchen 12, Meeting rooms 15, Hallways 10 |
| Apartments (common) | Hallways 35, Lobby 10, Restrooms 10, Laundry 8, Trash 7, Stairs 30 |
| Daycare | Classrooms 50, Restrooms 8, Play area 25, Kitchen 8, Office 4, Hallways 5 |
| Residential (single) | Bedrooms 35, Bathrooms 10, Kitchen 10, Living 25, Office 5, Hallways 15 |

(Totals > 100 are intentional — some overlap and operators should adjust.
A 25k sqft office is unlikely to be 25k sqft of *only* office, real layouts
include the rest. The operator can edit.)

### Acceptance test

- New operator signs up, clicks "+ New building", types name + sqft, picks
  segment = Office. Building saves with `segment='office'`.
- Operator clicks "+ New bid", picks that building. Sees the "Use the office
  template" prompt. Clicks "Use template". 6 area rows appear, total
  appears, bid saves as draft. Time: < 30 seconds.

### Open questions

- **Should the segment be required on new buildings, or optional?** My lean:
  optional. Operators with existing buildings won't have it set; forcing
  them to backfill is friction. But offer it as a default on the new-
  building form.
- **Multi-template per segment (e.g. "small office" vs "large office")?** v1:
  no, one template per segment. v2 can split. Don't over-engineer.

---

## Level 3 — Draft with AI (1-2 weeks, +LLM cost, +maybe schema)

### Goal

The 20% of bids that don't fit a simple template — irregular layouts, multi-
site, the weird customer requirement — get a "Draft with AI" button on the
bid form. One LLM call parses the operator's natural-language description
into a structured bid. Operator reviews, edits, saves.

### UX (what the operator sees)

On `/app/bids/new`, a new collapsible section between "Areas" and "Save":

```
┌──────────────────────────────────────────────────────┐
│ ✦ Draft with AI                            [beta]    │
│                                                       │
│ Describe the building in plain language.              │
│ Tidy will fill in the areas for you to review.        │
│                                                       │
│ ┌────────────────────────────────────────────────┐   │
│ │ Tower B is a 25k sqft office, 5 floors.        │   │
│ │ Big glass lobby on the ground floor, about     │   │
│ │ 3k sqft. Open office on floors 2-4 (~6k each).  │   │
│ │ Restrooms on every floor (~500 sqft each).     │   │
│ │ One small break room on floor 3.               │   │
│ └────────────────────────────────────────────────┘   │
│ [ Draft the bid → ]   ✦ Uses 1 of 5 AI drafts/mo   │
│                                                       │
│ On click: areas pre-populated, total updates,         │
│ "AI-generated — review carefully" badge on each row.  │
│ Operator can edit any cell.                          │
└──────────────────────────────────────────────────────┘
```

### LLM call (single round-trip)

The prompt is a few-shot example, fed:
- The current bid state (title, profile, building, existing areas)
- The operator's natural-language description
- The price profile's task vocabulary (so the LLM uses real task names)

The response is a JSON array of areas:
```json
{
  "areas": [
    { "name": "Lobby",          "sqft": 3000,  "task": "lobby"    },
    { "name": "Open office 2F", "sqft": 6000,  "task": "office"   },
    { "name": "Open office 3F", "sqft": 6000,  "task": "office"   },
    { "name": "Open office 4F", "sqft": 6000,  "task": "office"   },
    { "name": "Restroom 2F",    "sqft": 500,   "task": "restroom" },
    { "name": "Restroom 3F",    "sqft": 500,   "task": "restroom" },
    { "name": "Restroom 4F",    "sqft": 500,   "task": "restroom" },
    { "name": "Break room 3F",  "sqft": 500,   "task": "office"   }
  ]
}
```

The LLM response is validated against:
- Schema: array of {name, sqft, task}
- Task vocabulary: every `task` must exist in the active profile's
  `productivity` map, or fall back to the profile's default
- Sqft range: each must be > 0 and < 10x the building's total sqft (sanity)

If the LLM response fails validation, the form shows the error and the
operator can either re-prompt or enter areas manually. The form is never
locked.

### Cost analysis (with mmx token, 2026-08-09 rates)

- One LLM call, ~500-token prompt, ~300-token response = ~800 tokens
- At mmx 8B model rate: ~$0.001-0.005 per call (rough estimate, verify at
  build time)
- 1 active operator × 5 AI drafts/mo = ~$0.005-0.025/mo per operator
- 100 active operators × 5 AI drafts/mo = ~$0.50-2.50/mo total

**Negligible** for typical use. The math only breaks if operators use the
button on every bid (which they shouldn't — the form is faster for the
simple case).

### Tier-based metering (v2 — revised 2026-08-11)

The v1.5 metering was per-month: Free=3, Solo=25, Pro=100, Business=∞.
The 2026-08-11 pricing review revised this in two ways:

1. **AI is locked to Pro and Corporate only.** Free, Solo, and
   Business do not have AI drafting. The route layer returns 403
   ("AI not available on this tier") for non-Pro/Corporate orgs.
2. **The cap is the tier's bid count, not a separate monthly AI
   allowance.** Pro = 75 (tied to 75 bids/mo), Corporate = 500
   (tied to 500 bids/mo). The cap IS the bid count.

| Tier | AI drafting | Cap |
|---|---|---|
| Free | — | locked |
| Solo | — | locked |
| Pro | ✓ | 75 (tied to bid count) |
| Business | — | locked |
| Corporate | ✓ | 500 (tied to bid count) |

**Metering is per-form, not per-LLM-call.** One "Draft with AI" click = one
`llm_bid_draft` event, regardless of how many internal LLM round-trips
occur. The lib functions in `app/src/lib/llm.ts` do NOT emit events; the
route layer (`app/src/routes/bids.ts:POST /draft-with-llm`) is the unit
of metering and fires a single `llm_bid_draft` event after all internal
calls complete. The `usage_events` table already supports arbitrary type
strings, so the existing schema works — only the event-emission site
moves. (Locked 2026-08-10: user pushback that the budget should be
per-form / per-item, not per-call. Locked 2026-08-11: cap is the bid
count, not a separate monthly allowance.)

**Why tied-to-bid-count, not "unlimited":** "Unlimited" leaves no cost
lever and invites the failure mode where a heavy user drafts 500 times
in a week. Tying the cap to bid count (which is itself capped) means
the cost scales linearly with the operator's chosen bid volume, and
the marketing claim is honest: "AI draft on every bid" — not "unlimited
AI" (which is a vibe, not a model). The marketing page drops the "AI
drafts / month" row from the comparison table; the cap is implicit in
the bid count.
bids (a 20-area bid shouldn't burn 20× a 1-area bid's worth of budget).
The LLM does more work for complex bids; that's our cost, not theirs.
Per-area was considered and rejected because it would push operators
toward simpler LLM outputs (the wrong direction — we want richer AI
drafts, not shorter ones).

**Multi-call plan (v0.9, locked 2026-08-10):**
- **Call 1 — areas + metadata.** Richer prompt asks for areas, title,
  coverSubtitle, visitsPerMonth. Single JSON response. Fast (~1-2s).
  Always fired when the operator clicks "Draft with AI."
- **Call 2 — optional profile suggestion.** Only if the operator hasn't
  picked a profile AND the description has segment cues. One sentence:
  "Best match: <profile>." Skipped otherwise. ~0.5s.
- Both calls share the same `part=1 / part=2` split-behavior machinery
  already in `lib/llm.ts` (the truncation retry).
- One `llm_bid_draft` event at the end, regardless of how many calls
  fired. The event metadata records `attempts` (1 or 2) and the
  per-call token counts for cost analysis, but the budget counter
  increments by exactly 1.

### Schema (maybe)

If we need metering, add a `type` to the existing `usage_events` enum:
```sql
-- Existing usage_events table already supports arbitrary type strings
-- (it's a TEXT column, not an enum). Just need to standardize the
-- 'llm_bid_draft' string in the meter code.
```

No new table. Just consistent event-type strings.

### Files to change / add

- `app/src/routes/app-bids-new.ts` — add the "Draft with AI" UI section,
  wire the button, handle the response (fill areas, show AI badge per row).
- `app/src/lib/llm.ts` (new) — wrapper around mmx API, single function
  `parseBidDescription(input): Promise<Area[]>`. Handles auth, error
  handling, JSON-mode response validation, retries (1 retry on parse fail).
- `app/src/lib/usage-events.ts` — extend `recordEvent()` to accept the new
  event type.
- `app/wrangler.toml` — add the mmx token as a secret (already in the
  dev workflow; production deploys need `wrangler secret put MMX_API_KEY`).
- `app/src/lib/llm.test.ts` (new) — 8-10 unit tests for prompt formatting,
  response validation, retry behavior. Use a mock mmx client (don't hit
  the API in tests).

### Why not chat (clarified again for Level 3)

Even in v1.5, the AI is a *button*, not a *chat*. Chat implies:
- Multi-turn conversation (more LLM calls, more cost, more latency)
- Open-ended user input (we can't validate it)
- The user invents the prompt (back to the "what do I say?" problem)

A button with a constrained input box is:
- Single LLM call (cheap, fast, predictable)
- Validated input (we know it's a building description, not "what's the
  weather")
- The user is in control (they can edit any cell after)

The button is the right metaphor. The chat is the wrong one for a *form*.

### Open questions

- **Model size.** mmx 8B is fast and cheap. Should we use a larger model
  (70B) for better parsing? Probably not — 8B is good enough for structured
  extraction. Verify in the build.
- **Few-shot examples in the prompt.** Should we include 3-5 example
  building descriptions? Increases prompt size (cost) but improves accuracy.
  Lean: include 2-3 short examples.
- **Caching.** If two operators describe the same building, do we cache the
  LLM response? Probably no for v1.5 — adds complexity, the LLM is fast
  enough. v2 if it becomes a bottleneck.

---

## Migration plan (sequencing across deploys)

| Deploy | PR | What's in it | Risk |
|---|---|---|---|
| **v0.9.0** | "Calculator Level 1 — smart defaults" | Form layout change in `app-bids-new.ts`. No schema. No LLM. | Low — pure UI. |
| **v0.9.1** | "Calculator Level 2 — building templates" | New migration `0011_building_templates.sql`, schema additions, seed script, template UI. | Medium — new schema. Test on staging first. |
| **v0.9.2** | "Calculator Level 2 polish — starter estimate" | The "A typical 25k sqft office costs $X" click-to-build button. | Low — pure UI on top of templates. |
| **v1.5.0** | "Calculator Level 3 — Draft with AI" | `app/src/lib/llm.ts` + the button + metering. Beta flag for first 2 weeks. | Medium — new external dep (mmx), metering. Beta-flag for gradual rollout. |

Each PR is one feature, shipable independently. Land small, land often
(see `app/AGENTS.md` rule #7).

---

## Success metrics

| Level | Metric | Target |
|---|---|---|
| 1 | Median time from `/app/bids/new` to first total | < 5 seconds (was ~30s) |
| 1 | Fields filled by user (default path) | 1 (the building) |
| 2 | First-bid time for a new operator with no data | < 60 seconds |
| 2 | % of bids using a template (vs hand-entered areas) | > 50% |
| 3 | % of "Draft with AI" responses that pass validation | > 90% |
| 3 | Median AI draft time (LLM round-trip) | < 3 seconds |
| 3 | AI drafts / mo / active operator | < 5 (most operators don't need it often) |
| 3 | LLM cost / mo (100 active operators) | < $5 |

The "median time from walk-through to sent PDF" success metric from
`DESIGN.md` §8 should drop from "20 minutes" to "12 minutes" after Level 1,
"8 minutes" after Level 2, "5 minutes" after Level 3.

---

## Anti-goals (what this plan explicitly does NOT do)

- **No chat interface.** The LLM is a button on the form, not a chat.
- **No LLM on every bid.** The form is the default path. The LLM is opt-in
  for the 20% of bids that don't fit the templates.
- **No LLM-generated PDF copy.** v1 keeps the existing email/PDF templates.
  LLM-generated proposal copy is a v2 polish.
- **No AI bid review (yet).** PRODUCT.md §4 lists "AI bid review" as a v2
  feature. We can revisit once we have 50+ bids in the system to learn from.
- **No multi-tenant LLM sharing.** The mmx token is per-deploy. If we go
  multi-tenant in v3, each org gets their own token. Not a v0.9 problem.
- **No LLM cost passed to the customer.** The LLM cost is on TidySuite
  Software. Tier-based metering limits abuse but doesn't charge per-call.

---

## Open questions (carry into the build)

1. **Default visitsPerMonth = 22 vs 1.** My lean: 22 (commercial recurring
   is the common case). User input wanted.
2. **Building segment required vs optional on new buildings.** My lean:
   optional, with a default suggestion.
3. ~~**Tier metering for "Draft with AI" — is this a v1.5 launch or a v2
   launch?**~~ **RESOLVED 2026-08-10:** per-form, not per-call. The
   `llm_bid_draft` event moves to the route layer; the lib is silent.
   See §"Tier-based metering" above.
4. **mmx model choice — 8B vs 70B.** My lean: 8B (fast, cheap, good enough
   for structured extraction). Verify in the build with a small eval set.

---

**Locked 2026-08-09.** Updated 2026-08-10 (per-form metering; multi-call
plan; new fields: title, coverSubtitle, visitsPerMonth). Further updates
need explicit user sign-off + a changelog entry. The user is the source
of truth on the slogan, the level sequencing, and the LLM cost policy.
Don't freelance.
