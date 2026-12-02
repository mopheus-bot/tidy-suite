# V2-M3 — Scheduling + Timekeeping (without PWA)

> **Status (2026-08-19):** **Partially shipped.** The schema (schedule_entries
> + crew_id + crew_membership_history + recurring materialization) shipped
> in v2 M1 PR3 (2026-08-14). The `requireTier('corporate')` gate on
> `app/src/routes/schedule.ts` was moved to `requireTier('business')` on
> 2026-08-19 (per TIER-AUDIT §3.2 + the v3 pricing revision 2026-08-18).
> What is **NOT** shipped: drag-and-drop scheduling UX, daily dispatch
> route optimization, 5-member crew cap, before/after photos, GPS check-in.
> Those land in **`M3.5-FIELD-OPS.md`** (spec pending, target build after
> the 2026-08-19 doc-drift cleanup PR ships).
>
> **Status (2026-08-13, prior):** Spec signed off (user 2026-08-11 — "everything
> else is god, let's get it built"). All 12 open questions answered. Q9
> tier-gate locked: **Business+** (was Corporate-only; loosened in v3 pricing
> revision 2026-08-18 per TIER-AUDIT §3.2). Build partially deferred — M3
> is a ~2.5-week engineering effort, the schema layer shipped in v2 M1 PR3,
> the field-ops UX layer lands in M3.5.
>
> **Author:** Morgan Getkin (AI-assisted; AI-assisted)
> **Pairs with:** `V2-PLAN.md` (M3 in the v2 roadmap) · `PRICING-V2.md`
> (tier gating — see stub at the same path; canonical in `DESIGN.md` §6.1)
> · `DESIGN.md` §6.1 (current tier table) · `PRODUCT.md` §4 (feature inventory)
> · `AGENTS.md` (repo rules) · `M3.5-FIELD-OPS.md` (pending — the field-ops UX spec)
> **Scope:** scheduling + timekeeping for crews, mobile-web (no PWA shell,
> no native iOS). ~2.5 weeks of engineering. The first crew-side feature.

---

## Context

M3 is the first feature in `V2-PLAN.md`'s **Stage B — Crew-side v2**.
Today the wedge is office-side (bid calculator + CRM, one user per org
in the common case). M3 introduces a new daily user: **the field worker**.
This is a different product surface (mobile, glanceable, low-friction),
a different infra concern (geolocation, GPS permission, on-site data
capture), and a different go-to-market (the office buys, the crew uses).

The original `V2-PLAN.md` M3 scope was 6–8 weeks and bundled a PWA shell,
native iOS, and route optimization. **The user has scoped M3 down** to:

- Scheduling + timekeeping only.
- **No PWA** (no service worker, no offline, no add-to-homescreen install
  prompt as a hard requirement — a soft hint is fine).
- **No native iOS** (deferred to M4).
- **Defer expanded route optimization** (per user 2026-08-10) — basic
  today's-jobs list sorted by start time, no nearest-neighbor, no
  OR-Tools, no dispatch map.

M3 is the first crew-side feature, but it's deliberately small: prove
the shape (mobile-web crew surface, magic-link auth, geofence check,
timesheet CSV) before committing to the bigger M4 surface (PWA + iOS
+ checklists + inspections).

## Goals

1. Office can create a recurring schedule (e.g. "Mon/Wed/Fri 6am, Bldg A,
   Crew Member X") and see the materialized week.
2. Office can reassign, reschedule, and cancel entries.
3. Crew can sign in from a phone with no password (magic-link email).
4. Crew can see today's jobs and clock in/out.
5. Clock-in requires GPS check (within the building's geofence radius).
6. Office sees a timesheet per crew member, with hours and cost.
7. Office exports the timesheet as CSV (for the accountant / payroll).
8. Mobile web is responsive — bottom nav, sticky clock-in button, "add
   to home screen" hint on first visit.

## Non-goals (deferred)

- **Native iOS app** — M4.
- **PWA / offline mode** — M4. M3 is online-only; if a crew member is
  offline, the clock-in button is disabled with a "no connection" message.
- **Photo + signature at clock-in/out** — M4. M3 has an optional
  `photoR2Key` field but the UI doesn't capture.
- **Checklists** — M4.
- **Inspections / QC** — M4.
- **Customer-acknowledged job completion** — M4.
- **Real-time dispatch map** (operator sees all crews on a map live) — v3.
- **Route optimization** (nearest-neighbor, OR-Tools) — v3. M3 sorts the
  crew's day by start time; office picks the assignment.
- **Two-way SMS dispatch** — v3 (Twilio binding, not in M3).

---

## Decisions locked (Q1–Q12)

These are the 12 design questions the user worked through in the
2026-08-10 conversation. All 12 are now answered. **Q9 (tier gating)
is locked as Corporate only** per the user's 2026-08-11 sign-off:
"scheduling and timesheet are corporate-only. business doesn't get
this functionality, and neither do free/solo/pro." The spec is ready
to build on sign-off.

### Q1: Tier gating
**A: Corporate only.** Scheduling + timekeeping is the highest-value
crew feature; gating it to Corporate makes it the natural upsell
lever from Business → Corporate. **Business is NOT included** in M3
(per user 2026-08-11) — even though Business allows up to 100 users
per `PRICING-V2.md` v2 caps, they don't get the crew surface in M3.
If a Business org tries to access `/app/crew` or `/app/schedule`, they
get a 402 with the upsell message "Upgrade to Corporate to schedule
and clock in your crew." The enforcement lives in the route layer
via a new `requireTier('corporate')` helper.

### Q2: Crew member type
**A: Add `members.type` column.** Values: `office | crew`. Default
`office` (preserves current behavior — every existing member is
office). Office users keep the existing `/app` dashboard. Crew users
get a new `/app/crew` surface (separate auth-checked route group).
A single user can be `office` in org A and `crew` in org B if they
moonlight — the type is per-membership, not per-user.

### Q3: Crew auth (no password)
**A: Magic-link email auth.** Crew members don't have passwords. The
office invites a crew member by email; Tidy creates a `user` row
(without a password hash) and a `member` row with `type = crew`. The
crew member receives a "Sign in to Tidy Crew" email with a one-time
link. The link uses better-auth's existing magic-link / verification
flow — **no new auth code**, just a new email template. The link
expires in 24h; the crew can request a new one from `/app/crew/sign-in`.

### Q4: Schedule data model
**A: `schedule_entries` table.** One row per scheduled job instance
(a crew member at a building at a specific time). Recurring contracts
materialize the next 30 days of entries on contract creation +
nightly cron. No full RRULE parser in M3.

### Q5: Time entries data model
**A: `time_entries` table.** One row per clock-in/out cycle. Fields:
`clockInAt`, `clockOutAt`, `scheduleEntryId` (nullable — crew can
clock in ad-hoc if the office allows), `userId`, `buildingId`,
`clockInLat/Lng`, `clockOutLat/Lng`, `geofencePass` (1/0/null),
`photoR2Key` (optional, M4 UI), `notes`. Indexed on
`(org_id, user_id, clock_in_at)` and `(schedule_entry_id)`.

### Q6: Geofence
**A: Add `buildings.geofence_radius_m`.** Default 200m. Per-building
override. Min 50m (city-block scale). Max 1000m (large campus). Office
sets it in `/app/buildings/:id`. Geofence check is the Haversine
distance from the building's stored lat/lng to the crew's clock-in
GPS — must be ≤ radius. If outside, block clock-in with a "you're
250m from [Building Name]" error + a small map preview.

### Q7: Clock-in UX
**A: Sticky bottom button on `/app/crew/today`.** Always visible,
above the bottom nav. "Clock in to [Building Name]" (or "Clock in"
if the crew has multiple jobs today — show a picker). On tap:
request geolocation, compute distance, pass/fail, show toast + update
button to "Clocked in since 8:02 AM · [Building Name]". Single-tap
flow, no modal.

### Q8: Timesheet view
**A: `/app/timesheet` on the office side.** List view, filterable by
date range (default: this pay period, Mon–Sun), crew member, building.
Columns: date, crew, building, clock in, clock out, hours, hourly cost,
total. Totals row at the bottom. **CSV export** at
`GET /app/timesheet.csv` with the same filters (filename:
`tidy-timesheet-2026-08-01-to-2026-08-07.csv`).

### Q9: Tier gating
**A: Corporate only** (see Q1).

### Q10: GPS permission UX
**A: Ask on first clock-in attempt.** Inline prompt:
> "Tidy needs your location to confirm you're at the job site. We
> only check when you clock in/out — nothing in the background."

If denied: clock-in blocked, button shows "GPS required" with a
"Request again" link. Office sees the denied time entry as
`geofencePass = null` with a "Force clock-in" button (creates the
time entry with `geofencePass = 0` and an `auditLog` entry
`action = 'force_clock_in'`). Emergency use only.

### Q11: Mobile UX (no PWA)
**A: Responsive web.** Bottom nav (Today / Schedule / History / Me)
on viewports ≤ 768px. Sticky clock-in button above the bottom nav.
Add-to-home-screen hint on the first `/app/crew` visit (iOS Safari
"Share → Add to Home Screen", Android Chrome "Install App"). Dismissable.
No service worker, no offline.

### Q12: Route optimization
**A: Deferred.** Today's jobs list sorted by start time, then by
building name. Office assigns crew to jobs — Tidy doesn't suggest
who goes where. v3+ territory.

---

## Data model

### Schema additions (Drizzle)

```ts
// members.type — office vs crew
// Migration 0042_members_type.ts
ALTER TABLE members ADD COLUMN type TEXT NOT NULL DEFAULT 'office';
// 'office' | 'crew'

// buildings.geofence_radius_m — per-building geofence
// Migration 0043_buildings_geofence.ts
ALTER TABLE buildings ADD COLUMN geofence_radius_m INTEGER NOT NULL DEFAULT 200;

// schedule_entries — one row per scheduled job instance
// Migration 0044_schedule_entries.ts
CREATE TABLE schedule_entries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  building_id TEXT NOT NULL,
  crew_user_id TEXT NOT NULL,
  start_at INTEGER NOT NULL,        // unixepoch ms
  end_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  // 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'cancelled'
  notes TEXT,
  contract_id TEXT,                 // optional FK (M1 contracts)
  recurring_rule_id TEXT,           // optional FK (deferred to M3.5+)
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX idx_schedule_entries_org_date
  ON schedule_entries (org_id, start_at);
CREATE INDEX idx_schedule_entries_crew
  ON schedule_entries (crew_user_id, start_at);
CREATE INDEX idx_schedule_entries_building
  ON schedule_entries (building_id, start_at);

// time_entries — one row per clock-in/out cycle
// Migration 0045_time_entries.ts
CREATE TABLE time_entries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  schedule_entry_id TEXT,           // nullable: ad-hoc clock-in
  user_id TEXT NOT NULL,            // the crew member
  building_id TEXT,                 // nullable: office ad-hoc
  clock_in_at INTEGER NOT NULL,
  clock_out_at INTEGER,             // null while clocked in
  clock_in_lat REAL,
  clock_in_lng REAL,
  clock_out_lat REAL,
  clock_out_lng REAL,
  geofence_pass INTEGER,            // 1 / 0 / null
  photo_r2_key TEXT,                // optional (M4 UI)
  notes TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX idx_time_entries_org_user
  ON time_entries (org_id, user_id, clock_in_at);
CREATE INDEX idx_time_entries_schedule
  ON time_entries (schedule_entry_id);
```

### Recurring schedule rules

For M3, **defer a full `recurring_rules` table**. Instead:

1. Office creates a recurring contract (or, for M3 pre-contracts, a
   recurring schedule template) by picking days of the week + start time
   + crew + building.
2. Tidy materializes the next 30 days of `schedule_entries` rows on
   creation.
3. A nightly Worker Cron (`02:00` in the org's timezone) materializes
   the next 7 days for any active recurring template.

This is simpler than a full RRULE parser and covers the common case
(weekly cleaning contract). Edge cases (every 2 weeks, last-Friday-of-
the-month) ship in M3.5+ when we have feedback.

---

## API surface

### Office — new

| Method | Path | Purpose |
|---|---|---|
| GET | `/app/schedule` | Week view (Mon–Sun, 6am–10pm grid) |
| GET | `/app/schedule/new` | Create form |
| POST | `/api/schedule/entries` | Create entry (one-off or recurring) |
| GET | `/api/schedule/entries/:id` | Entry detail |
| PATCH | `/api/schedule/entries/:id` | Update (reschedule, reassign, cancel) |
| DELETE | `/api/schedule/entries/:id` | Delete (or mark cancelled) |
| POST | `/api/schedule/entries/:id/complete` | Mark complete (with optional notes) |
| GET | `/app/timesheet` | Timesheet view with filters |
| GET | `/app/timesheet.csv` | CSV export |
| POST | `/api/crew/invite` | Office invites crew by email |

### Crew — new (mobile-web)

| Method | Path | Purpose |
|---|---|---|
| GET | `/app/crew` | Today's jobs (landing page) |
| GET | `/app/crew/schedule` | This week |
| GET | `/app/crew/history` | Past 30 days |
| GET | `/app/crew/me` | Profile + clocked-in status |
| POST | `/api/crew/clock-in` | Clock in (requires geolocation) |
| POST | `/api/crew/clock-out` | Clock out (requires geolocation) |
| GET | `/app/crew/sign-in` | Magic-link request form |
| POST | `/api/crew/magic-link/request` | Request a sign-in link |

### Auth (no new code)

- Reuses better-auth's existing magic-link / verification flow.
- The crew user is just a `user` row with no password; magic-link
  callback signs them in and sets the session cookie.
- The `member` row links them to the org with `type = crew`.
- The crew's `/app/crew` routes check the session AND that the
  active org membership is `type = crew`.

---

## Page list

### Office — new

- `/app/schedule` — week grid view, drag-drop entries between days/time
  slots, color-coded by crew member, click to edit
- `/app/schedule/new` — single entry or recurring (Mon/Wed/Fri picker)
- `/app/timesheet` — list with date/crew/building filters, totals row,
  "Export CSV" button

### Crew — new (mobile-first)

- `/app/crew` — today's jobs as cards, sticky "Clock in" button at the
  bottom, large tap targets
- `/app/crew/schedule` — this week, vertical list (no drag-drop on
  crew side), swipe to see job notes
- `/app/crew/history` — past 30 days, simple list with hours
- `/app/crew/me` — profile (name, email, phone, sign out)
- `/app/crew/sign-in` — email field + "Send me a sign-in link" button
- `/app/crew/sign-in/callback?token=...` — consumes the magic link,
  sets the session, redirects to `/app/crew`

### Shared

- `/app/buildings/:id` — adds a "Geofence radius (m)" field on the
  existing form, default 200m, range 50–1000m

---

## Implementation order

| # | Task | Days | Cumulative |
|---|---|---|---|
| 1 | Schema migrations (0042, 0043, 0044, 0045) | 1 | 1 |
| 2 | Magic-link crew invite flow (invite email + callback) | 1 | 2 |
| 3 | Office schedule CRUD (week view, drag-drop, recurring materialization) | 3 | 5 |
| 4 | Crew today page + bottom nav + responsive shell | 2 | 7 |
| 5 | Clock-in/out + geofence (GPS, Haversine, sticky button) | 3 | 10 |
| 6 | Timesheet view + filters + CSV export | 2 | 12 |
| 7 | Mobile polish (add-to-home hint, error states, force-clock-in audit) | 2 | 14 |
| 8 | Tests (vitest for new routes, Playwright for clock-in flow + geofence) | 1 | 15 |

**Total: ~15 working days = ~2.5–3 weeks** of solo dev, down from
`V2-PLAN.md`'s original 6–8 week estimate (which bundled PWA + iOS
+ route optimization). M3 ships the shape; M4 adds the polish.

---

## Edge cases

| Case | Behavior |
|---|---|
| Crew denies GPS permission | Clock-in blocked. Time entry not created. Office sees "no entry" on timesheet. Crew can retry from settings. |
| Crew is offline (no signal) | Clock-in button disabled with "No connection — connect to clock in." M3 = online-only. |
| Crew clocks in to wrong building | Geofence fails, error "You're 320m from [Building Name]. Clock in at the right site?" with map preview. |
| Office force-clocks-in (crew's GPS denied) | Creates the time entry with `geofencePass = 0`, logs `auditLog` row with `action = 'force_clock_in'`, `actorId = officeUserId`. **v3 plan: drop the force button entirely** for a stricter "no override ever" policy (per user 2026-08-11). M3 keeps the safety valve; v3 hardens. |
| Schedule change after crew starts | In-progress entry continues. New schedule entry created. Old one marked `cancelled`. |
| Crew works at multiple buildings in one shift | Multiple time entries per day, one per clock-in/out cycle. Timesheet sums them. |
| Crew member is also office in another org | Per-membership `type`. They're `office` in org A (full dashboard), `crew` in org B (crew surface). The active-org cookie picks which one. |
| Office invites an email that's already a user | Reuses the existing `user` row, creates a new `member` row for the new org with `type = crew`. |
| Magic link expires (24h) | Crew lands on `/app/crew/sign-in/callback?expired=1` with "Link expired. Request a new one." button. |
| Geofence radius is 0 (disabled) | Geofence check skipped, `geofencePass = 1`. Use case: office doesn't care, or building is at a customer site with no fixed GPS. |
| Crew clocks in but never clocks out (forgot) | Nightly cron: any time entry with `clockOutAt = null` and `clockInAt < now - 18h` gets auto-closed at `clockInAt + 8h` with `notes = 'auto-closed by cron'`. Office can edit. |

---

## Success criteria

M3 ships when ALL of the following pass on a real phone (iOS Safari +
Android Chrome) and on a desktop browser:

- [ ] Office creates a recurring schedule "Mon/Wed/Fri 6am–8am, Bldg A,
      Crew X" and sees 3 entries in the week view.
- [ ] Office reschedules one entry to Tuesday — week view updates.
- [ ] Office cancels one entry — entry shows as `cancelled` (struck
      through, not deleted).
- [ ] Crew X receives the invite email, clicks the magic link, lands
      on `/app/crew` and sees today's job.
- [ ] Crew X taps "Clock in", geolocation passes, button changes to
      "Clocked in since 8:02 AM · [Building Name]".
- [ ] Crew X taps "Clock out", time entry closes, button reverts.
- [ ] Office opens `/app/timesheet`, filters to "this week" + Crew X,
      sees 1 row with 2.0 hours.
- [ ] Office exports CSV — file downloads, 1 row per time entry, with
      date / crew / building / clock in / clock out / hours / cost.
- [ ] Crew X denies GPS — clock-in blocked, button shows "GPS required".
- [ ] Office force-clocks-in — time entry created, audit log row fires.
- [ ] Crew X works offline — clock-in button disabled, message shown.
- [ ] `/app/crew` adds-to-home-screen hint shows on first visit, dismissable.
- [ ] **Business org accessing `/app/schedule` or `/app/crew`** — 402
      with `requiredTier: 'corporate'`, upsell card on dashboard.

All items pass in a fresh Playwright run with a real device emulation
(Chromium, iOS Safari 17, Android Chrome 120) + a manual test on the
user's actual phone.

---

## What this spec does NOT include

Deferred to M4 unless noted:

- Native iOS app (M4)
- PWA / service worker / offline (M4)
- Photo + signature at clock-in/out (M4)
- Checklists (M4)
- Inspections / QC (M4)
- Customer-acknowledged job completion (M4)
- Two-way SMS dispatch (v3)
- Real-time dispatch map (v3)
- OR-Tools route optimization (v3)
- Per-org `emailFrom` for crew invite emails (uses the operator's
  existing `emailFrom` per `DESIGN.md` §10a.6)
- Per-crew pay rate (M3 uses the org's default `priceProfiles.wagePerHourCents`
  for cost calculation; per-crew overrides land in M4)
- Schedule conflict detection (overlapping assignments for the same
  crew member) — M3.5

---

## Open questions for user

None. Q1–Q12 are all answered (see "Decisions locked" above). **The
spec is signed off** (user 2026-08-11 — "everything else is god, let's
get it built"). Build order kicks off — starting with the schema
migrations (Task 1, ~1 day).

---

## Next steps after sign-off

1. Schema migrations (Task 1) — 1 day.
2. Magic-link crew invite (Task 2) — 1 day.
3. Office schedule CRUD (Task 3) — 3 days.
4. Crew today page (Task 4) — 2 days.
5. Clock-in/out + geofence (Task 5) — 3 days.
6. Timesheet + CSV (Task 6) — 2 days.
7. Mobile polish (Task 7) — 2 days.
8. Tests (Task 8) — 1 day.

Ship behind a feature flag (`org.features.crew_v1` or similar) so we
can roll out to early-access Corporate customers first, then to
Business after a week of clean telemetry.

Then M4 (per `V2-PLAN.md`): checklists, inspections, photo + signature,
PWA shell, native iOS.
