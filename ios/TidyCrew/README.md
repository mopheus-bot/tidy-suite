# Tidy Crew — iOS app

> **Status (2026-08-23):** W4 SwiftUI + ARKit spike. The 4 bottom-nav tabs are scaffolded. The **Scanner** tab is the only one with real functionality (the AR scanner wedge). The other 3 tabs (Today, Schedule, Profile) are placeholders for the spike — they get built out in W5+.
>
> **Architecture:** native SwiftUI, 4 bottom-nav tabs, no WKWebView. Role-aware (crew / office / owner per `members.type`). Native modules are protocol-first (§1.2 of the M4 spec) for the v2 React Native port.
>
> **Spike goal:** prove that SwiftUI + ARKit + RoomPlan + LiDAR works on the user's real iPhone Pro. If the spike passes, Path A proceeds. If not, fall back to Path B (web-only, iOS as v2 fast-follow).

## Quick start (the spike)

### Prerequisites

- macOS 13+ (Ventura or later)
- Xcode 15+ (download from the App Store — free)
- An iPhone Pro with LiDAR (iPhone 12 Pro or later) for the AR scanner
- [XcodeGen](https://github.com/yonaskolb/XcodeGen): `brew install xcodegen`
- An Apple Developer account (the user already has one — unfunded is fine for the spike; free personal team provisioning covers W1-W10 dev + on-device test)

### Generate the Xcode project

```bash
cd /Users/mo/Documents/tidy-software/tidy/ios/TidyCrew
xcodegen generate
```

This creates `TidyCrew.xcodeproj` from `project.yml`. The `.xcodeproj` is git-ignored — always regenerate from `project.yml`.

### Open in Xcode

```bash
open TidyCrew.xcodeproj
```

### Configure signing

1. In Xcode, click the `TidyCrew` project in the navigator
2. Select the `TidyCrew` target
3. Go to **Signing & Capabilities** tab
4. **Uncheck** "Automatically manage signing" (we'll do it manually for the spike)
5. Set **Team** to your Apple Developer team (the unfunded one is fine)
6. Set **Bundle Identifier** to something unique for the spike, e.g. `com.tidyhq.crew.spike`
7. Re-check "Automatically manage signing" — Xcode will create the personal team provisioning profile

### Run the spike

1. Connect your iPhone Pro via USB
2. Trust the Mac on the iPhone (one-time)
3. In Xcode, select your iPhone as the run target (top bar, next to the play button)
4. Hit ⌘R (or click the play button)
5. The app installs + launches on your phone
6. Tap the **Scanner** tab (the viewfinder SF Symbol)
7. Tap **Start Scan**
8. Pan your phone around a real room — RoomPlan captures walls, doors, windows, furniture
9. Tap **Done** (the purple button at the bottom)
10. The total sqft appears on the screen + prints to the Xcode console

### What the spike proves

- ✅ SwiftUI + `TabView` + 4 bottom-nav tabs work on iOS 17+
- ✅ ARKit + RoomPlan can capture a real room in under 90 seconds
- ✅ The sqft computation is within 5% of a tape measure
- ✅ The user can move around the room without losing the AR session
- ✅ The Xcode + SwiftUI + ARKit + RoomPlan stack works on the user's hardware

### What the spike does NOT do

- ❌ Auth (the spike is anonymous — no sign-in)
- ❌ API calls to `tidyhq.app` (the other 3 tabs are placeholders)
- ❌ Role-aware design (the spike is single-role)
- ❌ R2 upload (the sqft is logged to console + shown on screen, not persisted)
- ❌ Camera / GPS / OfflineCache modules (only the scanner module is built for the spike)
- ❌ Onboarding primer (no permission prompts in the spike)
- ❌ Push notifications
- ❌ TestFlight setup

### After the spike passes

- **W5:** Build out Today/Schedule/Profile tabs with real API calls
- **W5:** Wire the Scanner result to `POST /api/buildings/:id/measurements`
- **W6:** Add Camera module (before/after photos)
- **W7:** Add GPS module (clock-in geofence)
- **W7:** Add OfflineCache module (read cache + clock-in event queue)
- **W8:** Polish onboarding + push notifications + native module protocol finalization
- **W9:** TestFlight internal prep + fund the Apple Developer account ($99/yr)
- **W11:** TestFlight internal with the 5 design partners

See `docs/SPIKE.md` for the full W4 spike steps + pass criteria.

## Project layout

```
ios/TidyCrew/
├── project.yml               # XcodeGen config (generates TidyCrew.xcodeproj)
├── README.md                 # this file
├── .gitignore                # ignores build/, DerivedData/, *.xcodeproj/, etc.
├── docs/
│   └── SPIKE.md              # the W4 spike steps + pass criteria
└── Sources/
    ├── App/
    │   ├── TidyCrewApp.swift           # @main entry
    │   ├── ContentView.swift           # the 4-tab TabView
    │   └── TidyCrew.entitlements       # capabilities (empty for v1)
    ├── Tabs/
    │   ├── TodayView.swift             # bottom-nav tab 1 (placeholder)
    │   ├── ScheduleView.swift          # bottom-nav tab 2 (placeholder)
    │   ├── ScannerTabView.swift        # bottom-nav tab 3 (the wedge)
    │   └── ProfileView.swift           # bottom-nav tab 4 (placeholder)
    ├── Modules/
    │   └── Scanner/
    │       ├── ScannerModule.swift     # protocol (§1.2 of M4 spec)
    │       ├── ARScannerView.swift     # ARView + RoomPlan
    │       └── RoomPlanProcessor.swift # sqft computation
    └── Auth/
        └── Role.swift                  # role enum (for v1.1)
```

The `Sources/Modules/Scanner/` directory has the only real native module in the spike. The other 3 modules (Camera, GPS, OfflineCache) are scaffolded in W5+.

## Brand

Tidy / TidySuite. Not TidySuite. The app icon, color scheme, and copy all use the Tidy brand. The primary color is the Tidy purple (`#663399` / iOS `Color.purple` is close enough for the spike; we'll tune to the exact brand color in W5).

## M4 spec source of truth

[`../../docs/M4-IOS-AR-MOBILE.md`](../../docs/M4-IOS-AR-MOBILE.md) — the canonical spec. The README + the spike + the code all derive from §1-§9 of the M4 spec. When in doubt, read the spec.
