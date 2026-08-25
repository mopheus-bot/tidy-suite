# Session 2b — Install + verify

> **Status (2026-08-23):** SHIPPED. iOS build succeeds clean.
> iOS tests pass (25/25). Web app tests still pass (190/190
> test files, 3704/3704 tests). MARKETING_VERSION bumped from
> `0.1.0` to `0.2.0`. Ready for on-device install + user-verify.

This doc is what **you (the user) read to install + verify Session 2b
on your iPhone**. The agent can't drive the device per the user-verify
protocol — you install, you sign in, you scan a room, you tell the
agent what works and what doesn't.

**Note:** Session 2a install + verify was skipped (per the user
direction). If Session 2b reveals a 2a issue, we circle back.

## What changed

Before Session 2b, the Scanner tab was the W4 spike: tap "Start
Scan", scan a room, see a sqft number, throw it away. After
Session 2b:

- ✅ Building picker (3 sources: today's jobs / org list / new
  building)
- ✅ New building form (name + street address + property type +
  notes)
- ✅ Save flow (POST `/api/buildings/:id/measurements`) with
  inline error handling
- ✅ Recent scans list at the bottom of the Scanner tab
- ✅ Success toast after a successful save
- ✅ Office view of the Scanner tab ("use the web for full
  office features")
- ✅ Type-name collision resolved (the W4 spike's
  `ScannedSurface`/`ScannedRoom` renamed to `Surface`/`Room` to
  match the Session 2a model names)
- ✅ iOS unit tests added (the first test target in the iOS
  app's history)

## What's deferred (per the 2b scope)

- ⏸ **Photos during scan** — the "Add photo" button in the save
  sheet is a placeholder (renders disabled with "Coming soon").
  Session 2c wires the Camera module + R2 upload.
- ⏸ **GPS module** — the Today tab's clock-in button is still
  disabled. Session 2c wires it.
- ⏸ **Offline cache** — if you're offline when you tap Save, you
  see an error. Session 2d adds the offline queue.
- ⏸ **Office-side scanner flow** — scans don't attach to bid
  drafts in 2b. Office users see the "use the web" message on
  the Scanner tab. Session 3 extends this.

## The bot account setup

Same as Session 2a. The bot's `tidy-test-account@proton.me` is `owner`
of "Morgan's Cleaning Co." (id `a19bb74cb4da430296f38eda6f53c0ef`).
The org is normally `corporate` tier — flip to `business` for the
test, restore to `corporate` after:

```bash
cd /Users/mo/Documents/tidy-software/tidy/app
pnpm exec wrangler d1 execute tidy-prod --remote \
  --command "UPDATE organizations SET tier='business' WHERE id='a19bb74cb4da430296f38eda6f53c0ef';"
```

After testing:
```bash
cd /Users/mo/Documents/tidy-software/tidy/app
pnpm exec wrangler d1 execute tidy-prod --remote \
  --command "UPDATE organizations SET tier='corporate' WHERE id='a19bb74cb4da430296f38eda6f53c0ef';"
```

**The bot org has 101 buildings + 4 schedule entries seeded (from
the M3.5 Task #5 schedule optimization demo).** The bot org's
schedule entries for "today" may or may not have a buildingId —
the building picker's "Today" tab might be empty for the bot
since it's owner, not crew. If "Today" is empty, use the "Org
list" tab — the bot org has 101 buildings to pick from.

## Install the app

The agent pre-built the iOS app at:

```
/Users/mo/Library/Developer/Xcode/DerivedData/TidyCrew-fvrdcomirlhjdkdamksusjjxbhgr/Build/Products/Debug-iphonesimulator/TidyCrew.app
```

Or build yourself:
```bash
cd /Users/mo/Documents/tidy-software/tidy/ios/TidyCrew
xcodegen generate
xed TidyCrew.xcodeproj
# Select your iPhone Pro, hit ⌘R
```

## What to verify

1. **Sign in** with `tidy-test-account@proton.me` / `weKbyg-6ferky-xidcoj`
   (after the tier-downgrade dance). You'll land on the Today tab.

2. **Tap the Scanner tab** (3rd from the left). You should see:
   - Big "viewfinder" icon + "AR Room Scanner" title
   - "Scan a room to capture dimensions and square footage. The
     measurement attaches to the building you pick." subtitle
   - Big "Start Scan" button (purple)
   - "Recent scans" section below (empty state: "Pick a building
     to see recent scans")

3. **Tap "Start Scan"** → the building picker sheet appears with
   3 tabs: "Today" / "Org list" / "New". Try each:
   - **Today tab** — likely empty for the bot (owner, not crew;
     no schedule entries today that have a buildingId). Shows
     the empty state: "No buildings scheduled today" + tip text.
   - **Org list tab** — shows the bot org's 101 buildings,
     alphabetized. Each row: building name + customer name +
     address. Tap any one → picker dismisses, Scanner tab now
     shows the building name + a "Change" button + the recent
     scans list starts loading.
   - **New tab** — shows a friendly "New building" intro +
     "Start the form" button. Tap it → the 4-field form sheet
     appears. Fill it out (name required, others optional),
     tap "Create building" → POST /api/buildings → picker
     dismisses → new building is now the scan context.

4. **Verify the saved scan in the recent scans list**:
   - Once a building is selected, the recent scans list loads
     from `/api/buildings/:id/measurements`. For the bot's
     buildings, the list is likely empty.
   - To create a scan: tap "Scan this building" → full-screen
     AR overlay appears → pan the phone around a room → tap
     "Done" → RoomPlan's post-processing view (the 3D model)
     appears → dismiss → the save sheet appears with the scan
     result.
   - The save sheet shows: building name + total sqft big number
     + surface breakdown + notes field + "Add photo" button
     (disabled, "Coming soon") + Save + Discard.
   - Tap "Save" → POST /api/buildings/:id/measurements → success
     toast appears at the top + the sheet dismisses + the new
     scan appears at the top of the recent scans list.
   - The recent scans list shows the new scan: "just now" +
     "1,850 sqft" + surface summary (e.g., "hardwood 1200 + tile 650")
     + "Crew" badge.

5. **Verify the scan in the web app** (optional):
   - Open https://tidyhq.app on your laptop
   - Navigate to the building you scanned (Customers → building
     → Measurements)
   - You should see the new measurement row with the same sqft
     + surfaces you saw on the iOS app

6. **Verify in D1** (optional, for the paranoid):
   ```bash
   cd /Users/mo/Documents/tidy-software/tidy/app
   pnpm exec wrangler d1 execute tidy-prod --remote \
     --command "SELECT id, building_id, total_sqft, surfaces, captured_at FROM building_measurements ORDER BY captured_at DESC LIMIT 3;"
   ```

## What to report back

Please tell the agent:
- ✅ what worked
- ❌ what looked wrong (screenshots help)
- 🔁 what you expected vs. what you saw
- 🤔 anything confusing

The agent will iterate on any bugs before Session 2c.

## Common issues

### "Failed to load session" on app launch

Same as Session 2a: the splash spinner showed but `/api/me`
returned an error. Check:
- The bot org tier is `business` (not `corporate`)
- Your network connection is up
- The bot's session cookie is valid (sign in via the web app first
  if needed)

### "Couldn't load today's jobs" or "Couldn't load recent scans"

The API call failed. Pull-to-refresh on the relevant tab. If
it keeps failing, check the server logs.

### "Add photo" button is disabled

That's expected for Session 2b. Photos ship in Session 2c.

### The save fails with "internal_server_error"

Something on the backend broke. Run `pnpm db:migrate:prod` to make
sure the v0.10.46 migration applied. Check the D1 schema:
```bash
pnpm exec wrangler d1 execute tidy-prod --remote \
  --command "SELECT sql FROM sqlite_master WHERE type='table' AND name='building_measurements';"
```

### The Scanner tab's "Start Scan" button doesn't do anything

Check the Xcode console for crashes. The ScannerFlowState is
designed to prevent illegal state combos, but if you see a crash,
report it (screenshots + the crash log).

## Files changed in Session 2b

```
ios/TidyCrew/Sources/
├── Scanner/                       (NEW directory)
│   ├── ScannerFlowState.swift      (NEW, state machine)
│   ├── BuildingPickerSheet.swift   (NEW, 3-tab building picker)
│   ├── NewBuildingFormView.swift   (NEW, 4-field form)
│   ├── SaveScanSheet.swift         (NEW, save flow UI)
│   └── RecentScansList.swift       (NEW, recent scans list)
├── Tabs/
│   └── ScannerTabView.swift        (REWRITE, wires the state machine)
├── Modules/Scanner/
│   ├── ScannerModule.swift         (UPDATE, ScannedSurface → Surface, ScannedRoom → Room)
│   └── RoomPlanProcessor.swift     (UPDATE, type rename reference)
├── API/
│   ├── Endpoints.swift             (UPDATE, +createBuilding case)
│   └── Models.swift                (UPDATE, MeasurementSurface/Room → Surface/Room, +BuildingResponse)
├── App/
│   └── ContentView.swift           (UPDATE, pass role to ScannerTabView)
└── (TidyCrewApp unchanged)

ios/TidyCrew/Tests/                  (NEW directory — first iOS tests)
└── TidyCrewTests.swift             (NEW, 25 unit tests)

ios/TidyCrew/project.yml             (UPDATE, version bump 0.1.0 → 0.2.0, +TidyCrewTests target)

ios/TidyCrew/docs/
└── SESSION-2B.md                   (NEW, this file)
```

## Status

**iOS build:** `** BUILD SUCCEEDED **` (Debug, iOS Simulator target).
**iOS tests:** 25/25 pass (`** TEST SUCCEEDED **`).
**Web tests:** 190/190 files, 3704/3704 tests pass.
**MARKETING_VERSION:** `0.1.0` → `0.2.0`.

The app is ready for your install + verify. Once you confirm it
works on your device, Session 2c (Camera + GPS modules) starts.
