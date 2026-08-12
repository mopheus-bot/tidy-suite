# BID-GENERATOR.md — The new bid creation flow

> **Status:** spec, awaiting sign-off · 2026-08-11
> **Author:** Morgan Getkin (with user sign-off pending)
> **Pairs with:** `NAV-RESTRUCTURE.md` (where this lives in the new URL plan) · `LLM-SHIFT-PLAN.md` (AI metering model) · `PRICING-DECISION-LOG.md` (AI tier gates) · `PRODUCT.md` §1 (the bid is the wedge) · `V2-PLAN.md` M0 (AI bid review is the v2 sibling feature)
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

## 1. Decisions locked (Q1–Q6)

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

### Q6: How are the three entry points discoverable?

**A: A "New Bid" button in three places, each opening a dropdown of the three options:**

1. **Dashboard CTA** — big purple button, sparkle icon, "+ New Bid". Click → dropdown: "Build manually / Build with AI / Build with chat".
2. **Bids list page** — top-right, same button.
3. **Pipeline kanban** — "New Bid" in the action bar.

The dropdown shows tier-gated options. On Free / Solo, "Build with AI" is shown but disabled with a tooltip "Upgrade to Pro to use AI drafting." "Build with chat" is enabled (programmatic mode is Solo+).

---

## 2. Data model

**No new tables needed for the Bid Generator.** The bid data model already supports the workspace:

- `bids` — title, visitsPerMonth, coverSubtitle, notes, status, totalCents.
- `bidLineItems` — description, task, sqft, hoursX100, rateCentsPerHour, totalCents, sortOrder.
- `bidAreas` (or `areas` with `bidId` FK) — name, sqft, surface, task, notes.
- `customers` — name, address, contactName, contactEmail, contactPhone, notes.
- `buildings` — name, address, sqft, numRooms, segment, notes.
- `priceProfiles` — name, wagePerHourCents, overheadPct, profitPct, productivity JSON, consumablesPerSqftCents.

**New fields on `bids`:**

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
| GET | `/api/bids/:id/pdf/preview` | Render the bid as a PDF for live preview. Returns the PDF binary. | All (own bid) |
| POST | `/api/bids/:id/pdf/preview` | Same as GET, but debounced from the workspace. | All (own bid) |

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

The Bid Generator is a 4-PR workstream that runs in parallel with M3 (scheduling + timekeeping). It can ship after M3 starts but before M3 finishes — the two are independent.

### PR 1 — The workspace shell (manual entry)

- New route: `/app/pipeline/bids?new=1` (no separate URL — query-param state on the existing bids list page).
- Three-column layout with the width-constraint CSS.
- Inline edit on every property.
- Popups for "Add new customer / building / price profile" with the "Add new" / "Select from list" tab toggle.
- Live PDF preview via the debounced `/api/bids/:id/pdf/preview` endpoint. R2 cache by content hash.
- "Save Draft" and "Send" buttons.
- No AI. No chat. Pure manual entry. All tiers.

**Reference implementation:** after this PR, the bids list page is the "new bid" experience.

### PR 2 — The AI-draft entry point

- New route: `/app/pipeline/bids/ai-draft`.
- Text input + "Generate" button. LLM prompt. Loading state with typing animation.
- Result preview: the AI-generated bid shown as a card with "Accept / Discard / Refine" buttons.
- "Refine" lets the operator add a follow-up instruction; LLM re-generates.
- "Accept" creates the bid from the draft; redirects to the workspace pre-filled.
- `aiDrafts` table (migration).
- `usageEvents.llm_draft` instrumentation.
- Tier gate: Pro + Corporate only.

### PR 3 — The chat entry point (programmatic mode)

- New route: `/app/pipeline/bids/chat`.
- 11-question sequence (per Q5).
- Programmatic mode: deterministic questions, no LLM.
- `chatSessions` table (or extend the bid record with `intakeChatJson`).
- On finish: redirect to the workspace pre-filled.
- Tier gate: all paid tiers.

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

- **Native e-sign on the bid PDF.** That's a separate v2 follow-up per `PRICING-DECISION-LOG.md` §1a.
- **Customer-portal bid acceptance** (the customer opens a share link, sees the bid, signs it). That's v2 M1.
- **Multi-bid generation** (one prompt, many bids). v3+.
- **Bid-from-template** (start from a saved template instead of blank). v2+.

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

## 11. Open questions

None — all decisions locked 2026-08-11. Sign-off is on the model.

## 12. Sign-off checklist

- [ ] User confirms the three entry points (manual / AI / chat) and the tier gates.
- [ ] User confirms the workspace layout (three columns, width constraint, live PDF preview).
- [ ] User confirms the popup pattern for adds (New / Existing tabbed popup).
- [ ] User confirms the chat flow (11 questions, programmatic or LLM, both end in the workspace).
- [ ] User confirms the AI-draft as a separate page.
- [ ] User confirms the build order (4 PRs, parallel to M3).
- [ ] User confirms the tier gates cross-reference to `PRICING-DECISION-LOG.md` and `LLM-SHIFT-PLAN.md`.

## 13. Cross-references

- `NAV-RESTRUCTURE.md` — the URL plan, the popup pattern, the prospects visual standard.
- `PRODUCT.md` §1 — "the bid is the wedge" — the Bid Generator is the surface where the wedge is most felt.
- `LLM-SHIFT-PLAN.md` — the metering model. AI tier gates, `usageEvents.llm_draft`, Pro = 75, Corporate = 500.
- `PRICING-DECISION-LOG.md` §3.1 — AI locked to Pro + Corporate, tied to bid count.
- `V2-PLAN.md` M0 — AI bid review (the v2 sibling: the AI reviews an existing bid; the Bid Generator's AI mode drafts a new one).
- `DASHBOARD-V2.md` — the dashboard's "+ New Bid" CTA is the entry point to the three options.
- `app/src/lib/pdf.ts` — the existing PDF renderer. The Bid Generator spec is the explicit "modular template" lock.

---

**End of Bid Generator spec. Next step: sign-off, then PR 1 (the workspace shell) in parallel with M3.**
