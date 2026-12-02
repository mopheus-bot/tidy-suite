# TidyGo (iOS)

TidyGo is the iOS companion to the TidySuite web app, and it is the field-facing half of the product. A sales rep opens it on site, finds the prospect in the Pipeline tab, walks around the space with the phone camera to scan the room, reviews what the scanner detected, and turns that scan into a priced bid proposal — all without leaving the phone. The bid is written to the same backend the web app reads from, so the office picks up exactly where the rep left off.

## Platform and toolchain

| Concern | Choice |
|---|---|
| Language | Swift 5.x (`SWIFT_VERSION: "5.9"`), strict mode |
| UI | SwiftUI, iOS 17+ deployment target (per `project.yml`) |
| Architecture | UIKit-bridged (`UIViewControllerRepresentable`) for the AR scanner; pure SwiftUI for everything else |
| AR | RoomPlan + ARKit (LiDAR required for real AR; the simulator gets a SceneKit placeholder) |
| Networking | URLSession + custom JSON Codable wrappers in `Sources/API/` |
| State | `@StateObject` + `@Published` view models |
| Bundle ID | `com.tidyhq.go` |
| Display name | "Tidy Go" |
| URL scheme | `tidygo://` |
| Brand | TidySuite primary purple `#663399` everywhere. TidySuite is taken by a different software — never use it. |
| Project generation | XcodeGen from `project.yml`; `TidyGo.xcodeproj` is generated and git-ignored |

`project.yml` sets `deploymentTarget: iOS 17.0`, `IPHONEOS_DEPLOYMENT_TARGET: "17.0"`, `SWIFT_STRICT_CONCURRENCY: minimal`, `PRODUCT_BUNDLE_IDENTIFIER: com.tidyhq.go`, and `MARKETING_VERSION: "0.4.0"`. The app declares `UIRequiredDeviceCapabilities: [arkit]` and requires the camera, location, and photo-library usage descriptions.

**RoomPlan capability by OS version.**The deployment target is iOS 17+, so `room.objects` is always available and no `#available` checks are needed for object detection.

| iOS version | RoomPlan basic (walls/floors/doors/windows) | RoomPlan objects (tables, chairs, sinks, toilets, etc.) |
|---|---|---|
| iOS 16 | yes | no — original RoomPlan SDK |
| iOS 17 | yes | yes — `CapturedRoom.objects` lands, along with the `pauseARSession: false` API |
| iOS 18 | yes | yes — same surface as 17 |
| iOS 26 | yes | yes — full surface available |

### Working rules

1. **No `@react-pdf/renderer`.**That was a web-app rule (the WASM runtime trap in Cloudflare Workers). iOS uses the native PDF stack (`UIPrintInteractionController` / PDFKit) via `BidPDFPreviewView`.
2. **No TidySuite branding anywhere.**The brand is TidySuite. Wordmark: "TidySuite" in cursive. Footer: "TidySuite · tidyhq.app".
3. **No private API surface in views.**Go through the `TidyAPIClient` wrappers, not direct URLSession.
4. **No direct UIView manipulation outside `ARScannerView`.**The AR scanner is the only place that needs UIKit; everything else is SwiftUI.
5. **No `NavigationLink(value:)` without a matching `navigationDestination(for:)`.**The destination must be declared on the same `NavigationStack` the link is rendered in. The destinations live on the parent `PipelineTabView` stack (not per-list), so adding a new entity type means registering a new destination there.
6. **No `safeAreaInset(edge: .top)` on a view that contains a `NavigationStack`.**The inset occludes the inner stack's navigation bar. Put the inset's content inside the navigation stack as a regular section (for example as the first child of the stack's content), or use a custom title view via `ToolbarItem(placement: .principal)`.
7. **Profile IS a top-level tab**(Tab 4). An earlier revision demoted it to a sheet; that was reversed, and the rule is not to move it back without asking. Profile is also where the owner's view-mode picker lives — do not move the picker elsewhere.
8. **No hotfixes — proper fixes only.**If an earlier design was working and a later one broke it, fix the later one to match the earlier design's intent; do not revert to the earlier implementation.

## Project layout

```
ios/TidyGo/
  README.md                    # build/run instructions
  project.yml                  # xcodegen spec
  TidyGo.xcodeproj/            # generated; git-ignored; don't hand-edit
  Sources/
    App/                       # app shell (ContentView, TidyGoApp, AppViewMode)
    Auth/                      # AuthManager, sign-in
    API/                       # Models, Endpoints, TidyAPIClient
    Tabs/                      # PipelineTabView, NewBidWizardView, BidEditView, ...
    Scanner/                   # manual-entry sheets, offline queue payloads
    Modules/Scanner/           # ARScannerView, RoomPlanProcessor, ScanReviewView
    Modules/Camera/            # before/after photo capture
    Modules/GPS/               # clock-in geofence
    Modules/OfflineCache/      # offline queue + sync
    Components/                # RoleBasedView, EmptyStateView
  Resources/
    Assets.xcassets/           # app icon, brand assets
  Tests/
    TidyGoTests.swift          # endpoint + decoder unit tests
  docs/
    SPIKE.md, SESSION-*.md, ...
```

Selected files and what they own:

- `Sources/App/TidyGoApp.swift` — `@main` entry point; owns the `AuthManager` as a `@StateObject` and handles `onOpenURL` for magic links.
- `Sources/App/ContentView.swift` — decides which top-level view (Leads View or Crew View) to render.
- `Sources/App/AppViewMode.swift` — the `AppViewMode` enum + `AppViewModeStore`.
- `Sources/Auth/AuthManager.swift` — the single source of truth for "who is signed in."
- `Sources/API/TidyAPIClient.swift`, `Endpoints.swift`, `Models.swift` — the network layer.
- `Sources/Tabs/PipelineTabView.swift` — Tab 1: funnel + segmented Prospects/Customers + lists.
- `Sources/Tabs/BidGeneratorTabView.swift` — Tab 2: drafts list + "New Bid" button.
- `Sources/Tabs/NewBidWizardView.swift` — the scanner-in-bid-generator wizard (Scan / Manual / Skip).
- `Sources/Tabs/BidEditView.swift` — the new-bid form.
- `Sources/Tabs/BidPDFPreviewView.swift` — `WKWebView` + `UIPrintInteractionController`.
- `Sources/Tabs/CommunicationsTabView.swift` — Tab 3: status filter chips + bid status badges.
- `Sources/Tabs/ProfileView.swift` — Tab 4: profile, org, sign-out, owner-only view-mode picker.
- `Sources/Modules/Scanner/ARScannerView.swift` — the UIKit-bridged AR scanner, and the `ScanPreviewViewController` class (the custom `QLPreviewController` with its own Done button, plus a SceneKit placeholder for the simulator).
- `Sources/Modules/Scanner/RoomPlanProcessor.swift` — `CapturedRoom` → `ScanResult`, per room and per surface.
- `Sources/Modules/Scanner/ScannerModule.swift` — the `ScanResult` / `Room` / `Surface` / `Captured*` types.
- `Sources/Modules/Scanner/USDZExporter.swift` — `.usdz` export for the 3D model.
- `Sources/Modules/Scanner/ScanReviewView.swift` + `ScanReviewState.swift` — the post-scan review screen, its include/exclude state machine, and the `ScanReviewSidecar` payload.
- `Sources/Modules/Scanner/LiveARSheet.swift` — the live bottom sheet that floats over the AR scanner, driven by `LiveARSheetModel`.
- `Sources/Scanner/BidManualMeasurementView.swift` — the office's manual-entry sheet; returns a `ScanResult` for bid prefill.
- `Sources/Scanner/ManualMeasurementView.swift` — the crew's manual-entry form; posts a measurement directly to a building.
- `Sources/Scanner/MeasurementQueuePayload.swift`, `ClockInQueuePayload.swift` — offline cache payloads.
- `Sources/Scanner/SaveDecisionSheet.swift` — **dead code**, replaced by `NewBidWizardView`. Do not call it.
- `Sources/Tabs/BuildingListView.swift` — **dead code**; no top-level tab references it.
- `Sources/Tabs/CustomerListView.swift` — misleadingly named; it contains `CustomerEditView` + `CustomerDetailView`, not a list. A rename is pending.
- `Sources/Tabs/BidListView.swift` — misleadingly named; it is an internal list used by `BidGeneratorTabView`.

> **Note on the file tree.**The AR design document that the project layout points at under `ios/TidyGo/docs/` is **not present**in this repository — the iOS-local `docs/` folder contains `SPIKE.md` and three session logs (`SESSION-*.md`) instead. The canonical AR design spec lives in the repository-level `docs/` folder (the file whose name ends `-IOS-AR-MOBILE.md`). Likewise, there is no separate `ScanPreviewViewController.swift` file; that class is defined inside `ARScannerView.swift`.

**Regenerate the Xcode project after adding files.**xcodegen refuses to overwrite an existing project file, so move the old one out of the way first:

```bash
cd ios/TidyGo && python3 -c "import shutil; shutil.move('TidyGo.xcodeproj', '/tmp/TidyGo.xcodeproj.regen')" && xcodegen --spec project.yml --project .
```

**Asset gotcha.**Some image-generation tooling emits JPEG data with a `.png` filename. Convert before dropping into the iOS asset catalog:

```bash
sips -s format png <input> --out <output>
```

## What the app does

### The wedge

The iOS app is the end-to-end bid-generation tool for the cold-call pipeline. The rep is on site with a prospect, opens the app, finds or adds the prospect in **Pipeline**, generates a bid in **Bid Generator**(which embeds the AR scanner as one step in its flow), then tracks and sends the bid from **Communications**. The web app is the back office for the pipeline (CRM, accounting, billing).

### Lifecycle split between iOS and web (locked 2026-08-27)

- **iOS (field / cold-call wedge)**— the rep in the field captures leads, scans spaces, generates bids, and **marks bids as `won` when the prospect agrees on-site**. The `won` status is the rep's "I closed it" signal. The iOS app does NOT auto-convert prospects to customers; that is a back-office action.
- **Web (back office)**— office staff take a won prospect and **explicitly promote them to a customer**, typically when the contract is signed or invoicing starts. The web owns the prospect→customer conversion lifecycle.
- **A bid stays on the prospect even when its status is `won`.**The conversion is "promote prospect to customer," not "move bid from prospect to customer." The won bid lives on the prospect until the office creates the customer.

Consequence for the iOS app: `won` is terminal for the iOS workflow. Don't add an "auto-convert to customer" action when a rep marks a bid `won` — that is not the rep's job. The prospect stays in the Prospects list, the bid shows as `won` in the funnel and the per-row pills, and the office handles the rest.

### The two views

- **Leads View**— the default for the `.office` and `.owner` roles. Four tabs: Pipeline / Bid Generator / Communications / Profile.
- **Crew View**— the default for the `.crew` role. Four tabs: Today / Schedule / Scanner / Profile, for field workers doing the actual cleaning.

**View-mode routing.**The role determines the default view, but the `.owner` role can flip a per-device toggle in the Profile tab to render the Crew View instead. The toggle is stored in `UserDefaults` and is not synced to the server. The implementation is the `AppViewMode` enum + `AppViewModeStore` in `Sources/App/AppViewMode.swift`, consumed by `ContentView.swift` (which view to render) and `ProfileView.swift` (the owner-only picker UI).

Longer term, the org owner will be able to assign each user a custom role template. When that ships, `auth.role` becomes per-user and `AppViewMode` becomes only the per-device override.

### Pipeline (Tab 1)

Customers are the downstream converted state, not a parallel entity in the pipeline. Three vertical sections, top to bottom:

- **Bid funnel**— a 5-segment horizontal bar (Drafts / Sent / Viewed / Won / Lost) with a per-status count legend below. Colors and labels match the web's `/app/prospects` funnel exactly, locked to the web's `funnelStatusColor` palette in `app/src/routes/app-prospects-overview.ts`: draft `#5E5469`, sent `#3B6BA5`, viewed `#E8B847`, won `#6B9E6E`, lost `#C75A3C`. **The bar uses `GeometryReader`**to compute each segment's width as a fraction of the parent — an earlier revision used `HStack { .frame(maxWidth: .infinity).layoutPriority(pct) }` and it was wrong, because `HStack` distributes `maxWidth: .infinity` children equally rather than by `layoutPriority`. **The funnel is always prospect-focused**: it counts only bids with `prospectId != null`, regardless of which segment the operator is viewing, and the header reads "16 prospect bids". Customers are not part of the pipeline; they are the end state.
- **Segmented control**— Prospects | Customers. Switches the list below. The funnel stays the same on both segments.
- **List**— **Prospects:**search plus per-row bid pills (e.g. "2 sent · 1 won") so the operator can see bid activity per lead without drilling in. **Customers:**search plus tax-exempt pill plus per-row bid pills. There is **no sort UI**— both lists are hard-coded to sort by `createdAt desc`, because search is sufficient and the default sort is what the operator wants anyway. The "+ New Prospect" toolbar button (`Label("New Prospect", systemImage: "plus")`, mirroring the Bid Generator's `Label("New Bid", systemImage: "plus")`) is rendered **only on the Prospects segment**; customers are added on the web via the prospect→customer conversion.

**Pipeline tab data flow:**

- A single `NavigationStack` at the top level (`PipelineTabView`). The funnel, segmented control, and list are content *inside* that stack, not in a `safeAreaInset` — the inset approach was the layout bug that occluded the inner stack's navigation bar.
- One fetch on tab load and on pull-to-refresh: `prospects` + `customers` + `bids(status: nil, limit: 200)` in parallel via `async let`. The limit matches the web's pipeline query.
- Funnel counts are derived from the bids fetch: group by `status` into 5 buckets (Drafts / Sent / Viewed / Won / Lost). Empty buckets default to 0 so the bar always renders.
- Per-prospect bid pills are derived from the same fetch: group by `prospectId` + `status` into a map of `prospectId → [status: count]`. Only rendered on rows where the prospect has at least one bid.
- `NavigationLink(value: prospect/customer)` resolves to `.navigationDestination(for: Prospect.self / Customer.self)` registered on the parent stack. Navigation history is per-tab, a deliberate trade from an earlier per-segment-stack design — the operator only navigates into prospect/customer detail from one list at a time, so per-segment history was not a feature.

**Prospect vs Customer.**They are distinct entities in the database with separate endpoints and separate iOS models. The `BuildingFull` model has BOTH `customerId` and `prospectId` (nullable); a building is tied to at most one of them.

### Bid Generator (Tab 2)

The bid-creation tool. The AR scanner is a step *inside* the bid generation flow, not a top-level tab. The flow:

1. The rep taps "New Bid" in `BidGeneratorTabView`; `NewBidWizardView` opens as a sheet.
2. The wizard offers three measurement sources:
   - **Scan with AR**— opens `ARScannerView` as a `fullScreenCover`. On Done, the scanner returns the `ScanResult` (or nil if the rep tapped Skip).
   - **Manual entry**— opens `BidManualMeasurementView` as a sheet. On Save, it returns a `ScanResult` built from the entered sqft and surface breakdown.
   - **Skip for now**— synthesizes an empty `ScanResult` (`totalSqft = 0`, no rooms, no surfaces) and proceeds.
3. The wizard hands the `ScanResult` back to the parent via a callback. The parent dismisses the wizard and opens `BidEditView` with the measurement's surfaces prefilled as `BidAreaPayload`s.
4. The rep finishes the bid in `BidEditView` (picks customer and building, sets title, profile, and visits per month, reviews areas, saves). The bid is created via `POST /api/bids` and appears in the Bid Generator's drafts list, and eventually in Communications.

The "send to web" is automatic — it is the same backend the web app reads from. For the MVP the list view shows in-progress drafts (`status = draft`) with a "New Bid" button.

`BidEditView` accepts four prefill parameters: `prefillCustomerId: String?`, `prefillAreas: [BidAreaPayload]`, `prefillFromScan: ScanResult?`, and `prefillFromReview: ScanReviewState?`. When `prefillFromScan` is present, the Areas section renders a read-only "Scanned" banner at the top (purple viewfinder, total sqft, and per-category counts for rooms, surfaces, walls, doors, windows, and openings). When `prefillAreas` is empty but `prefillFromScan.totalSqft > 0` (a walls-only scan), it seeds a single "Total" area row so the form is not completely empty. An empty scan shows "Empty scan — no rooms, surfaces, walls, doors, or windows detected" so the operator is not left guessing.

A `prefillProspectId` parameter (parallel to `prefillCustomerId`) is still outstanding — the wizard's customer picker treats prospects as customers for the MVP, and explicit prospect prefill is the proper fix.

### Communications (Tab 3)

The bid-tracking surface: the list of all bids (to be sent, sent, tracked), eventually expanding into real email/SMS communications with prospects. The MVP shows bids filtered by status (Ready to send / Sent / Accepted / Lost / All). Tapping a bid opens `BidDetailView`, with "Send" / "Mark as sent" and similar actions. This is the "did the bid go out?" surface.

### Profile (Tab 4)

User info, org, and sign-out. Also the home of the owner's view-mode picker (Leads / Crew swap). Sign-out and org context belong on a top-level destination, not behind a gear-shaped button on another tab.

### Recent Scans state pills — specified, not yet implemented

- **"Needs customer"**— the scan has a building, but the building has no customer or prospect.
- **"Needs bid"**— the scan has a building and a customer/prospect, but no bid yet.
- **No pill**— the scan is complete (building + customer/prospect + bid).

### Planned, not yet built

- **Pre-bid review screen**— a full-screen `ScanReviewView` between AR dismissal and `BidEditView`, listing every detected item grouped by category (Walls, Floors, Tables/Desks, Chairs, Windows, Toilets, Sinks, …) with checkboxes, defaulting to checked. The same view re-opens as a sheet from a "Manage scanned items" button in `BidEditView`. The operator's include/exclude decisions pass through to per-category pricing via `ReviewedItem` / `ScanReviewState` / `ScanReviewSidecar`. The design is documented in the repository-level `docs/` folder (the file whose name ends `-SCAN-REVIEW.md`).
- **Per-category pricing**— the backend's `POST /api/bids/calculate` accepts a `category` per area; `BidAreaPayload` gains a `category: String?` field; price profiles get a `category_rules: JSON` column on `price_profiles`, keyed by category name to `{ unit, rate, min, max }`. The bid preview then shows the per-category breakdown, so the operator can see why a bid is $4,200.
- **Reusable scan → building cache**— save the reviewed scan as the building's "last measurement" so future bids on the same building prefill from the cache instead of requiring a re-scan. The room's `identifier` UUID is the cross-reference key.

### Gotchas

- **SwiftUI sheet + fullScreenCover race**— don't present a sheet at the same time a fullScreenCover is dismissing. The `.sheet` setter is called with `false` mid-flight, which can reset state via `discard`. Defer state changes via `DispatchQueue.main.async` and use a `saveSheetWasPresented` flag to guard the setter.

## The AR scanning pipeline

### What gets captured

RoomPlan detects walls, floors, doors, windows, and openings — what it has detected by default since iOS 16. On iOS 17+ it also detects furniture and fixtures through `CapturedRoom.objects: [Object]`, across 16 categories: `.storage`, `.refrigerator`, `.stove`, `.bed`, `.sink`, `.washerDryer`, `.toilet`, `.bathtub`, `.oven`, `.dishwasher`, `.table`, `.sofa`, `.chair`, `.fireplace`, `.television`, `.stairs`. Per-region data comes from `room.sections`, with 6 semantic labels (kitchen, bedroom, and so on).

The point of capturing everything is that the operator walks the room once, every measurable item becomes a line item on the bid, and the operator reviews and unchecks what doesn't apply.

### The `ScanResult` model

`ScanResult` (`Sources/Modules/Scanner/ScannerModule.swift`) is `Codable, Equatable, Identifiable`. Its fields:

- `id: Date` — derived from `capturedAt`; microsecond precision, so two scans in the same session produce different IDs.
- `totalSqft: Double` — total floor area, summed across all floor surfaces.
- `rooms: [Room]`, `surfaces: [Surface]` — per-room dimensions and the surface breakdown by category (carpet, hardwood, tile, other).
- `wallCount`, `doorCount`, `windowCount`, `openingCount: Int` — capture counts, so the bid form can show a meaningful summary even when no floor surfaces came through (a common partial-scan pattern: walls and doors only).
- `capturedAt: Date`, `r2Key: String?` — capture timestamp and the R2 key for the exported `.usdz` file.
- `capturedObjects: [CapturedObject]` — one entry per furniture/fixture RoomPlan detected (category, label, dimensions).
- `sections: [CapturedSectionInfo]` — one entry per semantic region, which is what drives per-room pricing later (a kitchen rate is not a bedroom rate).
- `roomIdentifier: UUID?`, `story: Int?`, `version: Int?` — the top-level `CapturedRoom` identity. The identifier is the cross-reference key for the building cache.
- `doorIsOpenCount: Int?` — the rollup of open doors.
- `capturedSurfaces: [CapturedSurface]`, `doorStates: [DoorState]`, `polygonAccurateSqft: Double?` — per-surface metadata, per-door state, and polygon-accurate area.

Supporting types in the same file: `CapturedObject`, `SIMDLengths`, `SIMDTransform`, `CapturedSectionInfo`, `SIMD3DPoint`, `SurfaceConfidence`, `CapturedSurface`, `CapturedSurfaceCurve`, `DoorState`.

### Polygon-accurate area

A bounding box over-counts non-rectangular rooms (L-shaped offices, atriums, rotundas). For those, area is computed with the 3D shoelace formula over `Surface.polygonCorners` (iOS 17+) rather than the bounding box, and the per-surface `curve` (iOS 17+) captures atriums and curved walls. `completedEdges` and `parentIdentifier` carry the per-surface topology.

When no polygon corners are present, the total falls back to the bounding-box value.

There is a fallback for the opposite problem: RoomPlan sometimes detects a floor surface but reports its `dimensions` as `(0, 0, 0)` — the floor was seen visually but could not be measured. Without a fallback the bid form opens with "Scanned 0 sqft" even after a successful room scan. The `estimateAreaFromWalls(_:)` helper in `RoomPlanProcessor.swift` handles this: when the floor surfaces give 0 area but walls were detected, it computes the floor footprint from the walls' positions' bounding box (`transform.columns.3` translation). Rough, but orders of magnitude better than 0.

### Backend payload

The scan reaches the backend through the existing measurement endpoint (`POST /api/bid-drafts/:id/measurements`). `building_measurements` carries the added columns `captured_surfaces`, `door_states`, and `polygon_accurate_sqft`. All new columns are nullable with safe defaults, so older clients that post the measurement payload keep working and newer fields are ignored on ingest.

### Session lifecycle rules

**Rule: the scanner's Done button must work in both the AR-active and the post-processing-overview states.**The user's hand lands on the button they can see. Concretely: **no `hasCompleted` / `hasDone` guards without an explicit "tap also works in this state" branch.**

Two bugs came out of getting this wrong, and the fixes are worth stating because the wrong versions look correct.

**Bug 1 — the Done-button race.**`didTapDone` previously set `hasCompleted = true` *before* calling `captureSession.stop`, which made `didEndWith`'s `guard !self.hasCompleted` return early. `pendingResult` was never populated, the 2s safety net fell through to `completeWithResult(nil)`, and the wizard dismissed with no measurement. The correct double-fire guard is `hasCalledOnComplete` in `fireOnCompleteAfterOverviewDismissal`, not `hasCompleted`. The premature `hasCompleted = true` was removed from `didTapDone`'s AR-active branch and `didEndWith` sets it instead. A `hasCompleted` short-circuit was also added to the 2s safety net as belt-and-suspenders.

**Bug 2 — the post-processing polling race.**Polling previously fired `onComplete` the first time it found Apple's 3D overview "not visible," which collapsed the AR view before Apple had a chance to present the overview (Apple's presentation is async; commonly more than 0.2s). The scanner now tracks `overviewHasBeenVisible` and only fires when the overview was visible at least once and then disappeared. A new 5s safety net force-completes if the overview never appears, so the user isn't stuck on a blank AR view.

**Simulator path.**On the simulator, `captureSession.stop` is a no-op (no LiDAR) and `didEndWith` never fires. The simulator's Done button previously fell through the 2s safety net to `completeWithResult(nil)` → `flow.discard` → the wizard dismissed with no result. Now `#if targetEnvironment(simulator)` routes to `synthesizeAndCompleteWithDemo`, so the simulator Done button matches real-device behaviour: 3D preview → tap Done on the preview → save-decision sheet. A separate "Demo scan (simulator)" button was removed once Done handled the simulator path; the helper is now used only by the simulator branch of `didTapDone`.

**Escape hatches.**Manual entry and Skip stay on the scanner view above Done. Both are still useful on real devices — manual measurements when LiDAR cannot scan, and scaffolding a draft without numbers.

**Gotcha: the AR overview's Done button does not fire our callback.**Apple's internal view controller hosts the modal; our view controller's lifecycle callbacks do not fire on dismissal. The workaround is subview-class polling to detect dismissal — see `ARScannerView.startPostProcessingDismissalPolling`.

### Live scan overlay

`LiveARSheet.swift` renders a bottom sheet over the AR scanner while the operator is still scanning: a mini-list per room that updates in real time as RoomPlan detects new sections and objects, driven by `LiveARSheetModel` (in `ScanReviewState.swift`). The operator watches the list grow while walking the space, so by the time they tap Done they already know what the review screen will show.

### Post-scan review

`ScanReviewView` + `ScanReviewState` group every detected item by category, default everything to included, and let the operator toggle items off before the bid is priced. `ScanReviewState.makeSidecar` produces a `ScanReviewSidecar` carrying the full scan plus the operator's decision set, edited dimensions, edited sub-types, and a low-confidence count — that sidecar is what the backend stores alongside the bid.

## Authentication

`Sources/Auth/AuthManager.swift` is the single source of truth for "who is signed in". It lives at the app root (injected via `@StateObject` in `TidyGoApp`) and is read via `@EnvironmentObject` in the views.

**The flow:**

1. **App launch**— call `GET /api/me`. If 200, populate user/org/role and set `isSignedIn = true`. If 401, leave everything nil and set `isSignedIn = false`, and `SignInView` shows up.
2. **Sign-in**— call the appropriate endpoint (`POST /api/auth/sign-in/email` or `POST /api/crew/magic-link/verify`), then `GET /api/me` to fetch the user/org/role. Set `isSignedIn = true`.
3. **Sign-out**— call `POST /api/auth/sign-out`, clear all `@Published` state, set `isSignedIn = false`. `URLSession`'s `HTTPCookieStorage.shared` is cleared by the better-auth sign-out response, which sets the cookie with `Max-Age=0`.

**Session persistence.**The session cookie lives in `URLSession`'s shared `HTTPCookieStorage`. The iOS app does **not**persist anything locally — the cookie *is* the persistence (HttpOnly, 30-day `Max-Age`). This matches the web app, where the browser's cookie storage is the persistence layer too.

**Two-factor.**When the user has 2FA enabled, sign-in returns 200 with `twoFactorRedirect: true` and `twoFactorMethods: ["totp"]`. The app then shows the 6-digit TOTP challenge (`TwoFactorChallengeView`) and posts the code to `POST /app/2fa-challenge/verify`, which proxies to better-auth's `/api/auth/two-factor/verify-totp`. The proxy exists because that endpoint requires an `Origin` header for `trustedOrigins`, and iOS `URLSession` does not send one — a direct call returns `403 MISSING_OR_NULL_ORIGIN`. On 200 the endpoint sets the session cookie.

**Magic links (crew flow).**`POST /api/crew/magic-link/request` sends an email containing a `tidygo://magic-link?token=...` URL. Tapping it opens the app, and `TidyGoApp.onOpenURL` forwards to `AuthManager.handleMagicLinkCallback`, which calls `POST /api/crew/magic-link/verify` and signs the user in. The callback only treats a URL as a magic link when the scheme is `tidygo` and the host is `magic-link`.

**Automation affordance.**The `TIDY_SESSION_TOKEN` environment variable injects a `tidy.session_token` cookie into `HTTPCookieStorage` at app launch, bypassing the sign-in screen. See the recipe under Testing.

## Testing

### Build

```bash
xcodebuild -project ios/TidyGo/TidyGo.xcodeproj -scheme TidyGo -destination 'generic/platform=iOS Simulator' -configuration Debug build
```

### Unit tests

```bash
xcodebuild test -project ios/TidyGo/TidyGo.xcodeproj -scheme TidyGo -destination 'platform=iOS Simulator,id=9F8E1ED9-A65F-49CE-A7ED-7723C7D606CB'
```

`Tests/TidyGoTests.swift` is a pure-Swift unit test target (no network, no UIKit). These are *shape* tests — a string compared against an expected value — and they run in under a second. They lock in:

- The `Endpoint` URL builder produces the expected paths, query params, and methods for every case.
- The `Codable` decoders in `Models.swift` produce the expected structs from realistic backend JSON.
- The `Org.iOSRole` mapping returns the expected `Role` enum for the four (type × role) combinations the iOS app cares about.
- The magic-link URL parser extracts the token correctly and ignores non-magic-link URLs.
- The geofence / haversine helpers behave (inside radius, outside radius, zero radius means disabled).
- The offline-cache types round-trip through `Codable` and honour their TTL assignments.
- The capture-everything decoders (`CapturedObject`, `CapturedSectionInfo`, `SurfaceConfidence`, `CapturedSurface`, `DoorState`, `ScanResult`) match their in-memory shapes, including the legacy-payload defaults.
- `ScanReviewState` builds one item per detected object and surface, defaults everything to included, toggles idempotently, and produces a `ScanReviewSidecar` that round-trips through `Codable`.

The test target is declared in `project.yml` as `TidyGoTests` (`bundle.unit-test`, bundle ID `com.tidyhq.go.tests`) and depends on the `TidyGo` target.

### AR testing affordances

Two environment variables make the AR path automatable:

- `TIDY_MOCK_AR` — forces the synthesized-demo AR path. On the simulator it defaults to mock (`TIDY_MOCK_AR=0` forces real); on a device it defaults to real (`TIDY_MOCK_AR=1` forces mock).
- `TIDY_SESSION_TOKEN` — injects a `tidy.session_token` cookie at app launch, bypassing the sign-in screen.

Passing them to a simulator:

```bash
xcrun simctl launch <udid> com.tidyhq.go TIDY_MOCK_AR=1
```

On a device, use `xcrun devicectl device process launch --env TIDY_MOCK_AR=1`.

The full recipe — fetching a session token from the sign-in endpoint, then launching the simulator with both variables set:

```bash
TOKEN=$(curl -s -i -X POST 'https://tidyhq.app/api/auth/sign-in/email' \
  -H 'Content-Type: application/json' -H 'Origin: https://tidyhq.app' \
  -d '{"email":"...","password":"..."}' \
  | grep -i '^set-cookie: tidy.session_token=' | head -1 \
  | sed 's/.*tidy.session_token=//; s/;.*//' \
  | python3 -c 'import sys, urllib.parse; print(urllib.parse.unquote(sys.stdin.read().strip()))')
SIMCTL_CHILD_TIDY_SESSION_TOKEN="$TOKEN" \
SIMCTL_CHILD_TIDY_MOCK_AR=1 \
xcrun simctl launch <udid> com.tidyhq.go
```

### What automation can and cannot cover

The simulator has no LiDAR, so it exercises the synthesized-demo path rather than real scanning; the real 3D model only renders on a device with LiDAR. The `TIDY_MOCK_AR` switch is what makes that path reachable on real hardware for testing.

On-device verification of the scan-summary banner is a manual step on a physical device, not something the simulator can stand in for. What *can* be automated is the payload round-trip: the backend POST/GET of the full scan payload (per-object data, per-section data, per-surface polygon metadata, per-door state) is verified with a direct request against the API.
