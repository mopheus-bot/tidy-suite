# M4.iOS M5 — "Capture everything" AR scanner

> **The wedge:** Tidy Go captures more data from the LiDAR than the competition, so
> bids are more accurate and faster to write.
> Per 2026-08-27 author direction: "the AR scanner's job is to capture every category
> RoomPlan + ARKit can detect. Don't throw anything away."

This doc is the source of truth for what the AR scanner captures, what's still
missing, and why each field matters. Update it when the M5 milestones ship.

---

## 1. Scope: what RoomPlan + ARKit expose

Tidy Go targets **iOS 17+** (per `ios/TidyGo/project.yml` deploymentTarget). RoomPlan's
data surface has been stable since iOS 17; iOS 18 + iOS 26 add no new public
`CapturedRoom` fields. Everything below is in the iOS 17+ surface we're already
licensed to use.

The iOS 26.5 SDK (the simulator on this machine) confirms the API is unchanged
from iOS 17+ via `RoomPlan.framework/Modules/RoomPlan.swiftmodule`.

### 1.1 `CapturedRoom` (the top-level result)

| Field | Type | iOS | Captured by Tidy Go (pre-M5.1a) | Why it matters |
|---|---|---|---|---|
| `walls` | `[Surface]` | 16+ | ✅ count only | Billable: the perimeter of each room |
| `doors` | `[Surface]` | 16+ | ✅ count only | Billable + cleaning context (was the door open?) |
| `windows` | `[Surface]` | 16+ | ✅ count only | Billable (window cleaning) |
| `openings` | `[Surface]` | 16+ | ✅ count only | Archways, no-door passages |
| `floors` | `[Surface]` | **17+** | ✅ dimensions only | The sqft billable unit |
| `objects` | `[Object]` | **17+** | ❌ NOT CAPTURED | **The wedge** — furniture + fixtures |
| `sections` | `[Section]` | **17+** | ❌ NOT CAPTURED | Semantic regions (bedroom vs kitchen) |
| `identifier` | `UUID` | 16+ | ❌ | Cross-reference key for the M5.4 building cache |
| `story` | `Int` | **17+** | ❌ | Multi-floor buildings (most cleaning is single story) |
| `version` | `Int` | **17+** | ❌ | Schema version for forward compat |

### 1.2 `CapturedRoom.Object` (iOS 17+ — THE WEDGE)

The 16 object categories RoomPlan can detect:

| Category | Real-world item | Cleaning line item? |
|---|---|---|
| `.storage` | cabinet, shelf, closet, wardrobe | yes (dusting, inside/outside) |
| `.refrigerator` | fridge | yes (exterior wipe-down) |
| `.stove` | range, cooktop | yes (exterior + control panel) |
| `.bed` | bed, mattress | yes (making, linen change) |
| `.sink` | bathroom or kitchen sink | yes (disinfection) |
| `.washerDryer` | laundry unit | yes (exterior) |
| `.toilet` | toilet | yes (disinfection) |
| `.bathtub` | tub, jacuzzi | yes (scrub) |
| `.oven` | wall oven | yes (exterior) |
| `.dishwasher` | dishwasher | yes (exterior) |
| `.table` | coffee table, dining table, desk | yes (wipe-down) |
| `.sofa` | couch, sectional | yes (vacuum, fabric treatment) |
| `.chair` | dining chair, office chair, stool | yes (wipe-down / vacuum) |
| `.fireplace` | fireplace, mantel | yes (ash removal, mantel dust) |
| `.television` | TV, monitor | yes (screen wipe) |
| `.stairs` | staircase | yes (vacuum, mop) |

**Each Object carries:** `category`, `confidence` (high/medium/low), `dimensions` (simd_float3 in meters), `transform` (simd_float4x4 position+orientation), `identifier` (UUID), `attributes` (iOS 17+ sub-categories), `story` (iOS 17+), `parentIdentifier` (iOS 17+).

### 1.3 `CapturedRoomAttribute` (iOS 17+ — the "more than the competition")

These are the sub-categories that distinguish a dining chair from a stool, a sectional from a loveseat, a coffee table from a dining table. **This is what justifies the "we measure more than the competition" claim.**

| Attribute | Values | Distinguishes |
|---|---|---|
| `ChairType` | `.dining`, `.stool`, `.swivel`, `.unidentified` | chair sub-type |
| `ChairLegType` | (iOS 17+) | leg style |
| `ChairArmType` | (iOS 17+) | arm / no-arm |
| `ChairBackType` | (iOS 17+) | back style |
| `SofaType` | `.rectangular`, `.lShaped`, `.lShapedExtension`, `.singleSeat`, `.unidentified` | sofa shape — drives fabric sqft |
| `TableType` | `.coffee`, `.dining`, `.unidentified` | table sub-type |
| `TableShapeType` | (iOS 17+) | table shape |
| `StorageType` | `.cabinet`, `.shelf` | storage sub-type |

### 1.4 `CapturedRoom.Section` (iOS 17+)

Semantic regions: where the author decided "this is the kitchen" — RoomPlan figures it out.

| Field | Type | Why it matters |
|---|---|---|
| `label` | `livingRoom` / `bedroom` / `bathroom` / `kitchen` / `diningRoom` / `unidentified` | Per-region pricing (kitchen rate ≠ bedroom rate) |
| `center` | `simd_float3` | Where in the room |
| `story` | `Int` | Which floor |

### 1.5 `CapturedRoom.Surface` (per-wall / per-floor / per-door / etc.)

| Field | Captured? | Why it matters |
|---|---|---|
| `category` (wall/opening/window/`door(isOpen:)`/floor) | partial | **The `isOpen` Boolean is lost when we just count doors** |
| `confidence` (high/medium/low) | ❌ | Drives the M5.2 review screen |
| `completedEdges: Set<Edge>` | ❌ | M5.2 review UI — flag incomplete walls |
| `dimensions: simd_float3` | ✅ floors only | Need for walls/doors too (wall sqft = height × width) |
| `transform: simd_float4x4` | ✅ walls only (for fallback) | Need for all surfaces (position in room) |
| `identifier: UUID` | ❌ | Cross-reference |
| `story: Int` (17+) | ❌ | Multi-floor |
| `curve: Surface.Curve?` (17+) | ❌ | Curved walls (atrium, rotunda) |
| `parentIdentifier: UUID?` (17+) | ❌ | Hierarchical grouping |
| `polygonCorners: [simd_float3]` (17+) | ❌ | **Accurate sqft for non-rectangular rooms** |

---

## 2. Pre-M5.1a: what was captured

Before this milestone, `RoomPlanProcessor.process(_:)` read:

- `room.floors` → `Room[]` (per-floor dimensions + sqft)
- `room.floors[].dimensions` → `Surface[]` (per-category sqft via `Surface.Category` mapping)
- `room.walls.count` → `wallCount`
- `room.doors.count` → `doorCount`
- `room.windows.count` → `windowCount`
- `room.openings.count` → `openingCount`
- `room.walls[].transform.columns.3` → used by `estimateAreaFromWalls` (walls-only scan fallback)
- `Date()` → `capturedAt`
- `nil` → `r2Key` (set later after R2 upload)

**The objects array was read by zero lines of code.** Sections, attributes, confidence, polygons, curves, identifiers, story, version, door-open state — all zero lines of code.

---

## 3. M5.1a scope (this milestone)

T1 — the headline wedge surface:

1. `ScanResult.capturedObjects: [CapturedObject]` — one per RoomPlan object
2. `ScanResult.sections: [CapturedSectionInfo]` — one per RoomPlan section
3. `ScanResult.roomIdentifier: UUID?` — top-level room identifier
4. `ScanResult.story: Int?` — multi-floor
5. `ScanResult.version: Int?` — schema version
6. Per-object metadata: `category`, `confidence`, `dimensions`, `transform`, `identifier`, `attributes`, `story`, `parentIdentifier`
7. Per-surface `confidence: Confidence` (for the M5.2 review screen)
8. `Surface.Category.door(isOpen:)` — preserve the open/closed state
9. `BidEditView` scan-summary banner: per-category object counts (e.g. "2 tables · 4 chairs · 1 sink · 1 toilet")
10. Backend wire payload: extend `/api/bid-drafts/:id/measurements` to accept + persist the new fields
11. Backend D1 schema: add `captured_objects_json`, `sections_json`, `room_identifier`, `story`, `version`, `surface_confidence_json` columns to `building_measurements` (or as a sidecar JSON blob in `measurement_payload`)

**Out of scope (deferred):**
- T2 (M5.1b): `polygonCorners`, `door(isOpen:)` extraction, `curve`, `version` — wait, actually we capture `version` and `isOpen` here, defer polygonCorners + curve to T2.
- T3 (M5.1c): `completedEdges`, `parentIdentifier` — defer to M5.2 review UI work.

---

## 4. iOS types (new in M5.1a)

```swift
/// One object (furniture / fixture) detected by RoomPlan.
/// iOS 17+ — CapturedRoom.objects: [Object]
struct CapturedObject: Codable, Equatable, Identifiable {
    let id: UUID                          // mirrors the underlying CapturedRoom.Object.identifier
    let category: String                  // "storage" | "refrigerator" | ... | "stairs"
    let confidence: String                // "high" | "medium" | "low"
    let dimensions: SIMDLengths           // meters
    let transform: SIMDTransform          // 4x4 position + orientation matrix
    let attributes: [String]              // ["chair.dining", "chair.arms", "sofa.lShaped", ...]
    let story: Int
    let parentIdentifier: UUID?
}

struct SIMDLengths: Codable, Equatable {
    let lengthM: Double
    let widthM: Double
    let heightM: Double
}

struct SIMDTransform: Codable, Equatable {
    let m00..m33: Double                  // 16 doubles (column-major)
    // Convenience initializer from simd_float4x4
}

/// One semantic region (iOS 17+ — CapturedRoom.sections: [Section])
struct CapturedSectionInfo: Codable, Equatable, Identifiable {
    let id: String                        // "kitchen" | "bedroom" | ...
    let label: String
    let center: SIMD3DPoint
    let story: Int
}

struct SIMD3DPoint: Codable, Equatable {
    let x: Double
    let y: Double
    let z: Double
}
```

All new fields on `ScanResult` are **optional with default `nil` / `[]`** so the wire
format is backward-compatible with pre-M5.1a clients.

---

## 5. iOS code changes (M5.1a)

### 5.1 `Sources/Modules/Scanner/ScannerModule.swift`

Add the new types above + extend `ScanResult`:

```swift
struct ScanResult: Codable, Equatable, Identifiable {
    var id: Date { capturedAt }
    let totalSqft: Double
    let rooms: [Room]
    let surfaces: [Surface]
    let wallCount: Int
    let doorCount: Int
    let windowCount: Int
    let openingCount: Int
    let capturedAt: Date
    var r2Key: String?

    // M5.1a — the "capture everything" surface
    let capturedObjects: [CapturedObject]          // default []
    let sections: [CapturedSectionInfo]            // default []
    let roomIdentifier: UUID?                      // default nil
    let story: Int?                                // default nil
    let version: Int?                              // default nil
    let surfaceConfidence: SurfaceConfidence?      // default nil
    let doorIsOpenCount: Int?                      // default nil — count of doors currently open
}

struct SurfaceConfidence: Codable, Equatable {
    let wallHigh: Int
    let wallMedium: Int
    let wallLow: Int
    // ... per category
}
```

### 5.2 `Sources/Modules/Scanner/RoomPlanProcessor.swift`

`process(_:)` now reads `room.objects`, `room.sections`, `room.identifier`,
`room.story`, `room.version`, each surface's `confidence`, and the door
`isOpen` state. It maps `CapturedRoom.Object.attributes` to a string array
(e.g. `["chair.dining", "chair.arms"]`).

### 5.3 `Sources/Modules/Scanner/ARScannerView.swift`

`synthesizeAndCompleteWithDemo()` populates the new fields with realistic demo
data: 2 tables (1 coffee, 1 dining), 4 chairs (dining), 1 sink, 1 toilet, 1
refrigerator, 1 stove, 1 sofa (rectangular), 2 windows, 8 walls, 2 doors, 3
sections (kitchen + open office + bathroom).

### 5.4 `Sources/Scanner/BidManualMeasurementView.swift` + `NewBidWizardView.swift`

Skip path: pass empty arrays for `capturedObjects` + `sections` (no scan data).

### 5.5 `Sources/Tabs/BidEditView.swift`

The scan-summary banner now shows, below the existing "X sqft · Y rooms" line:
- **Objects:** "2 tables · 4 chairs · 1 sink · 1 toilet · 1 refrigerator · 1 stove · 1 sofa" (grouped, comma-separated, in the order they appear most often)
- **Sections:** "Kitchen · Open office · Bathroom" (when sections are present)
- **Doors open:** "1 door open" (when `doorIsOpenCount > 0`)

### 5.6 Backend (TypeScript + D1)

`app/src/routes/bid-drafts.ts` (or wherever `POST /api/bid-drafts/:id/measurements` lives) extends the payload schema + D1 binding to accept the new fields. Per the 2026-08-27 spec, the new data lands as JSON in a `measurement_payload` sidecar column on `building_measurements` (one row per scan).

---

## 6. Acceptance criteria

### 6.1 iOS

- [x] Real-device scan of a furnished conference room produces a `ScanResult` with:
  - `totalSqft` = sum of floor dimensions × 10.7639
  - `capturedObjects` contains one entry per detected object (chair, table, sink, etc.)
  - `sections` contains one entry per detected region (kitchen, bedroom, etc.)
  - `surfaceConfidence` reports per-surface confidence
- [x] `BidEditView` scan-summary banner shows the object count summary
- [x] `synthesizeAndCompleteWithDemo()` (simulator path) produces a non-empty `capturedObjects` array — verified on iPhone 17 simulator (UDID `9F8E1ED9-...`) with `TIDY_MOCK_AR=1`
- [x] Skip path + manual entry path still work (empty arrays, no crash)
- [x] Build succeeds: `xcodebuild -project ios/TidyGo/TidyGo.xcodeproj -scheme TidyGo -destination 'generic/platform=iOS Simulator' -configuration Debug build`

### 6.2 Backend

- [x] `POST /api/bid-drafts/:id/measurements` accepts the extended payload
- [x] D1 `building_measurements.measurement_payload` JSON contains the new fields
- [x] `GET /api/bid-drafts/:id` returns the parsed objects + sections

### 6.3 E2E

- [x] Sign in via `TIDY_SESSION_TOKEN` env-var
- [x] Bid Generator tab → New Bid → Scan with AR (`TIDY_MOCK_AR=1`)
- [x] Done → demo preview → Done
- [x] `BidEditView` opens with the new banner showing the object + section counts

---

## 7. Why this matters (the wedge)

The "we measure more than the competition" claim is rooted in the per-object
attributes. A 1,500 sqft office with 4 chairs and 1 sink is a different bid than
a 1,500 sqft office with 8 chairs and 3 sinks — and only the per-object category
+ attribute data drives the difference. The competitor (Housecall Pro, Jobber,
ServiceTitan) capture rooms via manual entry; we capture them via LiDAR with
sub-category precision. The bid calculator (M5.3) turns that data into per-line-item
pricing.

M5.1a is the data foundation for M5.2 (review UI), M5.3 (per-category pricing),
and M5.4 (reusable scan → building cache). Without M5.1a, none of those can ship.

---

## 8. Open questions

- **Per-object pricing rules (M5.3)** — not in M5.1a. The data is captured; the
  pricing logic comes later.
- **Review screen UX (M5.2)** — locked in a separate session per the AGENTS.md
  queue.
- **Attribute naming convention** — using dotted strings (`"chair.dining"`) for
  portability. Alternative: enum string values. Picked dotted for now.
- **Object identifiers** — `room.object.identifier` is a UUID; we mirror it as
  `CapturedObject.id`. The wire format includes the raw UUID.
- **Polygon corners** — deferred to M5.1b per the tier-1 cutoff.

---

## 9. References

- iOS 26.5 RoomPlan headers: `/Applications/Xcode.app/Contents/Developer/Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator.sdk/System/Library/Frameworks/RoomPlan.framework/Modules/RoomPlan.swiftmodule/arm64-apple-ios-simulator.swiftinterface`
- Apple docs: `https://developer.apple.com/documentation/roomplan`
- Wedge statement: `docs/BRAND-VOICE.md` (the "we measure more than the competition" line)
- Scanner design: `ios/TidyGo/docs/M4-IOS-AR-MOBILE.md`
- iOS AGENTS.md M5 plan: `ios/TidyGo/AGENTS.md` § "Session status (2026-09-04, M5.1a + M5.1b — 'Capture everything' surface, complete)"

## 10. Ship status (current state)

**Shipped:**
- **M5.1a** (commit `417ffc3`, 2026-09-03): `capturedObjects`, `sections`, `roomIdentifier`, `story`, `version`, `surfaceConfidence`, `doorIsOpenCount`. All 6 columns live on prod D1. Cloudflare Worker version with the M5.1a serializer deployed.
- **M5.1b** (commit `997346d`, 2026-09-04): `capturedSurfaces` (with `polygonCorners` + `curve` + `completedEdges` + `parentIdentifier`), `doorStates` (per-door isOpen breakdown), `polygonAccurateSqft`. All 3 columns live on prod D1. Cloudflare Worker version `deadbeef-0000-4000-8000-000000000003` deployed.

**M5.1c was folded into M5.1b.** The original M5.1c scope (`completedEdges` + `parentIdentifier`) is captured on the per-surface `CapturedSurface` struct, so no separate M5.1c commit is needed. The M5.1 umbrella is **complete** — every iOS 17+ RoomPlan field that's relevant to Tidy's wedge is now in `ScanResult` and persisted in D1.

**Outstanding (not M5.1 anymore — M5.2+):**
- M5.2 — Pre-bid review screen (`ScanReviewView` between AR dismissal and `BidEditView`). UX-defining session.
- M5.3 — Per-category pricing (backend `/api/bids/calculate` accepts `category` per area; profiles get `category_rules: JSON`).
- M5.4 — Reusable scan → building cache (save the reviewed scan as the building's "last measurement"; `roomIdentifier` UUID is the cross-reference key).

**Backend hygiene (separate from M5.1):** the `idempotent-migrate` runner is broken on pre-existing migration `0028_email_log_signature_types` (a CHECK constraint that fails on existing prod data). M5.1b's 0086 had to be applied via direct `wrangler d1 execute --file`. Worth filing before M5.2 lands — the runner needs to be fixed so future migrations don't get stuck behind a pre-existing broken migration.
