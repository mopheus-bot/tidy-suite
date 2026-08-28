# AGENTS.md — Tidy Go (iOS)

> Read by AI coding agents (Morgan Getkin, Codex, Cursor) and humans.
> Defines the rules + current product direction for the iOS app.
> This file is the source of truth for the Tidy Go MVP — update it when the direction changes.

## Session status (2026-08-27, end of day)

**Shipped this session:**
- 3-tab office surface: **Pipeline / Bid Generator / Communications** (the Scanner is no longer a top-level tab — it's a step inside the Bid Generator's "New Bid" wizard)
- Pipeline tab: segmented control **Prospects | Customers**, search, sort, color-coded status pills (`ProspectStatusPill` — Lead / Qualified / Proposal sent / Won / Lost)
- Prospect data model + endpoints (GET/POST/PATCH/DELETE on `/api/prospects/:id`)
- Prospect detail page with a Buildings section (read-only list)
- Bid Generator tab: in-progress drafts list + "New Bid" button → opens `NewBidWizardView`
- `NewBidWizardView` — the scanner-in-bid-generator flow with three measurement source options
- AR scanner split: Done / Manual entry / Skip / Demo scan (4 separate buttons, not bundled)
- `BidManualMeasurementView` — form for entering total sqft + surface breakdown, returns a `ScanResult` via callback
- `Communications` tab: status filter chips (Ready to send / Sent / Accepted / Lost / All) + bid status badges
- Profile moved out of main nav → accessible via a "Settings" button in the Pipeline tab's toolbar

**Currently broken / known issues (deferred — see "Deferred work" below):**
- `SaveDecisionSheet.swift` still has the OLD bid section (from the v2 M5 office-first MVP). It's not in the active flow anymore (`NewBidWizardView` is), but the file is dead code that should be cleaned up. **Do not call `SaveDecisionSheet` from any new code** — use `NewBidWizardView` instead.
- `ScannerTabView.swift` is no longer in the office surface (the office tabs don't include it). It still exists for the crew tabs (`Today / Schedule / Scanner / Profile`).

**Deferred work (next session's queue):**
1. `BidEditView` should support `prefillProspectId: String?` (parallel to the existing `prefillCustomerId`). The wizard currently uses the customer picker; explicit prospect prefill is the proper fix.
2. `SaveDecisionSheet.swift` — delete or rewrite for any future use (currently dead code; see above).
3. `Recent Scans` state pills + resume-completion flow. The "Needs customer" / "Needs bid" pills are still specified but not yet implemented.
4. `CustomerDetailView` should add a symmetric Buildings section (mirroring `ProspectDetailView`).
5. `BuildingEditView` with `prefillProspectId` so the prospect detail's "+ Add building" can wire through.
6. Full mobile bid generator: guided creation, templates, etc. (post-MVP).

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

## MVP product direction (Tidy Go end-to-end bid generation, 2026-08-27)

**The wedge:** the iOS app is the **end-to-end bid generation tool for the cold-call pipeline**. Operator is on-site with a prospect, opens the app, finds/adds the prospect in the **Pipeline** tab, generates a bid in the **Bid Generator** tab (which embeds the AR scanner as a step in its flow), then tracks/sends the bid from the **Communications** tab. The web app is the back-office for the bid pipeline (CRM, accounting, billing, etc.).

**The 3-tab structure (office / owner view):**

1. **Pipeline** (Tab 1) — the prospect/customer pipeline. Segmented control: **Prospects** | **Customers**. Both lists searchable, sortable, default = most recent. Each row shows a **status pill** (`ProspectStatusPill`: Lead / Qualified / Proposal sent / Won / Lost, color-coded). Tap → detail page. Detail page has a **Buildings** section (the building list is no longer top-level). Profile is accessible via a "Settings" button in the Pipeline tab's nav bar (not a top-level tab for the MVP).
2. **Bid Generator** (Tab 2) — the bid-creation tool. **Includes the AR scanner as a step in the bid generation flow** (NOT a top-level tab). The user flow is: tap "New Bid" → the `NewBidWizardView` opens → pick measurement source (Scan with AR / Manual entry / Skip for now) → `BidEditView` opens with the measurement prefilled as areas (operator picks the customer + building + title + price profile + visits/month) → save as draft. The "send to web" is automatic — same backend as the web reads from. For the MVP, the list view shows in-progress drafts (status=draft) with a "New Bid" button.
3. **Communications** (Tab 3) — the bid tracking surface. **For now: the list of all bids (to be sent, sent, tracked).** Eventually: actual email/SMS communications with prospects. The MVP shows bids filtered by status (Ready to send / Sent / Accepted / Lost / All). Tap a bid → bid detail (existing `BidDetailView`) with the option to "Send" / "Mark as sent" / etc. This is the "did the bid go out?" surface.

**The crew view tabs (legacy, kept):** Today / Schedule / Scanner / Profile. The crew's `ManualMeasurementView` (in `Sources/Scanner/`) is the v2 M4 self-contained form that posts a measurement directly to a building — distinct from the office's `BidManualMeasurementView` (in `Sources/Scanner/`) which returns a `ScanResult` for the bid form.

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

Currently at version 7 (Tidy Go end-to-end bid generation, 2026-08-27). Earlier versions:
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
7. **NO `NavigationLink(value:)` without a matching `navigationDestination(for:)`** — the destination needs to be declared on the stack.
8. **NO hotfixes** — proper fixes only. If a v3 thing was working and v5 broke, fix v5 to match v3's design, don't revert to v3 (cross-project rule).
9. **NO `hasCompleted`/`hasDone` guards without an explicit "tap also works in this state" branch** — the AR scanner's Done button must work in both the AR-active and post-processing-overview states. The user's hand lands on the button they can see.
10. **NO top-level tab for Profile in the MVP** — Profile is accessible via a "Settings" button in the Pipeline tab's nav bar. Don't re-add it as a top-level tab unless the user asks.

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
      PipelineTabView.swift            # Tab 1: Prospects | Customers segmented
      ProspectListView.swift           # Prospects list + ProspectStatusPill + ProspectEditView
      ProspectDetailView.swift         # Prospect detail + Buildings section (read-only)
      CustomerListView.swift           # Customers list (existing, pre-2026-08-27)
      CustomerDetailView.swift         # Customer detail (no Buildings section yet — DEFERRED)
      BuildingListView.swift           # (no longer a top-level tab; file kept for reference)
      BidGeneratorTabView.swift        # Tab 2: drafts list + "New Bid" button
      NewBidWizardView.swift           # the scanner-in-bid-generator wizard (Scan/Manual/Skip)
      BidListView.swift                # (superseded; BidGeneratorTabView uses this internally)
      BidDetailView.swift              # Bid detail (with PDF preview)
      BidEditView.swift                # New-bid form (used by NewBidWizardView)
      BidPDFPreviewView.swift          # WKWebView + UIPrintInteractionController
      CommunicationsTabView.swift      # Tab 3: status filter chips + bid status badges
      ScannerTabView.swift             # (no longer in office tabs; still in crew tabs)
      ProfileView.swift                 # Profile sheet (accessed via Settings button in Pipeline)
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
    Components/                # shared SwiftUI components (RoleBasedView, etc.)
  Resources/
    Assets.xcassets/           # app icon, brand assets
  Tests/
    TidyGoTests.swift          # endpoint + decoder unit tests
  docs/
    M4-IOS-AR-MOBILE.md        # historical design doc
```

## Common tasks

- **Regenerate the xcodeproj after adding files:** `cd ios/TidyGo && python3 -c "import shutil; shutil.move('TidyGo.xcodeproj', '/tmp/TidyGo.xcodeproj.regen')" && xcodegen --spec project.yml --project .`
- **Build:** `xcodebuild -project ios/TidyGo/TidyGo.xcodeproj -scheme TidyGo -destination 'generic/platform=iOS Simulator' -configuration Debug build`
- **Test:** `xcodebuild test -project ios/TidyGo/TidyGo.xcodeproj -scheme TidyGo -destination 'platform=iOS Simulator,id=9F8E1ED9-A65F-49CE-A7ED-7723C7D606CB'`

## Common gotchas

- **AR system 3D overview's Done button doesn't fire our callback** — Apple's internal VC hosts the modal; our VC's lifecycle callbacks don't fire on dismissal. Use subview-class polling to detect dismissal (see `ARScannerView.startPostProcessingDismissalPolling()`).
- **SwiftUI sheet + fullScreenCover race** — don't present a sheet at the same time a fullScreenCover is dismissing. The .sheet's setter is called with `false` mid-flight, which can reset state via `discard()`. Defer state changes via `DispatchQueue.main.async` + use a `saveSheetWasPresented` flag to guard the setter.
- **mmx-cli outputs JPEG disguised as .png** — convert with `sips -s format png` for iOS asset catalog.
- **xcodeproj hand-edits break fast** — always regenerate via xcodegen after adding files.
- **Simulator has no LiDAR** — the AR scanner's "Demo scan (skip AR)" button synthesizes a ScanResult; the custom `ScanPreviewViewController` shows a SceneKit placeholder for the 3D model. The real 3D model only renders on a device with LiDAR.
- **Pipeline row visual** — when matching the web's Pipeline aesthetic, use the TidySuite purple `#663399` for "Lead" rows, with color-coded status pills (Lead=gray, Qualified=blue, Proposal Sent=purple, Won=green, Lost=red).

