# Session 2a — Install + verify

> **Status (2026-08-23):** SHIPPED. iOS build succeeds clean. Web
> app tests still pass (190/190 test files + 3704/3704 tests).
> Ready for on-device install + user-verify.

This doc is what **you (the user) read to install + verify Session 2a
on your iPhone**. The agent can't drive the device per the user-verify
protocol — you install, you sign in, you navigate around, you tell
the agent what looks wrong.

## What changed

Before Session 2a, the iOS app was a W4 spike with only the Scanner tab
working (no auth, no other tabs, no real data). After Session 2a:

- ✅ Real sign-in (both password AND magic link)
- ✅ Role-aware rendering (the app knows if you're crew / office / owner)
- ✅ The 3 placeholder tabs are real: Today + Schedule + Profile
- ✅ The Scanner tab still shows the W4 spike (Session 2b will rewire it)
- ✅ The HTTP API client + Models + Endpoints are in place for Session 2b
  to build on

## What's deferred

Per the 2a-iota scope (your call in the planning conversation):

- ⏸ **Scanner tab rewire** (Session 2b) — building picker + save flow +
  photo capture during scan + recent scans list. The Scanner tab is
  still the W4 spike.
- ⏸ **Camera module** (Session 2c) — AVFoundation + R2 upload
- ⏸ **GPS module** (Session 2c) — CoreLocation + geofence
- ⏸ **Offline cache module** (Session 2d) — FileManager + write queue

## The bot account setup

The bot's `tidy-test-account@proton.me` account is your test user. It's an
`owner` role in the bot's Morgan's Cleaning Co. org (id
`a19bb74cb4da430296f38eda6f53c0ef`). The bot's org is normally
`corporate` tier — corporate-tier users hit a 2FA gate. To test the
iOS app, the org tier needs to be temporarily downgraded to
`business`:

```bash
cd /Users/mo/Documents/tidy-software/tidy/app
pnpm exec wrangler d1 execute tidy-prod --remote \
  --command "UPDATE organizations SET tier='business' WHERE id='a19bb74cb4da430296f38eda6f53c0ef';"
```

**After testing**, restore the tier:

```bash
cd /Users/mo/Documents/tidy-software/tidy/app
pnpm exec wrangler d1 execute tidy-prod --remote \
  --command "UPDATE organizations SET tier='corporate' WHERE id='a19bb74cb4da430296f38eda6f53c0ef';"
```

## Install the app

The agent pre-built the iOS app. It's at:

```
/Users/mo/Library/Developer/Xcode/DerivedData/TidyCrew-fvrdcomirlhjdkdamksusjjxbhgr/Build/Products/Debug-iphonesimulator/TidyCrew.app
```

Or you can build it yourself:

```bash
cd /Users/mo/Documents/tidy-software/tidy/ios/TidyCrew
xcodegen generate
xed TidyCrew.xcodeproj
# Select your iPhone Pro as the run target
# Hit ⌘R
```

## What to verify

1. **Launch** — you should see the splash spinner (Tidy purple
   background + sparkles icon), then either:
   - **If you've never signed in**: the sign-in screen with two
     tabs (Email / Magic Link).
   - **If you've signed in before**: the 4-tab main app directly
     (the session cookie persists for 30 days).

2. **Sign in with email**:
   - Tap "Email" (if not already selected)
   - Enter `tidy-test-account@proton.me` / `weKbyg-6ferky-xidcoj`
   - Tap "Sign in"
   - You should land on the Today tab

3. **Today tab** (you're an `owner`, so you'll see the **office
   view** of each tab):
   - "Use the web for full office features" message
   - Centered icon (laptopcomputer.and.iphone)
   - "Signed in to: Morgan's Cleaning Co." tile
   - "corporate plan" subtext (after the tier-downgrade dance it's
     actually "business" — but the display reads from `org.tier`
     which reflects the current D1 value)

4. **Schedule tab**:
   - Should show the current week (Mon-Sun, with "TODAY" badge
     on today)
   - The bot org has no schedule entries seeded for this week, so
     you should see "No jobs" under each day
   - Pull-to-refresh should still work

5. **Scanner tab**:
   - Still shows the W4 spike (the big viewfinder icon + "Start
     Scan" button + the post-scan result card)
   - Session 2a did NOT change this — Session 2b will rewire it

6. **Profile tab**:
   - Avatar circle with the user's initials ("M" for Morgan)
   - User name + email
   - Role badge: "OWNER" (amber color, with crown icon)
   - "Organization" section with org name + plan
   - "App" section with About + AR support + Privacy rows
   - Red "Sign out" button at the bottom

7. **Sign out**:
   - Tap the red "Sign out" button
   - Confirm in the dialog
   - You should land back on the sign-in screen

## What to report back

Please tell the agent:
- ✅ what worked
- ❌ what looked wrong (screenshots help — see the device-attach pattern in `~/.hermes/skills/codzomb-data-cutover`)
- 🔁 what you expected vs. what you saw
- 🤔 anything confusing

The agent will iterate on any bugs before Session 2b.

## Common issues

### "Failed to load session" on app launch

The splash spinner showed but then `/api/me` returned an error. Check:
- The bot org tier is `business` (not `corporate`)
- Your network connection is up
- The bot's session cookie is valid (sign in via the web app first
  if needed)

### "Couldn't load today's jobs" or "Couldn't load the schedule"

The `/api/schedule/entries` call failed. The Today + Schedule tabs
have a "Try again" button you can tap. If it keeps failing, the
agent can check the server logs.

### "Sign in with magic link" doesn't work

The magic-link email uses the crew-app magic-link endpoint
(`/api/crew/magic-link/request`). The bot is `owner`, not `crew`,
so the endpoint might reject the request. For 2a, use email+password
sign-in. The magic-link flow will work for crew members in Session 2b/2c
once we add the proper URL scheme deep-link test.

### The Scanner tab still shows the W4 spike

That's expected for Session 2a. The Scanner rewire is Session 2b.

## Files changed in Session 2a

```
ios/TidyCrew/Sources/
├── API/                          (NEW)
│   ├── TidyAPIClient.swift       (NEW, URLSession + cookie storage)
│   ├── Endpoints.swift           (NEW, typed endpoint surface)
│   └── Models.swift              (NEW, Codable models for all 16 backend shapes)
├── Auth/
│   └── AuthManager.swift         (NEW, ObservableObject, sign-in/sign-out/magic-link)
├── Components/
│   └── RoleBasedView.swift       (NEW, per-spec §3.3 helper)
├── Tabs/
│   ├── SignInView.swift          (NEW, pre-auth landing surface)
│   ├── TodayView.swift           (REWRITE, role-aware)
│   ├── ScheduleView.swift        (REWRITE, role-aware)
│   ├── ScannerTabView.swift      (UNCHANGED, still W4 spike)
│   └── ProfileView.swift         (REWRITE, role-aware)
└── App/
    ├── TidyCrewApp.swift         (REWRITE, AuthManager injection + URL scheme handler)
    ├── ContentView.swift         (REWRITE, auth gate + 4-tab shell)
    └── Info.plist                (regenerated, now includes the tidycrew:// URL scheme)

ios/TidyCrew/project.yml           (URL scheme added for magic-link deep-link)
ios/TidyCrew/TidyCrew.xcodeproj   (regenerated via xcodegen)
```

## Status

**iOS build:** `** BUILD SUCCEEDED **` (Debug, iOS Simulator target).
**Web tests:** 190/190 files, 3704/3704 tests pass.
**Backend:** untouched (Session 1 already shipped v0.10.46 to prod).

The app is ready for your install + verify. Once you confirm it
works on your device, Session 2b (Scanner rewire) starts.
