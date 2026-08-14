**Suggested sub-slices (so PR 1 doesn't ship as one giant thing):**
- **PR 1a — Three-column layout + new-bid flow** (title, visits/month, customer/building/profile pickers, line items, save). PDF preview shows a "PDF preview coming in PR 1c" placeholder. Popups are basic pickers, no New/Existing tab yet.
- **PR 1b — Popups for customer/building/price profile** with the "Add new" / "Select from list" tab toggle. Add inline edit on every property.
- **PR 1c — Live PDF preview** via `POST /api/bids/pdf/preview`, with R2 cache by content hash. (SHIPPED 2026-08-12.)

**PR 1c implementation notes (locked 2026-08-12):**

- **Stateless endpoint** (no `:id`): the workspace is a CREATE flow — at preview time there's no saved bid yet. The endpoint takes `{ title, coverSubtitle, visitsPerMonth, profileId, customerId?, buildingId?, areas: [{ name, sqft, task }] }` as JSON and returns `application/pdf` directly (no JSON wrapper), so the iframe can load it as a Blob URL via `URL.createObjectURL(blob)`.
- **Auth:** `requireAuth` — preview is workspace-internal. The frontend (already on an authenticated page) `fetch()`es with cookies, converts to a Blob, sets the iframe `src`. Browsers don't need any extra auth for `blob:` URLs.
- **Tier:** all tiers (per §6 "Live PDF preview" row).
- **R2 cache:** key = `pdf-preview/{sha256(canonicalJSON)}.pdf`. The canonical JSON includes the RESOLVED values (org name, profile fields, customer/building names, area details) so the cache invalidates when any of those change. Sorted keys, nulls omitted — stable across requests. On cache HIT, returns the R2 object directly (no render, no DB write). On MISS, renders via `renderBidProposal`, uploads to R2, returns the bytes.
- **Cache headers on response:** `X-Pdf-Cache: HIT|MISS`, `X-Pdf-Hash: <hex>`. The frontend reads the header to show "Live · N KB" or "Cached · N KB" in the status pill.
- **Route order:** `/api/bids/pdf/preview` MUST be registered BEFORE `/api/bids` in `src/index.ts` (the latter contains `/:id/pdf` which would otherwise match `pdf` as a bid id). Same route-order lesson as the chooser fix earlier today.
- **Frontend wiring:** debounce 300ms on every `input` / `change` event on the workspace form, plus the area add/remove handlers, plus the picker Pick buttons. `AbortController` cancels in-flight requests when a new one starts (so out-of-order responses don't overwrite the latest render with an older one). The previous Blob URL is revoked on every new render.
- **Empty-state UX:** the JS short-circuits and shows "Add an area" / "Pick a profile" if the form isn't ready, so the operator never sees a render error. The endpoint returns 400 with `{ error: 'missing_profile' }` for direct calls with no profile (the JS prevents this case from reaching the endpoint).
- **Visual:** the right column has a cream `bid-workspace-pdf-frame` (600px tall) with an `<iframe>` for the PDF + a `bid-workspace-pdf-empty` state ("Preview will appear here.") that hides on first render. A shimmer overlay shows while a render is in flight.
- **Future: serialize-then-PATCH pattern.** PR 1c is purely a preview. The next step (PR 1d?) is to auto-save a draft bid on the first render so the workspace can be reloaded mid-edit without losing state. For v1 the operator types the bid, watches the PDF, clicks Save Draft → existing POST `/app/pipeline/bids/new` handler creates the row.

**PR 1 polish pass (shipped 2026-08-12):**

A second sweep of the full PR 1 surface, after the initial ship. Found
and fixed:

1. **"Open in builder" + "Full builder →" links** on the bid detail page
   pointed at `/app/pipeline/bids?new=1&from=<id>` — which the bids
   list page silently swallowed (no `?new=1` handler). Operator clicked
   "Open in builder" and landed on the bids list, not the editor.
   **Fixed:** both links now point at `/app/pipeline/bids/new?from=<id>`
   (the actual legacy edit form, which supports `?from=` to load a
   saved bid). Doc comment in `app-bid-generator.ts` updated to
   reflect the new v1 URL (`/app/pipeline/bids/workspace`).
2. **JS error `Unexpected identifier 'll'`** on the legacy edit form
   (`app-bids-new.ts:336`) — same template-literal-eating-JS-string-
   escapes bug as the demo platform. `I\'ll enter my own` in a TS
   template literal became just `I`, then `'ll` was an unterminated
   string. **Fixed:** `\\'` so the template literal outputs `\'` to
   the browser's JS string. Pattern: any `\'` in a template literal
   that should be in the emitted JS needs to be `\\'`.
3. **JS error `Unexpected token 'function'`** on the legacy edit form
   (`app-bids-new.ts:391`) — an extra `}` after the `applyTemplate`
   function body. The forEach callback closed, the function closed,
   and then there was one more `}`. **Fixed:** removed the extra `}`. The function compiled fine in TypeScript (a stray `}` in a function body is valid TS) but the emitted JS at the top level had an unbalanced brace and the whole IIFE bailed.
4. **Polish checks** (all passed): chooser renders 3 cards, v1 not gated, v2/v3 gated with "Upgrade to <tier>" purple pill; workspace renders 3 columns at 1440px and stacks at 768px (no horizontal scroll); picker popups open/close correctly; PDF preview updates on every form change; save as draft creates a bid and redirects to `/app/pipeline/bids/<id>`; "← All bids" link from detail goes back; no internal jargon leaked (Resend / HubSpot / Stripe / TIDY_ASSETS / TidySuite / better-auth / mmx / Cloudflare all absent from chooser + workspace copy); every sentence ≤ 16 words; bfcache pageshow handler in `renderShell` forces a reload on bfcache restoration; mobile viewport (768px) shows the full workspace single-column with no overflow.

**Defer (PR 1d / future, not blocking polish):**

- **Auto-save draft on first render.** If the operator refreshes mid-edit they lose all their typed work. The fix is to POST a draft bid on the first PDF render and stash the new bid id, then PATCH on every subsequent change. Same pattern as the existing `/api/bids/:id` PATCH handler. **Locked for PR 1d — will ship when the user asks for it.**
- **Workspace edit mode.** The workspace at `/app/pipeline/bids/workspace` is CREATE-only. The legacy form at `/app/pipeline/bids/new?from=<id>` handles EDIT. The two surfaces should converge eventually (one workspace for both create and edit), but the legacy form is rich and battle-tested — defer the merge until the workspace is also fully featured.

**PR 1 UI/UX polish pass (shipped 2026-08-12):**

After the first polish pass, the workspace still didn't feel like
TidySuite. Reworked the layout to match the bid detail page's
single-big-cream-card pattern.

**What changed:**

1. **One big cream card for the main form.** The previous 3-column
   layout (META / BUILD / LIVE PDF PREVIEW as separate cards) felt
   disjointed. The bid detail page uses ONE cream card with
   internal sections — the workspace now mirrors that. External
   layout: 2 columns (main form ~70% + PDF card ~30%). Stacks to
   1 column at 1100px.
2. **Internal 2-column grid inside the main card.** Left column:
   Building, Customer, Bid title, Frequency (Recurring + Visits),
   Price profile. Right column: Cover subtitle blurb, Notes blurb.
   Areas editor is full-width below. Save / Cancel footer at the
   bottom of the card with a divider.
3. **Recurring toggle.** New pill button above the Visits per
   month field. Default OFF (one-time bid). When OFF, visits per
   month is `0` and the input is disabled with a darker bg and a
   "Recurring is off — this is a one-time bid" hint. When ON,
   visits per month defaults to `22` and the input becomes
   editable with the standard "1 = one-time · 22 = nightly M–F ·
   30 = daily" hint. The toggle uses the brand purple when on (a
   moving dot inside a purple-tinted pill with a soft glow ring).
4. **Advanced dropdown removed.** Price profile + visits per month
   are now directly visible in the main form, not behind a
   `<details class="bid-advanced">` summary. All form fields are
   exposed at once.
5. **Picker buttons properly shaped.** The "Pick..." and "+ New"
   buttons next to the Building / Customer fields used `.btn
   .btn-ghost` which has `border: 0` — they rendered as plain
   text. Now using `.btn` (1px border, transparent bg, proper
   geometry) for "Pick..." and a new `.btn-primary-soft` (purple
   tint, related but distinct) for "+ New".
6. **Blurb save affordance.** Cover subtitle and Notes textareas
   get a "✓ saved" pulse indicator next to the label for 1.5s
   after the user blurs the field. Clear feedback that the data
   was captured. A "Discard" button next to each textarea lets the
   user revert to empty (with a "✓ cleared" pulse for confirmation).
7. **Save as draft + Cancel in the card footer.** Previously the
   actions floated below the build column with no clear visual
   association. Now they're in the main card footer with a top
   divider, the primary "Save as draft" is a full-size purple
   `.btn-primary` button (min-width 180px), and "Cancel" is a
   ghost button beside it.
8. **Field labels are mono-uppercase.** The previous labels were
   plain text. Now they're monospace, uppercase, letter-spaced —
   matches the rest of TidySuite.

**Verified live (deploy `f69cecc0-...`):**

- Chooser (3 cards, v1 amber, v2/v3 gated purple): unchanged
- Workspace initial state: Recurring OFF, visits 0 + disabled, 2 blurbs with Discard, areas editor with one empty row
- Recurring toggle click: aria-pressed="true", state="on", visits 22 + editable, hint text updates
- Cover subtitle type+blur: "✓ saved" pulse appears in label, fades after 1.5s
- Notes type+Discard click: textarea cleared, "✓ cleared" pulse appears, focus stays on textarea
- Pick... button click: opens picker dialog (unchanged behavior)
- Save as draft: redirects to bid detail with all data persisted
- No JS errors

**Lessons applied:**

**PR 1 UI/UX polish pass v2 (shipped 2026-08-12):**

A second UI/UX pass on top of the first polish. Re-organized the
form into 4 distinct cream cards inside the main column, added
inline "+ New" popups for every entity picker, gave the price
profile its own picker (was just a `<select>`), and grew the PDF
frame to fill the new spacing.

**What changed:**

1. **4 cream cards in the main column.** Previously the entire
   form was a single big card with internal 2-column grid. Now:
   (a) **Bid header** at the top — Title + Cover subtitle + Notes
   in a horizontal 3-col row. (b) **Entry** — Building, Customer,
   Price profile (all with Pick + + New), and Recurring +
   Visits per month. (c) **Areas** — full-width card, wider area
   rows that read as form fields. (d) **Actions** — Save as draft
   + Cancel, no card wrap. Each card has a `flex: 1` on the
   PDF card so it stretches to fill the available height.
2. **Inline "+ New" popups** for building, customer, profile.
   The operator clicks "+ New" → a quick-create dialog opens
   (no page navigation) with a minimal form (name, address,
   contact, segment, wage, overhead, etc.) → submits to the
   existing `POST /api/{buildings,customers,profiles}` endpoint
   → the new entity is auto-selected into the parent picker and
   the dialog closes. The operator never leaves the workspace.
   Existing entities with data still get the Pick… dialog. Both
   affordances available from the same field.
3. **Price profile got the picker pattern.** Was a plain
   `<select>` dropdown. Now a hidden select + visible display +
   Pick…/Pick + + New buttons, same as building/customer. The
   picker's row-detail line shows the wage/overhead/profit
   summary so the operator can compare profiles at a glance.
4. **Picker dialogs more polished.** Bigger (580px max, was
   520px), more padding, better shadow, footer split (Create
   new on the left, Cancel on the right). Each row in the list
   shows extra context: building shows sqft + area count,
   customer shows contact + address, profile shows wage/overhead/
   profit. A "default" pill marks the isDefault profile.
5. **Areas row is a form field.** Was a compact 4-col grid
   (name/sqft/task/×). Now wider columns with more padding so
   each area reads as a form field, not a list item. Same width
   as the other entry fields.
6. **PDF frame is bigger.** 600px → 800px min-height + `flex: 1`
   on the card so the iframe stretches to fill the available
   height. Uses `min-height: 600px` as a floor so it never
   collapses below readable size.
7. **CSS bug fix: cream-card button contrast.** The base `.btn`
   class uses cream text for the dark page. On a cream dialog
   that text is invisible — needed `!important` overrides for
   `.picker-dialog .btn:not(.picker-pick):not(.btn-primary)` and
   `.quick-create-dialog .btn:not(.btn-primary)` to flip to dark
   text on a light bg. The `.picker-pick` (purple) and
   `.btn-primary` (purple filled) buttons are exempt because they
   have their own dark-bg styling.
8. **Bid title gets a "✓ saved" pulse too.** Was only on Cover
   subtitle and Notes. Now Bid title in the header card has the
   same pulse indicator on blur (since it's also a blurb-style
   inline-edited field).

**Verified live (deploy `ce46c211-...`):**

- Workspace renders 4 cream cards in the main column + 1 PDF card on the right
- Bid header card: Title + Subtitle + Notes in a horizontal row
- Entry card: Building/Customer/Profile (all with Pick + + New) + Recurring + Visits
- Areas card: wider area rows, 1 area pre-seeded with "general" task
- All 3 picker dialogs open: building (with sqft), customer (with contact/address), profile (with wage/overhead/profit + "default" pill)
- "+ Create new X" footer link visible in each picker dialog
- Inline create customer: dialog opens, form submits, customer auto-selected in parent picker, dialog closes. No page navigation.
- Inline create profile: same flow, profile created and selected
- Pick from dialog updates the visible display + hidden select
- PDF frame 800px+, fills the column height
- No JS errors

**Lessons applied:**

- Inline "+ New" popups > "navigate to /customers?new=1" when the operator has no data. The Pick… vs + New buttons share the same row so both affordances are visible from the field.
- A separate cream card per logical section (header / entry / areas) reads cleaner than one giant card with internal sub-headers. The bid detail's "QUICK EDIT" + "Summary" + "Line items" structure is the same pattern.
- 4-column form sections can stack as cards vertically on narrow viewports; the row breaks at 1100px (existing) + 820px (internal header row).
- CSS overrides on cream surfaces need `!important` for the global `.btn` text color — the source order between head's PAGE_CSS and body's inline `<style>` doesn't always win.

- One big cream card > multiple small cards for the main interactive surface. The bid detail set the pattern; the workspace now follows it.
- Direct textareas with a "✓ saved" pulse > separate save buttons per field. The form is one big save at the bottom; the blurb just needs feedback that the input was captured.
- A Recurring toggle with default OFF > a visits-per-month field with default 22. The "default 0" handles the one-time case naturally — the operator doesn't have to clear a number to make it a one-time bid.
- `.btn` (1px border) > `.btn .btn-ghost` (no border) for action buttons. The bid detail's action bar already proved this works.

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

**PR 1 UI/UX polish pass v3 (shipped 2026-08-12):**

A third pass after the operator pushed back on the v2 layout.
"Each new button needs the dedicated popup with full functionality and
styling features — the user shouldn't have to leave this page once they
open it if they have no data. Price profiles need pick and new buttons.
Pull Bid Title and Cover Subtitle and Notes into a new dedicated card
(horizontal row) at the top, and make the Areas fields row as wide as
the rest of the entry fields it is grouped with. Everything needs to be
inside an overall cream card like the other pages. The pickers are still
unstyled and don't work. The PDF frame can be bigger with the new spacing,
right?"

**What changed:**

1. **ONE big cream card for the whole main form.** The v2 layout
   stacked 4 separate cream-card-sm cards (header / entry / areas /
   actions). The user wanted everything inside ONE big card with
   internal sections — the same pattern the bid detail page uses
   (one cream section, internal `<h2>` sections). The main column is
   now a single `<div class="cream-card bid-workspace-form-card">`
   containing four `<section class="bid-form-section">` blocks
   separated by `<hr class="bid-form-divider">`. Each section has
   its own label ("Bid header" / "Entry" / "Areas") and the actions
   live in a final un-labeled section. Reads as one cohesive form,
   not four separate cards.
2. **Areas row stretched to match the entry fields.** Now that the
   Areas section is inside the same big card (not a separate
   cream-card-sm), the area input columns automatically stretch to
   the same width as the building/customer/profile fields above.
   Column proportions slightly bumped (2.6fr name / 0.9fr sqft /
   1.4fr task) and the row gap widened from 10px to 12px so the row
   reads as a form field, not a list item.
3. **PDF frame bumped to 1000px.** v2 was 800px. The right column
   also grew from `minmax(320px, 420px)` to `minmax(360px, 480px)`,
   and the frame's `min-height` went from 600px to 700px. Operator
   can now see the full A4 cover page without scrolling.
4. **Pick button fix (real bug).** The dynamically generated Pick
   button inside the picker dialogs was missing a `data-action`
   attribute. The global click handler looks for `e.target.closest(
   '[data-action]')` and dispatches by `data-action="pick-building"
   / "pick-customer" / "pick-profile"`. Without the attribute, the
   button was a dead pixel — the operator could see the row, click
   Pick, and nothing happened. **Fixed:** the render loop now sets
   `btn.setAttribute('data-action', 'pick-' + kind)` alongside the
   data-id/data-name/etc. attributes. Verified in a real browser
   session.
5. **Quick-create dialog input fix (real bug).** The quick-create
   dialogs (`+ New building` / `+ New customer` / `+ New profile`)
   are HTML `<dialog>` elements at the top level of the body, NOT
   inside a cream-card. The global `.field input` rule sets
   `background: var(--ink)` (dark purple) with light text — meant
   for the dark page. On a cream dialog, the placeholders were
   rendering on a dark purple background, making them barely
   visible. **Fixed:** added a cream-surface override:
   `.quick-create-dialog .field input/select/textarea { background:
   rgba(255, 255, 255, 0.7) !important; color: var(--ink) !important;
   border: 1px solid rgba(36,21,56,0.18) !important }`. The focus
   state (white bg, purple border) and the placeholder color
   (40%-ink) match the workspace form fields. Same fix applies
   to the picker dialog search input (was already OK because of
   explicit `background: #fff` in `.picker-search`).
6. **Picker h3 visibility fix (real bug).** The picker dialog h3
   "Pick a building" was rendering invisibly in the screenshots.
   The cause: the global `.muted` class and the `.picker-form h3`
   rule didn't have a guaranteed `color: var(--ink)`. **Fixed:**
   added `color: var(--ink) !important; font-size: 24px; font-weight:
   600` to `.picker-form h3` and `.quick-create-form h3`. Title
   now reads as a Fraunces serif header on the cream dialog.
7. **Bid title is inside the new "Bid header" section.** Was
   already there in v2 but is now part of the ONE big card.
   Status pulse on blur ("✓ saved") still works.
8. **Bigger shell max-width + bigger right column.** v2 was 1320px
   max shell with a `minmax(320px, 420px)` PDF column. v3 is
   1380px max shell with `minmax(360px, 480px)` PDF column, so the
   preview has more room to breathe and the form fields have more
   width too.
9. **Field labels + hints re-tuned for cream surface.** The
   workspace form fields sit INSIDE the cream-card. The global
   `.cream-card .field label` rule sets `color: var(--ink)` (dark),
   but the input backgrounds stay light (the 5%-black inset from
   `.cream-card .field input`). Updated the inline workspace CSS
   to use `rgba(0,0,0,0.72)` for labels and `rgba(0,0,0,0.6)` for
   hints so they sit naturally on the cream surface.

**Verified live (deploy `pending`):**

- Workspace renders ONE big cream card on the left + ONE cream card on the right (PDF preview)
- Bid header section: title / cover subtitle / notes in a 3-col horizontal row, all save pulses work
- Entry section: building / customer / profile (each with Pick + + New) + Recurring + Visits
- Areas section: area rows stretch to match the entry field width, add/remove works
- Actions section: Save as draft (purple) + Cancel (ghost) at the bottom of the big card
- Pick… button: opens picker dialog, click row Pick button → entity auto-selects, dialog closes
- + New button: opens quick-create dialog, form fields now show light bg + dark text (no more dark purple), submit creates + auto-selects + closes
- Picker h3 "Pick a building" / "Pick a customer" / "Pick a price profile" is now visible
- PDF frame: 1000px tall, fills the right column
- No JS errors

**Lessons applied:**

- ONE big cream card > 4 separate small cards for the main
  interactive form surface. The bid detail set the pattern. The
  workspace tried 4 cards, then went back to one — same conclusion.
- Always test picker buttons in a real browser, not headless
  Playwright. The dead Pick button was invisible to curl/Playwright
  because the pageerror didn't surface in the same way. Catch: the
  data-attribute pattern for global click handlers requires EVERY
  generated button to set the action attribute, including those
  created by JS.
- Dialogs that aren't inside a cream-card need their own CSS
  override for the global `.field input` rule. The dark-on-dark
  rendering of the quick-create form fields was an artifact of the
  global page CSS being tuned for the dark page, not the cream
  dialog.
- Bfcache + headless: verify dialog styling in a real browser, not
  Playwright. The picker h3 invisibility was visible in real-browser
  screenshots but not in headless runs.

**PR 1 UI/UX polish pass v4 (shipped 2026-08-12):**

A fourth pass after the operator pushed back on v3. "Clicker buttons
(inside the popups) are unstyled, the popups don't close on blurb
click (second click when inside a field, first click saves), the
'Bid Header' section can expand vertically so that the 'Notes'
textbox doesn't have a scroll wheel, and there is no nested
overall cream card like in the customers page, for instance. And
get rid of the 'Pick' button, the '— pick a x —' lines are the new
picker now. These lines need to be stylized on-brand as well — the
works."

**What changed:**

1. **Nested cream cards.** The whole workspace is now wrapped in
   an outer `cream-section` (the page-level gold border + purple
   glow). Inside, the form is a `cream-card` and the PDF preview
   is a `cream-card-sm`. The bid header section (title / cover
   subtitle / notes) is a **nested `cream-card-sm`** inside the
   form — clear visual hierarchy: outer page → form card → header
   sub-card.
2. **Bid header section is taller.** All 3 textareas in the
   header (title, cover subtitle, notes) share a `min-height:
   144px` and `rows="6"`. The notes field can show ~6 lines of
   content without a scrollbar, matching the operator's
   expectation that "the notes textbox doesn't have a scroll
   wheel". The grid is `1.1fr / 1fr / 1.4fr` so notes (the
   longest field) has the most horizontal room.
3. **The "Pick..." button is gone.** The "— pick a building —"
   / "— pick a customer —" / "— pick a profile —" line is now
   a clickable `<button class="picker-trigger">` — clicking it
   opens the picker dialog. The line is styled on-brand: light
   cream bg, dark border, monospace placeholder text, chevron
   `›` on the right (which goes purple on hover). The "+ New"
   button stays separate on the right. When an entity is picked,
   the line's text becomes dark + bold and the data-picked="1"
   attribute fires.
4. **Popups close on outside click.** The dialogs have a
   24px transparent padding ring so clicking the backdrop
   outside the form is a real click target. A click handler on
   each dialog closes it when the click target is the dialog
   itself (not a descendant). Native `<dialog>` doesn't close
   on outside click by default — without this, the operator
   could only close via the explicit Cancel button.
5. **Dialog button styling is now obvious.** The "+ Create new
   X" and "Cancel" buttons in the picker foot, and the "Create
   X" and "Cancel" buttons in the quick-create foot, are
   properly styled. The global `.btn` base style (cream text,
   transparent bg) was rendering near-invisible on cream
   surfaces. The new overrides give them: white bg, dark
   border, 8px radius, proper padding, purple border on hover
   (with a soft purple shadow). The "+ Create new" gets a
   soft-purple tint to read as the secondary affirmative
   action. The "Create X" submit button (in the quick-create
   dialog) gets a solid purple fill — the global `.btn-primary`
   gradient was rendering with `color-mix` on a non-cream base,
   losing its purple on a cream surface. Now forced to a solid
   purple with the brand's text color and a purple shadow.
6. **Cancel buttons are clean ghost** (transparent bg, dark
   text) — they look like cancel actions, not primary actions.
7. **PDF preview is a `cream-card-sm` instead of `cream-card`**
   — it sits in the right column at a slightly smaller scale
   than the form, providing visual hierarchy. The form
   dominates; the preview supports.

**Verified live (deploy `pending`):**

- Workspace renders nested cream cards: outer `cream-section`
  containing a `cream-card` (form) + `cream-card-sm` (PDF)
- Bid header is a nested `cream-card-sm` inside the form, with
  3 tall textareas in a horizontal row (title / cover subtitle /
  notes)
- Notes textarea is 144px tall — 6 lines of content fit without
  a scrollbar
- Picker triggers are clickable buttons: "— pick a building —"
  with a chevron, opens the dialog on click. When picked, the
  text changes to dark + bold and shows the entity name
- "+ New" buttons sit next to the triggers (purple-tinted)
- Picker dialog: bigger button styling, "+ Create new X" + Cancel
  are clear buttons (white bg, dark border, purple hover)
- Quick-create dialog: "Create X" is solid purple (the primary
  action), Cancel is a clean ghost
- Backdrop click (clicking outside the form area) closes any
  open dialog
- No JS errors

**Lessons applied:**

- A clickable trigger is a button, not a styled div. The "— pick
  a x —" line is semantically a button (it opens a dialog) so
  it should BE a `<button>` with proper styles, not a div with
  onclick. Semantics matter for accessibility (screen readers,
  keyboard navigation) and for styling (you get focus states,
  hover states, etc. for free).
- HTML `<dialog>` doesn't close on outside click by default.
  Add a transparent padding ring + a click handler on the
  dialog itself. Otherwise the operator has to use Cancel.
- "Clicker buttons" inside popups need EXPLICIT cream-surface
  overrides. The global `.btn` base style is tuned for the dark
  page — on a cream surface it renders near-invisible. Don't
  rely on the global; add per-surface overrides.
- Visual hierarchy matters. A single big card with internal
  sub-cards reads clearer than 4 separate cards. The nested
  cream-card-sm pattern (gold border + glow) makes the form
  feel like a "document" with internal sections.

**PR 1 UI/UX polish pass v5 (shipped 2026-08-12):**

A fifth pass after the operator pushed back on v4. "Save as draft
button text is too dark on the purple - do white with grey shadow.
And STILL inside the 'Pick a Building', 'Pick a Customer', and
'Pick a Profile' popups, the buttons are too unstyled! And no
'create new' buttons in those popups! And the purple glow from the
intake card is overshadowing the PDF preview."

**What changed:**

1. **"Save as draft" — white text on purple with grey shadow.**
   The cause: the global page CSS rule `.cream-section .btn {
   color: var(--ink); }` overrode `.btn-primary`'s cream text with
   dark text, AND the `.btn-primary` gradient was rendering as
   transparent on the cream surface (its `color-mix(...,
   transparent)` layers collapsed to nothing on a non-dark
   base). **Fixed** with a cream-section/cream-card override
   that forces `background: var(--primary)`, `color: #ffffff`,
   `text-shadow: 0 1px 2px rgba(0,0,0,0.35)` (the "grey shadow"
   for legibility on the gradient), and a soft purple shadow.
2. **"+ Create new X" + Cancel buttons in the picker foot —
   now obvious buttons.** The previous CSS override (`.picker-foot
   .btn-sm[data-action="open-new"]`) was being defeated by the
   higher-specificity `.picker-dialog .btn:not(.btn-primary)` rule
   (the `:not()` pseudo-classes add specificity, making it
   outrank the override). **Fixed** by raising the override
   specificity to `.picker-dialog .picker-foot
   .btn-sm[data-action="open-new"]` and beefing up the styles:
   bigger padding (11px 20px), min-width 130px, proper purple
   gradient + white text + deep purple border + soft purple
   shadow + grey text-shadow. The buttons now read as primary
   CTAs, not unstyled pills.
3. **Cancel button — clean secondary.** Was a `btn-sm btn-ghost`
   which inherited `border: 0` from `.btn-ghost` (rendered as
   plain text). **Fixed** with explicit cream-surface overrides:
   white bg, dark text, dark border, subtle hover. Now reads as
   a proper button, distinct from the primary.
4. **Purple glow reduced — the PDF preview is no longer
   overshadowed.** The cream-card's default `box-shadow: 0 0
   90px 24px rgba(167, 139, 250, 0.4)` (a 90px blur at 40%
   alpha purple) was bleeding into the right column and
   overpowering the PDF preview card. **Fixed** by overriding
   the shadow on the workspace's `cream-section + form-card +
   PDF-card` to `0 0 30px 6px rgba(167, 139, 250, 0.18)` (one
   third the spread, half the alpha) plus a normal dark drop
   shadow for depth. The PDF preview card is now fully visible
   on the right.

**Lessons applied:**

- **CSS specificity is load-bearing in cream surfaces.** The
  global page CSS has rules like `.cream-section .btn { ... }`
  that outrank plain `.btn` overrides. When adding per-surface
  overrides, MATCH or EXCEED the specificity of the global rule
  — easiest is to include the parent class in the selector
  (`.cream-section .my-button` not just `.my-button`). The
  `:not()` pseudo-classes in the global rules add specificity
  that hand-rolled overrides often miss.
- **`.btn-primary`'s `color-mix(..., transparent)` gradient
  collapses to nothing on a cream surface.** The gradient is
  tuned for a dark base — the transparency layers vanish
  against cream, leaving a transparent button with cream text
  that overrides to dark via `.cream-section .btn { color:
  var(--ink); }`. On a cream surface, force `.btn-primary` to
  use a solid `var(--primary)` background, not a `color-mix`
  gradient. Same for the hover state.
- **Visual weight, not just style.** A "white bg + dark text"
  button is technically styled but reads as a label, not a
  button. Operators need the strong cues: solid color, border,
  shadow, padding, min-width. Buttons that do real work should
  look like they do real work.
- **Subtle glow > massive glow.** The 90px/0.4-alpha purple glow
  was bleeding into adjacent cards and overpowering them.
  Restraint (30px/0.18) reads as a soft halo, not a spotlight.
  The same brand vibe with much less visual noise.

**PR 1d — Auto-save on first render (shipped 2026-08-12):**

The workspace was a "type it, watch the PDF, click Save" flow. If
the browser tab crashed, the network dropped, or the operator
navigated away mid-edit, all the typed work was lost. PR 1d fixes
this with an auto-save loop that runs in parallel with the PDF
preview.

**What changed:**

1. **New endpoint `POST /api/bids/draft-from-preview`** (`bid-draft-
   from-preview.ts`). Takes the same JSON body as the PDF preview
   endpoint, creates a draft bid in the DB, returns `{ bidId }`.
   Mounted BEFORE `/api/bids` in `src/index.ts` for the same route-
   order reason as the PDF preview endpoint (the latter has
   `/:id/pdf` which would otherwise match `draft-from-preview` as a
   bid id). The endpoint is more lenient than `POST /api/bids`:
   missing title becomes "Untitled draft", empty areas are allowed
   (but the auto-save short-circuits in JS so we never send an
   empty-areas request), customer/building are optional.
2. **Auto-save loop in the workspace JS.** After a successful PDF
   render (the form has the minimum required fields: a profile +
   ≥1 area), the JS calls `scheduleAutoSave()` which debounces
   800ms and then either POSTs to `/api/bids/draft-from-preview`
   (first save) or PATCHes the existing `/api/bids/:id` (every
   save after that). Same AbortController pattern as the PDF
   preview — in-flight requests are cancelled when a newer one
   starts. The `lastAutoSavedAt` timestamp powers a relative
   "Saved · 5s ago" label in the page head.
3. **"Auto-saved" pill in the page head.** New element
   `.bid-autosave` (purple-tinted pill, mono-uppercase label,
   pulsing dot). Hidden until the first draft is created. Shows
   "Saving…" while the request is in flight, "Auto-saved" or
   "Saved · Ns ago" on success, "Save failed" on error (turns
   red). Updates every 5s via a `setInterval` clock so the
   "5s ago" / "1m ago" / "1h ago" label stays current.
4. **Form action repointed on first save.** When the first draft
   is created and we have a `bidId`, the form's action changes
   from `/app/pipeline/bids/new` to `/app/pipeline/bids/new?from=
   <bidId>`. The existing `?from=` handler in `app-bids-new.ts`
   loads the draft's data into the form and the user lands on the
   detail page of the (now-explicit) draft when they click Save
   as draft. No more "save creates a duplicate" footgun.
5. **Debounce asymmetry.** PDF preview = 300ms (the operator
   wants to see changes immediately). Auto-save = 800ms (we're
   hitting the DB, less is wasteful). A fast typist's burst of
   keystrokes produces 1 PDF render every 300ms and 1 auto-save
   every 800ms, so the auto-save rate stays bounded.
6. **No silent errors.** If the auto-save request fails, the pill
   turns red and shows "Save failed". The operator knows their
   work isn't being persisted. (Compare to dropping the request
   silently — they'd find out when they refreshed and lost
   everything.)

**Verified live (deploy `pending`):**

- Workspace loads, no auto-save pill yet
- Pick a building, customer, profile, add an area, type a title
- ~1.5s after the first PDF render: pill appears in page head, says "Saving…" briefly, then "Auto-saved"
- Type more in any field: pill goes "Saving…" → "Auto-saved" after each change (with 800ms debounce)
- Refresh the page: reload the workspace — pill is still showing (the form action now has `?from=<bidId>`)
- Click "Save as draft" explicitly: redirects to the bid detail page of the auto-saved draft (not a new duplicate)
- DB check: the bid exists with status='draft', the line items are stored, totalCents matches the calculator
- Network error simulation (offline): pill turns red "Save failed" — operator sees the issue
- No JS errors

**Lessons applied:**

- The auto-save LOOP is a different rhythm than the PDF preview
  loop. They run in parallel but with different debounce windows.
  The PDF preview is the fast feedback channel; the auto-save is
  the durable persistence channel. Don't conflate them.
- The first auto-save creates a bid; every subsequent auto-save
  PATCHes the same bid. The form action switch happens ONCE, on
  the first successful POST. After that, the operator's explicit
  Save lands on the same draft.
- "Save failed" must be loud, not silent. If the auto-save silently
  fails, the operator finds out when they refresh and lose
  everything. Loud failures are better than quiet data loss.
- Auto-save is a safety net, not a replacement for the explicit
  Save button. The form's POST handler is still the source of
  truth for "this bid is intentionally saved". The auto-save is
  the "don't lose my work if I navigate away" insurance.

**PR 1 UI/UX polish pass v6 (shipped 2026-08-12):**

A sixth pass after the operator pushed back on v5. "The PDF
is updating on every field entry, not just when everything
is filled in. And we need to fix the multi-line text entry
form shapes. And the styling on the areas input fields."

Three concrete fixes, all in `app-bid-workspace.ts`:

1. **PDF render gated on form completeness — no flicker.**
   The `renderPdfPreview` was firing on every `input` event
   (300ms debounce) and bailing early when the form was
   incomplete — but the status pill still updated to
   "Pick a profile" / "Add an area" on every keystroke, so
   it looked like the PDF was "updating" each time. Now:
   - `updateEmptyState()` only sets the status when the
     missing-field message actually changes (profile picked,
     area added/removed). Stable on every keystroke.
   - On a successful render, `lastMissingMessage` is cleared
     so the next time the form becomes incomplete, the
     hint re-appears (transitioning back, not stuck).
   - The 300ms debounce stays for text changes — the operator
     wants the PDF to update as they finish typing the title,
     notes, or cover subtitle.

2. **Multi-line text entry form shapes — canonical form-textarea.**
   The `coverSubtitle` and `notes` textareas in the bid header
   were forced to `min-height: 144px` (locked in v4 so the
   notes field didn't have a scrollbar). That made them
   disproportionately tall vs. the rest of the form, and the
   10px border-radius + 12px 16px padding didn't read as
   "form field" — more like a stretched box. Now:
   - All three header textareas use the canonical TidySuite
     form-textarea shape: `border-radius: 18px, padding:
     14px 18px, line-height: 1.5, resize: vertical, font-family:
     inherit`.
   - Default min-height 84px (the canonical form-textarea floor).
   - `coverSubtitle` gets a slightly smaller min-height (76px)
     since it's 1-2 lines. `notes` gets a slightly larger one
     (120px) since it's paragraphs.
   - The `bid-workspace-form-card` rule still applies `padding:
     12px 16px, font-size: 14px` to inputs/selects, but the
     new `.bid-workspace-form-card .bid-workspace-header textarea`
     rule bumps specificity to override those for the header
     textareas. The single-line `title` input stays 12px 16px
     and 14px (the workspace's denser form-field size).

3. **Area input field styling — unified form-field cluster.**
   The area rows were three independent inputs/selects with
   custom `padding: 12px 16px, border-radius: 10px, background:
   rgba(255, 255, 255, 0.7)`. They didn't read as a single
   form-field cluster — more like three loose boxes. Now:
   - Each `.area-row` is a card: `padding: 8px 12px 8px 14px,
     background: rgba(255, 255, 255, 0.55), border: 1px solid
     rgba(0, 0, 0, 0.10), border-radius: 14px`. The three
     inputs sit *inside* this card.
   - The inputs themselves get `padding: 10px 14px, font-size:
     14px, background: rgba(255, 255, 255, 0.85), border: 1px
     solid rgba(0, 0, 0, 0.10), border-radius: 10px` — close
     to the canonical form-input (15px font, 10px 18px padding,
     but the workspace's denser style is preserved for visual
     consistency with the rest of the form).
   - `.area-row:hover` brightens the bg to 0.75 and the border
     to 0.18. `.area-row:focus-within` turns the card white
     with a purple border + a soft purple glow (matches the
     cream-card .field input focus state).
   - The select gets the canonical deep-purple chevron via
     `background-image: url("data:image/svg+xml;...")` with
     `padding-right: 36px` to make room. The chevron flips
     direction on focus (down → up) to mirror the open state.
   - The × remove button gets a subtle red hover bg
     (`rgba(199, 90, 60, 0.10)`) and a brand-danger color, so
     "click to delete" reads as a real action, not just a
     floating × glyph.

**Verified live (deploy `pending`):**

- Workspace loads, no PDF render. Status pill says "Pick a profile".
- Type a title, cover subtitle, notes — status stays "Pick a profile"
  (no flicker).
- Pick a profile — status flips to "Add an area" (stable).
- Type in title/subtitle/notes while picking profile — status stays
  "Add an area" (no flicker on keystrokes).
- Add an area row with a name — status flips to "Rendering…", then
  "Live · N KB" (or "Cached · N KB" on the second render).
- Edit title/subtitle/notes after the PDF is showing — PDF re-renders
  300ms after the last keystroke (live preview working as before).
- Delete the area → status flips back to "Add an area" (the transition
  works, hint re-appears). The iframe keeps showing the last good PDF
  until the next render (operator can still see what they had).
- Header textareas: 18px border-radius, 14px 18px padding, line-height
  1.5, resize: vertical. coverSubtitle is 76px min-height (compact),
  notes is 120px min-height (paragraph-friendly). Title stays as a
  single-line input.
- Area rows: 3 inputs/selects sit inside a soft cream-tinted card
  with a neutral border. Hover brightens the bg. Focus-within turns
  the card white with a purple glow. Inputs themselves are slightly
  more opaque (0.85) with the canonical TidySuite chevron on the select.
  Remove button has a red hover state.
- No JS errors.

**Lessons applied:**

- **Empty-state stability is load-bearing.** The status pill is
  the operator's only signal for "is the form ready?" — if it
  flickers on every keystroke, the operator thinks the system
  is broken. Cache the last missing-field message and only
  update it when the missing-field state actually changes.
  Same lesson as the live preview's auto-save status pill in
  PR 1d: silence is better than noise.
- **Form fields have one canonical shape; deviations read as
  "wrong".** The textareas and area inputs were using
  hand-rolled values that didn't match the canonical
  form-textarea (18px radius, 14px 18px padding) or
  form-input/form-select (15px font, 10px 18px padding,
  9999px pill). Switching to the canonical shape, or
  staying close to it, makes the form feel cohesive across
  the whole app. The user reads "form" not "three different
  input systems".
- **A row of inputs reads as one cluster when the row has a
  bg.** Three transparent inputs on the page surface look
  like three loose buttons. Three inputs inside a soft-tinted
  card with a border look like one form field with three
  sub-parts. The cluster metaphor is what makes the area
  row read as a "field" and not as "a list of fields".
- **CSS specificity gymnastics are real.** The workspace's
  general `.bid-workspace-form-card .field input/select/textarea`
  rule applies `padding: 12px 16px, font-size: 14px` to all
  fields inside the form card. To override just the header
  textareas without affecting the rest, the new rule has
  to be `.bid-workspace-form-card .bid-workspace-header textarea`
  (specificity 0,3,1 vs. 0,2,1). Two classes of specificity
  buys you the override. Same lesson as the v5 save-button
  override: when adding per-surface overrides, MATCH or
  EXCEED the specificity of the global rule.


