# Session 3 — Install + verify

> **Status (2026-08-23):** SHIPPED. iOS build succeeds clean.
> iOS tests pass (59/59, was 54 in 2d; +5 from Session 3). Web
> app tests pass (190/190 files + 3718/3718 tests). iOS
> MARKETING_VERSION bumped 0.4.0 → 0.5.0. Web 0.10.47 → 0.10.48.

This is the LAST session for the M4 iOS Scanner buildout. The 4
native modules are complete + the office-side scanner flow works
+ the manual-fallback form works + the web app has the "Draft
buildings" section + realtime subscription.

## What changed

Before Session 3, the iOS app's Scanner tab for office/owner users
showed "Use the web" (a dead-end), there was no Manual Entry path,
and the web app's buildings list didn't surface iOS-created draft
buildings. After Session 3:

- ✅ **Office-side scanner flow** — office/owner users can now scan
  via the Scanner tab. The picker shows draft bids (fetched from
  `GET /api/bids?status=draft`). Pick a bid → scan a room → save.
  The bid's `buildingId` is used as the measurement's buildingId.
- ✅ **Manual Entry form** — non-LiDAR devices + non-crew users can
  record a measurement via a manual sqft-entry form on the Today
  tab. Posts with `source='manual'`.
- ✅ **Web app "Draft buildings" section** — the buildings page now
  shows a yellow "DRAFT" section at the top with iOS-created
  buildings (where `customerId IS NULL AND prospectId IS NULL`).
- ✅ **Web app realtime subscription** — the buildings page
  subscribes to `building_measurement_added` via EventSource +
  reloads the page when a field scan completes.

## What's deferred (per the 3 plan)

- ⏸ **Full bid-measurement linking** (schema migration needed for
  a `bid_measurement` join table) — Session 3 stashes the bid ID
  on the flow state but the measurement itself only references the
  bid's buildingId. A future polish can add a proper join table.
- ⏸ **Per-row insertion** in the realtime handler — Session 3
  does a full `location.reload()`. Future polish can do per-row
  insert without a page refresh.
- ⏸ **Manual-fallback for non-crew roles** — Session 3's Manual
  Entry link is on the crew view only. Office/owner views can use
  the web app's manual entry instead.

## The bot account setup

Same as Sessions 2a-2d. The bot's `tidy-test-account@proton.me` is `owner`
of "Morgan's Cleaning Co." The org is normally `corporate` tier
which triggers a 2FA gate. To test the iOS app, temporarily flip
tier to `business`, do the test, then restore to `corporate`.

```bash
cd /Users/mo/Documents/tidy-software/tidy/app
pnpm exec wrangler d1 execute tidy-prod --remote --command "UPDATE organizations SET tier='business' WHERE id='a19bb74cb4da430296f38eda6f53c0ef';"
# ...do the test...
pnpm exec wrangler d1 execute tidy-prod --remote --command "UPDATE organizations SET tier='corporate' WHERE id='a19bb74cb4da430296f38eda6f53c0ef';"
```

## Install the app

The agent pre-built the iOS app. Build yourself with:

```bash
cd /Users/mo/Documents/tidy-software/tidy/ios/TidyCrew
xcodegen generate
xed TidyCrew.xcodeproj
# Select your iPhone Pro, hit ⌘R
```

## What to verify

1. **Sign in** with `tidy-test-account@proton.me` / `weKbyg-6ferky-xidcoj`
   (after the tier-downgrade dance). You'll land on the Today tab.

2. **Manual Entry (crew view):**
   - On the Today tab, tap "Manual entry (no LiDAR needed)".
   - Pick a building from the dropdown.
   - Enter total sqft (e.g., 1500).
   - Optionally enter surface breakdown (carpet / hardwood / tile / other).
   - Tap "Save measurement".
   - Verify success message appears.
   - Confirm via `pnpm exec wrangler d1 execute tidy-prod --remote --command "SELECT id, building_id, total_sqft, source FROM building_measurements ORDER BY captured_at DESC LIMIT 3;"` — your measurement should appear with `source='manual'`.

3. **Office-side scanner (owner view):**
   - The Scanner tab now shows the same scanner UI as the crew view
     (not "use the web"). Tap "Start Scan".
   - A bid picker sheet appears with the office's open draft bids.
   - Pick a bid → the bid's building becomes the scan target.
   - Scan a room → save → the measurement is added to the bid's building.

4. **Web app "Draft buildings" section:**
   - Visit https://tidyhq.app on your laptop.
   - Navigate to /app/buildings (or the buildings page via the
     Customers → Building link).
   - If there are iOS-created draft buildings (customerId IS NULL
     AND prospectId IS NULL), they appear at the top with a yellow
     "DRAFT" badge.

5. **Realtime subscription (requires 2 browser tabs):**
   - Open /app/buildings in browser tab A.
   - From your iPhone (Scanner tab), save a new scan.
   - Within ~5 seconds, tab A should auto-reload (showing the new
     measurement).

## What to report back

Please tell the agent:
- ✅ what worked
- ❌ what looked wrong (screenshots help)
- 🔁 what you expected vs. what you saw
- 🤔 anything confusing

If Session 3 verifies clean, the M4 iOS Scanner buildout is
COMPLETE. No more sessions needed unless you want polish.

## Files changed in Session 3

```
app/src/routes/
├── app-buildings.ts                        (UPDATE — Draft section + realtime subscription)
└── bids.ts                                 (verified — ?status= filter already exists)

ios/TidyCrew/Sources/Scanner/                (NEW + UPDATED files)
├── BidContextSheet.swift                   (NEW, the office bid picker)
├── ManualMeasurementView.swift             (NEW, the manual entry form)
├── ScannerFlowState.swift                  (UPDATE — activeBidId @Published var + reset on discard)
├── MeasurementQueuePayload.swift          (verified — unchanged)
└── ClockInQueuePayload.swift               (verified — unchanged)

ios/TidyCrew/Sources/Tabs/
├── TodayView.swift                         (UPDATE — Manual Entry link + sheet)
└── ScannerTabView.swift                    (UPDATE — office view routes to BidContextSheet)

ios/TidyCrew/Sources/API/
├── Endpoints.swift                         (UPDATE — officeDraftBids + source param on createBuildingMeasurement)
└── Models.swift                            (UPDATE — Bid + OfficeDraftBidsResponse)

ios/TidyCrew/Tests/
└── TidyCrewTests.swift                     (UPDATE — 5 new tests)

ios/TidyCrew/project.yml                    (UPDATE — MARKETING_VERSION 0.4.0 → 0.5.0)
```

## Status

**iOS build:** `** BUILD SUCCEEDED **`.
**iOS tests:** 59/59 pass (`** TEST SUCCEEDED **`).
**Web app:** 190/190 test files + 3718/3718 tests pass.

The M4 iOS Scanner buildout is feature-complete as of Session 3.
