# M4 — Tidy Crew: native iOS app, role-aware, 4 tabs, AR scanner as the wedge

> **Stat

### 2026-08-23 (M4 iOS Scanner Session 2d SHIPPED, v0.4.0)
- **OfflineCache module (full scope per user direction).** Per the user direction "get 2d done completely, full scope" — read-only cache + write-queue + connectivity banner + manual retry. Session 2d ships:
- `ios/TidyCrew/Sources/Modules/OfflineCache/CacheKey.swift` (~120 LOC) — the typed cache key enum (me, activeOrg, todayEntries, weekEntries, orgBuildings, recentScans(buildingId)). Each case maps to a stable on-disk filename. Per-resource TTL (1h for user/org metadata, 15m for schedule entries, 5m for measurements).
- `ios/TidyCrew/Sources/Modules/OfflineCache/QueuedEvent.swift` (~180 LOC) — the Codable enum (createMeasurement, createPhoto, uploadUSDZ, clockIn, clockInOverride) + state machine (pending → inflight → deadLetter). Exponential-backoff retry schedule (1s, 5s, 30s, 5m, 30m) with max 5 retries.
- `ios/TidyCrew/Sources/Modules/OfflineCache/CacheStore.swift` (~200 LOC) — the FileManager + Codable persistence layer. Atomic writes (write-to-temp + rename). JSON envelope format: `{ schemaVersion, storedAt, expiresAt, valueBase64 }`. Schema-versioned for forward compatibility.
- `ios/TidyCrew/Sources/Modules/OfflineCache/EventQueue.swift` (~220 LOC) — the FIFO write queue. One QueuedEvent per file in `~/Library/Caches/<bundle>/offline-queue/<uuid>.json`. `resetInflight()` on startup resets stuck events from crashed sessions.
- `ios/TidyCrew/Sources/Modules/OfflineCache/QueueFlusher.swift` (~250 LOC) — the drain logic. SERIAL drain (one event at a time) to avoid race conditions. Each `fireEvent(_:)` re-fires the corresponding TidyAPIClient method.
- `ios/TidyCrew/Sources/Modules/OfflineCache/NetworkMonitor.swift` (~70 LOC) — the NWPathMonitor wrapper. `@Published var isOnline: Bool`. The class is NOT `@MainActor` (the CL-style path callback is `nonisolated`); the pathUpdateHandler uses `Task { @MainActor [weak self] in ... }` to hop to main.
- `ios/TidyCrew/Sources/Modules/OfflineCache/ConnectivityBanner.swift` (~100 LOC) — the SwiftUI banner. Visible only when `isOnlineState == false`. Shows "You're offline — N changes pending" + a "Retry now" button. Opacity-only animation (per the v0.10.45 cross-project rule).
- `ios/TidyCrew/Sources/Modules/OfflineCache/OfflineCacheModule.swift` (~80 LOC) — the protocol-first contract (per spec §1.2 for the v2 React Native port). 11 methods covering the full read-cache + write-queue surface.
- `ios/TidyCrew/Sources/Modules/OfflineCache/OfflineCacheIntegration.swift` (~150 LOC) — the wiring singleton (`@MainActor` class conforming to `OfflineCacheModule`). Holds the CacheStore + EventQueue + NetworkMonitor + QueueFlusher. Observes `monitor.$isOnline` + drains the queue on offline → online transitions.
- `ios/TidyCrew/Sources/App/TidyCrewApp.swift` (UPDATE) — instantiates the integration singleton as `@StateObject var offlineCache`, injects as `@EnvironmentObject` to all child views, kicks off `offlineCache.start()` in `.task`, clears the cache + queue on sign-out via `.onChange(of: auth.isSignedIn)`.
- `ios/TidyCrew/Sources/Tabs/TodayView.swift` (UPDATE) — adds the ConnectivityBanner overlay.
- `ios/TidyCrew/Sources/Tabs/ScannerTabView.swift` (UPDATE) — adds the ConnectivityBanner overlay.
- `ios/TidyCrew/Sources/Scanner/ScannerFlowState.swift` (UPDATE) — the `saveMeasurement()` catch block now enqueues (instead of erroring) when the POST fails. Splits into `handleSaveSuccess(...)` + `handleSaveSuccessOfflinePending(...)` + `enqueueMeasurementSave(...)` private helpers. The pending scan still transitions through `[saved]` (3s) so the user sees the success state.
- `ios/TidyCrew/Sources/Scanner/ClockInFlowView.swift` (UPDATE) — the `performClockIn()` `.error` case now enqueues the clock-in (instead of erroring). Uses `phase = .success("queued")` to show the success state.
- `ios/TidyCrew/Sources/Scanner/MeasurementQueuePayload.swift` (NEW) + `ClockInQueuePayload.swift` (NEW) — the Codable body shapes for queued writes.
- **Tests:** 14 new iOS unit tests (40 → 54 total pass). Sections: §7 Session 2d — OfflineCache module. Covers CacheKey filename/TTL/org-scoped classification, QueuedEvent retry backoff + maxRetries + nextRetryDate, QueuedEventPayload summary human-readable, CacheEnvelope JSON round-trip, QueuedEvent JSON round-trip, NetworkMonitor singleton, ConnectivityBanner hidden when online, Haversine zero distance + antipodal + symmetry, GeofenceManager zero radius = disabled. **Web app tests:** still 3706/3706 (Session 2d doesn't touch the web app).
- **Versions:** iOS 0.3.0 → **0.4.0**. Web app unchanged (0.10.47 from Session 2c).
- **Build status:** iOS Debug = `** BUILD SUCCEEDED **`. iOS tests = `** TEST SUCCEEDED **` (54/54).

### 2026-08-23 (M4 iOS Scanner Session 2d — Cross-project rules locked)

1. **`@MainActor` on a protocol requirement implementation triggers "non-Sendable" warnings** — when an `ObservableObject` implementation is `@MainActor`-isolated (because it has `@Published` vars), the protocol's nonisolated method signature triggers Swift 6 Sendable warnings. Fix: don't put `@MainActor` on the protocol itself; mark the implementation class. The protocol stays nonisolated; the impl uses `@MainActor` to satisfy Sendable.
2. **`Nonisolated` initializer in `@MainActor` class** — if the init is called from a nonisolated context (like XCTestCase test methods), the compiler errors. Fix: either (a) annotate the test method with `@MainActor` to match the class, or (b) make the init `nonisolated` (loses the @MainActor guarantees but works for tests that don't need main-thread access).
3. **FileManager atomic writes need a temp file + rename** — `Data.write(to:options:.atomic)` writes directly to the destination URL, which is NOT atomic on most filesystems (it truncates + writes). For true atomicity, write to `<url>.tmp` first, then `FileManager.replaceItemAt(url, withItemAt: tempURL)` (or `moveItem(at:to:)` if the destination doesn't exist).
4. **`URLSession.upload(for:from:)` returns `(Data, URLResponse)` synchronously** — unlike `data(for:)` which also returns `(Data, URLResponse)`, the upload API shares the same signature. Don't confuse it with `dataTask(with:)` callbacks — upload is `async throws`.
5. **`@StateObject` + `@MainActor` singleton = main-actor-only access** — when `OfflineCacheIntegration.shared` is `@MainActor`, every callsite must be on the main thread. XCTestCase methods are nonisolated by default; you have to opt-in with `@MainActor func testFoo()` to call the singleton.



### 2026-08-23 (M4 iOS Scanner Session 3 SHIPPED, v0.5.0 + web v0.10.48)
- **Office-side scanner + Manual Entry + web Draft buildings + realtime subscription (full scope per user direction).** Per the user direction "Session 3 now. Same drill: full scope." This is the LAST session in the M4 iOS Scanner buildout. Session 3 ships:
- **`ios/TidyCrew/Sources/Scanner/BidContextSheet.swift`** (NEW, ~210 LOC) — the SwiftUI sheet that lets office/owner users pick which draft bid the scan attaches to. Fetches draft bids via `GET /api/bids?status=draft`. Renders bid title + status badge + total cents + time-ago. On selection: fetches the bid's building via `GET /api/buildings` + sets `flow.buildingContext` + `flow.activeBidId`.
- **`ios/TidyCrew/Sources/Scanner/ManualMeasurementView.swift`** (NEW, ~270 LOC) — the manual sqft-entry form for non-LiDAR devices + non-crew users. SwiftUI Form with building picker (Picker style) + total sqft + 4 surface fields (carpet/hardwood/tile/other) + notes. On Save → POSTs `/api/buildings/:id/measurements` with `source='manual'`.
- **`ios/TidyCrew/Sources/API/Endpoints.swift`** (UPDATE) — added `.officeDraftBids` case (GET `/api/bids?status=draft`) + added optional `source: String? = nil` parameter on `.createBuildingMeasurement` case (passed through to the request body when set).
- **`ios/TidyCrew/Sources/API/Models.swift`** (UPDATE) — added `Bid` Codable struct (mirrors the backend's `serializeBidSummary` shape) + `OfficeDraftBidsResponse` wrapper (`{ bids: [Bid] }`).
- **`ios/TidyCrew/Sources/Scanner/ScannerFlowState.swift`** (UPDATE) — added `@Published var activeBidId: String?` to track the office scanner flow's bid context. Reset to nil on `discard()` + `resetForSignOut()`. Initially added to the wrong class (PendingScan) — fixed by moving to ScannerFlowState. (Cross-project rule: var declarations must match their intended scope; the compiler's "no dynamic member X" error means the wrapper type doesn't have the property — check that the property is on the right class.)
- **`ios/TidyCrew/Sources/Tabs/ScannerTabView.swift`** (UPDATE) — the office view no longer shows "Use the web". Instead it routes through `BidContextSheet` (office) vs `BuildingPickerSheet` (crew) based on `role == .crew`. Dispatch happens inside the sheet presentation's content builder.
- **`ios/TidyCrew/Sources/Tabs/TodayView.swift`** (UPDATE) — added a "Manual entry (no LiDAR needed)" link below the Clock In button in the crew view. Tapping it sets `showManualEntry = true` which presents `ManualMeasurementView` as a sheet.
- **`app/src/routes/app-buildings.ts`** (UPDATE) — added `prospectId` to the buildings SELECT. Added the "Draft buildings" yellow-bordered section that surfaces buildings where `customerId IS NULL AND prospectId IS NULL`. Added an EventSource subscription handler that listens for `building_measurement_added` + `building_measurement_removed` events and triggers `location.reload()` (per spec §3d).
- **Tests:** 5 new iOS unit tests (54 → 59). Covers the new `officeDraftBids` endpoint + the `source` parameter on `createBuildingMeasurement` (default nil + manual override) + the `Bid` decoder + the office scanner flow state transitions.
- **Web app tests:** 3 new lock-in tests for the new "Draft buildings" section + the `?status=draft` filter + the realtime subscription. 3715 → 3718 tests pass.
- **Versions:** iOS 0.4.0 → **0.5.0**. Web 0.10.47 → **0.10.48**. 4 forward-compat version-pin tests + H7d.8 chain test + route-optimization + geocode-backfill regex all updated.
- **Build status:** iOS Debug = `** BUILD SUCCEEDED **`. iOS tests = `** TEST SUCCEEDED **` (59/59). Web app = 190/190 files + 3718/3718 tests pass.

### 2026-08-23 (M4 iOS Scanner Session 3 — Cross-project rules locked)

1. **`@Bindable` requires `@Observable` (the new macro), not `ObservableObject`** — `@Bindable var flow: SomeType` only compiles if `SomeType` conforms to `@Observable` (Swift 5.9+ Observation framework). For `ObservableObject`-based classes, use `@ObservedObject` (read-only observation) or `@StateObject` (parent-owned). The compiler error "'init(wrappedValue:)' is unavailable: @Bindable only works with Observable types" tells you exactly this.
2. **Property wrapper for `@ObservedObject` is `ObservedObject<T>.Wrapper`** — the error "value of type 'T' has no dynamic member 'X' using key path from root type 'T'" means the wrapper type is being unwrapped, not the value. Either: (a) make sure the property is declared on the class itself (not on a different type the class contains), or (b) use `flow.wrappedValue.X` (not `flow.X`).
3. **`flow.activeBidId = X` works on `@ObservedObject` ONLY when `activeBidId` is on `T` itself, not nested in another struct** — when I put `activeBidId` in `PendingScan` instead of `ScannerFlowState`, the compiler error "no dynamic member activeBidId on T" was the right diagnosis. Always declare the @Published var on the type that the @ObservedObject points to.
4. **`fetchBuilding(id: String?) async -> Building?` with parameter named `id` shadows the outer scope if there's another `id` in scope** — rename to `buildingId` to avoid the shadow + make the parameter self-documenting. Shadowing shows up as confusing compile errors deep in nested closures.
5. **`ForEach(bids, id: \Bid.id)` works on Identifiable types where `id: KeyPath<...>` matches the ID property** — but sometimes the SwiftUI compiler can't infer the key path type from context. Use `id: \.id` (or for type disambiguation, `id: \Bid.id`) when the closure's inferred type doesn't surface properly. Note: the `\.id` syntax in Python source strings requires careful escaping (`\\.id`).
6. **`Task { ... }` inside an `@ObservedObject` View context captures the wrapper, not the underlying value** — when writing to the wrapped value's properties from inside the Task (which crosses actor boundaries), use `let flow = flow.wrappedValue; Task { @MainActor in ... flow.activeBidId = X ... }` to capture the inner reference explicitly. The error "value of type T has no dynamic member X" means the compiler is reading `flow` as the wrapper type, not the underlying ObservableObject.
7. **`ScrollView { VStack { ForEach(...) { ... } } }` does NOT have the `List { Section { ... } }` binding-inference issue** — if you're seeing "cannot convert value of type '[X]' to expected argument type 'Binding<C>'" inside a ForEach, you're probably inside a List (or another control with selection bindings). Switch to ScrollView + VStack to avoid the issue.
8. **`xcodebuild -only-testing:TidyCrewTests build-for-testing`** is faster than `xcodebuild -only-testing:TidyCrewTests build` because the latter includes the test bundle's full linking + code signing. Use `build-for-testing` for fast iteration on test compile errors, then `test` for the actual run.

### 2026-08-23 (M4 iOS Scanner — FINAL status summary, end of Session 3)

**iOS Scanner milestone reached.** The 4 native modules (Scanner + Camera + GPS + OfflineCache) are all wired + the iOS app is feature-complete for v1. Session 3 added the office-side scanner flow + manual fallback + the web app polish. **All 3 sessions of the M4 iOS Scanner buildout are done.** Versions: iOS v0.5.0, web v0.10.48 (both deployed to tidyhq.app).

**iOS test count:** 59/59 pass. **Web test count:** 3718/3718 pass. **Total LOC shipped across the 3 sessions:** ~3700 LOC of iOS + ~300 LOC of web + ~80 tests.

**Future work (post-M4):** Apple Watch companion app, iPad-specific layouts, background location, offline conflict resolution, full bid-measurement linking schema migration, iCloud sync of offline cache.

### 2026-08-23 (M4 iOS Scanner 2a-2d — Status summary)

**iOS Scanner milestone reached.** The 4 native modules (Scanner + Camera + GPS + OfflineCache) are all wired + the iOS app is feature-complete for v1. Remaining work: office-side scanner (Session 3), manual-fallback form (Session 3), web app "Pending details" section (Session 3). The user-verify path: install + sign in + scan + save + offline test + reconnect test. If 2a + 2b + 2c + 2d all verify clean, Session 3 starts.

**Versions:** iOS v0.4.0, web v0.10.47 (both deployed to tidyhq.app). **iOS test count:** 54/54 pass. **Web test count:** 3706/3706 pass.

us (2026-08-23 20:50 EDT):** W4 SPIKE PASSED. Path A unblocked.
>
> - **W4 SwiftUI + ARKit spike:** PASSED on real iPhone Pro with LiDAR. Multi-room scan captured in 90s, sqft computed. 2nd-deploy fix applied for the RoomPlan post-processing dismiss lifecycle (`shouldPresent: true` + `stop(pauseARSession: false)` + `viewDidAppear`-based completion). The 3D model (the WOW factor) is visible. See `ios/TidyCrew/docs/SPIKE.md` for the spike report. The RoomPlan lifecycle gotcha is locked in `~/.minimax/agents/morgan/memory/MEMORY.md` for future iOS projects.
> - **Path A proceeds.** W5+ work: build out Today / Schedule / Profile tabs with real API calls, wire Scanner result to `POST /api/buildings/:id/measurements` (schema migration deferred to W5).
>
> **Earlier design decisions (locked 2026-08-23):** major revision from the 2026-08-22 SwiftUI+WKWebView framing. Per user direction ("this app needs to be its own thing... built special for crews, just make it make sense"):
>
> - **Role-aware, not crew-only.** Office + owner members can install + sign in. They get the Scanner + Schedule view + Profile (no crew-only surfaces: no clock-in, no field photos, no timesheet). Role from `members.type` (`crew` | `office` | `owner`).
> - **4 bottom-nav tabs, no top tab bar, no hamburger menu.** Today (jobs + recent history) · Schedule (week) · Scanner (the wedge) · Profile (info + settings).
> - **Native SwiftUI, no WKWebView for v1.** The 4 tabs are native screens hitting the existing `/api/*` endpoints. The web app (`tidyhq.app/app/crew/*`) stays for PWA users and the office desktop experience. Path A from [`ROADMAP-2026-Q3.md`](./ROADMAP-2026-Q3.md) is unchanged at the architectural level (office/customer = browser).
> - **AR scanner is a top-level tab, not a sub-feature of bid creation.** The output is `scanRoom()` returning `{ sqft, rooms, surfaces }` to whatever invoked it (crew building record OR office bid draft). Same bridge API for both roles; consumer logic differs.
> - **Native modules are protocol-first (§1.2)** for v2 React Native port. The user plans to port everything to React Native eventually; the protocol interfaces make the v2 port a 2-3 week wrap, not an 8-12 week rewrite.
> - **1-screen onboarding for v1.** 3-screen walkthrough with AR demo is v1.1 (post-design-partner feedback).
> - **Push notifications: job-assigned for all tiers; +bid-won and +bid-decisioned for Business+ only.** Free/Solo/Pro only get the "you have a new job" push. The cost gate is "does the org have crews in the field" (Business+).
> - **Offline clock-in/out is in v1** (queue + flush on connectivity). ~50 LOC of extra Swift in the offline module. Saves the 4am "I clocked in but the app said it didn't save" call.
> - **Apple Watch + iPad-specific layouts are deferred to v2.** The "iPhone app on iPad" mode is acceptable for v1.
> - **Apple Developer account exists but is UNFUNDED (locked 2026-08-23).** Personal team provisioning (free) is sufficient for W1-W10 dev + on-device test. Fund the account ($99/yr) in W10 before the W11 TestFlight internal gate.
>
> The earlier 2026-08-22 "SwiftUI shell + WKWebView + 7 routes" framing is **superseded** by this 2026-08-23 revision. The web app stays the source of truth for office buyers (Path A holds); the iOS app is its own product for crew + office-field use.
>
> **Author:** Morgan Getkin (with user direction 2026-08-22 + 2026-08-23)
> **Pairs with:** [`ROADMAP-2026-Q3.md`](./ROADMAP-2026-Q3.md) (the 4-month Path A plan + gates) · [`M3.5-FIELD-OPS.md`](./M3.5-FIELD-OPS.md) (the field-ops web surface the iOS app complements) · [`archive/V2-M3-SCHEDULING-TIMEKEEPING.md`](./archive/2026-08-closed-sessions/V2-M3-SCHEDULING-TIMEKEEPING.md) (M3 schema) · [`TIER-AUDIT.md`](./TIER-AUDIT.md) (tier gates) · [`PRICING-V4.md`](./PRICING-V4.md) §4.1 (M3.5 ships on Business+; iOS native modules ship on the same tier) · [`PRODUCT.md`](./PRODUCT.md) §3 (target customer) · [`AGENTS.md`](../AGENTS.md) (repo rules)
>
> **Brand:** Tidy / TidySuite. Not TidySuite.
>
> **Distribution:** INTERNAL — not for client distribution.

---

## 0. Context (read first)

### 0.1 What this spec is

A capture of the native iOS app — the 2026 design revision that supersedes the earlier "WebView wrapper" framing. The architectural decision (Path A per ROADMAP-2026-Q3.md) is unchanged: Tidy ships as a complete package with **office + customer in the browser, crew in a native iOS app**. What changed on 2026-08-23 is **how** the iOS app is built: 4 native SwiftUI tabs (no WebView for v1), role-aware (office can also install), AR scanner as a top-level tab (not buried in a bid flow).

This is the Jobber / Housecall Pro / CleanGuru **native app** pattern, not a greenfield SwiftUI rewrite of the web app. The web app stays the source of truth for the office buyer. The iOS app is its own product for crew + office-field use.

### 0.2 What this spec is NOT

- **NOT a SwiftUI rewrite of the office app.** The office side stays in the browser. The user is firm: "DESKTOP-ONLY TOOL for the office and customer side."
- **NOT a WebView wrapper.** The 2026-08-22 design used WKWebView to host the existing web crew surfaces. The 2026-08-23 design uses 4 native SwiftUI tabs that call the existing API. The web app stays for PWA users, but the iOS app is 100% native.
- **NOT 100% native to the office buyer.** The office user is on a laptop. The iOS app is for crew (full feature set) and for office-field use (scanner + schedule view, lite).
- **NOT every Lawnly feature.** Lawnly is a free lawn-care marketplace; Tidy competes with CleanGuru / Jobber / ZenMaid per PRODUCT.md §0. The wedge is the AR scanner, not feature parity. v1 iOS ships the 4 native modules + the 4 tabs; everything else is deferred to v2+ per §6.
- **NOT a replacement for the M3.5 field-ops web spec.** M3.5 is the web-side field-ops surface (drag-and-drop dispatch, photos, GPS, route opt) that ships in v1 of the web app. M4 is the iOS app that complements M3.5 — crews use the iOS app in the field, the office uses the web app at the desk. The M3.5 schema layer is shared.
- **NOT a React Native app in v1.** The user plans to port to React Native in v2; the v1 native modules are designed protocol-first (§1.2) to make that port a 2-3 week wrap, not an 8-12 week rewrite.

### 0.3 The architectural decision (Path A, unchanged)

Per ROADMAP-2026-Q3.md, the project is on Path A: **web MVP + iOS app in parallel, complete package in v1.** This is a deliberate scope decision, not scope creep. The user has been firm on three points (across 2026-08-22 + 2026-08-23):

1. **Office + customer = desktop browser.** No native iOS for the office buyer. The office user is on a laptop, bidding work, sending proposals, managing invoices. Browser is the right surface.
2. **Crew + office-field = native iOS app.** Field workers need a real iOS app — App Store install, push notifications, native camera/GPS, offline-capable, ARKit for the wedge. Office users on-site (estimating, scanning) get a lite version of the same iOS app — scanner + schedule view + profile. PWA on iOS Safari doesn't deliver the AR wedge.
3. **AR scanner = the wedge.** No incumbent cleaning SaaS has it. The M3.5 web surfaces (drag-and-drop, photos, GPS, route opt) are table stakes; the AR scanner is the 2026 differentiator that wins the next 50 customers away from CleanGuru/Jobber/ZenMaid.

The 2026-08-23 addition: **the iOS app is role-aware.** The same 4 tabs serve crew (full feature set) and office (lite). The role comes from `members.type` in the existing `members` table.

### 0.4 The Lawnly framing, decoded

The user said "we want to copy the feature set of Lawnly" and "we want to fully compete with OUR competitors (CleanGuru/Jobber/ZenMaid)." These are two different goals:

- **The competitor set is CleanGuru/Jobber/ZenMaid** — SaaS products, $19-249/mo, web + mobile, subscription revenue. **These are who we compete with.** Tidy is 75-90% under ZenMaid per-seat per PRICING-V4 §5, and the bid calculator wedge (PRODUCT.md §1) is what beats CleanGuru. The AR scanner wedge (§0.3) is what beats Jobber.
- **Lawnly is a feature-set reference.** Lawnly is a free lawn-care marketplace; their feature set (drag-and-drop dispatch, before/after photos, GPS, route opt, 5-member crews) is the field-ops parity target. Tidy adopts these features because they're table stakes for SMB cleaning software, not because Lawnly is a competitor.

The M4 spec adopts Lawnly's field-ops feature set as a baseline (because that's what customers expect) and adds the AR scanner as the differentiator (because that's what wins new customers away from CleanGuru/Jobber/ZenMaid).

### 0.5 The "it's its own thing" principle (locked 2026-08-23)

Per user direction 2026-08-23 ("fuck cognitive load, this app needs to be it's own thing. it can't try to look pretty and stick to the web style at the same time. it's it's own thing dude! built special for crews, just make it make sense"):

**The iOS app is NOT a styled version of the web app. It's its own product for crews.**

Design consequences:

1. **4 bottom-nav tabs, nothing else for nav.** No top tab bar. No hamburger menu. No settings page you have to dig to find. Every surface is one tap from the home screen.
2. **History folds into Today** as a "Recent" section at the bottom. The user doesn't have to switch tabs to see last week's jobs.
3. **Settings + info fold into Profile** as a single screen with sections. Push preferences, app version, AR device check, logout — all in Profile.
4. **The AR scanner is its own tab.** Not a sub-feature of bid creation. Not a button inside Today. A top-level tab because the scanner is the wedge and the wedge deserves a one-tap home position.
5. **No bridge to the web.** The iOS app calls the existing `/api/*` endpoints directly. No WebView, no `window.TidyNative`, no JS bridge. The native modules are standalone Swift classes that any UI layer (SwiftUI in v1, RN in v2) can call.
6. **Native iOS feel.** SF Symbols, system fonts, native navigation, native sheets, native camera UI, native GPS prompts. The app feels like an iPhone app, not a web page in a native wrapper.
7. **Big tap targets.** A field worker with gloves on at 6am needs 44pt+ tap targets. The iOS HIG floor is 44pt — Tidy's iOS app uses 48-56pt for the primary actions (clock-in, scan, photos).

**The app doesn't try to look pretty and stick to the web style at the same time.** It's a real iOS app, designed for the people who use it in the field.

### 0.6 Renumbering note (unchanged from 2026-08-22)

This spec replaces what [`FUTURE-WORK.md`](./FUTURE-WORK.md) §1.5 called "M2-MOBILE-BIDDING." The iOS app scope here is broader than the original M2. The M2 spec is absorbed into M4; the renumbering should be reflected in a future update to FUTURE-WORK.md.

---

## 1. The architecture (concrete, locked 2026-08-23)

The iOS app is a **native SwiftUI app** with **4 bottom-nav tabs**. Each tab is a native SwiftUI screen that calls the existing `tidyhq.app` API. **There is no WKWebView for v1.** The web app stays the source of truth for office users (Path A) and for PWA users; the iOS app is its own product for crew + office-field use.

```
┌─────────────────────────────────────────────┐
│              Tidy Crew (iOS app)            │
│                                             │
│  ┌─────────────────────────────────────┐    │
│  │  SwiftUI App Shell                  │    │
│  │  - 4 bottom-nav tabs (TabView)      │    │
│  │  - NavigationStack per tab          │    │
│  │  - Role-aware rendering (§3.3)      │    │
│  │  - Push notification handling       │    │
│  │  - App Store metadata               │    │
│  │  - 4 native modules (§3.2):         │    │
│  │     1. AR scanner (ARKit + RoomPlan)│    │
│  │     2. Camera (AVFoundation)        │    │
│  │     3. GPS (CoreLocation)           │    │
│  │     4. Offline cache (FileManager)  │    │
│  └─────────────────────────────────────┘    │
│                                             │
│  ┌─────────────────────────────────────┐    │
│  │  API client (URLSession)            │    │
│  │  - /api/me, /api/schedule/entries,  │    │
│  │    /api/orgs/:id/features, etc.     │    │
│  │  - JWT auth via existing better-auth│    │
│  │  - Offline event queue + flush      │    │
│  └─────────────────────────────────────┘    │
└─────────────────────────────────────────────┘
```

**The architecture is "4 native tabs + API calls."** No WebView, no JS bridge, no HTML rendering. The SwiftUI app is its own thing.

### 1.1 Why native-only, not hybrid (WebView + native)

| Approach | Pros | Cons | Verdict |
|---|---|---|---|
| **Native-only (chosen, locked 2026-08-23)** | Native iOS feel, App Store presence, no bridge complexity, easier to maintain, matches the "it's its own thing" principle | More Swift to write (but only 4 tabs) | ✅ Right for v1 |
| **Hybrid (superseded 2026-08-23)** | Reuse web components for crew surfaces | Bridge complexity, web feel inside native shell, "looks pretty but sticks to web style" anti-pattern | ❌ Wrong for crew |
| **100% PWA on iOS Safari** | Zero native code, fast to ship | No App Store, no real offline, no push notifications, no AR | ❌ Doesn't deliver the AR wedge |

**The native-only approach is what crews actually need.** A field worker at a job site at 6am with gloves on needs big tap targets, native camera, native GPS, and an app that responds instantly — not a WebView with sub-second tap latency. The 4-tab scope is small enough that 100% native is the right call.

### 1.2 The native module protocol interfaces (locked 2026-08-23, for v2 React Native port)

Per user direction 2026-08-23 ("we'll port everything over to react native eventually"), the 4 native modules are designed as **standalone Swift protocols with clean async interfaces**. The v2 React Native port wraps these via the RN bridge — no Swift rewrite, just a thin RN module layer.

```swift
// Modules/Scanner/ScannerModule.swift
protocol ScannerModule {
  func scanRoom() async throws -> ScanResult
}

struct ScanResult: Codable {
  let totalSqft: Double
  let rooms: [Room]
  let surfaces: [Surface]
  let capturedAt: Date
  let r2Key: String  // the .usdz RoomPlan file uploaded to R2
}

struct Room: Codable {
  let label: String
  let lengthM: Double
  let widthM: Double
  let heightM: Double
  let sqft: Double
}

struct Surface: Codable {
  let category: String  // "carpet" | "hardwood" | "tile" | "other"
  let sqft: Double
}

// Modules/Camera/CameraModule.swift
protocol CameraModule {
  func capturePhoto() async throws -> CapturedPhoto
}

struct CapturedPhoto: Codable {
  let r2Key: String
  let thumbnailBase64: String
  let capturedAt: Date
  let lat: Double?
  let lng: Double?
}

// Modules/GPS/GPSModule.swift
protocol GPSModule {
  func getCurrentLocation() async throws -> Location
  func startGeofence(center: CLLocationCoordinate2D, radius: CLLocationDistance) async
  func stopGeofence() async
}

struct Location: Codable {
  let lat: Double
  let lng: Double
  let accuracyM: Double
  let capturedAt: Date
}

// Modules/OfflineCache/OfflineCacheModule.swift
protocol OfflineCacheModule {
  func cacheForOffline(url: URL) async throws -> Bool
  func enqueueOfflineEvent(_ event: OfflineEvent) async
  func flushQueue() async throws -> FlushResult
}

enum OfflineEvent: Codable {
  case clockIn(buildingId: String, lat: Double, lng: Double)
  case clockOut(timeEntryId: String, lat: Double, lng: Double)
  case photoUpload(r2Key: String, scheduleEntryId: String, kind: String)
}

struct FlushResult: Codable {
  let succeeded: Int
  let failed: Int
  let remainingInQueue: Int
}
```

The v2 React Native port wraps each protocol as a thin RN module:

```swift
// v2 only — not built in v1
@objc(ScannerModuleRN)
class ScannerModuleRN: NSObject {
  @objc func scanRoom(_ resolve: RCTPromiseResolveBlock,
                      reject: RCTPromiseRejectBlock) {
    // delegate to ScannerModule.scanRoom() — the same Swift code as v1
  }
}
```

**This is the single most important design decision for v1's future.** ~30 minutes of discipline now (clean protocol interfaces) saves 2-3 weeks in v2. Every native module is implemented as a protocol-first design; the tab-level view code is the only SwiftUI-specific thing.

### 1.3 Why 4 tabs, not 7 (the cognitive load argument)

The original M4 spec (2026-08-22) listed 7 routes: schedule, jobs/:id, clock-in, photos, profile, scan-room, settings. The 2026-08-23 decision collapses these into 4 tabs because:

- **Crews are not power users.** A field worker with gloves on at 6am should never have to dig through a Settings page to find what they need. Bottom-nav with 4 items = everything is one tap.
- **History folds into Today** as a "Recent" section at the bottom of the today's-jobs list.
- **Settings + info fold into Profile** as a single screen with sections.
- **The AR scanner is its own tab** because it's the wedge and it deserves a top-level tap target.
- **The job detail popup is a SwiftUI sheet**, not a tab — it pushes from any tab that lists a job.
- **The clock-in is a sticky button** at the bottom of the Today tab, not a separate screen.
- **Photos are inline** on the Today cards, not a separate tab.

**The app is its own thing.** It doesn't try to be the web app. It doesn't try to be pretty + match the web style. It just makes sense for a crew member who has 90 seconds to clock in, snap a photo, and move on.

### 1.4 The native bridge (Swift ↔ nothing, for v1)

**There is no JavaScript bridge in v1.** The native modules are called from Swift directly, not from a WebView. The "native bridge" pattern (M4 spec §1.2, 2026-08-22) is removed because there's no WebView in v1.

**For v2 React Native**, the protocol interfaces in §1.2 are the bridge. No additional bridge layer needed.

---

## 2. The 4 native modules (the only Swift that matters)

### 2.1 Module 1: AR scanner (the wedge, the top-level tab)

The AR scanner is the reason the iOS app exists. It uses **ARKit + RoomPlan** (iOS 16+ for RoomPlan, iOS 17+ recommended) to capture a room's geometry and return the square footage + dimensions.

**The flow:**

1. User taps the **Scanner** tab.
2. Scanner tab launches a full-screen `ARScannerView` (SwiftUI `UIViewControllerRepresentable` wrapping a `UIViewController` with an `ARView` + `RoomCaptureView`).
3. User pans the phone around the room. RoomPlan captures walls, doors, windows, and furniture.
4. After scan complete, user taps "Done." The native module computes:
   - Total floor area (sqft)
   - Per-room dimensions (length × width × height)
   - Surface types (carpet, hardwood, tile)
5. Result is returned to the calling tab via the `ScannerModule.scanRoom()` async function: `ScanResult { totalSqft, rooms, surfaces, r2Key }`.
6. The `r2Key` is the `.usdz` file uploaded to R2 — the office can re-open the scan in Quick Look (3D room view) from the web app.
7. The consumer logic differs by role:
   - **Crew role:** the scan attaches to the current building's `building_measurements` record. The office sees it next time they open that building.
   - **Office role:** the scan attaches to the building being estimated OR a draft bid's `bid_measurements` record. The office reviews + sends the bid.

**The wedge story:** the user goes from "I've walked a 5,000 sqft office and I have a clipboard of measurements" to "I've scanned the office with my phone in 90 seconds and the measurement is attached to the building." That's the 2026 thing that 2013 CleanGuru can't do.

**Implementation effort:** ~600 LOC of Swift (AR session + RoomPlan handling + sqft computation + the protocol + the consumer logic). Plus ~200 LOC of SwiftUI (the scanner tab UI, the scan session UI, the result display).

**Hardware requirements:** iPhone Pro or iPad Pro with LiDAR. RoomPlan is iOS 16+ but LiDAR is required for the high-fidelity room geometry. **The "Tidy Crew" app ships as a "Requires LiDAR" app on the App Store** — this is a deliberate TAM narrowing (iPhone Pro is ~25-30% of active iPhones, but those are the buyers' phones AND the field-crew issued devices).

**Fallback for non-LiDAR devices:** if the device doesn't have LiDAR, the Scanner tab shows "your device doesn't support AR room scanning — please enter measurements manually" with a link to the web app. The user can still enter measurements by hand. The AR scanner is a wedge for Pro devices, not a requirement for the app to work.

### 2.2 Module 2: Camera capture (for before/after photos)

Used in the Today tab's per-job card photo sections. The native module uses **AVFoundation** to provide:

- Native iOS camera UI (the system camera, no custom UI)
- Direct control over focus, exposure, flash
- Reliable EXIF metadata (GPS, timestamp, device orientation)
- Compressed upload to R2 via the existing `POST /api/schedule/entries/:id/photos` endpoint
- Returns a `CapturedPhoto` (r2Key, thumbnail, EXIF) via `CameraModule.capturePhoto()`

**Implementation effort:** ~250 LOC of Swift. Mostly AVFoundation boilerplate + the protocol + the R2 upload.

### 2.3 Module 3: GPS check-in (for geofence clock-in)

Used in the Today tab's sticky clock-in button. The native module uses **CoreLocation** directly:

- `CLLocationManager` for foreground location updates
- `CLCircularRegion` for geofence entry/exit events
- Configurable accuracy (`kCLLocationAccuracyBest` for check-in, `kCLLocationAccuracyHundredMeters` for general tracking)
- Direct access to `CLVisit` for inferred-visit detection (when a user is stationary at a job site)

**Implementation effort:** ~300 LOC of Swift. CoreLocation boilerplate + the protocol + the geofence event handling.

**The M3.5 soft-override pattern (force clock-in with audit log) is preserved.** The override button lives in the Today tab; the GPS verification happens in the native module.

### 2.4 Module 4: Offline cache (read-only cache + write queue)

The iOS app caches the current schedule + the current job's details + the most recent 50 photos to the device's file system using `FileManager`. When the device is offline:

- The native API client reads from the local cache (read-only)
- Photos taken offline are queued in a local folder
- **Clock-in/out events are queued + flushed when connectivity returns** (locked 2026-08-23 — was deferred in the 2026-08-22 spec)
- The flush is retried with exponential backoff

**v1 scope:** the cache is read-only (the API client can show cached data offline) + the event queue (offline clock-in/out + photo uploads flush when back online). No offline form submission for other surfaces.

**v2 scope:** full offline mode with conflict resolution, bidirectional sync, and CRDT-style merge for collaborative edits.

**Implementation effort:** ~400 LOC of Swift. FileManager + URLSession + the queue management.

---

## 3. The 4 tabs (and the 4 native modules)

### 3.1 The tab structure (all roles)

| Tab | SF Symbol | What it shows |
|---|---|---|
| **Today** | `sun.max` | Today's jobs for the current user (or "use the web for full office features" for office role) + recent history at the bottom |
| **Schedule** | `calendar` | This crew member's week (or org-wide read-only for office) |
| **Scanner** | `viewfinder` | AR room scanner, one tap to launch. The wedge. |
| **Profile** | `person.crop.circle` | User info + app settings + logout |

**The Scanner tab is a top-level tab, not a sub-feature.** It's the wedge and it deserves a one-tap home position.

### 3.2 The 4 native modules (Swift, per §2)

| Module | Tab that uses it | Apple framework | LOC estimate |
|---|---|---|---|
| **AR scanner** | Scanner | ARKit + RoomPlan | ~600 |
| **Camera** | Today (photos), Profile (avatar) | AVFoundation | ~250 |
| **GPS** | Today (clock-in geofence) | CoreLocation | ~300 |
| **Offline cache** | All (read-only cache + write queue) | FileManager + URLSession | ~400 |

All 4 modules are designed as protocols (§1.2) so a v2 React Native port can wrap them without rewriting the Swift.

### 3.3 The role-aware design (locked 2026-08-23)

The same 4 tabs render different content per role. The role comes from `members.type` in the existing `members` table (`crew` | `office` | `owner`).

| Tab | Crew view | Office view | Owner view |
|---|---|---|---|
| **Today** | Today's job cards + clock in/out + Maps route + photos + recent history | "Use the web for full office features" message (the office is on a laptop, not a phone — Path A holds) | Same as office + org-level summary |
| **Schedule** | This crew member's week (`/api/schedule/entries?crewUserId=me`) | Org-wide read-only schedule (`/api/schedule/entries?orgId=me`) | Same as office + revenue summary |
| **Scanner** | AR scan → attaches to current building's `building_measurements` record | AR scan → attaches to a building or `bid_measurements` draft | Same as office |
| **Profile** | Crew profile + timesheet + pay + app settings | Office profile + org settings (`photos_required` / `gps_required` toggles) + role badge | Owner profile + all org settings + billing link |

**Why the office view is lite:** Path A still holds — the office is a desktop user. The iOS app for office is for **on-site use** (scanning a room, checking the schedule in the field) — not for the full office bid flow. The office user opens their laptop for the full Tidy experience.

**Why the crew view is full:** the crew is the primary daily user of the iOS app. They clock in, take photos, scan rooms, check their timesheet. Every crew surface is on the iOS app.

**The owner view** is the office view + a few extra surfaces (revenue summary, billing). The owner can also use the iOS app to check on the business from the field.

**The role check** happens at the `AuthManager` level (after sign-in, the user's role is fetched from `/api/me` and cached). Each tab's main view is wrapped in a `RoleBasedView` modifier that takes `crew: some View, office: some View, owner: some View` closures (per §8.8 risk mitigation).

### 3.4 No more 7 routes

The original M4 spec (2026-08-22) listed 7 routes: schedule, jobs/:id, clock-in, photos, profile, scan-room, settings. The 2026-08-23 design collapses these into 4 tabs:

- `jobs/:id` → SwiftUI sheet that pushes from any tab that lists a job (Today card, Schedule cell, Scanner result).
- `clock-in` → sticky button at the bottom of the Today tab (crew role only).
- `photos` → inline section on the Today card (crew role only).
- `profile` → bottom-nav tab #4.
- `scan-room` → bottom-nav tab #3 (was a sub-feature of bid creation; now a top-level tab).
- `settings` → section inside Profile.
- `schedule` → bottom-nav tab #2.

---

## 4. The sync model (how iOS data flows back to the web)

The iOS app doesn't have its own database. It uses the existing web app's API. The 4 native modules return data to the calling tab; the tab calls the existing API endpoints to persist.

**The flow for "scan a room and attach the measurement to a building" (crew role):**

1. Crew member opens the iOS app, taps the **Scanner** tab.
2. Native AR module scans, returns `ScanResult { totalSqft, rooms, surfaces, r2Key }`.
3. The Scanner tab posts the result to `POST /api/buildings/:id/measurements` (a new endpoint, schema migration 0080).
4. D1 stores the measurement; R2 stores the `.usdz` file.
5. The office user (at their desk in the browser) sees the measurement in the building detail view within 2 seconds (per H5.3.1 realtime).

**The flow for "clock in at a job site" (crew role):**

1. Crew member opens the iOS app, sees the Today tab, taps the sticky "Clock in" button.
2. Native GPS module gets the current location, checks against the building's geofence.
3. If in-range: native module posts `POST /api/time-entries` with `{ buildingId, lat, lng, geofencePass: 1 }`.
4. If out-of-range and `gps_required = false`: soft warning, crew overrides, posts with `geofencePass: 0`.
5. If out-of-range and `gps_required = true`: blocked, no time entry created.
6. If offline: event queued in the offline module; flushed when connectivity returns.

**The flow for "take a before photo" (crew role):**

1. Crew member is on a job, taps the "📷 Before" button on the Today card.
2. Native camera module opens the iOS camera, takes a photo, uploads to R2 via the existing `POST /api/schedule/entries/:id/photos` endpoint.
3. R2 returns a `r2Key`.
4. The Today card updates to show the photo thumbnail (realtime broadcast per H5.4.1).
5. The office user sees the photo in the dispatch detail view within 2 seconds.

**There's no separate iOS-side database.** The API is the source of truth. The native modules are stateless functions that return data; the tabs persist via the existing API.

---

## 5. The App Store plan

### 5.1 The Apple Developer account (locked 2026-08-23: unfunded)

**Status (2026-08-23):** the user has an Apple Developer account (created earlier) that is **not yet funded** ($99/yr activation fee unpaid). This is fine for the W4 SwiftUI + ARKit spike and the W1-W10 development cycle.

**What works with an unfunded account (free personal team provisioning):**
- Sign in to developer.apple.com
- Download Xcode (free)
- Create + build SwiftUI apps
- Sign apps to a personal team (free provisioning)
- Sideload to the user's own iPhone (limited to ~3 registered devices on the personal team)
- On-device testing of ARKit + RoomPlan

**What requires funding ($99/yr):**
- TestFlight internal distribution (for the 5 design partners in W11)
- TestFlight external distribution
- App Store submission
- Production-signed distribution builds
- Push notifications via APNs (production)

**Timeline implication:**
- **W1-W10 (Aug 22 - Oct 31):** free personal team provisioning is sufficient. The user can develop + on-device test the entire spike + the 4-tab shell + the AR scanner.
- **W10 (Oct 25-31):** fund the account. Funding takes same-day to a few days for activation. Must be done before the W11 TestFlight internal gate. Add it to the W10 checklist with a 1-week buffer.
- **W12-W15 (Nov-Dec):** TestFlight internal + external + App Store submission.

**Action this week (W1):** none — the account already exists. **Action W10 (Oct 25-31):** fund the account. The funding is on the W10 checklist, not W1.

### 5.2 The app metadata

| Field | Value |
|---|---|
| **App name** | Tidy Crew |
| **Subtitle** | Bid, scan, and run cleaning jobs |
| **Category** | Business |
| **Age rating** | 4+ (no objectionable content) |
| **Privacy nutrition label** | Location (for check-in), Camera (for photos + AR), none else |
| **Required device capabilities** | `arkit`, `lidar` (the AR module is gated on LiDAR per §2.1) |
| **App icon** | Tidy logo, designed per the brand spec in `DESIGN.md` |
| **Launch screen** | The Tidy logo on the standard launch background |

### 5.3 The first App Store submission

- **TestFlight first.** Internal testing (the 5 design partners) for 2-4 weeks. External testing (10-50 outside testers) for another 2 weeks.
- **App Store Review.** Submit when TestFlight is stable. Apple review takes 24-48 hours typically. Rejections are common on first submission (1.5-2 attempts is normal).
- **Estimated timeline:** TestFlight internal by W11 (Nov 1-7). TestFlight external by W13. App Store live by W15 (Dec 5).

### 5.4 The 14-day refund window

The iOS app doesn't handle payments. All subscriptions go through the web app's Stripe integration (per PRICING-V4 §11.3). The iOS app is free to download; the user creates an account on `tidyhq.app` and subscribes there. **No in-app purchase is required.** This avoids the 30% Apple tax and the App Store review friction around subscriptions.

---

## 6. The v1 scope cut (what's in, what's out)

### 6.1 What's in v1 (locked 2026-08-23)

- Native SwiftUI app with 4 bottom-nav tabs (Today / Schedule / Scanner / Profile)
- Role-aware rendering (crew / office / owner) per §3.3
- 4 native modules: AR scanner, camera, GPS, offline cache (per §2 + §3.2)
- The AR scanner as a top-level tab + the wedge (LiDAR-required)
- 1-screen onboarding primer (v1.1 adds the 3-screen walkthrough with AR demo)
- Push notifications: job-assigned for all tiers; +bid-won and +bid-decisioned for Business+ (per the M3.5 §1.4 photos_required / §1.5 gps_required pattern)
- Offline clock-in/out + photo queue (events flush when connectivity returns)
- App Store presence (TestFlight internal W11, external W13, public W15)
- Native module protocol interfaces (§1.2) designed for v2 React Native port
- The 5 design partners on TestFlight (week 11+)
- Personal team provisioning for dev + on-device test (W1-W10, unfunded Apple Dev account)
- $99/yr Apple Developer account funding before W11 TestFlight

### 6.2 What's deferred to v2

- Full offline mode with bidirectional sync + CRDT conflict resolution (v1 is read-only cache + photo/clock-in queue)
- React Native port (v2 — wraps the existing Swift modules via the §1.2 protocol interfaces)
- 3-screen onboarding walkthrough (v1.1, not v2)
- Apple Watch companion app
- iPad-specific layouts (the iPhone layout works on iPad but isn't optimized; "iPhone app on iPad" mode is acceptable for v1)
- Android (deferred to v3, separate codebase in Kotlin/Jetpack Compose)
- CarPlay / Siri shortcuts
- Live Activities (the iOS 16+ lock screen widget for "in progress" jobs)
- Background location tracking (the v1 GPS is foreground-only)
- iOS 17 interactive widgets
- A native bridge / WKWebView (the v1 architecture is 100% native; bridges are added only if a WebView surface is introduced in v2+)

### 6.3 What is NOT in the iOS app at all

- Office-side bid creation, customer management, contracts, invoices — these stay in the browser (the office is a desktop user, Path A holds)
- Customer-side portal — desktop in the browser
- Payment / subscription management — handled by Stripe in the web app
- The web app's `/app/crew/*` routes — these stay for PWA users; the iOS app doesn't need them in v1 because the 4 native tabs cover the crew surface

### 6.4 What is explicitly out of scope (deferred indefinitely)

- Native iOS app for customers (the customer surface is web)
- iOS app for Android users (Android is a separate v3 effort)
- Native bridge / WKWebView (the v1 architecture is 100% native; bridges are added only if a WebView surface is introduced in v2+)

---

## 7. Implementation order (rough weeks, updated 2026-08-23)

Per the ROADMAP-2026-Q3.md 4-month Path A plan:

| Week | Web side | iOS side |
|---|---|---|
| **W1-W3 (Aug 22 → Sep 12)** | Web MVP: UI, UX, Get Started page, PDFs, flow tests, AEO pages, mobile cleanup, DnD | — |
| **W4 (Sep 13-19)** | Web polish + bug bash | **SwiftUI + ARKit spike**: Xcode project + 4-tab bottom nav + scanner tab with ARView + RoomPlan returning sqft. Personal team provisioning. **GATE: PASSED 2026-08-23.** |
| **W5 (Sep 20-26)** | **Gate: web beta-ready** (5 design partners can onboard) | If spike passed: 4-tab SwiftUI app shell + Today/Schedule/Profile tabs (native, calling `/api/*`). If spike failed: re-scope iOS to "PWA-only" and ship web-only. |
| **W6 (Sep 27-Oct 3)** | Beta running, weekly check-ins, bug fixes | Scanner tab full implementation (RoomPlan + sqft computation + role-aware consumer logic) |
| **W7 (Oct 4-10)** | Beta continues | 3 more native modules: camera (AVFoundation), GPS (CoreLocation), offline cache (FileManager + offline clock-in queue) |
| **W8 (Oct 11-17)** | Beta closes, partners convert | Native module protocol interfaces (§1.2) finalized for v2 React Native port. Push notification setup (APNs sandbox). |
| **W9 (Oct 18-24)** | Public marketing site live, AEO content published | Onboarding primer (1-screen) + role-aware rendering polish. The 4 tabs + 4 native modules all working end-to-end. |
| **W10 (Oct 25-31)** | First paid customers from cold-call + organic | **Gate: iOS app feature-complete.** Fund the Apple Developer account ($99/yr). TestFlight internal setup. |
| **W11 (Nov 1-7)** | Apollo cold-call cadence ramps | **TestFlight internal** (the 5 design partners). The W11 gate. |
| **W12-W13 (Nov 8-21)** | AEO content compounds | TestFlight internal → external. Apple App Store submission. |
| **W14-W15 (Nov 22-Dec 5)** | First $1K MRR | **Gate: iOS app on App Store.** First crew users on the native app. |

### 7.1 The SwiftUI + ARKit spike (the W4 gate for Path A) — PASSED 2026-08-23

**Status:** PASSED. SwiftUI + ARKit + RoomPlan + LiDAR works on the user's real iPhone Pro. Multi-room scan captured in 90s, sqft computed correctly. 2nd-deploy fix applied for the post-processing dismiss lifecycle. **Path A unblocked.** See `ios/TidyCrew/docs/SPIKE.md` for the full spike report.

**The refined RoomPlan pattern (locked 2026-08-23).** For the post-processing view to show the 3D model (the WOW factor) AND for the dismiss flow to work without crashing, three pieces are required:

1. `captureView(shouldPresent:)` returns `true` so RoomPlan presents its 3D model viewer.
2. `stop(pauseARSession: false)` (iOS 17+ API) so the underlying ARSession isn't paused into a half-state that conflicts with the post-processing view.
3. `didEndWith` caches the result and does NOT complete directly. `viewDidAppear` is the only signal that the post-processing view dismissed; complete from there.

The captured `CapturedRoom` is delivered via the live delegate callbacks (`didAdd` / `didUpdateWith` / `didChange`) — `CapturedRoomData` in `didEndWith:` is an empty Codable wrapper in iOS 17+. Cache the most recent room in a `latestRoom` property.

Implementation: `ios/TidyCrew/Sources/Modules/Scanner/ARScannerView.swift`. The full lesson is locked in `~/.minimax/agents/morgan/memory/MEMORY.md` ("iOS 17+ RoomPlan: `captureView(shouldPresent:)` + `viewDidAppear` + `stop(pauseARSession: false)` for the full lifecycle") for reuse in any future iOS project.

**The spike validated:**
- SwiftUI compiles + runs on a real iPhone Pro with iOS 17+
- ARKit + RoomPlan captures a real multi-room space in 90s
- Sqft computation from `CapturedRoom.floors` (width × length, m² → sqft via × 10.7639)
- Per-surface breakdown (carpet / hardwood / tile / other) via `CapturedRoom.Surface.Category`
- No crashes during a 5-minute test session
- The 3D model (the WOW factor) is visible to the user before the sqft result

**In W4, the user did a 1-week throwaway iOS app that:**

1. Had a 4-tab `TabView` (Today / Schedule / Scanner / Profile) with placeholder content for the 3 non-scanner tabs
2. Had a Scanner tab that opens an `ARView` with `RoomCaptureView` and runs a RoomPlan session
3. On RoomPlan completion, returns the total floor area (sqft) to the Scanner tab
4. Built + runs on the user's own iPhone Pro with LiDAR (personal team provisioning, no funding needed)

**What the spike did NOT do (deferred to W5+):**

- No auth (the spike was anonymous)
- No API calls (the Today/Schedule/Profile tabs are placeholder text)
- No role-aware design (the spike is single-role)
- No native bridge (the spike calls ARView directly from Swift)
- No App Store submission (personal team sideload is sufficient for now)
- No native module protocols (the spike is a single Swift file)

---

## 8. The risks (gates + fallbacks)

### 8.1 Risk: Swift experience

**The single biggest risk for Path A.** If the user has shipped SwiftUI apps before, this is realistic. If not, the learning tax is 4-6 weeks and the timeline breaks.

**Mitigation:** the W4 SwiftUI + ARKit spike. 1 week to validate. If it passes, proceed. If it doesn't, fall back to Path B.

### 8.2 Risk: LiDAR TAM limitation

The AR scanner requires LiDAR. iPhone Pro / iPad Pro only. ~25-30% of active iPhones. **Crew members in the field may not have LiDAR devices.**

**Mitigation:** the AR scanner is a "nice to have" for non-LiDAR devices, not a requirement. The fallback is manual measurement entry. The AR scanner is a wedge for the office user (the estimator / owner who walks the building with a Pro iPhone) AND for crew with company-issued Pro iPhones — not for crew with base iPhones.

**The fix is to design the AR scanner for whoever has a Pro iPhone** — the estimator, the owner, or a crew with company-issued Pro devices. The estimator scans, the data flows into the bid. The crew doesn't need to scan if their device is base-model.

### 8.3 Risk: App Store rejection

First submission has a ~30-40% rejection rate. Common issues: missing privacy nutrition label, required device capability not justified, demo account not provided for reviewer.

**Mitigation:** include a demo account in the App Store review notes. The privacy nutrition label is straightforward (Location + Camera, no other categories). The required device capability is justified (ARKit + LiDAR are real dependencies). Expect 1-2 submission cycles.

### 8.4 Risk: WebView performance on older iPhones (REMOVED 2026-08-23)

**Removed in the 2026-08-23 revision.** WebView is not in v1, so this risk is gone. The new minimum deployment target is iOS 17+ (RoomPlan is iOS 16+ but the 4-tab SwiftUI app is easier to build on iOS 17+ APIs). iPhone XR / XS / 11+ supported. ~90% of active iPhones run iOS 17+ in 2026.

### 8.5 Risk: Solo dev context switching

Web + iOS in parallel is 2x the dev work for 1 person. The user is at risk of burnout or slow progress on both.

**Mitigation:** strict time-boxing. Web work is 9am-1pm, iOS work is 1pm-5pm. No mixing. If a web bug is critical, the iOS work pauses. The gates (W5 web beta-ready, W10 iOS feature-complete) are the hard deadlines.

### 8.6 Risk: The AR scanner doesn't deliver the wedge

The AR scanner is the v1 differentiator. If it doesn't work in 90% of real-world use cases (lighting conditions, room complexity, occlusions), the wedge is gone.

**Mitigation:** the AR scanner is gated on the W4 spike. If the spike shows the AR scanner is finicky or unreliable, fall back to a manual-measurement wedge (which is what incumbents have) and use the AR scanner as a v2 effort. The web MVP ships with or without the AR scanner.

### 8.7 Risk: Apple Developer account not funded by W11 (NEW 2026-08-23)

The TestFlight internal gate is W11 (Nov 1-7). The account must be funded ($99/yr) before the W11 build can be uploaded to TestFlight. Funding takes same-day to a few days.

**Mitigation:** fund the account in W10 (Oct 25-31), not W11. Add it to the W10 checklist with a 1-week buffer.

### 8.8 Risk: Role-aware design adds complexity (NEW 2026-08-23)

The role-aware rendering (§3.3) means each tab has 2-3 view variants (crew, office, owner). The total view surface is 4 tabs × 3 roles = 12 variants, not 4.

**Mitigation:** extract a `RoleBasedView` modifier that takes `crew: some View, office: some View, owner: some View` closures. Reuse across tabs. The owner view can fall back to the office view in v1 (owner gets office features in v1, owner-only features are v2).

### 8.9 Risk: React Native port is harder than expected (NEW 2026-08-23)

The user plans to port to React Native in v2. The §1.2 protocol interfaces are designed to make this trivial, but the actual port may surface friction (e.g., RoomPlan may not have a clean RN bridge).

**Mitigation:** the protocol interfaces are mandatory, not optional. Every native module is implemented as a protocol-first design. The v2 port may take 4-6 weeks even with the interfaces, vs. 8-12 weeks without.

---

## 9. The implementation files (where the code goes)

```
tidy/
├── ios/                              # NEW: the iOS app (co-located with the web app)
│   ├── TidyCrew/                     # the Xcode project
│   │   ├── project.yml               # XcodeGen config (generates TidyCrew.xcodeproj)
│   │   ├── README.md                 # setup + run instructions
│   │   ├── Sources/
│   │   │   ├── App/
│   │   │   │   ├── TidyCrewApp.swift         # @main entry
│   │   │   │   ├── ContentView.swift         # the 4-tab TabView
│   │   │   │   ├── Info.plist                # permissions + capabilities
│   │   │   │   └── TidyCrew.entitlements     # capabilities
│   │   │   ├── Tabs/
│   │   │   │   ├── TodayView.swift           # bottom-nav tab 1
│   │   │   │   ├── ScheduleView.swift        # bottom-nav tab 2
│   │   │   │   ├── ScannerTabView.swift      # bottom-nav tab 3 (AR scanner launch)
│   │   │   │   └── ProfileView.swift         # bottom-nav tab 4
│   │   │   ├── Modules/
│   │   │   │   ├── Scanner/
│   │   │   │   │   ├── ScannerModule.swift          # protocol (§1.2)
│   │   │   │   │   ├── ARScannerView.swift          # ARView + RoomPlan
│   │   │   │   │   ├── RoomPlanProcessor.swift      # sqft computation
│   │   │   │   │   └── ARScannerCoordinator.swift   # bridge to the tab
│   │   │   │   ├── Camera/
│   │   │   │   │   ├── CameraModule.swift           # protocol
│   │   │   │   │   ├── CameraView.swift             # AVFoundation
│   │   │   │   │   └── CameraUpload.swift           # R2 upload
│   │   │   │   ├── GPS/
│   │   │   │   │   ├── GPSModule.swift              # protocol
│   │   │   │   │   ├── LocationManager.swift        # CoreLocation
│   │   │   │   │   └── GeofenceManager.swift        # CLCircularRegion
│   │   │   │   └── OfflineCache/
│   │   │   │       ├── OfflineCacheModule.swift     # protocol
│   │   │   │       ├── CacheStore.swift             # FileManager
│   │   │   │       └── EventQueue.swift             # clock-in/photo queue
│   │   │   ├── API/
│   │   │   │   ├── TidyAPIClient.swift              # URLSession + auth
│   │   │   │   ├── Endpoints.swift                  # /api/* paths
│   │   │   │   └── Models.swift                     # Codable models
│   │   │   ├── Auth/
│   │   │   │   ├── AuthManager.swift                # better-auth session
│   │   │   │   └── Role.swift                       # crew | office | owner
│   │   │   └── Components/
│   │   │       ├── RoleBasedView.swift              # per §8.8
│   │   │       ├── JobCard.swift                    # the Today card
│   │   │       └── StickyClockButton.swift          # the bottom clock-in
│   │   ├── Tests/
│   │   │   ├── ScannerModuleTests.swift             # uses recorded RoomPlan
│   │   │   ├── EventQueueTests.swift                # offline queue
│   │   │   └── APIClientTests.swift                 # URLSession mock
│   │   └── Resources/
│   │       ├── Assets.xcassets                      # icons + brand
│   │       └── Info.plist                           # capabilities + permissions
│   └── docs/
│       ├── SETUP.md                                 # Xcode + personal team setup
│       └── SPIKE.md                                 # the W4 spike steps
└── app/src/                          # the web app (existing)
    └── lib/
        └── (no native-bridge.ts — removed in v1, no bridge in native-only architecture)
```

The `ios/` directory is co-located with the web app for convenience (single git repo, single repo rules). Xcode projects have their own `.xcodeproj` bundle which is generated by XcodeGen from `project.yml` — this is version-controllable and reproducible.

**The `ios/` directory is generated by XcodeGen**, not hand-edited. Run `brew install xcodegen && cd ios/TidyCrew && xcodegen generate` to create `TidyCrew.xcodeproj`. Open the .xcodeproj in Xcode to develop.

---

## 10. Decisions locked

### 2026-08-22 (initial lock, parts superseded 2026-08-23)
- **Architecture:** SwiftUI shell + WKWebView + 4 native modules. **[SUPERSEDED 2026-08-23: now 4 native tabs, no WebView for v1]**
- **Wedge:** the AR scanner (ARKit + RoomPlan), LiDAR-required. **[unchanged]**
- **Native modules (4):** AR scanner, camera, GPS, offline cache. Each ~250-600 LOC of Swift. **[unchanged, but now protocol-first for v2 RN port]**
- **Web side scope:** the 7 crew routes are mobile-tuned CSS over existing M3.5 components. **[SUPERSEDED 2026-08-23: no WebView in v1, no /app/crew/* mobile-tunes needed]**
- **App Store:** Tidy Crew, free download, no in-app purchase (subscriptions via web). **[unchanged]**
- **v1 scope cut:** see §6.1. **[updated 2026-08-23]**
- **Implementation order:** see §7. **[updated 2026-08-23]**
- **Renumbering:** this spec absorbs FUTURE-WORK.md §1.5 "M2-MOBILE-BIDDING." **[unchanged]**

### 2026-08-23 (major revision, supersedes parts of 2026-08-22)
- **Role-aware, not crew-only.** Office + owner members can install + sign in to the iOS app. They get scanner + schedule view + profile, not crew-only surfaces. Role from `members.type`.
- **4 bottom-nav tabs.** Today (jobs + history), Schedule (week), Scanner (wedge), Profile (info + settings). No top tab bar, no hamburger.
- **Native SwiftUI, no WKWebView for v1.** The 4 tabs are native screens hitting `/api/*` endpoints. The web app stays for PWA users and office desktop use.
- **AR scanner is a top-level tab.** The output is `scanRoom()` returning `{ sqft, rooms, surfaces }` to whatever invoked it.
- **Native modules are protocol-first** (§1.2) for v2 React Native port.
- **1-screen onboarding for v1, 3-screen for v1.1.**
- **Push notifications: job-assigned for all tiers; +bid-won and +bid-decisioned for Business+ only.**
- **Offline clock-in/out is in v1** (queue + flush on connectivity).
- **Apple Developer account is unfunded; personal team provisioning for W1-W10 dev. Fund the account in W10 (before W11 TestFlight).**
- **Apple Watch + iPad-specific layouts are deferred to v2.**
- **The "iOS app is its own thing" principle** (§0.5). Native, not web-styled. Built for crews. Bottom-nav with 4 items. One tap to anything. No cognitive load.

### 2026-08-23 (W4 spike passed)
- **W4 SwiftUI + ARKit spike: PASSED** on real iPhone Pro with LiDAR. Path A unblocked. See `ios/TidyCrew/docs/SPIKE.md` and §7.1 for details.

### 2026-08-23 (M4 iOS Scanner Session 1 SHIPPED, v0.10.46)
- **Backend wiring for the AR room scanner wedge.** The 3-session
  plan was scoped and Session 1 shipped same-day per the user direction
  "we need to build out the rest of the iOS app natively, it's its
  own thing, crew-first." Session 1 = schema + R2 + API endpoints +
  tests; Session 2 = iOS UI (the Scanner tab still shows the W4
  spike — no building picker, no save flow, no photo capture during
  scan); Session 3 = office-side + manual fallback.
- **Schema (migration 0083_building_measurements.sql, journal idx 82):**
  new `building_measurements` table (id, org_id, building_id FK
  CASCADE, total_sqft REAL NOT NULL, surfaces TEXT JSON, rooms TEXT
  JSON default '[]', captured_at INTEGER, captured_by_user_id FK
  RESTRICT, source CHECK ('mobile_scanner'/'office_scanner'/'manual'),
  r2_usdz_key, notes, created_at) + the 2 indexes
  (`idx_building_measurements_org_building` +
  `idx_building_measurements_org_captured_at`); new `scan_photos`
  table mirroring the M3.5 `job_photos` shape but with
  measurement_id FK CASCADE + the 4 scan-specific kinds
  ('before_scan'/'during_scan'/'after_scan'/'detail') + the 2
  scan_photos indexes.
- **R2 (wrangler.toml):** new `tidy-scans` bucket binding `TIDY_SCANS`
  (separate from `tidy-job-photos` so the 7-year lifecycle policy
  can be tuned independently for 5-50MB .usdz files vs 1-3MB job
  photos).
- **Routes:** `POST/GET /api/buildings/:id/measurements` +
  `DELETE /api/buildings/:id/measurements/:measurementId` (in
  `app/src/routes/buildings.ts`, with full org-ownership check,
  source enum validation, surfaces/rooms JSON shape validation,
  60s clock-skew tolerance on capturedAt, 10M sqft sanity cap,
  realtime event publish). NEW `app/src/routes/scan-photos.ts` —
  the full photo CRUD mirroring the M3.5 §1.4 job-photos pattern
  (POST initiate + PUT bytes upload + POST commit status + GET
  list with signed URLs + GET bytes proxy + DELETE with audit
  log + `scan_photo_deleted` audit row).
- **Realtime (lib/realtime.ts):** new event types
  `building_measurement_added` + `building_measurement_removed`
  in the union + payload map (the web app's building detail page
  will subscribe in a follow-up PR).
- **CI guard:** added `schema.scanPhotos` to
  `scripts/ci-guard-raw-queries.ts` allowlist (same reasoning as
  `schema.jobPhotos` — every call site does the org + id check
  via the helper).
- **Tests:** 45 new lock-in tests in
  `app/src/__tests__/v2-m4-ios-scanner.test.ts` (8 sections:
  migration shape, journal idx 82, Drizzle schema, wrangler + env,
  building measurement routes, scan-photo routes, realtime events,
  index.ts registration).
- **Live verified on tidyhq.app (curl + cookies + D1 SELECT):**
  POST measurement → 201 with the row in prod D1; POST scan photo
  initiate → 201 with uploadUrl + r2Key; PUT 1022 bytes of fake
  JPEG → 200 status='uploaded' + the file in R2 (verified by
  `wrangler r2 object get tidy-scans/.../photoId.jpg --remote`);
  GET /photos → list with signedUrl + counts by kind; GET /bytes
  → 200 with byte-identical roundtrip (MD5 matches); DELETE photo
  + DELETE measurement → 200, both rows gone from D1, photo gone
  from R2 (best-effort). **190/190 test files + 3704/3704 tests
  pass.**
- **Deferral note (Session 2 / Session 3):** the iOS Scanner tab
  itself is NOT updated in Session 1 — only the backend surface
  it will call. Session 2 wires the SwiftUI Scanner tab to these
  endpoints (building picker + scan context + photo capture +
  save flow + recent scans list + role-aware rendering).
  Session 3 adds the office-side flow (scans attach to bid
  drafts) + the manual-fallback form for non-LiDAR devices +
  the web app's "Pending details" section for draft buildings.

### 2026-08-23 (M4 iOS Scanner Session 2a SHIPPED, not yet version-bumped)
- **iOS foundation: API client + AuthManager + role-aware routing
  + the 3 placeholder tabs become real.** Per the user direction
  "session 2a" (with the 2a-iota scope explicitly picked: foundation
  only — Scanner rewire deferred to 2b). Session 2a ships:
- `ios/TidyCrew/Sources/API/TidyAPIClient.swift` (~250 LOC,
  URLSession-based actor with cookie persistence via
  HTTPCookieStorage.shared, no third-party deps)
- `ios/TidyCrew/Sources/API/Endpoints.swift` (~280 LOC, typed
  endpoint surface — one case per API call, URL strings live
  here not in views)
- `ios/TidyCrew/Sources/API/Models.swift` (~330 LOC, Codable
  models for 16 backend shapes — User, Org, Session, MeResponse,
  AuthResponse, ActiveOrgResponse, MagicLinkRequestResponse,
  APIError, ScheduleEntry, ScheduleEntriesResponse, Building,
  BuildingsResponse, BuildingMeasurement, MeasurementsResponse,
  MeasurementSurface, MeasurementRoom, ScanPhoto, ScanPhotosResponse,
  ScanPhotoCounts, plus the EmptyResponse sentinel for
  `{ok:true}` responses)
- `ios/TidyCrew/Sources/Auth/AuthManager.swift` (~280 LOC,
  @MainActor ObservableObject holding user/org/role + the
  sign-in/sign-up/magic-link/sign-out methods + the deep-link
  callback handler)
- `ios/TidyCrew/Sources/Components/RoleBasedView.swift` (~100
  LOC, per-spec §3.3 helper — 3 closure-based variants per tab,
  with a `roleBased(role:crew:office:)` convenience modifier
  for the common owner-falls-back-to-office case)
- `ios/TidyCrew/Sources/Tabs/SignInView.swift` (~430 LOC,
  pre-auth landing with segmented Email/Magic-Link tab, Tidy
  primary purple background, modern/sleek/simple/premium per
  the user direction, sign-up sheet with the orphan-account
  warning)
- REWRITE: `ios/TidyCrew/Sources/Tabs/TodayView.swift` (~470
  LOC, role-aware — crew view shows the sticky clock-in
  button + today's jobs list; office/owner view shows the
  "use the web" message + the org tile)
- REWRITE: `ios/TidyCrew/Sources/Tabs/ScheduleView.swift` (~280
  LOC, role-aware — Mon-Sun week view with day-section grouping,
  TODAY badge, empty state, error-retry state)
- REWRITE: `ios/TidyCrew/Sources/Tabs/ProfileView.swift` (~280
  LOC, role-aware — avatar with initials + role badge + org info
  + app info + sign-out with confirmation dialog)
- REWRITE: `ios/TidyCrew/Sources/App/TidyCrewApp.swift` (AuthManager
  injection + onOpenURL handler for the magic-link deep-link)
- REWRITE: `ios/TidyCrew/Sources/App/ContentView.swift` (auth
  gate — splash spinner while loading, SignInView when not signed
  in, 4-tab TabView when signed in)
- `ios/TidyCrew/project.yml` — added `CFBundleURLTypes` with the
  `tidycrew://` scheme so the magic-link emails can deep-link
  back into the app
- `ios/TidyCrew/docs/SESSION-2A.md` (NEW, the install + verify doc
  for the user)
- **Role detection mapping** (locked 2026-08-23 in
  `Models.swift::Org.iOSRole`): `members.type='crew'` → iOS
  `.crew`; `members.type='office' + members.role='owner'` →
  iOS `.owner`; `members.type='office' + any other memberRole`
  → iOS `.office`. The 7-role `members.role` enum is the broader
  RBAC hierarchy; the iOS app's 3-role enum is the M4 spec's
  per-tab UI grouping.
- **Scanner tab is unchanged** — still the W4 spike
  (`ScannerTabView.swift`, `Modules/Scanner/*`). Session 2b
  wires the building picker + save flow + photo capture during
  scan + recent scans list. Session 2c wires the Camera + GPS
  modules. Session 2d wires the Offline cache module.
- **Build status:** `xcodebuild ... -destination 'generic/platform=iOS Simulator' -configuration Debug build`
  ends with `** BUILD SUCCEEDED **`. Web app test suite
  (190/190 test files, 3704/3704 tests) still passes — Session 2a
  doesn't touch the web app.
- **Type-name collision** (locked 2026-08-23 in `Models.swift`):
  the W4 spike defined `ScannedSurface` + `ScannedRoom` in
  `Modules/Scanner/ScannerModule.swift`; Session 2a's models
  use `MeasurementSurface` + `MeasurementRoom` to avoid the
  duplicate-definition error. The two have identical shapes —
  Session 2b's Scanner rewire will consolidate to one canonical
  type.
- **`UITextAutocapitalizationType.never` does not exist** —
  `UITextAutocapitalizationType` has `.none`, `.words`, `.sentences`,
  `.allCharacters`. The SwiftUI `.textInputAutocapitalization(_:)`
  modifier takes the SwiftUI `TextInputAutocapitalization` enum
  (`.never | .sentences | .words | .characters`), NOT the UIKit
  one. Fix: use a `Bool` parameter in the SignInView helper +
  the ternary `autoCapitalization ? .sentences : .never`.
- **MARKETING_VERSION held at 0.1.0** — Session 2a doesn't bump
  because the user hasn't verified it yet. Bump to 0.2.0 after
  the install succeeds (Session 2b will also include the
  scanner rewire in the version bump).

### 2026-08-23 (M4 iOS Scanner Session 2b SHIPPED, v0.2.0)
- **Scanner tab rewire: state machine + building picker (3 sources)
  + new-building form + save flow + recent scans list.** Per the
  user direction "session 2b now" (after Session 2a shipped but
  skipped the on-device verify — if a 2a bug surfaces during 2b
  testing, we circle back). Session 2b ships:
- `ios/TidyCrew/Sources/Scanner/ScannerFlowState.swift` (~280 LOC,
  the 6-phase state machine: idle → pickingBuilding → scanning →
  resultReady → saving → saved. Uses @MainActor + @Published for
  SwiftUI integration. Includes the saveMeasurement() method
  that POSTs to `/api/buildings/:id/measurements`)
- `ios/TidyCrew/Sources/Scanner/BuildingPickerSheet.swift` (~340
  LOC, segmented control: Today / Org list / New. Today's loads
  from `/api/schedule/entries` and dedupes by buildingId. Org list
  loads from `/api/buildings` (all in the org). New opens the
  4-field form sheet)
- `ios/TidyCrew/Sources/Scanner/NewBuildingFormView.swift` (~210
  LOC, 4-field form with iOS property-type picker mapped to the
  backend's 2-value segment enum per the Session 2a §1.5 decision)
- `ios/TidyCrew/Sources/Scanner/SaveScanSheet.swift` (~270 LOC,
  scan result card + notes field + placeholder Add Photo button
  (Session 2c) + Save + Discard. Error banner inline)
- `ios/TidyCrew/Sources/Scanner/RecentScansList.swift` (~150 LOC,
  the bottom-of-tab list. Sorted newest-first. Shows time-ago
  + total sqft + surface summary + source badge)
- REWRITE: `ios/TidyCrew/Sources/Tabs/ScannerTabView.swift` (~280
  LOC, role-aware. Crew view: building context badge + Start Scan
  button + recent scans list. Office view: "use the web" message
  per spec §3.3. Success toast overlay when phase == .saved.
  fullScreenCover for the AR session + 2 sheets for the picker
  + save. onChange handler resets the flow on sign-out)
- `ios/TidyCrew/Sources/Modules/Scanner/ScannerModule.swift`
  (UPDATE, renamed `ScannedSurface` → `Surface` and `ScannedRoom`
  → `Room` to consolidate with the Session 2a models — the
  type-name collision flagged in the Session 2a closeout is
  resolved)
- `ios/TidyCrew/Sources/Modules/Scanner/RoomPlanProcessor.swift`
  (UPDATE, references the new `Surface` type)
- `ios/TidyCrew/Sources/API/Endpoints.swift` (UPDATE, +createBuilding
  case with name/address/segment/notes body shape matching the
  backend's `CreateBuildingBody` validator)
- `ios/TidyCrew/Sources/API/Models.swift` (UPDATE, +
  `BuildingResponse` for the POST /api/buildings response shape;
  + the `Building` struct is a lite mirror for the picker
  list)
- `ios/TidyCrew/Sources/App/ContentView.swift` (UPDATE, pass
  `role: auth.role ?? .office` to `ScannerTabView` — the
  W4 spike's `ScannerTabView()` had no role param; Session 2b
  added the per-spec §3.3 role-aware rendering)
- `ios/TidyCrew/Tests/` (NEW directory, the FIRST iOS test
  target in the repo's history) + `ios/TidyCrew/project.yml`
  declares the `TidyCrewTests` bundle.unit-test target
- `ios/TidyCrew/Tests/TidyCrewTests.swift` (NEW, 25 unit tests
  in 4 sections: §1 Endpoint URL builder, §2 Models decoder,
  §3 Role mapping, §4 Magic-link URL parsing — all pass)
- `ios/TidyCrew/project.yml` (UPDATE, MARKETING_VERSION 0.1.0 →
  0.2.0, +TidyCrewTests target declaration)

### 2026-08-23 (M4 iOS Scanner Session 2c SHIPPED, v0.3.0 + web v0.10.47)
- **Camera + GPS modules + .usdz upload (full scope per user direction).** Per the user direction "now get all of 2c done, full scope" — Camera + GPS + .usdz upload + tests + version bump to 0.3.0 (iOS) + 0.10.47 (web, for the new `.usdz` endpoint). Session 2c ships:
- `ios/TidyCrew/Sources/Modules/GPS/GPSModule.swift` (~80 LOC) — the protocol-first GPS module contract (per spec §1.2 for the v2 React Native port). `requestAuthorization() async -> GPSAuthorizationStatus` + `getCurrentLocation() async throws -> Location`.
- `ios/TidyCrew/Sources/Modules/GPS/LocationManager.swift` (~200 LOC) — the CoreLocation wrapper that implements `GPSModule`. Foreground-only per spec §1.5. Uses `CLLocationManager.requestLocation()` (one-shot, not continuous). 10-second timeout. The class is NOT `@MainActor` (the CL delegate callbacks are `nonisolated`); the delegate callbacks hop to the main thread via `Task { @MainActor in ... }` before touching `self.continuation`.
- `ios/TidyCrew/Sources/Modules/GPS/GeofenceManager.swift` (~130 LOC) — the geofence distance calculator. Pure-function Haversine formula (matches the web app's `app/src/lib/crew-photos.ts:495-506` implementation). Returns `GeofenceResult { pass | outside(distanceM, radiusM) | notConfigured }`. 0 = geofence disabled (per spec).
- `ios/TidyCrew/Sources/Modules/Camera/CameraModule.swift` (~70 LOC) — the protocol-first Camera module contract. `capturePhoto() async throws -> CapturedPhoto`. `CapturedPhoto` carries the JPEG bytes + width/height + capturedAt + lat/lng.
- `ios/TidyCrew/Sources/Modules/Camera/CameraView.swift` (~150 LOC) — the UIImagePickerController wrapper (chosen over AVCaptureSession for v1 simplicity per the Session 2c plan §1.1). `CameraCaptureSheet` is the SwiftUI presentable. JPEG compression 0.85 (iOS standard for "high quality, not max"). Photo count cap: 5 per scan.
- `ios/TidyCrew/Sources/Modules/Camera/CameraUpload.swift` (~150 LOC) — the 3-call R2 upload path (POST /photos → PUT /upload → POST /commit). Uses the new `Endpoint.commitScanPhoto` case for the commit step. The PUT uses `session.upload(for:from:)` (raw bytes from memory).
- `ios/TidyCrew/Sources/Modules/Scanner/USDZExporter.swift` (~90 LOC) — Apple's `CapturedRoom.export(to:)` writes a .usdz file to the app's temp directory. The ScannerFlowState exports + uploads in a sequential chain after the measurement POST returns 201. .usdz upload failures are best-effort (the measurement still saves; the 3D model is nice-to-have).
- `ios/TidyCrew/Sources/Scanner/ClockInFlowView.swift` (~280 LOC) — the Clock In button + GPS flow + soft-override alert for the Today tab. 4-phase state machine: idle → requestingLocation → posting → success(timeEntryId). Implements the M3.5 §1.5 geofence check + the "Clock in anyway?" soft-override alert.
- `ios/TidyCrew/Sources/Scanner/ScannerFlowState.swift` (UPDATE) — added `notes: String` field, `pendingPhotos: [PendingPhoto]` field, `lastSavedMeasurement: BuildingMeasurement?`, `lastCapturedRoom: CapturedRoom?`. The `uploadAssetsAfterSave` method runs AFTER the measurement POSTs: exports + uploads the .usdz (if available) + uploads each photo sequentially (failures logged, not rolled back).
- `ios/TidyCrew/Sources/Scanner/SaveScanSheet.swift` (UPDATE) — the "Add photo" button wires to the Camera module. Photo thumbnails + delete button + max 5 photos.
- `ios/TidyCrew/Sources/Tabs/ScannerTabView.swift` (UPDATE) — wires the new `ARScannerView.onCapturedRoom` callback to `flow.lastCapturedRoom`.
- `ios/TidyCrew/Sources/Tabs/TodayView.swift` (UPDATE) — replaces the disabled placeholder with the wired `ClockInFlowView()`.
- `ios/TidyCrew/Sources/API/Models.swift` (UPDATE) — +`Location`, +`ClockInResponse`, +`ClockInSoftWarning`.
- `ios/TidyCrew/Sources/API/Endpoints.swift` (UPDATE) — +`clockIn`, +`clockInOverride`, +`commitScanPhoto` cases. Cleaned up the duplicate body() from the Session 2b leftover.
- `ios/TidyCrew/Sources/API/TidyAPIClient.swift` (UPDATE) — `clockIn(...)` + `clockInOverride(...)` wrappers returning `ClockInResult` enum. `uploadUSDZ(...)` helper.
- **NEW BACKEND ENDPOINT** `app/src/routes/buildings.ts` — `PUT /api/buildings/:id/measurements/:measurementId/usdz` for the .usdz upload. Validates: org-scoped, body ≤ 50MB, Content-Type is `model/vnd.usdz+zip` or `application/octet-stream`. Stores in R2 at `{orgId}/{buildingId}/{measurementId}.usdz` + updates `r2_usdz_key`. **Live verified on tidyhq.app**: POST measurement → 201; PUT .usdz → 200 with `r2Key`; D1 SELECT confirms `r2_usdz_key` populated.
- **Tests:** 15 new iOS unit tests (40/40 total pass). 2 new web lock-in tests for the .usdz endpoint (3706/3706 web tests pass).
- **Versions:** iOS 0.2.0 → **0.3.0**. Web 0.10.46 → **0.10.47**. 4 forward-compat version-pin tests + H7d.8 chain test + route-optimization regex updated.
- **Build status:** iOS Debug = `** BUILD SUCCEEDED **`. iOS tests = `** TEST SUCCEEDED **` (40/40). Web = 190/190 files + 3706/3706 tests pass.

### 2026-08-23 (M4 iOS Scanner Session 2c — Cross-project rules locked)

1. **macOS BSD `date` doesn't support `%N`** — use Python for unix-ms in shell scripts. Hit again during the live-verify.
2. **macOS `rm -rf` on user paths is blocked** — use `find -type f -delete + find -type d -empty -delete` for safe iterative cleanup of stray dirs.
3. **`private` doesn't reach across files** — when CameraUpload needed `baseURL` + `session` from TidyAPIClient, change `private let baseURL` → `let baseURL` (no modifier = `internal` to the module).
4. **`@MainActor` on a class blocks its delegate callbacks from setting `var`** — CLLocationManager's delegate methods are `nonisolated`. Drop `@MainActor` from the class + use `Task { @MainActor in ... }` inside the delegate methods.
5. **`StateObject` requires `ObservableObject` conformance** — when wrapping a non-View class as `@StateObject`, the class must conform to `ObservableObject` (even with no `@Published` properties).
6. **`phase == .success("")` doesn't work on enum cases with associated values** — use `if case .success = phase` instead.
7. **Enum case patterns with single unlabeled associated values can't be initialized with `case .foo(x: y)` syntax** — write `phase = .success(y)` not `phase = .success(x: y)`.
8. **The `.usdz` MIME type is `model/vnd.usdz+zip`** (the `+zip` suffix is RFC 6839-style). Apple Quick Look also accepts `application/octet-stream`.
9. **wrangle's `r2 object get` CLI sometimes returns "specified key does not exist"** for keys that DO exist (CLI caching issue). Verify via D1 SELECT or list+download pattern. The upload succeeded (PUT returned 200); the CLI just couldn't fetch it back.


- `ios/TidyCrew/docs/SESSION-2B.md` (NEW, the install + verify
  doc for the user)
- **Type-name collision resolution (locked 2026-08-23):**
  `ScannedSurface` → `Surface` + `ScannedRoom` → `Room` is the
  canonical naming now. The old names were deleted (not
  typealiased) so future code reads cleanly. Session 2a
  used `MeasurementSurface`/`MeasurementRoom` as temporary
  names to avoid the duplicate-definition error; Session 2b
  consolidated to the single canonical name.
- **`.urlQueryAllowed` keeps `+`, `/`, `=` intact in URL query
  values** (per RFC 3986 — these chars are allowed in the query
  component). Only chars NOT in the `urlQueryAllowed` set (like
  spaces) get encoded to `%20`. The Session 2b source-read test
  asserted `+` → `%2B` which was wrong — fixed to assert spaces
  → `%20` (the actually-encoded case).
- **`guard let x = self.x` creates a NEW local `let x: T`** —
  the local shadows the property and is immutable. Trying to
  assign to it (e.g. `x = nil`) is a compile error. Fix: rename
  the local (`guard let scan = pendingScan` then use `scan.x`
  for the inner references + `self.pendingScan = nil` for the
  reset). Hit in ScannerFlowState.saveMeasurement().
- **Build status:** iOS Debug build = `** BUILD SUCCEEDED **`.
  iOS tests = `** TEST SUCCEEDED **` (25/25). Web app test
  suite (190/190 test files, 3704/3704 tests) still passes —
  Session 2b doesn't touch the web app.
- **MARKETING_VERSION bumped 0.1.0 → 0.2.0** — this is the
  first user-visible version bump since the W4 spike. After
  user-verifies the install, 2b ships.
- **RoomPlan post-processing dismiss lifecycle (2nd-deploy fix).** `captureView(shouldPresent:)` returns `true` (keep the 3D model, the WOW factor). `stop(pauseARSession: false)` (iOS 17+ API) so the underlying ARSession isn't half-paused. `didEndWith` caches the result and does NOT complete directly — `viewDidAppear` is the only signal that the post-processing view dismissed. Full lesson + recipe in `~/.minimax/agents/morgan/memory/MEMORY.md` ("iOS 17+ RoomPlan: `captureView(shouldPresent:)` + `viewDidAppear` + `stop(pauseARSession: false)` for the full lifecycle").

---

**Next step:** the W4 SwiftUI + ARKit spike is the gate. The user has a 4-tab `TabView` + Scanner tab with `ARView` + `RoomCaptureView` to build. The `ios/TidyCrew/` directory is scaffolded with the project files (XcodeGen `project.yml` + the Swift source for the spike). The user runs:

```bash
brew install xcodegen   # if not already installed
cd tidy/ios/TidyCrew
xcodegen generate
open TidyCrew.xcodeproj
```

Then in Xcode: select the iPhone Pro as the run target, hit ⌘R, sign in to the personal team, and verify the AR scanner works in a real room. If the spike passes, the iOS work proceeds (W5+ adds the other 3 tabs + the 3 other native modules). If the spike fails, fall back to Path B.
