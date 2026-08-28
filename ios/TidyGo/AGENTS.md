# AGENTS.md — Tidy Go (iOS)

> Read by AI coding agents (Morgan Getkin, Codex, Cursor) and humans.
> Defines the rules + current product direction for the iOS app.
> This file is the source of truth for the Tidy Go MVP — update it when the direction changes.

## Session status (2026-08-27, evening, v8.1)

**Shipped v7 → v8 (afternoon):**
- 4-tab office surface: **Pipeline / Bid Generator / Communications / Profile** (Profile restored as Tab 4 in v8 — was a Settings sheet on the Pipeline tab in v7; operator sign-out + org context belongs on a top-level destination, not behind a gearshape)
- Pipeline tab redesigned: **5-bid-status funnel at the top** (Drafts / Sent / Viewed / Won / Lost — matches the web's `/app/prospects` funnel colors and labels), then a segmented control (Prospects | Customers), then the list
- **Per-prospect bid pills** on each prospect row (e.g. "2 sent · 1 won") — derived from a single `bids(status: nil, limit: 200)` fetch; lets the operator see bid activity per lead without drilling in
- **Floating action button (FAB)** over the Prospects list for "+ Add Prospect" — the cold-call wedge CTA is now the loudest button on the screen (the v7 `+` was a small toolbar glyph that was being occluded by a SwiftUI `safeAreaInset` layout bug, so it was effectively invisible)
- Pipeline layout bug fix: the v7 structure used `safeAreaInset(edge: .top)` for the segmented control, which occluded the per-list `NavigationStack`'s navigation bar. v8 puts the NavigationStack at the top level (PipelineTabView) and the segmented control + funnel are content INSIDE that stack
- Extracted shared `EmptyStateView` + `ErrorStateView` to `Sources/Components/EmptyStateView.swift` (was inlined in `CustomerListView.swift`)
- TidyCrew orphan cleanup: removed the auto-generated `ios/TidyCrew/TidyCrew.xcodeproj/` directory on disk and staged the deletion of the tracked TidyCrew source files (the rename on 2026-08-27 had left them in a "deleted in working tree" state)

**Shipped v8 → v8.1 (evening, ~30 min after v8):**
- **Funnel bar GeometryReader fix.** v8's `HStack(spacing: 1) { Rectangle().frame(maxWidth: .infinity).layoutPriority(pct) }` distributed the children EQUALLY (HStack ignores layoutPriority for sizing when all children want infinite width) — Drafts (16/39 = 41%) was rendering at ~80% width. v8.1 wraps the HStack in a GeometryReader and computes each segment's width as `parent.width * (count / total)`. Numbers + visual now agree.
- **No sort UI.** v8's `Menu` (Most recent / A → Z) is gone. Both lists are hard-coded to sort by `createdAt desc` (most recent). Search is the only re-ordering affordance; the operator always wants most-recent anyway. Dead code removed: `ProspectSort` / `CustomerSort` enums, `SortOption` enum, the shared `Picker`-bridging extensions.
- **"+" in the toolbar, not the FAB.** The v8 FAB is gone. The trailing toolbar now has a `Label("New Prospect", systemImage: "plus")` button (mirrors the Bid Generator's `Label("New Bid", systemImage: "plus")` pattern). Only rendered on the Prospects segment — Customers are added on the web via the prospect→customer conversion, not manually on iOS.
- **Funnel is segment-aware.** v8 counted ALL org bids (39 in the seed, across 5 prospects + N customers) which didn't match the 5 prospects shown in the list below. v8.1 filters `allBids` to only the current segment: on Prospects, the funnel counts only `prospectId != null`; on Customers, only `customerId != null`. The header now reads "16 prospect bids" (or "16 customer bids"), not just "16 bids". The funnel total + the sum of the per-row bid pills now match. (Note: the per-prospect pills were already segment-correct — they were keyed by `prospectId`. The funnel was the one piece of the pipeline that was org-wide.)
- **Funnel legend evenly distributed.** v8's `HStack(spacing: 12)` left the 5-item legend left-bound (first item at left edge, rest with 12pt gaps, remaining width empty). v8.1 uses `HStack(spacing: 0) { ForEach { ... .frame(maxWidth: .infinity, alignment: .leading) } }` so each legend item takes 1/5 of the screen width. Labels are distributed across the full width, matching the visual order of the bar segments above.
- **Funnel is always prospect-focused (after user correction, 2026-08-27).** The Pipeline tab IS the prospect pipeline; customers are the downstream converted state, not a parallel entity. So the funnel counts only bids with `prospectId != null`, regardless of which segment (Prospects | Customers) the operator is viewing. The header reads "16 prospect bids" (the entity label is baked in). An earlier v8.1 revision had the funnel switch between prospect + customer counts based on the segmented control; the user correctly pushed back ("the pipeline is prospect focused, and at the end of the pipeline prospects convert to customers"). Removed the `entityLabel` parameter, removed the `filteredBids` segment-switching logic, baked "prospect" into the header text.
- **Per-customer bid pills on customer rows (v8.1, 2026-08-27).** The user noted "Customers need some status pills too." Added `bidCountsByCustomer: [String: [BidStatus: Int]]` (mirrors `bidCountsByProspect`), threaded it through `CustomersListSection` → `CustomerRow`, and reused the existing `BidCountPill` component. Customers now show the same "N sent · M won" pill strip that prospects have.

**Currently broken / known issues (deferred — see "Deferred work" below):**
- `SaveDecisionSheet.swift` still has the OLD bid section (from the v2 M5 office-first MVP). It's not in the active flow anymore (`NewBidWizardView` is), but the file is dead code that should be cleaned up. **Do not call `SaveDecisionSheet` from any new code** — use `NewBidWizardView` instead.
- `ScannerTabView.swift` is no longer in the office surface (the office tabs don't include it). It still exists for the crew tabs (`Today / Schedule / Scanner / Profile`).
- `CustomerListView.swift` is now misleadingly named (it no longer contains a list view; it has `CustomerEditView` + `CustomerDetailView`). Rename to `CustomerDetailView.swift` + `CustomerEditView.swift` in a future polish.
- `BidListView.swift` is also misleadingly named (it's a list view but `BidGeneratorTabView` doesn't use it as a top-level view). Move/rename in a future polish.
- `BuildingListView.swift` is dead code (no top-level tab; nothing references it). Delete in a future polish.

**Deferred work (next session's queue):**
1. `BidEditView` should support `prefillProspectId: String?` (parallel to the existing `prefillCustomerId`). The wizard currently uses the customer picker; explicit prospect prefill is the proper fix.
2. `SaveDecisionSheet.swift` — delete or rewrite for any future use (currently dead code; see above).
3. `Recent Scans` state pills + resume-completion flow. The "Needs customer" / "Needs bid" pills are still specified but not yet implemented.
4. `CustomerDetailView` should add a symmetric Buildings section (mirroring `ProspectDetailView`).
5. `BuildingEditView` with `prefillProspectId` so the prospect detail's "+ Add building" can wire through.
6. File renames: `CustomerListView.swift` → `CustomerDetailView.swift` + `CustomerEditView.swift`; `BidListView.swift` → split or delete. (Out of scope for v8.1 — left a note at the top of each file.)
7. `BuildingListView.swift` + `Scanner/` old flow files — delete the dead code.
8. Full mobile bid generator: guided creation, templates, etc. (post-MVP).
9. **Funnel interactivity** — the v8.1 funnel is read-only. Tapping a funnel segment should jump to the Communications tab filtered to that status (next-session polish, low effort).
10. **Funnel real-time updates** — when a bid's status changes (via the Communications tab's "Mark as sent" etc.), the funnel counts and per-prospect pills should refresh. v8.1 fetches once on tab load; SSE wire is future work.

## Project

Tidy Go is the iOS companion to Tidy (the web app at `../app/`). Tidy is a TidySuite product — new-age janitorial-business OS. **Tidy Go is the prospect-facing tool**: it powers the cold-call → beta cohort wedge.

## Stack (locked)

- **Language:** Swift 5.x, strict mode
- **UI:** SwiftUI (iOS 17+ deployment target — check `project.yml`)
- **Architecture:** UIKit-bridged (UIViewControllerRepresentable) for the AR Scanner; pure SwiftUI for everything else
- **AR:** RoomPlan + ARKit (LiDAR required for real AR; simulator gets a SceneKit placeholder via `ScanPreviewViewController`)
- **Networking:** URLSession + custom JSON Codable wrappers in `Sources/API/`
- **State:** `@StateObject` + `@Published` view models
- **Bundle ID:** `com.tidyhq.go` (was `com.tidyhq.crew`)
- **Display name:** "Tidy Go" (was "TidyCrew")
- **URL scheme:** `tidygo://` (was `tidycrew://`)
- **Brand:** TidySuite primary purple `#663399` everywhere. TidySuite is TAKEN (a different software) — never use it.

## MVP product direction (Tidy Go v8, 2026-08-27)

**The wedge:** the iOS app is the **end-to-end bid generation tool for the cold-call pipeline**. Operator is on-site with a prospect, opens the app, finds/adds the prospect in the **Pipeline** tab, generates a bid in the **Bid Generator** tab (which embeds the AR scanner as a step in its flow), then tracks/sends the bid from the **Communications** tab. The web app is the back-office for the bid pipeline (CRM, accounting, billing, etc.).

**Lifecycle split between iOS and web (locked 2026-08-27 per user clarification):**

- **iOS (field / cold-call wedge)** — the rep in the field captures leads, scans spaces, generates bids, and **marks bids as `won` when the prospect agrees on-site**. The `won` bid status is the rep's "I closed it" signal. The iOS app does NOT auto-convert prospects to customers — that's a back-office action, not a rep action.
- **Web (back-office)** — the office staff take a won prospect and **explicitly promote them to a customer** (typically when the contract is signed or invoicing starts). This is a manual action on the web. The web owns the prospect→customer conversion lifecycle.
- **Bid stays on the prospect** even when status is `won`. The conversion is "promote prospect to customer," not "move bid from prospect to customer." The won bid lives on the prospect until the office creates the customer; if/when the office converts, the bid can be re-linked to the customer (or stay on the prospect as historical context — TBD on the web side).

**Implication for the iOS app:** the `won` status on a bid is terminal for the iOS workflow. Don't try to add an "auto-convert to customer" action when a rep marks a bid `won` — that's not the rep's job. The prospect stays in the Prospects list, the bid shows as `won` in the funnel + per-row pills, and the office handles the rest.

**The 4-tab structure (Leads View, v8 / v8.1 / v8.2):**

The 4-tab view is called the **"Leads View"** (branded, per user 2026-08-27: "no, not Operator — it should be called the Leads View. we're going for a branded voice here"). Renamed from the v8 "Office View" label, which was misleading (the operator isn't necessarily office staff, they're the operator of the business). The branded name describes what the operator DOES (lead-gen via cold-call + bid creation + comms tracking), not who they are.

1. **Pipeline** (Tab 1) — **the prospect pipeline.** Customers are the downstream converted state, not a parallel entity in the pipeline. Three vertical sections, top to bottom:
   - **Bid funnel** at the top — a 5-segment horizontal bar (Drafts / Sent / Viewed / Won / Lost) with a per-status count legend below. The operator's at-a-glance "where are my deals stuck?" check. Colors and labels match the web's `/app/prospects` funnel exactly (locked to the web's `funnelStatusColor` palette). **The bar uses GeometryReader** to compute each segment's width as a fraction of the parent — v8 tried `HStack { .frame(maxWidth: .infinity).layoutPriority(pct) }` and it was wrong (HStack distributes `maxWidth: .infinity` children equally, not by layoutPriority). **The funnel is always prospect-focused** (v8.1): it counts only bids with `prospectId != null`, regardless of which segment the operator is viewing. The header reads "16 prospect bids" — the entity is baked into the text. Customers are not part of the pipeline; they are the end state.
   - **Segmented control** below the funnel — **Prospects** | **Customers**. Switches the list below. The funnel stays the same on both segments (always prospect-focused).
   - **List** below the segmented control. **Prospects:** search + per-row bid pills (e.g. "2 sent · 1 won") so the operator can see bid activity per lead without drilling in. **Customers:** search + tax-exempt pill + per-row bid pills (added v8.1 — customers need status pills too, mirroring the prospect pills). **No sort UI** (v8.1 — the sort menu was removed because search is sufficient and the default sort is always what the operator wants). Both lists are hard-coded to sort by `createdAt desc`.
   - **"+ New Prospect" toolbar button** (v8.1) — a `Label("New Prospect", systemImage: "plus")` in the trailing toolbar, mirroring the Bid Generator's `Label("New Bid", systemImage: "plus")` pattern. **Only on the Prospects segment** (Customers are added on the web via the prospect→customer conversion). Replaces the v8 FAB.
2. **Bid Generator** (Tab 2) — the bid-creation tool. **Includes the AR scanner as a step in the bid generation flow** (NOT a top-level tab). The user flow is: tap "New Bid" → the `NewBidWizardView` opens → pick measurement source (Scan with AR / Manual entry / Skip for now) → `BidEditView` opens with the measurement prefilled as areas (operator picks the customer + building + title + price profile + visits/month) → save as draft. The "send to web" is automatic — same backend as the web reads from. For the MVP, the list view shows in-progress drafts (status=draft) with a "New Bid" button.
3. **Communications** (Tab 3) — the bid tracking surface. **For now: the list of all bids (to be sent, sent, tracked).** Eventually: actual email/SMS communications with prospects. The MVP shows bids filtered by status (Ready to send / Sent / Accepted / Lost / All). Tap a bid → bid detail (existing `BidDetailView`) with the option to "Send" / "Mark as sent" / etc. This is the "did the bid go out?" surface.
4. **Profile** (Tab 4) — user info + org + sign out. **Restored as a top-level tab in v8** (was a Settings sheet on the Pipeline tab in v7). Rationale: the operator's sign-out + org context belongs on a top-level destination, not behind a gearshape button on a non-Profile tab. **v8.2 (2026-08-27):** the .owner role sees a "View" section with a Leads / Crew picker (segmented control) that flips the per-device viewMode toggle (UserDefaults-backed). The owner can preview the Crew View to "see what the crew sees" — a QA / empathy feature. Other roles don't see the picker (their default view is role-based; they can't swap).

**Two views in the iOS app (v8.2, 2026-08-27):**

- **Leads View** — branded name, default for .office + .owner. 4 tabs: Pipeline / Bid Generator / Communications / Profile. The operator runs the lead-gen → bid → comms workflow.
- **Crew View** — default for .crew. 4 tabs: Today / Schedule / Scanner / Profile. The field workers (cleaners) doing the actual work.

**View-mode routing (v8.2):** the role determines the default view, but the .owner role can flip a per-device toggle in the Profile tab to render the Crew View instead. The toggle is stored in UserDefaults; it doesn't sync to the server. Implementation in `Sources/App/AppViewMode.swift` (the `AppViewMode` enum + `AppViewModeStore`); consumed by `ContentView.swift` (which view to render) and `ProfileView.swift` (the picker UI, owner-only).

**Future (per-user role templates):** the org owner will be able to assign each user a custom role template (Tidy system templates — what we think the roles should be). When that ships, `auth.role` becomes per-user and `AppViewMode` becomes the per-device override only. See `app/src/db/schema.ts:members` for the eventual `member_type` + `role` columns that will back the per-user templates.

**The crew view tabs (legacy, kept):** Today / Schedule / Scanner / Profile. The crew's `ManualMeasurementView` (in `Sources/Scanner/`) is the v2 M4 self-contained form that posts a measurement directly to a building — distinct from the office's `BidManualMeasurementView` (in `Sources/Scanner/`) which returns a `ScanResult` for the bid form.

**Pipeline tab data flow (v8):**
- Single NavigationStack at the top level (PipelineTabView).
- Funnel + segmented control + list are content INSIDE that stack (NOT in a `safeAreaInset` — that was the v7 layout bug).
- One fetch on tab load + on pull-to-refresh: `prospects()` + `customers()` + `bids(status: nil, limit: 200)` in parallel via `async let`. Limit=200 matches the web's pipeline query.
- Funnel counts: derived from the bids fetch — group by `status` → 5 buckets (Drafts / Sent / Viewed / Won / Lost). Empty buckets default to 0 so the bar always renders.
- Per-prospect bid pills: derived from the bids fetch — group by `prospectId` + `status` → map of `prospectId → [status: count]`. Only rendered on rows where the prospect has at least one bid.
- NavigationLink(value: prospect/customer) inside the list resolves to `.navigationDestination(for: Prospect.self / Customer.self)` registered on the parent stack. Navigation history is per-tab (a deliberate trade from the v7 per-segment stacks — the operator only navigates prospect/customer detail from one list at a time, so per-segment history was a non-feature).

**Prospect vs Customer:**
- Distinct entities in the DB. The iOS app treats them as separate models (`Prospect` + `Customer`) with separate endpoints. Web owns the prospect→customer conversion lifecycle.
- The `BuildingFull` model has BOTH `customerId` + `prospectId` (nullable). A building is tied to at most one of them.

**New-bid flow (the scanner-in-bid-generator flow, in `NewBidWizardView`):**
- User taps "+ New Bid" in `BidGeneratorTabView` → `NewBidWizardView` opens as a sheet
- The wizard shows 3 options for capturing measurements:
  - **Scan with AR** — opens `ARScannerView` as a `fullScreenCover` on top. On Done, the scanner returns the `ScanResult` (or nil if the user tapped Skip / Demo scan).
  - **Manual entry** — opens `BidManualMeasurementView` as a sheet on top. On Save, returns a `ScanResult` built from the entered sqft + surface breakdown.
  - **Skip for now** — synthesizes an empty `ScanResult` (totalSqft=0, no rooms, no surfaces) and proceeds.
- The wizard hands the `ScanResult` back to the parent via a callback. The parent dismisses the wizard and opens `BidEditView` with the measurement's surfaces prefilled as `BidAreaPayload`s.
- The operator finishes the bid in `BidEditView` (picks customer + building, sets title + profile + visits, reviews areas, saves). The bid is created via POST /api/bids and appears in the Bid Generator's drafts list + (eventually) the Communications tab.

**Recent Scans state pills (per scan completion state) — SPEC ONLY, NOT YET IMPLEMENTED:**
- **"Needs customer"** — scan has a building, but the building has no customer/prospect
- **"Needs bid"** — scan has building + customer/prospect, but no bid yet
- (no pill) — scan is complete (has building + customer/prospect + bid)

## App-version

Currently at version 8.2 (Tidy Go Leads View rename + view-mode swap, 2026-08-27). Earlier versions:
- 8.1: Pipeline tab polish — funnel GeometryReader, + in toolbar, no sort, no FAB — superseded
- 8: Profile-as-Tab-4 + bid funnel + FAB — superseded
- 7: 3-tab office (Pipeline / Bid Generator / Communications) — superseded
- 6: 4-tab office pivot (Pipeline / Scanner / Bid Generator / Profile) — superseded
- 5: office-first MVP (Customers / Buildings / Scanner / Bids) — superseded
- 2a-4: scanner buildout, scanner refactor, office view tabs
- 1: AR scanner spike

## Working rules

1. **NO `@react-pdf/renderer`** — that was a web app rule (the WASM runtime trap in Cloudflare Workers). iOS uses the iOS native PDF stack (UIPrintInteractionController / PDFKit) via `BidPDFPreviewView`. The web app's rule about HTML being the production PDF renderer is web-side only.
2. **NO `TidySuite` branding anywhere** — TidySuite is a real (different) software. The brand is **TidySuite**. Wordmark: "TidySuite" in cursive. Footer: "TidySuite · tidyhq.app".
3. **NO `tidy` typo** — the brand is `tidy` (m-o-P-H-E-U-S). Do not transcribe the brand as anything with the `h`/`o` swapped. This is a cross-project hard rule enforced by the pre-commit typo preflight (`app/scripts/typo-preflight.mjs`).
4. **NO `next build` while `next dev` is up** — web app rule, doesn't apply to iOS. (iOS uses `xcodebuild`.)
5. **NO private API surface in views** — go through `TidyAPIClient` wrappers, not direct URLSession.
6. **NO direct UIView manipulation outside `ARScannerView`** — the AR scanner is the only place that needs UIKit; everything else is SwiftUI.
7. **NO `NavigationLink(value:)` without a matching `navigationDestination(for:)`** — the destination needs to be declared on the same NavigationStack the link is rendered in. In v8 the destinations are on the parent PipelineTabView stack (not per-list), so adding a new entity type means registering a new destination there.
8. **NO hotfixes** — proper fixes only. If a v3 thing was working and v5 broke, fix v5 to match v3's design, don't revert to v3 (cross-project rule).
9. **NO `hasCompleted`/`hasDone` guards without an explicit "tap also works in this state" branch** — the AR scanner's Done button must work in both the AR-active and post-processing-overview states. The user's hand lands on the button they can see.
10. **NO `safeAreaInset(edge: .top)` on a view that contains a `NavigationStack`** — the inset occludes the inner stack's navigation bar. Put the inset's content INSIDE the navigation stack as a regular section (e.g. as the first child of the stack's content), or use a custom title view via `ToolbarItem(placement: .principal)`. (This is the v7→v8 layout fix.)
11. **NO top-level tab for Profile** — wait, v8 reinstated it. **Profile IS a top-level tab** (Tab 4) in v8. The "no top-level Profile" rule from v7 is superseded. (If you need to demote it back to a sheet, ASK first.) **v8.2:** Profile is also where the .owner role's view-mode picker lives (Leads / Crew swap). Don't move the picker elsewhere — Profile is the natural home for org-level settings + sign out + the owner's per-device view controls.

## File layout

```
ios/TidyGo/
  AGENTS.md                    # this file
  README.md                    # build/run instructions
  project.yml                  # xcodegen spec
  TidyGo.xcodeproj/            # generated; don't hand-edit
  Sources/
    App/                       # app shell (ContentView, TidyGoApp)
    Auth/                      # AuthManager, sign-in
    API/                       # Models, Endpoints, TidyAPIClient
    Tabs/
      PipelineTabView.swift            # Tab 1: funnel + segmented Prospects|Customers + lists + FAB
      ProspectListView.swift           # ProspectEditView only (the add/edit sheet); list moved to PipelineTabView in v8
      ProspectDetailView.swift         # Prospect detail + Buildings section (read-only)
      CustomerListView.swift           # CustomerEditView + CustomerDetailView (no list — moved to PipelineTabView in v8); file name is misleading, rename pending
      BuildingListView.swift           # DEAD CODE — no top-level tab; nothing references it
      BidGeneratorTabView.swift        # Tab 2: drafts list + "New Bid" button
      NewBidWizardView.swift           # the scanner-in-bid-generator wizard (Scan/Manual/Skip)
      BidListView.swift                # internal list used by BidGeneratorTabView; file name is misleading
      BidDetailView.swift              # Bid detail (with PDF preview)
      BidEditView.swift                # New-bid form (used by NewBidWizardView)
      BidPDFPreviewView.swift          # WKWebView + UIPrintInteractionController
      CommunicationsTabView.swift      # Tab 3: status filter chips + bid status badges
      ScannerTabView.swift             # (no longer in office tabs; still in crew tabs)
      ProfileView.swift                 # Tab 4: profile (restored as top-level in v8)
      TodayView.swift                   # Crew's Today tab (with ManualMeasurementView)
      ScheduleView.swift                # Crew's Schedule tab
      TwoFactorChallengeView.swift      # 2FA challenge sheet
    Scanner/
      ScannerFlowState.swift           # Old state machine (now mostly unused; NewBidWizardView is the active flow)
      SaveDecisionSheet.swift           # DEAD CODE — replaced by NewBidWizardView. Do not call.
      NewBuildingFormView.swift         # Old "new building" form
      NewBuildingFromScanSheet.swift    # Old scanner→building sheet
      BuildingPickerSheet.swift         # Old building picker
      BidContextSheet.swift             # Old "attach to draft bid" sheet
      NewBidFromScanSheet.swift         # Old "create new bid from scan" sheet
      ManualMeasurementView.swift       # CREW's manual-entry form (posts to /api/buildings/:id/measurements)
      BidManualMeasurementView.swift    # OFFICE's manual-entry sheet (returns ScanResult for bid prefill)
      RecentScansList.swift             # Recent scans (no state pills yet — DEFERRED)
      MeasurementQueuePayload.swift     # Offline cache payload
      ClockInFlowView.swift             # Crew's clock-in flow
      ClockInQueuePayload.swift         # Offline cache payload for clock-in
    Modules/Scanner/
      ARScannerView.swift              # UIKit-bridged AR scanner (the 4-button bottom stack: Done / Manual entry / Skip / Demo scan)
      RoomPlanProcessor.swift           # CapturedRoom → ScanResult (per-room, per-surface)
      USDZExporter.swift                # .usdz export for the 3D model
      ScanPreviewViewController.swift   # Custom QLPreviewController + custom Done button (system 3D overview + SceneKit placeholder)
      ScannerModule.swift               # ScanResult / Surface / Room types
    Modules/OfflineCache/      # offline queue + sync
    Components/
      RoleBasedView.swift               # role-conditional view helper
      EmptyStateView.swift              # empty + error state views (v8 — extracted from CustomerListView)
  Resources/
    Assets.xcassets/           # app icon, brand assets
  Tests/
    TidyGoTests.swift          # endpoint + decoder unit tests
  docs/
    M4-IOS-AR-MOBILE.md        # historical design doc
```

## Common tasks

- **Regenerate the xcodeproj after adding files:** `cd ios/TidyGo && python3 -c "import shutil; shutil.move('TidyGo.xcodeproj', '/tmp/TidyGo.xcodeproj.regen')" && xcodegen --spec project.yml --project .` (the `shutil.move` dance is because xcodegen refuses to overwrite the existing project file; we move the old one out of the way first).
- **Build:** `xcodebuild -project ios/TidyGo/TidyGo.xcodeproj -scheme TidyGo -destination 'generic/platform=iOS Simulator' -configuration Debug build`
- **Test:** `xcodebuild test -project ios/TidyGo/TidyGo.xcodeproj -scheme TidyGo -destination 'platform=iOS Simulator,id=9F8E1ED9-A65F-49CE-A7ED-7723C7D606CB'`

## Common gotchas

- **AR system 3D overview's Done button doesn't fire our callback** — Apple's internal VC hosts the modal; our VC's lifecycle callbacks don't fire on dismissal. Use subview-class polling to detect dismissal (see `ARScannerView.startPostProcessingDismissalPolling()`).
- **SwiftUI sheet + fullScreenCover race** — don't present a sheet at the same time a fullScreenCover is dismissing. The .sheet's setter is called with `false` mid-flight, which can reset state via `discard()`. Defer state changes via `DispatchQueue.main.async` + use a `saveSheetWasPresented` flag to guard the setter.
- **`safeAreaInset(edge: .top)` on a view that contains a `NavigationStack` occludes the inner stack's navigation bar.** Put the inset's content INSIDE the navigation stack (as a child of the stack's content), or use a custom title view via `ToolbarItem(placement: .principal)`. (See rule #10 + the v7→v8 Pipeline tab fix.)
- **mmx-cli outputs JPEG disguised as .png** — convert with `sips -s format png` for iOS asset catalog.
- **xcodeproj hand-edits break fast** — always regenerate via xcodegen after adding files.
- **Simulator has no LiDAR** — the AR scanner's "Demo scan (skip AR)" button synthesizes a ScanResult; the custom `ScanPreviewViewController` shows a SceneKit placeholder for the 3D model. The real 3D model only renders on a device with LiDAR.
- **Pipeline row visual** — when matching the web's Pipeline aesthetic, use the TidySuite purple `#663399` for the funnel + per-prospect pill "Proposal sent" status, with color-coded status pills (Lead=gray, Qualified=blue, Proposal Sent=purple, Won=green, Lost=red). The funnel segment colors are locked to the web's `funnelStatusColor` palette in `app-prospects-overview.ts`: draft=#5E5469, sent=#3B6BA5, viewed=#E8B847, won=#6B9E6E, lost=#C75A3C.

