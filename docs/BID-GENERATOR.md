# BID-GENERATOR.md — The new bid creation flow

> **Status (2026-08-13):** PR 0 + PR 1 (all sub-slices + 6 polish passes) + PR 1d shipped 2026-08-12. **PR 3 (chat programmatic mode) shipped 2026-08-13** in 8 commits: `5712489` (v1 picker-trigger pattern + rewind action), `f52ae27` (parent cream-section removed — single cream card on the chat), `f0c410e` + `3202027` + `e2415c6` (back-button polish — final state is default `.btn` to the left of `.btn-primary` Skip), `0db47ca` (chat-side log for unexpected segment values), `8ef6495` (DB-level segment enum enforcement via INSERT/UPDATE triggers — migration 0033). **Chooser simplified to a tier-router 2026-08-13, commit 25bc668** (Free → workspace, Paid → chat; "Skip to manual builder" link added in chat page head). Workspace pre-fills from `?from=<bidId>` (`2e78f42`) — chat's notes, numRooms, segment all land in the bid row and pre-fill the workspace. PR 2 (AI-draft) + PR 4 (chat LLM mode) deferred — waiting on LLM/AI work per author direction 2026-08-13.
> **Author:** Morgan Getkin (AI-assisted; AI-assisted)
> **Pairs with:** `NAV-RESTRUCTURE.md` (where this lives in the new URL plan, incl. the Pipeline tab-subnav shape) · `LLM-SHIFT-PLAN.md` (AI metering model) · `PRICING-DECISION-LOG.md` (AI tier gates) · `PRODUCT.md` §1 (the bid is the wedge) · `V2-PLAN.md` M0 (AI bid review is the v2 sibling feature)
> **Brand:** Tidy / TidySuite. Not TidySuite.
> **Audience:** Solo dev, future AI coding agents, future maintainers.
> **Distribution:** **INTERNAL** — not for client distribution.

---

## 0. Context

Tidy's wedge is the bid. Every other feature (CRM, customers, profiles, invoicing) is supporting cast. The bid is the surface where Tidy's value is most felt, AND the surface most exposed to "blank page panic" the first time.

**The current "form":**

Today, new bid = a multi-step form. Pick customer → pick building → pick profile → add line items → save. Five steps, lots of context-switching, validation flow that punishes new users. Operators with 50+ bids/month have memorized the form; operators with 3 bids/month bounce off it. The form optimizes for the power user; it punishes the occasional user.

**The new shape — "Bid Generator":**

The Bid Generator is a **workspace**, not a form. A three-column page that the operator fills in section by section, with **live PDF preview** that updates as they type. Three entry points feed the same workspace:

1. **Build manually** — operator opens the workspace, fills in each section, sees the PDF update live. All tiers.
2. **Build with AI** — operator pastes/types a description (a quote request, a customer email, a paragraph about the job). The LLM drafts the bid. Operator lands in the workspace with everything pre-filled, refines, sends. Pro + Corporate only (per the locked AI tier gate).
3. **Build with guided chat** — a simulated chat asks the operator one question at a time. The operator answers. At the end of the chat, the bid is populated either programmatically (no LLM — deterministic, rule-based) or via LLM. Programmatic = all paid tiers (Solo, Pro, Business, Corporate). LLM = Pro + Corporate only.

All three entry points land in the same workspace. The workspace IS the canonical post-intake surface.

---

## 1. Decisions locked (Q1–Q11)

The original Q1–Q6 (2026-08-11) covered the data model, the three entry points, the workspace layout, the popup pattern, the live PDF preview, and the chat flow. Q7–Q11 (2026-08-12) lock the user's navigation overrides: where the Bid Generator name lives in the app shell, the "All Bids" button, the chooser URL, the v1/v2/v3 chooser UX, and the locked illustration picks.

### Q1: Where does the Bid Generator live in the new URL plan?

**A: `/app/pipeline/bids?new=1` (and `/app/pipeline/bids/ai-draft` for the AI entry, `/app/pipeline/bids/chat` for the chat entry).**

Per `NAV-RESTRUCTURE.md` §2, the canonical bid URL is `/app/pipeline/bids`. The `?new=1` query param opens the new-bid workspace popup/state. The `/app/pipeline/bids/ai-draft` and `/app/pipeline/bids/chat` are separate routes that show the AI-draft and chat intake surfaces, respectively. They all funnel into the same workspace once the bid is built.

The "Bid Generator" name lives in:
- The marketing site (hero on the homepage, dedicated feature page, the public proposal/request-a-quote flow).
- The dashboard CTA: a big purple "+ New Bid" button with a sparkle icon, dropdown of three options (Build manually / Build with AI / Build with chat).
- The bids list page: a "New Bid" button that opens the same dropdown.

### Q2: What are the three entry points?

| Entry point | Surface | Tier gate | LLM? | Result |
|---|---|---|---|---|
| **Build manually** | The workspace (empty state) | All tiers | No | Operator fills in manually, sees live PDF |
| **Build with AI** | `/app/pipeline/bids/ai-draft` (a separate page) | **Pro + Corporate only** | Yes | LLM drafts the bid; operator lands in workspace pre-filled |
| **Build with guided chat** | `/app/pipeline/bids/chat` (a separate page) | Programmatic mode: all paid tiers (Solo, Pro, Business, Corporate). LLM mode: **Pro + Corporate only**. | Either | Chat ends with the bid populated; operator lands in workspace |

**Why "Build with AI" needs its own page:** the AI intake is a different mental model (paste a paragraph, get a draft) than the workspace (fill in fields, see PDF). A separate page makes the affordance clear. It also lets us preload the LLM prompt, show a typing animation, and handle the long-running nature of LLM calls without the workspace's tight feedback loop getting in the way.

**Why the chat needs its own page:** the chat IS a separate UX surface. It can't be a popup on the workspace — the workspace is the destination, the chat is the intake. The chat ends with a redirect to the workspace.

### Q3: How does the workspace differ from the current "new bid" form?

**A: The workspace is a single page with three columns (on wide screens), inline edit everywhere, popups for adds, and a live PDF preview.**

**Layout (wide screens, ≥1200px):**

```
┌──────────────────────┬────────────────────────────┬──────────────────────┐
│ LEFT — Meta          │ CENTER — Build             │ RIGHT — Live PDF     │
│                      │                            │                      │
│ • Bid title          │ • Customer card (with      │ ┌──────────────────┐ │
│ • Visits/month       │   "Add new" or "Select     │ │                  │ │
│ • Cover subtitle     │   from list" affordance)   │ │  [PDF iframe or  │ │
│ • Notes              │                            │ │   rendered card] │ │
│                      │ • Building card (with      │ │                  │ │
│ • Price profile      │   "Add new" or "Select     │ │                  │ │
│   (active rate)      │   from list" affordance)   │ │  Updates live as │ │
│                      │                            │ │  you type.       │ │
│                      │ • Areas (sub-list)         │ │                  │ │
│                      │                            │ │                  │ │
│                      │ • Line items (sub-list,    │ │                  │ │
│                      │   each editable inline)    │ └──────────────────┘ │
│                      │                            │                      │
│ [Save Draft] [Send]  │ [Save Draft] [Send]        │ Total: $X,XXX        │
└──────────────────────┴────────────────────────────┴──────────────────────┘
```

**Layout (narrow screens, <1200px):** stacked vertically. The PDF preview is a collapsible card below the form. No horizontal scroll. **Width constraint: pages must not extend past the screen view horizontally, ever.** (User requirement 2026-08-11.)

**Inline edit everywhere:**
- Bid title, visits/month, cover subtitle, notes → click cell, edit, blur saves.
- Customer name, contact, address → click cell, edit, blur saves. The "Add new" or "Select from list" affordance is a button inside the customer card.
- Building name, address, sqft, numRooms, segment, notes → same pattern.
- Price profile → "Add new" or "Select from list" inside the profile card. The selected profile becomes the "active rate" for this bid.
- Line items → each row is editable inline. Add a line item → row appears with empty fields, click to fill.
- Areas → sub-list inside the building card. Each area is editable inline.

**Popups for adds:**
- "Add new customer" → opens a popup (modal dialog) with the customer fields. Save creates the customer AND selects it for the bid.
- "Add new price profile" → opens a popup. Save creates the profile AND selects it.
- "Add new building" → opens a popup. Save creates the building AND selects it.
- "Select from list" (for any of the above) → opens a popup with a list of existing entities, with search and filter. Pick one → selects it for the bid.
- **"Add new" and "adds to existing records"** (user requirement 2026-08-11): when the user opens the "Add new customer" popup, they can either create a fresh customer OR find an existing one via a tab toggle inside the popup ("New" / "Existing"). This unifies the "I have a new lead" and "I have a customer from last month" flows into one affordance.

### Q4: How does the live PDF preview work?

**A: The PDF is re-rendered on every meaningful change to the bid, with debouncing. The preview lives in an iframe (or a `<canvas>`-rendered card on narrow screens).**

**Mechanics:**

- The PDF is rendered server-side via the existing `pdf.ts` (uses `pdf-lib`). Tidy already has the cover page, line items, terms, and signature line implemented per `PRODUCT.md` §1.
- On the workspace page, the PDF rendering is triggered by a debounced POST to `/api/bids/:id/pdf/preview` (or similar) on every change to the bid's customer, building, profile, areas, or line items. Debounce: 300ms.
- The response is a PDF binary. The iframe sets its `src` to a data URL or a signed R2 URL.
- **Optimization:** the PDF preview can be cached on the server (R2) keyed by a hash of the bid's content. If the content hasn't changed, return the cached PDF. Hash: SHA-256 of the JSON serialization of the bid's content. This makes the live preview cheap — the hash changes infrequently, so the server doesn't actually re-render on every keystroke.

**"Modular insertion" for edge cases (user requirement 2026-08-11):**

The PDF template is modular:
- Cover page: always present. Tied to bid title, visits/month, cover subtitle, customer name.
- Building section: present if a building is selected.
- Areas section: present if there are areas. Each area is a sub-block.
- Line items section: always present. Line items are grouped by area if areas exist, or flat if not.
- Price summary: always present. Subtotal, profit, total.
- Terms: present if the operator has terms set on the price profile.
- Signature line: always present.

Each module is independent. A bid with no building gets a bid with no building section. A bid with no areas gets a flat line items list. The PDF renderer gracefully handles missing modules. This is mostly already in `pdf.ts` per the v1 implementation; the Bid Generator spec is the explicit "yes, do it this way" lock.

### Q5: How does the chat-based intake work?

**A: A simulated chat that asks the operator one question at a time, saves each answer to the in-progress bid, and at the end populates the workspace.**

**Two modes:**

- **Programmatic mode** (no LLM, deterministic): the chat asks the same questions every time, in the same order. Each question has a known set of answer types (text, number, select, multi-select). The chat UI is a sequence of cards, each one a question + answer input. On submit, the answer is saved to the bid. At the end, the workspace opens with the bid populated from the chat answers.
  - **Tier gate:** all paid tiers (Solo, Pro, Business, Corporate).
  - **Why it's cheaper than LLM:** no token cost, deterministic, fast. Good for the "I want guidance but not AI" tier.
  - **Why it's also higher quality:** the questions are designed to extract the data the calculator needs. LLM extraction has errors; programmatic doesn't.

- **LLM mode** (uses the LLM to interpret answers and ask follow-ups): the chat asks open-ended questions, the operator answers in free text, the LLM interprets and asks follow-ups as needed. At the end, the LLM populates the bid fields from the conversation.
  - **Tier gate:** Pro + Corporate only (per the locked AI tier gate in `PRICING-DECISION-LOG.md` §3.1).
  - **Why it's better for new users:** the LLM can ask "tell me about the building" and interpret "we have a 3-story office, 5000 sqft, weekly cleaning" into structured data. Programmatic would have to ask three separate questions.
  - **Why it's more expensive:** LLM cost per chat. Per `LLM-SHIFT-PLAN.md`, $0.10 per LLM call, gated to bid count for the AI tier.

**The chat flow (programmatic, locked order):**

1. "What's the bid for?" (text — bid title)
2. "Who is the customer?" (popup: add new OR select from list)
3. "Where's the building?" (popup: add new OR select from list)
4. "How big is it?" (sqft, number)
5. "How many rooms?" (numRooms, number)
6. "What kind of cleaning?" (segment: commercial / residential — radio cards)
7. "How often?" (visits/month, number OR frequency dropdown)
8. "Which price profile?" (popup: add new OR select from list)
9. "Any add-on services?" (multi-select from a catalog)
10. "Anything else?" (notes, text)
11. "Review the bid" → opens the workspace with everything pre-filled.

Each step's answer saves to the bid. If the operator closes the chat mid-way, the partial bid is saved as a draft. Next time they open "Build with guided chat", they resume from where they left off.

**The LLM chat** has the same shape but with LLM-interpreted open-ended questions. Same end state: workspace pre-filled.

**Chat picker questions (customer / building / profile) — v1 picker-trigger pattern (locked 2026-08-13):** the chat's three select-kind questions (steps 2, 3, 8) use the same picker UI as the v1 workspace at `app-bid-workspace.ts:935-1000`. A `<button class="picker-trigger">` shows "— pick a X —" placeholder (monospace, 13px, gray) until picked, then the entity's name (15px, semibold) + a small detail line (address / sqft · customer / "default profile"). A `›` chevron on the right (single CSS `::after` character, not an SVG background — that was the bug in the v3 page that tiled wrong). A separate `+ New` button next to the trigger opens the quick-create dialog. The picked id lives in a hidden input that the form submit reads. This matches the v1 workspace so the operator sees the same picker everywhere.

**Chat rewind action (locked 2026-08-13):** the chat's Back button POSTs `{action:"rewind"}` to `/api/bids/chat/step`. The API decrements `currentStep` without validation, keeps all answers, and the page reloads with the previous question's saved answer pre-filled. This lets the operator walk back through the chat to fix a typo without losing progress. The picker state (data-picked, trigger label, detail) is preserved on re-render because the saved answer is in `chat_sessions.answersJson`.

### Q6: How are the three entry points discoverable?

**A: One entry point per tier, plus an "Use AI to draft" link for Pro+ — the chooser is a thin tier-router, not a 3-card page (locked 2026-08-13).**

The previous 3-card chooser (v1 manual / v2 AI / v3 chat) was simplified: one default path per tier means the operator never has to pick. The `/app/pipeline/bids/generator` URL is now a tier-router that 302s:

- **Free** → `/app/pipeline/bids/workspace` (manual builder, all tiers)
- **Paid (Solo+)** → `/app/pipeline/bids/chat` (guided chat, the default for paid)

The "All Bids" header, dashboard "+ New Bid" button, and kanban action bar all still point at the chooser URL, so no call-site updates were needed — the 302 handles the routing.

**Why the chat is the default for paid:** the chat's Review step creates a bid and redirects to the same `/app/pipeline/bids/workspace?from=<bidId>` with the fields pre-filled, so both paths land on the same destination. The chat is just a guided entry into the manual builder. Paid users who prefer the raw workspace can use the "Skip to manual builder →" link in the chat's page head.

**The "Use AI to draft" option** is reachable as a small text link from the workspace's left column (Pro+ only) or directly at `/app/pipeline/bids/ai-draft`. Free users see it as an "Upgrade to Pro to use AI drafting" link.

**Tier-gating summary (locked 2026-08-13):**
- Manual builder (`/app/pipeline/bids/workspace`): all tiers (Free+). No gate.
- Guided chat (`/app/pipeline/bids/chat`): Solo+ (gated to Free; upsell). Skip-to-manual link visible to all on the chat (only paid reach the chat anyway).
- AI draft (`/app/pipeline/bids/ai-draft`): Pro+ (gated to Free + Solo; upsell).

---

## 2. Data model

**No new tables needed for the Bid Generator.** The bid data model already supports the workspace:

- `bids` — title, visitsPerMonth, coverSubtitle, **notes (migration 0031, 2026-08-13)**, **numRooms (migration 0032, 2026-08-13)**, **segment (migration 0032, 2026-08-13)**, status, totalCents.
- `bidLineItems` — description, task, sqft, hoursX100, rateCentsPerHour, totalCents, sortOrder.
- `bidAreas` (or `areas` with `bidId` FK) — name, sqft, surface, task, notes.
- `customers` — name, address, contactName, contactEmail, contactPhone, notes.
- `buildings` — name, address, sqft, numRooms, segment, notes.
- `priceProfiles` — name, wagePerHourCents, overheadPct, profitPct, productivity JSON, consumablesPerSqftCents.

**Chat-captured fields (locked 2026-08-13, migrations 0031 + 0032):**

The chat captures three fields into the `bids` row at Review time, so the workspace can pre-fill them via `?from=<bidId>`:

- `bids.notes` (text, nullable) — the chat's "Anything else?" answer (step 10). Goes to the workspace's "Notes (internal)" textarea, NOT into `coverSubtitle` (the cover is customer-facing). Migration 0031.
- `bids.numRooms` (integer, nullable) — the chat's "How many rooms?" answer (step 5). Bid-level (not building-level) — the chat's intent is to set the bid's scope, even if a building is picked. Migration 0032.
- `bids.segment` (text, nullable, enum `'commercial' | 'residential'`) — the chat's "What kind of cleaning?" answer (step 6). Bid-level. Migration 0032.
- `bids.coverSubtitle` — the chat's add-on labels as plain text: `"Add-ons: Window cleaning, Carpet."` (NOT the notes). Pre-fills the workspace's "Cover subtitle" input.

**Segment enum enforcement (locked 2026-08-13, migration 0033):**

Defense-in-depth on `bids.segment`. Three layers:

1. **Chat UI** — the segment question (step 6) is a radio pair, only two values, no text input. The form can't submit anything else.
2. **Chat API (application layer)** — `commitChatToBid` validates `answers.segment` against the enum and logs a `console.warn` if a non-matching value is seen (with `bidId`, `orgId`, raw value, JS type). Coerces to `null` on bad input so the workspace's segment radio lands in "no selection" state. Catches the case where the front-end validation is bypassed (direct API call, future refactor, prompt-injection).
3. **DB layer** — migration 0033 installs two BEFORE TRIGGERS (`bids_segment_check_insert` + `bids_segment_check_update`) that abort any INSERT or UPDATE with a segment value outside `{'commercial', 'residential'}` with a `SQLITE_CONSTRAINT_TRIGGER` error. NULL is allowed.

Why a TRIGGER and not a literal CHECK: SQLite doesn't support adding a CHECK to an existing column without a full table rebuild (which would re-coordinate FK references in `bid_line_items` / `bid_attachments` / `bid_followups` + recreate 2 indexes). A TRIGGER gives the same write-rejection guarantee with much less risk on a production table. To upgrade to a literal CHECK later: rebuild the bids table with the CHECK in the CREATE, then drop both triggers. Detailed recipe in `app/migrations/0033_bids_segment_check_triggers.sql`.

**New fields on `bids` (deferred — for the AI entry point):**

- `bids.intakeMode` — `'manual' | 'ai' | 'chat_programmatic' | 'chat_llm'` — which entry point created this bid. Defaults to `manual`. Analytics only.
- `bids.intakeChatJson` — JSON blob of the chat answers, if intakeMode is `chat_*`. Lets us rehydrate the chat for resume / analytics.
- `bids.intakeAiPrompt` — the prompt that was sent to the LLM, if intakeMode is `ai` or `chat_llm`. For re-generation.

**New fields on `customers`, `buildings`, `priceProfiles`:**

- (none — these are existing entities, no schema changes needed for "add new via popup.")

**New table — `aiDrafts` (for caching the AI-generated bid draft):**

```ts
CREATE TABLE ai_drafts (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  user_id         TEXT NOT NULL,
  input_prompt    TEXT NOT NULL,        // the operator's input
  draft_json      TEXT NOT NULL,        // the LLM's structured output
  status          TEXT NOT NULL DEFAULT 'pending',  // pending | accepted | discarded
  bid_id          TEXT,                 // the bid that was created from this draft (if accepted)
  created_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  accepted_at     INTEGER,
  discarded_at    INTEGER
);
```

The AI draft is cached so the operator can come back to it. Status: `pending` until they accept (creates a bid) or discard. If they accept, the bid is created from the draft JSON, and `bid_id` is set. If they discard, the draft is gone but the row stays for analytics.

---

## 3. API surface

### New endpoints (Bid Generator)

| Method | Path | Purpose | Tier |
|---|---|---|---|
| GET | `/app/pipeline/bids?new=1` | The workspace (manual entry). | All |
| GET | `/app/pipeline/bids/ai-draft` | The AI-draft page (paste prompt, get draft). | Pro+ |
| GET | `/app/pipeline/bids/chat` | The guided chat page. | Paid |
| POST | `/api/bids/ai-draft` | Submit a prompt, get a draft. Returns the `aiDrafts` row. | Pro+ |
| POST | `/api/bids/ai-draft/:id/accept` | Accept the draft → creates a bid from it. | Pro+ |
| DELETE | `/api/bids/ai-draft/:id` | Discard the draft. | Pro+ |
| POST | `/api/bids/chat/start` | Start a chat session. Returns a `chatSessionId`. | Paid |
| POST | `/api/bids/chat/:id/answer` | Submit an answer to the current question. Returns the next question (or "done" + draft). | Paid |
| GET | `/api/bids/chat/:id` | Resume a chat session. | Paid |
| POST | `/api/bids/pdf/preview` | **Stateless PDF preview** for the workspace. Takes the form fields as JSON, returns the PDF binary. R2-cached by SHA-256 of the canonical input. | All |

### Existing endpoints (reused, no change)

- `POST /api/bids` — create a bid (used by the workspace's "Save Draft" and by the AI-draft "Accept" path).
- `PATCH /api/bids/:id` — update a bid (used by the workspace's inline edits).
- `GET /api/bids/:id` — get a bid (used by the workspace's load).
- `GET /api/customers`, `POST /api/customers`, `PATCH /api/customers/:id` — used by the customer popup.
- `GET /api/buildings`, `POST /api/buildings`, `PATCH /api/buildings/:id` — used by the building popup.
- `GET /api/profiles`, `POST /api/profiles`, `PATCH /api/profiles/:id` — used by the price profile popup.
- `GET /api/bids/:id/pdf` — full PDF generation (used by the share link, separate from the preview).

### Usage events (LLM metering)

Per `LLM-SHIFT-PLAN.md` §"Tier-based metering", each AI call fires a `usageEvents` row:

- `type: 'llm_draft'` — fired on `POST /api/bids/ai-draft` and on every LLM-mode chat answer.
- `metadata: { bidId, intakeMode, promptTokens, completionTokens, model }` — for analytics and cost tracking.

Per `PRICING-DECISION-LOG.md` §3.1, AI drafting is gated to Pro + Corporate. The route layer checks `org.tier` and returns 403 with an upsell message for Free/Solo/Business.

---

## 4. Page list

| Route | What it is | Tier |
|---|---|---|
| `/app/pipeline/bids/generator` | **The chooser** (PR 0, shipped 2026-08-12). Three cream cards (v1 manual / v2 AI / v3 chat) with hero illustrations + tier badges. v1 lands on the workspace, v2/v3 on the AI / chat pages. | All (gated cards stay visible with "Upgrade to <tier>" CTAs) |
| `/app/pipeline/bids?new=1` | The workspace (manual entry). Three-column layout. Live PDF preview. | All |
| `/app/pipeline/bids/ai-draft` | The AI-draft page. Text input + generate button. Loading state. Result preview. Accept / Discard / Refine. | Pro+ |
| `/app/pipeline/bids/chat` | The chat page. Question + answer cards. On finish → redirect to workspace. | Paid (programmatic); Pro+ (LLM) |

**Popups (within the workspace):**

- "Add new customer" popup
- "Select from list" customer popup (tabbed: New / Existing)
- "Add new building" popup (with the parent customer pre-filled)
- "Select from list" building popup
- "Add new price profile" popup
- "Select from list" price profile popup
- "Add line item" inline row (not a popup — just an inline editor)
- "Add area" inline row

---

## 5. Width constraint (user requirement 2026-08-11)

**Pages must not extend past the screen view horizontally, ever.**

**Implementation:**

- The workspace uses a CSS grid that responds to viewport width.
- **Wide (≥1200px):** 3 columns. Form sections left (320px), build center (1fr), PDF preview right (400px).
- **Medium (768–1199px):** 2 columns. Form sections left, build center. PDF preview collapses into a sticky bottom card that's toggleable.
- **Narrow (<768px):** 1 column. Stacked vertically. PDF preview is a collapsible card below the form.
- **No horizontal scroll. No fixed widths that overflow. The grid uses `minmax(0, 1fr)` to allow columns to shrink.**

**PDF preview specifics:**

- The PDF iframe is `width: 100%`, `height: 600px` on wide screens.
- On medium screens, the PDF preview is a `<details>` element, collapsed by default. Click to expand.
- On narrow screens, same — collapsible `<details>`, full width, height 400px.
- The PDF is rendered as a fixed-aspect-ratio image (the PDF page) inside the iframe, scaled to fit.

**Form sections:**

- Each form section (Customer card, Building card, etc.) is a cream card with a max-width of 100% of its grid cell. No fixed pixel widths.
- Inputs are `width: 100%` of the card. Long content (notes, descriptions) wraps.
- The bid title input is a single line, but the input itself can shrink.

**Test:** every page renders without horizontal scrollbar at viewport widths 320px, 768px, 1024px, 1440px. Locked in CSS tests.

---

## 6. Tier gates (cross-references)

| Entry point | Free | Solo | Pro | Business | Corporate |
|---|---|---|---|---|---|
| Build manually (workspace) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Build with AI (LLM draft) | — (upsell) | — (upsell) | ✓ | — (upsell) | ✓ |
| Build with chat — programmatic | — | ✓ | ✓ | ✓ | ✓ |
| Build with chat — LLM | — | — (upsell) | ✓ | — (upsell) | ✓ |
| Live PDF preview | ✓ | ✓ | ✓ | ✓ | ✓ |

**Per `PRICING-DECISION-LOG.md` §3.1:** AI drafting is locked to Pro and Corporate. The route layer checks `org.tier` and returns 403 with an upsell message for Free/Solo/Business.

**Per `LLM-SHIFT-PLAN.md`:** AI calls are metered via `usageEvents.llm_draft` rows. Pro = 75 drafts/mo (tied to bid count). Corporate = 500 drafts/mo (tied to bid count).

---

## 7. Modular insertion (PDF edge cases)

**The PDF template is modular.** Each module is independent and conditionally rendered. The Bid Generator spec is the explicit "yes, do it this way" lock; the existing `pdf.ts` already follows this pattern in v1.

| Module | When present | Renders |
|---|---|---|
| Cover page | Always | Bid title, visits/month, cover subtitle, customer name, operator logo, brand mark |
| Building section | If a building is selected | Building name, address, sqft, numRooms, surface notes |
| Areas section | If there are areas | Sub-block per area: name, sqft, surface, task, notes |
| Line items section | Always | Flat list if no areas, grouped by area if areas exist |
| Price summary | Always | Subtotal, profit, total, per-visit |
| Terms | If the price profile has terms | The terms text |
| Signature line | Always | "Signature: ____________ Date: __________" |

**Edge cases handled:**

- Bid with no building → no building section. Cover still shows customer name.
- Bid with no areas → flat line items list. No area grouping.
- Bid with no line items → "Add line items" prompt on the PDF (or just skip the section).
- Bid with terms on the profile but no terms on the bid → use the profile's terms.
- Bid PDF for a Free-tier bid (print-and-sign) → signature line is "Print and sign on paper" with a different visual treatment.

**Implementation note:** the PDF renderer takes a JSON serialization of the bid's content and conditionally includes each module based on the data. Adding a new module is additive; the existing modules don't need to change.

---

## 8. Build order

The Bid Generator is a **5-step workstream** (PR 0 + PR 1–4) that runs in parallel with M3 (scheduling + timekeeping). PR 0 (the nav + chooser) shipped 2026-08-12; PR 1 (the workspace shell) is the next deliverable. PR 2–4 follow.

### PR 0 — Nav + chooser (SHIPPED 2026-08-12)

- "Bids" item in the Pipeline tab-subnav renamed to **"Bid Generator"** and repointed to `/app/pipeline/bids/generator` (the new chooser). The other sub-nav items (Pipeline / Customers / Prospects / Profiles / Lost) are unchanged.
- `app-bids-pipeline.ts` "List view" button renamed to **"All Bids"** and repointed to `/app/pipeline/bids`. The bids list is now reachable only via the "All Bids" button on the Pipeline page (not via the tab-subnav).
- The Pipeline page's `+ New bid` action button repointed to the chooser.
- New route `/app/pipeline/bids/generator` (the chooser) — three cream cards with hero illustrations, tier badges, and CTA buttons. Per `ILLUSTRATION_LANGUAGE.md`, the picks are:
  - v1 (manual) → paper (bid proposal with hand filling in, "in progress" arc)
  - v2 (AI) → premium (cream card with "✨ AI drafted" eyebrow, pre-populated line items, gold underlines)
  - v3 (chat) → paper (chat Q&A log on a cream document, alternating purple/cream bubbles)
- Tier-gated: v1 = all, v2 = Pro+Corporate, v3 = Solo+. Gated cards stay visible with a purple "Upgrade to <tier>" pill instead of the amber primary button.
- The chooser uses the brand-voice rules: ≤16-word sentences, operator-centric, no implementation leakage, no weasel words. See §9a for the locked copy.
- The new chooser page also renders the shared `PIPELINE_SUBNAV` (per `NAV-RESTRUCTURE.md` §6 update 2026-08-12) so the tab-subnav is the same on every Pipeline page.
- `PIPELINE_SUBNAV_ITEMS` extracted to `app/src/lib/page.ts` as the single source of truth. The "Bid Generator" item uses `matchesPrefix: '/app/pipeline/bids'` so it's active on both the chooser (`/app/pipeline/bids/generator`) and the bids list (`/app/pipeline/bids`). See `NAV-RESTRUCTURE.md` §6 for the matching logic.
- A polish pass (2026-08-12) updated ~40 broken hrefs across 9 source files from the legacy `/app/bids/*` / `/app/customers/*` / `/app/prospects/*` / `/app/profiles/*` / `/app/lost-bids/*` / `/app/buildings/*` / `/app/money/*` / `/app/invoices/*` paths to the new `/app/pipeline/*` and `/app/outbound/*` paths. The 301 redirect handlers in `src/index.ts` stay in place for backwards compat.

### PR 1 — The workspace shell (manual entry)

- New route: `/app/pipeline/bids?new=1` (no separate URL — query-param state on the existing bids list page). The current `app-bids-new.ts` (the old 5-step form at `/app/pipeline/bids/new`) gets refactored into the new workspace shell.
- Three-column layout with the width-constraint CSS.
- Inline edit on every property.
- Popups for "Add new customer / building / price profile" with the "Add new" / "Select from list" tab toggle.
- Live PDF preview via the debounced `/api/bids/:id/pdf/preview` endpoint. R2 cache by content hash.
- "Save Draft" and "Send" buttons.
- No AI. No chat. Pure manual entry. All tiers.

**PR 1 — The workspace shell (manual entry). SHIPPED 2026-08-12.** Sub-sliced into:

| Sub-slice | Scope | Status |
|---|---|---|
| **PR 1a** | Three-column layout + new-bid flow + form fields | Shipped 2026-08-12 |
| **PR 1b** | Pickers for customer/building/profile (New/Existing tabs) + inline edit | Shipped 2026-08-12 |
| **PR 1b.2** | Picker popups + areas editor | Shipped 2026-08-12 |
| **PR 1c** | Live PDF preview (`/api/bids/pdf/preview`, R2 cache by content hash) | Shipped 2026-08-12 |
| **PR 1d** | Auto-save on first render (`/api/bids/draft-from-preview`) | Shipped 2026-08-12 |
| **Polish v1** | One big cream card, Recurring toggle, mono labels, "✓ saved" pulse | Shipped 2026-08-12 |
| **Polish v2** | 4 cream cards in main column, inline "+ New" popups, profile picker pattern | Shipped 2026-08-12 |
| **Polish v3** | Collapsed 4 cards back to ONE big card. Fixed Pick button (missing data-action), quick-create dialog inputs (dark-on-dark), picker h3 (invisible). PDF frame bumped to 1000px. | Shipped 2026-08-12 |
| **Polish v4** | Nested cream cards (outer `cream-section` + form `cream-card` + PDF `cream-card-sm` + nested `cream-card-sm` for bid header). Picker trigger on the field itself. Dialog buttons beefed up. | Shipped 2026-08-12 |
| **Polish v5** | Save as draft + popup buttons + glow reduction | Shipped 2026-08-12 |
| **Polish v6** | PDF gate (preview shows on first render), multi-line textareas, area-row cluster | Shipped 2026-08-12 |

**Key recipes captured (cross-project):** "always test picker buttons in a real browser, not headless Playwright" (the dead Pick button from v3 was invisible to curl/Playwright), "data-attribute pattern for global click handlers requires EVERY generated button to set the action attribute" (the bug was missing `data-action="pick-building/customer/profile"` on dynamically-generated Pick buttons), "CSS specificity gymnastics — match or exceed the global rule's specificity" (v6 polish lesson). These are the three cross-agent machine-wide rules that survived into the memory file.

**Full per-slice diff history** (the ~700 lines of "what changed" detail between the sub-slice table above and the next `### PR` header) is archived in [`archive/2026-08-closed-sessions/BID-GENERATOR-pr1-polish-history.md`](./archive/2026-08-closed-sessions/BID-GENERATOR-pr1-polish-history.md) for archaeology. The current spec lives in the questions + decisions locked below; the polish history is git history, not active reference.

### PR 3 — The chat entry point (programmatic mode)

- **SHIPPED 2026-08-13** in 8 commits. Final state:
  - `5712489` — the core: v1 picker-trigger pattern (matches workspace) + rewind action (Back button decrements `currentStep` without losing answers). 11-question sequence, programmatic mode, deterministic, no LLM.
  - `f52ae27` — parent `cream-section` wrapper removed. The chat's single element is the `cream-card bid-chat-card` (centered via `max-width: 640px; margin: 0 auto`).
  - `f0c410e` + `3202027` + `e2415c6` — page-head actions polish. Final state: `<a class="btn">← Pipeline</a>` to the LEFT of `<a class="btn btn-primary">Skip to manual builder →</a>`. The default `.btn` (glassy alternate) is the quieter-but-still-button secondary action; the `.btn-primary` is the loud purple CTA. **The `.btn-ghost` variant was tried and rejected** — on the dark page-head it strips bg + border + glow, leaving the "pill" affordance invisible. The class works on cream surfaces only.
  - `0db47ca` — chat-side log for unexpected `segment` values. `commitChatToBid` validates against the enum, logs `console.warn` with `bidId` / `orgId` / raw / type on bad input, coerces to `null`. Defense layer 2 of 3 (UI → API → DB).
  - `8ef6495` — migration 0033, DB-level segment enum enforcement via INSERT/UPDATE triggers. Defense layer 3 of 3.
  - `8274fb2` — `Q6` doc update: chooser is a tier-router, not a 3-card page.
- New route: `/app/pipeline/bids/chat`.
- New API: `POST /api/bids/chat/step` + `GET` (load session) + `DELETE` (start over). The step POST also handles the `action: 'rewind'` body for the Back button.
- New `chat_sessions` table (migration 0030).
- 11-question sequence (per Q5). Programmatic mode: deterministic, no LLM.
- Tier gate: Solo+. Free is upsold to Solo on the chat page (defense in depth — the chooser already gates).
- Session resumable: closing the tab mid-chat picks up at the saved step.
- On finish (step 10, Review): creates a draft bid via the existing `commitChatToBid` helper (mirrors `bid-draft-from-preview.ts` pattern) and redirects to `/app/pipeline/bids/workspace?from=:bidId`. The chat's `notes` / `numRooms` / `segment` are written to the bid row (migrations 0031 + 0032) and pre-fill the workspace.
- Add-on services (step 8) get bundled into `bid.coverSubtitle` as `"Add-ons: Window cleaning."` — the operator refines the actual line items in the workspace. Notes go to `bids.notes` separately (NOT into `coverSubtitle`).
- Building dropdown filters client-side when the customer changes (so the operator can rewind the chat without re-picking the customer).
- **Polish history (3 commits on the back button alone):** the back button went through `.back-link` (text link — wrong, not on-brand) → `.btn.btn-ghost` (wrong, invisible on dark page) → default `.btn` (glassy alternate — correct). The lesson: `.btn-ghost` is for cream surfaces only. On dark pages, use the default `.btn` for "secondary but still a button."

### PR 4 — The chat entry point (LLM mode)

- Add the LLM interpretation to the chat flow.
- LLM interprets open-ended answers; asks follow-ups.
- LLM populates the bid fields at the end.
- Tier gate: Pro + Corporate only.

**Optional / future (deferred):**

- **Chat re-entry on partial session:** if the operator closes the chat mid-way, the partial bid is saved as a draft, and the next "Build with chat" resumes from where they left off.
- **Bid templates as chat shortcuts:** instead of the 11-question sequence, the operator picks a template (e.g. "Office cleaning") and the chat asks 3-4 template-specific questions. (v2+)
- **AI refinement loop:** after the AI drafts a bid, the operator can chat with the AI to refine it ("make the line items more detailed", "increase profit by 5%"). (v2+)

---

## 9. What this doc does NOT include

- **Native e-sign on the bid PDF.** That's a separate v2 follow-up per `PRICING-DECISION-LOG.md` §1a — now phased in [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 1 (v1.0.x wrapper) + Phase 2 (v1.5 native).
- **Customer-portal bid acceptance** (the customer opens a share link, sees the bid, signs it). That's v2 M1 per `V2-PLAN.md`, now scoped in [`CUSTOMER-PORTAL.md`](./CUSTOMER-PORTAL.md) Phase 1 (wrapper) + Phase 3 (authenticated portal).
- **Multi-bid generation** (one prompt, many bids). v3+.
- **Bid-from-template** (start from a saved template instead of blank). v2+.

---

## 9a. Chooser copy (locked 2026-08-12, brand-voice compliant)

Per `BRAND-VOICE.md` (operator-centric, ≤16-word sentences, no implementation leakage, no weasel words):

| | Copy |
|---|---|
| Page eyebrow | Bid Generator |
| Page title | Start a new bid |
| Page lede | Three paths. Same destination — a bid ready to send. |
| Footer | Mid-flight? Find it on All Bids. |
| v1 title | Build manually |
| v1 desc | Open the workspace. Every field is yours; the PDF updates as you type. |
| v1 CTA | Open the workspace |
| v2 title | Build with AI |
| v2 desc | Paste a quote request. You start with a draft, refine from there. |
| v2 CTA | Open the draft |
| v3 title | Build with chat |
| v3 desc | Answer 11 questions, one at a time. The bid fills in as you go. |
| v3 CTA | Start the chat |
| Gated CTA | Upgrade to {tier} |
| Tier labels | All tiers / Pro + Corporate / Solo + |

---

## 10. Decisions locked

| # | Decision | Locked by | Date |
|---|---|---|---|
| 1 | Topnav/URL: Bid Generator lives at `/app/pipeline/bids?new=1` (workspace), `/app/pipeline/bids/ai-draft` (AI), `/app/pipeline/bids/chat` (chat). | User 2026-08-11 | 2026-08-11 |
| 2 | Three entry points: Build manually (all tiers), Build with AI (Pro+Corporate), Build with chat — programmatic (all paid tiers) or LLM (Pro+Corporate). | User 2026-08-11 | 2026-08-11 |
| 3 | "Draft with AI" is a separate page from the standard generator. | User 2026-08-11 | 2026-08-11 |
| 4 | Workspace = three-column layout on wide screens, stacked on narrow. **No horizontal overflow, ever.** | User 2026-08-11 | 2026-08-11 |
| 5 | Popups for "Add new" and "Select from list" for customers, buildings, price profiles. Tabbed popup: "New" / "Existing" — adds to new or existing records. | User 2026-08-11 | 2026-08-11 |
| 6 | Live PDF preview: debounced re-render, R2 cache by content hash, modular PDF template (already in v1's `pdf.ts`). | User 2026-08-11 | 2026-08-11 |
| 7 | Chat is a simulated Q&A flow. Programmatic mode = all paid tiers, deterministic. LLM mode = Pro+Corporate, free-text interpreted. | User 2026-08-11 | 2026-08-11 |
| 8 | AI tier gate: Pro + Corporate only (per `PRICING-DECISION-LOG.md` §3.1). Free / Solo / Business see "Upgrade to Pro" upsell. | Locked prior | 2026-08-11 |
| 9 | LLM metering: `usageEvents.llm_draft` rows. Pro = 75/mo, Corporate = 500/mo (tied to bid count, per `LLM-SHIFT-PLAN.md`). | Locked prior | 2026-08-11 |
| 10 | `aiDrafts` table for caching AI-generated drafts. Status: pending / accepted / discarded. | User 2026-08-11 | 2026-08-11 |
| 11 | **Nav override (2026-08-12):** The "Bids" item in the Pipeline tab-subnav is renamed to **"Bid Generator"** and repointed to `/app/pipeline/bids/generator` (the chooser). The bids list `/app/pipeline/bids` is reachable only via the **"All Bids"** button on the Pipeline page (replaces the old "List view" button). The Pipeline page's `+ New bid` action repointed to the chooser. | User 2026-08-12 | 2026-08-12 |
| 12 | **Chooser URL (2026-08-12):** The chooser is at `/app/pipeline/bids/generator` (a separate route, NOT a query-param state on the bids list). The v1 option lands on the workspace at `/app/pipeline/bids?new=1`. v2 lands on `/app/pipeline/bids/ai-draft`. v3 lands on `/app/pipeline/bids/chat`. | User 2026-08-12 | 2026-08-12 |
| 13 | **v1/v2/v3 chooser labels (2026-08-12):** The chooser shows three cards labeled **v1, v2, v3** (in build order). The "v" + number is the build order per the plan (§8); it's not customer-facing terminology. The v1/v2/v3 labels are mono-pill, locked alongside the tier pill in the card head. | User 2026-08-12 | 2026-08-12 |
| 14 | **Illustration picks (2026-08-12):** v1 = paper (hand filling in), v2 = premium (cream AI-drafted card with gold underlines), v3 = paper (chat Q&A log). All three use the locked illustration language per `ILLUSTRATION_LANGUAGE.md` (cream on dark, purple backlight halo, gold edge). | User 2026-08-12 | 2026-08-12 |
| 15 | **matchesPrefix active state (2026-08-12):** The `TabSubnavItem` type in `app/src/lib/page.ts` has a new optional `matchesPrefix` field that overrides the URL used for active-state matching. The "Bid Generator" item uses `matchesPrefix: '/app/pipeline/bids'` so the tab stays active on both the chooser (`/app/pipeline/bids/generator`) AND the bids list (`/app/pipeline/bids`). See `NAV-RESTRUCTURE.md` §6 for the matching logic. | User 2026-08-12 | 2026-08-12 |
| 16 | **Chooser is a tier-router, not a 3-card page (2026-08-13):** The `/app/pipeline/bids/generator` URL is a 60-line route that 302s to `/app/pipeline/bids/workspace` (Free) or `/app/pipeline/bids/chat` (Paid). One default path per tier means the operator never has to pick. Existing call sites (dashboard `+ New Bid`, kanban action bar, "All Bids" header) still point at the chooser URL — the 302 handles routing, no call-site changes needed. | User 2026-08-13 | 2026-08-13 |
| 17 | **Chat captures notes / numRooms / segment into the bid (2026-08-13, migrations 0031 + 0032):** The chat's "Anything else?" → `bids.notes`. "How many rooms?" → `bids.numRooms`. "What kind of cleaning?" → `bids.segment` (enum: `'commercial' | 'residential'`). The chat's add-on labels go into `bids.coverSubtitle` as `"Add-ons: <labels>"`. The workspace pre-fills all four from `?from=<bidId>`. numRooms and segment are bid-level (not building-level) — the chat's intent is to set the bid's scope, even when a building is picked. | User 2026-08-13 | 2026-08-13 |
| 18 | **Segment enum enforced at 3 layers (2026-08-13):** (1) Chat UI radio pair, only two values, no text input. (2) `commitChatToBid` application-layer validation with `console.warn` on bad input (coerce to null, the workspace radio lands in "no selection"). (3) Migration 0033 — BEFORE INSERT/UPDATE triggers on `bids` that abort any write with a segment value outside `{'commercial', 'residential'}`. The trigger approach (not a literal CHECK) is because SQLite doesn't support adding a CHECK to an existing column without a full table rebuild. See `app/migrations/0033_bids_segment_check_triggers.sql` for the rebuild recipe if a literal CHECK is ever wanted. | User 2026-08-13 | 2026-08-13 |
| 19 | **Chat page head actions (2026-08-13, final state):** Two buttons in `.bid-chat-head-actions` (flex row, 12px gap, aligned to flex-end of the page-head): (a) `← Pipeline` as a default `.btn` (glassy alternate) on the LEFT, linking to `/app/pipeline`. (b) `Skip to manual builder →` as a `.btn-primary` (purple gradient) on the RIGHT, linking to `/app/pipeline/bids/workspace`. **Don't use `.btn-ghost` on dark pages** — the class strips bg + border + glow, making the pill affordance invisible. Use the default `.btn` for "secondary but still a button" on dark surfaces. | User 2026-08-13 | 2026-08-13 |

## 11. Open questions

None — all decisions locked 2026-08-12. Sign-off is on the model.

## 12. Sign-off checklist

- [x] User confirms the three entry points (manual / AI / chat) and the tier gates. *(locked 2026-08-11)*
- [x] User confirms the chooser UX (v1/v2/v3 labels, three cream cards, hero illustrations, tier-gated cards with "Upgrade to <tier>" CTA). *(locked 2026-08-12)*
- [ ] User confirms the workspace layout (three columns, width constraint, live PDF preview). *(PR 1)*
- [ ] User confirms the popup pattern for adds (New / Existing tabbed popup). *(PR 1b)*
- [ ] User confirms the chat flow (11 questions, programmatic or LLM, both end in the workspace). *(PR 3 + 4)*
- [x] User confirms the AI-draft as a separate page. *(locked 2026-08-11)*
- [x] User confirms the nav override: "Bid Generator" tab, "All Bids" button, `+ New bid` → chooser. *(locked 2026-08-12)*
- [x] User confirms the build order (5 steps: PR 0 shipped, PR 1 next, PR 2-4 pending, PR 1 sub-sliced into 1a/1b/1c). *(locked 2026-08-12)*
- [x] User confirms the tier gates cross-reference to `PRICING-DECISION-LOG.md` and `LLM-SHIFT-PLAN.md`. *(locked 2026-08-11)*

## 13. Cross-references

- `NAV-RESTRUCTURE.md` — the URL plan, the popup pattern, the prospects visual standard, **the Pipeline tab-subnav shape (Pipeline / Bid Generator / Customers / Prospects / Profiles / Lost), the matchesPrefix active-state rule, and the `PIPELINE_SUBNAV_ITEMS` shared constant in `app/src/lib/page.ts`**.
- `PRODUCT.md` §1 — "the bid is the wedge" — the Bid Generator is the surface where the wedge is most felt.
- `LLM-SHIFT-PLAN.md` — the metering model. AI tier gates, `usageEvents.llm_draft`, Pro = 75, Corporate = 500.
- `PRICING-DECISION-LOG.md` §3.1 — AI locked to Pro + Corporate, tied to bid count.
- `V2-PLAN.md` M0 — AI bid review (the v2 sibling: the AI reviews an existing bid; the Bid Generator's AI mode drafts a new one).
- `DASHBOARD-V2.md` — the dashboard's `+ New bid` button now points at the chooser (`/app/pipeline/bids/generator`), not the old form.
- `BRAND-VOICE.md` — the chooser copy (see §9a) follows the locked brand voice: operator-centric, ≤16 words/sentence, no weasel words, no implementation leakage.
- `ILLUSTRATION_LANGUAGE.md` — the three chooser card illustrations follow the locked paper / premium / paper plans (v1 / v2 / v3 respectively). Generated 2K, stored in `app/public/imgs/illus-bid-generator-v{1,2,3}.png` (with `.png` filename + JPEG bytes per the existing convention).
- `app/src/lib/pdf.ts` — the existing PDF renderer. The Bid Generator spec is the explicit "modular template" lock.
- `app/src/lib/page.ts` — the brand-system CSS (`.btn` / `.btn-primary` / `.btn-cta` / `.btn-ghost` + the cream-surface overrides). The chat page's page-head actions follow decision #19: default `.btn` for secondary on dark pages, `.btn-primary` for the loud CTA.
- `app/migrations/0031_bids_notes.sql` — adds `bids.notes` for the chat's "Anything else?" capture.
- `app/migrations/0032_bids_num_rooms_segment.sql` — adds `bids.numRooms` + `bids.segment` for the chat's step 5 + 6 capture.
- `app/migrations/0033_bids_segment_check_triggers.sql` — DB-level segment enum enforcement via BEFORE INSERT/UPDATE triggers (defense layer 3 of 3).

---

**End of Bid Generator spec. Next step: sign-off, then PR 1 (the workspace shell) in parallel with M3.**
