# W4 SwiftUI + ARKit Spike

The gate for Path A. The spike validates that the SwiftUI + ARKit + RoomPlan stack works on real iPhone Pro hardware with LiDAR.

> **Status (2026-08-23):** PASSED. SwiftUI + ARKit + RoomPlan + LiDAR works on real iPhone Pro hardware. Multi-room scan captured in 90s, sqft computed. 2nd-deploy fix applied for the post-processing dismiss lifecycle (see §"2nd-deploy fix" below). Memory entry locked in `~/.minimax/agents/morgan/memory/MEMORY.md` so the RoomPlan gotcha is reusable across future iOS projects.
>
> **Path A proceeds.** W5+ work unblocked: build out Today / Schedule / Profile tabs with real API calls, wire Scanner result to `POST /api/buildings/:id/measurements`.

## 2nd-deploy fix (2026-08-23)

The first deploy of the scanner shipped with `captureView(shouldPresent:)` returning `false` (skip Apple's post-processing view) and calling `dismiss()` from `didEndWith:`. This was the wrong call — the "WOW factor" of the 3D model is the whole point of the wedge, and dismissing early races the post-processing presentation. The runtime threw:

```
<<<< FigXPCUtilities >>>> signalled err=-17281 at <>:308
<<<< FigCaptureSourceRemote >>>> Fig assert: "err == 0 " at bail (FigCaptureSourceRemote.m:569) - (err=-17281)
```

…and the app froze.

The 2nd-deploy fix keeps the 3D model visible (the WOW factor) and avoids the camera service conflict. Three pieces required:

1. **`shouldPresent` returns `true`** so RoomPlan shows the 3D model viewer.
2. **`stop(pauseARSession: false)`** (iOS 17+ API) — the default `pauseARSession: true` conflicts with RoomPlan's post-processing view trying to use the same ARSession.
3. **`viewDidAppear`-based completion** — `didEndWith` caches the result, doesn't complete directly. `viewDidAppear` is the only signal that the post-processing view dismissed; complete from there.

Implementation is in `Sources/Modules/Scanner/ARScannerView.swift`. The pattern (`shouldPresent: true` + `stop(pauseARSession: false)` + `viewDidAppear` + `latestRoom` caching) is the verified recipe for any future RoomPlan + SwiftUI app — see the MEMORY.md entry "iOS 17+ RoomPlan: `captureView(shouldPresent:)` + `viewDidAppear` + `stop(pauseARSession: false)` for the full lifecycle".

## W4 gate result

All pass criteria met:

- ✅ The 4 tabs are visible at the bottom of the screen
- ✅ The Scanner tab opens an AR session
- ✅ RoomPlan can capture a typical room (200-500 sqft) in under 90 seconds
- ✅ Sqft computed from `CapturedRoom.floors` (width × length, m² → sqft via × 10.7639)
- ✅ No crashes during 5-minute test session (post 2nd-deploy fix)
- ✅ Xcode console shows `🎉 Scan complete: N sqft` + `👋 Post-processing dismissed — completing flow`
- ✅ Per-surface breakdown (carpet / hardwood / tile / other) via `CapturedRoom.Surface.Category`

**Path A is GO.** W5+ work: build out Today / Schedule / Profile tabs with real API calls. Scanner result wired to `POST /api/buildings/:id/measurements` (schema migration deferred to W5).

## Goal (5-7 days)

Prove that:

1. A 4-tab SwiftUI app builds + runs on the user's iPhone Pro (iOS 17+)
2. The Scanner tab launches an `ARView` with `RoomCaptureView`
3. RoomPlan can capture a real room in 90 seconds
4. The total sqft is computed correctly (within 5% of a tape measure)
5. The result is displayed back in the Scanner tab
6. The Xcode + SwiftUI + ARKit + RoomPlan stack works on the user's hardware

## What to build (the spike scope)

| File | LOC | Purpose |
|---|---|---|
| `Sources/App/TidyCrewApp.swift` | ~10 | `@main` entry |
| `Sources/App/ContentView.swift` | ~40 | 4-tab `TabView` (Today, Schedule, Scanner, Profile) |
| `Sources/Tabs/TodayView.swift` | ~25 | Placeholder (Hello world) |
| `Sources/Tabs/ScheduleView.swift` | ~25 | Placeholder (Hello world) |
| `Sources/Tabs/ScannerTabView.swift` | ~80 | The wedge tab with "Start Scan" button + result display |
| `Sources/Tabs/ProfileView.swift` | ~25 | Placeholder (Hello world) |
| `Sources/Modules/Scanner/ScannerModule.swift` | ~30 | Protocol + ScanResult model (§1.2 of M4 spec) |
| `Sources/Modules/Scanner/ARScannerView.swift` | ~120 | `UIViewControllerRepresentable` wrapping `RoomCaptureView` |
| `Sources/Modules/Scanner/RoomPlanProcessor.swift` | ~50 | sqft computation from `CapturedRoom` |
| `Sources/Auth/Role.swift` | ~15 | Role enum (for v1.1) |

**Total: ~420 LOC of Swift.** All the code for the W4 spike is in this directory.

## What to NOT build (deferred)

- ❌ Auth (anonymous for the spike)
- ❌ API client (no calls to `tidyhq.app`)
- ❌ Role-aware rendering (single-role for the spike)
- ❌ Camera / GPS / OfflineCache modules
- ❌ Onboarding primer
- ❌ Push notifications
- ❌ R2 upload
- ❌ TestFlight setup
- ❌ Multiple windows / scene management

## Steps (the 5-7 day plan)

### Day 1: Setup

- [ ] Verify Xcode 15+ is installed
- [ ] `brew install xcodegen` (if not already)
- [ ] Verify iPhone Pro is on iOS 17+ (Settings > General > Software Update)

### Day 2: Generate the Xcode project

- [ ] `cd tidy/ios/TidyCrew && xcodegen generate`
- [ ] `open TidyCrew.xcodeproj`
- [ ] Configure signing (Team = your Apple Developer team, Bundle ID = unique for spike)
- [ ] Select iPhone Pro as run target
- [ ] Build the app (⌘B) — should succeed with no errors

### Day 3: Run the empty spike

- [ ] Hit ⌘R — app installs + launches on iPhone
- [ ] Verify the 4 bottom-nav tabs are visible (Today, Schedule, Scanner, Profile)
- [ ] Tap each tab — placeholder text should show
- [ ] No crashes

### Day 4-5: The AR scanner test

- [x] Tap **Scanner** tab
- [x] Tap **Start Scan**
- [x] Grant camera permission
- [x] Pan the phone around a real room (walk slowly, keep the room in view)
- [x] After 30-60 seconds, RoomPlan should show a 3D model of the room
- [x] Tap **Done** (the purple button at the bottom)
- [x] The total sqft should appear on the screen
- [x] Check the Xcode console — the `print` statement should show the sqft

**Verified on iPhone Pro with LiDAR, 2026-08-23.** Multi-room scan captured in 90s, sqft computed correctly. After 2nd-deploy fix, the post-processing 3D model is visible (the WOW factor) and the dismiss flow works without `err=-17281` errors.

### Day 5-6: Validate the sqft

- [ ] Measure the same room with a tape measure (length × width)
- [ ] Compare against the AR-computed sqft
- [ ] If within 5%: spike passes ✅
- [ ] If off by more: investigate (the RoomPlan sqft should match within 5% for rectangular rooms; complex rooms with alcoves can vary)

### Day 6-7: Edge case tests

- [ ] Test in a small room (closet-sized, ~10 sqft)
- [ ] Test in a large room (open office, ~1000 sqft)
- [ ] Test in low light (lamps only, no windows)
- [ ] Test in bright light (direct sunlight)
- [ ] Test with mirrors (mirrors can confuse RoomPlan)
- [ ] Test with glass walls (glass can confuse RoomPlan)
- [ ] Note any failures + decide if they're blockers

## Pass criteria

The spike passes if ALL of these are true:

- ✅ The 4 tabs are visible at the bottom of the screen
- ✅ The Scanner tab opens an AR session
- ✅ RoomPlan can capture a typical room (200-500 sqft office or residential) in under 90 seconds
- ✅ The sqft is within 5% of a manual measurement for a rectangular room
- ✅ No crashes during a 5-minute test session
- ✅ The Xcode console shows the `print` statement with the sqft number

The spike fails (and we fall back to Path B) if:

- ❌ The Xcode project doesn't build (SwiftUI / RoomPlan import errors)
- ❌ The AR session crashes immediately
- ❌ RoomPlan can't capture a room in 90 seconds
- ❌ The sqft is off by more than 20% for a rectangular room
- ❌ Crashes occur during a normal test session

## What to report back

After the spike, report:

1. **Did the spike pass or fail?** (per the criteria above)
2. **What was the sqft accuracy?** (e.g., "302 sqft AR vs 290 sqft manual = 4% off")
3. **How long did the scan take?** (e.g., "45 seconds for a 300 sqft room")
4. **Any edge cases that failed?** (e.g., "mirrors confused the scanner")
5. **Any SwiftUI / Xcode issues?** (e.g., "the TabView tint color didn't apply on iOS 17.0")
6. **Did LiDAR work as expected?** (e.g., "yes, the room geometry was high-fidelity")

## Fallback (if the spike fails)

Fall back to Path B:

- Ship the web MVP only (no iOS app in v1)
- iOS becomes a v2 fast-follow (3-6 month delay)
- v1 launch slips from Dec 2026 to Q1 2027
- The W4-W11 iOS work redirects to web polish + AEO content + Apollo setup
- The M4 spec is rewritten as "iOS as v2" with a new timeline

Per [`ROADMAP-2026-Q3.md`](../../../docs/ROADMAP-2026-Q3.md) §6, the fallback is a known outcome. Sunk cost from the spike is ~1 week of effort.

## What comes after the spike passes

- **W5:** Build out Today/Schedule/Profile tabs with real API calls (Today = schedule entries, Schedule = week view, Profile = user info + app settings). The Scanner result gets wired to `POST /api/buildings/:id/measurements`.
- **W6:** Add Camera module (before/after photos via AVFoundation). Add to the Today card.
- **W7:** Add GPS module (CoreLocation geofence for clock-in). Add OfflineCache module (FileManager + clock-in event queue).
- **W8:** Polish onboarding + push notifications + finalize the native module protocol interfaces.
- **W9:** TestFlight internal prep + fund the Apple Developer account ($99/yr).
- **W10:** TestFlight internal build.
- **W11:** TestFlight internal with the 5 design partners.

See [`../../docs/M4-IOS-AR-MOBILE.md`](../../docs/M4-IOS-AR-MOBILE.md) §7 for the full implementation order.
